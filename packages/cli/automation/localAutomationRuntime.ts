import { toErrorMessage } from "core/errorMessage";
import { resolveServerUrlFromEnv } from "../cliEnvHelpers";
import type { RunAgentTurnOptions, RunAgentTurnResult } from "../client/agentRunTypes";
import { openLocalAutomationRepository, type LocalAutomationRepository, type LocalAutomationRecord } from "./localAutomationRepository";
import { createLocalAutomationScheduler } from "./localAutomationScheduler";

type RuntimeOptions = {
  env: NodeJS.ProcessEnv;
  scriptDir: string;
  output: RunAgentTurnOptions["output"];
};

export function createLocalAutomationExecutor({ env, scriptDir, output }: RuntimeOptions,
  runTurn: (options: RunAgentTurnOptions) => Promise<RunAgentTurnResult> = async options =>
    (await import("../client/agentRun")).runAgentTurn(options),
) {
  return async (record: LocalAutomationRecord, signal: AbortSignal) => {
    signal.throwIfAborted();
    // Deliberately supply no MCP, shell, destructive-action, or user-choice
    // confirmation channel. The local host's headless gates must fail closed.
    const result = await runTurn({
      agentName: record.ownerAgentKey, agentKey: record.ownerAgentKey,
      message: record.instruction, runtimeMode: "local", freshDialog: true,
      serverUrl: resolveServerUrlFromEnv(env), scriptDir, env, output,
      abortSignal: signal, mcpApprovalSignal: signal,
      blockDestructiveWithoutConfirmation: true,
    });
    const finished = (result.stopReason === "done" || result.stopReason === undefined) && !result.preflightBlocked &&
      (!result.emptyAssistantFallbackReason || result.emptyAssistantOutputUsable === true);
    return result.exitCode === 0 && finished && !signal.aborted
      ? { ok: true as const, dialogId: result.dialogId }
      : { ok: false as const, dialogId: result.dialogId,
        error: signal.aborted ? "automation_aborted"
          : result.preflightBlocked?.code ?? (result.exitCode !== 0 ? `local_agent_exit_${result.exitCode}`
            : `local_agent_${result.emptyAssistantFallbackReason ?? result.stopReason ?? "incomplete"}`) };
  };
}

export function createConnectorLocalAutomationScheduler(options: RuntimeOptions & { signal?: AbortSignal }) {
  // Opening the local broker is not a prerequisite for the connector session.
  // Retry opening on a future scan if the first attempt fails.
  let repository: LocalAutomationRepository | undefined;
  const getRepository = async () => repository ??= await openLocalAutomationRepository(options.env);
  return createLocalAutomationScheduler({
    env: options.env,
    signal: options.signal,
    executeAutomation: createLocalAutomationExecutor(options),
    onError: error => options.output.write(`[nolo] Local automation sweep failed: ${toErrorMessage(error)}\n`),
    repository: {
      list: async () => (await getRepository()).list(),
      get: async id => (await getRepository()).get(id),
      updateAfterSweep: async (...args) => (await getRepository()).updateAfterSweep(...args),
    },
  });
}

export async function withLocalAutomationShutdown<T>(task: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const shutdown = () => controller.abort();
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  try { return await task(controller.signal); }
  finally {
    process.off("SIGINT", shutdown);
    process.off("SIGTERM", shutdown);
  }
}
