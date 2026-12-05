import { useRuntimeSnapshot } from "app/stateViews/runtime";
import { useEffect, useMemo, useState } from "react";
import { formatSkillSlashReference } from "../../agent-runtime/skillSlashReference";
import { listBuiltinSkills, resolveBuiltinSkillSlug } from "ai/skills/builtinSkillRegistry";
import { collectSkillCandidatesFromSpace } from "ai/tools/loadSkillTool";
import { isAgentSkillDisabled, type AgentSkillConfigSource } from "ai/tools/agentSkillConfig";
import { createSpaceKey } from "create/space/spaceKeys";
import { normalizeServerOrigin } from "core/serverOrigin";
import { isRecord } from "core/isRecord";
import { isTombstoneRecord } from "database/tombstones";
import type { SkillCandidate } from "./messageSlashCommands";

type CatalogContext = {
  currentServer?: string;
  currentToken?: string;
  currentUserId?: string;
};

type SpaceCandidate = ReturnType<typeof collectSkillCandidatesFromSpace>[number];
type SpaceSkillCandidate = SkillCandidate & SpaceCandidate;

export function buildBuiltinSkillCandidates(
  agent?: AgentSkillConfigSource | null,
): SkillCandidate[] {
  return listBuiltinSkills()
    .filter((entry) => !agent || !isAgentSkillDisabled(agent, entry.slug))
    .map((entry) => ({
      name: entry.slug,
      description: entry.config.description,
      source: "builtin",
      token: formatSkillSlashReference({ source: "builtin", id: entry.slug }),
    }));
}

export function filterLoadableSkillCandidates<T extends SpaceCandidate>(
  spaces: readonly T[],
  agent?: AgentSkillConfigSource | null,
): T[] {
  return spaces.filter((candidate) => {
    // Match the Web loader's exact-Space disabled-skill gate, including aliases.
    const slug = resolveBuiltinSkillSlug(candidate.dbKey) ??
      (candidate.skillId ? resolveBuiltinSkillSlug(candidate.skillId) : null) ??
      resolveBuiltinSkillSlug(candidate.name);
    return !slug || !agent || !isAgentSkillDisabled(agent, slug);
  });
}

/** Membership and document reads use the same authenticated server as loadSkill.
 * Project discovery deliberately has no Web fallback: no authorized local bridge.
 */
export async function loadSpaceSkillCandidates(
  context: CatalogContext,
  signal?: AbortSignal,
  request: typeof fetch = fetch,
): Promise<SpaceSkillCandidate[]> {
  const server = normalizeServerOrigin(context.currentServer);
  const { currentToken, currentUserId } = context;
  if (!server || !currentToken || !currentUserId) return [];
  const headers = { Authorization: `Bearer ${currentToken}` };
  const read = async (dbKey: string): Promise<Record<string, any> | null> => {
    try {
      const response = await request(
        `${server}/api/v1/db/read/${encodeURIComponent(dbKey)}?includeDeleted=true`,
        { headers, signal },
      );
      if (!response.ok) return null;
      const payload = await response.json();
      const record = payload?.data ?? payload;
      return isRecord(record) && !isTombstoneRecord(record) ? record : null;
    } catch {
      return null;
    }
  };
  const isScanUnsupported = (status: number) => status === 404 || status === 405 || status === 501;
  const scanPrefix = async (
    prefix: string,
  ): Promise<{ status: "ok"; entries: Array<{ key: string; value: unknown; tombstone?: boolean }> } | { status: "unsupported" } | { status: "error" }> => {
    const collected: Array<{ key: string; value: unknown; tombstone?: boolean }> = [];
    let cursor: string | null = null;
    for (let page = 0; page < 50; page++) {
      if (signal?.aborted) return { status: "error" };
      const params = new URLSearchParams({ prefix, limit: "500" });
      if (cursor) params.set("cursor", cursor);
      let res: Response;
      try {
        res = await request(`${server}/api/v1/db/scan?${params.toString()}`, { headers, signal });
      } catch {
        return { status: "error" };
      }
      if (isScanUnsupported(res.status)) {
        return page === 0 ? { status: "unsupported" } : { status: "error" };
      }
      if (!res.ok) return { status: "error" };
      let payload: any;
      try {
        payload = await res.json();
      } catch {
        return { status: "error" };
      }
      if (!isRecord(payload) || payload.schemaVersion !== 1 || !Array.isArray(payload.entries)) {
        return page === 0 ? { status: "unsupported" } : { status: "error" };
      }
      for (const entry of payload.entries) {
        if (isRecord(entry) && typeof entry.key === "string") {
          collected.push({ key: entry.key, value: entry.value, tombstone: Boolean(entry.tombstone) });
        }
      }
      if (!payload.hasMore) return { status: "ok", entries: collected };
      if (typeof payload.nextCursor !== "string" || !payload.nextCursor) return { status: "error" };
      cursor = payload.nextCursor;
    }
    return { status: "error" };
  };

  try {
    let memberships: unknown = null;
    const scanMem = await scanPrefix(`usr:${currentUserId}:sp:`);
    if (scanMem.status === "ok") {
      memberships = scanMem.entries
        .filter((e) => !e.tombstone && isRecord(e.value))
        .map((e) => e.value);
    } else if (scanMem.status === "unsupported") {
      const response = await request(`${server}/rpc/getUserSpaceMemberships`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ userId: currentUserId, pureRead: true }),
        signal,
      });
      if (!response.ok) return [];
      memberships = await response.json();
    } else {
      return [];
    }
    if (!Array.isArray(memberships)) return [];
    const spaceIds = [...new Set(memberships.flatMap((membership) => {
      if (!isRecord(membership) || isTombstoneRecord(membership) ||
        (!!membership.userId && membership.userId !== currentUserId) ||
        typeof membership.spaceId !== "string" || !membership.spaceId.trim()) return [];
      return [membership.spaceId.trim()];
    }))];
    const groups = await Promise.all(spaceIds.map(async (spaceId) => {
      const itemPrefix = `sp:${spaceId}:item:`;
      const scanItems = await scanPrefix(itemPrefix);
      if (scanItems.status === "ok") {
        const contents: Record<string, unknown> = {};
        for (const entry of scanItems.entries) {
          if (entry.tombstone || !entry.key.startsWith(itemPrefix)) continue;
          const contentKey = entry.key.slice(itemPrefix.length);
          if (contentKey && isRecord(entry.value) && !isTombstoneRecord(entry.value)) {
            contents[contentKey] = entry.value;
          }
        }
        return collectSkillCandidatesFromSpace({ contents });
      }
      if (scanItems.status === "unsupported") {
        const space = await read(createSpaceKey.space(spaceId));
        return collectSkillCandidatesFromSpace(space);
      }
      return [];
    }));
    const indexed = [...new Map(groups.flat().map((entry) => [entry.dbKey, entry])).values()];
    const verified = await Promise.all(indexed.map(async (entry) => {
      if (signal?.aborted) return null;
      const page = await read(entry.dbKey);
      if (!page) return null;
      return {
        ...entry,
        description: typeof page.description === "string" ? page.description : "",
      };
    }));
    if (signal?.aborted) return [];
    return verified.flatMap((entry) => entry ? [{
      ...entry,
      description: entry.description,
      source: "space",
      token: formatSkillSlashReference({ source: "space", dbKey: entry.dbKey }),
    }] : []);
  } catch {
    return [];
  }
}

export function useSkillCandidates(agent?: AgentSkillConfigSource | null): readonly SkillCandidate[] {
  const runtime = useRuntimeSnapshot();
  const { currentServer, currentToken, currentUserId } = runtime;
  const context = useMemo(() => ({ currentServer, currentToken, currentUserId }),
    [currentServer, currentToken, currentUserId]);
  const [catalog, setCatalog] = useState<{
    context: CatalogContext;
    candidates: SpaceSkillCandidate[];
  } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void loadSpaceSkillCandidates(context, controller.signal).then((candidates) => {
      if (!controller.signal.aborted) setCatalog({ context, candidates });
    });
    return () => controller.abort();
  }, [context]);
  return useMemo(() => {
    const spaces = catalog?.context === context ? catalog.candidates : [];
    return [
      ...buildBuiltinSkillCandidates(agent),
      ...filterLoadableSkillCandidates(spaces, agent),
    ];
  }, [agent, catalog, context]);
}
