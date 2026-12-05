// A2-Thin Phase 6B: `nolo sync` CLI command family mapped 1:1 to the 5 consolidated RESTful APIs:
//   - nolo sync devices [--json]
//   - nolo sync revoke <deviceId> [--no-wipe] [--json]
//   - nolo sync wal-status [--json]
//   - nolo sync wal-replay [--stream user|space|dialog-messages] [--space-id <id>] [--dialog-id <id>] [--promote-home] [--json]
//   - nolo sync migrate --to <origin> [--to-token <token> | NOLO_TARGET_TOKEN] [--dry-run] [--json]

import { AUTH_TOKEN_DEVICE_ID_RE } from "core/authToken";
import { normalizeServerOrigin } from "core/serverOrigin";
import { migrateTenantBetweenNodes } from "database/sync/nodeMigrationClient";
import {
  readOption,
  resolveAuthToken,
  resolveServerUrl,
  type EnvLike,
} from "./cliEnvHelpers";

export type SyncCliAction = "devices" | "revoke" | "wal-status" | "wal-replay" | "migrate";

export interface SyncCommandDeps {
  fetchImpl?: typeof fetch;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
}

const VALUE_TAKING_FLAGS = new Set([
  "--server-url",
  "--server",
  "--token",
  "--machine-key",
  "--device-id",
  "--stream",
  "--space-id",
  "--dialog-id",
  "--to",
  "--to-token",
]);

const USAGE_BY_ACTION: Record<SyncCliAction, string> = {
  devices: "Usage: nolo sync devices [--server-url <url>] [--token <token>] [--json]",
  revoke: "Usage: nolo sync revoke <deviceId> [--no-wipe] [--server-url <url>] [--token <token>] [--json]",
  "wal-status": "Usage: nolo sync wal-status [--server-url <url>] [--token <token>] [--json]",
  "wal-replay":
    "Usage: nolo sync wal-replay [--stream user|space|dialog-messages] [--space-id <id>] [--dialog-id <id>] [--promote-home] [--json]",
  migrate:
    "Usage: nolo sync migrate --to <target-origin> [--to-token <target-token> | NOLO_TARGET_TOKEN] [--dry-run] [--json]",
};

function hasBooleanFlag(args: string[], ...flags: string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") break;
    if (flags.includes(arg)) return true;
    if (VALUE_TAKING_FLAGS.has(arg)) {
      i += 1;
    }
  }
  return false;
}

function firstPositionalArg(args: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") {
      return args[i + 1];
    }
    if (arg.startsWith("--")) {
      if (!arg.includes("=") && VALUE_TAKING_FLAGS.has(arg)) {
        i += 1;
      }
      continue;
    }
    return arg;
  }
  return undefined;
}

export async function runSyncCommand(
  action: SyncCliAction,
  args: string[],
  env: EnvLike = process.env,
  deps: SyncCommandDeps = {},
): Promise<number> {
  const fetchFn = deps.fetchImpl ?? fetch;
  const out = deps.stdout ?? ((line: string) => console.log(line));
  const errOut = deps.stderr ?? ((line: string) => console.error(line));

  // Handle --help / -h BEFORE resolving auth or issuing any live HTTP requests
  if (hasBooleanFlag(args, "--help", "-h")) {
    out(USAGE_BY_ACTION[action] ?? `Usage: nolo sync ${String(action)}`);
    return 0;
  }

  const jsonOutput = hasBooleanFlag(args, "--json");
  const serverUrl = normalizeServerOrigin(resolveServerUrl(args, env));
  const token = resolveAuthToken(args, env).trim();

  if (!serverUrl) {
    errOut("Error: Missing server URL. Pass --server-url or run `nolo login`.");
    return 1;
  }
  if (!token) {
    errOut("Error: Missing auth token. Pass --token or run `nolo login`.");
    return 1;
  }

  try {
    if (action === "devices") {
      const res = await fetchFn(`${serverUrl}/api/v1/auth/devices`, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = (await res.json().catch(() => null)) as any;
      if (!res.ok) {
        errOut(`Failed to list devices (HTTP ${res.status}): ${body?.error ?? "unknown error"}`);
        return 1;
      }
      if (jsonOutput) {
        out(JSON.stringify(body, null, 2));
        return 0;
      }
      const devices = Array.isArray(body?.devices) ? body.devices : [];
      if (devices.length === 0) {
        out("No registered devices found.");
        return 0;
      }
      for (const d of devices) {
        const status = d.revokedAt ? "REVOKED" : "ACTIVE";
        out(`${d.deviceId}\t${status}\t${d.platform ?? "unknown"}\t${d.storageRole ?? "thin-cache"}\t${d.name ?? ""}`);
      }
      return 0;
    }

    if (action === "revoke") {
      const deviceId = (readOption(args, "--device-id") ?? firstPositionalArg(args) ?? "").trim();
      if (!deviceId || !AUTH_TOKEN_DEVICE_ID_RE.test(deviceId)) {
        errOut(USAGE_BY_ACTION.revoke);
        return 1;
      }
      const wipeLocalCache = !hasBooleanFlag(args, "--no-wipe");
      const res = await fetchFn(
        `${serverUrl}/api/v1/auth/devices?deviceId=${encodeURIComponent(deviceId)}&wipeLocalCache=${wipeLocalCache ? "true" : "false"}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      const body = (await res.json().catch(() => null)) as any;
      if (!res.ok) {
        errOut(`Failed to revoke device (HTTP ${res.status}): ${body?.error ?? "unknown error"}`);
        return 1;
      }
      if (jsonOutput) {
        out(JSON.stringify(body, null, 2));
      } else {
        out(`Revoked device ${deviceId} (wipeLocalCache=${wipeLocalCache}).`);
      }
      return 0;
    }

    if (action === "wal-status") {
      const res = await fetchFn(`${serverUrl}/api/v1/sync/wal`, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = (await res.json().catch(() => null)) as any;
      if (!res.ok) {
        errOut(`Failed to fetch WAL status (HTTP ${res.status}): ${body?.error ?? "unknown error"}`);
        return 1;
      }
      if (jsonOutput) {
        out(JSON.stringify(body, null, 2));
      } else {
        out(`WAL enabled=${Boolean(body?.walEnabled)} origin=${body?.localOrigin ?? "unknown"}`);
      }
      return 0;
    }

    if (action === "wal-replay") {
      const stream = (readOption(args, "--stream") ?? "user").trim();
      if (stream !== "user" && stream !== "space" && stream !== "dialog-messages") {
        errOut("Error: --stream must be one of: user | space | dialog-messages");
        return 1;
      }
      const spaceId = readOption(args, "--space-id")?.trim();
      const dialogId = readOption(args, "--dialog-id")?.trim();
      const promoteHome = hasBooleanFlag(args, "--promote-home");
      if (stream === "space" && !spaceId) {
        errOut("Error: --space-id is required when --stream space");
        return 1;
      }
      if (stream === "dialog-messages" && !dialogId) {
        errOut("Error: --dialog-id is required when --stream dialog-messages");
        return 1;
      }
      if (promoteHome && stream !== "user") {
        errOut("Error: --promote-home is only supported with --stream user");
        return 1;
      }
      const payload: Record<string, unknown> = { stream };
      if (spaceId) payload.spaceId = spaceId;
      if (dialogId) payload.dialogId = dialogId;
      if (promoteHome) payload.promoteHome = true;

      const res = await fetchFn(`${serverUrl}/api/v1/sync/wal`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => null)) as any;
      if (!res.ok) {
        errOut(`WAL replay failed (HTTP ${res.status}): ${body?.error ?? "unknown error"}`);
        return 1;
      }
      if (jsonOutput) {
        out(JSON.stringify(body, null, 2));
      } else {
        out(`WAL replay (${stream}) succeeded: imported=${body?.importedCount ?? 0}, promoted=${Boolean(body?.promotedAuthority)}.`);
      }
      return 0;
    }

    if (action === "migrate") {
      const targetOrigin = normalizeServerOrigin(readOption(args, "--to") ?? "");
      const targetToken = (
        readOption(args, "--to-token") ??
        (typeof env.NOLO_TARGET_TOKEN === "string" ? env.NOLO_TARGET_TOKEN : "")
      ).trim();
      const dryRun = hasBooleanFlag(args, "--dry-run");
      if (!targetOrigin || !targetToken) {
        errOut(USAGE_BY_ACTION.migrate);
        return 1;
      }
      const report = await migrateTenantBetweenNodes({
        sourceOrigin: serverUrl,
        targetOrigin,
        sourceToken: token,
        targetToken,
        dryRun,
        fetchImpl: fetchFn,
        onProgress: jsonOutput
          ? undefined
          : (p) => {
              errOut(
                `[migrate] ${p.phase} · records ${p.importedRecords}/${p.exportedRecords} · blobs ${p.uploadedBlobs}/${p.missingBlobs}`,
              );
            },
      });
      const failedCount = Array.isArray(report.failedBlobs) ? report.failedBlobs.length : 0;
      if (jsonOutput) {
        out(JSON.stringify(report, null, 2));
      } else if (dryRun) {
        out(`Dry-run complete: ${report.exportedRecords} records, ${report.missingBlobs} missing blobs.`);
      } else if (failedCount > 0) {
        errOut(
          `Migration completed with ${failedCount} failed blob(s): ${report.importedRecords} records imported, ${report.uploadedBlobs} blobs uploaded.`,
        );
      } else {
        out(`Migration complete: ${report.importedRecords} records imported, ${report.uploadedBlobs} blobs uploaded.`);
      }
      return !dryRun && failedCount > 0 ? 1 : 0;
    }

    errOut(`Unknown sync action: ${String(action)}`);
    return 1;
  } catch (err) {
    errOut(`Sync command error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}
