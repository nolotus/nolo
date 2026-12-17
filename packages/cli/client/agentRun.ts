import { buildCliLocalTurnSurface } from "./localRuntimeTools";
import { resolveAgentImageInputSupport } from "../../ai/llm/agentCapabilities";
import type { ReasoningEffort } from "../../ai/agent/createAgentSchema";
import { withReasoningEffortOverride, resolveEffectiveReasoningEffortOverride } from "../../ai/agent/defaultReasoningEffort";
import { isContextOverflowText } from "../../ai/chat/parseApiError";
import { contextRefusalDiagnostics, describeContextRefusal } from "./contextRefusal";
import { isHistoryIntegrityFailure } from "../../ai/tools/agent/runFailureClass";
import { getOrCreateSharedStore } from "./localRuntimeDialog";
import { markCliUserBatchPhase } from "./localDialogRecords";
import { cliBatchPhaseFailure, resolveCliBatchIdentity, type CliBatchPhaseFailure } from "./cliBatchIdentity";
import { wrapLocalCommandWorkspaceObservation, observeLocalCommandResult, type LocalCommandObservation } from "../agentRunLocalWorkspace";
import {
  LOCAL_AGENT_CONFIG_MISSING_CODE,
  LOCAL_TURN_ABORTED_CODE,
} from "../../agent-runtime/localLoop";
import { resolveAgentRuntimeConfigFromRecord } from "../../agent-runtime/agentRecordConfig";
import {
  applyModelLayerOverride,
  type ModelLayerOverride,
} from "../../agent-runtime/modelLayerOverride";
import type { AgentRuntimeHostAdapter } from "../agentRuntimeLocal";
import {
  appendAttachmentCard,
  buildLocalAttachments,
} from "../tui/localAttachmentParts";
import type { AttachmentPart } from "../../ai/attachments/attachmentPart";
import { ENABLE_REMOTE_ATTACHMENT_PART_WRITES } from "../../chat/messages/attachmentWriteRollout";
import type { AgentRuntimeMessageContent } from "../../agent-runtime/types";
import {
  createCliLocalRuntimeAdapter,
  isBuiltinNoloAgentRef,
} from "./localRuntimeAdapter";
import { isDockerRuntimeKey } from "./localDockerWorkload";
import { resolveCliLocalRuntimeKeyCapability } from "../../ai/tools/agent/cliLocalRuntimeCapability";
import { isOAuthApiKeyRef } from "../../agent-runtime/serverProxyPolicy";
import { resolveLocalUserId } from "./cliAgentConfigHelpers";
import { resolveAuthenticatedLocalActorId } from "../../agent-runtime/localUserId";
import { persistDirectWorkMemorySource, resolvePersistedTurnUserMessageId } from "./cliTurnUserMessage";
import { resolveCliWorkContext } from "../memoryRecall";
import { isTransientFetchError } from "./localRuntimeFetchRetry";
import type {
  LocalAgentTurnInput,
} from "../../agent-runtime/localLoop";
import {
  buildTurnTokenUsage,
  formatUsage,
  platformCreditsFromUsage,
  resolveAgentContextWindow,
  resolveAgentModelIdentity,
  shouldShowUsage,
  sumPlatformCredits,
  withTurnCredits,
} from "./tokenUsage";

import {
  createCliTurnOutput,
  formatAssistantResponseForCli,
} from "./agentRunOutput";
import {
  isCliAuthorityBrokerProtocolError,
  isCliAuthorityBrokerTimeoutError,
  isCliAuthorityBrokerUnavailableError,
} from "../../database-engine/cliAuthorityBrokerClient";
import { readStreamingAgentRun } from "./agentRunStream";
import {
  pickCallerPoolIdentityFromAgentConfig,
  resolveLatchedCliCallerIsPoolTop,
} from "./callerPoolTop";
import { readCachedAgentCatalogEntries } from "../tui/agentCatalog";
import {
  describeClientVersionTooOldFailure,
  isClientVersionTooOldFailure,
} from "./clientVersionTooOldFailure";

import {
  type DispatchPlan,
  resolveAuthToken,
  resolveFileWriteGateEnabled,
  isMachineBoundLocalhostCustomProvider,
  resolveBoundMachineId,
  detectCurrentMachineId,
  isCliProviderAgentConfig,
  type AgentRunSubjectRef,
  type RunAgentTurnOptions,
  type RunAgentTurnResult,
  type TaskEvidenceInput,
} from "./agentRunTypes";

export type { RunAgentTurnOptions, RunAgentTurnResult, TaskEvidenceInput };
import { Spinner, formatElapsed } from "./agentRunSpinner";
import {
  getRunResultHeaderMeta,
  recordRunResultHeaderMeta,
  resolveResultServerMeta,
  serverOriginForDialog,
} from "../agentRunResultFile";
import {
  resolveServerPlatformToolNames,
} from "./agentRunPlatformTools";
import { isGatewayHttpStatus } from "core/gatewayHttpStatus";
import { formatCliHyperlink, resolveCliHyperlinkEnabled } from "./terminalStyles";
import { NOLO_CLIENT_VERSION_HEADER } from "core/clientVersionGate";
import { extractGoogleValidationLink } from "core/chat/validationUrl";
import { resolveClientVersion } from "../../agent-runtime/providerResolution";
import { expandCollapsedPastes } from "../../core/collapsedPaste";
import { releaseHeapPages } from "../idleHeapRelease";

import { ulid } from "ulid";
import { asOptionalTrimmedString } from "core/optionalString";
import { asTrimmedString } from "core/trimmedString";
import { toErrorMessage } from "core/errorMessage";
import {
  clearCredentialAvailability,
  readCredentialEntry,
  readEffectiveCredentialEntry,
  resolveCredentialKeyWithFallback,
} from "../credentialAvailability";
import {
  classifyFailureSubclass,
  isCapacitySaturatedRateLimit,
  isQuotaExhaustedText,
  resolveAvailabilityAction,
  resolveCredentialCandidateKeys,
} from "../../ai/agent/agentAvailabilityShared";
import { QUOTA_ERROR_PATTERNS } from "../../ai/tools/agent/quotaCircuitBreaker";
import {
  CODING_PLAN_EXHAUSTED_RE,
  matchesBalanceError,
  stripControlChars,
  stripZeroWidthChars,
} from "./balanceErrorPatterns";
import { getCliLocale, t } from "../tui/i18n";
import type { CliLocale } from "../tui/i18n";

/** Local loop is heavy; load only when a local turn actually runs. */
async function loadRunLocalAgentTurn() {
  const { runLocalAgentTurn } = await import("../agentRuntimeLocal");
  return runLocalAgentTurn;
}

type ReviewDecisionStatus = "passed" | "needs_changes" | "blocked";

// 剥离 provider 回显的调试噪音：`raw="..."` / `headers=[...]` 仅供诊断，
// 不应出现在面向用户的错误文案中。
const stripDebugNoise = (s: string) =>
  s
    .replace(/\s*raw="[\s\S]*"/g, "")
    .replace(/\s*raw=\S+/g, "")
    .replace(/\s*headers=\[[^\]]*\]/g, "")
    .replace(/\s*headers=\S+/g, "")
    .trim();

/**
 * 空 assistant 兜底标记的统一透传。
 *
 * 后台 run 结算（agentRunCommand 的 isRunResultStalledOrTruncated）依赖这两个
 * 字段区分「有正文的收尾帧缺失」与「真的没拿到输出」；两处 fold 点（成功路径
 * 与 localResult 折叠路径）此前各写一遍相同的 spread，新增字段时极易漏一处。
 * 收敛到这里后，漏转发只会发生在这一处，且 agentRunTurnCredits.test 的透传
 * 测试直接覆盖它。
 */
const pickEmptyAssistantFlags = (result: {
  emptyAssistantFallbackReason?: RunAgentTurnResult["emptyAssistantFallbackReason"];
  emptyAssistantOutputUsable?: boolean;
}): {
  emptyAssistantFallbackReason?: RunAgentTurnResult["emptyAssistantFallbackReason"];
  emptyAssistantOutputUsable?: true;
} => ({
  ...(result.emptyAssistantFallbackReason
    ? { emptyAssistantFallbackReason: result.emptyAssistantFallbackReason }
    : {}),
  ...(result.emptyAssistantOutputUsable ? { emptyAssistantOutputUsable: true as const } : {}),
});


function extractEmbeddedErrorMessage(message: string): string | undefined {
  const match = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(message);
  if (!match) return undefined;

  try {
    const decoded = JSON.parse(`"${match[1]}"`);
    if (typeof decoded !== "string" || !decoded.trim()) return undefined;
    // 控制字符（\u0000-\u001f、\u007f）在 \uXXXX 解码后会变成真实终端序列
    // （ESC 清屏 / 光标移动），provider 可控文本必须先剥离再进用户文案。
    const cleaned = decoded.replace(/[\u0000-\u001f\u007f]/g, "");
    return cleaned.trim() ? cleaned : undefined;
  } catch {
    return undefined;
  }
}

function parseEmbeddedBalanceDetails(
  message: string,
): { required: string; current: string } | undefined {
  const jsonStart = message.indexOf('{"error"');
  if (jsonStart < 0) return undefined;

  try {
    const jsonEnd = findJsonObjectEnd(message, jsonStart);
    if (jsonEnd < 0) return undefined;
    const parsed: unknown = JSON.parse(message.slice(jsonStart, jsonEnd));
    if (!parsed || typeof parsed !== "object") return undefined;
    const error = (parsed as { error?: unknown }).error;
    if (!error || typeof error !== "object") return undefined;
    const details = (error as { details?: unknown }).details;
    if (!details || typeof details !== "object") return undefined;
    const requiredBalance = (details as { requiredBalance?: unknown }).requiredBalance;
    const currentBalance = (details as { currentBalance?: unknown }).currentBalance;
    if (typeof requiredBalance !== "number" || typeof currentBalance !== "number") {
      return undefined;
    }
    // 病态数值（1e999 → Infinity、负数）只影响显示：降级回 provider 原文，
    // 而不是渲染出「需要余额 > Infinity」这类原因行（review LOW 建议采纳）。
    if (
      !Number.isFinite(requiredBalance) ||
      !Number.isFinite(currentBalance) ||
      requiredBalance <= 0
    ) {
      return undefined;
    }
    return { required: String(requiredBalance), current: String(currentBalance) };
  } catch {
    return undefined;
  }
}

export function parseContextLengthDetails(
  message: string,
): { requested?: string; max?: string } {
  let max: string | undefined;
  let requested: string | undefined;

  const maxMatch =
    message.match(/maximum context length\s+(?:is|of)\s*(\d+)/i) ??
    message.match(/maximum number of tokens allowed(?:\s*(?:is|of))?\s*[:=]?\s*(\d+)/i) ??
    message.match(/exceeds?\s+(?:the\s+)?(?:model(?:'s)?\s+)?maximum(?:\s+context)?\s+(?:length|limit|tokens?)\s*(?:is|of|:)?\s*(\d+)/i);
  if (maxMatch) {
    max = maxMatch[1];
  }

  const reqMatch = message.match(/(?:requested|resulted in|request of)\s*(\d+)/i);
  if (reqMatch) {
    requested = reqMatch[1];
  }

  return { requested, max };
}

async function resolveCurrentMachineId(options: RunAgentTurnOptions) {
  return options.currentMachineIdResolver
    ? options.currentMachineIdResolver(options.env)
    : detectCurrentMachineId(options.env);
}

function resolveRequestedRuntimeMode(options: RunAgentTurnOptions) {
  const envMode = options.env.NOLO_RUNTIME_MODE;
  if (options.runtimeMode) return options.runtimeMode;
  if (envMode === "local" || envMode === "server" || envMode === "auto")
    return envMode;
  return "auto";
}

/**
 * `--machine-shell` 在解析成 local 时的统一报错文案（CLI 与派发层共用，避免漂移）：
 * 该开关只能在绑定机器执行，本机执行请去掉它。
 */
export const MACHINE_SHELL_LOCAL_REFUSAL_MESSAGE =
  "[nolo] --machine-shell can only run on the machine bound in the agent record (runtimeBinding.machineId): a local run cannot honor it, and it never executes on this computer.\n" +
  "[nolo] Retry without --local / NOLO_RUNTIME_MODE=local, or drop --machine-shell to run on this computer.\n";

function canResolveCollapsedPasteReference(
  store: import("../../core/collapsedPaste").CollapsedPasteStore,
  content: import("../../agent-runtime/types").AgentRuntimeMessageContent,
) {
  const expand = (text: string) => expandCollapsedPastes(text, store) !== text;
  if (typeof content === "string") return expand(content);
  if (!Array.isArray(content)) return false;
  return content.some((part) => part.type === "text" && expand(part.text));
}

function buildDefaultLocalRuntimeAdapter(options: RunAgentTurnOptions) {
  return createCliLocalRuntimeAdapter({
    env: options.env,
    fetchImpl: options.fetchImpl,
    cwd: options.localRuntimeCwd,
    output: options.output,
    // TUI 显式注入的真实会话身份；缺省时 adapter 内仍回退 parentDialogId。
    ...(options.originSession ? { originSession: options.originSession } : {}),
    // 分享 OAuth agent 的 shell 会话授权（块 D）：仅 owner-required 场景生效。
    ...(options.shellGrant ? { shellGrant: options.shellGrant } : {}),
    ...(options.shellApprovalSession ? { shellApprovalSession: options.shellApprovalSession } : {}),
    ...(options.mcpConfirmation ? { mcpConfirmation: options.mcpConfirmation } : {}),
    // A background child's approval channel belongs to the host session, not the spawning turn.
    mcpApprovalSignal: options.mcpApprovalSignal ?? options.shellApprovalSession?.signal,
    ...(options.execShellApproval ? { execShellApproval: options.execShellApproval } : {}),
    // 运行位置展示（块 D）：TUI 消费 projectToolExecutionLocation 渲染工具实际
    // 执行设备/工作区；非 owner-required 场景 adapter 不回调。
    ...(options.onToolExecutionLocation
      ? { onToolExecutionLocation: options.onToolExecutionLocation }
      : {}),
    blockDestructiveWithoutConfirmation: options.blockDestructiveWithoutConfirmation,
    ...(options.confirmDestructiveAction
      ? { confirmDestructiveAction: options.confirmDestructiveAction }
      : {}),
    ...(options.requestUserChoice
      ? { requestUserChoice: options.requestUserChoice }
      : {}),
    ...(options.pastedTextStore?.items.size
      ? { pastedTextStore: options.pastedTextStore }
      : {}),
    ...(options.activityReporter
      ? { activityReporter: options.activityReporter }
      : {}),
    // runtimeKey 接线：不传下去则本地 run 的 runtimeKey 在 agentRun 层就断了
    // ——adapter 收不到 → docker workload 永不创建，非 docker 云后端也不会
    // fail-closed（死代码）。
    ...(options.runtimeKey ? { runtimeKey: options.runtimeKey } : {}),
    ...(options.dockerWorkspaceMode ? { dockerWorkspaceMode: options.dockerWorkspaceMode } : {}),
  });
}

function resolveLocalRuntimeAdapter(options: RunAgentTurnOptions) {
  return (
    options.localRuntimeAdapter ||
    options.localRuntimeAdapterFactory?.(options.env, {
      cwd: options.localRuntimeCwd,
      // 与 buildDefaultLocalRuntimeAdapter 同口径：注入式 factory 也必须拿到
      // runtimeKey，否则注入了 adapter 的本地 run 会静默丢掉 docker 语义。
      ...(options.runtimeKey ? { runtimeKey: options.runtimeKey } : {}),
      ...(options.dockerWorkspaceMode ? { dockerWorkspaceMode: options.dockerWorkspaceMode } : {}),
    }) ||
    buildDefaultLocalRuntimeAdapter(options)
  );
}

/**
 * Ephemeral / memory-only adapter wrapper. Replaces `saveTurn` with an
 * in-memory no-op (returns the turn's dialogId without writing to any store
 * or syncing to a remote server) and `loadDialogHistory` with an empty
 * history (ephemeral dialogs are never persisted, so they have no history to
 * load). Capabilities are intentionally left untouched — persistence
 * *capability* is descriptive host metadata consumed by runtime decision
 * logic (runtimeFacts/runtimeDecision); ephemeral changes *behavior* on
 * this turn, not the host's capability set. Everything else (agent config,
 * provider, tools) is unchanged so a liveness probe still exercises the real
 * runtime path — only persistence is stripped out.
 */
function wrapAdapterEphemeral(
  adapter: AgentRuntimeHostAdapter,
): AgentRuntimeHostAdapter {
  return {
    ...adapter,
    loadDialogHistory: async () => [],
    saveTurn: async (input) => ({
      dialogId: input.continueDialogId ?? "ephemeral",
    }),
  };
}

function applyEphemeralIfRequested(
  options: RunAgentTurnOptions,
  adapter: AgentRuntimeHostAdapter,
): AgentRuntimeHostAdapter {
  return options.ephemeral ? wrapAdapterEphemeral(adapter) : adapter;
}

/**
 * quick-chat 自动路由的 model 层覆盖（local 模式）：tier agent 的配置从
 * adapter 读出后，用覆盖包替换其 model 层再交给 local loop；
 * 其余 agentRef 透传，不影响 startAgentRun 子代理。
 */
function wrapLoadAgentConfigWithModelOverride(
  adapter: AgentRuntimeHostAdapter,
  targetAgentKey: string,
  override: ModelLayerOverride,
): AgentRuntimeHostAdapter {
  return {
    ...adapter,
    loadAgentConfig: async (agentRef: string) => {
      const config = await adapter.loadAgentConfig(agentRef);
      if (!config || agentRef !== targetAgentKey) return config;
      const baseRecord =
        (config as { rawRecord?: Record<string, unknown> }).rawRecord ??
        (config as unknown as Record<string, unknown>);
      return resolveAgentRuntimeConfigFromRecord(
        agentRef,
        applyModelLayerOverride(baseRecord, override),
      );
    },
  };
}

/**
 * 本次 run 的推理档覆盖（`--reasoning-effort`）：与 modelOverride 同源同形——
 * 读配置时**在内存里**替换有效 `reasoning_effort`，不写回磁盘/DB 的 agent 记录。
 *
 * 双保险：真正覆盖前再核对一次记录的真实 provider/model 与已显式档位（见
 * `resolveEffectiveReasoningEffortOverride`）。派发与子进程启动之间配置可能已变，
 * 此时宁可沿用记录里的值，也不盲目硬覆盖用户固定档位或给不支持该档的模型塞参数。
 */
function wrapLoadAgentConfigWithReasoningEffortOverride(
  adapter: AgentRuntimeHostAdapter,
  targetAgentKey: string,
  override: ReasoningEffort,
  origin: "explicit" | "difficulty",
): AgentRuntimeHostAdapter {
  return {
    ...adapter,
    loadAgentConfig: async (agentRef: string) => {
      const config = await adapter.loadAgentConfig(agentRef);
      if (!config || agentRef !== targetAgentKey) return config;
      const effective = resolveEffectiveReasoningEffortOverride({
        override,
        provider: config.provider,
        model: config.model,
        recordReasoningEffort: config.reasoning_effort,
        origin,
      });
      // 覆盖逻辑（含 rawRecord 一并覆盖）的真值在 ai/agent/defaultReasoningEffort：
      // 这里只负责「读配置时套用、不写回记录」。
      return withReasoningEffortOverride(config, effective);
    },
  };
}

/**
 * 「走所有者通道」提示的去重：**一个进程内同一个 agentKey 只打印一次**。
 *
 * 该 skip 是稳态路由而非异常，重复打印纯属噪音（2026-09-05 用户反馈）。
 * 早先按 output 对象身份去重（WeakSet），但 TUI 每轮 run 都新建 output 对象，
 * 去重永远命不中 → 用户每条消息都看一遍提示（2026-10-07 反馈）。去重键改成
 * agentKey 后与输出流的生命周期无关；CLI 单发 run 每进程只跑一次，行为不变。
 * 提示是纯 UI 通知，去重失败也不影响任何决策（调用处恒 return false，走
 * 本地 owner-proxy 链路）。
 */
const oauthChannelSkipReportedAgentKeys = new Set<string>();

/** 测试专用：清空「走所有者通道」提示的去重状态（跨用例会互相影响）。 */
export function resetOAuthChannelSkipDedupForTests(): void {
  oauthChannelSkipReportedAgentKeys.clear();
}

/**
 * 非本人所有的 OAuth 订阅 agent → 本地 owner-proxy 路由提示（纯信息）。
 *
 * 收藏 / 空间共享来的 OAuth agent（chatgpt / cursor / xai / devin）的模型调用走的是「agent 所有者」的订阅通道：CLI auto 模式下走本地
 * origin-local 链路（localRuntimeAdapter 构造 ownerOriginExecution 契约 →
 * resolveOwnerOAuthProxyTransport），模型经服务端 owner-required 准入烧分享
 * 者订阅、工具留在本机执行。整轮转服务端 loop（/api/agent/run）是**错误**
 * 路由：服务端代跑会用错执行位置、也违反 owner-origin 契约。
 *
 * 本函数只返回提示文案，不做控制流判定：命中时调用处照常进入本地 runtime
 * （fail-closed 由 owner transport 的 verifyOwnerRouteAck / adapter 的
 * origin_unavailable 保证，永不回退本机凭据、不改派其他机器、不回落服务端
 * loop）。纯本机 OAuth 认领（读本机 store 代跑）曾是隐患（2026-09 实证：收藏
 * 他人 OAuth agent 后本地跑，429 冷却连带标记收藏者自己的同凭据
 * agent），现在由 owner-required 契约杜绝。
 *
 * 所有权信号与 withResolvedRuntimeToolSurface 同源：rawRecord.userId（兼读
 * ownerUserId）；历史本地记录缺 ownerId 时维持原行为（视为自己的 agent，
 * 避免误伤本地自建 agent）。
 */
function resolveOAuthChannelOwnerSkip(
  agentConfig: Awaited<ReturnType<AgentRuntimeHostAdapter["loadAgentConfig"]>>,
  options: RunAgentTurnOptions,
): string | null {
  if (!agentConfig) return null;
  const apiKeyRef =
    typeof agentConfig.apiKeyRef === "string" ? agentConfig.apiKeyRef : undefined;
  if (!isOAuthApiKeyRef(apiKeyRef)) {
    return null;
  }
  const rawRecord =
    (agentConfig as { rawRecord?: Record<string, unknown> }).rawRecord ?? {};
  const ownerUserId =
    asOptionalTrimmedString(rawRecord.userId) ??
    asOptionalTrimmedString(rawRecord.ownerUserId);
  if (!ownerUserId) return null;
  const localUserId = resolveLocalUserId(options.env);
  if (ownerUserId === localUserId) return null;
  // 模型走分享者订阅，文件操作和命令执行仍在本机。
  // 当前配置没有可用的分享者昵称，文案用「对方」兜底，不展示内部 ID。
  const agentName =
    asOptionalTrimmedString(agentConfig.name) ??
    asOptionalTrimmedString(options.agentName) ??
    t("agentRun.sharedAgentFallbackName");
  return t("agentRun.oauthChannelOwnerSkip", agentName) + "\n";
}

async function shouldSkipAutoLocalForServerPlatformTools(
  options: RunAgentTurnOptions,
) {
  if (isBuiltinNoloAgentRef(options.agentKey)) return false;
  const adapter = resolveLocalRuntimeAdapter(options);
  if (!adapter) {
    return false;
  }
  let agentConfig;
  try {
    agentConfig = await adapter.loadAgentConfig(options.agentKey);
  } catch {
    return false;
  }
  // 所有权 gate 必须在 localRuntimeCwd 早退之前：TUI 恒传环境性 cwd 且默认
  // auto 模式，gate 放在早退之后对 TUI 主场景永不生效（review HIGH, 2026-09-05）。
  // cwd 运行仍豁免本函数其余全部 gate（显式本地语义不变）。
  // owner-required（分享者 OAuth agent）：auto 模式走本地 origin-local 链路
  // —— adapter 构造 ownerOriginExecution 契约、owner transport 把模型请求
  // 发服务端 owner-required 准入（烧分享者订阅）、工具留在本机。该路由
  // 不是「跳过本地」的理由，必须 return false 让 runAgentTurn 进入
  // runLocalAgentTurnForCli；fail-closed 由下游保证（旧服务器无 ack →
  // owner_route_unsupported；origin 不可用 → origin_unavailable），本函数
  // 不再做任何服务端 loop 回退。判定必须先于 localRuntimeCwd 早退与
  // cliProvider / runtimeBinding / serverTools 等其余 gate：分享 agent 完全
  // 可能同时命中它们（provider=agy、声明平台工具、绑了别的机器），那些 gate
  // 会把它错误地转去服务端整轮 loop 或改派绑定机——owner 路由优先一切
  // 其他 auto 决策。
  const oauthChannelOwnerSkip = resolveOAuthChannelOwnerSkip(agentConfig, options);
  if (oauthChannelOwnerSkip) {
    // 去重只影响「是否再打印一次提示」，与控制流无关：无论是否命中缓存，
    // 下面都 return false（走本地 owner-proxy）。output 缺失/非对象时照旧
    // 直接 write（退回每轮打印，不静默吞掉）。
    if (
      !options.output ||
      typeof options.output !== "object" ||
      !oauthChannelSkipReportedAgentKeys.has(options.agentKey)
    ) {
      if (options.output && typeof options.output === "object") {
        oauthChannelSkipReportedAgentKeys.add(options.agentKey);
      }
      options.output.write(oauthChannelOwnerSkip);
    }
    return false;
  }
  if (options.localRuntimeCwd) {
    return false;
  }
  if (isCliProviderAgentConfig(agentConfig)) {
    const boundMachineId = resolveBoundMachineId(agentConfig);
    if (!boundMachineId) return false;
    const currentMachineId =
      (await resolveCurrentMachineId(options))?.trim() || "";
    if (currentMachineId && currentMachineId === boundMachineId) return false;
    options.output.write(
      `[nolo] auto runtime: skipping local runtime because ${options.agentKey} is bound to ${boundMachineId}` +
        (currentMachineId ? ` and this machine is ${currentMachineId}.` : ".") +
        " Use --local explicitly to force the current machine.\n",
    );
    return true;
  }
  if (resolveBoundMachineId(agentConfig)) {
    // 平台形态的绑定 agent（apiSource=platform + runtimeBinding.machineId）：
    // 模型跑在平台、工具在绑定机器执行，本地 auto 不该在当前机器直跑
    // （本地既没有绑定机器的工具权限，也没有它的连接器）。跳过本地，
    // 走服务端 /api/agent/run → 机器连接器派发。
    const currentMachineId =
      (await resolveCurrentMachineId(options))?.trim() || "";
    const boundMachineId = resolveBoundMachineId(agentConfig);
    if (currentMachineId && currentMachineId === boundMachineId) return false;
    options.output.write(
      `[nolo] auto runtime: skipping local runtime because ${options.agentKey} is a platform agent bound to machine ${boundMachineId}` +
        (currentMachineId ? ` (this machine is ${currentMachineId}).` : ".") +
        " The server will dispatch it to the bound machine connector.\n",
    );
    return true;
  }
  if (isMachineBoundLocalhostCustomProvider(agentConfig)) {
    options.output.write(
      `[nolo] auto runtime: skipping local runtime because ${options.agentKey} is a machine-bound localhost custom provider. ` +
        "Use --local explicitly to force the current machine.\n",
    );
    return true;
  }
  const serverTools = resolveServerPlatformToolNames(agentConfig);
  if (serverTools.length === 0) return false;
  options.output.write(
    `[nolo] auto runtime: skipping local runtime because ${options.agentKey} declares server platform tools ` +
      `(${serverTools.join(", ")}). Use --local explicitly to force local workspace tools.\n`,
  );
  return true;
}

/**
 * 组装 user content：文本 + 图片像素 + durable 附件结构化 part。
 *
 * durable 消息（持久化 content）可以比 provider 发送视图多携带 `attachment`
 * part —— TUI 本机原件 = `local-file` source，含 path / machineId / workspaceRoot。
 * `AgentRuntimeMessageContent` 目前只声明 text / image_url，故此处窄化断言：运行时
 * 由 provider 边界（`composeProviderMessages` → `projectUserPartForModel`）投影成
 * 安全文本卡，定位信息永不进 provider 请求（见 providerMessageProjection.ts）。
 */
function buildUserInputContent(
  message: string,
  imageUrls: string[] = [],
  attachmentParts: readonly AttachmentPart[] = [],
): AgentRuntimeMessageContent {
  if (imageUrls.length === 0 && attachmentParts.length === 0) return message;
  return [
    ...(message.trim() ? [{ type: "text" as const, text: message }] : []),
    ...imageUrls.map((url) => ({
      type: "image_url" as const,
      image_url: { url },
    })),
    ...attachmentParts,
  ] as unknown as AgentRuntimeMessageContent;
}

function buildSubjectRefs(options: RunAgentTurnOptions) {
  const refs: AgentRunSubjectRef[] = [];
  const seen = new Set<string>();
  const pushRef = (ref: AgentRunSubjectRef) => {
    const kind = ref.kind.trim();
    const id = ref.id.trim();
    const role = ref.role?.trim();
    if (!kind || !id) return;
    const key = `${kind}\u0000${id}\u0000${role ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push({ kind, id, ...(role ? { role } : {}) });
  };
  for (const ref of options.subjectRefs ?? []) pushRef(ref);
  if (options.subjectDialogKey) {
    pushRef({
      kind: "dialog",
      id: options.subjectDialogKey,
      role: "subject",
    });
  }
  if (options.taskEvidence?.rowDbKey) {
    pushRef({
      kind: "table-row",
      id: options.taskEvidence.rowDbKey,
      role: "task",
    });
  }
  for (const artifactId of options.taskEvidence?.artifactIds ?? []) {
    pushRef({
      kind: "artifact",
      id: artifactId,
      role: "evidence",
    });
  }
  return refs.length ? refs : undefined;
}

function isMissingLocalAgentConfigError(error: unknown, agentRef: string) {
  return Boolean(
    error &&
    typeof error === "object" &&
    "code" in error &&
    (error as { code?: string; agentRef?: string }).code ===
      LOCAL_AGENT_CONFIG_MISSING_CODE &&
    (error as { code?: string; agentRef?: string }).agentRef === agentRef,
  );
}

/**
 * Detect failures raised by a provider HTTP transport. A provider transport
 * is anything that called an upstream chat-completions endpoint and got a
 * non-OK response — that includes the local runtime calling an upstream
 * directly (`local provider failed:`, `local antigravity provider failed:`,
 * `local Claude OAuth provider failed:`, `local Codex OAuth provider
 * failed:`, `gemini native tool provider failed:`) and the nolo server
 * proxying the chat request (`platform provider failed:`, `desktop platform
 * provider failed:`).
 *
 * All of these mean the *upstream* returned non-OK, NOT that the local OS
 * credential broker is broken — so they should never be reported as "fix
 * the local credential/config" unless the status is an explicit auth failure
 * (401/403).
 *
 * The regex matches the common shape `<label> provider failed: HTTP <status>`
 * shared by every adapter, so newly added transports are covered without
 * editing this function. `scripts/benchmarks/localAgentToolsetBenchmark.ts`
 * uses the same shape.
 *
 * Empty body (`{}`) is typical of a gateway 502/504, not of an application-
 * layer nolo error (which always returns a JSON `{error:{message,code}}`).
 */
const PROVIDER_HTTP_FAILED_RE =
  /(.+?)(?:\s+provider|\s+proxy) failed:\s*HTTP\s+(\d+)\b/i;

/**
 * Platform transports (nolo server proxying the request) are identified by the
 * label containing `platform provider failed` or `owner-required proxy failed`.
 * Everything else is a local transport. `desktop platform provider failed` is
 * the desktop-adapter flavor of the same platform hop and is intentionally
 * covered by this substring.
 */
const PLATFORM_TRANSPORT_RE =
  /\b(?:platform provider failed|owner-required proxy failed)\b/i;

type ProviderTransport = "local" | "platform";

type LocalRunErrorClass =
  | { kind: "generic" }
  | { kind: "history_integrity" }
  | {
      kind:
        | "auth"
        | "rejected-payload"
        | "rate-limit"
        | "transient"
        | "upstream";
      transport: ProviderTransport;
      status: number;
      /**
       * rate-limit 细分：true = 配额/余额耗尽（insufficient_quota、quota
       * reached…），重试要等配额窗口复位；缺省 = 短时限流，稍后重试即可。
       * 两类都不是本地凭证问题。
       */
      quotaExhausted?: true;
    };

/**
 * 无状态码时的限流/配额文案兜底（词表 + 否决 + 细分）。
 *
 * 背景：Devin Connect 等运行时的限流报错不带 `<label> provider failed: HTTP
 * <status>` 主形态（trailer 是 gRPC 风格 `Devin Connect upstream error
 * resource_exhausted: Reached free model rate limit...`），此前一路落进 generic
 * 分支，被误导性地提示「Fix the local credential/config」。
 *
 * 词表分两层：
 * - QUOTA_ERROR_PATTERNS（共享层单一事实来源，与 agentRunCommand 的配额熔断
 *   同一份）：429 / quota / insufficient_quota / access_terminated_error /
 *   weekly usage limit / rate limit / too many requests / 额度 / 上限 / 用尽 …
 * - 本文件补充 shared 未覆盖的形态：resource_exhausted、max_concurrent_reached、
 *   rate_limit / rate-limited（下划线/连字符变体）。
 */
const EXTRA_RATE_LIMIT_TEXT_RE =
  /\brate[\s_-]?limit(?:ed|ing|s)?\b|\bresource[_\s-]?exhausted\b|\bmax_concurrent_reached\b/i;

function looksLikeRateLimitedText(message: string): boolean {
  return (
    EXTRA_RATE_LIMIT_TEXT_RE.test(message) ||
    QUOTA_ERROR_PATTERNS.some((pattern) => pattern.test(message))
  );
}

/**
 * 认证信号（无状态码时用于否决限流判定，防止把带 credential/unauthorized/401
 * 字样的认证错误误报成限流）。刻意只认**键上**认证短语：裸 "credential" 一词
 * 不足以否决——限流文案里也可能顺带提到 credentials。
 */
const AUTH_TEXT_SIGNAL_RE =
  /\b401\b|unauthori[sz]ed|invalid[_\s-]?(?:api[_\s-]?key|token|credential)s?|(?:api[_\s-]?key|token|credential)s?[_\s-](?:invalid|expired|rejected|missing|not[_\s-]?found)|authentication[_\s-]?(?:error|failed|required)/i;

export function isAuthFailureError(error: unknown): boolean {
  if (!error) return false;
  const msg = toErrorMessage(error);
  if (!msg) return false;
  return AUTH_TEXT_SIGNAL_RE.test(msg) || classifyLocalRunError(msg).kind === "auth";
}

/**
 * 「配额/余额耗尽」细分判据（区别于短时限流）：insufficient_quota /
 * insufficient balance|credits / 余额不足，加上 403 配额判定的既有词表
 * （quota reached/exhausted、weekly usage limit、access_terminated_error、
 * quota reset at…，复用 isQuotaLimited403Body，避免再维护第三份）。
 */
const QUOTA_EXHAUSTED_EXTRA_RE =
  /insufficient[_\s-]?(?:quota|balance|credits?)|余额不足|额度已?用尽/i;

function looksLikeQuotaExhaustedText(message: string): boolean {
  // 复用共享判据（含中文「用量上限」、`usage limit reached` 等），
  // 避免这里维护一份更窄的词表把额度耗尽误报成「上游限流」。
  return isQuotaExhaustedText(message) || QUOTA_EXHAUSTED_EXTRA_RE.test(message);
}

/**
 * 兜底提取无主形态文案里的明确上游 5xx（如 Devin Connect 的
 * `Devin Connect upstream returned error 503: ...`、`status: 502`）：服务端/网关
 * 抖动不该被引导成「修本地凭证」，按 transient 语义给准确提示。
 */
const BARE_UPSTREAM_5XX_RE =
  /\bHTTP[:\s]+(5\d\d)\b|\bstatus[:\s=]+(5\d\d)\b|\breturned error\s+(5\d\d)\b/i;

/**
 * Classify a provider HTTP failure into a user-facing category.
 *
 * Status → kind mapping (applies to both local and platform transports):
 *   401 / 403          → auth            (credential/permission — legit "fix local credential";
 *                                         403 with explicit quota text → rate-limit)
 *   400 / 422          → rejected-payload (upstream rejected the *request body*; NOT a credential
 *                                         issue — e.g. `invalid tool call arguments` when a dialog
 *                                         history contains tool_calls from a different model after
 *                                         `/switch`, or any `invalid_request_error`)
 *   429                → rate-limit      (provider throttling — retry)
 *   500–599            → transient       (gateway/upstream hiccup — retry)
 *   other 4xx          → upstream        (provider-side rejection, not local config)
 *   no `HTTP <status>` → auth / rate-limit / transient by message text (text-only),
 *                        covered then only: 401/unauthorized… wording, rate-limit/quota
 *                        wording (`resource_exhausted`, `rate limit`, `insufficient_quota`,
 *                        `429`…), bare 5xx wording — generic otherwise
 *                        (genuinely local config/runtime — "fix local credential")
 */
export function classifyLocalRunError(message: string): LocalRunErrorClass {
  if (isHistoryIntegrityFailure(message)) return { kind: "history_integrity" };
  const m = message.match(PROVIDER_HTTP_FAILED_RE);
  if (m) {
    const status = Number(m[2]);
    const transport: ProviderTransport = PLATFORM_TRANSPORT_RE.test(message)
      ? "platform"
      : "local";
    const quotaExhausted = looksLikeQuotaExhaustedText(message);

    if (status === 401) {
      return { kind: "auth", transport, status };
    }
    if (status === 403) {
      return quotaExhausted
        ? { kind: "rate-limit", transport, status, quotaExhausted: true }
        : { kind: "auth", transport, status };
    }
    if (status === 400 || status === 422) {
      return { kind: "rejected-payload", transport, status };
    }
    if (status === 429) {
      return {
        kind: "rate-limit",
        transport,
        status,
        ...(quotaExhausted ? { quotaExhausted: true } : {}),
      };
    }
    if (status >= 500 && status <= 599) {
      return { kind: "transient", transport, status };
    }
    return { kind: "upstream", transport, status };
  }

  // No `<label> provider failed: HTTP <status>` shape. Several runtimes still
  // report upstream failures in their own words (Devin Connect emits gRPC-style
  // trailers), so classify what we can recognize from the text alone. Order
  // matters: auth signals first — a credential error must never be reported as
  // throttling, even when the wording mentions `credential`/`unauthorized`/401.
  const transport: ProviderTransport = PLATFORM_TRANSPORT_RE.test(message)
    ? "platform"
    : "local";
  if (AUTH_TEXT_SIGNAL_RE.test(message)) return { kind: "generic" };
  if (looksLikeRateLimitedText(message)) {
    const quotaExhausted = looksLikeQuotaExhaustedText(message);
    // 429 是语义等价码：文本命中的限流与 HTTP 429 同处置（冷却落盘 + 文案）；
    // 文案不声称上游真的返回了 HTTP 429（headline 根本不带状态码）。
    return {
      kind: "rate-limit",
      transport,
      status: 429,
      ...(quotaExhausted ? { quotaExhausted: true } : {}),
    };
  }
  const bare5xx = message.match(BARE_UPSTREAM_5XX_RE);
  if (bare5xx) {
    const status = Number(bare5xx[1] ?? bare5xx[2] ?? bare5xx[3]);
    return { kind: "transient", transport, status };
  }
  return { kind: "generic" };
}

/**
 * Hint that the rejection looks like a history-replay problem (the upstream
 * refused tool_calls / arguments carried over from a prior model), as opposed
 * to a generic 400. Detected from the upstream `error.message` /
 * `invalid_request_error` body that `describeProviderFailure` already inlined
 * into the error string.
 *
 * Keep this narrow: only fire the history-replay hint when the body explicitly
 * mentions `tool_call` arguments. A bare `invalid arguments` (e.g. Google's
 * INVALID_ARGUMENT for a bad request field) and a bare `invalid_request_error`
 * type string are NOT necessarily history-replay problems: `invalid_request_error`
 * is the generic type DeepSeek/OpenAI attach to every 400 (context overflow,
 * bad params, reasoning-replay contract…), so matching it mis-attributed
 * unrelated rejections to "/switch history". The reasoning-replay contract
 * case has its own dedicated regex + copy below.
 */
const HISTORY_REPLAY_REJECTION_RE = /invalid\s+tool\s+call\s+arguments?/i;

/**
 * Detect the DeepSeek-style thinking-mode replay contract rejection:
 * `The reasoning_content in the thinking mode must be passed back to the API.`
 * `The reasoning_text in the thinking mode must be passed back to the API.`
 * Upstream thinking models require every replayed assistant tool-call turn to
 * carry `reasoning_content`; Nolo can persist one without it when the gateway
 * omits reasoning on that round or the history came from a different model.
 * This must be checked BEFORE HISTORY_REPLAY_REJECTION_RE — its real body
 * carries `invalid_request_error`-shaped text that used to fall into the
 * generic history-replay hint and mis-attribute the cause.
 */
const REASONING_REPLAY_CONTRACT_RE = /reasoning_(?:content|text)[^.]*must be passed back/i;

/**
 * Shared framing for the five non-402 local-run failure builders below.
 * The 402 branch deliberately does not use this prefix: the TUI immediately
 * follows it with a localized balance hint, so the old bilingual scaffolding
 * made the failure line noisy and repetitive.
 *
 * Tradeoff accepted in review (MEDIUM-info, option ①): on the plain CLI /
 * headless path (options.output.write here) no hint line follows, so the 402
 * output carries no explicit top-up guidance. The extracted provider message
 * ("余额不足，无法继续访问（需要余额 > 1，当前0.923167）") is self-explanatory,
 * so the guidance duplication was dropped on purpose.
 */
const RUN_UNAVAILABLE_PREFIX = "[nolo] auto runtime: local run unavailable";
const NO_FALLBACK = "Not falling back to server.";
const SERVER_FALLBACK_HINT = "or use --server to run on the server explicitly.";

/**
 * Per-kind message builders. Each is a small pure function that returns the
 * user-facing line for one failure category. Adding a new kind (e.g. 408
 * timeout) is now a one-line entry here + the classifyLocalRunError status
 * map, instead of editing a 70-line switch body.
 */
type FailureCtx = {
  message: string;
  /** Human-readable transport label: "server chat proxy" or "local provider". */
  where: "server chat proxy" | "local provider";
  /** HTTP 语义状态码；余额块文案刻意不带状态码，故可选。 */
  status?: number;
  /** 见 LocalRunErrorClass.quotaExhausted：配额耗尽 vs 短时限流的文案细分。 */
  quotaExhausted?: true;
  /**
   * 启动期 429 兜底落盘后的冷却截止（ISO）。由 rawError.cooldownUntil 传入
   * （markStartupRateLimitCooldown 把它挂在错误对象上，沿用 localLoop 把
   * dialogId 挂错误上的既有模式）；undefined = 未命中 rate-limit 或落盘跳过。
   */
  cooldownUntil?: string;
  /**
   * VALIDATION_REQUIRED 引导要指名 Google 账号邮箱：transport 把凭证里的
   * accountId 挂到 Error.credentialAccountId 上（refresh-retry 后可能换号，
   * 故取最后实际使用的那份）。undefined = 非 antigravity 或凭证无账号信息。
   */
  credentialAccountId?: string;
};

function buildAuthFailure(ctx: FailureCtx): string {
  // 401/403 is the one case where "fix the local credential" is correct.
  // For the platform transport the credential lives on nolo.chat, not the
  // local machine, so point there instead — UNLESS the server explicitly said
  // no token was provided at all (AUTH_NO_TOKEN): then the problem is this
  // install not being logged in, not the agent's settings, and the fix text
  // must say so (run `nolo login` / set AUTH_TOKEN), matching the copy already
  // used by the non-interactive no-token path below.
  const platformNoToken =
    ctx.where === "server chat proxy" && isAuthNoTokenBody(ctx.message);

  // True no-token 401 on the platform transport: this install has neither a
  // platform login nor a usable local model credential. Replace the single
  // "run nolo login" nudge with the three working paths so a user who never
  // intends to log in still sees `nolo run` / `nolo auth`.
  //
  // The raw provider echo (`raw="{...}"` / `headers=[...]`) is debug noise: by
  // default it is stripped via stripDebugNoise, and the raw detail is only
  // re-appended when `NOLO_DEBUG=1` — the same env switch localRuntime* files
  // already use — or the more targeted `NOLO_CLI_DEBUG_DETAIL=1`.
  if (platformNoToken) {
    const guidance =
      `\n  This turn did not run: you are not logged in to Nolo and no local model credential is available.` +
      `\n    · Use the Nolo platform: /login (or run \`nolo login\` after exiting the TUI)` +
      `\n    · Use your own subscription: nolo auth chatgpt | xai | cursor` +
      `\n    · No login at all: nolo run "<task>" (runs on local Codex)`;
    // 这一支专指 AUTH_NO_TOKEN：错误体是固定的平台 JSON（字段名用户看不懂，也没有
    // 可行动信息），上面三行引导已经把该说的说完了。默认只留一行人类可读摘要，
    // 不再把整块 JSON 喷给用户；排查时用 NOLO_DEBUG=1 / NOLO_CLI_DEBUG_DETAIL=1
    // 看完整 Detail（与 stripDebugNoise 的既有开关一致）。
    const detail =
      process.env.NOLO_DEBUG === "1" || process.env.NOLO_CLI_DEBUG_DETAIL === "1"
        ? `\n  Detail: ${ctx.message}`
        : `\n  Detail: platform returned AUTH_NO_TOKEN (no authentication token provided)`;
    return (
      `${RUN_UNAVAILABLE_PREFIX} (${ctx.where} returned HTTP ${ctx.status}, no token was sent).` +
      `${guidance}${detail} ` +
      `${NO_FALLBACK} ${SERVER_FALLBACK_HINT}\n`
    );
  }

  const fix =
    ctx.where === "server chat proxy"
      ? `Check the agent's provider/api-key settings on nolo.chat`
      : `Fix the local credential/config and retry`;

  // Google 网关会周期性用一次性账号验证拦住调用
  // one-time account verification (VALIDATION_REQUIRED → HTTP 403): the OAuth
  // token is still valid, the user just needs to open validation_url in a
  // browser signed into that account. Surface it on its own line so the TUI
  // does not bury the link inside the clipped Detail blob — this exact case
  // left a user with no discoverable way to verify.
  //
  // The url is a 200+ char query string: printed verbatim it wraps over three
  // rows and a Cmd/Ctrl-click can only ever grab one of them. Render it as an
  // OSC 8 hyperlink behind a short label instead — the mouse-reporting that our
  // dialogs enable already stops terminals from resolving plain-text urls on
  // their own, so a real hyperlink is the only clickable form left. Non-TTY
  // output falls back to `label (url)` so pipes and CI logs stay copyable.
  const { url: validationUrl, text: validationText } =
    extractGoogleValidationLink(ctx.message);
  const validationLabel = validationText || "Verify your account";

  // 一次性账号验证是完全不同的一条恢复路径：凭证没坏（OAuth token 仍有效），
  // 用户缺的是「去 Google 点一下验证」。继续报 "auth rejected / Fix the local
  // credential" 会把人引向重登录这个错误动作——2026-09-26 实证：用户看到
  // credential 字眼以为 token 过期，实际只需浏览器里点一下。
  if (validationUrl) {
    const linkLine = `\n    ${formatCliHyperlink(validationUrl, validationLabel)}`;
    const rawLine = resolveCliHyperlinkEnabled()
      ? `\n    点不了就复制这行: ${validationUrl}`
      : "";
    const retryLine = `\n  验证完成后直接重试刚才的命令即可，token 不用重新登录。`;
    return (
      `${RUN_UNAVAILABLE_PREFIX} (${ctx.where} returned HTTP ${ctx.status}: Google requires a one-time account verification — your credential is fine).` +
      `\n  Open this link in a browser signed into ${ctx.credentialAccountId ? `\`${ctx.credentialAccountId}\`` : "the Google account behind this credential"}:` +
      `${linkLine}${rawLine}${retryLine}` +
      `\n  Detail: ${ctx.message} ` +
      `${NO_FALLBACK} Use --server to run on the server explicitly.\n`
    );
  }

  // owner-origin admission rejection (HTTP 403 owner_origin_mismatch): the
  // owner-required proxy could not verify *which device this run came from* —
  // the declared origin machineId has no live connector connection on the
  // owner's account, so the server has no ground truth for the machine that
  // would run the tools (server side: ownerRequiredModelAdmission). Nothing is
  // wrong with the credential or the agent's api-key settings, so the generic
  // "auth rejected / check the settings on nolo.chat" copy sends the user to
  // the wrong fix. Both signatures below are emitted only by
  // ownerOAuthProxyTransport (message label + admission error code, inlined
  // verbatim through JSON.stringify so the quotes stay unescaped), and pinning
  // the status to 403 keeps every other status on its existing branch, so this
  // cannot swallow an ordinary credential 403.
  if (
    ctx.status === 403 &&
    ctx.message.includes("owner-required proxy failed") &&
    /"code"\s*:\s*"owner_origin_mismatch"/i.test(ctx.message)
  ) {
    return (
      `${RUN_UNAVAILABLE_PREFIX} (${ctx.where} returned HTTP ${ctx.status}, this run's origin device could not be verified — no live connector connection for this machine on this server/account; owner_origin_mismatch).` +
      `\n    · Start the connector on this machine: \`nolo connect --daemon\` (\`nolo machine status\` shows whether it is online and connected to the same server)` +
      `\n    · Force a fully local run with --local (needs a local credential for this agent), or run on the server: --server` +
      `\n  Detail: ${ctx.message} ` +
      `${NO_FALLBACK} ${SERVER_FALLBACK_HINT}\n`
    );
  }

  // owner OAuth unavailable (HTTP 403 owner_oauth_unavailable): the
  // owner-required proxy failed because the agent owner's OAuth credential
  // is unavailable on the server. The credential belongs to the agent owner,
  // not this machine — telling the caller to "fix the local credential" or
  // log in again locally will not fix it. Running with --server also cannot
  // bypass this because the server route still requires the owner's OAuth token.
  if (
    ctx.status === 403 &&
    ctx.message.includes("owner-required proxy failed") &&
    /"code"\s*:\s*"owner_oauth_unavailable"/i.test(ctx.message)
  ) {
    return (
      `${RUN_UNAVAILABLE_PREFIX} (${ctx.where} returned HTTP ${ctx.status}, the agent owner's OAuth credential is unavailable on the server — ${OWNER_OAUTH_UNAVAILABLE_HINT}; owner_oauth_unavailable).` +
      `\n    · Ask the agent owner to run \`nolo auth <provider> --sync-to-server\` (or re-authenticate) / 请 owner 执行 \`nolo auth <provider> --sync-to-server\`（或重新授权）` +
      `\n    · Re-logging in on your local machine will not resolve this (the credential belongs to the agent owner, not this machine) / 你本机重新登录不会解决` +
      `\n    · Running with --server will not bypass this (server runs also require the owner's credential) / --server 也绕不过（服务端路径同样要用 owner 凭据）` +
      `\n  Detail: ${ctx.message} ` +
      `${NO_FALLBACK} ${SERVER_FALLBACK_HINT}\n`
    );
  }

  // owner grant denied or revoked (HTTP 403/401 owner_grant_denied / owner_grant_revoked):
  // the caller does not have a valid grant for this agent (sharing inactive or revoked).
  // The caller must ask the agent owner to grant or re-share access.
  if (
    (ctx.status === 403 || ctx.status === 401) &&
    ctx.message.includes("owner-required proxy failed") &&
    /"code"\s*:\s*"(?:owner_grant_denied|owner_grant_revoked)"/i.test(ctx.message)
  ) {
    const codeMatch = /"code"\s*:\s*"(owner_grant_(?:denied|revoked))"/i.exec(ctx.message);
    const code = codeMatch ? codeMatch[1].toLowerCase() : "owner_grant_denied";
    return (
      `${RUN_UNAVAILABLE_PREFIX} (${ctx.where} returned HTTP ${ctx.status}, no valid grant for this agent — 你对这个 agent 没有有效授权（分享未生效或已被撤销）; ${code}).` +
      `\n    · Ask the agent owner to re-share or grant access to this agent / 请联系 owner 重新分享或授权` +
      `\n    · Re-logging in on your local machine will not resolve this (the grant must come from the agent owner) / 你本机重新登录不会解决` +
      `\n  Detail: ${ctx.message} ` +
      `${NO_FALLBACK} ${SERVER_FALLBACK_HINT}\n`
    );
  }

  // invalid_grant（Claude grant 30 天到期最常见形态）：给出可执行的重授权指引，
  // 文案与 TUI 的就地引导共用同一句，避免两处漂移。
  if (/invalid_grant/i.test(ctx.message)) {
    return (
      `${RUN_UNAVAILABLE_PREFIX} (${ctx.where} returned HTTP ${ctx.status ?? 401}, invalid_grant).` +
      `\n  Claude grant 可能已超过 30 天，需重新授权（在 TUI 里可直接按回车运行 /auth claude）` +
      ` Detail: ${ctx.message} ` +
      `${NO_FALLBACK} ${SERVER_FALLBACK_HINT}\n`
    );
  }

  return (
    `${RUN_UNAVAILABLE_PREFIX} (${ctx.where} returned HTTP ${ctx.status}, auth rejected).` +
    ` Detail: ${ctx.message} ` +
    `${NO_FALLBACK} ${fix}, ${SERVER_FALLBACK_HINT}\n`
  );
}

export const OWNER_OAUTH_UNAVAILABLE_HINT = "是 agent 所有者的凭据问题，你本机重登无效";

export function isOwnerOAuthUnavailableError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return /owner_oauth_unavailable/i.test(msg);
}

export function isInvalidGrantError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return /invalid_grant/i.test(msg);
}

/**
 * Detect the server's "no authentication token provided" 401 body so the auth
 * failure hint can distinguish "this install never sent a token" (local login
 * problem) from "the token was sent but the agent's platform credentials are
 * wrong" (agent settings problem on nolo.chat). Matches both the parsed
 * `authCode` field and the plain message, and survives the body being inlined
 * into the error string by describeProviderFailure.
 */
export function isAuthNoTokenBody(message: string): boolean {
  return (
    /"authCode"\s*:\s*"AUTH_NO_TOKEN"/i.test(message) ||
    /no authentication token provided/i.test(message)
  );
}

function buildRejectedPayloadFailure(ctx: FailureCtx): string {
  // 400/422: the upstream rejected the request BODY. This is never a local
  // credential issue. The most common cause is replaying a dialog history
  // that contains tool_calls / reasoning produced by a different model
  // (e.g. after `/switch`), which the new provider's gateway validates more
  // strictly and rejects with `invalid tool call arguments` /
  // `invalid_request_error`.
  //
  // The reasoning-replay contract branch runs FIRST: DeepSeek thinking models
  // (e.g. via opencode-go) require every replayed assistant tool-call turn to
  // carry `reasoning_content` back to the API. One turn can lack it when the
  // upstream returned no reasoning for that round, or when the history was
  // produced by a different model. Its body is also `invalid_request_error`
  // shaped, so without this dedicated check it would be mis-attributed to the
  // generic history-replay cause.
  const looksLikeReasoningReplay = REASONING_REPLAY_CONTRACT_RE.test(ctx.message);
  const looksLikeHistoryReplay =
    !looksLikeReasoningReplay && HISTORY_REPLAY_REJECTION_RE.test(ctx.message);
  const cause = looksLikeReasoningReplay
    ? ` This is a thinking-mode replay contract violation: the history contains an assistant tool-call turn without reasoning_content, but this model requires every such turn to pass reasoning back to the API. The upstream may not have returned reasoning for that turn, or the history came from a different model.`
    : looksLikeHistoryReplay
      ? ` This usually happens when the dialog history contains tool_calls or reasoning produced by a different model/provider (e.g. after /switch); the new provider rejects that history. Start a fresh dialog, or clean the offending history.`
      : "";
  return (
    `${RUN_UNAVAILABLE_PREFIX} (${ctx.where} returned HTTP ${ctx.status}, the provider rejected the request body — this is NOT a local credential/config issue). Detail: ${ctx.message}${cause} ` +
    `${NO_FALLBACK} Use --server to run on the server explicitly, or start a fresh dialog.\n`
  );
}

/**
 * 从限流/配额报文里摘出上游给出的 retry-after / 复位时间**原文**（只做展示，
 * 不做解析换算；复位时刻的权威解析在 agentAvailabilityShared）。
 */
const RESET_HINT_UNIT =
  String.raw`(?:d(?:ays?)?|h(?:ours?|rs?)?|m(?:in(?:ute)?s?)?|s(?:ec(?:ond)?s?)?)`;
/**
 * 时长值段允许多段连写（`1h26m59s` / `5 hours` / `30 days`）；旧版 `\d[\w:-]*`
 * 在空格处截断，把 `reset in 5 hours` 只抓成 `reset in 5`，于是正文被挖成
 * `Your usage limit will hours`、显示又把裸值 5 当秒误报成 `<1 分钟`。
 */
const RESET_HINT_DURATION = String.raw`\d+(?:\.\d+)?(?:\s*${RESET_HINT_UNIT})?(?:\s*\d+(?:\.\d+)?\s*${RESET_HINT_UNIT})*`;
const RATE_LIMIT_RESET_HINT_RE = new RegExp(
  String.raw`retry[-_\s]?after\s*[:=]?\s*\d[\w:.-]*` +
    String.raw`|resets?\s+at\s+\d[\w:.-]*` +
    String.raw`|resets?\s+in\s+${RESET_HINT_DURATION}`,
  "i",
);

/**
 * 复位句必须在原串里**完整结束**才算数：后一个字符若还是字母/`-`/`:`，说明值段被
 * 截断（`resets in 2026-10-17T06:41:22Z` 只抓到 `resets in 2026`、`resets in 24-48
 * hours` 只抓到 `resets in 24`），此时宁可少显示，也不能给出错的 ETA。
 */
function findRateLimitResetHint(
  message: string,
): { raw: string; text: string; index: number } | undefined {
  const match = RATE_LIMIT_RESET_HINT_RE.exec(message);
  if (!match) return undefined;
  const end = match.index + match[0].length;
  if (/^[a-z:-]/i.test(message[end] ?? "")) return undefined;
  return { raw: match[0], text: match[0].trim(), index: match.index };
}

function extractRateLimitResetHint(message: string): string | undefined {
  return findRateLimitResetHint(message)?.text;
}

/**
 * 只有独立成句的复位句才从正文里剥掉：`… Your usage limit will reset in 5 hours`
 * 是半句，剥了会留下 `will`（旧版真实踩过），这种保留在正文里。
 */
function isStandaloneResetSentence(text: string, index: number): boolean {
  const before = text.slice(0, index).replace(/\s+$/, "");
  return before === "" || /[.。!！?？;；]$/.test(before);
}

/** 429 详情压缩上限（字符）；超出后截断并追加 `…`。 */
const RATE_LIMIT_DETAIL_MAX_CHARS = 140;

/** 上游标签（provider / model 各自）上限（字符，含 `…`）；超出后截断并追加 `…`。 */
const UPSTREAM_TAG_MAX_CHARS = 64;

/**
 * 从 `text[from]` 的 `{` / `[` 起按括号配平找配对结束位，返回结束位**后一位**；
 * 字符串内的引号 / 转义不参与配平。
 *
 * 约定（**旧三处实现的既有行为，勿「修正」**）：起点不是 `{` / `[` 时返回 -1；
 * 扫描过程中**只统计与起点同类的括号**，另一类括号被完全忽略（`{` 起点下 `[`/`]`
 * 不参与配平，反之亦然），全文不配平同样返回 -1。若改成嵌套类型校验，
 * `{"error":{"tags":[1,2],"details":{…}}}` 这类 402 余额解析会直接退化。
 *
 * 三处逐字符扫描（429 `details=[…]`、402 `{"error":{…}}`、余额 details）共用。
 */
function findJsonObjectEnd(text: string, from: number): number {
  const open = text[from];
  if (open !== "{" && open !== "[") return -1;
  const close = open === "{" ? "}" : "]";
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = from; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/**
 * 按括号配平剥离 `details=[...]`：上游常把整段调试数组塞进 message，正则贪婪
 * 删除会连后文一起吞掉；这里逐字符扫描，字符串内的方括号不参与配平，不配平时
 * 原样返回（交给截断兜底）。
 */
function stripRateLimitDetailsArray(message: string): string {
  const KEY = "details=";
  let out = message;
  let searchFrom = 0;
  for (;;) {
    const keyIndex = out.indexOf(KEY, searchFrom);
    if (keyIndex === -1) return out;
    // 只认 `details=` 之后（跳过空白）**紧接**的 `[`；否则是对象或普通文本，
    // 绝不去远处找 `[`（`details={"code":1} … [ticket] later` 必须原样保留）。
    let openIndex = keyIndex + KEY.length;
    while (openIndex < out.length && /\s/.test(out[openIndex])) openIndex += 1;
    if (out[openIndex] !== "[") {
      searchFrom = keyIndex + KEY.length;
      continue;
    }
    const endIndex = findJsonObjectEnd(out, openIndex);
    // 不配平：原样保留，交给截断兜底。
    if (endIndex === -1) return out;
    out = `${out.slice(0, keyIndex)} ${out.slice(endIndex)}`;
    searchFrom = keyIndex;
  }
}

/**
 * 传输前缀（`local antigravity provider failed: HTTP 429 ` / `server chat proxy …`）
 * 已由 headline 承担，渲染前剥掉，否则第 1 行会重复「哪个传输 + HTTP 码」。
 */
function stripRateLimitTransportPrefix(message: string): string {
  let out = message.trim();
  const localPrefix = /^local(?:\s+\S+)?\s+provider failed:\s*/i.exec(out);
  if (localPrefix) {
    out = out.slice(localPrefix[0].length);
  } else {
    const proxyPrefix = /^server chat proxy[^:]*:\s*/i.exec(out);
    if (proxyPrefix) out = out.slice(proxyPrefix[0].length);
  }
  return out.replace(/^HTTP\s+\d{3}\b[\s:,-]*/i, "").trim();
}

/**
 * 第 1 行的上游标签：provider 名（`local <x> provider failed`）+ model
 * （`"model":"<name>"`）拼成 `antigravity · gemini-3.8-flash-tiered`；两者都取不到
 * 时回退 ctx.where（`local provider` / `server chat proxy`）。429 与 402 共用。
 */
function describeUpstreamTag(ctx: FailureCtx): string {
  // tag 直接拼进 headline：零宽字符会漏进文案，控制字符（ESC）会驱动终端，model 名里的
  // `\n` 甚至会把 3 行块撕裂成 4 行。所以先归一化（去不可见字符 + 折叠空白）再抽取。
  const source = stripZeroWidthChars(ctx.message);
  const clean = (value: string | undefined): string | undefined => {
    if (value === undefined) return undefined;
    const normalized = stripControlChars(value).replace(/\s+/g, " ").trim();
    if (!normalized) return undefined;
    // provider / model 都是 provider 可控文本：不设上限时 `"model":"m"×4000`
    // 会把「紧凑 3 行」的单行撑爆。按 UPSTREAM_TAG_MAX_CHARS（含 `…`）分别截断。
    return normalized.length > UPSTREAM_TAG_MAX_CHARS
      ? `${normalized.slice(0, UPSTREAM_TAG_MAX_CHARS - 1).trimEnd()}…`
      : normalized;
  };
  const provider = clean(/^local\s+(\S+)\s+provider failed/i.exec(source)?.[1]);
  const model = clean(/"model"\s*:\s*"([^"]+)"/.exec(source)?.[1]);
  const parts = [provider, model].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(" · ") : ctx.where;
}

/**
 * 上游原文 → 单行紧凑详情：剥调试噪音（`raw=` / `headers=`）、`details=[...]`
 * 数组与传输前缀，最后折叠空白并按 140 字符截断。
 *
 * 复位句只在 `stripResetSentence` 为 true（即第 2 行确实会渲染——只有
 * cooldownUntil 存在时）才从正文里剥掉：否则剥了就等于把上游给的 ETA 从整块
 * 输出里删掉（无 cooldownUntil 路径实测会彻底丢失 `Resets in 30m`）。
 * 剥的时候也只认独立成句的复位句（`…. Resets in 1h26m59s`）：半句
 * `… will reset in 5 hours` 与 JSON 包裹形态 `{"message":"Resets in 1h26m59s"}`
 * 都保留在正文里——前者剥了会留下 `will`，后者剥了会破坏 JSON 外壳。
 */
function sanitizeRateLimitDetail(
  message: string,
  stripResetSentence: boolean,
): string {
  const withoutNoise = stripRateLimitTransportPrefix(
    // 控制字符（ESC 清屏 / 光标移动）是 provider 可控文本，先剥再进用户文案。
    stripControlChars(stripRateLimitDetailsArray(stripDebugNoise(message))),
  );
  const collapse = (text: string) =>
    text
      .replace(/\s+/g, " ")
      // 摘掉复位句后可能留下两个句末标点（"…limits. ."）：合并成一个。
      .replace(/([.。!！?？])\s+(?=[.。!！?？])/g, "")
      .replace(/([.。!！?？])\1+/g, "$1")
      .replace(/[\s,;:，；：]+$/, "")
      .trim();
  // 独立成句的复位句单独渲染在第 2 行，正文里不重复；摘掉后只剩空串则回退到未摘版本。
  const hint = stripResetSentence
    ? findRateLimitResetHint(withoutNoise)
    : undefined;
  const stripped =
    hint && isStandaloneResetSentence(withoutNoise, hint.index)
      ? `${withoutNoise.slice(0, hint.index)} ${withoutNoise.slice(hint.index + hint.raw.length)}`
      : withoutNoise;
  const detail = collapse(stripped) || collapse(withoutNoise);
  return detail.length > RATE_LIMIT_DETAIL_MAX_CHARS
    ? `${detail.slice(0, RATE_LIMIT_DETAIL_MAX_CHARS - 1).trimEnd()}…`
    : detail;
}

/**
 * cooldownUntil（ISO）→ 本地时间文案：当天只显示 `HH:MM`，跨天 `MM-DD HH:MM`；
 * 解析失败时回退原文（宁可显示 ISO 也不显示 Invalid Date）。
 */
export function formatCooldownUntilLocal(
  iso: string,
  now: Date = new Date(),
): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const pad = (value: number) => String(value).padStart(2, "0");
  const time = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const sameDay =
    at.getFullYear() === now.getFullYear() &&
    at.getMonth() === now.getMonth() &&
    at.getDate() === now.getDate();
  return sameDay ? time : `${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${time}`;
}

/** 复位 hint 里的「值」部分：剥掉 `resets in|at` / `retry-after[:=]` 前缀。 */
const RESET_HINT_VALUE_RE =
  /^(?:resets?\s+(?:in|at)\s*|retry[-_\s]?after\s*[:=]?\s*(?:in\s+)?)(.*)$/i;
/** `1h26m59s` / `30m` / `2d3h` 这类时长（单位可省、可连写）。 */
const RESET_HINT_DURATION_RE =
  /^(?:(\d+)\s*d(?:ays?)?)?\s*(?:(\d+)\s*h(?:ours?|rs?)?)?\s*(?:(\d+)\s*m(?:in(?:ute)?s?)?)?\s*(?:(\d+)\s*s(?:ec(?:ond)?s?)?)?$/i;
/** `2026-10-17T06:41:22Z` / `2026-10-17 06:41:22` 这类绝对时刻。 */
const RESET_HINT_ABSOLUTE_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;
/** 只有 `resets in` 分支要求值段自带单位词；`retry-after` 的裸数字按秒。 */
const RESET_HINT_IN_BRANCH_RE = /^resets?\s+in\b/i;
const RESET_HINT_UNIT_IN_VALUE_RE = new RegExp(String.raw`\d\s*${RESET_HINT_UNIT}`, "i");

function parseResetHintSeconds(value: string): number | undefined {
  // `retry-after: 30` 的裸数字按秒。
  if (/^\d+$/.test(value)) return Number(value);
  const match = RESET_HINT_DURATION_RE.exec(value);
  if (!match || !match.slice(1).some(Boolean)) return undefined;
  const [days, hours, minutes, seconds] = match
    .slice(1)
    .map((part) => Number(part ?? 0));
  return days * 86400 + hours * 3600 + minutes * 60 + seconds;
}

/**
 * 把 extractRateLimitResetHint 抓到的**上游原文**换算成只含数值的复位提示：
 *   · `Resets in 1h26m59s` / `Retry after 30m` 这类时长 → `1 小时 27 分` / `1h 27m`；
 *   · `resets at 2026-10-17T06:41:22Z` 这类时刻 → 复用 formatCooldownUntilLocal；
 *   · 换算不出时剥掉 `resets? (in|at)` / `retry-after[:=]?` 只留值；仍为空则整段
 *     省略（宁缺勿重复——第一版直接把上游整句塞进括号，渲染出
 *     「冷却至 07:35（上游约 Resets in 30m 后复位）」）。
 * 不足 1 分钟显示 `<1 分钟` / `<1m`；其余按分钟取整（1h26m59s → 1 小时 27 分，30d → 30 天）。
 */
function formatRateLimitResetHint(
  hint: string,
  locale: CliLocale,
): string | undefined {
  const value = (RESET_HINT_VALUE_RE.exec(hint.trim())?.[1] ?? hint).trim();
  if (!value) return undefined;
  // `resets in` 分支：值段没有单位词（裸数字 / 被截断的日期）就不换算——旧版把
  // `resets in 2026-…` 的年份、`resets in 24-48 hours` 的 24 当秒数，凭空造出 ETA。
  // `retry-after` 的裸秒语义不受影响（另一分支：`retry-after: 30` → 1 分）。
  if (
    RESET_HINT_IN_BRANCH_RE.test(hint.trim()) &&
    !RESET_HINT_UNIT_IN_VALUE_RE.test(value)
  ) {
    return undefined;
  }
  if (RESET_HINT_ABSOLUTE_RE.test(value)) return formatCooldownUntilLocal(value);
  const seconds = parseResetHintSeconds(value);
  if (seconds === undefined) return value;
  const minutes = Math.round(seconds / 60);
  const zh = locale === "zh";
  if (minutes < 1) return zh ? "<1 分钟" : "<1m";
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(zh ? `${days} 天` : `${days}d`);
  if (hours > 0) parts.push(zh ? `${hours} 小时` : `${hours}h`);
  if (rest > 0) parts.push(zh ? `${rest} 分` : `${rest}m`);
  return parts.join(" ");
}

/**
 * 429/限流：跟随 locale 的紧凑 3 行块（zh/en 同结构）。旧文案是一条巨长英文 +
 * 结尾拼接中文冷却说明，既冗长又把「不是本地凭证问题」重复三遍。
 *   · 第 1 行 = 上游额度已用尽 / 上游限流（上游 tag）：清洗后的上游原文；
 *   · 第 2 行 = 冷却截止（本地时间；仅作参考，本地不据此拦请求）+ 上游复位
 *     hint；无 cooldownUntil 时整行省略；
 *   · 第 3 行 = 出口（换 agent / 强制走服务器 / 已充值清冷却）。
 * 文案不声称上游真的返回了 HTTP 429：headline 根本不带状态码，status 只是本地
 * 分类用的语义等价码。
 */
function buildRateLimitFailure(ctx: FailureCtx): string {
  // 容量饱和优先单独一档：它既不是账号额度用尽、也不是常规限流。文案若混用
  // 「额度/限流」，用户会以为自己配额被用完了（真实案例：Codex "is at capacity"）。
  const headlineKey = isCapacitySaturatedRateLimit(ctx.message, Date.now())
    ? "localRunRateLimitCapacity"
    : ctx.quotaExhausted
      ? "localRunRateLimitQuota"
      : "localRunRateLimitThrottled";
  const lines = [
    t(
      headlineKey,
      describeUpstreamTag(ctx),
      sanitizeRateLimitDetail(ctx.message, Boolean(ctx.cooldownUntil)),
    ),
  ];
  const cooldownUntil = ctx.cooldownUntil;
  if (cooldownUntil) {
    const resetValue = formatRateLimitResetHint(
      extractRateLimitResetHint(ctx.message) ?? "",
      getCliLocale(),
    );
    lines.push(
      t(
        "localRunRateLimitCooldown",
        formatCooldownUntilLocal(cooldownUntil),
        resetValue ? t("localRunRateLimitResetNote", resetValue) : "",
      ),
    );
  }
  lines.push(t("localRunRateLimitExits"));
  return `${lines.join("\n")}\n`;
}

/** 第 1 行原因清洗上限（字符）；与 429 详情同一预算。 */
const BALANCE_DETAIL_MAX_CHARS = RATE_LIMIT_DETAIL_MAX_CHARS;

/**
 * 按花括号配平剥离报文里内联的 `{"error":{…}}` JSON 体（stripRateLimitDetailsArray
 * 的兄弟实现，配对符号换成花括号）：真实 402 报文把整个 error 对象压在一行里，
 * 正则贪婪删除会连后文一起吞掉；字符串内的花括号不参与配平，不配平时原样返回
 * （交给截断兜底）。
 */
function stripEmbeddedErrorJson(message: string): string {
  const KEY = '{"error"';
  let out = message;
  let searchFrom = 0;
  for (;;) {
    const keyIndex = out.indexOf(KEY, searchFrom);
    if (keyIndex === -1) return out;
    const endIndex = findJsonObjectEnd(out, keyIndex);
    if (endIndex === -1) return out;
    out = `${out.slice(0, keyIndex)} ${out.slice(endIndex)}`;
    searchFrom = keyIndex;
  }
}

/**
 * 402 原因的清洗：去 debug 噪音（raw=/headers=）→ 剥内联 JSON 体 → 剥传输前缀
 * → 去零宽字符与控制字符（ESC 等）→ `(\d{3})[` 补空格 → 折叠空白与重复句末标点
 * → ≤140 截断。注意清洗后可能为空（关键词只出现在被剥掉的 JSON 体里）——调用方
 * 必须再兜底，不能让 headline 出现悬空冒号。
 */
function sanitizeBalanceDetail(message: string): string {
  const withoutNoise = stripEmbeddedErrorJson(stripDebugNoise(message));
  const detail = stripControlChars(
    stripZeroWidthChars(stripRateLimitTransportPrefix(withoutNoise)),
  )
    .replace(/(\d{3})\[/g, "$1 [")
    .replace(/\s+/g, " ")
    .replace(/([.。!！?？])\s+(?=[.。!！?？])/g, "")
    .replace(/([.。!！?？])\1+/g, "$1")
    .replace(/[\s,;:，；：]+$/, "")
    .trim();
  return detail.length > BALANCE_DETAIL_MAX_CHARS
    ? `${detail.slice(0, BALANCE_DETAIL_MAX_CHARS - 1).trimEnd()}…`
    : detail;
}

/**
 * 被剥掉的 JSON 体里的可读标识（`"code":"insufficient_balance"` /
 * `"type":"payment_required"`）：正文清洗后为空的兜底——这时 JSON 体就是报文唯一的
 * 内容，绝不能渲染出「余额不足（tag）：」这种悬空冒号。
 */
function extractBalanceErrorMarker(message: string): string | undefined {
  const bodyStart = message.indexOf('{"error"');
  const body = bodyStart === -1 ? message : message.slice(bodyStart);
  const match = /"(?:code|type|status)"\s*:\s*"([^"\\]{1,60})"/.exec(body);
  const marker = match?.[1].trim();
  return marker ? marker : undefined;
}

/**
 * 计划额度复位时刻 → epoch 毫秒：认 `"reset_at":"2026-10-22T06:19:46Z"` 这类 ISO
 * 字符串（details 内外都认），也认数字（≥ 1e12 当毫秒，否则当秒）。解析不出
 * （如 `"soon"`）返回 undefined；调用方还会丢掉已过去的时刻。
 */
function extractBalanceResetAt(message: string): number | undefined {
  const text = stripZeroWidthChars(message);
  const iso = /"reset_at"\s*:\s*"([^"]+)"/.exec(text)?.[1];
  if (iso) {
    const at = new Date(iso.trim());
    return Number.isNaN(at.getTime()) ? undefined : at.getTime();
  }
  const epoch = /"reset_at"\s*:\s*(\d{9,16})/.exec(text)?.[1];
  if (!epoch) return undefined;
  const value = Number(epoch);
  if (!Number.isFinite(value)) return undefined;
  const at = new Date(value >= 1e12 ? value : value * 1000);
  return Number.isNaN(at.getTime()) ? undefined : at.getTime();
}

/**
 * 402/余额不足：跟随 locale 的紧凑 3 行块（与 429 同结构）。
 *   · 第 1 行 = 余额不足（上游 tag）：清洗后的原因；报文带 coding_plan_exhausted
 *     时改用「Coding Plan 额度已用尽且钱包余额不足」措辞（两种处境的充值动作不同：
 *     一个补计划额度，一个补钱包）；
 *   · 第 2 行 = 计划额度复位时刻（本地时间）+「只恢复计划额度、不会给钱包充值」；
 *     报文没给 reset_at 时整行省略；
 *   · 第 3 行 = 出口（充值后重发 / 换 agent / 强制走服务器）；刻意不重复 TUI 的
 *     「消息已保存在本对话」那句。
 */
function buildBalanceFailure(ctx: FailureCtx): string {
  const normalized = stripZeroWidthChars(ctx.message);
  const balanceDetails = parseEmbeddedBalanceDetails(normalized);
  // 清洗后可能为空（原因只出现在被剥掉的 JSON 体里）→ 逐级兜底：JSON 体里的
  // code/type → 通用文案。任一环缺失都会渲染出悬空冒号，所以必须落到非空串。
  const reason = balanceDetails
    ? t("balanceInsufficientReason", balanceDetails.required, balanceDetails.current)
    : sanitizeBalanceDetail(extractEmbeddedErrorMessage(normalized) ?? ctx.message) ||
      extractBalanceErrorMarker(normalized) ||
      t("localRunBalanceUnknownReason");
  const lines = [
    t(
      CODING_PLAN_EXHAUSTED_RE.test(normalized)
        ? "localRunBalanceCodingPlan"
        : "localRunBalanceExhausted",
      describeUpstreamTag(ctx),
      reason,
    ),
  ];
  const resetAt = extractBalanceResetAt(normalized);
  // 解析不出 / 时刻已过去都整行省略：渲染一个像将来的过去时刻比省略更误导。
  if (resetAt !== undefined && resetAt > Date.now()) {
    lines.push(
      t(
        "localRunBalanceReset",
        formatCooldownUntilLocal(new Date(resetAt).toISOString()),
      ),
    );
  }
  lines.push(t("localRunBalanceExits"));
  return `${lines.join("\n")}\n`;
}

function buildTransientFailure(ctx: FailureCtx): string {
  return (
    `${RUN_UNAVAILABLE_PREFIX} (${ctx.where} returned HTTP ${ctx.status}; this is an upstream/gateway issue, not your local credential or config). Detail: ${ctx.message} ` +
    `${NO_FALLBACK} Retry shortly, ${SERVER_FALLBACK_HINT}\n`
  );
}

function buildUpstreamFailure(ctx: FailureCtx): string {
  // Other 4xx (404/405/451/…): provider-side rejection that is neither auth
  // nor a request-body validation error. For the platform transport the fix
  // is on nolo.chat; for the local transport it's the agent's endpoint/model.
  const fix = ctx.where === "server chat proxy"
    ? `Check the agent's provider/api-key settings on nolo.chat`
    : `Check the agent's endpoint/model settings`;
  return (
    `${RUN_UNAVAILABLE_PREFIX} (${ctx.where} returned HTTP ${ctx.status}). Detail: ${ctx.message} ` +
    `${NO_FALLBACK} ${fix}, ${SERVER_FALLBACK_HINT}\n`
  );
}

/**
 * 本地 turn 失败行（ctx-overflow-feedback batch 3）。
 *
 * localLoop 主请求 deadline（DEFAULT_LLM_REQUEST_TIMEOUT_MS 兜底或调用方
 * timeoutMs）到达时抛 code=LLM_REQUEST_TIMEOUT：请求已经发出、上游没有
 * 响应。此时一行 "Local agent run failed: LLM request timed out after
 * 600000ms (round 0)" 既不可操作（用户不知道该重试、切换还是压缩），也让
 * 「消息已保留」这个关键事实不可见。映射为单条可操作文案（带 deadline 换算
 * 与三个出口）；其余错误保持原有行不变。
 */
function describeHistoryIntegrityFailure(message: string): string {
  // Whitelist pairing identifiers only: never echo stored message bodies or keys.
  const ids = [...new Set(message.match(/\bcall_[A-Za-z0-9_-]+\b/g) ?? [])];
  const pairing = ids.length ? ` Missing tool result pairing: ${ids.join(", ")}.` : "";
  return `[nolo] history_integrity: Strict continuation history could not be verified.${pairing} Restore verified complete history from the original host or finish verified history recovery before retrying. No history was discarded or fabricated; blind retry will not repair coverage.\n`;
}

/**
 * 上下文预算保护拒发（agent-runtime 的 LocalContextCoverageError）：历史已装不进
 * 当前模型窗口，本轮主 provider 一次请求都没发，历史与待发输入都没被保存或删除。
 * 提示保留当前会话与待发输入（重试或 /compact）；落进 generic 分支只会把人
 * 引去查凭证，而那与真实原因无关。
 */
const LOCAL_CONTEXT_COVERAGE_TEXT =
  "Context protection: history cannot fit without losing messages";

export function isLocalContextCoverageFailure(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "LOCAL_CONTEXT_COVERAGE_REQUIRED" ||
    toErrorMessage(error).includes(LOCAL_CONTEXT_COVERAGE_TEXT);
}

/**
 * 队列批次缺受理回执（localDialogRecords 里 markCliUserBatchPhase
 * 的守卫）：批次没被持久化承认，本轮不发，消息保留。这是本地队列状态问题，
 * 不是凭据/配置问题——落进 generic 分支只会把人引去查凭据。
 */
const BATCH_RECEIPT_MISSING_TEXT = "Missing durable batch receipt";

function isMissingBatchReceiptFailure(message: string): boolean {
  return message.includes(BATCH_RECEIPT_MISSING_TEXT);
}

function describeMissingBatchReceipt(): string {
  // 同一个守卫既在发送前、也在发送后的完成标记阶段抛错，静态判据无法证明
  // 「这轮没发出去」；因此文案不给「直接重发」的保证，只说明回执缺失、
  // 发送状态需自行核实（避免重复请求导致重复计费）。
  return (
    "this turn's queued message batch has no durable admission receipt in this dialog, so the " +
    "send state cannot be verified from local records. Your messages are kept. Re-send only if " +
    "the previous reply never arrived; if it repeats, restart the TUI to restore the queue. " +
    "This is not a credential or config problem"
  );
}

/**
 * Render the structured batch failure for the user.
 *
 * `requestStarted` is the authoritative flag: `false` means this attempt never
 * invoked the provider (pre-send block), `true` means the provider ran but the
 * reply/completion evidence was not confirmed persisted. `replyPersisted:false`
 * alone must NOT be read as "the model was never called".
 *
 * "already requested" means a previous attempt may have been sent and billed, so
 * the copy never claims "never sent / never billed" and never encourages an
 * immediate re-send.
 */
function describeCliBatchPhaseFailure(error: CliBatchPhaseFailure): string {
  const cause = error.cause instanceof Error ? error.cause.message : String(error.cause ?? "");
  if (!error.requestStarted) {
    if (/already requested/i.test(cause)) {
      return `[nolo] queued batch ${error.batchId} was already requested; this attempt was blocked and not re-sent. ` +
        `The earlier attempt may have been sent and billed — check the dialog history before resending.\n`;
    }
    return `[nolo] queued batch ${error.batchId} was blocked before the model was called; this attempt was not sent and was not re-sent. ` +
      `The prior send state is unknown. ${cause} Your messages are kept.\n`;
  }
  return `[nolo] queued batch ${error.batchId}: the model was called but the reply/completion evidence was not confirmed saved. ` +
    `It was not re-sent. Check the dialog history before resending. ${cause}\n`;
}

function isCliBatchPhaseFailure(error: unknown): error is CliBatchPhaseFailure {
  return (error as { code?: unknown } | null)?.code === "cli_batch_phase_failed";
}

export function formatLocalTurnFailureLine(error: unknown): string {
  const message = toErrorMessage(error);
  if (isCliBatchPhaseFailure(error)) {
    return describeCliBatchPhaseFailure(error);
  }
  if (isLocalContextCoverageFailure(error)) {
    return `[nolo] ${describeContextRefusal(contextRefusalDiagnostics(error))}\n`;
  }
  if (isMissingBatchReceiptFailure(message)) {
    return `[nolo] ${describeMissingBatchReceipt()}.\n`;
  }
  if (isContextOverflowText(message)) {
    const details = parseContextLengthDetails(message);
    const shownMessage =
      details.requested && details.max
        ? t("contextLengthExceeded", details.requested, details.max)
        : details.max
          ? t("contextLengthExceededLimitOnly", details.max)
          : t("contextLengthExceededGeneric");
    return `[nolo] ${shownMessage}\n`;
  }
  if ((error as { code?: unknown })?.code === "LLM_REQUEST_TIMEOUT") {
    const msMatch = /after (\d+)ms/.exec(message);
    const deadline =
      msMatch && Number.isFinite(Number(msMatch[1]))
        ? formatElapsed(Math.round(Number(msMatch[1]) / 1000))
        : "the configured window";
    return `[nolo] ${t("llmRequestTimedOut", deadline)}\n`;
  }
  // 429/限流：与 auto 路径 describeLocalRunFailure 共用同一套紧凑 3 行渲染
  // （where = local provider），不再把上游原文裸串成 "Local agent run failed: …"。
  const cls = classifyLocalRunError(message);
  if (cls.kind === "history_integrity") return describeHistoryIntegrityFailure(message);
  if (cls.kind === "rate-limit") {
    const rawCooldownUntil =
      error && typeof error === "object"
        ? (error as { cooldownUntil?: unknown }).cooldownUntil
        : undefined;
    return buildRateLimitFailure({
      message,
      where: "local provider",
      status: cls.status,
      ...(cls.quotaExhausted ? { quotaExhausted: true } : {}),
      ...(typeof rawCooldownUntil === "string" && rawCooldownUntil
        ? { cooldownUntil: rawCooldownUntil }
        : {}),
    });
  }
  return `[nolo] Local agent run failed: ${message}\n`;
}

/**
 * Map each classified kind to its message builder. Keys mirror the `kind`
 * union in LocalRunErrorClass. `auth`/`upstream` branch on transport inside
 * their builder, so the table is a flat lookup.
 */
const FAILURE_BUILDERS: Record<
  Exclude<LocalRunErrorClass, { kind: "generic" | "history_integrity" }>["kind"],
  (ctx: FailureCtx) => string
> = {
  auth: buildAuthFailure,
  "rejected-payload": buildRejectedPayloadFailure,
  "rate-limit": buildRateLimitFailure,
  transient: buildTransientFailure,
  upstream: buildUpstreamFailure,
};

export function describeLocalRunFailure(
  message: string,
  rawError?: unknown,
): string {
  const credentialAccountId =
    rawError &&
    typeof rawError === "object" &&
    typeof (rawError as { credentialAccountId?: unknown }).credentialAccountId ===
      "string"
      ? ((rawError as { credentialAccountId: string }).credentialAccountId.trim() ||
        undefined)
      : undefined;
  if (
    rawError &&
    typeof rawError === "object" &&
    "code" in rawError &&
    (rawError as { code?: unknown }).code === "PLATFORM_STREAM_INTERRUPTED"
  ) {
    const detail = rawError as {
      phase?: unknown;
      failedTurnPersistence?: { status?: unknown };
    };
    const phaseMessage = detail.phase === "pre-headers"
      ? "The platform LLM request failed before response headers arrived."
      : detail.phase === "streaming"
        ? "The platform LLM stream was interrupted before the turn completed."
        : "The platform LLM request was interrupted before the turn completed.";
    const saveMessage = detail.failedTurnPersistence?.status === "saved"
      ? "The failed turn was saved. Send another message to continue."
      : detail.failedTurnPersistence?.status === "failed"
        ? "The failed turn could not be saved. Check your conversation before continuing."
        : "Saving the failed turn could not be confirmed. Check your conversation before continuing.";
    return `[nolo] ${phaseMessage} ${saveMessage}\n`;
  }

  // 客户端版本闸门拒绝（本地 self-check 在 providerResolution 抛错，Error 上带
  // code + 结构化 detail）：渲染含模型/所需版本/升级命令的可操作提示。与
  // agentRunStream 的 server-run 分支共用同一份渲染，避免文案漂移。
  if (isClientVersionTooOldFailure(message, rawError)) {
    return describeClientVersionTooOldFailure(message, rawError);
  }

  // Extract an in-band busy detail (e.g. "runinfra HTTP 503 (pc_123, 2
  // attempts)") carried on the thrown error's `.detail`. It survives
  // `toErrorMessage` only through the raw object, so it's threaded in here.
  let busyDetail: string | undefined;
  if (
    rawError &&
    typeof rawError === "object" &&
    "detail" in rawError &&
    typeof (rawError as { detail: unknown }).detail === "string" &&
    (rawError as { detail: string }).detail.trim()
  ) {
    busyDetail = (rawError as { detail: string }).detail.trim();
  }

  // 服务器紧张 (PLATFORM_LLM_BUSY): the platform LLM upstream is
  // capacity-limited / timed out. Root cause is on the platform, not the
  // user's machine — never suggest fixing local credentials.
  if (
    /PLATFORM_LLM_BUSY|服务器紧张/.test(message)
  ) {
    const shown = stripDebugNoise(
      message.replace(/\s*\(PLATFORM_LLM_BUSY\)\s*$/, ""),
    );
    const cleanedBusyDetail = busyDetail ? stripDebugNoise(busyDetail) : undefined;
    const alreadyOnPlatformProxy =
      PLATFORM_TRANSPORT_RE.test(message) ||
      (cleanedBusyDetail !== undefined &&
        /^(?:cloudflare|runinfra|nolo|fireworks)\b/i.test(cleanedBusyDetail));
    const retryActionHint = alreadyOnPlatformProxy
      ? "Retry shortly or switch to another model."
      : `Retry shortly, ${SERVER_FALLBACK_HINT}`;
    return (
      `${RUN_UNAVAILABLE_PREFIX} 服务器紧张${shown !== "服务器紧张" ? ` (${shown})` : ""} (PLATFORM_LLM_BUSY)${cleanedBusyDetail ? `: ${cleanedBusyDetail}` : ""}. ${NO_FALLBACK} ` +
      `平台模型上游繁忙，稍后重试或换个模型。${retryActionHint}\n`
    );
  }

  // 余额不足 / 402（「刚充值了，继续」这类）：识别走共享词表
  // （client/balanceErrorPatterns，与 TUI 的 isBalanceExhaustedError 同一份），
  // 渲染走 buildBalanceFailure —— 与 429 同构的紧凑 3 行。绝不提示「修本地凭证」。
  if (matchesBalanceError(message)) {
    // status 对余额块没有读取点（文案刻意不带状态码），只传 transport 标签。
    return buildBalanceFailure({
      message,
      where: PLATFORM_TRANSPORT_RE.test(message)
        ? "server chat proxy"
        : "local provider",
    });
  }

  // Local context coverage refusal (LocalContextCoverageError) must be checked
  // before generic context-overflow matching, because its message mentions
  // "larger context window" and specifically directs users to retry / /compact
  // without /new.
  if (isLocalContextCoverageFailure(rawError ?? message)) {
    return `[nolo] ${describeContextRefusal(contextRefusalDiagnostics(rawError))}\n`;
  }

  // Context length limit exceeded (OpenAI "maximum context length", Gemini/Antigravity
  // "exceeds the maximum number of tokens allowed", etc.) —
  // render friendly localized guidance suggesting /compact or /new without
  // blaming local credentials or displaying "local run unavailable".
  if (isContextOverflowText(message)) {
    const details = parseContextLengthDetails(message);
    const shownMessage =
      details.requested && details.max
        ? t("contextLengthExceeded", details.requested, details.max)
        : details.max
          ? t("contextLengthExceededLimitOnly", details.max)
          : t("contextLengthExceededGeneric");
    return `[nolo] ${shownMessage}\n`;
  }

  // Local authority broker failures: unresponsive broker timeout, attach/ownership
  // contention, unreachability, or protocol errors must render actionable local
  // broker guidance without blaming local credentials/config or upstream LLM.
  if (/CLI authority broker upgrade requires exit/i.test(message)) {
    return `${RUN_UNAVAILABLE_PREFIX} (${stripDebugNoise(message)})\n`;
  }
  if (
    isCliAuthorityBrokerTimeoutError(rawError) ||
    /CLI authority broker .* timed out/i.test(message)
  ) {
    const cleaned = stripDebugNoise(message);
    return (
      `${RUN_UNAVAILABLE_PREFIX} (${cleaned}). ${NO_FALLBACK} ` +
      `The local authority broker timed out and did not respond in time (an existing broker process may be unresponsive). Check the local broker process or retry, ${SERVER_FALLBACK_HINT}\n`
    );
  }

  if (/CLI authority broker could not attach or take ownership/i.test(message)) {
    const cleaned = stripDebugNoise(message);
    if (/EADDRINUSE/i.test(message)) {
      return `${RUN_UNAVAILABLE_PREFIX} (${cleaned}). ${NO_FALLBACK} Use --server to run on the server explicitly.\n`;
    }
    return (
      `${RUN_UNAVAILABLE_PREFIX} (${cleaned}). ${NO_FALLBACK} ` +
      `The local runtime could not attach to an existing broker or take database ownership. Check running broker processes holding the local authority store or retry, ${SERVER_FALLBACK_HINT}\n`
    );
  }

  if (
    isCliAuthorityBrokerUnavailableError(rawError) ||
    /CLI authority broker unavailable at/i.test(message)
  ) {
    const cleaned = stripDebugNoise(message);
    return (
      `${RUN_UNAVAILABLE_PREFIX} (${cleaned}). ${NO_FALLBACK} ` +
      `The local authority broker is unavailable. Start or restart the local authority broker and retry, ${SERVER_FALLBACK_HINT}\n`
    );
  }

  if (
    isCliAuthorityBrokerProtocolError(rawError) ||
    /CLI authority broker protocol|CLI authority broker .* returned malformed response/i.test(message)
  ) {
    const cleaned = stripDebugNoise(message);
    return (
      `${RUN_UNAVAILABLE_PREFIX} (${cleaned}). ${NO_FALLBACK} ` +
      `The local authority broker returned a protocol or malformed response error. Check the running broker process and retry, ${SERVER_FALLBACK_HINT}\n`
    );
  }

  if (isCliBatchPhaseFailure(rawError)) {
    return describeCliBatchPhaseFailure(rawError);
  }
  if (isMissingBatchReceiptFailure(message)) {
    return `[nolo] ${describeMissingBatchReceipt()}.\n`;
  }
  if (/\bimage_model_unsupported\b/.test(message)) {
    return `[nolo] ${message}. ${NO_FALLBACK} Check the selected model's image capability or use a model known to support images.\n`;
  }
  const cls = classifyLocalRunError(message);
  if (cls.kind === "history_integrity") return describeHistoryIntegrityFailure(message);
  if (cls.kind === "generic") {
    if (/owner-required route not acknowledged/i.test(message)) {
      return (
        `${RUN_UNAVAILABLE_PREFIX} (${message}). ${NO_FALLBACK} ` +
        `The server returned a successful response but did not acknowledge the owner route. Check server version or proxy configuration, ${SERVER_FALLBACK_HINT}\n`
      );
    }
    if (/(?:Local CLI provider\b|\bACP\b).*(?:total timeout|timed out|stalled \(no output)/i.test(message)) {
      return (
        `${RUN_UNAVAILABLE_PREFIX} (${message}). ${NO_FALLBACK} ` +
        `The local CLI turn hit its timeout or stall watchdog (not a local credential or config problem). Send again (or say "continue") to resume in the same conversation.\n`
      );
    }
    // Socket/network deaths mid-stream are upstream transport failures —
    // telling the user to "fix the local credential/config" points the
    // investigation in the wrong direction (this exact wording misled a real
    // mid-stream kill investigation; the 502/503 branches already carry
    // "not your local credential" disclaimers).
    if (isTransientFetchError(message)) {
      return (
        `${RUN_UNAVAILABLE_PREFIX} (${message}). ${NO_FALLBACK} ` +
        `The upstream connection dropped mid-request (transient network/gateway issue — not a local credential or config problem). Send again (or say "continue") to retry in the same conversation.\n`
      );
    }
    return (
      `${RUN_UNAVAILABLE_PREFIX} (${message}). ${NO_FALLBACK} ` +
      `Fix the local credential/config and retry, ${SERVER_FALLBACK_HINT}\n`
    );
  }

  // 启动期 429 兜底落盘后的冷却截止挂在 rawError 上（markStartupRateLimitCooldown）。
  const cooldownUntil =
    rawError && typeof rawError === "object"
      ? (rawError as { cooldownUntil?: string }).cooldownUntil
      : undefined;
  const ctx: FailureCtx = {
    message,
    where: cls.transport === "platform" ? "server chat proxy" : "local provider",
    status: cls.status,
    ...(cls.quotaExhausted ? { quotaExhausted: true } : {}),
    ...(cooldownUntil ? { cooldownUntil } : {}),
    ...(credentialAccountId ? { credentialAccountId } : {}),
  };
  return FAILURE_BUILDERS[cls.kind](ctx);
}

/**
 * 启动期 rate-limit 冷却兜底落盘。
 *
 * 缺陷背景：agent run 启动期的 provider 429（如 Codex/Claude OAuth 握手期
 * "usage limit reached"、antigravity "Individual quota reached"）往往在
 * transport 抛错路径上没走到响应分支的 recordLocalAvailability，只被
 * classifyLocalRunError 分类后打日志 exit 1，冷却不落盘 → agent 照常被
 * listAgents 列出、下次派发继续撞 429。这里补上与 run 中途完全同语义的落盘：
 * resolveAvailabilityAction 解析 status=429 + 从 message 文本提取复位文案
 * （"Resets in 1h35m38s" / "reset at …" / weekly usage limit 启发式）→
 * credential 级优先写盘 → agent 级 nextAvailableAt（merge 取更晚者）。
 *
 * 幂等：transport 响应分支已落盘时重复 mark 由 mergeAvailabilityDeadline
 * 收敛到更晚者，不会缩短既有冷却。解析不出复位时刻时由共享层落到保守默认
 * 窗口（DEFAULT_PROVIDER_RETRY_MS），不新发明数值。
 *
 * 返回最终生效的冷却截止 ISO（agent 级与 credential 级取更晚者），供失败文案
 * 渲染「冷却至 <本地时间>；本地不据此拦截请求，该时刻仅作参考」（见
 * localRunRateLimitCooldown）；未命中 rate-limit / adapter 无扩展方法 / 落盘失败
 * 一律返回 undefined（不追加冷却提示，退出码与退出路径不变）。
 */
async function markStartupRateLimitCooldown(
  options: RunAgentTurnOptions,
  adapter: AgentRuntimeHostAdapter | undefined,
  message: string,
): Promise<string | undefined> {
  const cls = classifyLocalRunError(message);
  if (cls.kind !== "rate-limit") return undefined;
  const recorder = adapter as
    | (AgentRuntimeHostAdapter & {
        recordStartupAvailabilityForAgent?(
          agentRef: string,
          status: number,
          body?: unknown,
        ): Promise<number | undefined>;
      })
    | undefined;
  if (typeof recorder?.recordStartupAvailabilityForAgent !== "function") {
    return undefined;
  }
  try {
    const effectiveNextAvailableAt =
      await recorder.recordStartupAvailabilityForAgent(
        options.agentKey,
        cls.status,
        message,
      );
    return typeof effectiveNextAvailableAt === "number"
      ? new Date(effectiveNextAvailableAt).toISOString()
      : undefined;
  } catch {
    // 冷却落盘是尽力而为：失败不改变 run 失败的呈现与退出码。
    return undefined;
  }
}

function shouldAttemptAutoLocal(options: RunAgentTurnOptions) {
  if (options.localRuntimeAdapter || options.localRuntimeAdapterFactory)
    return true;
  if (
    options.env.NOLO_DISABLE_CLI_WORKSPACE_TOOLS !== "1" &&
    isBuiltinNoloAgentRef(options.agentKey) &&
    resolveAuthToken(options.env)
  ) {
    return true;
  }
  if (
    options.env.NOLO_DISABLE_CLI_WORKSPACE_TOOLS !== "1" &&
    resolveAuthToken(options.env)
  ) {
    return true;
  }
  return Boolean(
    options.env.NOLO_LOCAL_OPENAI_API_KEY ||
    options.env.OPENAI_API_KEY ||
    options.env.NOLO_LOCAL_OPENAI_BASE_URL ||
    options.env.OPENAI_BASE_URL ||
    options.env.NOLO_LOCAL_AGENT_KEY,
  );
}

export function classifyReviewDecisionStatus(
  summary?: string,
): ReviewDecisionStatus | undefined {
  const normalized = summary?.toLowerCase().trim();
  if (!normalized) return undefined;

  const explicit = normalized.match(
    /review\s+decision\s*:\s*(passed|needs_changes|blocked)/,
  );
  if (explicit?.[1]) return explicit[1] as ReviewDecisionStatus;

  if (
    /\b(blocked|cannot review|unable to review)\b|无法审查|阻塞/.test(
      normalized,
    )
  ) {
    return "blocked";
  }
  if (
    /\b(needs changes|request changes|changes requested|not approved)\b|需要修改|需修改|发现问题/.test(
      normalized,
    )
  ) {
    return "needs_changes";
  }
  if (/\b(approved|lgtm|no issues|passed)\b|通过|无问题/.test(normalized)) {
    return "passed";
  }
  return undefined;
}

function buildTransportErrorHint(serverUrl: string, error: unknown) {
  const endpoint = `${serverUrl}/api/agent/run`;
  const reason = toErrorMessage(error);

  let detail = `[nolo] Could not reach ${endpoint}.\n` + `Reason: ${reason}\n`;

  try {
    const parsed = new URL(serverUrl);
    if (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") {
      detail +=
        "If you meant local dev, start the local API first.\n" +
        "Otherwise set NOLO_SERVER to a reachable server, or re-run `nolo login --server https://nolo.chat`.\n";
      return detail;
    }
  } catch {
    // Keep the generic hint below when serverUrl is not a valid absolute URL.
  }

  detail +=
    "Check NOLO_SERVER / BASE_URL and make sure the configured server is reachable.\n";
  return detail;
}

async function readAgentRunFailureMetadata(
  res: Response,
): Promise<{ dialogId?: string }> {
  const data = await res
    .clone()
    .json()
    .catch(() => ({}));
  return {
    ...(asOptionalTrimmedString(data?.dialogId)
      ? { dialogId: asOptionalTrimmedString(data?.dialogId) }
      : {}),
  };
}

/**
 * 一次 HTTP turn 汇报给调用方的真实上游结论。
 *
 * 冷却判定不能把「HTTP 派发没报错」当成成功：2xx 的 body 里也可能带配额错误码
 * （MiniMax 的 HTTP 200 + code 2056 这类，resolveAvailabilityAction 专门识别）。
 * 因此这里透传真实 status 与解析后的 body，由共享纯函数自己判 mark/clear。
 */
type HttpTurnOutcome = { status: number; body?: unknown };

async function runHttpAgentTurn(
  options: RunAgentTurnOptions,
  authToken: string,
): Promise<RunAgentTurnResult & { httpOutcome?: HttpTurnOutcome }> {
  const spinner = new Spinner(
    options.output,
    `${options.agentName} -> working`,
    // 与 createCliTurnOutput 的兜底构造一致：传入 activityReporter 时
    // Spinner 静默，避免 TUI docked 活动行与 spinner 帧重复 live 指示。
    Boolean(options.activityReporter),
  );
  spinner.start();

  const fetchImpl = options.fetchImpl ?? fetch;
  // 本 CLI 自身版本（packages/cli/index.ts 注入 NOLO_CLI_VERSION）。
  // 缺失时不发头 —— server 侧 fail-open，见 platformHostedClientVersionGate。
  const clientVersionHeader = resolveClientVersion(options.env ?? {});
  const subjectRefs = buildSubjectRefs(options);
  const allowedToolNames = options.allowedToolNames?.filter((name) =>
    name.trim(),
  );
  const blockedToolNames = options.blockedToolNames?.filter((name) =>
    name.trim(),
  );
  const shouldStream = !options.noStream && !options.background;
  const expandedMessage = (options.pastedTextStore?.items.size
    ? expandCollapsedPastes(options.message, options.pastedTextStore)
    : options.message);
  // Server path: pass context blocks as canonical contextBlockScopes request
  // field instead of prepending to userInput. Prefer the already-scoped
  // representation; fall back to converting plain extraContextBlocks to
  // turn-scope blocks (the CLI client doesn't know session vs turn).
  const serverContextBlockScopes =
    options.contextBlockScopes && options.contextBlockScopes.length > 0
      ? options.contextBlockScopes
      : options.extraContextBlocks && options.extraContextBlocks.length > 0
        ? options.extraContextBlocks.map((block) => ({
            content: block,
            cacheScope: "turn" as const,
          }))
        : undefined;
  const buildRequestBody = (stream: boolean) =>
    JSON.stringify({
      agentKey: options.agentKey,
      userInput: buildUserInputContent(expandedMessage, options.imageUrls),
      runtimeContext: {
        surface: "cli",
        host: "terminal",
        runtime: "bun",
        entrypoint: "nolo-cli",
        capabilities: ["text-io", "streaming", "slash-commands"],
        ...(options.dialogAgentMode
          ? { dialogAgentMode: options.dialogAgentMode }
          : {}),
        ...(subjectRefs ? { subjectRefs } : {}),
        ...(blockedToolNames !== undefined ? { blockedToolNames } : {}),
        ...(options.unattended ? { unattended: true } : {}),
        ...(allowedToolNames !== undefined ? { allowedToolNames } : {}),
        ...(options.runtimeToolPolicyOverride
          ? { runtimeToolPolicyOverride: options.runtimeToolPolicyOverride }
          : {}),
      },
      ...(options.strictContinueHistory ? { strictContinueHistory: true } : {}),
      ...(options.continueDialogId
        ? { continueDialogId: options.continueDialogId }
        : {}),
      ...(options.spaceId ? { spaceId: options.spaceId } : {}),
      ...(options.category ? { category: options.category } : {}),
      ...(options.inheritedFromDialogKey
        ? { inheritedFromDialogKey: options.inheritedFromDialogKey }
        : {}),
      ...(options.parentDialogId
        ? { parentDialogId: options.parentDialogId }
        : {}),
      ...(options.background ? { background: true } : {}),
      ...(options.ephemeral ? { ephemeral: true } : {}),
      ...(options.runtimeKey ? { runtimeKey: options.runtimeKey } : {}),
      ...(typeof options.timeoutMs === "number"
        ? { timeoutMs: options.timeoutMs }
        : {}),
      ...(options.modelOverride
        ? { runtimeOptions: { quickChatModelOverride: options.modelOverride } }
        : {}),
      ...(serverContextBlockScopes ? { contextBlockScopes: serverContextBlockScopes } : {}),
      stream,
    });
  const postAgentRun = (stream: boolean) =>
    fetchImpl(`${options.serverUrl}/api/agent/run`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${authToken}`,
        "Content-Type": "application/json",
        // 客户端版本闸门：与鉴权头同处注入。server 侧据此拒绝旧客户端选中的
        // 新托管模型（明确提示升级），而不是放行去连续截断 + 照常扣积分。
        ...(clientVersionHeader
          ? { [NOLO_CLIENT_VERSION_HEADER]: clientVersionHeader }
          : {}),
      },
      body: buildRequestBody(stream),
      ...(options.abortSignal ? { signal: options.abortSignal } : {}),
    });
  let res: Response;
  try {
    res = await postAgentRun(shouldStream);
  } catch (error) {
    spinner.stop();
    if (options.abortSignal?.aborted) {
      // 用户 Esc 中断（不是失败）：本分支不带 finalText，结算点也就不会写
      // `.result.md`/resultFile——已生成的部分正文只留在 .log 与 dialog 里。
      // 读端看到「无 resultFile + streamInterrupted」应读作「被中断」，不是
      // 「工具坏了 / 结论丢了」。
      return { exitCode: 0, streamInterrupted: true };
    }
    const failureSubclass = classifyFailureSubclass({
      message: toErrorMessage(error),
      body: error,
    });
    const transportError = toErrorMessage(error);
    options.output.write(buildTransportErrorHint(options.serverUrl, error));
    return {
      exitCode: 1,
      error: transportError,
      ...(failureSubclass && failureSubclass !== "unknown" ? { failureSubclass } : {}),
    };
  }

  if (shouldStream && isGatewayHttpStatus(res.status)) {
    const failureMeta = await readAgentRunFailureMetadata(res);
    if (!failureMeta.dialogId) {
      spinner.stop();
      options.output.write(
        `[nolo] streaming request returned HTTP ${res.status}; retrying once without streaming.\n`,
      );
      spinner.start();
      try {
        res = await postAgentRun(false);
      } catch (error) {
        spinner.stop();
        const failureSubclass = classifyFailureSubclass({
          message: toErrorMessage(error),
          body: error,
        });
        const transportError = toErrorMessage(error);
        options.output.write(buildTransportErrorHint(options.serverUrl, error));
        return {
          exitCode: 1,
          error: transportError,
          ...(failureSubclass && failureSubclass !== "unknown" ? { failureSubclass } : {}),
        };
      }
    }
  }

  const contentType = res.headers.get("content-type") || "";
  if (contentType.includes("text/event-stream") && res.body) {
    const result = await readStreamingAgentRun(options, res, spinner);
    // SSE 的 body 已被流式消费，只能带回 status；有 status 就不必再猜「成功」。
    return { ...result, httpOutcome: { status: res.status } };
  }

  spinner.stop();
  let data: any = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }

  if (!res.ok) {
    options.output.write(`[nolo] Agent request failed: HTTP ${res.status}\n`);
    const errorText = asTrimmedString(data?.error);
    const messageText = asTrimmedString(data?.message);
    const reasonText = asTrimmedString(data?.reason);
    const codeText = asTrimmedString(data?.code);
    const dialogIdText = asTrimmedString(data?.dialogId);
    if (errorText || messageText) {
      options.output.write(`${errorText || messageText}\n`);
      if (messageText && messageText !== errorText) {
        options.output.write(`${messageText}\n`);
      }
      if (codeText && codeText !== errorText && codeText !== messageText) {
        options.output.write(`code=${codeText}\n`);
      }
      if (
        reasonText &&
        reasonText !== errorText &&
        reasonText !== messageText
      ) {
        options.output.write(`reason=${reasonText}\n`);
      }
    }
    if (dialogIdText) {
      options.output.write(`[nolo] failed dialog: ${dialogIdText}\n`);
      options.output.write(
        `[nolo] continue with: nolo agent run ${options.agentKey} --continue ${dialogIdText} --msg "retry"\n`,
      );
    }
    const failureSubclass = classifyFailureSubclass({
      status: res.status,
      message: `${errorText || messageText} ${reasonText || ""} ${codeText || ""}`.trim(),
      body: data,
    });
    const httpError = [
      errorText || messageText || `HTTP ${res.status}`,
      messageText && errorText && messageText !== errorText ? messageText : "",
      codeText && codeText !== errorText && codeText !== messageText ? `code=${codeText}` : "",
      reasonText && reasonText !== errorText && reasonText !== messageText ? `reason=${reasonText}` : "",
    ]
      .filter(Boolean)
      .join(": ");
    return {
      exitCode: 1,
      error: httpError,
      ...(dialogIdText ? { dialogId: dialogIdText } : {}),
      ...(failureSubclass && failureSubclass !== "unknown" ? { failureSubclass } : {}),
    };
  }

  const content = formatAssistantResponseForCli(
    String(data?.content ?? data?.message ?? ""),
  );
  if (content) {
    options.output.write(`\n${options.agentName} > ${content}\n`);
  } else {
    options.output.write(`\n${options.agentName} > (no text response)\n`);
  }

  const usage = formatUsage(data?.usage, data?.dialogId);
  if (usage && shouldShowUsage(options.env)) options.output.write(`${usage}\n`);
  // 同流式分支：非流式 done 响应的 cost 已是整个 run 的汇总额。
  const turnCredits = platformCreditsFromUsage(
    data?.usage as Record<string, unknown> | undefined,
  );
  const serverResult: RunAgentTurnResult = {
    exitCode: 0,
    ...(typeof data?.dialogId === "string" && data.dialogId
      ? { dialogId: data.dialogId }
      : {}),
    // 结论载体与 local 路径同契约（server 模式 / 本地配置缺失时的兜底通道）：
    // 结算点只认 result.finalText，HTTP 派发不给就等于这批 run 没有结论载体，
    // status 里既无 lastAssistantText 也无 resultFile。content 已在上面算好。
    ...(content ? { finalText: content } : {}),
    turnTokens: buildTurnTokenUsage(
      data?.usage,
      typeof data?.model === "string" ? data.model : options.agentKey,
    ),
    ...(turnCredits !== undefined ? { turnCredits } : {}),
  };
  // server 路径请求的就是 options.serverUrl（dialog 实际落点），origin 直接取它；
  // 服务端自己持久化，不走 writeDialog 的远端同步，故不写 serverSync。
  recordRunResultHeaderMeta(serverResult, {
    model: typeof data?.model === "string" ? data.model : undefined,
    dialogServer: serverOriginForDialog(options.serverUrl),
  });
  // 冷却判定用真实 status + body（见 HttpTurnOutcome 注释）：本地据此判 mark/clear。
  return { ...serverResult, httpOutcome: { status: res.status, body: data } };
}

async function runInjectedLocalAgentTurn(options: RunAgentTurnOptions): Promise<RunAgentTurnResult> {
  return runLocalAgentTurnForCli(options, { reportFailure: true });
}

async function refreshMissingLocalAgentConfig(options: RunAgentTurnOptions) {
  const adapter = resolveLocalRuntimeAdapter(options);
  if (!adapter) return false;
  const agentConfig = await adapter.loadAgentConfig(options.agentKey);
  return Boolean(agentConfig);
}

/**
 * run 级收尾：释放本机 MCP 会话与 OS 沙盒 lease（H3）。bwrap lease 持有常驻进程，只有
 * `release` 才 kill，所以**正常结束、abort、抛错**三条出口都必须经过这里。
 * 幂等；adapter 未实现该 CLI 专有方法（非 CLI adapter / 测试假 adapter）时
 * no-op；释放失败不改变 run 结果（lease 随进程退出失效）。
 */
async function releaseAdapterSandboxWorkload(
  adapter: AgentRuntimeHostAdapter | undefined,
): Promise<void> {
  const release = (
    adapter as { releaseLocalSandboxWorkload?: () => Promise<void> } | undefined
  )?.releaseLocalSandboxWorkload;
  if (typeof release !== "function") return;
  try {
    await release.call(adapter);
  } catch {
    // 收尾失败不得覆盖 run 结果。
  }
}

async function runLocalAgentTurnForCli(
  options: RunAgentTurnOptions,
  settings: { reportFailure: boolean },
): Promise<RunAgentTurnResult> {
  // 同一个 adapter 实例贯穿整个 run（factory 每次调用都新建实例，所以这里只
  // 解析一次并往下传：收尾要释放的必须是真正跑过命令的那个实例）。
  const resolvedBaseAdapter = resolveLocalRuntimeAdapter(options);
  try {
    // run 开始前的 runtimeKey 预检：docker 指向时在此创建/校验 sandbox，
    // 无法兑现即显式失败——此时一个工具调用都还没发生（零宿主执行）。
    // 非 docker 的 key 在 adapter 创建阶段就已 fail-closed，这里的预检对
    // 它们是 no-op（prepareLocalRuntimeWorkload 自带该判断）。
    if (options.runtimeKey) {
      const prepare = (
        resolvedBaseAdapter as
          | { prepareLocalRuntimeWorkload?: () => Promise<void> }
          | undefined
      )?.prepareLocalRuntimeWorkload;
      if (typeof prepare === "function") {
        try {
          await prepare.call(resolvedBaseAdapter);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          options.output.write(`[nolo] ${message}\n`);
          return { exitCode: 1, localError: error };
        }
      }
    }
    return await runLocalAgentTurnForCliWithAdapter(
      options,
      settings,
      resolvedBaseAdapter,
    );
  } finally {
    await releaseAdapterSandboxWorkload(resolvedBaseAdapter);
  }
}

export async function runLocalAgentTurnForCliWithAdapter(
  options: RunAgentTurnOptions,
  settings: { reportFailure: boolean },
  resolvedBaseAdapter: AgentRuntimeHostAdapter | undefined,
): Promise<RunAgentTurnResult> {
  try {
    return await executeLocalAgentTurnForCliWithAdapter(
      options,
      settings,
      resolvedBaseAdapter,
    );
  } finally {
    try {
      if (typeof options.releaseHeapPages === "function") {
        options.releaseHeapPages();
      } else {
        releaseHeapPages({ env: options.env as NodeJS.ProcessEnv });
      }
    } catch {
      // Memory hygiene must never break the host process or turn result.
    }
  }
}

async function executeLocalAgentTurnForCliWithAdapter(
  options: RunAgentTurnOptions,
  settings: { reportFailure: boolean },
  resolvedBaseAdapter: AgentRuntimeHostAdapter | undefined,
): Promise<RunAgentTurnResult> {
  const baseAdapter = (() => {
    let adapter =
      resolvedBaseAdapter && options.modelOverride
        ? wrapLoadAgentConfigWithModelOverride(
            resolvedBaseAdapter,
            options.agentKey,
            options.modelOverride,
          )
        : resolvedBaseAdapter;
    // 推理档覆盖在模型层覆盖之后应用：本次 run 显式声明的档位优先于记录里的值，
    // 但两者都只在内存生效（见 wrapLoadAgentConfigWithReasoningEffortOverride）。
    if (adapter && options.reasoningEffortOverride) {
      adapter = wrapLoadAgentConfigWithReasoningEffortOverride(
        adapter,
        options.agentKey,
        options.reasoningEffortOverride,
        options.reasoningEffortOrigin ?? "difficulty",
      );
    }
    if (adapter) adapter = applyEphemeralIfRequested(options, adapter);
    if (adapter && options.imageUrls?.length) {
      const imageAdapter = adapter;
      adapter = { ...imageAdapter, loadAgentConfig: async (agentRef: string) => {
        const config = await imageAdapter.loadAgentConfig(agentRef);
        // Preserve localLoop's LOCAL_AGENT_CONFIG_MISSING error for unresolved agents.
        if (!config) return config;
        if (!resolveAgentImageInputSupport({ ...config, hasVision: config.hasVision ?? false })) {
          throw new Error("image_model_unsupported: child model image capability is unsupported or unknown");
        }
        return config;
      } };
    }
    return adapter;
  })();
  if (!baseAdapter) {
    options.output.write(
      "[nolo] Local runtime was requested but no local runtime adapter is available.\n",
    );
    return {
      exitCode: 1,
      error: "Local runtime was requested but no local runtime adapter is available.",
    };
  }

  const subjectRefs = buildSubjectRefs(options);
  const allowedToolNames = options.allowedToolNames?.filter((name) =>
    name.trim(),
  );
  const blockedToolNames = options.blockedToolNames?.filter((name) =>
    name.trim(),
  );
  const runtimeContext: Record<string, any> | undefined =
    subjectRefs ||
    allowedToolNames !== undefined ||
    blockedToolNames !== undefined ||
    options.runtimeToolPolicyOverride ||
    options.parentWakeOnTerminal ||
    options.unattended ||
    options.dialogAgentMode
      ? {
          ...(subjectRefs ? { subjectRefs } : {}),
          ...(options.dialogAgentMode
            ? { dialogAgentMode: options.dialogAgentMode }
            : {}),
          ...(allowedToolNames !== undefined ? { allowedToolNames } : {}),
          ...(blockedToolNames !== undefined ? { blockedToolNames } : {}),
          ...(options.unattended ? { unattended: true } : {}),
          ...(options.runtimeToolPolicyOverride
            ? { runtimeToolPolicyOverride: options.runtimeToolPolicyOverride }
            : {}),
          ...(options.parentWakeOnTerminal
            ? { parentWakeOnTerminal: true }
            : {}),
          ...(options.parentDialogId
            ? { parentThreadId: options.parentDialogId }
            : {}),
        }
      : undefined;
  const currentDialogId = options.continueDialogId ?? ulid();
  const freshDialog = options.freshDialog ?? !options.continueDialogId;


  // Ownership stamp for workspace tools invoked inside this turn — background
  // processes (launchProcess / auto-detached execShell) capture it at spawn
  // time so their terminal can resume *the dialog that launched them*. The
  // dialog id is known before the turn runs (continueDialogId, or the id minted
  // for a brand-new conversation), so even the first turn of a new dialog is
  // attributable without guessing from "the dialog open right now" later.
  const turnId = `turn-${ulid()}`;
  const runtimeContextWithOwnership: Record<string, any> = {
    ...(runtimeContext ?? {}),
    dialogId: currentDialogId,
    turnId,
    getProcessCausalDepth: options.getProcessCausalDepth,
  };

  const commandVersionBindings = new Map<string, Pick<LocalCommandObservation, "versionBinding" | "executionWorkspace">>();
  const commandAdapter = !options.runtimeKey || options.runtimeKey === "local"
    ? wrapLocalCommandWorkspaceObservation(baseAdapter, options.localRuntimeCwd ?? process.cwd(), commandVersionBindings, undefined, options.abortSignal)
    : baseAdapter;
  // adapter 链现在只有 commandAdapter（host task 包装层已移除）。
  let batchProviderStarted = false;
  let mainProviderStarted = false;
  let refusalModel = "";
  let turnPersisted = false;
  // Explicit, validated batch identity (see cliBatchIdentity.ts). Undefined =
  // ordinary turn: never infer a batch from `userMessages` alone. A mismatch is
  // a pre-send block: fail the turn before the provider is invoked, with the
  // structured error preserved as `localError`.
  let batchIdentity: ReturnType<typeof resolveCliBatchIdentity>;
  try {
    batchIdentity = resolveCliBatchIdentity(options);
  } catch (error) {
    options.output.write(`[nolo] ${error instanceof Error ? error.message : String(error)}\n`);
    return { exitCode: 1, localError: error };
  }
  const userId = resolveLocalUserId(options.env);
  const getTurnStore = () => getOrCreateSharedStore({
    env: options.env, cwd: options.localRuntimeCwd, fetchImpl: options.fetchImpl,
  });
  const canUseWorkSource = !options.ephemeral && !options.background && !options.internalTurn
    && options.env.NOLO_AGENT_RUN_CHILD !== "1";
  if (canUseWorkSource && options.userMessages?.length === 1) {
    try {
      const id = await resolvePersistedTurnUserMessageId({
        store: await getTurnStore(), userId, dialogId: currentDialogId,
        batchMessageIds: batchIdentity?.messageIds, userMessages: options.userMessages,
      });
      if (id) runtimeContextWithOwnership.userMessageId = id;
    } catch {
      // Unverifiable source: the work-memory executor will refuse the write.
    }
  }
  const markBatch = async (phase: "requested" | "completed") => {
    if (!batchIdentity) return;
    const store = await getOrCreateSharedStore({ env: options.env, cwd: options.localRuntimeCwd, fetchImpl: options.fetchImpl });
    try {
      await markCliUserBatchPhase(store, currentDialogId, batchIdentity.batchId, phase, batchIdentity.messageIds, phase === "requested" ? options.userMessages : undefined);
    } catch (error) {
      // `requested` is a pre-send gate: the provider was never invoked, so the
      // reply is not persisted. `completed` is handled atomically in saveTurn
      // (see cliBatchCompletion), never here.
      throw cliBatchPhaseFailure({ phase, batchId: batchIdentity.batchId, requestStarted: false, replyPersisted: false, cause: error });
    }
  };
  const adapter: AgentRuntimeHostAdapter = {
    ...commandAdapter,
    resolveProvider: async (...args) => {
      const provider = await commandAdapter.resolveProvider(...args);
      // Summary/compaction calls are not the main request and must not consume pending input.
      const isTextOnly = Boolean(args[1]?.textOnly);
      if (!isTextOnly) refusalModel = provider.model;
      return {
        ...provider,
        complete: async (...completeArgs) => {
          if (!isTextOnly) {
            mainProviderStarted = true;
          }
          if (batchIdentity && !isTextOnly && !batchProviderStarted) {
            await markBatch("requested");
            batchProviderStarted = true;
          }
          return provider.complete(...completeArgs);
        },
      };
    },
    // 工具执行直接走 ...commandAdapter 展开（无需再写一行透传）。
    saveTurn: async input => {
      // Attach the completion evidence to the SAME store.batch as the reply save
      // (see writeDialog/cliBatchCompletion). Success persists both; a failure
      // leaves the reply unpersisted and the tail at `requested`, so recovery
      // stays unknown instead of showing a persisted reply as a send failure.
      const completeBatch = Boolean(batchIdentity && batchProviderStarted && !input.result.error);
      // Mid-turn injected user batches share the SAME atomic completion. Their
      // durable pending records already carry the message body, so they are
      // excluded from the reply writes; only the tail receipt is updated. On a
      // failed/aborted turn nothing is marked completed — the tail stays
      // `requested` and recovery keeps reporting the provider outcome unknown.
      const injectedBatches = options.drainInjectedBatches ?? [];
      const injectedMessageIds = new Set(injectedBatches.flatMap(batch => batch.messageIds));
      const completeBatchIds = [
        ...(completeBatch ? [batchIdentity!.batchId] : []),
        ...(!input.result.error ? injectedBatches.map(batch => batch.batchId) : []),
      ];
      try {
        const saved = await commandAdapter.saveTurn({ ...input,
          // Receipt-backed user rows are excluded below to avoid duplicate persistence.
          // Keep their explicit identities for post-sync native memory capture.
          ...{ cliCaptureUserMessageIds: input.messages.filter(message => message.role === "user")
            .map(message => (message as { cliMessageId?: string }).cliMessageId)
            .filter((id): id is string => typeof id === "string") },
          messages: input.messages.filter(message => {
            const cliMessageId = (message as any).cliMessageId;
            if (!cliMessageId) return true;
            if (options.userMessages?.some(user => user.cliMessageId === cliMessageId)) return false;
            if (injectedMessageIds.has(cliMessageId)) return false;
            return true;
          }),
          ...(completeBatchIds.length ? { cliBatchCompletion: { batchIds: completeBatchIds } } : {}),
          ...(options.dialogTurnLease ? { cliDialogTurn: options.dialogTurnLease } : {}),
        });
        turnPersisted = true;
        return saved;
      } catch (error) {
        // The provider ran, but the reply/completion evidence was not confirmed
        // persisted. `requestStarted: true` keeps this distinct from a pre-send
        // block; never report it as "the model was never called".
        if (batchIdentity && batchProviderStarted) {
          throw cliBatchPhaseFailure({ phase: "completed", batchId: batchIdentity.batchId, requestStarted: true, replyPersisted: false, cause: error });
        }
        throw error;
      }
    },
  };
  const expandedMessage = (options.pastedTextStore?.items.size
    ? expandCollapsedPastes(options.message, options.pastedTextStore)
    : options.message);

  const commandObservations: LocalCommandObservation[] = [];
  const collectedToolImageArtifacts: import("../../agent-runtime/localLoopContract").LocalAgentToolImageArtifact[] = [];
  const retainCommandObservations = (result: RunAgentTurnResult): RunAgentTurnResult => {
    recordRunResultHeaderMeta(result, { commandObservations });
    return result;
  };
  const workingLabel = `${options.agentName} -> working locally`;
  const turnOutput = createCliTurnOutput({
    options,
    workingLabel,
  });
  turnOutput.spinner.start();
  try {
    // TUI 本机原件路径 → 安全附件卡（共享 describeAttachmentForModel，永不含 path/machineId）。
    // 机器 id 复用 currentMachineIdResolver / detectCurrentMachineId；取不到就不出卡（显式降级）。
    // 模型本轮 input 始终是安全卡；durable 落库形态由唯一 rollout 门控（复用
    // ENABLE_REMOTE_ATTACHMENT_PART_WRITES，默认关闭）：开启时改落结构化 local-file part
    // （持久化 content 携带 path/machineId），由 provider 边界投影回同一张安全卡。
    //
    // machineId 惰性解析：detectCurrentMachineId 的默认实现 probeLaunchable:true
    // 会真实枚举本机可启动 CLI（秒级）。无附件路径时根本不需要 machineId，
    // 无条件探测会把这笔开销摊到每一轮 local turn（含 refresh 重试 → ×2），
    // 2026-10-07 把 "auto mode refreshes missing local agent config" 拖过 5s 超时。
    const localAttachmentPaths = (options.localAttachmentPaths ?? []).filter(
      (p): p is string => typeof p === "string" && p.trim().length > 0,
    );
    const { cardText: localAttachmentCard, parts: localAttachmentParts } = buildLocalAttachments({
      paths: localAttachmentPaths,
      machineId:
        localAttachmentPaths.length > 0
          ? await resolveCurrentMachineId(options)
          : undefined,
      ...(options.localRuntimeCwd ? { workspaceRoot: options.localRuntimeCwd } : {}),
    });
    const messageForLocal = appendAttachmentCard(options.message, localAttachmentCard);
    // 唯一 rollout 门（不造第二开关）：关闭时 durable 形态逐字节保持旧行为（只带安全卡文本）。
    const durableAttachmentParts = ENABLE_REMOTE_ATTACHMENT_PART_WRITES
      ? localAttachmentParts
      : [];
    const hasDurableAttachments = durableAttachmentParts.length > 0;
    const runLocalAgentTurn = await loadRunLocalAgentTurn();
    // 会话级池姿态：目录缓存（启动预热，零网络 I/O）+ 一套纯函数三态判定。
    // 缓存未加载 → undefined（prompt 逐字不变），绝不在轮内触发目录拉取。
    //
    // 身份来源：私有/自建 Agent 的真实模型只在已加载的 agentConfig 里（与本地
    // prompt 装配同源），内置目录查不到它——用 resolveAgentModelIdentity 单干会
    // 让 `agent-user1-self`（glm-5.3-flash）恒拿 model: null → 姿态永远 undefined。
    // 只有目录非空（池可能已知）时才多读一次 config，其余路径零额外 I/O。
    const poolEntries = readCachedAgentCatalogEntries();
    const poolAgentConfig =
      poolEntries && poolEntries.length > 0 && userId
        ? await (async () => {
            try {
              return await adapter.loadAgentConfig(options.agentKey);
            } catch {
              return null;
            }
          })()
        : null;
    const poolIdentity = pickCallerPoolIdentityFromAgentConfig({
      agentConfig: poolAgentConfig,
      agentKey: options.agentKey,
      // --model 覆盖已在 adapter 层应用到 agentConfig，这里只是 config 未加载时的兜底。
      modelOverride: options.modelOverride?.model ?? null,
    });
    // 单调锁存（同一 dialogId 只算一次，含 undefined）：后台目录刷新绝不翻转
    // 已进 session 前缀的协作段文本，因此不会击穿前缀缓存。
    //
    // 锁存键只用**入口每轮恒定不变**的身份：`options.agentKey` + `--model` 覆盖。
    // 绝不拼 `poolIdentity`（含 config.model）：config 只在目录预热后才读得到，
    // 冷启动首轮会算出 `-` 末段锁住 undefined，次轮目录预热后变成 `glm-…`
    // 未命中原锁存 → 返回 true → 前缀从轻姿态翻成池顶姿态。
    const callerIsPoolTop = resolveLatchedCliCallerIsPoolTop({
      dialogId: currentDialogId,
      entries: poolEntries,
      agentKey: poolIdentity.agentKey,
      latchAgentKey: options.agentKey,
      latchModel: options.modelOverride?.model ?? null,
      model:
        poolIdentity.model ??
        resolveAgentModelIdentity({
          agentKey: options.agentKey,
          agentName: options.agentName,
        }).model ??
        null,
      userId,
    });
    const prepareDirectWorkMemorySource = canUseWorkSource && !batchIdentity && !options.userMessages?.length
      ? async (message: Parameters<typeof persistDirectWorkMemorySource>[0]["message"]) => persistDirectWorkMemorySource({
          store: await getTurnStore(), userId, dialogId: currentDialogId, turnId, freshDialog,
          input: {
            agentKey: options.agentKey, runtimeContext: runtimeContextWithOwnership,
            spaceId: options.spaceId, category: options.category,
            inheritedFromDialogKey: options.inheritedFromDialogKey, parentDialogId: options.parentDialogId,
          },
          message,
          ...(options.dialogTurnLease ? { dialogTurnLease: options.dialogTurnLease } : {}),
        })
      : undefined;
    const result = await runLocalAgentTurn({
      adapter,
      agentRef: options.agentKey,
      userLanguage: options.userLanguage ?? options.env.NOLO_LANG ?? null,
      input: buildUserInputContent(messageForLocal, options.imageUrls),
      userMessages: options.userMessages,
      ...(expandedMessage !== options.message || localAttachmentCard !== ""
        ? {
            persistedInput: hasDurableAttachments
              ? buildUserInputContent(
                  expandedMessage,
                  options.imageUrls,
                  durableAttachmentParts,
                )
              : buildUserInputContent(
                  appendAttachmentCard(expandedMessage, localAttachmentCard),
                  options.imageUrls,
                ),
            persistedInputReference: hasDurableAttachments
              ? buildUserInputContent(
                  options.message,
                  options.imageUrls,
                  durableAttachmentParts,
                )
              : buildUserInputContent(messageForLocal, options.imageUrls),
          }
        : {}),
      ...(options.pastedTextStore
        ? {
            contextReferenceResolver: (reference: LocalAgentTurnInput["input"]) =>
              canResolveCollapsedPasteReference(options.pastedTextStore!, reference),
          }
        : {}),
      continueDialogId: currentDialogId,
      ...(options.strictContinueHistory ? { strictContinueHistory: true } : {}),
      ...(freshDialog ? { freshDialog: true } : {}),
      fileWriteSessionId: currentDialogId,
      fileWriteGateEnabled: resolveFileWriteGateEnabled(options.env),
      spaceId: options.spaceId,
      category: options.category,
      inheritedFromDialogKey: options.inheritedFromDialogKey,
      parentDialogId: options.parentDialogId,
      runtimeContext: runtimeContextWithOwnership,
      ...(prepareDirectWorkMemorySource ? { prepareDirectWorkMemorySource } : {}),
      ...(prepareDirectWorkMemorySource && freshDialog && !options.continueDialogId &&
          !options.spaceId && options.freshLocalWorkRecallQuery !== undefined &&
          !isCliProviderAgentConfig(poolAgentConfig)
        ? { recallFreshWorkContext: async (message) => {
            try {
              if (!await prepareDirectWorkMemorySource(message)) return undefined;
            } catch {
              // Best effort: do not start reading without a verified local dialog.
              return undefined;
            }
            const block = await resolveCliWorkContext({
              env: options.env, dialogId: currentDialogId, requireLocalDialogAccess: true,
              userInput: options.freshLocalWorkRecallQuery,
              signal: options.abortSignal,
            });
            return { block };
          } }
        : {}),
      ...(!options.ephemeral ? { resolveInjectedUserMessageId: async (messages) => resolvePersistedTurnUserMessageId({
        store: await getTurnStore(), userId, dialogId: currentDialogId, userMessages: messages,
      }) } : {}),
      runKind: options.env.NOLO_AGENT_RUN_CHILD === "1" ? "subtask" : "interactive",
      resolveLocalTurnSurface: ({ agentConfig, effectiveToolNames, allowedToolNames, blockedToolNames, disabledToolNames }) =>
        buildCliLocalTurnSurface({
          grantId: turnId || currentDialogId || agentConfig.key,
          agentKey: agentConfig.key,
          actorId: resolveAuthenticatedLocalActorId(options.env),
          isSubtask: options.env.NOLO_AGENT_RUN_CHILD === "1",
          readOnly: options.readOnly === true,
          background: options.background === true,
          effectiveToolNames,
          allowedToolNames,
          blockedToolNames,
          disabledToolNames,
        }),
      ...(callerIsPoolTop === undefined ? {} : { callerIsPoolTop }),
      // 展示能力由宿主声明（TUI=narrow），非交互 CLI/后台留空 → unknown；
      // 排版段只在能力已知时由 localLoop 注入，server 线不读该字段。
      ...(options.responseViewport
        ? { responseViewport: options.responseViewport }
        : {}),
      background: options.background,
      noStream: options.noStream,
      ...(options.contextBlockScopes?.length
        ? { contextBlockScopes: options.contextBlockScopes }
        : options.extraContextBlocks?.length
          ? { contextBlocks: options.extraContextBlocks }
          : {}),
      ...(typeof options.timeoutMs === "number"
        ? { timeoutMs: options.timeoutMs }
        : {}),
      ...(options.actionGateHandler
        ? { onActionGate: options.actionGateHandler }
        : {}),
      ...(options.onWorkingModeChange
        ? { onWorkingModeChange: options.onWorkingModeChange }
        : {}),
      ...(options.onPartialText ? { onObservationEvent: (event: import("../../agent-runtime/observationStream").LocalLoopObservationEvent) => {
        if (event.kind === "text-delta") options.onPartialText?.(event.chunk);
      } } : {}),
      onLoopEvent: (event) => {
        if (event.kind === "llm-start") {
          turnOutput.showWorking();
        }
        // Pre-delta 阶段投影（batch 3）：localLoop 在首个 provider delta 前
        // 依次发出 validating-context → compacting → waiting-provider。此前
        // 只有 llm-start 才切到明确 working 文案，压缩期间 spinner/活动行停
        // 在通用 label 上——用户无法区分「卡在检查上下文 / 压缩 / 等模型」，
        // 正是本批次要消灭的静默空窗。compacting 行自带 Esc/Ctrl+C 取消提示。
        if (event.kind === "turn-phase") {
          turnOutput.showPhase(event.phase);
        }
        turnOutput.handleCompactionActivity(event);
        if (event.kind === "image-downgraded") {
          // 第 4 级降级提示：模型不支持图片，已用占位文本替代；给用户 escape hatch。
          // 不阻断当前轮——agent 拿到的是 [Image content omitted...] 占位文本，能继续跑。
          options.output.write(
            "[nolo] 当前 agent 被配置为不支持图片输入，图片已用占位文本替代。请检查模型的图片能力配置，或用 /switch 选择支持图片的 agent 后重新发送图片。\n",
          );
        }
        if (event.kind === "compaction") {
          // 记录压缩观测事件，turn 结束时由 turnOutput.finish() 渲染一行 dim 摘要。
          turnOutput.recordCompaction(event);
        }
        turnOutput.emitJsonlLoopEvent(event);
        options.onLoopEvent?.(event);
      },
      // Even a non-interactive CLI run needs a stable lifetime for host MCP sessions.
      abortSignal: options.abortSignal ?? new AbortController().signal,
      // 回合内注入（TUI 后台 run 唤醒直投）：透传给 local loop。
      ...(options.drainInjections ? { drainInjections: options.drainInjections } : {}),
      // tool-gist 化后 onToolEvent 无条件挂载（不再受 traceLocalTools 开关
      // 控制，显示模式合并为单一 gist 通道）——保留 alpha 的新形态。
      onToolEvent: (event) => {
        const observation = observeLocalCommandResult(event, options.localRuntimeCwd ?? process.cwd());
        if (observation) commandObservations.push({ ...observation, ...commandVersionBindings.get(event.toolCallId) });
        if (event.type === "tool-result" && event.imageArtifacts?.length) {
          // 已被回调即时消费的产物不再累计进 turnResult，避免中途分段 + 轮末收尾重复挂载。
          if (options.onToolImageArtifacts) {
            options.onToolImageArtifacts(event.imageArtifacts);
          } else {
            collectedToolImageArtifacts.push(...event.imageArtifacts);
          }
        }
        turnOutput.handleToolEvent(event);
      },
      ...(!options.noStream
        ? {
            onTextDelta: (chunk) => {
              turnOutput.pushText(chunk);
            },
            onReasoningDelta: (chunk) => {
              turnOutput.pushThinking(chunk);
            },
          }
        : {}),
    });
    turnOutput.finish(result.content);
    // Provenance-only records are persisted by the runtime, but are not CLI
    // usage results. Keep the terminal result shape stable when a provider did
    // not report usage, while retaining real usage (including explicit zeros).
    const usageRecords = result.usageRecords?.filter(
      (record) => Object.keys(record.usage ?? {}).length > 0,
    );
    const turnCredits = sumPlatformCredits(result.usageRecords);
    const turnTokens = withTurnCredits(buildTurnTokenUsage(result.usage, result.model), turnCredits);
    // 本轮**实际运行**模型的上下文窗口（auto-route 后是真正跑的那个）。
    // provider 不回 usage 帧时 turnTokens 为 undefined，状态行 chip 的窗口就只剩
    // 这一个来源；缺了它，自建 / custom agent（apiSource=custom，不在内置目录里）
    // 会一直显示 `ctx —`——agentKey 查不到窗口，调用点又只有 agentKey。
    const runContextWindow = result.model
      ? resolveAgentContextWindow({ model: result.model })
      : undefined;
    const turnResult: RunAgentTurnResult = {
      savedTurnPersisted: turnPersisted,
      mainProviderAttempted: mainProviderStarted,
      exitCode: 0,
      stopReason: result.stopReason,
      dialogId: result.dialogId,
      ...(typeof result.content === "string" && result.content.trim()
        ? { finalText: result.content }
        : {}),
      ...(result.title !== undefined ? { title: result.title } : {}),
      ...(result.titlePatchPromise ? { titlePatchPromise: result.titlePatchPromise } : {}),
      ...pickEmptyAssistantFlags(result),
      // 积分口径按「全轮」而非「最后一次调用」：result.usage 只是收尾那次
      // provider 调用的 usage，本轮前面 N-1 次工具循环调用（以及自动压缩摘要）
      // 的 cost 都只存在于 usageRecords 里。token 字段仍取 result.usage——
      // 上下文占用本来就该看最后一次调用的累计输入，不是各次相加。
      ...(turnTokens !== undefined ? { turnTokens } : {}),
      ...(turnCredits !== undefined ? { turnCredits } : {}),
      ...(usageRecords?.length ? { usageRecords } : {}),
      ...(runContextWindow !== undefined ? { contextWindow: runContextWindow } : {}),
      ...(collectedToolImageArtifacts.length > 0 ? { toolImageArtifacts: collectedToolImageArtifacts } : {}),
    };
    // 头元数据走旁路（不改结果对象形状）：见 agentRunResultFile.ts。
    // server/serverSync 与 writeDialog 远端同步共用同一判定（见 resolveResultServerMeta）。
    const serverMeta = resolveResultServerMeta({
      env: options.env ?? {},
      userId: resolveLocalUserId(options.env ?? {}),
      hasSubjectRefs: (buildSubjectRefs(options)?.length ?? 0) > 0,
    });
    recordRunResultHeaderMeta(turnResult, {
      commandObservations,
      model: result.model,
      dialogServer: serverMeta.server,
      serverSync: serverMeta.serverSync,
    });
    return turnResult;
  } catch (error) {
    turnOutput.spinner.stop();
    // Abort/error bypasses finish() (it lives on the success path). A user stop
    // drops the transient TUI progress buffer; a genuine failure preserves the
    // prose that arrived, since it may be the answer.
    turnOutput.cancel({
      preservePendingNarration:
        (error as { code?: string })?.code !== LOCAL_TURN_ABORTED_CODE &&
        !options.abortSignal?.aborted,
    });
    // localLoop saveTurn()s on failure/abort and hangs dialogId on the error
    // so TUI can keep state.dialogId and the next message --continues instead
    // of opening a fresh dialog (402 / provider errors used to "amnesia").
    const savedDialogId = (error as { dialogId?: string })?.dialogId;
    // 中断/失败前已经发生的 provider 调用照样扣了费（localLoop 把同一批
    // usageRecords 既存进 saveTurn 也挂到错误上）。不带出去的话，Esc 掉一轮
    // 长对话 = 状态行凭空少算一整轮，而余额是实实在在扣了的。
    const abortedUsageRecords = (
      error as { usageRecords?: RunAgentTurnResult["usageRecords"] }
    )?.usageRecords;
    const abortedTurnCredits = sumPlatformCredits(abortedUsageRecords);
    if (
      (error as { code?: string })?.code === LOCAL_TURN_ABORTED_CODE ||
      options.abortSignal?.aborted
    ) {
      // User-initiated stop: the TUI reports it; nothing failed.
      // If a tool was still running when the stop landed, localLoop attaches
      // its name (error.pendingToolName) so the caller can tell the user the
      // tool may still finish in the background.
      //
      // A user stop still produces no finalText or invented assistant conclusion.
      // Completed command observations survive through the metadata side-channel;
      // settlement may persist a header-only receipt, not partial assistant prose.
      const pendingToolName = (error as { pendingToolName?: string })
        ?.pendingToolName;
      return retainCommandObservations({
        exitCode: 0,
          savedTurnPersisted: turnPersisted,
        mainProviderAttempted: mainProviderStarted,
          streamInterrupted: true,
        ...(savedDialogId ? { dialogId: savedDialogId } : {}),
        ...(pendingToolName ? { pendingToolName } : {}),
        ...(abortedTurnCredits !== undefined ? { turnCredits: abortedTurnCredits } : {}),
        ...(abortedUsageRecords?.length ? { usageRecords: abortedUsageRecords } : {}),
      });
    }
    // 启动期 429 兜底：分类命中 rate-limit 时与 run 中途同语义落冷却（幂等）。
    // 冷却截止沿用 localLoop 把 dialogId 挂错误上的既有模式挂在错误对象上，
    // 供 formatLocalTurnFailureLine / describeLocalRunFailure 在 429 紧凑块里渲染
    // 「冷却至 HH:MM」——不再另起一行中文说明（该分支只在 cooldownUntil 存在时触发，
    // 而它只可能来自 rate-limit）。
    const cooldownUntil = await markStartupRateLimitCooldown(
      options,
      baseAdapter,
      toErrorMessage(error),
    );
    if (cooldownUntil) {
      (error as { cooldownUntil?: string }).cooldownUntil = cooldownUntil;
    }
    if (settings.reportFailure) {
      // 单条可操作错误（batch 3）：deadline 类错误走 formatLocalTurnFailureLine
      // 的可操作映射（含「消息已保留 + 重试/切换/compact」出口），其余错误保留
      // 原始 failed 行。非交互模式（stdout 可能是管道/脚本）把失败行写 stderr，
      // 让 stdout 只承载回合输出；TUI/测试注入的 output 无 writeErr 时回退 write。
      //
      // 交互宿主去重：options.interactiveHost 为 true 且是 localContextCoverageFailure 时，
      // 错误由结构化 preflightBlocked 交由宿主（如 tuiTurnRunner）统一通过系统提示呈现，
      // 底层不再向 output 写入 [nolo] contextPreflightBlockedHint，避免双重输出。
      const suppressOutput = options.interactiveHost && isLocalContextCoverageFailure(error);
      if (!suppressOutput) {
        const failureLine = formatLocalTurnFailureLine(error);
        if (typeof options.output.writeErr === "function") {
          options.output.writeErr(failureLine);
        } else {
          options.output.write(failureLine);
        }
      }
    }
    const isCoverage = isLocalContextCoverageFailure(error);
    const persisted = turnPersisted;
    const isTruePreflight = isCoverage && !persisted && !mainProviderStarted;
    const refusal = isCoverage ? contextRefusalDiagnostics(error) : undefined;
    if (isCoverage) {
      // Terminal failure boundary: once per turn, not per compaction/provider attempt.
      console.warn(`[nolo] context-refusal ${JSON.stringify({
        dialogId: savedDialogId ?? currentDialogId,
        agentKey: options.agentKey,
        model: refusalModel,
        reason: refusal?.reason ?? "unknown",
        historyTokens: refusal?.historyTokens ?? -1,
        budget: refusal?.budget ?? -1,
        largestMessageTokens: refusal?.largestMessageTokens ?? -1,
        droppedCount: refusal?.droppedCount ?? 0,
        detail: refusal?.detail ?? "diagnostics-unavailable",
      })}`);
    }

    return retainCommandObservations({
      exitCode: 1,
      localError: error,
      savedTurnPersisted: persisted,
      mainProviderAttempted: mainProviderStarted,
      failureSubclass: classifyFailureSubclass({
        message: toErrorMessage(error),
        body: error,
      }),
      ...(savedDialogId ? { dialogId: savedDialogId } :
        isCoverage ? { dialogId: currentDialogId } : {}),
      ...(isTruePreflight ? {
        preflightBlocked: { code: "LOCAL_CONTEXT_COVERAGE_REQUIRED" as const, phase: "preflight" as const,
          retryable: true as const, mainRequestSent: false as const,
          ...(refusal ? { refusal } : {}) },
      } : {}),
      ...(abortedTurnCredits !== undefined ? { turnCredits: abortedTurnCredits } : {}),
      ...(abortedUsageRecords?.length ? { usageRecords: abortedUsageRecords } : {}),
    });
  }
}

/** Resolve local credential keys for success cleanup (cooldown is reference-only). */
async function resolveLocalCredentialKeysForDispatch(
  options: RunAgentTurnOptions,
): Promise<{
  credentialKey?: string;
  matchedKey?: string;
  recordSuccess?: (status: number, body?: unknown) => Promise<unknown>;
} | null> {
  // 云后端 runtimeKey（gcp / instabox / machine:*）的 run 由服务端通道执行，
  // 本地 adapter 不参与：这里若照旧构造它，本地通道的 fail-closed 闸门
  // （assertRuntimeKeyLocalFulfillable）会错误地打死一次合法的 server 派发
  // （实测：`--runtime-key instabox` 的 HTTP 派发前预检直接抛错）。本地冷却
  // 预检本就只对本地 runtime 有意义 → 显式放行，交给 server 端 admission guard。
  if (options.runtimeKey && !isDockerRuntimeKey(options.runtimeKey)) return null;
  const adapter = resolveLocalRuntimeAdapter(options);
  if (!adapter || typeof adapter.loadAgentConfig !== "function") return null;
  let config: unknown;
  try {
    config = await adapter.loadAgentConfig(options.agentKey);
  } catch {
    // 本地无配置（如平台 agent）→ 无法判定本地冷却，交给 server 端 guard。
    return null;
  }
  if (!config || typeof config !== "object") return null;
  // 与 wrapLoadAgentConfigWithModelOverride 同一取法：runtime config 可能包着
  // 原始记录，credential 归属字段（apiKeyRef/credentialRef/customProviderUrl/key）
  // 在 rawRecord 上。
  const baseRecord =
    (config as { rawRecord?: Record<string, unknown> }).rawRecord ??
    (config as unknown as Record<string, unknown>);
  let credentialKey = resolveCredentialKeyWithFallback(
    baseRecord.agentKey || baseRecord.key
      ? baseRecord
      : { ...baseRecord, agentKey: options.agentKey },
  );
  // 外来 OAuth agent（resolveOAuthChannelOwnerSkip 命中）的 run 走所有者通道，
  // 不使用本机凭据——本机 credential 级冷却条目对其是 false positive（收藏者
  // 自己的历史 429 与 owner 通道无关）。跳过本机成功回写。
  if (
    credentialKey &&
    resolveOAuthChannelOwnerSkip(
      config as Parameters<typeof resolveOAuthChannelOwnerSkip>[0],
      options,
    )
  ) {
    return null;
  }
  const env = options.env as NodeJS.ProcessEnv;
  const now = Date.now();
  const entry = credentialKey
    ? await readEffectiveCredentialEntry(credentialKey, env, now).catch(() => undefined)
    : undefined;
  const recorder = adapter as AgentRuntimeHostAdapter & {
    recordStartupAvailabilityForAgent?(
      agentRef: string,
      status: number,
      body?: unknown,
    ): Promise<unknown>;
  };
  return {
    credentialKey,
    matchedKey: entry?.matchedKey,
    // 真实 status/body 由调用方透传（不再固定 200 无 body）：HTTP 2xx 的 body 里
    // 也可能带配额错误码，固定成功的判定会把这类响应当成恢复而清掉冷却。
    recordSuccess: recorder.recordStartupAvailabilityForAgent
      ? (status: number, body?: unknown) =>
          recorder.recordStartupAvailabilityForAgent!(options.agentKey, status, body)
      : undefined,
  };
}

/** Explicit facts shared by successful/aborted folds and failed auto turns; preserve false. */
function projectLocalTurnFacts(result: RunAgentTurnResult): Pick<RunAgentTurnResult,
  "savedTurnPersisted" | "mainProviderAttempted" | "preflightBlocked" | "localError"> {
  return {
    ...(result.savedTurnPersisted !== undefined ? { savedTurnPersisted: result.savedTurnPersisted } : {}),
    ...(result.mainProviderAttempted !== undefined ? { mainProviderAttempted: result.mainProviderAttempted } : {}),
    ...(result.preflightBlocked !== undefined ? { preflightBlocked: result.preflightBlocked } : {}),
    ...(result.localError !== undefined ? { localError: result.localError } : {}),
  };
}

/**
 * 本地 turn 结果 → 对外 RunAgentTurnResult 的唯一重建口。
 *
 * 为什么是显式函数而不是调用点手写展开：auto→local 成功路径有两处重建
 * （主路径 + 本地配置刷新重试），各自手写白名单曾在 fix/tui-session-credits
 * 里漏掉 `turnCredits` —— TUI 的 accumulateSessionCredits 拿到 undefined，
 * 状态行 ⚡ 从此不显示，而 context 芯片（turnTokens）正常，形成「扣了费、
 * 上下文在走、积分消失」的不对称。收敛到一处 + 单测钉死字段清单。
 */
export function foldLocalResultForTui(
  localResult: RunAgentTurnResult,
): RunAgentTurnResult {
  const folded: RunAgentTurnResult = {
    exitCode: localResult.exitCode,
    ...projectLocalTurnFacts(localResult),
    ...(localResult.dialogId ? { dialogId: localResult.dialogId } : {}),
    ...(localResult.title !== undefined ? { title: localResult.title } : {}),
    ...(localResult.titlePatchPromise
      ? { titlePatchPromise: localResult.titlePatchPromise }
      : {}),
    // 空 assistant 兜底成因必须随行：后台 run 的结算（resolveRunOutcome 的
    // isStalledOrTruncated）靠它把截断轮判成 stalled 而不是 clean 失败。
    ...pickEmptyAssistantFlags(localResult),
    ...(localResult.turnTokens ? { turnTokens: localResult.turnTokens } : {}),
    // 平台积分必须随行：runLocalAgentTurnForCli 里 sumPlatformCredits 已按
    // 「全轮逐次求和」算好（只认 billing_unit === "credits" 的平台计费帧）。
    ...(localResult.turnCredits !== undefined
      ? { turnCredits: localResult.turnCredits }
      : {}),
    // 逐帧用量明细必须随行：cli-local 计费走 fail-open 客户端记账，服务端没有
    // 逐帧记录，TUI 计费审计（appendTurnBillingAudit）要靠它对账。白名单历史上
    // 漏过 turnCredits（fix/tui-session-credits），usageRecords 是同坑位新字段。
    ...(localResult.usageRecords?.length
      ? { usageRecords: localResult.usageRecords }
      : {}),
    ...(localResult.streamInterrupted
      ? { streamInterrupted: localResult.streamInterrupted }
      : {}),
    ...(localResult.pendingToolName
      ? { pendingToolName: localResult.pendingToolName }
      : {}),
    // 结论正文必须随行：auto→local 是本函数的唯一出口（runAgentTurn 的两处
    // 成功分支都 return foldLocalResultForTui(...)），漏掉它 = 默认派发路径
    // 上 finalText 永远到不了结算点 → agentRunCommand 的 settleRunTerminal-
    // Authoritatively 拿不到 lastAssistantText → `.result.md` 不写、status 无
    // resultFile，编排者只能去啃带 ANSI 的 .log（同坑位历史：turnCredits）。
    ...(localResult.finalText ? { finalText: localResult.finalText } : {}),
    ...(localResult.failureSubclass
      ? { failureSubclass: localResult.failureSubclass }
      : {}),
    // 窗口上限必须随行：provider 不回 usage 帧（自有 API / 订阅制 CLI）时
    // turnTokens 为 undefined，状态行 ctx chip 的窗口就只剩这一个来源；白名单
    // 漏掉它 = 自建 custom agent 永远显示 `ctx —`（同坑位历史：turnCredits）。
    ...(localResult.contextWindow !== undefined
      ? { contextWindow: localResult.contextWindow }
      : {}),
  };
  // 头元数据旁路随行（见 agentRunResultFile.ts），否则 auto→local 的头会丢 model。
  const headerMeta = getRunResultHeaderMeta(localResult);
  recordRunResultHeaderMeta(folded, headerMeta);
  return folded;
}

export async function runAgentTurn(options: RunAgentTurnOptions): Promise<RunAgentTurnResult> {
  const authToken = resolveAuthToken(options.env);
  const requestedRuntimeMode = resolveRequestedRuntimeMode(options);

  // `--machine-shell`（requireRemoteDispatch）：本 run 只能在绑定机器执行。
  // 解析成 local 时显式报错退出 1，绝不静默在本机执行（历史问题：只挡了显式
  // --local，NOLO_RUNTIME_MODE=local 仍会在本机跑）。
  if (options.requireRemoteDispatch && requestedRuntimeMode === "local") {
    options.output.write(MACHINE_SHELL_LOCAL_REFUSAL_MESSAGE);
    return { exitCode: 1 };
  }
  // 锁定 server 派发：不给 auto→local 早退留口子（本机成功即返回 = 用户以为在
  // 远程执行，实际在本机），也不受 NOLO_RUNTIME_MODE=local 覆盖。
  const runtimeMode = options.requireRemoteDispatch
    ? "server"
    : requestedRuntimeMode;

  if (runtimeMode === "local") {
    // docker / local / instabox 由本机通道兑现（能力表统一真值判定）。
    // 其余无法在本机兑现的云后端（gcp / machine:*）直接拦截报错。
    const runtimeKeyIsLocallyFulfillable =
      resolveCliLocalRuntimeKeyCapability(options.runtimeKey).fulfillableByCliLocal;
    if (options.runtimeKey && !runtimeKeyIsLocallyFulfillable) {
      options.output.write("[nolo] 本地 run 由本机沙盒决定，不支持指定云后端\n");
      return { exitCode: 1 };
    }
    return runInjectedLocalAgentTurn(options);
  }

  if (runtimeMode === "auto" && !options.runtimeKey && shouldAttemptAutoLocal(options)) {
    // Keep the raw adapter's preparation side effects paired with tools/provider
    // execution. Only successful reads of this turn's target agent are reused;
    // model overrides and ephemeral behavior remain layered above this snapshot.
    const rawAdapter = resolveLocalRuntimeAdapter(options);
    let config: Awaited<ReturnType<AgentRuntimeHostAdapter["loadAgentConfig"]>> | undefined;
    const invalidateConfig = () => { config = undefined; };
    if (rawAdapter) {
      options = {
        ...options,
        localRuntimeAdapter: {
          ...rawAdapter,
          loadAgentConfig: async (agentRef) => {
            if (agentRef !== options.agentKey) {
              return rawAdapter.loadAgentConfig(agentRef);
            }
            if (config) return config;
            const loaded = await rawAdapter.loadAgentConfig(agentRef);
            if (loaded) config = loaded;
            return loaded;
          },
        },
      };
    }
    const skipLocal = await shouldSkipAutoLocalForServerPlatformTools(options);
    if (!skipLocal) {
      let localResult = await runLocalAgentTurnForCli(options, {
        reportFailure: false,
      });
      if (localResult.exitCode === 0) {
        return foldLocalResultForTui(localResult);
      }
      invalidateConfig();
      if (
        isMissingLocalAgentConfigError(localResult.localError, options.agentKey)
      ) {
        // Local config refresh is local-adapter only; still prefer local before any server path.
        options.output.write(
          `[nolo] Local agent config was missing; refreshing local config and retrying local once.\n`,
        );
        try {
          const refreshed = await refreshMissingLocalAgentConfig(options);
          if (refreshed) {
            const retriedLocalResult = await runLocalAgentTurnForCli(options, {
              reportFailure: false,
            });
            localResult = retriedLocalResult;
            if (retriedLocalResult.exitCode === 0) {
              return foldLocalResultForTui(retriedLocalResult);
            }
            invalidateConfig();
          }
        } catch {
          invalidateConfig();
          // Fall through to surface local runtime failure.
        }
      }
      const localErrorMessage = localResult.localError
        ? toErrorMessage(localResult.localError)
        : "local runtime failed";
      const failureSubclass =
        localResult.failureSubclass ??
        classifyFailureSubclass({
          message: localErrorMessage,
          body: localResult.localError,
        });
      const suppressAutoFailureOutput =
        options.interactiveHost &&
        Boolean(localResult.preflightBlocked || isLocalContextCoverageFailure(localResult.localError));
      if (!suppressAutoFailureOutput) {
        options.output.write(describeLocalRunFailure(localErrorMessage, localResult.localError));
      }
      // 与中断出口同源：救援摘要用量并入逐帧明细（每条出口只记一次）。
      const failureCoverageUsage = (
        localResult.localError as { compactionUsage?: Record<string, unknown> } | null | undefined
      )?.compactionUsage;
      const failureUsageRecords: RunAgentTurnResult["usageRecords"] = failureCoverageUsage
        ? [...(localResult.usageRecords ?? []), {
          // 形状对齐逐帧明细：callId 必填且本轮只有这一条救援摘要，
          // model 用固定标签（摘要走平台托管或当前 provider，无法从错误取得）。
          callId: "compaction-rescue",
          usage: failureCoverageUsage,
          model: "context-compaction",
        }]
        : localResult.usageRecords;
      const failedResult: RunAgentTurnResult = {
        exitCode: 1,
        ...projectLocalTurnFacts(localResult),
        failureSubclass,
        ...(localResult.dialogId ? { dialogId: localResult.dialogId } : {}),
        // 失败轮同样可能已发生平台计费（abort/失败照样扣费）：turnCredits 与
        // 逐帧明细一起随行，否则审计日志在 auto 失败路径上缺账。
        ...(localResult.turnCredits !== undefined
          ? { turnCredits: localResult.turnCredits }
          : {}),
        ...(failureUsageRecords?.length
          ? { usageRecords: failureUsageRecords }
          : {}),
      };
      recordRunResultHeaderMeta(failedResult, getRunResultHeaderMeta(localResult));
      return failedResult;
    }
  }

  if (!authToken) {
    options.output.write(
      "[nolo] This install needs an auth token before it can talk to agents.\n" +
        "Run `nolo login`, or set AUTH_TOKEN / NOLO_SERVER for non-interactive runs.\n",
    );
    return {
      exitCode: 1,
      error: "Authentication required: run `nolo login` or set AUTH_TOKEN / NOLO_SERVER.",
    };
  }

  // HTTP/server path 同样支持 ephemeral（请求体透传 ephemeral: true，
  // 服务端据此跳过 dialog 持久化），与本地 wrapAdapterEphemeral 一致。
  // 无需在此警告"仅 local 生效"——那是修复前的过时语义。

  // Read advisory cooldown state; never veto HTTP dispatch.
  const localAvailability = await resolveLocalCredentialKeysForDispatch(options);
  // httpOutcome 只是本函数判可用性的内部管道（见 HttpTurnOutcome），不进入对外的
  // RunAgentTurnResult：解构掉再返回，公开结果形状保持不变。
  const { httpOutcome, ...httpResult } = await runHttpAgentTurn(options, authToken);
  // 流中断（exitCode 0 + streamInterrupted，见 runHttpAgentTurn 内 abort 分支）
  // 不代表 HTTP 派发成功，不能据此清冷却。
  if (
    httpResult.exitCode === 0 &&
    !httpResult.streamInterrupted &&
    localAvailability
  ) {
    // 用上游真实 status + body 判（共享纯函数识别「2xx 但 body 带配额错误码」）；
    // 拿不到 outcome 时不猜成功，跳过这次可用性回写。
    const action = httpOutcome
      ? resolveAvailabilityAction(httpOutcome.status, httpOutcome.body, Date.now())
      : undefined;
    if (action?.kind === "clear") {
      const keyToClear = localAvailability.credentialKey || localAvailability.matchedKey;
      if (keyToClear) {
        await clearCredentialAvailability(
          keyToClear,
          options.env as NodeJS.ProcessEnv,
        ).catch(() => undefined);
      }
    }
    if (httpOutcome) {
      // action 为 mark 时这里落冷却（不再被上面的直接 clear 抹掉）。
      await localAvailability
        .recordSuccess?.(httpOutcome.status, httpOutcome.body)
        .catch(() => undefined);
    }
  }
  return httpResult;
}
