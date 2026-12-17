import { isPlatformPaidAgentCall } from "../../ai/agent/platformPaidCall";
import { DYNAMIC_DISCOVER_TOOLS_NAME, executeDynamicDiscoverTools, extractColdCatalogDescriptions, getOpenAiToolName } from "../../agent-runtime/dynamicToolDiscovery";
import { isHotEagerTool } from "../../agent-runtime/toolDiscovery";
import { confirmMcpOnHost } from "../mcp/mcpHostConfirmation";
import { getHostApprovalRenderer } from "./hostApprovalFlow";
import { openMcpLocalRuntimeManagement, createMcpLocalRuntimeAdapter } from "../mcp/mcpLocalRuntimeAdapter";
import { resolveAgentImageInputSupport } from "../../ai/llm/agentCapabilities";
import type { LocalCompactionSummaryFallback } from "../../agent-runtime/localAutoCompaction";
import { createTuiSummaryLlmCaller } from "./tuiSummaryLlmCaller";
import { getLocalShellLifecycle } from "../../agent-runtime/localToolPolicy";
import { resolveBuiltinSkillEntry } from "../../ai/skills/builtinSkillRegistry";
import { buildAccountAutoReviewAuthorizationBlock } from "../../ai/skills/autoReviewSkill";
import { extractQuotaSnapshot } from "../../ai/agent/quotaSnapshot";
import { resolveUserSkillRuntime } from "../../ai/skills/userSkillRuntime";
import {
  resolveUserEnabledSkills,
  type UserSkillPreferences,
} from "../../ai/skills/userSkills";
import { resolveRequestToolSurface } from "../../agent-runtime/runtimeToolSurface";
import type {
  AgentRuntimeAgentConfig,
  AgentRuntimeHostAdapter,
  AgentRuntimeProviderResolveOptions,
  AgentRuntimeSaveTurnInput,
} from "../agentRuntimeLocal";
import { resolveLocalProvider } from "./providerResolution/resolveLocalProvider";
import { resolveProviderResolveOverrides } from "./providerResolveOverrides";
import type { ProviderResolutionContext } from "./providerResolution/providerResolutionContext";
import { resolveLocalRuntimePaths } from "./localRuntimePaths";
import type {
  AgentRuntimeChatMessage,
  AgentRuntimeProvider,
  AgentRuntimeResult,
  AgentRuntimeToolCall,
  AgentRuntimeToolCallInput,
  AgentRuntimeToolResult,
} from "../../agent-runtime";
import type { PermissionRequest } from "../../agent-runtime/actionGate";
import { getLogger } from "../diagnostics";

/**
 * Interactive choice request surfaced by the local `ask_user` executor.
 * When a `requestUserChoice` callback is wired (interactive TUI), the executor
 * calls it to show an arrow-key select dialog docked above the composer; the
 * resolved userMessage becomes the next user turn. When absent (headless / CI /
 * non-TTY), the executor falls back to returning the raw JSON payload and the
 * toolOutput renderer prints a numbered text menu.
 */
import {
  readDialogFromLocalDb,
  type LocalDialogReadResult,
} from "../../agent-runtime/localDialogRead";
import type {
  LocalAgentTurnInput,
  LocalAgentTurnResult,
} from "../../agent-runtime/localLoop";
import type { CliKvDb, HybridRecordStore } from "./hybridRecordStore";
import { parseUserIdFromAuthToken } from "../cliEnvHelpers";
import {
  createLocalRunIsolationNoticeEmitter,
  describeLocalRunExecutionIsolation,
  recordLocalRunExecutionIsolation,
  resolveLocalRunExecutionIsolationFact,
} from "./localRunExecutionIsolation";
import { buildSettingsSyncMarkerKey } from "./localRuntimeSettingsFreshness";
import {
  buildSettingsSyncMarkerRecord,
  didRemoteSettingsWinRefresh,
  isSettingsSyncDue,
  SETTINGS_REFRESH_RETRY_MS,
  SETTINGS_REMOTE_MISS_RETRY_MS,
  SETTINGS_REMOTE_READ_TIMEOUT_MS,
} from "core/settingsSyncFreshness";
import { createTokenKey, createUserKey, dialogMessageRange } from "../../database/keys";
import { prepareTokenUsageData } from "../../ai/token/prepareTokenUsageData";
import { inlineImageUrlsForCustomProvider } from "../../ai/chat/inlineImageUrlsForCustomProvider";
import {
  LOCAL_CODEX_AGENT_ID,
  LOCAL_CODEX_AGENT_KEY,
  NOLO_DEFAULT_AGENT_ID,
  NOLO_DEFAULT_AGENT_KEY,
} from "../agentAliases";
import { isCompiledBinary } from "../cliEnvHelpers";
import type { CliFetchImpl } from "../cliFetch";
import { clipCompactText } from "core/clipCompactText";
import type { CollapsedPasteStore } from "core/collapsedPaste";
import { normalizeAgentHandle } from "core/agentHandle";
import { toErrorMessage } from "core/errorMessage";
import { isRecord } from "core/isRecord";
import { asOptionalTrimmedString } from "core/optionalString";
import { asRecordOrEmpty } from "core/recordOrEmpty";
import { asTrimmedNonEmptyStringArray } from "core/stringArray";
import { asTrimmedString } from "core/trimmedString";
import { summarizeEndpoint } from "core/summarizeEndpoint";

/**
 * Heavy agent-runtime / AI / local-DB modules are top-level static imports.
 *
 * Rationale: the publish pipeline (buildPublish.ts) bundles index.ts into a
 * single-file index.js via esbuild. esbuild cannot statically analyze
 * createRequire() dynamic paths, so any `require("...ts")` residual survives
 * in the bundle verbatim; the published package ships only index.js + README
 * (no .ts files), so at runtime the require resolves to a path outside the
 * package and throws MODULE_NOT_FOUND on first local-runtime use. Static
 * imports let esbuild inline every dependency into the single-file bundle.
 *
 * Paths below must remain present as import specifiers (without .ts
 * extension) for source-contract tests (e.g. fileCredentialBroker wiring).
 */

/**
 * 唯一真源见 `ai/agent/cliExecutor` 的 CliExecuteResult / CliExecuteResultLoose。
 * 这里保留导出名以免改动调用方，但不再手写一份同形对象——历史上有三份重复定义，
 * 其中两份漏掉了 usage，导致 CLI 通道报告的用量在类型层被静默丢弃。
 */
export type CliExecuteResult = import("ai/agent/cliExecutor").CliExecuteResultLoose;
export type CliImageInput = { source: string };
import type { ReadToolFn } from "./cliLocalToolExecutors";
import {
  isPlatformProxySafeRetryStreamError,
  withProviderStreamRetry,
} from "./providerStreamRetry";

import {
  resolveRuntimeServerUrl as _resolveRuntimeServerUrl,
  resolveRuntimeAuthToken as _resolveRuntimeAuthToken,
  remoteDialogSyncTimeout as _remoteDialogSyncTimeout,
  setRemoteDialogSyncTimeoutForTest as _setRemoteDialogSyncTimeoutForTest,
  type EnvLike,
} from "./localRuntimeHelpers";
// Re-export for test compatibility (existing imports from localRuntimeAdapter).
export { setRemoteDialogSyncTimeoutForTest } from "./localRuntimeHelpers";
import {
  postRemoteRecord,
  syncLocalDialogEvidenceToRemote,
  prepareRemoteDialogEvidenceRecord,
} from "./cliRemoteDialogSync";
// Re-export for test/external compatibility (agentRun.ts imports from localRuntimeAdapter).
export {
  postRemoteRecord,
  syncLocalDialogEvidenceToRemote,
  prepareRemoteDialogEvidenceRecord,
} from "./cliRemoteDialogSync";
// Resolve at call-site level — the helpers module owns the canonical implementations.
const resolveRuntimeServerUrl = _resolveRuntimeServerUrl;
const resolveRuntimeAuthToken = _resolveRuntimeAuthToken;
const remoteDialogSyncTimeout = _remoteDialogSyncTimeout;

// Fetch retry + loopback bypass extracted to localRuntimeFetchRetry.ts.
// Re-exported here (barrel) so existing `from "./localRuntimeAdapter"` imports
// keep working. isLoopbackUrl now reuses core/localOrigins for single-source
// loopback detection (previously duplicated here).
export {
  fetchWithTransientRetry,
  isLoopbackUrl,
  defaultLoopbackRequest,
  type FetchInput,
  type FetchInit,
} from "./localRuntimeFetchRetry";
import {
  fetchWithTransientRetry,
  defaultLoopbackRequest,
  type FetchInput,
  type FetchInit,
} from "./localRuntimeFetchRetry";

// The server can explicitly reject new platform-chat admissions with
// `503 core_draining` for the duration of a single-origin PM2 deploy. These
// responses are safe to retry because the provider call was not started.
// Keep 502/504 terminal: they are ambiguous without durable turn idempotency.
// The long drain budget is now handled inside `fetchWithTransientRetry`
// (core_draining responses only), so no platform-specific constant is needed.
import {
  parseLocalToolBudgets,
  resolveExecShellDetachMs,
  assertWithinLocalToolBudget,
} from "./cliLocalToolBudget";
import {
  resolveBuiltinLocalCliAgentConfig,
  readAgentFromStore,
} from "./cliLocalAgentRecordReader";
import { createChildShellApprovalHostResolver, resolveChildApprovalBinding } from "./childShellApprovalHostResolver";
import { loadCliDialogHistoryWithSource } from "./cliDialogHistoryFallback";
import {
  shouldUseDeclaredOnlyLocalWorkspaceTools,
} from "./cliWorkspaceToolVariants";
import {
  parseJsonObject,
  isCliProviderAgent,
  resolveCliProviderName,
  stringifyRuntimeMessageContent,
  buildPromptForCliProvider,
  collectCliProviderImageInputs,
  buildDelegatedTaskContent,
} from "./cliProviderHelpers";
export { extractLastUserText } from "../agentRuntimeLocal";
export {
  BUILTIN_NOLO_AGENT_KEY,
  isBuiltinNoloAgentRef,
  isBuiltinNoloAgentConfig,
  withResolvedRuntimeToolSurface,
  resolveLocalUserId,
  localTurnHasSubjectRefs,
} from "./cliAgentConfigHelpers";
import {
  BUILTIN_NOLO_AGENT_KEY,
  isBuiltinNoloAgentRef,
  isBuiltinNoloAgentConfig,
  withResolvedRuntimeToolSurface,
  resolveLocalUserId,
  localTurnHasSubjectRefs,
} from "./cliAgentConfigHelpers";
export {
  LOCAL_SERVER_TABLE_TOOL_NAMES,
  LOCAL_SERVER_TABLE_TOOL_NAME_SET,
  LOCAL_SERVER_WEB_TOOL_NAMES,
  LOCAL_SERVER_WEB_TOOL_NAME_SET,
  REGISTRY_INJECTED_TOOL_NAMES,
} from "./cliToolClassification";
import {
  LOCAL_SERVER_TABLE_TOOL_NAMES,
  LOCAL_SERVER_TABLE_TOOL_NAME_SET,
  LOCAL_SERVER_WEB_TOOL_NAMES,
  LOCAL_SERVER_WEB_TOOL_NAME_SET,
} from "./cliToolClassification";
import { buildServerPlatformToolExecutors } from "./cliServerPlatformToolExecutors";
export type {
  UserChoiceOption,
  UserChoiceRequest,
  UserChoiceResult,
  CliLocalRuntimeDb,
} from "./localRuntimeAdapterTypes";
import type {
  UserChoiceOption,
  UserChoiceRequest,
  UserChoiceResult,
  CliLocalRuntimeDb,
} from "./localRuntimeAdapterTypes";
import {
  buildLocalToolExecutors,
  buildCliWorkspaceToolExecutors,
} from "./cliLocalToolExecutors";
// Direct static imports replace the former lazy ensureHeavyCliLocalRuntimeModules
// indirection — see the rationale block at the top of this file.
import {
  buildLocalWorkspaceToolset,
  buildLocalWorkspaceOpenAiTools,
  executeOpenAiCompatibleChatCompletion,
  readOpenAiCompatibleSseCompletion,
  readPlatformChatSseCompletion,
  buildPlatformChatCompletionRequest,
  createLocalWorkspaceToolExecutors,
  parsePlatformChatCompletionData,
  parsePlatformChatCompletionResponse,
  resolvePlatformChatProviderConfig,
  resolveCurrentRunRuntimeToolPolicy,
  resolveLocalWorkspaceExecutorOptionsFromPolicy,
  resolveRequestedRuntimeToolNames,
  resolveRuntimeToolSurfaceForAgent,
  shouldUsePlatformChatProvider,
  canUsePlatformChatProvider,
} from "../agentRuntimeLocal";
import { isOAuthApiKeyRef } from "../../agent-runtime/serverProxyPolicy";
import {
  OWNER_ORIGIN_EXECUTION_VERSION,
  projectToolExecutionLocation,
  type OwnerOriginExecution,
} from "../../agent-runtime/ownerOriginExecution";
import {
  extractShellCommandPreview,
  requiresShellSessionGrant,
} from "./originShellGrant";
import {
  accumulateGeminiChunks,
  buildGeminiGenerateContentRequest,
  isGemini3Model,
  shouldUseGeminiNativeToolRoute,
} from "../../agent-runtime/geminiNativeShared";
import { readSseDataValues } from "../../agent-runtime/sseFrames";
import { parseSseDataLineJson } from "../../agent-runtime/sseDataLine";
import {
  fetchAnthropicMessagesCompletion,
  isAnthropicOAuthAgent,
} from "../../agent-runtime/anthropicMessagesProvider";
import {
  isCapacitySaturatedRateLimit,
  mergeAvailabilityDeadline,
  resolveAvailabilityAction,
} from "ai/agent/agentAvailabilityShared";
import { deriveCredentialGroup, deriveCustomProviderCredentialGroup } from "ai/agent/safeAgentSummary";
import {
  clearCredentialAvailability,
  markCredentialUnavailable,
  readCredentialAvailability,
  readCredentialEntry,
  resolveCredentialKeyWithFallback,
} from "../credentialAvailability";
import {
  fetchCodexResponsesCompletion,
  isCodexOAuthAgent,
} from "../../agent-runtime/codexResponsesProvider";
import { readOAuthCredential } from "../../agent-runtime/oauthTokenStore";
import { getDefaultCliLocalRuntimeDb } from "../localRuntimeDb";
import { applyBuiltinAgentRuntimeOverride } from "../../agent-runtime/builtinPlatformAgentConfigs";
import { applyPublicAgentCatalogOverride } from "../../agent-runtime/publicAgentCatalogOverride";
import { resolveAgentRuntimeConfigFromRecord } from "./agentConfigResolver";
import { resolveCliOpenAiProviderConfig } from "./localProviderResolver";
import {
  createHostCredentialBrokerChain,
  createStrictHostCredentialBroker,
} from "../../agent-runtime/desktopHostCredentialBroker";
import { getSharedSessionCredentialBroker } from "../../agent-runtime/sessionCredentialBroker";
import { CREDENTIAL_STORE_SESSION_FALLBACK_WARNING } from "../agentRecordHelpers";
import { createFileCredentialBroker } from "../../agent-runtime/fileCredentialBroker";

/** 遗留只读回退提示按 ref 去重，避免每次取用都刷屏。 */
const legacyHitNotified = new Set<string>();
/** 会话内存回退提示每进程一次。 */
let sessionFallbackNotified = false;
import { fetchServerSyncedCredential } from "../../ai/chat/agentCredentialSyncClient";
import { getServerProviderSecret } from "../../ai/agent/providerSecrets";
import { createOAuthApiKeyRefResolver } from "../oauth/apiKeyRefResolver";
import {
  buildLocalDialogWritePlan,
  localDialogMessageRecordToRuntimeMessage,
} from "./localDialogRecords";
import { buildLocalAgentLookupKeys } from "./localAgentRecords";
import { createCliHybridRecordStore } from "./hybridRecordStore";
import { executeLocalToolWithPolicy, resolveLocalToolPolicy, runExecShellGates } from "./localToolPolicy";
import { normalizeLocalToolName } from "../../agent-runtime/localToolPolicy";
import { hasRunWakeChannel } from "../../agent-runtime/agentRunIsolation";
import {
  createLocalSandboxWorkload,
  LOCAL_SANDBOX_ISOLATION,
} from "../../agent-runtime/localSandboxWorkload";
import {
  assertRuntimeKeyLocalFulfillable,
  createLocalDockerWorkload as createLocalDockerWorkloadDefault,
  isDockerRuntimeKey,
  LOCAL_DOCKER_TOOL_NAMES,
  type LocalDockerWorkloadHandle,
} from "./localDockerWorkload";
import { dockerExecutionToolNames } from "../../agent-runtime/docker/toolRouting";
import {
  assertInstaboxPrerequisites,
  createLocalInstaboxWorkload as createLocalInstaboxWorkloadDefault,
  type LocalInstaboxWorkloadHandle,
} from "./localInstaboxWorkload";
import {
  loadInstaboxRunConfig,
  type ParsedInstaboxRunConfig,
} from "./instaboxRunConfig";
import { INSTABOX_FILE_TOOL_NAMES } from "./localInstaboxFileBridge";
import { EXECUTION_SHELL_TOOL } from "../../agent-runtime/executionChannel";

/** instabox workload 能兑现的工具面：execShell 走 executionChannel，文件工具走 bridge。 */
const LOCAL_INSTABOX_TOOL_NAMES: readonly string[] = [
  EXECUTION_SHELL_TOOL,
  ...INSTABOX_FILE_TOOL_NAMES,
];

export type LocalInstaboxToolRoute =
  | { action: "intercept"; toolName: string }
  | { action: "reject"; toolName: string; reason: string }
  | { action: "passthrough"; toolName: string };

/**
 * instabox 分支的三路分流：支持集内 → 接管；工作区工具但不在支持集 → 显式拒绝
 * （绝不回落宿主）；非工作区工具（startAgentRun / ask_user / webFetch …）→ 原样
 * 穿透到下层普通分发路径。接管前仍跑与 bwrap 分支同源的 run-surface + policy
 * 判定：policy / deny 拒绝时 instabox 通道不是绕过 deny 的路子。
 */
export function resolveLocalInstaboxToolRoute(args: {
  toolName: string;
  env?: Record<string, string | undefined>;
  agentToolNames?: readonly string[];
}): LocalInstaboxToolRoute {
  const toolName = normalizeLocalToolName(args.toolName);
  if (!LOCAL_INSTABOX_TOOL_NAMES.includes(toolName)) {
    return (WORKSPACE_TOOL_NAMES as readonly string[]).includes(toolName)
      ? {
          action: "reject",
          toolName,
          reason:
            `instabox workload 不支持工作区工具 "${toolName}"（instabox 工具面：` +
            `${LOCAL_INSTABOX_TOOL_NAMES.join(", ")}）；拒绝回落到宿主执行`,
        }
      : { action: "passthrough", toolName };
  }
  const agentToolNames = (args.agentToolNames ?? []).map(
    normalizeLocalToolName,
  );
  const deniedBySurfaceOrPolicy =
    !agentToolNames.includes(toolName) ||
    !resolveLocalToolPolicy({
      env: args.env ?? {},
      agentToolNames,
      toolName,
    }).allowed;
  if (deniedBySurfaceOrPolicy) {
    return {
      action: "reject",
      toolName,
      reason:
        `${toolName} is outside the run tool surface / policy — ` +
        "instabox workload 不是绕过 deny 的通道；拒绝在宿主执行工作区工具",
    };
  }
  return { action: "intercept", toolName };
}
import {
  createDockerRunTeardown,
  exportDockerRunDiffArtifact,
} from "./localRunArtifactExport";
import { WORKSPACE_TOOL_NAMES } from "../../agent-runtime/localWorkspaceToolDefs";
import { getAgentRuntimeToolParametersIndex } from "../agentRuntimeLocal";
import { inferCaptureIntent } from "../../ai/policy/runtimePolicy";
import {
  TOOL_PACKS,
  applyDisabledTools,
  expandEnabledPacks,
  resolveEffectiveEnabledPacks,
  applySystemBuiltinSkillFilter,
  appendEnabledPackPromptPatches,
  addDefaultLightWebToolsForConfiguredAgents,
} from "../../ai/tools/toolPacks";
import { prepareTools } from "../../ai/tools/prepareTools";
import { canonicalizeToolNames } from "../../ai/tools/toolNameAliases";
import {
  buildNoloWorkspaceOpenAiTools,
  parseNoloWorkspaceToolArguments,
} from "../../agent-runtime/noloWorkspaceTools";
import {
  buildNoloWorkspaceCliToolExecutors,
} from "../../agent-runtime/noloWorkspaceTools.node";
import {
  executeCli as defaultExecuteCli,
  CliProviderQuotaError,
} from "../../ai/agent/cliExecutor";
import { buildCliPrompt } from "../../ai/agent/cliPrompt";
import {
  readXhsProfileFunc,
  readXhsProfileFunctionSchema,
} from "../../ai/tools/readXhsProfileTool";
import {
  readXPostFunc,
  readXPostFunctionSchema,
} from "../../ai/tools/readXPostTool";
// Schema-only import: the executor lives in cliServerPlatformToolExecutors
// (bridges to /api/memory/remember). Importing rememberMemoryTool itself would
// pull Redux into the CLI bundle.
import { rememberMemoryFunctionSchema } from "../../ai/tools/rememberMemoryToolSchema";
import { ulid } from "ulid";

export type LocalCliExecutor = (
  provider: string,
  prompt: string,
  options: {
    model?: string;
    timeout?: number;
    cwd?: string;
    yolo?: boolean;
    env?: Record<string, string | undefined>;
    reasoningEffort?: "low" | "medium" | "high" | "xhigh" | "max" | "ultra";
    imageInputs?: CliImageInput[];
  },
) => Promise<CliExecuteResult>;

// Max wait for remote dialog-evidence sync fetches (POST write / GET read)
// before aborting, so an unreachable/hung server cannot stall a turn.
const { cliDir: CLI_DIR, cliEntrypoint: CLI_ENTRYPOINT } = resolveLocalRuntimePaths(
  import.meta.url, isCompiledBinary(), process.execPath,
);

export {
  normalizeRuntimeCacheCwd,
  buildPreparedAgentCacheKey,
  buildLocalAgentConfigFingerprint,
  clearCliLocalRuntimePreparedAgentCache,
  defaultLocalRuntimeDb,
  createFallbackId,
  logLocalRuntimeDiagnostic,
  summarizeOpenAiToolNames,
  preparedAgentRuntimeCache,
  hybridStoreCache,
  type CliLocalRuntimeAdapterDeps,
  type PreparedAgentRuntime,
} from "./localRuntimeDiagnostics";
import {
  normalizeRuntimeCacheCwd,
  buildPreparedAgentCacheKey,
  buildLocalAgentConfigFingerprint,
  defaultLocalRuntimeDb,
  createFallbackId,
  logLocalRuntimeDiagnostic,
  summarizeOpenAiToolNames,
  preparedAgentRuntimeCache,
  hybridStoreCache,
  type CliLocalRuntimeAdapterDeps,
} from "./localRuntimeDiagnostics";

export {
  buildOpenAiTools,
  resolveCliEffectiveEnabledPacks,
  resolveCliRequestedToolNames,
  buildLocalPolicyToolNames,
  resolveProviderOpenAiToolBundle,
  buildLocalWorkspaceToolsetForEnv,
  buildServerPlatformOpenAiTools,
  withRuntimeEnabledPacksAndPrompt,
} from "./localRuntimeTools";
import {
  buildOpenAiTools,
  resolveCliRequestedToolNames,
  buildLocalPolicyToolNames,
  resolveProviderOpenAiToolBundle,
  withRuntimeEnabledPacksAndPrompt,
} from "./localRuntimeTools";

export {
  resolveStore,
  getOrCreateSharedStore,
  createLocalDialogTitleGenerator,
  writeLocalTokenRecord,
  writeDialog,
  resolveCliDialogRecordKey,
  loadCliDialogSummary,
  saveCliDialogSummary,
  loadCliDialogLastContextUsage,
} from "./localRuntimeDialog";
import {
  getOrCreateSharedStore,
  createLocalDialogTitleGenerator,
  writeDialog,
  loadCliDialogSummary,
  saveCliDialogSummary,
  loadCliDialogLastContextUsage,
} from "./localRuntimeDialog";

/**
 * 只把**代码内固定白名单**里的错误码映射成公开标签；未知值一律省略。
 *
 * 不能用「字符形态合法」当安全判据：`sk-` + 30 个 `a` 同样满足
 * `[A-Za-z0-9_.:-]{1,48}`，那样等于给凭据留了一条进日志的通道。
 */
const KNOWN_HINT_LABELS = new Map<string, string>([
  ["usage_limit_reached", "usage-limit"],
  ["rate_limit_exceeded", "rate-limit"],
  ["insufficient_quota", "insufficient-quota"],
  ["quota_exceeded", "quota-exceeded"],
  ["invalid_request_error", "invalid-request"],
  ["authentication_error", "auth"],
  ["permission_denied", "permission-denied"],
  ["model_not_found", "model-not-found"],
  ["context_length_exceeded", "context-length"],
  ["proxy_failed", "proxy-failed"],
  ["upstream_transport_error", "upstream-transport"],
  ["core_draining", "core-draining"],
  ["owner_origin_mismatch", "owner-origin-mismatch"],
  ["overloaded", "overloaded"],
  ["capacity", "capacity"],
]);

/** 未知错误码返回 undefined（不落盘），已知错误码返回固定标签。 */
function hintLabelOf(raw: string): string | undefined {
  return KNOWN_HINT_LABELS.get(raw.trim().toLowerCase());
}

/** 从 body 里收集可以安全落盘的错误码标签（code / type），最多两层、最多 3 个。 */
function collectSafeHints(body: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 2 || out.length >= 3) return out;
  if (Array.isArray(body)) {
    for (const item of body) collectSafeHints(item, out, depth + 1);
    return out;
  }
  if (!body || typeof body !== "object") return out;
  for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
    const normalizedKey = k.toLowerCase().replace(/[-_]/g, "");
    if ((normalizedKey === "code" || normalizedKey === "type") && typeof v === "string") {
      const label = hintLabelOf(v);
      if (label && out.length < 3 && !out.includes(label)) {
        out.push(label);
      }
    } else if (v && typeof v === "object") {
      collectSafeHints(v, out, depth + 1);
    }
  }
  return out;
}

/**
 * body 摘要——**刻意不含任何 body 原文**。
 *
 * 这里曾经做的是「脱敏后输出前 200 字符」，连续多轮复审证明这条路不可能收敛：
 * 转义 JSON（`{\"access_token\":\"…\"}`）、含空格的值、Bearer 尾部、否定式表述……
 * 每补一条规则就漏下一条；而且 JWT 正则本身有二阶复杂度（96KB 输入 705ms），
 * 这个成本在 debug 开关关闭时也照付，等于让上游错误文案能同步拖住事件循环。
 *
 * 既然上游文案不可控，就不再试图改写它，只保留可以安全枚举的事实：
 * 分类、原文长度、code/type 这类短枚举值。排障时「是容量饱和还是额度耗尽」
 * 这个关键问题由 classification 直接回答，不需要原文。
 */
export function buildSafeBodyPreview(
  body: unknown,
  classification = "unknown",
): string | undefined {
  try {
    const serialized = typeof body === "string" ? body : JSON.stringify(body ?? "");
    const hints = collectSafeHints(body);
    const parts = [`class=${classification}`, `len=${serialized.length}`];
    if (hints.length > 0) parts.push(`hints=${hints.join("|")}`);
    return parts.join(" ");
  } catch {
    return undefined;
  }
}

function formatSafeIsoDeadline(epochMs: number): string {
  try {
    const d = new Date(epochMs);
    return Number.isFinite(d.getTime()) ? d.toISOString() : "";
  } catch {
    return "";
  }
}

/**
 * 「一次上游响应 → 可用性落盘」的可复用核心（模块级导出）。
 *
 * 与 run 中途路径（resolveProviderBase 里的 `recordLocalAvailability` 闭包）完全
 * 同语义：resolveAvailabilityAction 解析 status/body → credential 级优先写盘 →
 * agent 级 nextAvailableAt（merge 取更晚者）。中途路径直接复用它；agent run
 * 启动期路径（agentRun.ts 在 classifyLocalRunError 命中 rate-limit 时）经
 * adapter 扩展方法 `recordStartupAvailabilityForAgent` 复用，保证两条路径的
 * 判据、clamp、merge 语义不漂移。
 *
 * 返回 mark 时**最终生效**的冷却截止（agent 级与 credential 级取更晚者），
 * 供调用方渲染「已标记冷却至 <ISO>」文案；clear/noop/跳过返回 undefined。
 */
export async function recordLocalAvailabilityForAgent(args: {
  deps: CliLocalRuntimeAdapterDeps;
  agentConfig: unknown;
  status: number;
  body?: unknown;
  now?: () => number;
}): Promise<number | undefined> {
  const now = args.now ?? Date.now;
  const { deps, status } = args;
  const agentConfig = args.agentConfig as Record<string, unknown> | undefined;
  const key = typeof agentConfig?.key === "string" ? agentConfig.key : "";
  if (!key) return undefined;
  const action = resolveAvailabilityAction(status, args.body, now());
  if (action.kind === "noop") return undefined;

  // Credential 层优先：限流是 provider 凭证的属性，不是 agent 的属性。
  // 共用同一 OAuth（chatgpt / claude / antigravity）的多个 agent 必须
  // 共享冷却，否则会逐个重复撞同一堵墙。
  //
  // 这一步还修掉了下面 agent 级写回的一个真实缺陷：agent 定义来自远端
  // global-cache 时本地并无记录，`if (!current) return` 会把 429 结论
  // 静默丢弃，nextAvailableAt 永远是 now。credential 存储不依赖 agent
  // 记录是否存在，因此即使本地没缓存过该 agent，冷却也能落盘。
  const credentialKey = resolveCredentialKeyWithFallback(agentConfig);

  try {
    if (action.kind === "mark") {
      const payload: Record<string, unknown> = {
        agentKey: key,
        credentialKey,
        status,
        nextAvailableAt: action.nextAvailableAt,
        nextAvailableAtIso: formatSafeIsoDeadline(action.nextAvailableAt),
      };
      // 分类标签直接回答「是容量饱和还是额度耗尽」，这正是排障要的关键信息，
      // 因此不必把 body 原文写进日志（原文脱敏无法收敛，见 buildSafeBodyPreview 注释）。
      // 注意全程容错：body 可能带会抛错的 getter，分类失败不能让整条日志丢失。
      const bodyClass = (() => {
        try {
          if (status === 429) {
            return isCapacitySaturatedRateLimit(args.body, now())
              ? "capacity-saturated"
              : "quota-or-unknown";
          }
          return status >= 500 ? "server-error" : "other";
        } catch {
          return "unclassified";
        }
      })();
      const bodyPreview = buildSafeBodyPreview(args.body, bodyClass);
      if (bodyPreview !== undefined) {
        payload.bodyPreview = bodyPreview;
      }
      logLocalRuntimeDiagnostic("availability.mark", payload);
    } else if (action.kind === "clear") {
      logLocalRuntimeDiagnostic("availability.clear", {
        agentKey: key,
        credentialKey,
        status,
      });
    }
  } catch {
    // 日志绝不能抛异常影响主流程
  }
  if (credentialKey) {
    if (action.kind === "mark") {
      await markCredentialUnavailable(
        credentialKey,
        action.nextAvailableAt,
        deps.env,
        now(),
      ).catch(() => undefined);
    } else {
      await clearCredentialAvailability(
        credentialKey,
        deps.env,
        now(),
      ).catch(() => undefined);
    }
  }

  const store = await getOrCreateSharedStore(deps);
  const current = await store.read(key, { remote: false }).catch(() => null);
  // 本地没有该 agent 的记录时不再往 agent store 里补写半条记录——
  // 冷却已经落在 credential 层，这里只负责维护既有的 agent 级字段。
  if (!current || typeof current !== "object") {
    // 本地无 agent 记录时，冷却只落在 credential 层；回报 credential 的截止。
    if (action.kind !== "mark" || !credentialKey) return undefined;
    const entry = await readCredentialEntry(credentialKey, deps.env, now()).catch(
      () => undefined,
    );
    return typeof entry?.nextAvailableAt === "number"
      ? entry.nextAvailableAt
      : action.nextAvailableAt;
  }
  const record = current as Record<string, unknown>;
  const next = { ...record };
  let effectiveNextAvailableAt: number | undefined;
  if (action.kind === "mark") {
    // 取更晚者：短冷却（如 5xx 的 5 分钟）不得抹掉已落盘的长冷却（如周额度）。
    const merged = mergeAvailabilityDeadline(
      record.nextAvailableAt,
      action.nextAvailableAt,
    );
    next.nextAvailableAt = merged;
    effectiveNextAvailableAt = merged;
  } else {
    // 成功响应只证明「可用」，不携带余额事实。因此这里的 clear 是**有条件写**：
    // 只在真有内容要落盘时才写 agent 记录——
    //   ① 记录里还挂着冷却（`nextAvailableAt` 存在），必须删掉它；
    //   ② 响应 body 里带真实额度信号（extractQuotaSnapshot 命中窗口）。
    // 仅仅为了刷新 quota.observedAt 而写库是写放大：每次 2xx 都落一次盘，
    // 而 observedAt 本身不是额度事实，没有新窗口时刷新它没有任何读者受益
    // （消费方都拿它跟 markedAt 比先后，不拿它当读数）。429 的 mark 路径不受影响。
    const hadCooldown = "nextAvailableAt" in record;
    delete next.nextAvailableAt;
    const observedAt = now();
    const snapshot = extractQuotaSnapshot(
      typeof agentConfig?.provider === "string" ? agentConfig.provider : undefined,
      status, undefined, args.body, observedAt,
    );
    const previous = record.quota && typeof record.quota === "object"
      ? record.quota as { observedAt?: number; windows?: import("../../ai/agent/quotaSnapshot").QuotaWindow[] }
      : undefined;
    const hasFreshSnapshot = Boolean(snapshot) &&
      (!previous?.observedAt || previous.observedAt <= observedAt);
    if (!hadCooldown && !hasFreshSnapshot) return undefined;
    if (hasFreshSnapshot) {
      const windows = new Map(
        (Array.isArray(previous?.windows) ? previous.windows : []).map(window => [window.scope, window]),
      );
      for (const window of snapshot?.windows ?? []) windows.set(window.scope, window);
      // 不写 quota.availabilityStatus：可用性结论由 resolveAgentAvailability 另行
      // 计算，这个快照字段全仓没有读取方，写进去只是一个会漂移的死字段。
      next.quota = {
        ...previous,
        windows: [...windows.values()],
        observedAt,
      };
    }
  }
  await store.write(key, next).catch(() => undefined);

  if (action.kind !== "mark") return undefined;
  // 与派发 gate 的 effective 口径一致：agent 级与 credential 级取更晚者，
  // 避免文案报的截止早于实际拦截时刻。
  if (credentialKey) {
    const entry = await readCredentialEntry(credentialKey, deps.env, now()).catch(
      () => undefined,
    );
    if (typeof entry?.nextAvailableAt === "number") {
      effectiveNextAvailableAt = mergeAvailabilityDeadline(
        entry.nextAvailableAt,
        effectiveNextAvailableAt ?? entry.nextAvailableAt,
      );
    }
  }
  return effectiveNextAvailableAt;
}

/**
 * 会话级自动压缩摘要通道选择器。
 *
 * 自动上下文压缩（localLoop → createTurnCompactionController）在发送前选定唯一
 * 通道：已登录、平台可用且余额为正时走平台 Flash，否则走当前 text-only provider，
 * 且只发一次请求。这里把**已有的**平台摘要通道（CLI 入口用
 * createTuiSummaryLlmCaller 建的实例）以会话级单例形式交给本地 adapter，
 * 由 localLoop 读走作为准入判定与平台通道。
 *
 * 放模块级而不是 deps：deps 类型在 localRuntimeDiagnostics（本次改动范围外），
 * 且一个 CLI 进程只有一条平台摘要通道，会话级单例正是需要的语义。未注入
 * （desktop、未登录、headless）→ adapter 不带该字段 → 自动压缩只用当前 provider，
 * 行为与今天完全一致。
 */
let cliAutoCompactionSummaryFallback: LocalCompactionSummaryFallback | undefined;

/** CLI 入口在启动 TUI 时注入平台摘要 caller（与 /compact 复用同一条通道）。 */
export function setCliAutoCompactionSummaryFallback(
  caller: LocalCompactionSummaryFallback | undefined,
): void {
  cliAutoCompactionSummaryFallback = caller;
}

/**
 * G12：无沙盒后端时的**一次性告警**（结构化字段 + 用户可读文案）。
 *
 * 为什么放在模块级：emitter 的去重集合是「一次/进程」，同一台 macOS 上每个 run
 * 各建一个 adapter；若 per-run 建 emitter，每个 run 都会再刷一遍同样的告警。
 * 它只有可观测性用途 —— 返回值不参与任何控制流，执行行为逐字不变。
 *
 * **可见范围（如实验收，别读成闭环）**：sink 落到
 * `getLogger("cli.localRuntimeAdapter").warn`，而 `initializeDiagnostics` 在
 * `mode === "tui"` 时不挂 stderr sink（`packages/cli/diagnostics/index.ts:243-264`）。
 * 于是 `nolo run` 非 TUI 直接可见，**TUI 交互模式只进 ring buffer 与
 * `~/.nolo/logs`**，用户仍要翻文件。TUI 可见通道（在 client 适配器与 TUI 渲染层
 * 之间新开通知通路）尚未接，状态见 roadmap §12 的 G12 行。
 */
const emitRunIsolationNotice = createLocalRunIsolationNoticeEmitter({
  sink: ({ message, fields }) => {
    getLogger("cli.localRuntimeAdapter").child({ fields }).warn(`[nolo] ${message}`);
  },
});

/**
 * 写「上次成功对齐服务器」的同步标记（只落本地库，不写服务器）。
 *
 * 标记写失败不影响本次运行：最坏情况是下一轮重新对齐一次。
 */
async function writeSettingsSyncMarker(
  store: HybridRecordStore,
  markerKey: string,
  userId: string,
): Promise<Record<string, unknown> | null> {
  const record = buildSettingsSyncMarkerRecord(userId, Date.now());
  try {
    await store.write(markerKey, record);
    return record;
  } catch {
    // 忽略：标记只是优化，不是真值来源。
    return null;
  }
}

export function createCliLocalRuntimeAdapter(
  deps: CliLocalRuntimeAdapterDeps,
): AgentRuntimeHostAdapter & {
  /**
   * 本机 OS 沙盒 lease 的收尾入口（CLI 专有，非 AgentRuntimeHostAdapter 接口
   * 成员）：run 结束时由宿主调用，释放本机 MCP 会话与沙盒；幂等。
   * 建议的审计隔离级别在 workload 上：LOCAL_SANDBOX_ISOLATION。
   */
  releaseLocalSandboxWorkload(): Promise<void>;
  /**
   * run 开始前的 runtimeKey 就绪预检（CLI 专有）：runtimeKey 指向 docker 时先在
   * 这里创建/校验 sandbox，无法兑现即抛可操作错误（零工具调用、零宿主执行）。
   * 非 docker / 非本地通道情形 no-op。
   */
  prepareLocalRuntimeWorkload(): Promise<void>;
  /**
   * 自动上下文压缩的摘要通道选择器（CLI 专有，非 AgentRuntimeHostAdapter 接口
   * 成员）。localLoop 在发送前按其 preferPlatform 准入结果选定唯一通道，且只发
   * 一次请求；形状与 CLI 的 SummaryLlmCaller 一致。未注入 → undefined（见
   * setCliAutoCompactionSummaryFallback）。
   */
  compactionSummaryFallback?: LocalCompactionSummaryFallback;
  /**
   * 启动期 429 冷却兜底落盘入口（CLI 本地 adapter 专有，非
   * AgentRuntimeHostAdapter 接口成员）。agentRun.ts 在 classifyLocalRunError
   * 命中 rate-limit 时调用：provider 握手/首请求期的 429（如 Codex/Claude
   * OAuth "usage limit reached"、antigravity "Individual quota reached"）
   * 往往在 transport 抛错路径上没走到响应分支的 recordLocalAvailability，
   * 只打日志 exit 1 不落冷却 → agent 照常被 listAgents 列出、下次派发继续
   * 撞 429。这里复用本 adapter 的 deps/store，把与中途路径同语义的冷却落盘。
   * 幂等：transport 已落盘时重复 mark 由 mergeAvailabilityDeadline 取更晚者收敛。
   */
  recordStartupAvailabilityForAgent(
    agentRef: string,
    status: number,
    body?: unknown,
  ): Promise<number | undefined>;
} {
  const now = deps.now ?? Date.now;
  const createId = deps.createId ?? createFallbackId;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const defaultCompactionSummary = createTuiSummaryLlmCaller(deps.env, { fetchImpl, platformPrimary: true });
  const loopbackRequest =
    deps.loopbackRequest ??
    (deps.fetchImpl ? undefined : defaultLoopbackRequest);
  const userId = resolveLocalUserId(deps.env);
  const prependManualCompactHistory = async (dialogId: string, history: AgentRuntimeChatMessage[]) => {
    const record = await (await getOrCreateSharedStore(deps)).read(`dialog-${userId}-${dialogId}`);
    if (!Array.isArray(record?.manualCompactHistory)) return history;
    const { dialogMessageRecordToAgentRuntimeMessage } = await import("../../agent-runtime/dialogMessageRecord");
    const seed = record.manualCompactHistory.map((message: any) => {
      const parsed = dialogMessageRecordToAgentRuntimeMessage(message);
      if (!parsed) throw new Error("Invalid manual compact history");
      return parsed;
    });
    return [...seed, ...history];
  };

  const localToolBudgets = parseLocalToolBudgets(deps.env);
  const localToolUsage = new Map<string, number>();
  const buildProviderOpenAiTools =
    deps.buildProviderOpenAiTools ?? buildOpenAiTools;
  const additionalToolNames = deps.pastedTextStore ? ["readPastedText"] : [];
  // 并发扇出守卫的凭证组解析：轻量读 agent 记录（不走 loadAgentConfig——
  // 它会改 prepared-runtime 缓存与父 run 的工具面状态）。记录上已有
  // credentialGroup 就直接用；否则从 apiKeyRef/credentialRef 派生。
  // 解析失败/无凭据引用返回 undefined = 凭证归属未知，守卫按未知保守拦截。
  const resolveAgentCredentialGroup = async (
    agentRef: string,
  ): Promise<string | undefined> => {
    try {
      const record = await readAgentFromStore({
        agentRef,
        store: await getOrCreateSharedStore(deps),
        userId,
      });
      if (!record || typeof record !== "object") return undefined;
      const rec = record as Record<string, unknown>;
      const existing =
        typeof rec.credentialGroup === "string" && rec.credentialGroup.trim()
          ? rec.credentialGroup.trim()
          : undefined;
      if (existing) return existing;
      const ref =
        typeof rec.apiKeyRef === "string" && rec.apiKeyRef.trim()
          ? rec.apiKeyRef
          : typeof rec.credentialRef === "string" && rec.credentialRef.trim()
            ? rec.credentialRef
            : undefined;
      const viaRef = deriveCredentialGroup(ref)?.credentialGroup;
      if (viaRef) return viaRef;
      // 无 ref 的自定义 API agent：用 provider URL 派生稳定组，避免落进
      // 「未知」把同父对话的并发派发全部拦死（详见该函数的注释）。
      const customUrl =
        typeof rec.customProviderUrl === "string" ? rec.customProviderUrl : undefined;
      return deriveCustomProviderCredentialGroup(userId, customUrl)?.credentialGroup;
    } catch {
      return undefined;
    }
  };
  // 派发卡片/run 记录的名字：调用方（模型）常常只给 agentKey、不传 agentName，
  // 缺名字时卡片只能显示通用「子智能体」。轻量读 agent 记录拿 name（同
  // resolveAgentCredentialGroup，不走 loadAgentConfig）；读不到返回 undefined，
  // 卡片保持原有 fallback，绝不伪造名字。
  const resolveAgentModel = async (agentRef: string): Promise<string | undefined> => {
    try {
      const record = await readAgentFromStore({ agentRef, store: await getOrCreateSharedStore(deps), userId });
      const model = (record as Record<string, unknown> | null)?.model;
      return typeof model === "string" ? model : undefined;
    } catch { return undefined; }
  };
  const resolveAgentRequiresPaidApproval = async (agentRef: string): Promise<boolean | undefined> => {
    try {
      const record = await readAgentFromStore({ agentRef, store: await getOrCreateSharedStore(deps), userId });
      if (!record || typeof record !== "object") return undefined;
      const raw = record.rawRecord && typeof record.rawRecord === "object"
        ? (record.rawRecord as Record<string, unknown>)
        : {};
      return isPlatformPaidAgentCall({
        agentConfig: { ...raw, ...record, dbKey: raw.dbKey ?? record.key ?? agentRef },
        callerUserId: userId,
      });
    } catch { return undefined; }
  };
  // 推理档自动联动的输入：真实 `provider` 与**已显式设置**的 `reasoning_effort`
  // 从同一份生产 agent 记录一起读（与 resolveAgentModel 同源同 store），避免
  // provider 与档位分头解析出互相矛盾的真值。读不到 / 抛错 = 未能确认 → undefined，
  // 派发侧据此 fail-closed（不追加 `--reasoning-effort`，也不覆盖用户固定档位）。
  const resolveAgentReasoningProfile = async (
    agentRef: string,
  ): Promise<{ provider?: string; reasoningEffort?: string } | undefined> => {
    try {
      const record = await readAgentFromStore({
        agentRef,
        store: await getOrCreateSharedStore(deps),
        userId,
      });
      if (!record) return undefined;
      const provider =
        typeof record.provider === "string" ? record.provider.trim() : "";
      const reasoningEffort =
        typeof record.reasoning_effort === "string"
          ? record.reasoning_effort.trim()
          : "";
      return {
        ...(provider ? { provider } : {}),
        ...(reasoningEffort ? { reasoningEffort } : {}),
      };
    } catch {
      return undefined;
    }
  };
  const resolveAgentDisplayName = async (
    agentRef: string,
  ): Promise<string | undefined> => {
    try {
      const record = await readAgentFromStore({
        agentRef,
        store: await getOrCreateSharedStore(deps),
        userId,
      });
      if (!record || typeof record !== "object") return undefined;
      const name = (record as Record<string, unknown>).name;
      return typeof name === "string" && name.trim() ? name.trim() : undefined;
    } catch {
      return undefined;
    }
  };
  // F3：派发判定要读目标 agent 的 runtimeBinding.machineId。轻量读 agent 记录
  // （同 resolveAgentCredentialGroup，不走 loadAgentConfig），读不到就是「绑定
  // 信息未知」——判定侧对未知按 fail-closed 处理，绝不默认「就是本机」。
  const resolveAgentRuntimeBindingMachineId = async (
    agentRef: string,
  ): Promise<string | undefined> => {
    try {
      const record = await readAgentFromStore({
        agentRef,
        store: await getOrCreateSharedStore(deps),
        userId,
      });
      const rec = record as Record<string, unknown> | undefined;
      const binding = asRecordOrEmpty(rec?.runtimeBinding);
      return asOptionalTrimmedString(binding.machineId);
    } catch {
      return undefined;
    }
  };
  /**
   * 本机 machineId（判定「绑定机就是本机」用）。缺省走 connector 的
   * detectMachineInfo（与 shellApprovalHostForAgent 取 deviceId 同源）；
   * 取不到就返回 undefined，判定侧据此 fail-closed（不假装自己是绑定机）。
   * 结果按 adapter 生命周期 memo：一次 run/adapter 只探测一次。
   */
  let localMachineIdProbe: Promise<string | undefined> | undefined;
  const resolveLocalMachineId = (): Promise<string | undefined> => {
    localMachineIdProbe ??= (async () => {
      try {
        const { detectMachineInfo } = await import("connector/machineInfo");
        const machine = await detectMachineInfo({ probeLaunchable: false });
        return asOptionalTrimmedString(machine?.machineId);
      } catch {
        return undefined;
      }
    })();
    return localMachineIdProbe;
  };
  let activeAgentToolNames: string[] = [];
  const loadedColdTools = new Set<string>();
  let activeExposedTools: readonly unknown[] = [];
  /**
   * owner-required 会话上下文（块 D）：resolveProviderBase 判定本机用户 ≠
   * credential owner 时写入（agentName/ownerUserId/deviceId/deviceName）。
   * executeTool 在 shellGrant 确认请求里原样引用——同一份 owner 身份不在
   * 两条路径上重复推导（rawRecord 读取规则只此一处）。
   */
  let ownerAgentContext:
    | {
        agentName: string;
        agentKey: string;
        ownerUserId: string;
        deviceId: string;
        deviceName?: string;
      }
    | undefined;
  const workspaceRoot = deps.cwd ?? process.cwd();
  /**
   * docker workload 通道（runtimeKey 指向 docker）。两点契约：
   * 1) fail-closed：无法由本机兑现的云后端 runtimeKey（gcp / machine:* 等）
   *    在 adapter 创建（= run 开始）时就抛可操作错误，绝不落到下方宿主路径；
   * 2) docker 就绪后，工作区工具族的**唯一**执行通道是 sbx channel，宿主执行器
   *    零调用（与 bwrap 分支不同：这里不提供「通道不可用就回落宿主」的第三态）。
   */
  const runtimeKey =
    typeof deps.runtimeKey === "string" ? deps.runtimeKey.trim() : "";
  assertRuntimeKeyLocalFulfillable(runtimeKey);
  const dockerRuntimeEnabled = isDockerRuntimeKey(runtimeKey);
  let dockerWorkloadLoad: Promise<LocalDockerWorkloadHandle | null> | null =
    null;
  let dockerWorkloadReleased = false;
  const createDockerWorkload =
    deps.createLocalDockerWorkload ?? createLocalDockerWorkloadDefault;
  /** 创建失败必须向上抛（显式 degraded），不做任何宿主回落。 */
  const loadLocalDockerWorkload = (): Promise<LocalDockerWorkloadHandle | null> => {
    if (!dockerRuntimeEnabled) return Promise.resolve(null);
    if (dockerWorkloadReleased) {
      return Promise.reject(
        new Error(
          "docker workload 已释放：本 run 的 sandbox lease 已失效，拒绝在宿主执行工具",
        ),
      );
    }
    dockerWorkloadLoad ??= (async () =>
      (await createDockerWorkload({
        runtimeKey,
        runId: `cli-local-docker-${createId()}`,
        authenticatedCaller: resolveLocalUserId(deps.env),
        agentKey: "cli-local-run",
        env: deps.env,
        workspaceRoot,
        ...(deps.dockerWorkspaceMode ? { workspaceMode: deps.dockerWorkspaceMode } : {}),
      })) as unknown as LocalDockerWorkloadHandle)();
    return dockerWorkloadLoad;
  };
  /** run 开始前显式预检（agentRun.ts 在进入 loop 前调用）：无绑定/未授权即失败。 */
  const instaboxRuntimeEnabled = runtimeKey === "instabox";
  let instaboxWorkloadLoad: Promise<LocalInstaboxWorkloadHandle | null> | null =
    null;
  let instaboxWorkloadReleased = false;
  let instaboxReleasePending = false;
  let instaboxReleasePromise: Promise<void> | null = null;
  const createInstaboxWorkload =
    (deps as { createLocalInstaboxWorkload?: typeof createLocalInstaboxWorkloadDefault }).createLocalInstaboxWorkload ?? createLocalInstaboxWorkloadDefault;
  const loadLocalInstaboxWorkload = (): Promise<LocalInstaboxWorkloadHandle | null> => {
    if (!instaboxRuntimeEnabled) return Promise.resolve(null);
    if (instaboxReleasePending) {
      return Promise.reject(
        new Error("instabox workload cleanup_pending：lease cleanup 尚未确认，拒绝执行工具"),
      );
    }
    if (instaboxWorkloadReleased) {
      return Promise.reject(
        new Error(
          "instabox workload 已释放：本 run 的 lease 已失效，拒绝在宿主执行工具",
        ),
      );
    }
    instaboxWorkloadLoad ??= (async () => {
      assertInstaboxPrerequisites(deps.env);
      let runConfig: ParsedInstaboxRunConfig;
      try {
        runConfig = loadInstaboxRunConfig({ env: deps.env });
      } catch (err) {
        throw new Error(
          `instabox workload 受控配置缺失或校验失败：${
            err instanceof Error ? err.message : String(err)
          }。不得从模型参数或宿主任意路径取授权。`,
        );
      }
      return (await createInstaboxWorkload({
        runtimeKey,
        runId: `cli-local-instabox-${createId()}`,
        authenticatedCaller: resolveLocalUserId(deps.env),
        agentKey: "cli-local-run",
        env: deps.env,
        workspaceSelection: runConfig.workspaceSelection,
        workspaceRecovery: runConfig.workspaceRecovery,
        allowRemoteRelease: runConfig.allowRemoteRelease,
        billingPolicy: runConfig.billingPolicy,
      })) as unknown as LocalInstaboxWorkloadHandle;
    })();
    return instaboxWorkloadLoad;
  };
  const prepareLocalRuntimeWorkload = async (): Promise<void> => {
    if (dockerRuntimeEnabled) {
      await loadLocalDockerWorkload();
    } else if (instaboxRuntimeEnabled) {
      await loadLocalInstaboxWorkload();
    }
  };
  /**
   * F1：本 run 的**执行隔离事实**落盘（`<runsDir>/<runId>.isolation.json` + 一行
   * stderr）。为什么落在 adapter 构造处：CLI 的 adapter factory 每个 run 新建实例
   * （见 agentRun.ts 的 resolveLocalRuntimeAdapter 注释），而此刻宿主/docker 落点
   * 已经确定。此前本地 run 全程没有 execution audit —— 没隔离是「缺席」而不是
   * 「声明」，于是「这条 run 到底有没有隔离」只能靠猜。
   *
   * 覆盖不到的（如实声明，不假装）：bwrap workload 是否接管 execShell 要到工具
   * 调用时才可能知道，这里按 `bwrapWorkloadAvailable: false` 记录保守事实；
   * `localRunExecutionIsolation.ts` 已有 `bwrap-execshell-only` 分支（含
   * 「文件工具仍在宿主执行」的说明），接线在后续块做。
   * 写盘失败不阻塞 run（可观测性不该让 run 起不来），但绝不静默：stderr 一行。
   */
  const recordRunExecutionIsolation = async (): Promise<void> => {
    // F1：显式点名宿主执行的 run 在审计里必须与 docker 沙盒区分开
    // （reason: host-explicit-writes vs docker-workload）。
    // G12：平台决定「这台机器到底有没有隔离后端」——macOS / Windows 没有，
    // 不能只在审计里写一条泛泛的 host-no-sandbox 就算了。
    const fact = resolveLocalRunExecutionIsolationFact({
      runtimeKey: dockerRuntimeEnabled
        ? "docker"
        : instaboxRuntimeEnabled
          ? "instabox"
          : runtimeKey === "local"
            ? "local"
            : undefined,
      dockerWorkloadEnabled: dockerRuntimeEnabled,
      // MEDIUM-1（review）：instabox 是容器隔离通道（execShell + 文件工具 bridge，
      // 显式拒绝回落宿主），darwin / win32 上同样不是宿主执行。不传这一项会落进
      // 「本平台没有隔离后端」分支，产出「本机执行无沙盒隔离」的误报。
      instaboxWorkloadEnabled: instaboxRuntimeEnabled,
      platform: process.platform,
    });
    const runId =
      asOptionalTrimmedString(deps.env?.NOLO_AGENT_RUN_ID) ?? "interactive";
    // G12：**先发告警、再落盘** —— 落盘失败（只读 home、磁盘满）不能连带把
    // 「本机没有沙盒」这句话一起吞掉，那正是最需要用户知道的时刻。
    emitRunIsolationNotice(fact, { runId });
    try {
      const { writeFileSync, mkdirSync } = await import("node:fs");
      const { resolveRunsDir } = await import("../agentRunControl");
      recordLocalRunExecutionIsolation({
        runId,
        runsDir: resolveRunsDir(deps.env),
        fact,
        fs: {
          writeFileSync: (path, data) => writeFileSync(path, data),
          mkdirSync: (path, options) => mkdirSync(path, options),
        },
      });
      getLogger("cli.localRuntimeAdapter").info(
        `[nolo] ${describeLocalRunExecutionIsolation(fact)}`,
      );
    } catch (error) {
      getLogger("cli.localRuntimeAdapter").warn(
        `[nolo] 无法记录本 run 的执行隔离事实：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  };
  void recordRunExecutionIsolation();
  const releaseLocalDockerWorkload = async (): Promise<void> => {
    const loaded = dockerWorkloadLoad
      ? await dockerWorkloadLoad.catch(() => null)
      : null;
    dockerWorkloadReleased = true;
    dockerWorkloadLoad = null;
    if (loaded) {
      // 块ART2 修复：终态导出要 runsDir，但本闭包不在
      // `recordRunExecutionIsolation` 的动态 import 作用域内。此前这里直接引用
      // `resolveRunsDir` → ReferenceError，被 teardown 的「失败只 warn」吞掉，
      // 于是导出从来没真正跑过（沙盒产出全部丢失，2026-10-19 实测）。
      const { resolveRunsDir } = await import("../agentRunControl");
      // 块ART2：run 终态自动导出 —— 在沙盒销毁**之前**把工作区改动导成 patch
      // 存进产物层（`runs/<runId>/diff.patch`），ref 写回 runsDir 审计。
      // 导出是审计增强，不是 run 结果的成立条件：任何失败只 warning，既不改变
      // run 结果，也不阻断 release（沙盒不释放会一直计费）。
      const exportRunDiff =
        (
          deps as {
            exportDockerRunDiffArtifact?: typeof exportDockerRunDiffArtifact;
          }
        ).exportDockerRunDiffArtifact ?? exportDockerRunDiffArtifact;
      const warn = (message: string) => process.stderr.write(`[nolo] ${message}\n`);
      await createDockerRunTeardown({
        exportDiff: () =>
          exportRunDiff({
            runId: loaded.runId,
            runsDir: resolveRunsDir(deps.env),
            exec: (command) => loaded.channel("execShell", { command }),
            warn,
          }),
        release: () => loaded.release(),
        warn,
      })();
      return;
    }
  };
  /**
   * 本机 OS 沙盒 workload（渐进第一步，只接管 execShell）。惰性创建一次
   * （per run，不是 per tool call）；bwrap 不可用 / 非 Linux / ticket 被拒时
   * 为 null，此时 execShell 逐字回落原有本机路径。审计口径：workload 为
   * null → isolation:"none"，否则 LOCAL_SANDBOX_ISOLATION（落库是后续步）。
   */
  let localSandboxLoad: Promise<
    Awaited<ReturnType<typeof createLocalSandboxWorkload>>
  > | null = null;
  let localSandboxAbortWired = false;
  /**
   * 测试注入缝：缺省用真实 `createLocalSandboxWorkload`（bwrap）。沙盒分支
   * 必须能被确定性覆盖——不注入就只能靠机器上有 bwrap 才能跑到该分支，缺
   * bwrap 的机器上用例会「静默不覆盖」。与 `localSandboxWorkload` 的
   * `backend`/`env` 注入缝同风格。
   */
  const createSandboxWorkload =
    (deps as { createLocalSandboxWorkload?: typeof createLocalSandboxWorkload })
      .createLocalSandboxWorkload ?? createLocalSandboxWorkload;
  const loadLocalSandboxWorkload = () =>
    (localSandboxLoad ??= createSandboxWorkload({ workspaceRoot }).catch(
      () => null,
    ));
  const releaseLocalInstaboxWorkload = (): Promise<void> => {
    if (instaboxReleasePromise) return instaboxReleasePromise;
    const attempt = (async () => {
      const loaded = instaboxWorkloadLoad
        ? await instaboxWorkloadLoad.catch(() => null)
        : null;
      if (!loaded) {
        instaboxWorkloadReleased = true;
        instaboxWorkloadLoad = null;
        return;
      }
      try {
        await loaded.release();
        instaboxWorkloadReleased = true;
        instaboxReleasePending = false;
        instaboxWorkloadLoad = null;
      } catch (error) {
        instaboxReleasePending = true;
        const record = error as { code?: unknown; cleanupPending?: unknown } | null;
        const code = record?.code === "instabox_cleanup_pending" || record?.cleanupPending === true
          ? "cleanup_pending"
          : "release_failed";
        process.stderr.write(`[nolo] instabox_release_${code}\n`);
        throw error;
      }
    })();
    instaboxReleasePromise = attempt;
    void attempt.finally(() => {
      if (instaboxReleasePromise === attempt) instaboxReleasePromise = null;
    }).catch(() => undefined);
    return attempt;
  };
  type McpSessionBucket = {
    entries: Map<string, Promise<ReturnType<typeof createMcpLocalRuntimeAdapter>>>;
    lifetime: AbortController;
    onAbort: () => void;
  };
  const localMcpSessions = new Map<AbortSignal, McpSessionBucket>();
  const closingMcpSessions = new Set<Promise<void>>();
  function closeLocalMcpSession(signal: AbortSignal) {
    const bucket = localMcpSessions.get(signal);
    if (!bucket) return;
    localMcpSessions.delete(signal);
    signal.removeEventListener("abort", bucket.onAbort);
    // Cancel before waiting for a pending repository open or an in-flight tool.
    bucket.lifetime.abort();
    const closed = Promise.allSettled([...bucket.entries.values()].map(pending => pending.then(mcp => mcp.close()))).then(() => {});
    closingMcpSessions.add(closed);
    void closed.then(() => closingMcpSessions.delete(closed));
  }

  const releaseLocalSandboxWorkload = async (): Promise<void> => {
    // The CLI run finally invokes this even if the caller's signal is never aborted.
    for (const signal of localMcpSessions.keys()) closeLocalMcpSession(signal);
    if (closingMcpSessions.size) await Promise.all(closingMcpSessions);
    // docker workload 与 bwrap / instabox lease 同寿命：run 收尾都在这里释放
    await releaseLocalDockerWorkload();
    await releaseLocalInstaboxWorkload();
    const loaded = localSandboxLoad
      ? await localSandboxLoad.catch(() => null)
      : null;
    // 释放后 lease 已失效：清零 memo，避免长活 adapter（注入式 adapter 跨
    // 多个 turn 复用）在下一轮拿到已释放的沙盒而静默失去隔离。
    localSandboxLoad = null;
    localSandboxAbortWired = false;
    await loaded?.release();
  };
  /** run 被 abort 时释放 lease（真收尾入口由宿主调用 releaseLocalSandboxWorkload）。 */
  const ensureLocalSandboxAbortWired = (signal?: AbortSignal) => {
    if (!signal || localSandboxAbortWired) return;
    localSandboxAbortWired = true;
    signal.addEventListener(
      "abort",
      () => {
        void releaseLocalSandboxWorkload();
      },
      { once: true },
    );
  };
  const parseToolArgumentsObject = (
    raw: unknown,
  ): Record<string, unknown> | null => {
    if (typeof raw !== "string" || raw.length === 0) return null;
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  };
  let runtimeToolExecutionLimits: ReturnType<
    typeof resolveLocalWorkspaceExecutorOptionsFromPolicy
  > = {};
  // Executor closures belong to this adapter; only prepared metadata is shared.
  let reviewAgentConfig: any;
  // Shared with executor closures; provider resolution attests the effective model.
  let planningCaller: import("../../ai/agent/agentDiscovery").PlanningCaller = {};
  // Single canonical opt-in predicate: the account must admit the *builtin*
  // auto-review entry (slug/id aliases and agent-level `disabled` excluded).
  // Typed-tool admission and prompt injection both call this, so the model is
  // never told it holds an authorization the adapter would refuse — and never
  // left without one it would grant.
  const isCanonicalAutoReviewAdmitted = (
    visits: ReadonlyArray<
      { dbKey?: string; meta?: { skillConfig?: { id?: string } } | null }
    > | undefined,
  ): boolean => {
    const canonical = resolveBuiltinSkillEntry("auto-review");
    if (!canonical || !visits) return false;
    return visits.some(
      (visit) =>
        visit.dbKey === canonical.skillId &&
        visit.meta?.skillConfig?.id === canonical.skillId,
    );
  };
  const buildCurrentToolExecutors = (
    agentConfig?: AgentRuntimeAgentConfig | null,
    toolNames?: readonly string[],
  ) =>
    buildLocalToolExecutors({
      ...(toolNames !== undefined ? { toolNames } : {}),
      workspaceRoot,
      sourceParentDialogId: deps.parentDialogId,
      env: deps.env,
      fetchImpl,
      ...(deps.chromeConnectorClient
        ? { chromeConnectorClient: deps.chromeConnectorClient }
        : {}),
      localToolExecutors: deps.localToolExecutors,
      readXPost: deps.readXPost,
      readXhsProfile: deps.readXhsProfile,
      cliEntrypoint: CLI_ENTRYPOINT,
      // 本地进程内直连：readDialog / listDialogs 走已在手的共享 store
      // （local-first，未命中才远端回退），不再 spawn `nolo` 子进程 + 试探
      // 多个 HTTP 端点；本地答不了时 executor 内部自行回退 CLI 桥。
      resolveDialogStore: () => getOrCreateSharedStore(deps),
      resolveAgentCredentialGroup,
      resolveAgentDisplayName,
      resolveAgentExists: async (agentRef: string) => {
        const stored = await readAgentFromStore({
          agentRef,
          store: await getOrCreateSharedStore(deps),
          userId,
        });
        const record = stored ?? resolveBuiltinLocalCliAgentConfig(agentRef, userId);
        const rec = record as Record<string, unknown> | undefined;
        const raw = (rec?.rawRecord && typeof rec.rawRecord === "object"
          ? (rec.rawRecord as Record<string, unknown>)
          : undefined);
        const deleted = Boolean(
          rec?.deletedAt || rec?.deleted || rec?.isDeleted ||
          raw?.deletedAt || raw?.deleted || raw?.isDeleted,
        );
        if (!rec || deleted) return { exists: false };
        const name = typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : undefined;
        return { exists: true, ...(name ? { name } : {}) };
      },
      // α：spawn 前从 agent 配置回读真实 name（resolveAgentRunName 的读取来源）。
      // 记录已删除 / 读不到 → undefined，由 resolveAgentRunName 降级为短标识。
      resolveAgentName: async (agentRef: string) => {
        const record = await readAgentFromStore({
          agentRef, store: await getOrCreateSharedStore(deps), userId,
        });
        const rec = record as Record<string, unknown> | undefined;
        const deleted = Boolean(rec?.deletedAt || rec?.deleted || rec?.isDeleted);
        return !deleted && typeof rec?.name === "string" && rec.name.trim()
          ? rec.name.trim()
          : undefined;
      },
      resolveAgentImageSupport: async (agentRef: string) => {
        const record = await readAgentFromStore({ agentRef, store: await getOrCreateSharedStore(deps), userId });
        return !!record && resolveAgentImageInputSupport({ ...(record as any), hasVision: (record as any).hasVision ?? false });
      },
      resolveAgentModel,
      resolveAgentRequiresPaidApproval,
      resolveAgentReasoningProfile,
      dialogExistsForCurrentUser: async (dialogId: string) => {
        const store = await getOrCreateSharedStore(deps);
        const record = await store.read(`dialog-${userId}-${dialogId}`);
        return record ? { primaryAgentKey: (record as Record<string, unknown>).primaryAgentKey } : false;
      },
      resolveAgentRuntimeBindingMachineId,
      resolveLocalMachineId,
      mcpApprovalHostForAgent: async (childAgentKey: string) => {
        // Read the renderer at dispatch, not adapter construction; TUI registers it late.
        // Read the LIVE session signal at dispatch: deps.mcpApprovalSignal and
        // deps.shellApprovalSession?.signal captured at turn start are
        // generation snapshots — after a revoke() the captured object stays
        // aborted forever and every later MCP approval degrades to
        // unavailable (no card). The session getter always returns the
        // current generation.
        const approvalSignal = deps.shellApprovalSession?.signal ?? deps.mcpApprovalSignal;
        if (!getHostApprovalRenderer() || !approvalSignal || approvalSignal.aborted) return undefined;
        const binding = await resolveChildApprovalBinding({
          readAgentConfig: async key => readAgentFromStore({ agentRef: key, store: await getOrCreateSharedStore(deps), userId }),
          resolveDeviceId: async () => {
            const { detectMachineInfo } = await import("connector/machineInfo");
            return (await detectMachineInfo({ probeLaunchable: false }))?.machineId;
          },
          workspaceRoot, agentKey: childAgentKey,
        });
        return binding ? { binding, signal: approvalSignal, confirm: confirmMcpOnHost } : undefined;
      },
      ...(deps.shellApprovalSession ? {
        shellApprovalHostForAgent: createChildShellApprovalHostResolver({
          readAgentConfig: async (childAgentKey) => readAgentFromStore({
            agentRef: childAgentKey,
            store: await getOrCreateSharedStore(deps),
            userId,
          }),
          resolveDeviceId: async () => {
            const { detectMachineInfo } = await import("connector/machineInfo");
            const machine = await detectMachineInfo({ probeLaunchable: false });
            return machine?.machineId;
          },
          workspaceRoot,
          session: deps.shellApprovalSession,
        }),
      } : {}),
      ...(deps.confirmDestructiveAction
        ? { confirmDestructiveAction: deps.confirmDestructiveAction }
        : {}),
      ...(deps.requestUserChoice
        ? { requestUserChoice: deps.requestUserChoice }
        : {}),
      ...(deps.pastedTextStore
        ? { pastedTextStore: deps.pastedTextStore }
        : {}),
      agentKey: agentConfig?.key,
      planningCaller: (planningCaller = {
        agentKey: agentConfig?.key,
        effectiveModel: agentConfig?.model,
        runKind: deps.env.NOLO_AGENT_RUN_CHILD === "1" || (agentConfig as any)?.toolSurface?.runKind === "subtask"
          ? "subtask" : "interactive",
      }),
      agentSkillSource: agentConfig?.rawRecord,
      ...(agentConfig ? { resolveAgentSkillSource: async () => {
        const store = await getOrCreateSharedStore(deps);
        // Local reads observe external record replacements without network IO.
        return store.read(agentConfig.key, { remote: false });
      } } : {}),
      ...runtimeToolExecutionLimits,
    });
  let localMcpManagement: ReturnType<typeof openMcpLocalRuntimeManagement> | undefined;
  const getLocalMcpManagement = () => localMcpManagement ??= openMcpLocalRuntimeManagement({
    authenticatedUserId: userId!, env: deps.env, createOAuthManager: deps.createMcpOAuthManager,
  });
  function getLocalMcpSession(userId: string, agentKey: string, dialogId: string, signal: AbortSignal) {
    let bucket = localMcpSessions.get(signal);
    if (!bucket) {
      bucket = { entries: new Map(), lifetime: new AbortController(), onAbort: () => closeLocalMcpSession(signal) };
      localMcpSessions.set(signal, bucket);
      signal.addEventListener("abort", bucket.onAbort, { once: true });
    }
    const { entries, lifetime } = bucket;
    const key = JSON.stringify([agentKey, dialogId]);
    let pending = entries.get(key);
    if (!pending) {
      // Bridge signal = bucket lifetime ONLY. deps.mcpApprovalSignal is a
      // generation snapshot of the shell-approval session: revoke() aborts
      // the old generation object, so composing it here permanently poisoned
      // the session (every later call read cancelled, even after fresh
      // approvals). The shutdown signal was never a correct lifetime for
      // snapshot-composed bridges; the bucket lifetime already covers close.
      pending = getLocalMcpManagement()
        .then(repository => createMcpLocalRuntimeAdapter({ repository,
          identity: { authenticatedUserId: userId, agentKey, dialogId },
          signal: lifetime.signal,
          confirm: deps.mcpConfirmation }));
      entries.set(key, pending);
    }
    return pending;
  }
  let localToolExecutors = buildCurrentToolExecutors();

  // 凭据保管库：同一个实例既供 provider 解析密钥，也暴露给 localLoop 做输入隔离
  // 与执行边界解包（adapter.credentialBroker）。
  //
  // 严格档：只用操作系统安全区（Linux = Secret Service / `secret-tool`），没有
  // 明文文件回退。安全区不可用时拿到的是「关闭态」broker（读写即抛
  // `credential_store_*`），入路隔离会随之 fail closed，不会把贴入的明文写进
  // 任何文件；也刻意不做 legacy 迁移读取，因此不会动用户既有的凭据文件。
  const credentialBroker = createHostCredentialBrokerChain({
    strict: createStrictHostCredentialBroker(),
    // 会话内存：无钥匙串时贴 key 仍可用（本进程有效，不落盘）。
    session: getSharedSessionCredentialBroker(),
    // 读旧只读回退：既有 agent 的凭据还在旧 file broker 里，只读命中即可用，不迁移。
    legacy: createFileCredentialBroker({
      migration: { enableLegacyMigration: true },
    }),
    notifySessionFallback: () => {
      if (sessionFallbackNotified) return;
      sessionFallbackNotified = true;
      process.stderr.write(
        `[nolo] Warning: ${CREDENTIAL_STORE_SESSION_FALLBACK_WARNING}\n`,
      );
    },
    notifyLegacyHit: (ref) => {
      const key = `legacy-hit:${ref}`;
      if (legacyHitNotified.has(key)) return;
      legacyHitNotified.add(key);
      process.stderr.write(
        `[nolo] Warning: 凭据 "${ref}" 来自遗留本地明文存储（只读回退）。建议重新录入该 API key 以迁入系统安全区。\n`,
      );
    },
  });

  // Missing or unavailable settings are retried, but not on every turn.
  let nextSettingsRemoteAttempt = 0;
  // A local copy that is present but not aligned with the server yet is
  // refreshed from the server, but not on every turn: one remote read per
  // interval at most, and only when the persisted sync marker says so
  // (see localRuntimeSettingsFreshness).
  let nextSettingsRefreshAttempt = 0;
  // 同步标记在进程内缓存：每个进程最多读一次本地库（标记本身是跨进程持久化
  // 的，进程内缓存只省一次本地读，不改变 TTL 语义）。
  let settingsSyncMarker: Record<string, unknown> | null | undefined;
  let settingsDiagnosticEmitted = false;
  // Stale-refresh warning is one-shot per outage episode: reset once a
  // refresh hands back a fresh (server-truth) copy.
  let settingsRefreshDiagnosticEmitted = false;
  const adapterBase = {
    host: "cli",
    workspaceRoot,
    capabilities: [
      "leveldb-agent-config",
      "local-provider",
      "leveldb-persistence",
      "local-tools",
    ],
    credentialBroker,
    loadAgentConfig: async (agentRef) => {
      // Read the global skill settings before checking the prepared-runtime cache.
      // Otherwise a setting change would keep reusing the old tool surface.
      let systemBuiltinSkills: Record<string, boolean> | null = null;
      let skillPreferences: UserSkillPreferences = {};
      const sharedStore = await getOrCreateSharedStore(deps);
      if (userId) {
        try {
          const settingsKey = createUserKey.settings(userId);
          const syncMarkerKey = buildSettingsSyncMarkerKey(userId);
          let settingsRecord = await sharedStore.read(settingsKey, { remote: false });
          if (!settingsRecord) {
            if (Date.now() >= nextSettingsRemoteAttempt) {
              nextSettingsRemoteAttempt = Date.now() + SETTINGS_REMOTE_MISS_RETRY_MS;
              let unavailable = false;
              settingsRecord = await sharedStore.read(settingsKey, {
                // 账号 settings 的远端读单独放宽预算（默认 250ms 必然超时）。
                timeoutMs: SETTINGS_REMOTE_READ_TIMEOUT_MS,
                onRemoteUnavailable: () => { unavailable = true; },
              });
              if (!settingsRecord && !settingsDiagnosticEmitted) {
                process.stderr.write(`[nolo] Account skill settings ${unavailable ? "unavailable" : "not found"}; preferences unknown, retrying on a later load.\n`);
                settingsDiagnosticEmitted = true;
              }
              if (settingsRecord && typeof settingsRecord === "object") {
                // 拿到服务器副本 = 已对齐：落同步标记。
                const written = await writeSettingsSyncMarker(sharedStore, syncMarkerKey, userId);
                if (written) settingsSyncMarker = written;
              }
            }
          } else {
            // 本地有副本，但账号 skill 偏好的真值在服务器侧（用户在 Web 上改的）。
            // 刷新前先留住本地副本快照：判断「远端是否赢下 LWW」要用它的时间戳。
            const localSettingsSnapshot = settingsRecord;
            // 是否该再问一次由**持久化的同步标记**决定（上次成功对齐的时刻），
            // 不用记录自己的 updatedAt——那反映的是本地写入时刻，不是对齐时刻。
            if (settingsSyncMarker === undefined) {
              settingsSyncMarker = await sharedStore
                .read(syncMarkerKey, { remote: false })
                .catch(() => null);
            }
            if (
              isSettingsSyncDue(settingsSyncMarker, Date.now()) &&
              Date.now() >= nextSettingsRefreshAttempt
            ) {
              nextSettingsRefreshAttempt = Date.now() + SETTINGS_REFRESH_RETRY_MS;
              let unavailable = false;
              let refreshed: unknown = null;
              try {
                // remote:true = remote-first read. The hybrid store only replaces
                // the local copy when the server record is newer (LWW on
                // updatedAt), and falls back to the local record when the
                // server is unreachable — so a failed refresh can never clear
                // the preferences.
                refreshed = await sharedStore.read(settingsKey, {
                  remote: true,
                  // 只给这一次读放宽预算（默认 250ms < 实测往返 600ms，会被判
                  // unavailable 而永不刷新）。其它 hybrid 读仍是 250ms。
                  timeoutMs: SETTINGS_REMOTE_READ_TIMEOUT_MS,
                  onRemoteUnavailable: () => { unavailable = true; },
                });
              } catch {
                refreshed = null;
              }
              if (refreshed && typeof refreshed === "object") {
                settingsRecord = refreshed;
              }
              if (!unavailable && refreshed && typeof refreshed === "object") {
                // 服务器应答了，但**应答 ≠ 已对齐**：hybrid store 在远端不比本地新
                // 时（远端缺时间戳、或远端 updatedAt 更旧）会返回**本地副本**。
                // 此时若照样落同步标记，就是「自以为已对齐」，最坏延迟一个 TTL
                // 才收敛。所以只有远端真的赢下 LWW（远端时间戳 > 本地时间戳，
                // 口径与 hybrid store 的 getHybridRecordTimestamp 一致）才写标记；
                // 没赢下 → 不写标记（保持重试），也不报错、不打无谓日志。
                if (didRemoteSettingsWinRefresh(localSettingsSnapshot, refreshed)) {
                  const written = await writeSettingsSyncMarker(sharedStore, syncMarkerKey, userId);
                  if (written) settingsSyncMarker = written;
                }
                settingsRefreshDiagnosticEmitted = false;
              } else if (unavailable && !settingsRefreshDiagnosticEmitted) {
                // 离线/服务器不可达：继续用本地副本，不抛错、不清空偏好。
                process.stderr.write("[nolo] Account skill settings unavailable; using the local copy, retrying on a later load.\n");
                settingsRefreshDiagnosticEmitted = true;
              }
            }
          }
          if (settingsRecord) settingsDiagnosticEmitted = false;
          if (settingsRecord && typeof settingsRecord === "object") {
            // Preserve absence: own enabledSkills (even undefined) overrides legacy.
            skillPreferences = {
              ...(Object.prototype.hasOwnProperty.call(settingsRecord, "enabledSkills")
                ? { enabledSkills: (settingsRecord as any).enabledSkills }
                : {}),
              enabledPromptSkills: (settingsRecord as any).enabledPromptSkills,
            };
          }
          systemBuiltinSkills =
            settingsRecord && typeof settingsRecord === "object"
              ? (settingsRecord as any).systemBuiltinSkills ?? null
              : null;
        } catch {
          if (!settingsDiagnosticEmitted) {
            process.stderr.write("[nolo] Account skill settings unavailable; preferences unknown, retrying on a later load.\n");
            settingsDiagnosticEmitted = true;
          }
          // Tool defaults stay enabled; account prompt preferences fail closed.
        }
      }
      // Canonical order drives both graph traversal and the prepared cache key.
      const enabledSkills = resolveUserEnabledSkills(skillPreferences).sort();
      const cacheKey = `${buildPreparedAgentCacheKey({
        userId,
        agentRef,
        cwd: normalizeRuntimeCacheCwd(workspaceRoot),
        systemBuiltinSkills,
        enabledSkills,
        enabledPromptSkills: skillPreferences.enabledPromptSkills,
        wake: hasRunWakeChannel(deps.env),
        env: deps.env,
      })}:${dockerRuntimeEnabled ? "docker" : instaboxRuntimeEnabled ? "instabox" : "host"}`;
      // Paste availability changes the prepared tool surface, so paste-aware
      // runs remain isolated from the shared metadata cache.
      const cached = deps.pastedTextStore
        ? undefined
        : preparedAgentRuntimeCache.get(cacheKey);
      if (cached) {
        const localRecord = await sharedStore.read(cached.agentConfig.key, { remote: false }).catch(() => null);
        // No fresh record: preserve the prepared snapshot, but loadSkill's local
        // policy resolver fails closed. Never fall back to a remote stale record.
        const effectiveLocalRecord =
          localRecord && typeof localRecord === "object"
            ? applyBuiltinAgentRuntimeOverride(
                agentRef,
                resolveAgentRuntimeConfigFromRecord(
                  cached.agentConfig.key,
                  applyPublicAgentCatalogOverride(
                    localRecord as Record<string, unknown>,
                    cached.agentConfig.key,
                  ),
                ),
              ).rawRecord
            : null;
        const unchanged = !localRecord || (
          cached.localAgentConfigFingerprint !== undefined &&
          effectiveLocalRecord != null &&
          cached.localAgentConfigFingerprint ===
            buildLocalAgentConfigFingerprint(effectiveLocalRecord)
        );
        if (!unchanged) preparedAgentRuntimeCache.delete(cacheKey);
        if (unchanged) {
          activeAgentToolNames = cached.activeAgentToolNames;
          runtimeToolExecutionLimits = cached.runtimeToolExecutionLimits;
          reviewAgentConfig = cached.agentConfig;
          localToolExecutors = buildCurrentToolExecutors(cached.agentConfig);
          return cached.agentConfig;
        }
      }

      const storedAgentConfig = await readAgentFromStore({
        agentRef,
        store: await getOrCreateSharedStore(deps),
        userId,
      });
      const fallbackLocalCliAgentConfig = storedAgentConfig
        ? null
        : resolveBuiltinLocalCliAgentConfig(agentRef, userId);
      const sourceAgentConfig = storedAgentConfig ?? fallbackLocalCliAgentConfig;
      reviewAgentConfig = sourceAgentConfig;
      const userSkills = await resolveUserSkillRuntime(sourceAgentConfig, {
        enabledSkills,
        enabledPromptSkills: skillPreferences.enabledPromptSkills,
      });
      // Account skills contribute declarations, not execution authority. Merge
      // before every existing surface/profile/backend/local-policy gate; never
      // mutate rawRecord, persisted skills, or the agent's enabled packs.
      const baseAgentConfig = withResolvedRuntimeToolSurface(
        sourceAgentConfig && {
          ...sourceAgentConfig,
          toolNames: [...new Set([
            ...(sourceAgentConfig.toolNames ?? []),
            ...userSkills.requiredTools,
          ])],
        },
        deps.env,
      );
      // CLI 端 system prompt 直用 agentConfig.prompt（不经 buildSystemPrompt 的
      // skill-guidance 层），这里把启用能力包的 promptPatch 纪律追加进 prompt，
      // 与 web 端 skillPromptPatches 注入对齐。
      const packAgentConfig = baseAgentConfig
        ? withRuntimeEnabledPacksAndPrompt(baseAgentConfig)
        : baseAgentConfig;
      // The static skill body can only describe the flow; it cannot state whether
      // *this* account has the switch on right now. Inject that fact only when the
      // canonical visit is genuinely admitted — the same predicate that admits the
      // typed review tools — so the prompt never claims an authorization the
      // adapter would refuse, and an un-opened account gets no authorization text.
      // Cache safety: the prepared cache key already encodes the settings-derived
      // `enabledSkills`, so flipping the switch lands on a different entry and the
      // other state's block cannot survive the flip. The block itself is byte
      // stable (no timestamps/per-turn values), keeping the prompt prefix cacheable.
      const accountAutoReviewPrompt = isCanonicalAutoReviewAdmitted(
        userSkills.visits,
      )
        ? buildAccountAutoReviewAuthorizationBlock()
        : null;
      const userPromptPatches = accountAutoReviewPrompt
        ? [...userSkills.skillPromptPatches, accountAutoReviewPrompt]
        : userSkills.skillPromptPatches;
      const agentConfig = packAgentConfig && userPromptPatches.length
        ? {
            ...packAgentConfig,
            // Patches are admitted by the account skill graph and arrive once per
            // canonical skill identity. Keep them separate from arbitrary prompt
            // text: substring matching cannot establish runtime contribution ownership.
            prompt: [packAgentConfig.prompt, ...userPromptPatches]
              .filter(Boolean).join("\n\n"),
          }
        : packAgentConfig;
      // 读取用户全局设置中的「系统内置 Skill」开关映射，传给工具展开管道，
      // 让 CLI 端与 Web/桌面端行为一致：用户关闭「联网搜索」后，CLI agent
      // 也不再注入 web-search 包工具。best-effort，读失败视为默认全开。
      const requestedToolNames = agentConfig
        ? resolveCliRequestedToolNames(
            agentConfig,
            deps.env,
            systemBuiltinSkills,
          )
        : [];
      const backendExecutionToolNames = dockerRuntimeEnabled
        ? dockerExecutionToolNames
        : instaboxRuntimeEnabled ? LOCAL_INSTABOX_TOOL_NAMES : null;
      // resolveCliRequestedToolNames has expanded the current profile (including
      // declared-only / child-run constraints). Never expand again after this gate.
      const requestSurface = resolveRequestToolSurface({
        requestedToolNames: [...requestedToolNames, ...additionalToolNames],
        profile: { allowedToolNames: [...requestedToolNames, ...additionalToolNames] },
        backend: backendExecutionToolNames ? {
          toolNames: backendExecutionToolNames,
          scopedToolNames: WORKSPACE_TOOL_NAMES,
        } : null,
      });
      const effectiveToolNames = requestSurface.finalToolNames;
      activeAgentToolNames = buildLocalPolicyToolNames({
        agentKey: agentConfig?.key,
        toolNames: effectiveToolNames,
        env: deps.env,
        buildProviderOpenAiTools: (toolArgs) =>
          buildOpenAiTools({
            ...toolArgs,
            effectiveToolNames,
          }),
      });
      runtimeToolExecutionLimits =
        resolveLocalWorkspaceExecutorOptionsFromPolicy(
          resolveCurrentRunRuntimeToolPolicy(agentConfig),
        );
      localToolExecutors = buildCurrentToolExecutors(agentConfig, effectiveToolNames);
      // Report the post-filter tool list so runtime guidance describes what the
      // model can actually call. The CLI drops declared names it has no
      // executor for (read/createDoc/...), and prompt blocks keyed off the
      // declared list would advertise tools that never reach the schema.
      //
      // `toolSurface.finalToolNames` is the canonical checkpoint record, so it
      // must record the same post-expansion list. The surface resolved from the
      // agent record predates pack expansion (the `code` fallback plus
      // `readPastedText` for large pastes), and leaving it untouched made the
      // checkpoint claim the model only had workspace metadata tools.
      const exposedAgentConfig = agentConfig
        ? {
            ...agentConfig,
            toolNames: activeAgentToolNames,
            exposedToolNames: activeAgentToolNames,
            toolSurface: {
              ...((agentConfig as any).toolSurface ?? {}),
              finalToolNames: activeAgentToolNames,
            },
            runScopedToolSurface: {
              ...((agentConfig as any).runScopedToolSurface ?? {}),
              finalToolNames: activeAgentToolNames,
            },
          }
        : agentConfig;
      if (exposedAgentConfig && !deps.pastedTextStore) {
        preparedAgentRuntimeCache.set(cacheKey, {
          agentConfig: exposedAgentConfig,
          localAgentConfigFingerprint: buildLocalAgentConfigFingerprint(
            exposedAgentConfig.rawRecord,
          ),
          activeAgentToolNames,
          runtimeToolExecutionLimits,
        });
      }
      // Keep live evidence out of the process-wide prepared metadata cache.
      return exposedAgentConfig;
    },
    loadDialogHistory: async (dialogId) => {
      const loaded = await loadCliDialogHistoryWithSource({
        dialogId,
        store: await getOrCreateSharedStore(deps),
        env: deps.env,
        fetchImpl,
      });
      return prependManualCompactHistory(dialogId, loaded.messages);
    },
    // Source-aware variant so a cross-machine resume that could not load the
    // remote history reports `none` instead of looking like a new dialog.
    loadDialogHistoryWithSource: async (dialogId, options) => {
      const loaded = await loadCliDialogHistoryWithSource({
        strictContinueHistory: options?.strictContinueHistory,
        freshDialog: options?.freshDialog,
        dialogId,
        store: await getOrCreateSharedStore(deps),
        env: deps.env,
        fetchImpl,
        log: (message) => {
          logLocalRuntimeDiagnostic("dialog-history", { dialogId, message });
        },
      });
      const messages = await prependManualCompactHistory(dialogId, loaded.messages);
      // Seed covers only the pre-fork suffix, not this dialog's own transcript.
      // Preserve the loader's completeness verdict even when seed is available.
      return { ...loaded, messages };
    },
    loadDialogSummary: async (dialogId) =>
      loadCliDialogSummary({
        store: await getOrCreateSharedStore(deps),
        userId,
        dialogId,
      }),
    saveDialogSummary: async (input) =>
      saveCliDialogSummary({
        store: await getOrCreateSharedStore(deps),
        userId,
        dialogId: input.dialogId,
        summary: input.summary,
        summarizedBeforeId: input.summarizedBeforeId,
        sourceHash: input.sourceHash,
        sourceCount: input.sourceCount,
        schemaVersion: input.schemaVersion,
        referenceKeys: input.referenceKeys,
      }),
    loadLastContextUsage: async (dialogId) => {
      // 从 per-dialog 权威持久化记录读取上一次调用的真实 input tokens。
      // 轮内压缩（localLoop round 间检查）成为主防线后，此处只服务轮开始
      // 的兜底判定；记录缺失（旧对话）安全落到估算兜底，不再设第二回退。
      const fromDialog = await loadCliDialogLastContextUsage({
        store: await getOrCreateSharedStore(deps),
        userId,
        dialogId,
      });
      if (fromDialog?.inputTokens) {
        return fromDialog;
      }
      return null;
    },
    saveTurn: async (input) => {
      // Batch completion evidence rides the same store.batch as the reply save
      // (see writeDialog). Read from a CLI-local extension field so the shared
      // AgentRuntimeSaveTurnInput type stays unchanged.
      const cliBatchCompletion = (input as typeof input & { cliBatchCompletion?: { batchIds: string[] } }).cliBatchCompletion;
      const cliDialogTurn = (input as typeof input & { cliDialogTurn?: import("./localDialogTurnAuthority").DialogTurnLease }).cliDialogTurn;
      return writeDialog({
        store: await getOrCreateSharedStore(deps),
        input,
        ...(cliBatchCompletion ? { cliBatchCompletion } : {}),
        ...(cliDialogTurn ? { dialogTurn: cliDialogTurn } : {}),
        userId,
        now,
        createId,
        env: deps.env,
        fetchImpl,
        output: deps.output,
        cwd: workspaceRoot,
        titleGenerator: createLocalDialogTitleGenerator(deps, {
          apiKeyRefResolver: createOAuthApiKeyRefResolver({
            migration: { enableLegacyMigration: true },
          }),
          credentialBroker,
          loopbackRequest,
        }),
      });
    },
    resolveProviderBase: async (agentConfig, options) => {
      const serverUrl = asOptionalTrimmedString(deps.env.NOLO_SERVER) ?? "https://us.nolo.chat";
      const authToken = asOptionalTrimmedString(deps.env.AUTH_TOKEN);
      // owner-required 派发契约：分享者 OAuth agent（本机用户 ≠ credential
      // owner）走服务端 owner-required 代理，模型烧 owner 订阅、工具留在本机。
      // 构造条件与 agentRun.resolveOAuthChannelOwnerSkip 同源（apiKeyRef 是
      // OAuth 引用 / antigravity OAuth agent，且 rawRecord.userId ≠ 本机 userId）。
      // 不满足任一条件即 undefined → 所有既有 transport 逐字不变。
      //
      // 判定必须在**任何本机 credential 读/写之前**完成：分享者 agent 的
      // apiKeyRef（如 "claude"）与发起者自己的 agent 共用同一 credential key，
      // owner-route 短路保证 owner-required 派发永不落到发起者本机凭据上（冷却
      // 只作参考、不拦请求，probe 记录也已随额度否决权拆除）。
      let ownerOriginExecution: OwnerOriginExecution | undefined;
      {
        const rawRecord =
          (agentConfig as { rawRecord?: Record<string, unknown> }).rawRecord ?? {};
        const ownerUserId =
          asOptionalTrimmedString(rawRecord.userId) ??
          asOptionalTrimmedString(rawRecord.ownerUserId);
        const apiKeyRef =
          typeof agentConfig.apiKeyRef === "string" ? agentConfig.apiKeyRef : undefined;
        const isOAuthChannel = Boolean(apiKeyRef && isOAuthApiKeyRef(apiKeyRef));
        if (ownerUserId && ownerUserId !== userId && isOAuthChannel) {
          {
            const machine = await (async () => {
              try {
                const { detectMachineInfo } = await import(
                  "connector/machineInfo"
                );
                return await detectMachineInfo({ probeLaunchable: false });
              } catch {
                // 取不到本机机器信息不阻断派发：origin 快照只作执行位置标注，
                // owner-required 的服务端授权门是空间成员 / 显式 grant
                // （2026-11-09 决定，见 server/ownerRequiredModelAdmission）。
                return null;
              }
            })();
            const machineId =
              asOptionalTrimmedString(machine?.machineId) || "origin-unverified";
            // 探测失败时 machine 为 null：设备名必须 null-safe 读取，否则这条
            // 兜底路径会以 TypeError 取代原来的 origin_unavailable。
            const deviceName = asOptionalTrimmedString(
              (machine as { name?: unknown } | null)?.name,
            );
            ownerAgentContext = {
              agentName:
                asOptionalTrimmedString(
                  (agentConfig as { name?: unknown }).name,
                ) ?? agentConfig.key,
              agentKey: agentConfig.key,
              ownerUserId,
              deviceId: machineId,
              ...(deviceName ? { deviceName } : {}),
            };
            ownerOriginExecution = {
              version: OWNER_ORIGIN_EXECUTION_VERSION,
              controller: "origin_local",
              origin: {
                machineId,
                identitySource: "machine",
                // 会话身份：优先取 TUI 显式注入的 originSession.sessionId（跨轮
                // 稳定、与 dialogId 生命周期一致）；非 TUI 调用方回退
                // parentDialogId → ephemeral id。workspaceId 同理优先取
                // originSession.workspaceId，缺省仍由 workspaceRoot 派生。
                sessionId:
                  deps.originSession?.sessionId ??
                  deps.parentDialogId ??
                  `session-${createId()}`,
                workspaceId:
                  deps.originSession?.workspaceId ?? `ws-${workspaceRoot}`,
                workspaceRoot,
                cwd: workspaceRoot,
              },
              modelRoute: {
                kind: "server_agent_oauth",
                agentKey: agentConfig.key,
                credentialPolicy: "owner_required",
              },
            };
            // 运行位置展示（块 D）：把本机 origin 按共享契约投影成
            // ToolExecutionLocation 并回调给宿主（TUI 渲染「工具在
            // <deviceName>(<deviceId>) · <workspaceRoot> 执行 · ready」）。
            // 宿主缺省时不投影不回调——旧调用方无感知。
            if (deps.onToolExecutionLocation) {
              try {
                deps.onToolExecutionLocation(
                  projectToolExecutionLocation({
                    status: "ready",
                    // 本机是发起设备、工具留在本机跑——对应 machine-connector 契约。
                    hostType: "machine-connector",
                    deviceId: machineId,
                    deviceName: ownerAgentContext.deviceName ?? machineId,
                    workspace: {
                      id:
                        deps.originSession?.workspaceId ??
                        `ws-${workspaceRoot}`,
                      root: workspaceRoot,
                      cwd: workspaceRoot,
                    },
                  }),
                );
              } catch {
                // 展示回调失败不影响派发；宿主拿到 unknown 也该继续跑。
              }
            }
          }
        }
      }

      /**
       * owner-required 时后续 real dispatch 不调用：任何调用都说明 owner
       * transport 被绕过（链上更早的 transport 读发起者凭据），抛错哨兵
       * 而不是写发起者本机可用性状态。
       */
      const ownerRouteLeakGuard = (what: string): never => {
        throw new Error(
          `owner-required dispatch attempted local credential ${what}; ` +
            "caller credentials must never serve or be mutated by an owner-routed request",
        );
      };
      /**
       * 把一次上游响应的可用性结论落到本地 agent 记录（429 冷却 / 恢复）。
       * 决策用共享纯函数，本地只负责 IO；每条 transport 分支都必须调用它，
       * 否则限流 agent 会继续被 listAgents 列出、继续被选中、继续撞 429。
       * owner-required 时装成抛错哨兵：本机记录与发起者冷却挂钩，绝不能被
       * 分享调用污染。
       */
      let recordLocalAvailability: (status: number, body?: unknown) => Promise<void> =
        async () => ownerRouteLeakGuard("availability write");
      /**
       * owner-required 时装抛错哨兵；旧模式在门控后由真实实现覆盖。
       * 哨兵防回归：owner transport 不应读取它们（fail-closed 已在
       * resolveLocalProvider 拦截），若未来有新路径绕过契约检查，这里兜底。
       */
      let apiKeyRefResolver: ProviderResolutionContext["apiKeyRefResolver"] = (
        (() => ownerRouteLeakGuard("apiKeyRefResolver read")) as unknown as ProviderResolutionContext["apiKeyRefResolver"]
      );
      // credentialBroker 直接用外层实例：owner transport 不调用它；若未来出现
      // 绕开 resolveLocalProvider 契约检查的新路径，外层单例仍正确。

      if (!ownerOriginExecution) {
      // 冷却只作参考：额度信息没有否决权，任何请求都直达上游，因此这里**不读**
      // 本机 credential availability 做门控（不据冷却拦请求）。写路径保留：上游
      // 响应经 recordLocalAvailabilityForAgent 落盘（429 一律 mark；2xx 只在有
      // 冷却要清或有真实额度信号时才 clear 写盘，避免每次成功响应都写一次库），
      // 供 listAgents 与失败文案展示参考信息。owner-required 路径已在上文短路，
      // 与发起者的冷却状态彻底隔离。
      recordLocalAvailability = (status: number, body?: unknown): Promise<void> =>
        recordLocalAvailabilityForAgent({
          deps,
          agentConfig,
          status,
          body,
          now,
        }).then(() => undefined);

      // Local-first: OAuth resolver + file credential broker (metered API keys).
      // Broker is preferred inside buildProviderExecutionPlan when both are present.
      const legacyCredentialMigration = {
        enableLegacyMigration: true,
      } as const;
      apiKeyRefResolver = createOAuthApiKeyRefResolver({
        migration: legacyCredentialMigration,
      });
      } // end if (!ownerOriginExecution) —— 本机 credential 门控/resolver 仅旧模式需要
      const syncFetcher = authToken
        ? async (ref: string) => {
            try {
              // provider-key:xxx 格式的共享密钥存在 user-secrets store，
              // 不是 agent-credentials store。按前缀路由到正确的 API。
              if (ref.startsWith("provider-key:")) {
                const presetId = ref.slice("provider-key:".length);
                return await getServerProviderSecret({
                  serverOrigin: serverUrl,
                  token: authToken,
                  presetId,
                });
              }
              return await fetchServerSyncedCredential(
                { currentServer: serverUrl, authToken },
                ref,
              );
            } catch (error) {
              // Local OAuth/API-key execution must survive a server deploy or
              // transient 502. A missing synced copy is not a failed turn;
              // the local resolver/broker may still have the credential.
              logLocalRuntimeDiagnostic("credential.sync.unavailable", {
                ref,
                error: toErrorMessage(error),
              });
              return null;
            }
          }
        : undefined;


      // Provider 解析覆盖（见 AgentRuntimeProviderResolveOptions）：摘要这类
      // 纯文本补全用 `toolNames: []` + 空 prompt 解析独立实例，避免把整份
      // 工具 schema 与 agent 人设注入上游请求。覆盖只作用于**本次解析**，
      // 不改传入的 agentConfig，主对话轮的工具面逐字不变。
      const resolvedAgentConfig = resolveProviderResolveOverrides(agentConfig, options?.textOnly ? { ...options, toolNames: [] } : options);
      return resolveLocalProvider({
        agentConfig: resolvedAgentConfig,
        deps,
        fetchImpl,
        loopbackRequest,
        now,
        workspaceRoot,
        ...(options?.textOnly ? { textOnly: true as const } : {}),
        // 请求空工具面时连 host 追加项（readPastedText）也一并去掉，
        // 否则 `toolNames: []` 的契约会被 additionalToolNames 刺破。
        additionalToolNames:
          options?.textOnly || options?.toolNames !== undefined ? [] : additionalToolNames,
        activeAgentToolNames,
        ...(!options?.textOnly ? {
          loadedColdTools: (() => {
            if (options?.toolNames === undefined) {
              loadedColdTools.clear();
            } else {
              const prevSet = new Set(activeAgentToolNames);
              for (const n of options.toolNames) {
                if (n && !prevSet.has(n) && !isHotEagerTool(n) && n !== "readPastedText") {
                  loadedColdTools.add(n);
                }
              }
            }
            return loadedColdTools;
          })(),
          onExposedToolsResolved: (resolvedTools: readonly unknown[]) => {
            activeExposedTools = resolvedTools;
          },
        } : {}),
        localToolExecutors,
        buildProviderOpenAiTools,
        ...(userId && !options?.textOnly ? {
          loadMcpDiscoveryTools: async ({ dialogId, signal }) => {
            const id = dialogId ?? deps.parentDialogId;
            if (!id || !signal || signal.aborted) return undefined;
            const session = await getLocalMcpSession(userId, agentConfig.key, id, signal);
            return session.loadDiscoveryTools();
          },
        } : {}),
        recordLocalAvailability,
        apiKeyRefResolver,
        credentialBroker,
        serverUrl,
        authToken,
        syncFetcher,
        ...(ownerOriginExecution ? { ownerOriginExecution } : {}),
      });
    },
    onWorkingHistoryReplaced: () => {
      (localToolExecutors.readFile as typeof localToolExecutors.readFile & { resetReadLedger?: () => void } | undefined)?.resetReadLedger?.();
    },
    executeTool: async (call, opts) => {
      if (call.name === DYNAMIC_DISCOVER_TOOLS_NAME) {
        const exposedNames = activeExposedTools.length > 0
          ? activeExposedTools.map(getOpenAiToolName).filter(Boolean)
          : activeAgentToolNames;
        const coldNames = exposedNames.filter((n) => !isHotEagerTool(n) && n !== "readPastedText");
        const res = executeDynamicDiscoverTools(
          call.arguments,
          coldNames,
          loadedColdTools,
          activeExposedTools.length > 0 ? extractColdCatalogDescriptions(activeExposedTools) : undefined,
        );
        return { content: JSON.stringify(res) };
      }
      const contextualCall = opts?.runtimeContext
        ? { ...call, runtimeContext: opts.runtimeContext }
        : call;
      // Inject the current TUI conversation as the parent for local background
      // run delegations. Without this, a child run spawned from inside a TUI
      // turn carries no link to its orchestrating dialog, preventing proper
      // conversation scoping for the TUI run dock, terminal wake attribution,
      // and Web child thread queries. We inject only when (a) this is a
      // startAgentRun call and (b) we actually know the current dialog id —
      // otherwise leave the call untouched.
      let injectedCall = contextualCall;
      // startAgentRun 且本轮无法盖章（无 deps.parentDialogId、模型也未显式
      // 传参——新会话首轮 dialogId 尚未生成就是这种情形）时置 true；执行
      // 成功后从结果 JSON 取 runId 上报，供 TUI 在 turn 结束回填归属。
      let spawnedWithoutParent = false;
      if (
        contextualCall.name === "startAgentRun" &&
        typeof contextualCall.arguments === "string"
      ) {
        try {
          const args = JSON.parse(contextualCall.arguments);
          if (!args.parentDialogId) {
            if (deps.parentDialogId) {
              injectedCall = {
                ...contextualCall,
                arguments: JSON.stringify({
                  ...args,
                  parentDialogId: deps.parentDialogId,
                }),
              };
            } else {
              spawnedWithoutParent = true;
            }
          }
        } catch {
          // Malformed arguments: leave the call as-is; the executor will fail
          // with a clear message if agentKey/task are missing.
        }
      }
      assertWithinLocalToolBudget({
        toolName: call.name,
        budgets: localToolBudgets,
        usage: localToolUsage,
      });
      // 分享 OAuth agent 的 shell 会话授权（块 D）：首次命令执行类工具调用
      // 前必须显式确认。判定顺序：先跑与 executeLocalToolWithPolicy 同源的
      // 上限判定（run-scoped surface + policy），被拒即抛——read-only 与
      // policy shell-disabled 是 deny ceiling，会话允许绝不能覆盖；上限
      // 通过后强制走会话授权。ownerAgentContext 缺省（非 owner-required 场景）
      // → 整段跳过，旧行为逐字不变。撤销后 isGranted() 翻回 false，下一次
      // shell 调用立即重新弹确认（同步状态，无传播延迟）。
      if (
        ownerAgentContext &&
        requiresShellSessionGrant(call.name)
      ) {
        // 上限预检：与下方 executeLocalToolWithPolicy 的 runToolNames 断言 +
        // resolveLocalToolPolicy 同规则。read-only surface（runToolNames 不含
        // 该工具）或 policy shell-disabled（agent 未声明 + restricted 未放行）
        // 都在这里先拒——会话 grant 永远不是绕过上限的通道。
        const surfaceDenied =
          !activeAgentToolNames
            .map(normalizeLocalToolName)
            .includes(normalizeLocalToolName(call.name)) ||
          !resolveLocalToolPolicy({
            env: deps.env,
            agentToolNames: activeAgentToolNames,
            toolName: call.name,
          }).allowed;
        if (surfaceDenied) {
          throw new Error(
            `${call.name} is outside the run tool surface / policy for shared agent ` +
              `"${ownerAgentContext.agentName}" — session shell grant cannot ` +
              "override run-scoped or policy ceilings.",
          );
        }
        // 默认拒绝：headless / 非 TUI 调用方没有确认通道（未注入 shellGrant）
        // 时绝不能 fail-open 放行——共享 OAuth agent 的 shell 在本机可读写该
        // 用户能访问的全部资源，不能因为「模型跑在别人的订阅上」就静默执行。
        // 缺省确认通道 = 拒绝，不是默认放行。
        if (deps.execShellApproval && normalizeLocalToolName(call.name) !== "execShell") {
          throw new Error("Per-call shell authority only supports execShell");
        }
        if (!deps.execShellApproval && !deps.shellGrant) {
          throw Object.assign(
            new Error(
              `Shell execution declined: shared agent "${ownerAgentContext.agentName}" ` +
                "requires explicit per-session approval before running commands " +
                `on this device (${ownerAgentContext.deviceId}), but no confirmation ` +
                "channel is available.",
            ),
            { code: "origin_authorization_required" },
          );
        }
        if (!deps.execShellApproval && !deps.shellGrant!.isGranted()) {
          const granted = await deps.shellGrant!.requestGrant({
            agentName: ownerAgentContext.agentName,
            agentKey: ownerAgentContext.agentKey,
            ownerUserId: ownerAgentContext.ownerUserId,
            deviceId: ownerAgentContext.deviceId,
            ...(ownerAgentContext.deviceName
              ? { deviceName: ownerAgentContext.deviceName }
              : {}),
            workspaceRoot,
            toolName: call.name,
            ...(extractShellCommandPreview(call.arguments)
              ? { command: extractShellCommandPreview(call.arguments) }
              : {}),
          });
          if (!granted) {
            throw Object.assign(
              new Error(
                `Shell execution declined: shared agent "${ownerAgentContext.agentName}" ` +
                  "requires explicit per-session approval before running commands " +
                  `on this device (${ownerAgentContext.deviceId}).`,
              ),
              { code: "origin_authorization_required" },
            );
          }
        }
      }
      // instabox workload 分支（runtimeKey 指向 instabox）：只接管本仓 instabox
      // 工具面（execShell + 文件工具 bridge）。工作区里的其他工具显式拒绝（绝不
      // 回落宿主），非工作区工具（startAgentRun / ask_user / webFetch …）穿透到
      // 下方普通分发；接管前跑与 docker / bwrap 同源的 run-surface + policy 判定，
      // deny 仍然优先——instabox 通道不是绕过策略契约的路子。
      if (instaboxRuntimeEnabled) {
        const instaboxRoute = resolveLocalInstaboxToolRoute({
          toolName: call.name,
          env: deps.env,
          agentToolNames: activeAgentToolNames,
        });
        if (instaboxRoute.action === "reject") {
          throw new Error(instaboxRoute.reason);
        }
        if (instaboxRoute.action === "intercept") {
          const instaboxHandle = await loadLocalInstaboxWorkload();
          if (!instaboxHandle) {
            throw new Error(
              `instabox workload 不可用（无 handle）：拒绝在宿主执行工作区工具 "${instaboxRoute.toolName}"`,
            );
          }
          const instaboxArgs =
            parseToolArgumentsObject(injectedCall.arguments) ?? {};
          const instaboxOutput = await instaboxHandle.channel(
            instaboxRoute.toolName,
            instaboxArgs,
            opts?.abortSignal,
          );
          if (typeof instaboxOutput !== "string") {
            throw new Error(
              `instabox workload 未返回结果（tool=${instaboxRoute.toolName}）：拒绝回落到宿主执行`,
            );
          }
          return { content: instaboxOutput };
        }
      }
      // docker workload 分支（runtimeKey 指向 docker）：工作区工具族在 sbx 云
      // 沙盒内执行，宿主执行器零调用。通道不可兑现（无绑定 / 账户未授权 / 创建
      // 失败）时 loadLocalDockerWorkload 抛错——**不回落**到下方宿主路径；不属于
      // docker allowlist 的工作区工具同样显式拒绝。位置与 bwrap 分支同口径：
      // deny / 预算 / 会话授权都跑在这一段之前。
      if (dockerRuntimeEnabled) {
        const dockerHandle = await loadLocalDockerWorkload();
        if (dockerHandle) {
          const dockerToolName = normalizeLocalToolName(call.name);
          if (
            (LOCAL_DOCKER_TOOL_NAMES as readonly string[]).includes(
              dockerToolName,
            )
          ) {
            const dockerArgs =
              parseToolArgumentsObject(injectedCall.arguments) ?? {};
            const dockerOutput = await dockerHandle.channel(
              dockerToolName,
              dockerArgs,
              opts?.abortSignal,
            );
            if (typeof dockerOutput !== "string") {
              throw new Error(
                `docker workload 未返回结果（tool=${dockerToolName}）：拒绝回落到宿主执行`,
              );
            }
            return { content: dockerOutput };
          }
          if (
            (WORKSPACE_TOOL_NAMES as readonly string[]).includes(dockerToolName)
          ) {
            throw new Error(
              `docker workload 不支持工作区工具 "${dockerToolName}"（docker 工具面：` +
                `${LOCAL_DOCKER_TOOL_NAMES.join(", ")}）；拒绝回落到宿主执行`,
            );
          }
        }
      }
      // 本机 OS 沙盒分支（只接管 execShell）。deny 仍然优先：先跑与下方
      // executeLocalToolWithPolicy 同源的 run-surface + policy 判定，被拒就
      // 原样落到原有路径抛错（沙盒不是绕过 deny 的通道）。arguments 不可解析
      // 或缺 command 时同样回落，让原有参数闸门给出可纠正的错误。workload
      // 缺失（无 bwrap / 非 Linux）时整段不生效，原有路径逐字不变。
      let sandboxGatePassed = false;
      if (normalizeLocalToolName(call.name) === "execShell") {
        const shellArgs = parseToolArgumentsObject(injectedCall.arguments);
        if (
          shellArgs &&
          typeof shellArgs.command === "string" &&
          shellArgs.command.length > 0
        ) {
          const sandbox = await loadLocalSandboxWorkload();
          if (sandbox) {
            const deniedBySurfaceOrPolicy =
              !activeAgentToolNames
                .map(normalizeLocalToolName)
                .includes("execShell") ||
              !resolveLocalToolPolicy({
                env: deps.env,
                agentToolNames: activeAgentToolNames,
                toolName: "execShell",
              }).allowed;
            if (!deniedBySurfaceOrPolicy) {
              // 沙盒不能替代两道门：沙盒 writableRoots 含工作区，
              // `git reset --hard` / `rm -rf` 破坏的正是工作区数据，所以
              // 逐次授权与破坏性确认必须在进入沙盒通道之前跑，且与普通路径
              // 共用同一份实现（runExecShellGates）。
              // - `handled` = 带授权票据的调用：票据绑定精确输入，只能由
              //   capability 管线自己执行并消费，这里原样返回其结果（授权
              //   照旧生效，沙盒通道不接管带授权的调用）。
              // - gate 被拒时抛原错误（与普通路径同一错误语义）。
              const gate = await runExecShellGates({
                toolName: "execShell",
                env: deps.env,
                shellLifecycle: getLocalShellLifecycle(localToolExecutors.execShell),
                callArguments: injectedCall.arguments,
                execShellApproval: deps.execShellApproval,
                blockDestructiveWithoutConfirmation: deps.blockDestructiveWithoutConfirmation,
                workspaceRoot,
                ...runtimeToolExecutionLimits,
                abortSignal: opts?.abortSignal,
                detachMs: resolveExecShellDetachMs(deps.env),
                ...(deps.confirmDestructiveAction
                  ? { confirmDestructiveAction: deps.confirmDestructiveAction }
                  : {}),
              });
              if (gate.kind === "handled") return gate.result;
              // Preserve the channel's original shell capability. A missing browser approval
              // transport is handled by the connector's pending gate, not by preblocking shell.
              // No host loopback credentials are passed to this channel.
              ensureLocalSandboxAbortWired(opts?.abortSignal);
              const sandboxOutput = await sandbox.workload.channel(
                "execShell",
                shellArgs,
                opts?.abortSignal,
              );
              if (sandboxOutput !== null) {
                return { content: sandboxOutput };
              }
              // 沙盒未接管（理论上只对非 execShell 发生）→ 回落普通路径；
              // gate 已经跑过，别再弹一次破坏性确认。
              sandboxGatePassed = true;
            }
          }
        }
      }
      const result = await executeLocalToolWithPolicy({
        env: deps.env,
        agentToolNames: activeAgentToolNames,
        runToolNames: activeAgentToolNames,
        call: injectedCall,
        workspaceRoot,
        execShellApproval: deps.execShellApproval,
        blockDestructiveWithoutConfirmation: deps.blockDestructiveWithoutConfirmation,
        ...runtimeToolExecutionLimits,
        executors: call.name === "listMcpConnections" || call.name === "listMcpTools" || call.name === "callMcpTool"
          ? { ...localToolExecutors, [call.name]: async (mcpCall) => {
              // Identity and cancellation come from the host, never JSON tool arguments.
              const dialogId = opts?.runtimeContext?.dialogId ?? deps.parentDialogId;
              const agentKey = planningCaller.agentKey;
              const signal = opts?.abortSignal;
              if (!userId || !agentKey || typeof dialogId !== "string" || !dialogId || !signal) {
                return { content: JSON.stringify({ ok: false, error: { code: "forbidden" } }) };
              }
              try {
                if (signal.aborted) return { content: JSON.stringify({ ok: false, error: { code: "cancelled" } }) };
                const mcp = await getLocalMcpSession(userId, agentKey, dialogId, signal);
                const input = JSON.parse(mcpCall.arguments);
                const output = call.name === "listMcpConnections" ? await mcp.listMcpConnections() : call.name === "listMcpTools" ? await mcp.listMcpTools(input) : await mcp.callMcpTool(input);
                return { content: JSON.stringify(output) };
              } catch {
                return { content: JSON.stringify({ ok: false, error: { code: signal.aborted ? "cancelled" : "transport_error" } }) };
              }
            } }
          : localToolExecutors,
        // 沙盒分支的 gate 已经跑过（channel 未接管才会落回这里）：把
        // confirmed 传下去，避免破坏性确认在同一调用里弹第二次。
        ...(sandboxGatePassed ? { confirmed: true } : {}),
        // 分发前参数闸门：只覆盖 agent-runtime 工具族（workspace + nolo
        // workspace）。ai/tools registry 的工具不接——它们有各自的前置 policy
        // guard 与结构化结果契约（例：createTable 的 capture 确认守卫），
        // 闸门抢先拦截会覆盖这些语义（见 toolArgumentGate.ts 的范围说明）。
        toolParametersIndex: getAgentRuntimeToolParametersIndex(),
        abortSignal: opts?.abortSignal,
        detachMs: resolveExecShellDetachMs(deps.env),
        ...(deps.confirmDestructiveAction
          ? { confirmDestructiveAction: deps.confirmDestructiveAction }
          : {}),
      });
      if (spawnedWithoutParent && deps.onBackgroundRunSpawned) {
        try {
          const payload = JSON.parse(result?.content ?? "");
          if (payload && typeof payload.runId === "string" && payload.runId) {
            deps.onBackgroundRunSpawned(payload.runId);
          }
        } catch {
          // 结果非 JSON 或 spawn 失败（错误 payload 无 runId）——没有可回填的 run。
        }
      }
      return {
        ...result,
        metadata: {
          ...(result.metadata ?? {}),
          workspaceRoot,
          workspaceKind: "current",
        },
      };
    },
  } satisfies Omit<AgentRuntimeHostAdapter, "resolveProvider"> & {
    resolveProviderBase: AgentRuntimeHostAdapter["resolveProvider"];
  };

  // Direct providers keep the bounded whole-stream retry across all
  // retryable stream failures. Platform chat POSTs restrict stream-level
  // retry to `isBusyProviderStreamError` (the server's pre-admission
  // `PLATFORM_LLM_BUSY` SSE error frame or non-streaming busy 503): busy
  // consumes 0 tokens and has no side effects, so retrying it after cooldown
  // does not violate the duplicate-cost / billing boundary. Generic
  // mid-stream drops / network errors on platform chat remain non-retryable
  // here (commit ac58f2c79).
  // Non-streaming busy 503 is retried first at the fetch layer (fetchWithTransientRetry);
  // if that layer exhausts its attempts and throws, the complete-level retry
  // provides one final backed-off retry (worst-case 6 upstream POSTs across
  // two full 3-attempt fetch budgets, 5×1200ms cooldowns — 4 fetch-level +
  // 1 complete-level), all of which are
  // pre-admission zero-cost attempts protected by abort/sawToolEvent guards.
  return {
    ...adapterBase,
    releaseLocalSandboxWorkload,
    prepareLocalRuntimeWorkload,
    // Session override or host-owned default; headless receives the same paid admission.
    // Getter preserves early TUI injection when prepared adapters are reused.
    get compactionSummaryFallback() {
      return cliAutoCompactionSummaryFallback ?? defaultCompactionSummary;
    },
    resolveProvider: async (
      agentConfig: AgentRuntimeAgentConfig,
      options?: AgentRuntimeProviderResolveOptions,
    ) => {
      const provider = (await adapterBase.resolveProviderBase(
        agentConfig,
        options,
      )) as AgentRuntimeProvider;
      if (!options?.textOnly && planningCaller.agentKey === agentConfig.key) {
        planningCaller.effectiveModel = provider.model;
      }
      const retryingProvider = shouldUsePlatformChatProvider(deps.env, agentConfig)
        ? withProviderStreamRetry(provider, {
            ...deps,
            retryOnly: isPlatformProxySafeRetryStreamError,
          })
        : withProviderStreamRetry(provider, deps);
      return options?.textOnly
        ? { ...retryingProvider, textOnly: true as const }
        : retryingProvider;
    },
    recordStartupAvailabilityForAgent: async (
      agentRef: string,
      status: number,
      body?: unknown,
    ) => {
      const agentConfig = await adapterBase.loadAgentConfig(agentRef);
      if (!agentConfig) return undefined;
      return recordLocalAvailabilityForAgent({
        deps,
        agentConfig,
        status,
        body,
        now,
      });
    },
  };
}
