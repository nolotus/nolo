import {
  deleteServerSyncedCredential,
  pushServerSyncedCredential,
} from "ai/chat/agentCredentialSyncClient";
import { buildAgentApiKeyCredentialRef } from "agent-runtime/migrateAgentSecrets";
import { toErrorMessage } from "core/errorMessage";
import { isTombstoneRecord } from "database/tombstones";
import { getReadableCliDb, type AgentCommandDeps } from "./agentCommandSupport";
import {
  queryUserRecords,
  readAgentRecord,
  readBoundAgentCredential,
  resolveAgentRecordFromHybridStore,
  writeAgentRecord,
} from "./agentRecordHelpers";
import {
  parseUserIdFromAuthToken,
  readOption,
  resolveAuthToken,
  resolveServerUrl,
} from "./cliEnvHelpers";
import { clearCliLocalRuntimePreparedAgentCache } from "./client/localRuntimeAdapter";

const USAGE =
  "Usage: nolo agent sync-credential (<agent> | --all) [--revoke] [--dry-run] [--json] [--server <url>] [--token <token>]\n";

const CUSTOM_API_KEY_REF_RE = /^api-key:[a-zA-Z0-9:_-]{1,128}$/;

export type SyncCredentialItemResult = {
  agentKey: string;
  name?: string;
  credentialRef?: string;
  action: "synced" | "would_sync" | "revoked" | "would_revoke" | "skipped" | "failed";
  alreadySynced?: boolean;
  reason?: string;
};

type ParsedSyncCredentialArgs = {
  agentInput?: string;
  all: boolean;
  revoke: boolean;
  dryRun: boolean;
  wantJson: boolean;
};

const FLAGS_WITH_VALUE = new Set([
  "--agent",
  "--id",
  "--server",
  "--server-url",
  "--token",
  "--auth-token",
]);

function parseSyncCredentialArgs(args: string[]): ParsedSyncCredentialArgs | null {
  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    return null;
  }

  let positionalAgent: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i]!;
    if (FLAGS_WITH_VALUE.has(token)) {
      i += 1;
      continue;
    }
    if (token.startsWith("-")) continue;
    if (!positionalAgent) {
      positionalAgent = token.trim();
    }
  }

  const agentInput = (
    readOption(args, "--agent") ??
    readOption(args, "--id") ??
    positionalAgent
  )?.trim();
  const all = args.includes("--all");
  const revoke = args.includes("--revoke");
  const dryRun = args.includes("--dry-run");
  const wantJson = args.includes("--json");

  if (all && agentInput) {
    throw new Error("Cannot combine <agent> with --all.");
  }
  if (!all && !agentInput) {
    return null;
  }
  return { agentInput, all, revoke, dryRun, wantJson };
}

function resolveTargetCredentialRef(
  agentKey: string,
  record: Record<string, unknown>,
): { ok: true; credentialRef: string } | { ok: false; reason: string } {
  const cliProvider =
    typeof record.cliProvider === "string" ? record.cliProvider.trim() : "";
  if (cliProvider) {
    return { ok: false, reason: "cli_agent_not_applicable" };
  }

  const apiSource = typeof record.apiSource === "string" ? record.apiSource.trim() : "";
  if (apiSource && apiSource !== "custom") {
    return { ok: false, reason: `non_custom_api_source (${apiSource})` };
  }

  const rawCredentialRef =
    typeof record.credentialRef === "string" ? record.credentialRef.trim() : "";
  const rawApiKeyRef =
    typeof record.apiKeyRef === "string" ? record.apiKeyRef.trim() : "";
  const explicitRef = rawCredentialRef || rawApiKeyRef;

  if (explicitRef) {
    if (CUSTOM_API_KEY_REF_RE.test(explicitRef)) {
      return { ok: true, credentialRef: explicitRef };
    }
    return {
      ok: false,
      reason: `non_custom_api_key_credential (${explicitRef.split(":")[0] || "unknown"})`,
    };
  }

  return { ok: true, credentialRef: buildAgentApiKeyCredentialRef(agentKey) };
}

function isOwnedAgentKey(agentKey: string, userId: string): boolean {
  return agentKey.startsWith(`agent-${userId}-`);
}

function stripInlineApiKey(record: Record<string, unknown>): Record<string, unknown> {
  const { apiKey: _dropApiKey, ...rest } = record;
  return rest;
}

export async function runAgentSyncCredentialCommand(
  args: string[],
  deps: AgentCommandDeps = {},
): Promise<number> {
  const env = deps.env ?? process.env;
  const output = deps.output ?? process.stdout;

  let parsed: ParsedSyncCredentialArgs | null;
  try {
    parsed = parseSyncCredentialArgs(args);
  } catch (error) {
    output.write(`[nolo] agent sync-credential failed: ${toErrorMessage(error)}\n`);
    return 1;
  }
  if (!parsed) {
    output.write(USAGE);
    return args.includes("--help") || args.includes("-h") ? 0 : 1;
  }

  const authToken = resolveAuthToken(args, env);
  if (!authToken) {
    output.write(
      "[nolo] agent sync-credential requires an auth token. Run `nolo login` or set AUTH_TOKEN.\n",
    );
    return 1;
  }
  const userId = parseUserIdFromAuthToken(authToken);
  if (!userId) {
    output.write("[nolo] agent sync-credential could not read userId from AUTH_TOKEN.\n");
    return 1;
  }

  const db = deps.db ?? (await getReadableCliDb(output));
  const fetchImpl = deps.fetchImpl ?? fetch;
  const fallbackFetchImpl = deps.fallbackFetchImpl;
  const explicitServer =
    readOption(args, "--server-url") ||
    readOption(args, "--server");
  const defaultServerUrl = resolveServerUrl(args, env);

  type TargetEntry = {
    agentKey: string;
    serverUrl: string;
    record: Record<string, unknown>;
  };

  const targets: TargetEntry[] = [];
  try {
    if (parsed.all) {
      const rawRecords = await queryUserRecords({
        authToken,
        fallbackFetchImpl,
        fetchImpl,
        serverUrl: defaultServerUrl,
        userId,
        type: "agent",
      });
      for (const raw of rawRecords) {
        if (!raw || typeof raw !== "object") continue;
        const record = raw as Record<string, unknown>;
        if (isTombstoneRecord(record)) continue;
        const key =
          (typeof record.dbKey === "string" && record.dbKey.trim()) ||
          (typeof record.key === "string" && record.key.trim()) ||
          "";
        if (!key || !isOwnedAgentKey(key, userId)) continue;
        targets.push({ agentKey: key, serverUrl: defaultServerUrl, record });
      }
    } else {
      const resolved = await resolveAgentRecordFromHybridStore({
        agentInput: parsed.agentInput!,
        cliArgs: args,
        env,
        db,
        fetchImpl,
        fallbackFetchImpl,
      });
      if (!resolved) {
        throw new Error(`agent not found: ${parsed.agentInput}`);
      }
      if (!isOwnedAgentKey(resolved.agentKey, userId)) {
        throw new Error(
          `Refusing to sync credential for non-owned or public agent: ${resolved.agentKey}`,
        );
      }
      const serverUrl =
        explicitServer ||
        env.NOLO_SERVER ||
        env.BASE_URL
          ? defaultServerUrl
          : (typeof resolved.record?.serverOrigin === "string" && resolved.record.serverOrigin) ||
            defaultServerUrl;
      const remoteRecord = await readAgentRecord({
        agentKey: resolved.agentKey,
        authToken,
        fallbackFetchImpl,
        fetchImpl,
        serverUrl,
      });
      if (isTombstoneRecord(remoteRecord)) {
        throw new Error(`agent is deleted: ${resolved.agentKey}`);
      }
      targets.push({
        agentKey: resolved.agentKey,
        serverUrl,
        record: remoteRecord as Record<string, unknown>,
      });
    }
  } catch (error) {
    output.write(`[nolo] agent sync-credential failed: ${toErrorMessage(error)}\n`);
    return 1;
  }

  const results: SyncCredentialItemResult[] = [];
  let hasFailure = false;
  let cacheDirty = false;

  for (const target of targets) {
    const name = typeof target.record.name === "string" ? target.record.name : undefined;
    const refResolution = resolveTargetCredentialRef(target.agentKey, target.record);
    if (!refResolution.ok) {
      if (!parsed.all) {
        hasFailure = true;
        results.push({
          agentKey: target.agentKey,
          name,
          action: "failed",
          reason: refResolution.reason,
        });
      } else {
        results.push({
          agentKey: target.agentKey,
          name,
          action: "skipped",
          reason: refResolution.reason,
        });
      }
      continue;
    }

    const { credentialRef } = refResolution;
    const syncCtx = {
      currentServer: target.serverUrl.replace(/\/+$/, ""),
      authToken,
      fetchImpl: fetchImpl as typeof fetch,
    };

    if (parsed.revoke) {
      if (parsed.all && target.record.credentialSynced !== true) {
        results.push({
          agentKey: target.agentKey,
          name,
          credentialRef,
          action: "skipped",
          reason: "not_synced",
        });
        continue;
      }
      if (parsed.dryRun) {
        results.push({
          agentKey: target.agentKey,
          name,
          credentialRef,
          action: "would_revoke",
          alreadySynced: target.record.credentialSynced === true,
        });
        continue;
      }
      try {
        const deleted = await deleteServerSyncedCredential(syncCtx, credentialRef);
        if (!deleted) {
          throw new Error(`server rejected credential revoke for ${credentialRef}`);
        }
        const nextRecord: Record<string, unknown> = {
          ...stripInlineApiKey(target.record),
          credentialRef,
          credentialSynced: false,
          updatedAt: Date.now(),
        };
        await writeAgentRecord({
          agentKey: target.agentKey,
          authToken,
          fallbackFetchImpl,
          fetchImpl,
          serverUrl: target.serverUrl,
          userId,
          record: nextRecord,
          remoteIncludeApiKey: false,
        });
        await db.put(target.agentKey, {
          ...nextRecord,
          dbKey: target.agentKey,
          key: typeof nextRecord.key === "string" ? nextRecord.key : target.agentKey,
          serverOrigin: target.serverUrl,
        });
        cacheDirty = true;
        results.push({
          agentKey: target.agentKey,
          name,
          credentialRef,
          action: "revoked",
        });
      } catch (error) {
        hasFailure = true;
        results.push({
          agentKey: target.agentKey,
          name,
          credentialRef,
          action: "failed",
          reason: toErrorMessage(error),
        });
      }
      continue;
    }

    // Sync local credential to cloud.
    let secret: string | null;
    try {
      secret = await readBoundAgentCredential(credentialRef, deps.credentialBroker);
    } catch (error) {
      hasFailure = true;
      results.push({
        agentKey: target.agentKey,
        name,
        credentialRef,
        action: "failed",
        reason: `local_credential_read_failed: ${toErrorMessage(error)}`,
      });
      continue;
    }

    if (!secret || !secret.trim()) {
      if (!parsed.all) {
        hasFailure = true;
        results.push({
          agentKey: target.agentKey,
          name,
          credentialRef,
          action: "failed",
          reason: "no_local_credential",
        });
      } else {
        results.push({
          agentKey: target.agentKey,
          name,
          credentialRef,
          action: "skipped",
          reason: "no_local_credential",
        });
      }
      continue;
    }

    if (parsed.dryRun) {
      results.push({
        agentKey: target.agentKey,
        name,
        credentialRef,
        action: "would_sync",
        alreadySynced: target.record.credentialSynced === true,
      });
      continue;
    }

    try {
      const pushed = await pushServerSyncedCredential(syncCtx, credentialRef, secret);
      if (!pushed) {
        throw new Error(`server rejected credential sync for ${credentialRef}`);
      }
      const nextRecord: Record<string, unknown> = {
        ...stripInlineApiKey(target.record),
        credentialRef,
        credentialSynced: true,
        updatedAt: Date.now(),
      };
      await writeAgentRecord({
        agentKey: target.agentKey,
        authToken,
        fallbackFetchImpl,
        fetchImpl,
        serverUrl: target.serverUrl,
        userId,
        record: nextRecord,
        remoteIncludeApiKey: false,
      });
      await db.put(target.agentKey, {
        ...nextRecord,
        dbKey: target.agentKey,
        key: typeof nextRecord.key === "string" ? nextRecord.key : target.agentKey,
        serverOrigin: target.serverUrl,
      });
      cacheDirty = true;
      results.push({
        agentKey: target.agentKey,
        name,
        credentialRef,
        action: "synced",
      });
    } catch (error) {
      hasFailure = true;
      results.push({
        agentKey: target.agentKey,
        name,
        credentialRef,
        action: "failed",
        reason: toErrorMessage(error),
      });
    }
  }

  if (cacheDirty) {
    clearCliLocalRuntimePreparedAgentCache();
  }

  if (parsed.wantJson) {
    output.write(
      JSON.stringify(
        {
          ok: !hasFailure,
          mode: parsed.revoke ? "revoke" : "sync",
          dryRun: parsed.dryRun,
          serverUrl: defaultServerUrl,
          results,
        },
        null,
        2,
      ) + "\n",
    );
  } else if (results.length === 0) {
    output.write("[nolo] No owned agents found to sync.\n");
  } else {
    for (const item of results) {
      const label = item.name ? `${item.name} (${item.agentKey})` : item.agentKey;
      const suffix = item.reason ? ` — ${item.reason}` : "";
      output.write(`[nolo] ${item.action}: ${label}${suffix}\n`);
    }
  }

  return hasFailure ? 1 : 0;
}
