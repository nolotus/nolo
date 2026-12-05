/**
 * transport 分支：本地 CLI 子进程（claude / codex / gemini CLI 等）
 *
 * 由 localRuntimeAdapter 原先 940 行的 resolveProviderBase 拆出，逻辑逐字保留。
 * 未命中本通道返回 null，交给 resolveLocalProvider 链上的下一条。
 */
import {
  CliProviderQuotaError,
  adoptAgyAcpSession,
  adoptSharedAgySession,
  attachExecutionStoppedPromise,
  executeAgyAcpDirectTurn,
  getAgyAcpSession,
  getExecutionStoppedPromise,
  hasSharedAgySessionHistory,
  isAgyAcpEnabled,
  isAgyAcpSharedDaemonEnabled,
  executeCli as defaultExecuteCli,
  executeCliStreaming as defaultExecuteCliStreaming,
  type CliExecuteOptions,
} from "../../../ai/agent/cliExecutor";
import {
  buildAgyAcpSessionKey,
  buildPromptForCliProvider,
  collectCliProviderImageInputs,
  extractAgyAcpTurnInput,
  isCliProviderAgent,
  resolveCliProviderName,
} from "../cliProviderHelpers";
import { type LocalCliStreamingExecutor, logLocalRuntimeDiagnostic } from "../localRuntimeDiagnostics";
import { toErrorMessage } from "core/errorMessage";
import type { CliImageInput, LocalCliExecutor } from "../localRuntimeAdapter";
import type { ProviderResolver } from "./providerResolutionContext";

export const resolveCliProviderTransport: ProviderResolver = async (ctx) => {
  const { agentConfig, deps, workspaceRoot } = ctx;
  if (isCliProviderAgent(agentConfig)) {
    if (ctx.textOnly) throw new Error("local CLI subprocess does not support isolated text-only mode");
    const provider = resolveCliProviderName(agentConfig);
    logLocalRuntimeDiagnostic("provider.selected", {
      agentKey: agentConfig.key,
      transport: "local-cli",
      apiSource: agentConfig.apiSource ?? null,
      provider,
      model: agentConfig.model ?? null,
      cwd: workspaceRoot,
    });
    return {
      transport: "local-cli",
      model: agentConfig.model || provider,
      complete: async (messages, options) => {
        const executeCli =
          deps.executeCli ?? (defaultExecuteCli as LocalCliExecutor);
        const imageUrls = collectCliProviderImageInputs(messages);
        const imageInputs: CliImageInput[] | undefined =
          imageUrls.length > 0
            ? imageUrls.map((url) => ({ source: url }))
            : undefined;
        const prompt = buildPromptForCliProvider(messages);
        try {
          const reasoningEffortRaw = agentConfig.reasoning_effort;
          const reasoningEffort =
            reasoningEffortRaw === "low" ||
            reasoningEffortRaw === "medium" ||
            reasoningEffortRaw === "high" ||
            reasoningEffortRaw === "xhigh" ||
            reasoningEffortRaw === "max" ||
            reasoningEffortRaw === "ultra"
              ? reasoningEffortRaw
              : undefined;
          const cliOptions: CliExecuteOptions = {
            ...(agentConfig.model ? { model: agentConfig.model } : {}),
            ...(reasoningEffort ? { reasoningEffort } : {}),
            ...(typeof options?.timeoutMs === "number"
              ? { timeout: options.timeoutMs }
              : {}),
            ...(options?.signal ? { signal: options.signal } : {}),
            ...(options?.onToolEvent ? { onToolEvent: options.onToolEvent } : {}),
            ...(typeof options?.toolEventRound === "number"
              ? { toolEventRound: options.toolEventRound }
              : {}),
            cwd: workspaceRoot,
            yolo: true,
            env: deps.env,
            ...(imageInputs ? { imageInputs } : {}),
          };
          // Never silently escape a partially injected executor into a real process.
          // Production (no executor injection) still uses native CLI streaming.
          if (options?.onTextDelta && deps.executeCli && !deps.executeCliStreaming) {
            throw new Error("Streaming requests with an injected executeCli require executeCliStreaming");
          }

          // agy 在非注入执行器且未禁用 ACP 时，直连常驻 `agy acp` 会话：
          // - 复用预热/常驻进程，免去每轮冷启动 `agy --print`；
          // - 首轮后只发增量 user 消息，不重放历史与 Nolo 本地工具说明；
          // - 实时透传 thinking（onReasoningDelta）与工具状态（onToolEvent）。
          const useAgyAcp =
            provider === "agy" &&
            !deps.executeCli &&
            !deps.executeCliStreaming &&
            isAgyAcpEnabled(deps.env);

          if (useAgyAcp) {
            const pendingKey = buildAgyAcpSessionKey({
              agentKey: agentConfig.key,
              cwd: workspaceRoot,
            });
            const sessionKey = buildAgyAcpSessionKey({
              dialogId: options?.dialogId,
              agentKey: agentConfig.key,
              cwd: workspaceRoot,
            });
            const useSharedDaemon = isAgyAcpSharedDaemonEnabled(deps.env);
            if (options?.dialogId) {
              if (useSharedDaemon) {
                adoptSharedAgySession(pendingKey, sessionKey);
              } else {
                adoptAgyAcpSession(pendingKey, sessionKey);
              }
            }
            const hasExistingHistory = useSharedDaemon
              ? hasSharedAgySessionHistory(sessionKey)
              : getAgyAcpSession(sessionKey, {
                  cwd: workspaceRoot,
                  env: deps.env,
                  model: agentConfig.model || undefined,
                  reasoningEffort,
                  yolo: true,
                }).hasHistory();
            const { systemPrompt, input } = extractAgyAcpTurnInput(messages, {
              hasExistingHistory,
              agentSystemPrompt:
                typeof (agentConfig as { prompt?: unknown }).prompt === "string"
                  ? (agentConfig as { prompt?: string }).prompt
                  : undefined,
            });
            const result = await executeAgyAcpDirectTurn(sessionKey, input, {
              ...cliOptions,
              ...(systemPrompt ? { systemPrompt } : {}),
              ...(options?.onTextDelta ? { onChunk: options.onTextDelta } : {}),
              ...(options?.onReasoningDelta
                ? { onThoughtChunk: options.onReasoningDelta }
                : {}),
            });
            const outcome = {
              content: result.text,
              model: agentConfig.model || provider,
              raw: result.raw,
              ...(result.usage ? { usage: result.usage } : {}),
            };
            const stopped = getExecutionStoppedPromise(result);
            return stopped ? attachExecutionStoppedPromise(outcome, stopped) : outcome;
          }

          const executeCliStreaming =
            deps.executeCliStreaming ??
            (defaultExecuteCliStreaming as LocalCliStreamingExecutor);
          const result = options?.onTextDelta
            ? await executeCliStreaming(provider, prompt, {
                ...cliOptions,
                onChunk: options.onTextDelta,
              })
            : await executeCli(provider, prompt, cliOptions);
          // usage 已在 CliExecuteResult 契约里（唯一真源见 ai/agent/cliExecutor），
          // 直接透传，供上层替代 estimateMissingUsage 的估算。
          const outcome = {
            content: result.text,
            model: agentConfig.model || provider,
            raw: result.raw,
            ...(result.usage ? { usage: result.usage } : {}),
          };
          const stopped = getExecutionStoppedPromise(result);
          return stopped ? attachExecutionStoppedPromise(outcome, stopped) : outcome;
        } catch (error) {
          // 保留配额限额错误，让上层（派发者 / supervisor / PM fallback）能快速识别并换另一个 agent 重派
          if (error instanceof CliProviderQuotaError) {
            throw error;
          }
          const message = toErrorMessage(error);
          throw new Error(
            `Local CLI provider "${provider}" is unavailable or failed: ${message}`,
            { cause: error },
          );
        }
      },
    };
  }
  return null;
};
