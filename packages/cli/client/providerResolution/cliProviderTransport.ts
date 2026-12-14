/**
 * transport 分支：本地 CLI 子进程（7 个 ACP provider 常驻会话，以及 claude stream-json / codex app-server 等）
 *
 * 由 localRuntimeAdapter 原先 940 行的 resolveProviderBase 拆出，逻辑逐字保留并补齐 ACP 与 Direct API 对齐能力。
 * 未命中本通道返回 null，交给 resolveLocalProvider 链上的下一条。
 */
import {
  CliProviderQuotaError,
  adoptAgyAcpSession,
  adoptClaudeStreamJsonSession,
  adoptCodexAppServerSession,
  adoptSharedAgySession,
  attachExecutionStoppedPromise,
  detectCliProviderQuotaLimit,
  executeAgyAcpDirectTurn,
  executeAgyAcpOneShot,
  executeClaudeStreamJson,
  executeClaudeStreamJsonOneShot,
  executeCodexAppServer,
  executeCodexAppServerOneShot,
  getAgyAcpSession,
  getExecutionStoppedPromise,
  hasClaudeStreamJsonSessionHistory,
  hasCodexAppServerSessionHistory,
  hasSharedAgySessionHistory,
  isAcpCliProvider,
  isAgyAcpSharedDaemonEnabled,
  isAutoNoloAcpMcpEnabled,
  isClaudeStreamJsonEnabled,
  isCodexAppServerEnabled,
  isProviderAcpEnabled,
  loadPersistedAcpSession,
  materializeAcpAgentSkillsDir,
  resolveAgyAcpMcpServers,
  tryResumeAgyAcpSession,
  tryResumeClaudeStreamJsonSession,
  tryResumeCodexAppServerSession,
  tryResumeSharedAgySession,
  executeCli as defaultExecuteCli,
  executeCliStreaming as defaultExecuteCliStreaming,
  type AcpCliProvider,
  type AcpPermissionChoice,
  type AcpPermissionHandler,
  type AcpPermissionRequest,
  type AcpPlanEntry,
  type AcpToolFencePolicy,
  type CliExecuteOptions,
  type CliExecuteResult,
} from "../../../ai/agent/cliExecutor";
import { updatePersistedAcpSessionCursor } from "../../../ai/agent/executors/acpSessionStore";
import { resolveModelTier } from "../../../ai/agent/dispatchSelectionPolicy";
import {
  resolveAvailabilityAction,
  resolveCredentialKeyWithFallback,
} from "../../../ai/agent/agentAvailabilityShared";
import {
  clearCredentialAvailability,
  markCredentialUnavailable,
} from "../../../agent-runtime/credentialAvailability";
import { PLATFORM_HOSTED_MUSE_EMBER_1_1_MODEL } from "../../../ai/llm/platformHostedRoutingTable";
import {
  canUsePlatformChatProvider,
  hasDirectOpenAiCompatibleProvider,
} from "../../../agent-runtime/platformChatProvider";
import {
  buildAgyAcpSessionKey,
  buildPromptForCliProvider,
  collectCliProviderImageInputs,
  collectCliProviderResourceInputs,
  extractAgyAcpTurnInput,
  isCliProviderAgent,
  resolveCliProviderName,
} from "../cliProviderHelpers";
import { extractAgentToolFence } from "../../../ai/agent/localCliAdoption";
import { dedupeResourceInputs } from "../../../ai/agent/cliResourceInputs";
import { type LocalCliStreamingExecutor, logLocalRuntimeDiagnostic } from "../localRuntimeDiagnostics";
import { toErrorMessage } from "core/errorMessage";
import type { AgentRuntimeCompleteOptions } from "../../../agent-runtime/hostAdapter";
import type { CliImageInput, LocalCliExecutor } from "../localRuntimeAdapter";
import { resolveDirectOpenAiCompatibleTransport } from "./directOpenAiCompatibleTransport";
import { resolvePlatformProxyTransport } from "./platformProxyTransport";
import type { ProviderResolutionContext, ProviderResolver } from "./providerResolutionContext";

function buildHostPermissionBridge(args: {
  onActionGate?: AgentRuntimeCompleteOptions["onActionGate"];
  confirmDestructiveAction?: ProviderResolutionContext["deps"]["confirmDestructiveAction"];
}): AcpPermissionHandler | undefined {
  const { onActionGate, confirmDestructiveAction } = args;
  if (!onActionGate && !confirmDestructiveAction) return undefined;

  return async (req: AcpPermissionRequest): Promise<AcpPermissionChoice> => {
    const gateId = `acp-perm-${req.toolCallId ?? Date.now().toString(36)}`;
    const bodyLines = [
      req.command ? `Command: ${req.command}` : "",
      req.path ? `Path: ${req.path}` : "",
    ].filter(Boolean);
    const body = bodyLines.length > 0 ? bodyLines.join("\n") : undefined;

    if (onActionGate) {
      const gateResult = await onActionGate({
        id: gateId,
        kind: "confirm",
        tool: req.toolName,
        toolName: req.toolName,
        toolCallId: req.toolCallId ?? gateId,
        action: req.acpKind ?? "execute",
        title: req.title,
        ...(body ? { body } : {}),
        ...(req.command ? { command: req.command } : {}),
      } as Parameters<NonNullable<AgentRuntimeCompleteOptions["onActionGate"]>>[0]);

      const meta = (gateResult as { metadata?: Record<string, unknown> } | undefined)?.metadata;
      const gateStatus = (meta?.actionGateResult as { status?: unknown; scope?: unknown } | undefined)?.status;
      const trustSession =
        (meta?.actionGateResult as { scope?: unknown } | undefined)?.scope === "session" ||
        meta?.sessionApproved === true;
      if (gateStatus === "completed") {
        return trustSession ? "allow_always" : "allow_once";
      }
      return "reject";
    }

    if (confirmDestructiveAction) {
      const decision = await confirmDestructiveAction({
        id: gateId,
        tool: req.toolName,
        action: req.acpKind ?? "execute",
        title: req.title,
        ...(body ? { body } : {}),
        ...(req.command ? { command: req.command } : {}),
      });
      const approved = typeof decision === "boolean" ? decision : decision.approved === true;
      return approved ? "allow_once" : "reject";
    }

    return "reject";
  };
}

function isAcpCapableCliProvider(
  provider: string,
  env: Record<string, string | undefined> | undefined,
): provider is AcpCliProvider {
  return isAcpCliProvider(provider) && isProviderAcpEnabled(provider, env);
}

function hasAcpMockBinOverride(
  acpProvider: AcpCliProvider,
  env: Record<string, string | undefined> | undefined,
): boolean {
  const envVar = `${acpProvider.toUpperCase()}_BIN`;
  return Boolean(env?.[envVar]?.trim() || process.env[envVar]?.trim());
}

function buildResidentPlanUpdateHandler(
  provider: string,
  options: AgentRuntimeCompleteOptions | undefined,
): ((entries: AcpPlanEntry[]) => void) | undefined {
  if (!options?.onToolEvent) return undefined;
  return (entries) => {
    const active = entries.find((e) => e.status === "in_progress") ?? entries[0];
    if (!active) return;
    const doneCount = entries.filter((e) => e.status === "completed").length;
    options.onToolEvent?.({
      type: "tool-result",
      round: options.toolEventRound ?? 1,
      toolCallId: `acp-plan-${doneCount}-${entries.length}`,
      toolName: "updatePlan",
      summary: `Plan (${doneCount}/${entries.length}): ${active.content}`,
      metadata: {
        source: "cli-external",
        cliProvider: provider,
        acpPlan: entries,
      },
    });
  };
}

function buildResidentOutcome(
  result: CliExecuteResult,
  model: string,
) {
  return {
    content: result.text,
    model,
    raw: result.raw,
    ...(result.usage ? { usage: result.usage } : {}),
    ...(result.reasoningText ? { reasoning_content: result.reasoningText } : {}),
    ...(result.toolTrace && result.toolTrace.length > 0
      ? { toolCallCount: result.toolTrace.length }
      : {}),
    ...(result.acpSessionId ? { acpSessionId: result.acpSessionId } : {}),
    ...(result.plan ? { acpPlan: result.plan } : {}),
  };
}

async function resolveTextOnlyFallbackForCliAgent(
  ctx: ProviderResolutionContext,
  provider: string,
): Promise<ReturnType<ProviderResolver>> {
  const { agentConfig, deps, workspaceRoot } = ctx;

  // 1. 零平台扣费 · 本地直连自定义/Flash API 优先（不硬编码模型名，交给 resolveCliOpenAiProviderConfig 解析默认模型）。
  if (hasDirectOpenAiCompatibleProvider(deps.env)) {
    const explicitOpenAiModel = deps.env?.OPENAI_MODEL?.trim();
    const directCtx: ProviderResolutionContext = {
      ...ctx,
      textOnly: true,
      additionalToolNames: [],
      activeAgentToolNames: [],
      agentConfig: {
        key: agentConfig.key,
        name: agentConfig.name,
        apiSource: "custom",
        provider: "openai",
        model: explicitOpenAiModel || undefined,
        toolNames: [],
        prompt: "",
      },
    };
    const resolved = await resolveDirectOpenAiCompatibleTransport(directCtx);
    return { ...resolved, textOnly: true as const };
  }

  // 2. 零平台扣费 · 零工具硬围栏沙盒一次性 ACP 会话：自动降到最便宜模型 + low 思考档。
  if (!deps.executeCli && !deps.executeCliStreaming && isAcpCapableCliProvider(provider, deps.env)) {
    return {
      transport: "local-cli",
      textOnly: true as const,
      model: agentConfig.model || provider,
      complete: async (messages, options) => {
        const prompt = buildPromptForCliProvider(messages);
        const result = await executeAgyAcpOneShot(prompt, {
          acpProvider: provider,
          preferCheapModel: true,
          reasoningEffort: "low",
          ...(typeof options?.timeoutMs === "number" ? { timeout: options.timeoutMs } : {}),
          ...(options?.signal ? { signal: options.signal } : {}),
          ...(options?.onTextDelta ? { onChunk: options.onTextDelta } : {}),
          cwd: workspaceRoot,
          env: deps.env,
          yolo: false,
          mcpServers: [],
          autoNoloMcp: { enabled: false },
          toolFence: { disallowAllTools: true },
        });
        return {
          content: result.text,
          model: agentConfig.model || provider,
          raw: result.raw,
          finish_reason: "stop",
          stream_complete: true,
          ...(result.usage ? { usage: result.usage } : {}),
        };
      },
    };
  }

  // 3. 平台代理轻模型兜底（仅在前两项不可用时使用）。
  if (canUsePlatformChatProvider(deps.env)) {
    const platformCtx: ProviderResolutionContext = {
      ...ctx,
      textOnly: true,
      additionalToolNames: [],
      activeAgentToolNames: [],
      agentConfig: {
        key: agentConfig.key,
        name: agentConfig.name,
        apiSource: "platform",
        provider: "nolo",
        model: PLATFORM_HOSTED_MUSE_EMBER_1_1_MODEL,
        useServerProxy: true,
        toolNames: [],
        prompt: "",
      },
    };
    const resolved = await resolvePlatformProxyTransport(platformCtx);
    if (resolved) {
      return { ...resolved, textOnly: true as const };
    }
  }

  throw new Error("local CLI subprocess does not support isolated text-only mode");
}

export const resolveCliProviderTransport: ProviderResolver = async (ctx) => {
  const { agentConfig, deps, workspaceRoot, serverUrl, authToken } = ctx;
  if (isCliProviderAgent(agentConfig)) {
    const provider = resolveCliProviderName(agentConfig);
    if (ctx.textOnly) {
      return resolveTextOnlyFallbackForCliAgent(ctx, provider);
    }
    logLocalRuntimeDiagnostic("provider.selected", {
      agentKey: agentConfig.key,
      transport: "local-cli",
      apiSource: agentConfig.apiSource ?? null,
      provider,
      model: agentConfig.model ?? null,
      cwd: workspaceRoot,
    });
    const rawRecord = (agentConfig.rawRecord ?? agentConfig) as Record<string, unknown>;
    const explicitYolo =
      typeof rawRecord.yolo === "boolean"
        ? rawRecord.yolo
        : deps.env?.NOLO_AGY_ACP_YOLO === "0" || deps.env?.NOLO_AGY_ACP_YOLO === "false"
          ? false
          : true;
    const interactiveApproval =
      deps.env?.NOLO_AGY_ACP_INTERACTIVE_APPROVAL === "1" ||
      deps.env?.NOLO_AGY_ACP_INTERACTIVE_APPROVAL === "true" ||
      explicitYolo === false;
    const toolFence = extractAgentToolFence(agentConfig);
    const materializedSkillDir = materializeAcpAgentSkillsDir({
      agentKey: agentConfig.key,
      agentConfig,
      workspaceRoot,
      env: deps.env,
    });
    const addDirs = materializedSkillDir ? [materializedSkillDir] : undefined;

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
        const collectedResourceInputs = collectCliProviderResourceInputs(messages);
        const optionResourceInputs = (
          options as { resourceInputs?: CliExecuteOptions["resourceInputs"] } | undefined
        )?.resourceInputs;
        const mergedResourceInputs = dedupeResourceInputs([
          ...collectedResourceInputs,
          ...(optionResourceInputs ?? []),
        ]);
        const prompt = buildPromptForCliProvider(messages);
        const credKey =
          resolveCredentialKeyWithFallback(agentConfig as unknown as Record<string, unknown>) ??
          `cli:${provider}`;
        const availEnv: NodeJS.ProcessEnv = deps.env?.NOLO_HOME
          ? { ...process.env, NOLO_HOME: deps.env.NOLO_HOME }
          : process.env;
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
            ...(options?.signal ? { signal: options.signal } : {}),
            ...(options?.onToolEvent ? { onToolEvent: options.onToolEvent } : {}),
            ...(typeof options?.toolEventRound === "number"
              ? { toolEventRound: options.toolEventRound }
              : {}),
            cwd: workspaceRoot,
            yolo: explicitYolo,
            env: deps.env,
            ...(imageInputs ? { imageInputs } : {}),
            ...(mergedResourceInputs.length > 0 ? { resourceInputs: mergedResourceInputs } : {}),
          };
          // Never silently escape a partially injected executor into a real process.
          // Production (no executor injection) still uses native CLI streaming.
          if (options?.onTextDelta && deps.executeCli && !deps.executeCliStreaming) {
            throw new Error("Streaming requests with an injected executeCli require executeCliStreaming");
          }

          // 7 个 ACP provider 以及 claude stream-json / codex app-server 在非注入执行器且未禁用时，
          // 直连常驻双向会话：
          // - 复用预热/常驻进程与持久化会话恢复，免去每轮冷启动；
          // - 自动挂载 Nolo `/mcp` 平台工具面与 Agent 专属技能目录；
          // - 首轮后只发增量 user 消息，实时透传 thinking、工具状态、plan 步骤与交互审批。
          const hasNoInjectedExecutors = !deps.executeCli && !deps.executeCliStreaming;
          const useResidentAcp =
            hasNoInjectedExecutors && isAcpCapableCliProvider(provider, deps.env);
          const useResidentClaude =
            hasNoInjectedExecutors &&
            provider === "claude" &&
            isClaudeStreamJsonEnabled(deps.env);
          const useResidentCodex =
            hasNoInjectedExecutors &&
            provider === "codex" &&
            isCodexAppServerEnabled(deps.env);

          if (useResidentAcp || useResidentClaude || useResidentCodex) {
            const pendingKey = buildAgyAcpSessionKey({
              agentKey: agentConfig.key,
              cwd: workspaceRoot,
            });
            const sessionKey = buildAgyAcpSessionKey({
              dialogId: options?.dialogId,
              agentKey: agentConfig.key,
              cwd: workspaceRoot,
            });
            const resolvedMcpServers =
              toolFence?.disallowAllTools === true
                ? []
                : resolveAgyAcpMcpServers(
                    undefined,
                    deps.env,
                    serverUrl && authToken ? { serverUrl, authToken } : undefined,
                  );
            const resumeMcpOption =
              resolvedMcpServers.length > 0 ? { mcpServers: resolvedMcpServers } : {};
            const baseResumeConfig = {
              cwd: workspaceRoot,
              ...(addDirs ? { addDirs } : {}),
              env: deps.env,
              model: agentConfig.model || undefined,
              reasoningEffort,
              yolo: explicitYolo,
              ...(toolFence ? { toolFence } : {}),
              ...resumeMcpOption,
            };

            let hasExistingHistory = false;
            if (useResidentAcp) {
              const acpProvider: AcpCliProvider = provider;
              const hasMockBin = hasAcpMockBinOverride(acpProvider, deps.env);
              const useSharedDaemon = isAgyAcpSharedDaemonEnabled(deps.env, acpProvider) && !hasMockBin;
              if (options?.dialogId) {
                if (useSharedDaemon) {
                  adoptSharedAgySession(pendingKey, sessionKey, acpProvider);
                } else {
                  adoptAgyAcpSession(pendingKey, sessionKey);
                }
              }
              hasExistingHistory = useSharedDaemon
                ? hasSharedAgySessionHistory(sessionKey, acpProvider)
                : getAgyAcpSession(sessionKey, {
                    acpProvider,
                    cwd: workspaceRoot,
                    ...(addDirs ? { addDirs } : {}),
                    env: deps.env,
                    model: agentConfig.model || undefined,
                    reasoningEffort,
                    yolo: explicitYolo,
                    ...resumeMcpOption,
                  }).hasHistory();

              if (!hasExistingHistory && options?.dialogId) {
                const resumeConfig = { acpProvider, ...baseResumeConfig };
                hasExistingHistory = useSharedDaemon
                  ? await tryResumeSharedAgySession(sessionKey, resumeConfig)
                  : await tryResumeAgyAcpSession(sessionKey, resumeConfig);
              }
            } else if (useResidentClaude) {
              if (options?.dialogId) {
                adoptClaudeStreamJsonSession(pendingKey, sessionKey);
              }
              hasExistingHistory = hasClaudeStreamJsonSessionHistory(sessionKey);
              if (!hasExistingHistory && options?.dialogId) {
                hasExistingHistory = await tryResumeClaudeStreamJsonSession(sessionKey, {
                  ...baseResumeConfig,
                  ...(serverUrl && authToken && toolFence?.disallowAllTools !== true
                    ? { autoNoloMcp: { serverUrl, authToken } }
                    : {}),
                });
              }
            } else {
              if (options?.dialogId) {
                adoptCodexAppServerSession(pendingKey, sessionKey);
              }
              hasExistingHistory = hasCodexAppServerSessionHistory(sessionKey);
              if (!hasExistingHistory && options?.dialogId) {
                hasExistingHistory = await tryResumeCodexAppServerSession(sessionKey, {
                  ...baseResumeConfig,
                  ...(serverUrl && authToken && toolFence?.disallowAllTools !== true
                    ? { autoNoloMcp: { serverUrl, authToken } }
                    : {}),
                });
              }
            }

            const isStateless = options?.dialogId === "ephemeral";
            const persistedSession =
              options?.dialogId && !isStateless
                ? loadPersistedAcpSession(sessionKey, deps.env)
                : null;
            const modelTier = resolveModelTier(agentConfig.model);
            const hasAutoMcp = Boolean(serverUrl && authToken && isAutoNoloAcpMcpEnabled(deps.env));
            const { systemPrompt, input, nextSyncedNonSystemCount } = extractAgyAcpTurnInput(messages, {
              hasExistingHistory,
              agentSystemPrompt:
                typeof (agentConfig as { prompt?: unknown }).prompt === "string"
                  ? (agentConfig as { prompt?: string }).prompt
                  : undefined,
              ...(hasAutoMcp && (modelTier === "extreme" || modelTier === "complex")
                ? { injectDispatchEconomics: true }
                : {}),
              syncedNonSystemCount: persistedSession?.syncedNonSystemCount,
            });
            const onPermissionRequest = buildHostPermissionBridge({
              onActionGate: options?.onActionGate,
              confirmDestructiveAction: deps.confirmDestructiveAction,
            });
            const onPlanUpdate = buildResidentPlanUpdateHandler(provider, options);

            const residentOptions: CliExecuteOptions & { onChunk?: (chunk: string) => void } = {
              ...cliOptions,
              ...(useResidentAcp ? { acpProvider: provider } : {}),
              ...(addDirs ? { addDirs } : {}),
              ...(interactiveApproval ? { interactiveApproval: true } : {}),
              ...(onPermissionRequest ? { onPermissionRequest } : {}),
              ...(toolFence ? { toolFence } : {}),
              ...(persistedSession?.acpSessionId
                ? { resumeAcpSessionId: persistedSession.acpSessionId }
                : {}),
              ...(serverUrl && authToken && toolFence?.disallowAllTools !== true
                ? { autoNoloMcp: { serverUrl, authToken } }
                : {}),
              ...(systemPrompt ? { systemPrompt } : {}),
              ...(options?.onTextDelta ? { onChunk: options.onTextDelta } : {}),
              ...(options?.onReasoningDelta
                ? { onThoughtChunk: options.onReasoningDelta }
                : {}),
              ...(onPlanUpdate ? { onPlanUpdate } : {}),
            };

            const result = useResidentAcp
              ? await executeAgyAcpDirectTurn(sessionKey, input, residentOptions)
              : useResidentClaude
                ? await (isStateless
                    ? executeClaudeStreamJsonOneShot(input, residentOptions)
                    : executeClaudeStreamJson(sessionKey, input, residentOptions))
                : await (isStateless
                    ? executeCodexAppServerOneShot(input, residentOptions)
                    : executeCodexAppServer(sessionKey, input, residentOptions));

            if (!isStateless && options?.dialogId) {
              updatePersistedAcpSessionCursor(sessionKey, nextSyncedNonSystemCount, deps.env);
            }

            const outcome = buildResidentOutcome(result, agentConfig.model || provider);
            await clearCredentialAvailability(credKey, availEnv).catch(() => {});
            const stopped = getExecutionStoppedPromise(result);
            return stopped ? attachExecutionStoppedPromise(outcome, stopped) : outcome;
          }

          const oneShotCliOptions: CliExecuteOptions =
            typeof options?.timeoutMs === "number"
              ? { ...cliOptions, timeout: options.timeoutMs }
              : cliOptions;
          const executeCliStreaming =
            deps.executeCliStreaming ??
            (defaultExecuteCliStreaming as LocalCliStreamingExecutor);
          const result = options?.onTextDelta
            ? await executeCliStreaming(provider, prompt, {
                ...oneShotCliOptions,
                onChunk: options.onTextDelta,
              })
            : await executeCli(provider, prompt, oneShotCliOptions);
          // usage 已在 CliExecuteResult 契约里（唯一真源见 ai/agent/cliExecutor），
          // 直接透传，供上层替代 estimateMissingUsage 的估算。
          const outcome = {
            content: result.text,
            model: agentConfig.model || provider,
            raw: result.raw,
            ...(result.usage ? { usage: result.usage } : {}),
          };
          await clearCredentialAvailability(credKey, availEnv).catch(() => {});
          const stopped = getExecutionStoppedPromise(result);
          return stopped ? attachExecutionStoppedPromise(outcome, stopped) : outcome;
        } catch (error) {
          const message = toErrorMessage(error);
          if (
            error instanceof CliProviderQuotaError ||
            detectCliProviderQuotaLimit(provider, "", message, null).limited
          ) {
            const now = Date.now();
            const action = resolveAvailabilityAction(429, message, now);
            if (action.kind === "mark") {
              await markCredentialUnavailable(credKey, action.nextAvailableAt, availEnv, now).catch(() => {});
            }
          }
          // 保留配额限额错误，让上层（派发者 / supervisor / PM fallback）能快速识别并换另一个 agent 重派
          if (error instanceof CliProviderQuotaError) {
            throw error;
          }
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
