import {
  hasFlag,
  hasHelpArg,
  readOption,
  cliApiRequest,
  printCliError,
  resolveCliContext,
  outputResult,
  formatFields,
  type AppCommandDeps,
} from "./appCommandShared";
import { t } from "./tui/i18n";

const TERMINAL_DEPLOY_STATUSES = new Set([
  "done",
  "completed",
  "succeeded",
  "success",
  "failed",
  "error",
  "cancelled",
  "canceled",
  "timeout",
]);
const FAILED_DEPLOY_STATUSES = new Set(["failed", "error", "cancelled", "canceled", "timeout"]);
const DEFAULT_POLL_INTERVAL_MS = 2000;
const DEFAULT_MAX_POLLS = 300;

function printAppDeployStatusUsage() {
  process.stdout.write(`Usage:
  nolo app deploy status --job-id <id> [--watch]

Options:
  --job-id <id>        Deploy job id (required)
  --watch              Poll until status is terminal (done/failed)
  --interval-ms <ms>   Poll interval in ms (default 2000)
  --max-polls <n>      Max poll iterations when --watch is set (default 300)
  --json               Print machine-readable JSON
  --server <url>       Server to query
  --token <jwt>        Auth token. Required for reads.
`);
}

function parsePositiveIntegerFlag(raw: string | undefined, flagName: string, fallback: number): number {
  if (raw === undefined) return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid ${flagName} "${raw}". Expected a positive integer.`);
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid ${flagName} "${raw}". Expected a positive integer.`);
  }
  return parsed;
}

/**
 * 查询一次部署状态。纯 IO 封装，可被 --watch 或其他命令复用。
 */
export async function fetchDeployStatus(
  serverUrl: string,
  authToken: string,
  jobId: string,
): Promise<Record<string, unknown>> {
  return cliApiRequest({
    serverUrl,
    authToken,
    path: "/api/app/deploy/status",
    body: { jobId },
  });
}

export async function runAppDeployStatusCommand(args: string[], deps: AppCommandDeps): Promise<number> {
  if (hasHelpArg(args)) {
    printAppDeployStatusUsage();
    return 0;
  }

  const jobId = readOption(args, "--job-id")?.trim();
  if (!jobId) {
    printAppDeployStatusUsage();
    process.stderr.write(t("app.errorJobIdRequired"));
    return 1;
  }

  const shouldWatch = hasFlag(args, "--watch");
  const shouldOutputJson = hasFlag(args, "--json");

  let intervalMs: number;
  let maxPolls: number;
  try {
    intervalMs = parsePositiveIntegerFlag(
      readOption(args, "--interval-ms"),
      "--interval-ms",
      DEFAULT_POLL_INTERVAL_MS,
    );
    maxPolls = parsePositiveIntegerFlag(
      readOption(args, "--max-polls"),
      "--max-polls",
      DEFAULT_MAX_POLLS,
    );
  } catch (error) {
    printCliError(error);
    return 1;
  }

  try {
    const { serverUrl, authToken } = resolveCliContext(args, deps.env);
    let data = await fetchDeployStatus(serverUrl, authToken, jobId);

    if (shouldWatch) {
      let polls = 0;
      while (
        typeof data.status === "string" &&
        !TERMINAL_DEPLOY_STATUSES.has(data.status)
      ) {
        if (polls >= maxPolls) {
          throw new Error(`Timed out watching deploy job ${jobId} after ${maxPolls} polls (last status: ${data.status})`);
        }
        polls += 1;
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
        data = await fetchDeployStatus(serverUrl, authToken, jobId);
      }
    }

    outputResult(data, shouldOutputJson, () => {
      process.stdout.write(t("app.deployStatusTitle"));
      const fields: Array<[string, unknown]> = [
        ["jobId", data.jobId ?? jobId],
        ["status", data.status],
      ];
      if (data.summary) fields.push(["summary", data.summary]);
      if (data.url) fields.push(["url", data.url]);
      if (data.error) {
        const err = data.error as Record<string, unknown>;
        fields.push(["error", err.message ?? String(data.error)]);
      }
      process.stdout.write(formatFields(fields, "  "));
      if (Array.isArray(data.steps)) {
        process.stdout.write("\n  steps:\n");
        for (const step of data.steps as Array<Record<string, unknown>>) {
          process.stdout.write(`    - ${step.label ?? step.name ?? step.id ?? "?"}: ${step.status ?? "?"}\n`);
        }
      } else {
        process.stdout.write("\n");
      }
    });
    return typeof data.status === "string" && FAILED_DEPLOY_STATUSES.has(data.status) ? 1 : 0;
  } catch (error) {
    printCliError(error);
    return 1;
  }
}