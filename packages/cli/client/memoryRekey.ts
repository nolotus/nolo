/**
 * CLI-side memory rekey: migrate local anonymous memories (owner={user,machineId})
 * to the cloud account (owner={user,accountUserId}) after a successful login.
 *
 * Flow: scan local owner range → upload items to POST /api/memory/rekey →
 * delete acknowledged legacy ids and archive acknowledged vNext snapshots.
 *
 * Triggered from the login flow (see wireRekeyAfterLogin in authCommands.ts).
 * Failures are logged and never block login — rekey is an enhancement, not a
 * requirement.
 */
import { deleteMemoriesForOwnerFromDb } from "ai/memory/delete";
import { createMemoryKey, memoryOwnerRange } from "database/keys";
import type { MemoryItem } from "ai/memory/types";
import { archiveRekeyedExplicitSnapshots, scanExplicitRekeyBatches } from "ai/memory/vnext/explicitItems";
import type { ExplicitRekeyItem } from "ai/memory/vnext/explicitRekey";

export interface PerformLocalMemoryRekeyArgs {
  /** Local LevelDB handle (CliLocalRuntimeDb or compatible). */
  localDb: any;
  /** Auth token (JWT) just obtained from login. */
  authToken: string;
  /** Server base URL, e.g. https://nolo.chat. */
  serverUrl: string;
  /** Machine id used as the anonymous ownerId before login. */
  machineId: string;
  /** Injectable fetch (tests). Defaults to globalThis.fetch. */
  fetchImpl?: typeof fetch;
}

export interface RekeyResult {
  migrated: number;
  merged: number;
  conflicts?: number;
}

/**
 * Scan local memories for the anonymous owner range (user, machineId) and
 * return the full MemoryItem list + snapshot ids. Read-only — does not delete.
 */
async function scanLocalMemoryItems(
  localDb: any,
  machineId: string
): Promise<MemoryItem[]> {
  const range = memoryOwnerRange("user", machineId);
  const refs: Array<{ memoryId?: string }> = [];
  for await (const [, value] of localDb.iterator({
    gte: range.start,
    lte: range.end,
    reverse: true,
  })) {
    refs.push(value ?? {});
  }
  const items = await Promise.all(
    refs.map((ref) =>
      typeof ref?.memoryId === "string"
        ? localDb
            .get(createMemoryKey("user", machineId, ref.memoryId))
            .catch(() => null)
        : Promise.resolve(null)
    )
  );
  return items.filter((item): item is MemoryItem => !!item);
}

async function uploadRekeyBatch(
  args: PerformLocalMemoryRekeyArgs,
  payload: { items: MemoryItem[]; explicitItems?: ExplicitRekeyItem[] },
) {
  const { authToken, serverUrl } = args;
  const fetchImpl = args.fetchImpl ?? fetch;
  // 30s timeout — rekey runs after login; a hang here would stall the login
  // command. On timeout the fetch rejects → caller try/catch logs + keeps local
  // data intact, login proceeds. AbortSignal.timeout is available in Bun/Node 18+.
  const response = await fetchImpl(`${serverUrl}/api/memory/rekey`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${authToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal?.timeout?.(30_000),
  } as any).catch((e: any) => {
    if (e?.name === "TimeoutError" || e?.name === "AbortError") {
      throw new Error("memory rekey upload timed out (30s)");
    }
    throw e;
  });

  if (!response.ok) {
    let detail = "";
    try {
      const body = await response.json();
      detail = body?.error?.message ?? "";
    } catch {
      // ignore parse failure
    }
    throw new Error(
      `memory rekey upload failed (HTTP ${response.status})${detail ? `: ${detail}` : ""}`
    );
  }

  return response.json().catch(() => ({} as any));
}

export async function performLocalMemoryRekey(args: PerformLocalMemoryRekeyArgs): Promise<RekeyResult> {
  const { localDb, machineId } = args;
  let items = await scanLocalMemoryItems(localDb, machineId);
  let migrated = 0, merged = 0, conflicts = 0;

  for await (const snapshots of scanExplicitRekeyBatches(localDb, machineId)) {
    const body = await uploadRekeyBatch(args, { items, explicitItems: snapshots.map(({ item }) => item) });
    const results: unknown = body?.explicitResults;
    if (body?.success !== true || !Array.isArray(results) || results.length !== snapshots.length ||
        results.some((result) => result !== "created" && result !== "no_op" && result !== "conflict")) {
      throw new Error("server did not acknowledge explicit memory rekey; local copies kept");
    }
    await archiveRekeyedExplicitSnapshots(localDb, snapshots.filter((_, index) => results[index] !== "conflict"));
    conflicts += results.filter((result) => result === "conflict").length;
    migrated += typeof body.migratedCount === "number" ? body.migratedCount : 0;
    merged += typeof body.mergedCount === "number" ? body.mergedCount : 0;
    await deleteLegacySnapshot(localDb, machineId, items);
    items = [];
  }
  if (items.length > 0) {
    const body = await uploadRekeyBatch(args, { items });
    if (body?.success !== true) {
      throw new Error("server did not acknowledge legacy memory rekey; local copies kept");
    }
    migrated = typeof body.migratedCount === "number" ? body.migratedCount : 0;
    merged = typeof body.mergedCount === "number" ? body.mergedCount : 0;
    await deleteLegacySnapshot(localDb, machineId, items);
  }
  return { migrated, merged, ...(conflicts > 0 ? { conflicts } : {}) };
}

async function deleteLegacySnapshot(localDb: any, machineId: string, items: MemoryItem[]) {
  if (items.length === 0) return;
  // Only ids included in the upload, never new legacy writes during rekey.
  await deleteMemoriesForOwnerFromDb(localDb, { ownerType: "user", ownerId: machineId }, {
    ids: items.map((item) => item.id),
  });
}
