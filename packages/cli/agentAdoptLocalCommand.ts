import { execFile } from "node:child_process";
import { ulid } from "ulid";
import {
  CLI_PROBE_BINARIES,
  buildCliProcessEnv,
} from "ai/agent/cliExecutor";
import {
  CREATABLE_CLI_PROVIDERS,
  type CliProvider,
} from "ai/agent/cliProviders";
import {
  isCliWorkAuthorizationPreset,
  planLocalCliAdoption,
  type CliWorkAuthorizationPreset,
} from "ai/agent/localCliAdoption";
import { toErrorMessage } from "core/errorMessage";
import { getReadableCliDb, type AgentCommandDeps } from "./agentCommandSupport";
import {
  listLocalCachedAgents,
  listRemoteAgentsAcrossServers,
} from "./agentListHelpers";
import {
  buildCreatedAgentRecord,
  refreshAgentRecordCache,
  writeAgentRecord,
} from "./agentRecordHelpers";
import {
  parseUserIdFromAuthToken,
  resolveAuthToken,
  resolveServerCandidates,
  resolveServerUrl,
  type EnvLike,
} from "./cliEnvHelpers";
import { clearCliLocalRuntimePreparedAgentCache } from "./client/localRuntimeAdapter";

const SAFE_BIN_RE = /^[a-zA-Z0-9._-]+$/;
const CLI_PROBE_TIMEOUT_MS = 3_000;

const USAGE_TEXT =
  "Usage: nolo agent adopt-local [--auth <readonly_guard|workspace_guarded|full_autonomous>] [--include-fast-tier] [--dry-run] [--json]\n";

export type AgentAdoptLocalDeps = AgentCommandDeps & {
  scanInstalledClis?: () => Promise<CliProvider[]>;
};

type ParsedAdoptLocalArgs = {
  help: boolean;
  dryRun: boolean;
  json: boolean;
  includeFastTier: boolean;
  authorizationPreset: CliWorkAuthorizationPreset;
};

function isBinaryOnPathAsync(
  bin: string,
  env: Record<string, string>,
): Promise<boolean> {
  if (!SAFE_BIN_RE.test(bin)) return Promise.resolve(false);
  const cmd = process.platform === "win32" ? "where" : "/bin/sh";
  const cmdArgs =
    process.platform === "win32"
      ? [bin]
      : ["-c", 'command -v -- "$1"', "sh", bin];
  return new Promise((resolve) => {
    execFile(
      cmd,
      cmdArgs,
      { env, encoding: "utf8", timeout: CLI_PROBE_TIMEOUT_MS },
      (error, stdout) => {
        resolve(!error && Boolean(stdout?.trim()));
      },
    );
  });
}

async function defaultScanInstalledClis(env: EnvLike): Promise<CliProvider[]> {
  const probeEnv = buildCliProcessEnv(env);
  const results = await Promise.all(
    CREATABLE_CLI_PROVIDERS.map(async (provider) => {
      const bins = CLI_PROBE_BINARIES[provider] ?? [];
      const checks = await Promise.all(
        bins.map((bin) => isBinaryOnPathAsync(bin, probeEnv)),
      );
      return checks.some(Boolean) ? provider : null;
    }),
  );
  return results.filter((p): p is CliProvider => p !== null);
}

function parseAdoptLocalArgs(args: string[]): ParsedAdoptLocalArgs {
  let help = false;
  let dryRun = false;
  let json = false;
  let includeFastTier = false;
  let authorizationPreset: CliWorkAuthorizationPreset = "workspace_guarded";

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--include-fast-tier") {
      includeFastTier = true;
      continue;
    }
    if (arg === "--auth" || arg.startsWith("--auth=")) {
      const value =
        arg === "--auth"
          ? args[++i]
          : arg.slice("--auth=".length);
      if (!value || value.startsWith("-")) {
        throw new Error(
          "Missing value for --auth. Expected one of: readonly_guard, workspace_guarded, full_autonomous.",
        );
      }
      if (!isCliWorkAuthorizationPreset(value)) {
        throw new Error(
          `Invalid --auth preset '${value}'. Expected one of: readonly_guard, workspace_guarded, full_autonomous.`,
        );
      }
      authorizationPreset = value;
      continue;
    }
    if (
      arg === "--token" ||
      arg === "--server" ||
      arg === "--server-url"
    ) {
      const value = args[++i];
      if (!value || value.startsWith("-")) {
        throw new Error(`Missing value for ${arg}.`);
      }
      continue;
    }
    if (
      arg.startsWith("--token=") ||
      arg.startsWith("--server=") ||
      arg.startsWith("--server-url=")
    ) {
      continue;
    }
    throw new Error(`Unknown option '${arg}'.`);
  }

  return {
    help,
    dryRun,
    json,
    includeFastTier,
    authorizationPreset,
  };
}

async function loadExistingOwnedAgents(args: {
  authToken: string;
  userId: string;
  db: NonNullable<AgentCommandDeps["db"]>;
  fetchImpl: NonNullable<AgentCommandDeps["fetchImpl"]>;
  fallbackFetchImpl?: AgentCommandDeps["fallbackFetchImpl"];
  serverUrls: string[];
}): Promise<Record<string, unknown>[]> {
  const byKey = new Map<string, Record<string, unknown>>();
  let remoteError: unknown = null;
  let localError: unknown = null;
  try {
    const remoteResult = await listRemoteAgentsAcrossServers({
      authToken: args.authToken,
      fallbackFetchImpl: args.fallbackFetchImpl,
      fetchImpl: args.fetchImpl,
      serverUrls: args.serverUrls,
      userId: args.userId,
    });
    for (const agent of remoteResult.agents) {
      byKey.set(agent.privateKey, {
        ...agent,
        dbKey: agent.privateKey,
        key: agent.privateKey,
      });
    }
  } catch (error) {
    remoteError = error;
    // Fall back to local cached agents when remote listing is unavailable.
  }

  try {
    const localAgents = await listLocalCachedAgents({
      db: args.db,
      userId: args.userId,
    });
    for (const agent of localAgents) {
      if (!byKey.has(agent.privateKey)) {
        byKey.set(agent.privateKey, {
          ...agent,
          dbKey: agent.privateKey,
          key: agent.privateKey,
        });
      }
    }
  } catch (error) {
    localError = error;
    // Local cache unavailable; continue with remote results.
  }

  if (remoteError && localError) {
    throw remoteError;
  }

  return [...byKey.values()];
}

export async function runAgentAdoptLocalCommand(
  args: string[],
  deps: AgentAdoptLocalDeps = {},
): Promise<number> {
  const env = deps.env ?? process.env;
  const output = deps.output ?? process.stdout;

  let parsed: ParsedAdoptLocalArgs;
  try {
    parsed = parseAdoptLocalArgs(args);
  } catch (error) {
    output.write(`[nolo] agent adopt-local: ${toErrorMessage(error)}\n${USAGE_TEXT}`);
    return 1;
  }

  if (parsed.help) {
    output.write(USAGE_TEXT);
    return 0;
  }

  const scanInstalled =
    deps.scanInstalledClis ?? (() => defaultScanInstalledClis(env));
  const installed = await scanInstalled();

  const authToken = resolveAuthToken(args, env);

  if (!authToken) {
    if (!parsed.dryRun && installed.length > 0) {
      output.write(
        "[nolo] agent adopt-local requires an auth token. Run `nolo login` or set AUTH_TOKEN.\n",
      );
      return 1;
    }

    const plan = planLocalCliAdoption({
      installedProviders: installed,
      existingAgents: [],
      authorizationPreset: parsed.authorizationPreset,
      includeFastTier: parsed.includeFastTier,
    });

    if (parsed.json) {
      output.write(
        `${JSON.stringify(
          {
            ok: true,
            dryRun: parsed.dryRun,
            authorizationPreset: plan.authorizationPreset,
            installedProviders: plan.installedProviders,
            ...(parsed.dryRun
              ? {
                  toCreate: plan.toCreate.map((item) => ({
                    cliProvider: item.cliProvider,
                    variant: item.variant,
                    name: item.name,
                    handle: item.handle,
                    ...(item.model ? { model: item.model } : {}),
                    authorizationPreset: item.authorizationPreset,
                  })),
                }
              : {}),
            created: [],
            skippedExisting: plan.skippedExisting,
          },
          null,
          2,
        )}\n`,
      );
      return 0;
    }

    if (plan.installedProviders.length === 0) {
      output.write("No supported local CLIs detected.\n");
      return 0;
    }

    output.write(
      `[dry-run] Detected CLIs (${plan.installedProviders.join(", ")}), preset=${plan.authorizationPreset}; would create ${plan.toCreate.length} agent(s):\n`,
    );
    for (const item of plan.toCreate) {
      output.write(`  + ${item.name} (@${item.handle})\n`);
    }
    return 0;
  }

  const userId = parseUserIdFromAuthToken(authToken);
  if (!userId) {
    output.write("[nolo] agent adopt-local could not read userId from AUTH_TOKEN.\n");
    return 1;
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const fallbackFetchImpl = deps.fallbackFetchImpl;
  const serverUrl = resolveServerUrl(args, env);
  const serverUrls = resolveServerCandidates(args, env, serverUrl);
  const db = deps.db ?? (await getReadableCliDb(output));

  let existingAgents: Record<string, unknown>[];
  try {
    existingAgents = await loadExistingOwnedAgents({
      authToken,
      userId,
      db,
      fetchImpl,
      fallbackFetchImpl,
      serverUrls,
    });
  } catch (error) {
    if (!parsed.dryRun) {
      output.write(
        `[nolo] agent adopt-local failed: ${toErrorMessage(error)}\n`,
      );
      return 1;
    }
    existingAgents = [];
  }

  const plan = planLocalCliAdoption({
    installedProviders: installed,
    existingAgents,
    authorizationPreset: parsed.authorizationPreset,
    includeFastTier: parsed.includeFastTier,
  });

  const created: Array<{
    agentKey: string;
    cliProvider: CliProvider;
    variant: "primary" | "fast";
    name: string;
    handle: string;
    model?: string;
    authorizationPreset: CliWorkAuthorizationPreset;
  }> = [];

  if (!parsed.dryRun && plan.toCreate.length > 0) {
    try {
      for (const item of plan.toCreate) {
        const agentId = ulid();
        const formAny = item.formData as Record<string, unknown>;
        const updates: Record<string, unknown> = {
          id: agentId,
          apiSource: "cli",
          cliProvider: item.cliProvider,
          name: item.name,
          handle: item.handle,
          useServerProxy: false,
          yolo: formAny.yolo,
          interactiveApproval: formAny.interactiveApproval,
          ...(item.model ? { model: item.model } : {}),
          ...(formAny.runtimeToolPolicy
            ? { runtimeToolPolicy: formAny.runtimeToolPolicy }
            : {}),
        };

        const built = await buildCreatedAgentRecord({
          cliArgs: args,
          parsed: {
            agentInput: agentId,
            updates,
            promptDoc: undefined,
            copyProviderFrom: undefined,
            verify: false,
            verifyPrompt: undefined,
            presetId: undefined,
          },
          env,
          db,
          fetchImpl,
          fallbackFetchImpl,
          authToken,
          credentialBroker: deps.credentialBroker,
          hostApproval: deps.hostApproval,
        });

        await writeAgentRecord({
          agentKey: built.agentKey,
          authToken,
          fallbackFetchImpl,
          fetchImpl,
          serverUrl: built.serverUrl,
          userId,
          record: built.nextRecord,
          remoteIncludeApiKey: !deps.hostApproval?.gateId,
        });

        await refreshAgentRecordCache({
          db,
          agentKey: built.agentKey,
          record: built.nextRecord,
          serverOrigin: built.serverUrl,
        });

        created.push({
          agentKey: built.agentKey,
          cliProvider: item.cliProvider,
          variant: item.variant,
          name: item.name,
          handle: item.handle,
          ...(item.model ? { model: item.model } : {}),
          authorizationPreset: item.authorizationPreset,
        });
      }
      clearCliLocalRuntimePreparedAgentCache();
    } catch (error) {
      output.write(
        `[nolo] agent adopt-local failed: ${toErrorMessage(error)}\n`,
      );
      return 1;
    }
  }

  if (parsed.json) {
    output.write(
      `${JSON.stringify(
        {
          ok: true,
          dryRun: parsed.dryRun,
          authorizationPreset: plan.authorizationPreset,
          installedProviders: plan.installedProviders,
          ...(parsed.dryRun
            ? {
                toCreate: plan.toCreate.map((item) => ({
                  cliProvider: item.cliProvider,
                  variant: item.variant,
                  name: item.name,
                  handle: item.handle,
                  ...(item.model ? { model: item.model } : {}),
                  authorizationPreset: item.authorizationPreset,
                })),
              }
            : {}),
          created,
          skippedExisting: plan.skippedExisting,
        },
        null,
        2,
      )}\n`,
    );
    return 0;
  }

  if (parsed.dryRun) {
    output.write(
      `[dry-run] Detected CLIs: ${plan.installedProviders.join(", ") || "none"} (auth=${plan.authorizationPreset})\n`,
    );
    output.write(
      `Would create ${plan.toCreate.length}, skipped ${plan.skippedExisting.length} existing.\n`,
    );
    for (const item of plan.toCreate) {
      output.write(`  + ${item.name} (@${item.handle})\n`);
    }
    for (const skip of plan.skippedExisting) {
      output.write(`  = ${skip.existingName || skip.cliProvider} (${skip.existingKey})\n`);
    }
    return 0;
  }

  output.write(
    `Adopted ${created.length} local CLI agent(s) (skipped ${plan.skippedExisting.length} existing, auth=${plan.authorizationPreset}).\n`,
  );
  for (const item of created) {
    output.write(`  + ${item.name} (@${item.handle}) -> ${item.agentKey}\n`);
  }
  return 0;
}
