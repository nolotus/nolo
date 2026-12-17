import { assertPaidPlatformAgentApproval } from "../../ai/agent/platformPaidCall";
import "../../agent-runtime/redLineScope.node";
import { workspaceChildEnv } from "../../agent-runtime/workspaceShell";
import {
  getActiveRedLineTargets,
  getDialogRedLineTargets,
  matchesDeniedAgentPattern,
  mergeDeniedExecutionTargets,
  rememberDialogRedLineTargets,
  withActiveRedLineTargets,
} from "../../ai/context/redLineLedger";
import { DYNAMIC_DISCOVER_TOOLS_NAME, executeDynamicDiscoverTools, extractColdCatalogDescriptions, getOpenAiToolName } from "../../agent-runtime/dynamicToolDiscovery";
import { isHotEagerTool } from "../../agent-runtime/toolDiscovery";
import type { PlanningCaller } from "../../ai/agent/agentDiscovery";
import { registerDialogOwner } from "database-engine/dialogOwner";
import type { LocalAgentTurnInput } from "agent-runtime/localLoop";
import { resolveAuthenticatedLocalActorId } from "agent-runtime/localUserId";
import { SHELL_TOOL_NAMES } from "agent-runtime/localWorkspaceToolDefs";
import {
  IDLE_HEAP_RELEASE_DELAY_MS,
  createIdleHeapReleaser,
  type IdleHeapReleaser,
} from "agent-runtime/idleHeapRelease";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, resolve as resolvePath } from "node:path";
import { detectMachineInfo } from "connector/machineInfo";
import { toErrorMessage } from "core/errorMessage";
import type {
  AgentRuntimeAgentConfig,
  AgentRuntimeMessageContent,
  AgentRuntimeProvider,
  AgentRuntimeToolCallInput,
  AgentRuntimeToolResult,
  LocalAgentTurnResult,
} from "agent-runtime";
import type {
  LocalAgentActionGate,
  LocalAgentLoopEvent,
  LocalAgentToolEvent,
} from "agent-runtime/localLoop";
import type { ApiKeyRefResolver } from "agent-runtime/providerResolution";
import type { OAuthTokenStore } from "agent-runtime/oauthTokenStore";
import {
  projectToolExecutionLocation,
  type ToolExecutionLocation,
} from "agent-runtime/ownerOriginExecution";
import {
  CHROME_CONNECTOR_TOOL_NAMES,
  type ChromeConnectorToolName,
} from "ai/tools/chromeConnectorTools";
import {
  buildLoadSkillExecutor,
  buildNoloWorkspaceCliToolExecutors,
  buildNoloWorkspaceOpenAiTools,
  createHybridRecordStore,
  executeLocalToolWithPolicy,
  getAgentRuntimeToolParametersIndex,
  filterNoloWorkspaceToolNames,
  NOLO_WORKSPACE_TOOL_NAMES,
  resolveCurrentRunRuntimeToolPolicy,
  resolveLocalRuntimeEnvFromPolicy,
  resolveLocalWorkspaceExecutorOptionsFromPolicy,
  resolveRequestedRuntimeToolNames,
  runLocalAgentTurn,
} from "agent-runtime";
import {
  buildCodeWorkSkillPrompt,
  CODE_PLANNER_COMPILED_EFFECTIVE_TOOLS,
  CODE_PLANNER_WEB_CAPABILITY_PACK_IDS,
} from "ai/skills/codePlannerSkills";
import { asOptionalTrimmedString } from "core/optionalString";
import { asTrimmedString } from "core/trimmedString";
import { createUserKey } from "database/keys";
import {
  buildLocalWorkspaceOpenAiTools,
  buildLocalWorkspacePolicyToolNames,
  buildLocalWorkspaceToolset,
  createLocalWorkspaceToolExecutors,
} from "agent-runtime/localWorkspaceTools";
import {
  buildExternalOpenAiTools,
  buildExternalToolExecutors,
  filterExternalToolNamesForDesktop,
} from "agent-runtime/externalTools";
import { resolveDesktopRuntimeEntrypoint } from "agent-runtime/desktopRuntimeEntrypoint";
import type {
  DesktopAgentRuntimeAgentConfigSnapshot,
  DesktopAgentRuntimeDialogHistorySnapshot,
} from "agent-runtime";
import {
  createDesktopAgentRuntimeAdapter,
  createDesktopAgentRuntimeRecordStoreActions,
  createDesktopAgentRuntimeRequestScopedActions,
  resolveDesktopConfiguredProvider,
  type DesktopLegacyRecordSession,
  resolveDesktopAgentRuntimeUserId,
  DESKTOP_REMOTE_REQUEST_TIMEOUT_MS,
  type DesktopAgentRuntimeActions,
  type DesktopAgentRuntimeRecordStore,
} from "./desktopAgentRuntimeAdapter";
import type { DesktopAgentRuntimeEnv } from "./desktopAgentRuntimeHostFacts";
import { readXPostFunc, readXPostFunctionSchema } from "ai/tools/readXPostTool";
import { readXhsProfileFunc, readXhsProfileFunctionSchema } from "ai/tools/readXhsProfileTool";
import { secretRequestFunc } from "ai/tools/secretRequestTool";
import { TOOL_PACKS, FORCED_TOOLS, applyDisabledTools, expandEnabledPacks, resolveEffectiveEnabledPacks, applySystemBuiltinSkillFilter } from "ai/tools/toolPacks";
import { applyToolSurfaceConstraints } from "agent-runtime";
import { resolveAgentRequiredPackIds } from "ai/tools/agentSkillConfig";
import { prepareTools } from "ai/tools/prepareTools";
import { inferCaptureIntent } from "ai/policy/runtimePolicy";
import { parseNoloWorkspaceToolArguments } from "agent-runtime/noloWorkspaceTools";

import { RUN_TITLE_MAX, normalizeRunTitle } from "ai/tools/agent/runTitle";

/**
 * Memory overlay is a per-turn enhancement, so it gets a much tighter budget
 * than DESKTOP_REMOTE_REQUEST_TIMEOUT_MS (which covers long provider calls).
 * The turn must not stall on a slow memory service.
 */
const DESKTOP_MEMORY_OVERLAY_TIMEOUT_MS = 1_000;

// 首帧前的分账埋点（measurement-only，零行为变化）。桌面 turn 在发出首个
// SSE 帧之前有若干准备步骤，此前没有任何时间口径能区分它们，导致「首字前
// 静默」只能靠猜。开启 NOLO_DESKTOP_TURN_TIMING=1 时，每个准备步骤落一行
// JSONL；未开启时每个调用点只花一次布尔判断。不写任何持久化数据。
const DESKTOP_TURN_TIMING_ENABLED =
  typeof process !== "undefined" && process.env?.NOLO_DESKTOP_TURN_TIMING === "1";

// 关闭时连起始取时都跳过（返回 0），保证埋点真的只在开启时有开销；
// 打点本身吞掉一切异常——诊断辅助绝不能让 turn 失败（此前 memory 段的打点在
// catch 之外，console.log 抛错会把 Promise.all 一起拒掉）。
function desktopTurnTimingNow(): number {
  return DESKTOP_TURN_TIMING_ENABLED ? performance.now() : 0;
}

function markDesktopTurnTiming(label: string, startedAt: number): void {
  if (!DESKTOP_TURN_TIMING_ENABLED || startedAt === 0) return;
  try {
    const durationMs = Math.round(performance.now() - startedAt);
    console.log(`[desktop-turn-timing] ${JSON.stringify({ label, durationMs })}`);
  } catch {
    /* observation is fail-open */
  }
}
import {
  buildUserGlobalPromptLayer,
  buildUserResponseLanguageLayer,
  buildMemoryOverlayLayer,
  buildDialogSummaryLayer,
  buildWorkspaceContextLayer,
  buildSkillDiscoveryLayer,
  partitionScopedBlocks,
  renderTurnContextBlocksWithScope,
  buildRequestContextLayer,
  buildMemoryUseGuidanceLayer,
  spaceRecordKey,
} from "agent-runtime/turnContext";
import { discoverSkills } from "agent-runtime/skillDiscovery";
import { buildHostEnvironmentLayer } from "agent-runtime/hostEnvironment";
import { readAgentsMdLayerFromDisk } from "agent-runtime/agentsMd";
import {
  createChromeConnectorClient,
  createVerifiedChromeConnectorClient,
  executeChromeConnectorTool,
  type ChromeConnectorClient,
} from "../../desktop-chrome-connector/chromeConnector";
import {
  collectAgentIdentityValues,
  isQuickChatDefaultAgent,
  applyCodeWorkSkillPromptToDefaultAgentConfig,
  wrapDesktopActionsWithCodeWorkSkillPack,
  extractDesktopTurnInputText,
  isBuiltinNoloDesktopAgent,
  hasBrowserOperationIntent,
  hasNonBrowserDesktopIntent,
  narrowDesktopNoloToolsForTurn,
  addDefaultLightWebToolsForConfiguredAgents,
  resolveDesktopAgentRuntimeServerUrl,
  resolveDesktopAgentRuntimeAuthToken,
  createDesktopAgentRuntimeDialogId,
  filterDesktopServerWebToolNames,
  hasDesktopStartAgentRunTool,
  buildDesktopDelegatedAgentInput,
  withDesktopDialogId,
  buildDesktopServerWebToolBody,
  buildDesktopServerPlatformOpenAiTools,
  buildDesktopOpenAiTools,
  addDesktopDefaultWebTools,
  addDesktopDefaultLocalTools,
  DESKTOP_DEFAULT_LOCAL_TOOL_NAMES,
  buildDesktopLocalWorkspaceToolset,
  buildDesktopLocalPolicyToolNames,
  buildDesktopLocalTurnSurface,
  filterDesktopChromeConnectorToolNames,
  buildDesktopChromeConnectorOpenAiTools,
  stripActivityMetadataFromTool,
  buildDesktopChromeConnectorPolicyToolNames,
  buildDesktopChromeConnectorToolExecutors,
  buildDesktopServerPlatformToolExecutors,
  type DesktopServerPlatformToolContext,
  type DesktopStartAgentRunChildRunner,
  type DesktopStartAgentRunWorkspaceAuthority,
  DESKTOP_SERVER_TABLE_TOOL_NAMES,
  DESKTOP_SERVER_TABLE_TOOL_NAME_SET,
  DESKTOP_SERVER_WEB_TOOL_NAMES,
  DESKTOP_SERVER_WEB_TOOL_NAME_SET,
  DESKTOP_SERVER_START_AGENT_RUN_TOOL_NAME,
  DESKTOP_CHROME_CONNECTOR_TOOL_NAME_SET,
  BUILTIN_NOLO_AGENT_ID,
} from "./desktopAgentRuntimeToolBuilders";
import { buildDesktopRemoteSkillLayers } from "./desktopRemoteSkillLayers";
import { readDesktopAccountSettings } from "./desktopAccountSettings";

type DesktopAgentRuntimeBaseTurnInput = {
  legacyRecordSession?: DesktopLegacyRecordSession;
  env: DesktopAgentRuntimeEnv;
  store: DesktopAgentRuntimeRecordStore;
  agentRef: string;
  input: AgentRuntimeMessageContent;
  userMessages?: LocalAgentTurnInput["userMessages"];
  runtimeContext?: Record<string, any> | null;
  continueDialogId?: string;
  /**
   * Exact parent dialog dbKey from the caller (HTTP client or internal
   * startAgentRun child run). Required for dialog-record resolution: must start
   * with `dialog-` and end with `-${continueDialogId}`. Without a valid key
   * the turn runs without space/workspace context (no env re-derivation).
   */
  dialogKey?: string;
  cwd?: string;
  spaceId?: string;
  restrictShellToWorkspace?: boolean;
  /**
   * quick-chat 通用档意图提示：本轮应注入只读工作区工具。
   * 仅对三个通用档内置 agent 生效，其他 agent 忽略。
   */
  workspaceToolsHint?: boolean;
  /**
   * Request-scoped context blocks (project context, browse context…) sent by
   * the caller. Rendered as turn-scope system-prompt layers so the model sees
   * them without them ever entering `input` (i.e. the persisted user message).
   */
  contextBlocks?: string[];
  /**
   * Request-scoped authoritative agent config from the webview (IndexedDB).
   * Prefer over empty host LevelDB for logged-out local agents. Never written
   * to host store. Must not include raw apiKey/secrets (credentialRef only).
   */
  agentConfigSnapshot?: DesktopAgentRuntimeAgentConfigSnapshot | null;
  /**
   * Optional sanitized dialog history from the client when host store has no
   * messages for logged-out local dialogs.
   */
  dialogHistorySnapshot?: DesktopAgentRuntimeDialogHistorySnapshot | null;
  now?: () => number;
  createId?: () => string;
  fetchImpl?: typeof fetch;
  /**
   * Dedicated fetch seam for the memory overlay query (`POST {server}/api/memory/query`).
   * Defaults to `fetchImpl ?? fetch`. Kept separate so tests can stub the
   * memory call without consuming provider-call sequence positions in the
   * shared `fetchImpl` mock. The host itself always passes the same fetch for
   * both; this is purely a test seam.
   */
  memoryOverlayFetchImpl?: typeof fetch;
  readXPost?: typeof readXPostFunc;
  readXhsProfile?: typeof readXhsProfileFunc;
  onTextDelta?: (chunk: string) => void;
  onToolEvent?: (event: LocalAgentToolEvent) => void;
  /**
   * 桌面端 reasoning 增量透传（Task B1）。provider 收到 reasoning 增量时回调，
   * 与 onTextDelta 同模式。service 层把它转发给 runLocalAgentTurn，handler 层
   * 据此发 SSE {type:"thinking"} 事件，并在 turn 完成时把累计 reasoning 合并进
   * result.reasoning_content 以供客户端持久化为 thinkContent。
   */
  onReasoningDelta?: (chunk: string) => void;
  /**
   * F2 桌面本地执行位置回调（等价 TUI 的 onToolExecutionLocation）：本机
   * detectMachineInfo + 本 turn 的 workspace root 经
   * projectToolExecutionLocation 收敛后回调一次。宿主（handler）据此在 SSE
   * tool 事件 metadata 里投 executionLocation；字段不全时收敛为
   * {status:"unknown"}，绝不猜测。回调失败不影响 turn。
   */
  onToolExecutionLocation?: (location: ToolExecutionLocation) => void;
  /**
   * Test seam for detectMachineInfo (same shape as desktopLocalConnectorHandler).
   * Defaults to the connector machine-id file + hostname; a fault/empty identity
   * degrades the execution-location projection to {status:"unknown"}.
   */
  detectToolHostMachineInfo?: () => { machineId?: unknown; name?: unknown };
  /**
   * Runtime loop observation callback (turn-phase + compaction start/end).
   * Forwarded to runLocalAgentTurn; the handler maps these to SSE
   * `{type:"status"}` frames so the desktop UI shows validating / compacting /
   * waiting-provider before the first delta — the pre-delta no-feedback window
   * this fix targets (see executionObservation.ts turn-phase events).
   */
  onLoopEvent?: (event: LocalAgentLoopEvent) => void;
  /**
   * 执行前确认 / 输入 gate 通道（Block 3a）。handler 构造实现：把 gate 经 SSE
   * `action_gate` 事件推给 webview，等待用户决定后回填最终工具结果。service
   * 层原样透传给 runLocalAgentTurn，不做任何语义加工。
   */
  onActionGate?: (gate: LocalAgentActionGate) => Promise<AgentRuntimeToolResult | void>;
  /**
   * User stop / dialog disconnect abort. Forwarded to runLocalAgentTurn as
   * `abortSignal` so an unbounded compaction/LLM wait is cancellable — Stop
   * must reach the compaction provider call, not only the main request.
   */
  signal?: AbortSignal;
  /** Summary-provider deadline forwarded to runLocalAgentTurn (runtime default is 60s, never infinite). */
  compactionTimeoutMs?: number;
  /**
   * Internal lineage marker for child dialogs created by agent tools such as
   * startAgentRun. Not exposed through the public HTTP turn handler.
   */
  parentDialogId?: string;
  /**
   * Optional test seam for `startAgentRun` local child delegation. When omitted,
   * `runDesktopAgentRuntimeTurn` is used.
   */
  runChildDesktopTurn?: DesktopStartAgentRunChildRunner;
};

export type DesktopTextOnlyAgentRuntimeTurnInput = DesktopAgentRuntimeBaseTurnInput;

export type DesktopAgentRuntimeTurnInput = DesktopAgentRuntimeBaseTurnInput;

type DesktopAgentRuntimeLevelDbLike = {
  get(key: string): Promise<unknown>;
  put?(key: string, value: unknown): Promise<unknown>;
  del?(key: string): Promise<unknown>;
  batch(
    ops: Array<
      | { type: "put"; key: string; value: Record<string, unknown> }
      | { type: "del"; key: string }
    >,
  ): Promise<unknown>;
  iterator(options: { gte: string; lte?: string; lt?: string; reverse?: boolean; limit?: number }): AsyncIterable<[string, unknown]>;
};

type DesktopAgentRuntimeHybridRecordStoreArgs = {
  db: DesktopAgentRuntimeLevelDbLike;
  env: DesktopAgentRuntimeEnv;
  fetchImpl?: typeof fetch;
};

/**
 * Resolve the CLI entrypoint for desktop runtime tool executors.
 *
 * Uses the shared `resolveDesktopRuntimeEntrypoint()` helper which checks
 * `NOLO_DESKTOP_APP_ENTRY` first, then falls back to the CLI index path.
 */
const resolveDesktopCliEntrypoint = resolveDesktopRuntimeEntrypoint;

async function persistDesktopPendingChildDialog(args: {
  store: Pick<DesktopAgentRuntimeRecordStore, "read" | "batch">;
  userId: string;
  dialogId: string;
  agentKey: string;
  title: string;
  spaceId?: string;
  parentDialogId?: string;
  rootDialogId?: string;
  workspaceAuthority: DesktopStartAgentRunWorkspaceAuthority;
  background: boolean;
  now: number;
}) {
  const nowIso = new Date(args.now).toISOString();
  const dialogKey = `dialog-${args.userId}-${args.dialogId}`;
  const runtimeMetadata: Record<string, unknown> = {};
  if (args.workspaceAuthority.kind === "authorized") {
    runtimeMetadata.worktreePath = args.workspaceAuthority.root;
    runtimeMetadata.workspaceKind = "current";
    runtimeMetadata.workspaceAccess = "inherited";
  }
  const record: Record<string, unknown> = {
    id: args.dialogId,
    dbKey: dialogKey,
    type: "dialog",
    userId: args.userId,
    agentKeys: [args.agentKey],
    primaryAgentKey: args.agentKey,
    title: args.title.slice(0, 80),
    status: "pending",
    triggerType: "desktop-local",
    executionMode: args.background ? "background" : "foreground",
    createdAt: nowIso,
    updatedAt: nowIso,
    ...(args.spaceId ? { spaceId: args.spaceId } : {}),
    ...(args.parentDialogId ? { parentDialogId: args.parentDialogId } : {}),
    ...(args.rootDialogId ? { rootDialogId: args.rootDialogId } : {}),
    localRuntime: {
      host: "desktop",
      ...runtimeMetadata,
    },
  };
  if (!args.store.batch) {
    throw new Error("Desktop agent runtime record store cannot save pending child dialogs without batch support.");
  }
  await registerDialogOwner({
    store: { get: (key) => args.store.read(key, { remote: false }), put: (key, value) => args.store.batch!([{ type: "put", key, value }]) },
    dialogId: args.dialogId, ownerId: args.userId, spaceId: args.spaceId, source: "desktop-pending-child",
  });
  await args.store.batch([{ type: "put", key: dialogKey, value: record }]);
}

async function persistDesktopFailedChildDialog(args: {
  store: DesktopAgentRuntimeRecordStore;
  userId: string;
  dialogId: string;
  errorMessage: string;
  now: number;
}) {
  const dialogKey = `dialog-${args.userId}-${args.dialogId}`;
  const existing = await args.store.read(dialogKey, { remote: false });
  const existingRecord =
    existing && typeof existing === "object"
      ? existing as Record<string, unknown>
      : {};
  if (typeof args.store.batch !== "function") {
    throw new Error("desktop record store does not support batch writes");
  }
  await args.store.batch([{
    type: "put",
    key: dialogKey,
    value: {
      ...existingRecord,
      id: args.dialogId,
      dbKey: dialogKey,
      status: "failed",
      errorMessage: args.errorMessage,
      updatedAt: new Date(args.now).toISOString(),
      finishedAt: args.now,
    },
  }]);
}

function buildDesktopStartAgentRunToolExecutor(args: {
  env: DesktopAgentRuntimeEnv;
  store: DesktopAgentRuntimeRecordStore;
  fetchImpl: typeof fetch;
  workspaceAuthority: DesktopStartAgentRunWorkspaceAuthority;
  dialogId?: string;
  spaceId?: string;
  runtimeContext?: Record<string, any> | null;
  parentAgentRef?: string;
  deniedEnvVars?: readonly string[];
  deniedAgentPatterns?: readonly string[];
  now?: () => number;
  createId?: () => string;
  runChildDesktopTurn?: DesktopStartAgentRunChildRunner;
}): (call: AgentRuntimeToolCallInput) => Promise<AgentRuntimeToolResult> {
  const runChildDesktopTurn = args.runChildDesktopTurn ?? runDesktopAgentRuntimeTurn;
  const now = args.now ?? Date.now;
  const createId = args.createId ?? createDesktopAgentRuntimeDialogId;
  const userId = resolveDesktopAgentRuntimeUserId(args.env);

  return async (call: AgentRuntimeToolCallInput) => {
    const parsed = parseNoloWorkspaceToolArguments(call.arguments);
    const rawAgentKey = asTrimmedString(parsed.agentKey);
    const currentAgentKey = asTrimmedString(args.parentAgentRef);
    const agentKey =
      (!rawAgentKey || rawAgentKey.toLowerCase() === "self")
        ? (currentAgentKey || rawAgentKey)
        : rawAgentKey;
    const task = asTrimmedString(parsed.task);
    const runTitle = normalizeRunTitle(parsed.title);

    if (!agentKey) {
      return {
        content: JSON.stringify({ error: "startAgentRun: agentKey is required" }),
        metadata: { serverPlatformTool: true, startAgentRun: true },
      };
    }
    if (!task) {
      return {
        content: JSON.stringify({ error: "startAgentRun: task is required" }),
        metadata: { serverPlatformTool: true, startAgentRun: true },
      };
    }
    if (!runTitle) {
      return {
        content: JSON.stringify({ error: `startAgentRun: a non-empty one-line title (≤${RUN_TITLE_MAX} characters) is required` }),
        metadata: { serverPlatformTool: true, startAgentRun: true },
      };
    }
    let propagatedDesktopRedLines = mergeDeniedExecutionTargets(
      { deniedEnvVars: args.deniedEnvVars, deniedAgentPatterns: args.deniedAgentPatterns },
      getDialogRedLineTargets(args.dialogId),
      getDialogRedLineTargets(asOptionalTrimmedString(args.runtimeContext?.parentThreadId)),
      getDialogRedLineTargets(asOptionalTrimmedString(args.runtimeContext?.rootThreadId)),
      getActiveRedLineTargets(),
    );
    try {
      const targetRecord = await args.store.read(agentKey).catch(() => null);
      const callerRecord = currentAgentKey
        ? await args.store.read(currentAgentKey).catch(() => null)
        : null;
      const runtimeParentThreadId = asOptionalTrimmedString(args.runtimeContext?.parentThreadId);
      const runtimeRootThreadId = asOptionalTrimmedString(args.runtimeContext?.rootThreadId);
      const inheritedDesktopRedLines = mergeDeniedExecutionTargets(
        {
          deniedEnvVars: args.deniedEnvVars,
          deniedAgentPatterns: args.deniedAgentPatterns,
        },
        (callerRecord as any)?.runtimeToolPolicy,
        getDialogRedLineTargets(args.dialogId),
        getDialogRedLineTargets(runtimeParentThreadId),
        getDialogRedLineTargets(runtimeRootThreadId),
        getActiveRedLineTargets(),
      );
      propagatedDesktopRedLines = inheritedDesktopRedLines;
      const desktopDeniedPatterns = inheritedDesktopRedLines.deniedAgentPatterns;
      const targetStoredName =
        targetRecord && typeof (targetRecord as any).name === "string"
          ? ((targetRecord as any).name as string)
          : undefined;
      const matchedDesktopDenied =
        matchesDeniedAgentPattern(
          { agentKey, agentName: targetStoredName },
          desktopDeniedPatterns,
        ) ??
        matchesDeniedAgentPattern(
          { agentKey, agentName: asOptionalTrimmedString(parsed.agentName) },
          desktopDeniedPatterns,
        );
      if (matchedDesktopDenied) {
        return {
          content: JSON.stringify({
            error: `startAgentRun blocked by user red-line policy: target agent "${agentKey}" matches denied pattern "${matchedDesktopDenied}".`,
          }),
          metadata: { serverPlatformTool: true, startAgentRun: true },
        };
      }
      if (targetRecord && typeof targetRecord === "object") {
        assertPaidPlatformAgentApproval({
          agentKey,
          agentConfig: targetRecord as Record<string, any>,
          callerUserId: userId,
          userApprovedPlatformCredits: parsed.userApprovedPlatformCredits,
        });
      }
    } catch (error) {
      return {
        content: JSON.stringify({ error: error instanceof Error ? error.message : String(error) }),
        metadata: { serverPlatformTool: true, startAgentRun: true },
      };
    }

    // 统一派发语义：wait:true 同步（inline_result，返回 content）；wait 缺省/
    // false 异步（background_handoff，立即返回 runId，控制/诊断用 controlAgentRun）。
    const wait = parsed.wait === true;
    const background = !wait;
    // batchId 始终返回（未传时现铸一个），与 startAgentRun 工具契约一致。
    const effectiveBatchId =
      typeof parsed.batchId === "string" && parsed.batchId.trim()
        ? parsed.batchId.trim()
        : `batch-${new Date(now()).toISOString().replace(/[:.]/g, "-")}-${Math.random().toString(36).slice(2, 8)}`;
    const parentDialogId = asOptionalTrimmedString(args.dialogId);
    const parentThreadId = parentDialogId ?? asOptionalTrimmedString(args.runtimeContext?.parentThreadId);
    const rootThreadId =
      asOptionalTrimmedString(args.runtimeContext?.rootThreadId) ??
      asOptionalTrimmedString(args.runtimeContext?.parentThreadId) ??
      parentThreadId;
    const presentationIntent = background ? "background_handoff" : "inline_result";
    const threadKind = background ? "background" : "inline";

    // Desktop child context is an explicit adapter contract. Workspace authority
    // remains in cwd/restrictShellToWorkspace and is not copied as parent metadata.
    const childRuntimeContext = {
      surface: "electron-bun",
      entrypoint: "agent-tool:startAgentRun",
      threadKind,
      presentationIntent,
      ...(parentThreadId ? { parentThreadId } : {}),
      ...(rootThreadId ? { rootThreadId } : {}),
      runTitle,
      ...(args.runtimeContext?.subjectRefs ? { subjectRefs: args.runtimeContext.subjectRefs } : {}),
      // Transitive deny ceiling: blockedToolNames must flow downward so a child
      // cannot restore tools banned in the current execution chain (TASK-SPEC E2).
      ...(args.runtimeContext?.blockedToolNames?.length
        ? { blockedToolNames: args.runtimeContext.blockedToolNames }
        : {}),
    };

    if (args.workspaceAuthority.kind === "authorized") {
      const workspaceRoot = args.workspaceAuthority.root;
      const childDialogId = createId();
      rememberDialogRedLineTargets(childDialogId, propagatedDesktopRedLines);
      rememberDialogRedLineTargets(childDialogId, propagatedDesktopRedLines, userId);
      const scrubbedDesktopChildEnv =
        propagatedDesktopRedLines.deniedEnvVars.length > 0
          ? (workspaceChildEnv(
              args.env as Record<string, string | undefined>,
              undefined,
              propagatedDesktopRedLines.deniedEnvVars,
            ) as DesktopAgentRuntimeEnv)
          : args.env;
      await persistDesktopPendingChildDialog({
        store: args.store,
        userId,
        dialogId: childDialogId,
        agentKey,
        title: task,
        spaceId: args.spaceId,
        parentDialogId,
        rootDialogId: rootThreadId,
        workspaceAuthority: args.workspaceAuthority,
        background,
        now: now(),
      });
      const childInputBase: DesktopAgentRuntimeTurnInput = {
        env: scrubbedDesktopChildEnv,
        store: args.store,
        agentRef: agentKey,
        input: buildDesktopDelegatedAgentInput(task, parsed.input),
        runtimeContext: childRuntimeContext,
        spaceId: args.spaceId,
        cwd: workspaceRoot,
        restrictShellToWorkspace: true,
        continueDialogId: childDialogId,
        dialogKey: `dialog-${userId}-${childDialogId}`,
        parentDialogId,
        now,
        createId,
        fetchImpl: args.fetchImpl,
      };

      if (background) {
        // Start the child run asynchronously without awaiting; the pending
        // dialog is already persisted so callers can observe progress.
        void withActiveRedLineTargets(propagatedDesktopRedLines, () => runChildDesktopTurn(childInputBase)).catch(async (error) => {
          const errorMessage = toErrorMessage(error);
          try {
            await persistDesktopFailedChildDialog({
              store: args.store,
              userId,
              dialogId: childDialogId,
              errorMessage,
              now: now(),
            });
          } catch (persistError) {
            console.warn("[desktop-runtime] failed to persist background child failure:", persistError);
          }
          console.warn("[desktop-runtime] background child run failed:", errorMessage);
        });

        return {
          content: JSON.stringify({
            success: true,
            status: "pending",
            agentKey,
            childDialogId,
            runId: childDialogId,
            batchId: effectiveBatchId,
            ...(parentDialogId ? { parentDialogId } : {}),
          }),
          metadata: { startAgentRun: true, background: true, localRuntime: true },
        };
      }

      try {
        const childResult = await withActiveRedLineTargets(propagatedDesktopRedLines, () => runChildDesktopTurn(childInputBase));
        return {
          content: JSON.stringify({
            success: true,
            agentKey,
            dialogId: childDialogId,
            runId: childDialogId,
            batchId: effectiveBatchId,
            model: childResult.model ?? null,
            provider: childResult.provider ?? null,
            content: childResult.content ?? "",
            usage: childResult.usage ?? null,
            finish_reason: childResult.finish_reason ?? null,
          }),
          metadata: { startAgentRun: true, background: false, localRuntime: true },
        };
      } catch (error) {
        const errorMessage = toErrorMessage(error);
        try {
          await persistDesktopFailedChildDialog({
            store: args.store,
            userId,
            dialogId: childDialogId,
            errorMessage,
            now: now(),
          });
        } catch (persistError) {
          console.warn("[desktop-runtime] failed to persist foreground child failure:", persistError);
        }
        return {
          content: JSON.stringify({
            success: false,
            agentKey,
            dialogId: childDialogId,
            runId: childDialogId,
            batchId: effectiveBatchId,
            error: errorMessage,
          }),
          metadata: { startAgentRun: true, background: false, localRuntime: true, error: true },
        };
      }
    }

    // No authorized workspace: retain the existing server bridge path.
    const serverUrl = resolveDesktopAgentRuntimeServerUrl(args.env);
    const authToken = resolveDesktopAgentRuntimeAuthToken(args.env);
    if (!serverUrl) {
      return {
        content: JSON.stringify({ error: "startAgentRun: NOLO_SERVER or BASE_URL is required" }),
        metadata: { serverPlatformTool: true, startAgentRun: true },
      };
    }
    if (!authToken) {
      return {
        content: JSON.stringify({ error: "startAgentRun: AUTH_TOKEN is required" }),
        metadata: { serverPlatformTool: true, startAgentRun: true },
      };
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${authToken}`,
    };
    const parentAgentKey = asOptionalTrimmedString(args.parentAgentRef);
    if (parentAgentKey) {
      headers["X-Nolo-Agent-Key"] = parentAgentKey;
    }

    const requestBody: Record<string, unknown> = {
      agentKey,
      userInput: buildDesktopDelegatedAgentInput(task, parsed.input),
      stream: false,
      ...(args.spaceId ? { spaceId: args.spaceId } : {}),
      runtimeContext: childRuntimeContext,
    };
    if (background) {
      requestBody.background = true;
      if (parentDialogId) requestBody.parentDialogId = parentDialogId;
    }

    const response = await args.fetchImpl(`${serverUrl}/api/agent/run`, {
      method: "POST",
      headers,
      body: JSON.stringify(requestBody),
    });
    const responseText = await response.text().catch(() => "");
    if (!response.ok) {
      return {
        content: JSON.stringify({
          error: `startAgentRun: HTTP ${response.status}`,
          detail: responseText.slice(0, 500),
        }),
        metadata: { serverPlatformTool: true, startAgentRun: true, httpStatus: response.status },
      };
    }

    let payload: any = null;
    try {
      payload = responseText ? JSON.parse(responseText) : null;
    } catch {
      payload = { content: responseText };
    }

    if (background) {
      const childDialogId = asOptionalTrimmedString(payload?.dialogId) ?? "";
      return {
        content: JSON.stringify({
          success: true,
          status: payload?.status ?? "pending",
          agentKey,
          childDialogId: childDialogId || null,
          runId: childDialogId || null,
          batchId: effectiveBatchId,
          ...(parentDialogId ? { parentDialogId } : {}),
        }),
        metadata: { serverPlatformTool: true, startAgentRun: true, background: true },
      };
    }

    return {
      content: JSON.stringify({
        success: true,
        agentKey,
        dialogId: payload?.dialogId ?? null,
        runId: payload?.dialogId ?? null,
        batchId: effectiveBatchId,
        model: payload?.model ?? null,
        provider: payload?.provider ?? null,
        content: typeof payload?.content === "string" ? payload.content : "",
        usage: payload?.usage ?? null,
        finish_reason: payload?.finish_reason ?? null,
        artifacts: payload?.artifacts ?? null,
      }),
      metadata: { serverPlatformTool: true, startAgentRun: true, background: false },
    };
  };
}

function buildDesktopLocalToolExecutors(args: {
  planningCaller?: PlanningCaller;
  toolNames?: string[];
  env: DesktopAgentRuntimeEnv;
  store: DesktopAgentRuntimeRecordStore;
  workspaceRoot: string;
  workspaceAuthority: DesktopStartAgentRunWorkspaceAuthority;
  fetchImpl: typeof fetch;
  readXPost?: typeof readXPostFunc;
  readXhsProfile?: typeof readXhsProfileFunc;
  commandTimeoutMs?: number;
  commandOutputLimit?: number;
  deniedEnvVars?: readonly string[];
  deniedAgentPatterns?: readonly string[];
  restrictShellToWorkspace?: boolean;
  dialogId?: string;
  spaceId?: string;
  runtimeContext?: Record<string, any> | null;
  parentAgentRef?: string;
  now?: () => number;
  createId?: () => string;
  runChildDesktopTurn?: DesktopStartAgentRunChildRunner;
}) {
  const allowedNames = args.toolNames ? new Set(args.toolNames) : null;
  // 本地工作区执行器恒注册、不参与 toolNames 过滤：executeLocalToolWithPolicy
  // 是分发前的唯一闸门（policy 不允许的调用根本到不了 executor）。若按
  // requestedToolNames 过滤工作区执行器，policy 层（非 declared-only 时放行
  // 全部 SHELL_TOOL_NAMES）会比 executor 层宽，模型凭先验调用时就会出现
  // 「allowed by policy but no local executor is registered」的空转错误。
  const workspaceExecutors = createLocalWorkspaceToolExecutors({
    workspaceRoot: args.workspaceRoot,
    commandTimeoutMs: args.commandTimeoutMs,
    commandOutputLimit: args.commandOutputLimit,
    ...(args.deniedEnvVars && args.deniedEnvVars.length > 0
      ? { deniedEnvVars: [...args.deniedEnvVars] }
      : {}),
    restrictShellToWorkspace: args.restrictShellToWorkspace,
  });
  const executors = {
    ...workspaceExecutors,
    ...buildDesktopChromeConnectorToolExecutors(),
    ...buildDesktopServerPlatformToolExecutors({
      env: args.env,
      fetchImpl: args.fetchImpl,
      dialogId: args.dialogId,
      spaceId: args.spaceId,
      runtimeContext: args.runtimeContext,
      parentAgentRef: args.parentAgentRef,
    }),
    ...buildDesktopNoloWorkspaceToolExecutors({
      planningCaller: args.planningCaller,
      env: args.env,
      store: args.store,
    }),
    // loadSkill is a local-fs tool (resolves SKILL.md from the agent's bound
    // workspace), wired here with the workspace root rather than inside the
    // CLI-bridge executor map. REV-001：登录态下再挂真实的 Space / Personal
    // 远端层（未登录/离线静默降级为本地 Project + Builtin）。
    loadSkill: buildLoadSkillExecutor({
      cwd: args.workspaceRoot,
      remoteSkillLayers: buildDesktopRemoteSkillLayers({
        env: args.env,
        fetchImpl: args.fetchImpl,
        spaceId: args.spaceId,
      }),
    }),
    [DESKTOP_SERVER_START_AGENT_RUN_TOOL_NAME]: buildDesktopStartAgentRunToolExecutor({
      env: args.env,
      store: args.store,
      fetchImpl: args.fetchImpl,
      workspaceAuthority: args.workspaceAuthority,
      dialogId: args.dialogId,
      spaceId: args.spaceId,
      runtimeContext: args.runtimeContext,
      parentAgentRef: args.parentAgentRef,
      ...(args.deniedEnvVars && args.deniedEnvVars.length > 0
        ? { deniedEnvVars: [...args.deniedEnvVars] }
        : {}),
      ...(args.deniedAgentPatterns && args.deniedAgentPatterns.length > 0
        ? { deniedAgentPatterns: [...args.deniedAgentPatterns] }
        : {}),
      now: args.now,
      createId: args.createId,
      runChildDesktopTurn: args.runChildDesktopTurn,
    }),
    // 数据源工具的执行器同样走桌面端闸门（fail-closed）：工具面已被过滤，
    // 这里让 executor map 里也不存在这些键，防止经 executeTool 直接点名调用。
    ...buildExternalToolExecutors({
      toolNames: filterExternalToolNamesForDesktop(args.toolNames ?? []),
      authenticatedBillingContext: {
        onPreflight: async (toolName) => {
          if (!process.env.SERPAPI_API_KEY) {
            throw new Error("Local environment missing SERPAPI_API_KEY for paid external tool.");
          }
        },
        onCharge: async (toolName) => {
          // Self-hosted key means user pays the provider directly, no Nolo ledger charge needed.
        }
      }
    }),
    read_x_post: async (call: any) => {
      const parsedArgs = (() => {
        try { return JSON.parse(call.arguments || "{}"); } catch { return {}; }
      })();
      const result = await (args.readXPost ?? readXPostFunc)(parsedArgs, undefined);
      return {
        content: JSON.stringify(result.rawData),
        metadata: {
          xPostDesktopBridge: true,
          displayData: result.displayData,
        },
      };
    },
    read_xhs_profile: async (call: any) => {
      const parsedArgs = (() => {
        try { return JSON.parse(call.arguments || "{}"); } catch { return {}; }
      })();
      const result = await (args.readXhsProfile ?? readXhsProfileFunc)(parsedArgs, undefined);
      return {
        content: JSON.stringify(result.rawData),
        metadata: {
          xhsDesktopBridge: true,
          displayData: result.displayData,
        },
      };
    },
    // secret-request：抬 kind:"input" gate，宿主面板回填后经 toolCallTransaction
    // 走 onActionGate 通道（Block 3a）。仅在声明了 secret-request 的请求里被
    // allowedNames 过滤保留；未声明时工具面/策略都不放行，模型到不了这里。
    "secret-request": async (call: any) => {
      const parsedArgs = (() => {
        try { return JSON.parse(call.arguments || "{}"); } catch { return {}; }
      })();
      return secretRequestFunc(parsedArgs);
    },
  };
  return allowedNames
    ? {
        ...workspaceExecutors,
        ...Object.fromEntries(
          Object.entries(executors).filter(
            ([name]) => allowedNames.has(name) && !(name in workspaceExecutors),
          ),
        ),
      }
    : executors;
}

export const buildDesktopChromeConnectorOpenAiToolsForTest = buildDesktopChromeConnectorOpenAiTools;
export const buildDesktopChromeConnectorPolicyToolNamesForTest = buildDesktopChromeConnectorPolicyToolNames;
export const buildDesktopChromeConnectorToolExecutorsForTest = buildDesktopChromeConnectorToolExecutors;

function buildDesktopNoloWorkspaceToolExecutors(args: {
  planningCaller?: PlanningCaller;
  env: DesktopAgentRuntimeEnv;
  cliEntrypoint?: string;
  store?: DesktopAgentRuntimeRecordStore;
}) {
  return buildNoloWorkspaceCliToolExecutors({
    cliEntrypoint: args.cliEntrypoint ?? resolveDesktopCliEntrypoint(),
    env: args.env,
    metadataKind: "noloWorkspaceTool",
    planningCaller: args.planningCaller,
    store: args.store,
  }) as Record<string, (call: AgentRuntimeToolCallInput) => Promise<AgentRuntimeToolResult>>;
}

function isDesktopAgentRuntimeRecordNotFound(error: unknown) {
  const text = `${(error as any)?.code ?? ""} ${(error as any)?.notFound ?? ""} ${(error as any)?.message ?? error}`;
  return /LEVEL_NOT_FOUND|NotFound|not found/i.test(text);
}

export function createDesktopAgentRuntimeRecordStoreFromDb(
  db: DesktopAgentRuntimeLevelDbLike
): DesktopAgentRuntimeRecordStore {
  return {
    read: async (key) => {
      try {
        return await db.get(key);
      } catch (error) {
        if (isDesktopAgentRuntimeRecordNotFound(error)) return null;
        throw error;
      }
    },
    batch: (ops) => db.batch(ops),
    iterator: (options) => db.iterator(options),
  };
}

export function createDesktopAgentRuntimeHybridRecordStoreFromDb(
  args: DesktopAgentRuntimeHybridRecordStoreArgs
): DesktopAgentRuntimeRecordStore {
  const defaultServer = resolveDesktopAgentRuntimeServerUrl(args.env);
  return createHybridRecordStore({
    db: {
      get: args.db.get.bind(args.db),
      put: async (key, value) => {
        if (!args.db.put) {
          await args.db.batch([
            { type: "put", key, value: value as Record<string, unknown> },
          ]);
          return;
        }
        await args.db.put.call(args.db, key, value);
      },
      del: async (key: string) => {
        if (typeof args.db.del === "function") {
          await args.db.del(key);
          return;
        }
        await args.db.batch([{ type: "del", key }]);
      },
      batch: async (ops) =>
        args.db.batch(
          ops.map((op) => ({
            type: "put" as const,
            key: op.key,
            value: op.value as Record<string, unknown>,
          })),
        ),
      iterator: args.db.iterator.bind(args.db),
    },
    defaultServer,
    authToken: resolveDesktopAgentRuntimeAuthToken(args.env),
    fetchImpl: args.fetchImpl,
    requestTimeoutMs: DESKTOP_REMOTE_REQUEST_TIMEOUT_MS,
  });
}

async function rejectDesktopTextOnlyAgentRuntimeToolCall(
  call: AgentRuntimeToolCallInput
): Promise<AgentRuntimeToolResult> {
  throw new Error(`Desktop text-only agent runtime cannot execute tool calls: ${call.name}`);
}

// AGENTS.md 读取已收敛到 agent-runtime/agentsMd 的 readAgentsMdLayerFromDisk
//（TUI / CLI / desktop 三 host 共享同一实现，预算内全文、超预算降级，保留 CLAUDE.md 回退）。


async function resolveDesktopTextOnlyAgentRuntimeProvider(args: {
  legacyRecordSession?: DesktopLegacyRecordSession;
  env: DesktopAgentRuntimeEnv;
  agentConfig: AgentRuntimeAgentConfig;
  fetchImpl?: typeof fetch;
  requestTimeoutMs?: number;
}): Promise<AgentRuntimeProvider> {
  return resolveDesktopConfiguredProvider({
    env: args.env,
    legacyRecordSession: args.legacyRecordSession,
    agentConfig: args.agentConfig,
    fetchImpl: args.fetchImpl,
    ...(args.requestTimeoutMs ? { requestTimeoutMs: args.requestTimeoutMs } : {}),
  });
}

function createDesktopTextOnlyAgentRuntimeActions(args: {
  legacyRecordSession?: DesktopLegacyRecordSession;
  env: DesktopAgentRuntimeEnv;
  store: DesktopAgentRuntimeRecordStore;
  now: () => number;
  createId: () => string;
  fetchImpl?: typeof fetch;
}): DesktopAgentRuntimeActions {
  return createDesktopAgentRuntimeRecordStoreActions({
    env: args.env,
    store: args.store,
    now: args.now,
    createId: args.createId,
    resolveProvider: async (agentConfig, options) => ({ ...(await resolveDesktopTextOnlyAgentRuntimeProvider({
      env: args.env,
      legacyRecordSession: args.legacyRecordSession,
      // text-only provider 本身不带工具，这里只需应用 prompt 覆盖（摘要不带
      // agent 人设）；覆盖只作用于本次解析副本。
      agentConfig: options?.prompt !== undefined
        ? { ...agentConfig, prompt: options.prompt }
        : agentConfig,
      fetchImpl: args.fetchImpl,
      requestTimeoutMs: DESKTOP_REMOTE_REQUEST_TIMEOUT_MS,
    })), ...(options?.textOnly ? { textOnly: true as const } : {}) }),
    executeTool: rejectDesktopTextOnlyAgentRuntimeToolCall,
  });
}

/**
 * 桌面端能力包解析：共享 resolveEffectiveEnabledPacks，本端只声明差异。
 *
 * - ALWAYS_ON_PACK_IDS（long-term-memory / skills）由共享层
 *   幂等补齐，三端一致；关闭通道走 disabledTools。
 * - code 走 hostPacks 且由 workspaceAuthorized 门控：桌面端的代码能力依赖已授权的
 *   绑定文件夹，没授权就补不出可执行的工具。与 CLI 的 emptyFallbackPacks 语义不同
 *   （CLI 无 workspace 授权概念）。
 * - agent-orchestration 在桌面端**有意不默认挂载**：desktop runtime 已有
 *   startAgentRun 执行器（buildDesktopStartAgentRunToolExecutor，挂载于
 *   buildDesktopLocalToolExecutors），但 controlAgentRun 执行器尚未落地
 *   （CLI/web 的默认挂载由共享层 addDefaultSystemCapabilityTools 在工具面
 *   解析处完成）。挂上无法执行的工具只会产生坏调用；待 controlAgentRun
 *   执行器落地后再纳入默认挂载。
 *
 * 纯函数，单独可测。
 */
export function resolveDesktopEffectiveEnabledPacks(args: {
  enabledPacks?: string[] | null;
  /** 新三态字段；存在时以它为准，缺失则回落 enabledPacks。 */
  skills?: Record<string, unknown> | null;
  workspaceAuthorized: boolean;
}): string[] {
  return resolveEffectiveEnabledPacks({
    enabledPacks: resolveAgentRequiredPackIds(args),
    hostPacks: args.workspaceAuthorized ? ["code"] : [],
  });
}

export function createDesktopAgentRuntimeActions(args: {
  legacyRecordSession?: DesktopLegacyRecordSession;
  env: DesktopAgentRuntimeEnv;
  store: DesktopAgentRuntimeRecordStore;
  now: () => number;
  createId: () => string;
  fetchImpl?: typeof fetch;
  cwd?: string;
  /** Whether the runtime has an explicit workspace root. */
  authorizedWorkspace?: boolean;
  input?: AgentRuntimeMessageContent;
  readXPost?: typeof readXPostFunc;
  readXhsProfile?: typeof readXhsProfileFunc;
  restrictShellToWorkspace?: boolean;
  workspaceToolsHint?: boolean;
  /** Parent turn dialog id (continueDialogId) for web/startAgentRun bridges. */
  dialogId?: string;
  /** Parent dialog spaceId (resolved once even when cwd is explicit). */
  spaceId?: string;
  runtimeContext?: Record<string, any> | null;
  parentAgentRef?: string;
  runChildDesktopTurn?: DesktopStartAgentRunChildRunner;
  /** 凭据解析注入（与 CLI adapter 同构）：生产用默认值，测试可注入 mock。 */
  apiKeyRefResolver?: ApiKeyRefResolver;
  oauthTokenStore?: OAuthTokenStore;
}): DesktopAgentRuntimeActions {
  let activeAgentToolNames: string[] = [];
  const desktopLoadedColdTools = new Set<string>();
  let activeDesktopExposedTools: readonly unknown[] = [];
  let activeEnv = args.env;
  const workspaceRoot = args.cwd ? resolvePath(args.cwd) : process.cwd();
  const fetchImpl = args.fetchImpl ?? fetch;
  const workspaceAuthority: DesktopStartAgentRunWorkspaceAuthority = args.authorizedWorkspace && args.cwd
    ? { kind: "authorized", root: workspaceRoot }
    : { kind: "none" };
  const platformToolContext = {
    dialogId: args.dialogId,
    spaceId: args.spaceId,
    runtimeContext: args.runtimeContext,
    parentAgentRef: args.parentAgentRef,
  };
  let executors = buildDesktopLocalToolExecutors({
    env: activeEnv,
    store: args.store,
    workspaceRoot,
    workspaceAuthority,
    fetchImpl,
    readXPost: args.readXPost,
    readXhsProfile: args.readXhsProfile,
    restrictShellToWorkspace: args.restrictShellToWorkspace,
    ...platformToolContext,
    now: args.now,
    createId: args.createId,
    runChildDesktopTurn: args.runChildDesktopTurn,
  });
  return createDesktopAgentRuntimeRecordStoreActions({
    env: args.env,
    store: args.store,
    now: args.now,
    createId: args.createId,
    getWorkspaceRoot: () => workspaceRoot,
    getWorkspaceAuthorized: () => workspaceAuthority.kind === "authorized",
    resolveProvider: async (agentConfig, options) => {
      const resolvedSurface = await resolveDesktopTurnEffectiveToolNames({
        agentConfig,
        env: args.env,
        store: args.store,
        input: args.input,
        workspaceAuthorized: workspaceAuthority.kind === "authorized",
        workspaceToolsHint: args.workspaceToolsHint === true,
        runtimeContext: args.runtimeContext,
      });
      const currentRunPolicy = resolvedSurface.currentRunPolicy;
      activeEnv = resolvedSurface.activeEnv;
      let requestedToolNames = resolvedSurface.requestedToolNames;
      let useDeclaredToolNamesOnly = resolvedSurface.useDeclaredToolNamesOnly;

      // Provider 解析覆盖（AgentRuntimeProviderResolveOptions）：摘要这类纯文本
      // 补全请求空工具面时，在这里收口——上面的默认工具面扩展（默认本机/联网
      // 工具、能力包、disabledTools、runtimeContext 约束）全部跑完之后直接覆盖，
      // 避免任何一道下游加工把工具补回来。
      //
      // `useDeclaredToolNamesOnly` 必须置 **true**（不是复位成 false）：它为 false
      // 时 buildDesktopLocalWorkspaceToolset 会走历史默认扩展，把刚清空的工作区
      // 工具又加回来——这正是「覆盖写了但请求里仍有工具」的成因。
      if (options?.textOnly || options?.toolNames !== undefined) {
        requestedToolNames = options?.textOnly ? [] : options!.toolNames!;
        useDeclaredToolNamesOnly = true;
      }

      const executionLimits = resolveLocalWorkspaceExecutorOptionsFromPolicy(currentRunPolicy);
      // 请求级执行状态：摘要等纯文本补全的覆盖解析（toolNames: []）只作用于
      // 本次请求，不能更新主循环共享的 activeAgentToolNames / executors——
      // 否则轮内压缩后主循环的工具调用会被 localToolPolicy 以「outside the
      // final run tool surface」拒绝（实测：普通解析后 execShell 成功，摘要
      // 解析后再调用同一工具即失败）。
      const requestActiveToolNames =
        options?.textOnly || options?.toolNames !== undefined
          ? buildDesktopLocalPolicyToolNames({
              toolNames: requestedToolNames,
              env: activeEnv,
              useDeclaredToolNamesOnly: true,
            })
          : resolvedSurface.policyToolNames;
      const planningCaller: PlanningCaller = {
        agentKey: agentConfig.key ?? args.parentAgentRef,
        effectiveModel: agentConfig.model,
        runKind: args.env.NOLO_AGENT_RUN_CHILD === "1" || (agentConfig as any)?.toolSurface?.runKind === "subtask" || Boolean(args.runtimeContext?.parentThreadId)
          ? "subtask" : "interactive",
      };
      const requestExecutors = buildDesktopLocalToolExecutors({
        planningCaller,
        toolNames: requestedToolNames,
        env: activeEnv,
        store: args.store,
        workspaceRoot,
        workspaceAuthority,
        fetchImpl,
        readXPost: args.readXPost,
        readXhsProfile: args.readXhsProfile,
        restrictShellToWorkspace: args.restrictShellToWorkspace,
        ...platformToolContext,
        ...executionLimits,
        now: args.now,
        createId: args.createId,
        runChildDesktopTurn: args.runChildDesktopTurn,
      });
      // 普通解析：更新共享执行状态，供主循环后续工具调用与 actions.executeTool
      // 使用；覆盖解析：保持共享状态逐字不变（主轮配置不被改动）。
      if (!options?.textOnly && options?.toolNames === undefined) {
        activeAgentToolNames = requestActiveToolNames;
        executors = requestExecutors;
      }
      // prompt 覆盖只作用于本次解析副本（摘要不带 agent 人设）；工具面推导与
      // 执行器装配用请求级状态，主轮配置不被改动。
      const resolvedAgentConfig = options?.prompt !== undefined
        ? { ...agentConfig, prompt: options.prompt }
        : agentConfig;
      const desktopTools = buildDesktopOpenAiTools({
        toolNames: requestedToolNames,
        env: activeEnv,
        useDeclaredToolNamesOnly,
      });
      if (!options?.textOnly) {
        if (options?.toolNames !== undefined) {
          const prevNames = new Set(activeDesktopExposedTools.map(getOpenAiToolName).filter(Boolean));
          for (const t of desktopTools) {
            const n = getOpenAiToolName(t);
            if (n && !prevNames.has(n) && !isHotEagerTool(n) && n !== "readPastedText") {
              desktopLoadedColdTools.add(n);
            }
          }
        }
        activeDesktopExposedTools = desktopTools;
      }
      const resolvedProvider = await resolveDesktopConfiguredProvider({
        env: args.env,
        legacyRecordSession: args.legacyRecordSession,
        agentConfig: resolvedAgentConfig,
        fetchImpl: args.fetchImpl,
        requestTimeoutMs: DESKTOP_REMOTE_REQUEST_TIMEOUT_MS,
        ...(args.apiKeyRefResolver ? { apiKeyRefResolver: args.apiKeyRefResolver } : {}),
        ...(args.oauthTokenStore ? { oauthTokenStore: args.oauthTokenStore } : {}),
        tools: desktopTools,
        ...(!options?.textOnly ? { loadedColdTools: desktopLoadedColdTools } : {}),
        // Cursor drives its own inline exec loop, so hand it the same tool
        // executor the host adapter uses. Other providers ignore this field.
        ...(options?.textOnly ? {} : { executeTool: (call: AgentRuntimeToolCallInput) => executeLocalToolWithPolicy({
          blockDestructiveWithoutConfirmation: true,
          env: activeEnv,
          agentToolNames: requestActiveToolNames,
          runToolNames: requestActiveToolNames,
          call,
          executors,
          // 分发前参数闸门：只覆盖 agent-runtime 工具族（workspace + nolo
          // workspace）；registry 工具有各自的前置 guard 语义，不在此拦截。
          toolParametersIndex: getAgentRuntimeToolParametersIndex(),
        }) }),
      });
      planningCaller.effectiveModel = resolvedProvider.model;
      return options?.textOnly ? { ...resolvedProvider, textOnly: true as const } : resolvedProvider;
    },
    onWorkingHistoryReplaced: () => {
      (executors.readFile as typeof executors.readFile & { resetReadLedger?: () => void } | undefined)?.resetReadLedger?.();
    },
    executeTool: async (call) => {
      if (call.name === DYNAMIC_DISCOVER_TOOLS_NAME) {
        const coldNames = activeDesktopExposedTools
          .map(getOpenAiToolName)
          .filter((n) => n && !isHotEagerTool(n) && n !== "readPastedText");
        const res = executeDynamicDiscoverTools(
          call.arguments,
          coldNames,
          desktopLoadedColdTools,
          extractColdCatalogDescriptions(activeDesktopExposedTools),
        );
        return { content: JSON.stringify(res) };
      }
      return executeLocalToolWithPolicy({
      // 用户面前的运行时：确认通道没接上不等于用户默许破坏性命令。
      blockDestructiveWithoutConfirmation: true,
      env: activeEnv,
      agentToolNames: activeAgentToolNames,
      runToolNames: activeAgentToolNames,
      call,
      executors,
      // 分发前参数闸门：只覆盖 agent-runtime 工具族（见上处注释）。
      toolParametersIndex: getAgentRuntimeToolParametersIndex(),
    });
    },
  });
}

function wrapDesktopActionsWithRequestSnapshots(
  base: DesktopAgentRuntimeActions,
  input: DesktopAgentRuntimeBaseTurnInput,
): DesktopAgentRuntimeActions {
  if (!input.agentConfigSnapshot && !input.dialogHistorySnapshot) {
    return base;
  }
  return createDesktopAgentRuntimeRequestScopedActions({
    base,
    env: input.env,
    store: input.store,
    turnAgentRef: input.agentRef,
    agentConfigSnapshot: input.agentConfigSnapshot,
    dialogHistorySnapshot: input.dialogHistorySnapshot,
    createId: input.createId ?? createDesktopAgentRuntimeDialogId,
  });
}

export const DESKTOP_IDLE_HEAP_RELEASE_DELAY_MS = IDLE_HEAP_RELEASE_DELAY_MS;

const defaultDesktopIdleHeapReleaser: IdleHeapReleaser = createIdleHeapReleaser({
  delayMs: DESKTOP_IDLE_HEAP_RELEASE_DELAY_MS,
  disableEnvVar: "NOLO_DESKTOP_IDLE_HEAP_RELEASE",
});

let desktopIdleHeapReleaser: IdleHeapReleaser = defaultDesktopIdleHeapReleaser;
let activeDesktopTurns = 0;

export function setDesktopIdleHeapReleaserForTests(
  releaser: IdleHeapReleaser | null,
): void {
  desktopIdleHeapReleaser.cancel();
  activeDesktopTurns = 0;
  desktopIdleHeapReleaser = releaser ?? defaultDesktopIdleHeapReleaser;
}

export function getActiveDesktopTurnCountForTests(): number {
  return activeDesktopTurns;
}

function isDesktopIdleHeapReleaseDisabled(
  env?: DesktopAgentRuntimeEnv,
): boolean {
  return (
    env?.NOLO_DESKTOP_IDLE_HEAP_RELEASE === "0" ||
    process.env.NOLO_DESKTOP_IDLE_HEAP_RELEASE === "0"
  );
}

function enterDesktopTurn(): void {
  activeDesktopTurns += 1;
  desktopIdleHeapReleaser.cancel();
}

function exitDesktopTurn(env?: DesktopAgentRuntimeEnv): void {
  activeDesktopTurns = Math.max(0, activeDesktopTurns - 1);
  if (activeDesktopTurns === 0 && !isDesktopIdleHeapReleaseDisabled(env)) {
    desktopIdleHeapReleaser.schedule();
  }
}


const DESKTOP_WORKSPACE_FILE_TOOL_SET = new Set([
  "readFile",
  "writeFile",
  "editFile",
  "globFiles",
  "searchFiles",
]);

function resolveDesktopAuthenticatedActorId(env: DesktopAgentRuntimeEnv): string | null {
  return resolveAuthenticatedLocalActorId(env);
}

function isDesktopBackgroundTurn(runtimeContext?: DesktopAgentRuntimeTurnInput["runtimeContext"]): boolean {
  const ctx = runtimeContext as { threadKind?: unknown; presentationIntent?: unknown } | undefined;
  return ctx?.threadKind === "background" || ctx?.presentationIntent === "background_handoff";
}

async function resolveDesktopTurnEffectiveToolNames(args: {
  agentConfig: AgentRuntimeAgentConfig;
  env: DesktopAgentRuntimeEnv;
  store: DesktopAgentRuntimeRecordStore;
  input?: AgentRuntimeMessageContent;
  workspaceAuthorized: boolean;
  workspaceToolsHint: boolean;
  runtimeContext?: DesktopAgentRuntimeTurnInput["runtimeContext"];
}): Promise<{
  requestedToolNames: string[];
  useDeclaredToolNamesOnly: boolean;
  policyToolNames: string[];
  activeEnv: DesktopAgentRuntimeEnv;
  currentRunPolicy: ReturnType<typeof resolveCurrentRunRuntimeToolPolicy>;
  shellEnabled: boolean;
}> {
  const currentRunPolicy = resolveCurrentRunRuntimeToolPolicy(args.agentConfig);
  const activeEnv = resolveLocalRuntimeEnvFromPolicy(args.env, currentRunPolicy);
  const isDefaultAgent = isQuickChatDefaultAgent(args.agentConfig);
  const effectiveEnabledPacks = resolveDesktopEffectiveEnabledPacks({
    enabledPacks: (args.agentConfig as any)?.enabledPacks,
    skills: (args.agentConfig as any)?.skills,
    workspaceAuthorized: args.workspaceAuthorized,
  });
  const resolvedDeclaredToolNames = narrowDesktopNoloToolsForTurn({
    agentConfig: args.agentConfig,
    toolNames: addDesktopDefaultLocalTools(
      addDesktopDefaultWebTools(
        expandEnabledPacks(
          effectiveEnabledPacks,
          resolveRequestedRuntimeToolNames({ agentConfig: args.agentConfig }),
        ),
        { skip: isDefaultAgent },
      ),
      { skip: isDefaultAgent },
    ),
    input: args.input,
  });
  let requestedToolNames: string[];
  let useDeclaredToolNamesOnly = false;
  if (isDefaultAgent) {
    if (args.workspaceToolsHint) {
      requestedToolNames = [
        ...CODE_PLANNER_COMPILED_EFFECTIVE_TOOLS,
        ...expandEnabledPacks(CODE_PLANNER_WEB_CAPABILITY_PACK_IDS),
      ];
      useDeclaredToolNamesOnly = true;
    } else {
      requestedToolNames = [...DESKTOP_DEFAULT_LOCAL_TOOL_NAMES];
      useDeclaredToolNamesOnly = true;
    }
  } else {
    requestedToolNames = addDefaultLightWebToolsForConfiguredAgents(
      resolvedDeclaredToolNames,
      args.agentConfig,
    );
  }
  requestedToolNames = [...new Set([...requestedToolNames, ...FORCED_TOOLS])];
  const desktopStrippedInteractionTools = new Set(["ask_user"]);
  requestedToolNames = requestedToolNames.filter(
    (name) => !desktopStrippedInteractionTools.has(name),
  );
  try {
    const userId = resolveDesktopAgentRuntimeUserId(args.env);
    const settingsRecord = await readDesktopAccountSettings({
      store: args.store,
      userId,
    });
    const systemBuiltinSkills = settingsRecord
      ? (settingsRecord as any).systemBuiltinSkills ?? null
      : null;
    requestedToolNames = applySystemBuiltinSkillFilter(
      requestedToolNames,
      systemBuiltinSkills,
    );
  } catch {
    // Best-effort settings read; default all enabled on failure.
  }
  requestedToolNames = applyDisabledTools(
    requestedToolNames,
    (args.agentConfig as any)?.disabledTools ?? (args.agentConfig.rawRecord as any)?.disabledTools,
  );
  requestedToolNames = applyToolSurfaceConstraints(
    {
      explicitToolNames: requestedToolNames,
      injectedToolNames: [],
      finalToolNames: requestedToolNames,
    },
    {
      allowedToolNames: Array.isArray(args.runtimeContext?.allowedToolNames)
        ? args.runtimeContext.allowedToolNames
        : undefined,
      blockedToolNames: args.runtimeContext?.blockedToolNames,
    },
  ).finalToolNames;
  const policyToolNames = buildDesktopLocalPolicyToolNames({
    toolNames: requestedToolNames,
    env: activeEnv,
    useDeclaredToolNamesOnly:
      useDeclaredToolNamesOnly ||
      args.runtimeContext?.allowedToolNames !== undefined ||
      args.runtimeContext?.blockedToolNames !== undefined,
  });
  const shellEnabled = currentRunPolicy?.shell?.enabled !== false;
  return {
    requestedToolNames,
    useDeclaredToolNamesOnly,
    policyToolNames,
    activeEnv,
    currentRunPolicy,
    shellEnabled,
  };
}

export async function runDesktopTextOnlyAgentRuntimeTurn(
  input: DesktopTextOnlyAgentRuntimeTurnInput
): Promise<LocalAgentTurnResult> {
  enterDesktopTurn();
  try {
    const baseActions = createDesktopTextOnlyAgentRuntimeActions({
      env: input.env,
      legacyRecordSession: input.legacyRecordSession,
      store: input.store,
      now: input.now ?? Date.now,
      createId: input.createId ?? createDesktopAgentRuntimeDialogId,
      fetchImpl: input.fetchImpl,
    });
    const actions = wrapDesktopActionsWithRequestSnapshots(baseActions, input);
    const adapter = createDesktopAgentRuntimeAdapter({
      env: input.env,
      actions,
    });

    return await runLocalAgentTurn({
      adapter,
      agentRef: input.agentRef,
      input: input.input,
      userMessages: input.userMessages,
      runtimeContext: input.runtimeContext,
      continueDialogId: input.continueDialogId,
      resolveLocalTurnSurface: ({ agentConfig, allowedToolNames, blockedToolNames, disabledToolNames }) =>
        buildDesktopLocalTurnSurface({
          grantId: asOptionalTrimmedString(input.continueDialogId) || agentConfig.key,
          agentKey: agentConfig.key,
          actorId: resolveDesktopAuthenticatedActorId(input.env),
          isSubtask: input.env.NOLO_AGENT_RUN_CHILD === "1" || Boolean(input.runtimeContext?.parentThreadId),
          readOnly: (input.runtimeContext as { readOnly?: unknown } | undefined)?.readOnly === true,
          background: isDesktopBackgroundTurn(input.runtimeContext),
          exposeShellTools: false,
          processControl: false,
          effectiveToolNames: [],
          allowedToolNames,
          blockedToolNames,
          disabledToolNames,
        }),
      onTextDelta: input.onTextDelta,
      onToolEvent: input.onToolEvent,
      onReasoningDelta: input.onReasoningDelta,
      onLoopEvent: input.onLoopEvent,
      ...(input.onActionGate ? { onActionGate: input.onActionGate } : {}),
      abortSignal: input.signal,
      compactionTimeoutMs: input.compactionTimeoutMs,
    });
  } finally {
    exitDesktopTurn(input.env);
  }
}
/**
 * Parent dialog dbKey for this turn. Only the caller-provided key is trusted:
 * the HTTP client and internal startAgentRun child runs both know the exact key.
 * Env-derived `dialog-${userId}-${dialogId}` re-derivation was removed
 * (owner-approved 2026-07-18) — it silently read the wrong user's records
 * when host env ids diverged from the logged-in user. A turn without a valid
 * dialogKey simply skips dialog-record resolution (no space/workspace layers).
 */
function resolveDesktopTurnDialogKey(input: {
  continueDialogId?: string;
  dialogKey?: string;
}): string | null {
  const dialogId = asOptionalTrimmedString(input.continueDialogId);
  if (!dialogId) return null;
  const explicit = asOptionalTrimmedString(input.dialogKey);
  if (explicit && explicit.startsWith("dialog-") && explicit.endsWith(`-${dialogId}`)) {
    return explicit;
  }
  console.warn(
    "[desktop-runtime] turn has continueDialogId but no valid dialogKey; skipping dialog-record resolution:",
    explicit || "(absent)",
  );
  return null;
}

/**
 * F2：桌面本机 workspace 投影路径规整。与服务端
 * resolveRealpathWorkspacePaths 同契约：root 必须绝对路径且不含 . / ..
 * segment，root/cwd 都经 realpath 解析；解析不出返回 null → 上层投影降级
 * unknown（absoluteSnapshotPath 拒绝相对/dot-segment 路径，投半成品形状
 * 会被契约层收敛为 unknown，这里直接不给 workspace）。
 *
 * 边界澄清（与服务端投影的分工）：服务端投影层（projectToolExecutionLocation
 * → absoluteSnapshotPath）必须拒绝相对路径与 dot segment —— 非规范输入不在
 * 投影层静默规范化。端侧（本函数）则对本地已知值做 realpath 解析，该解析与
 * 工具 actions 的 canonicalize 同源，解析成功后显示其 canonical 路径即为
 * 契约认可结果，不要求一律降级 unknown；只有解析失败/输入本身就非规范的
 * 情况才不给 workspace（上层自然收敛 unknown）。
 */
function resolveDesktopToolWorkspacePaths(
  workspaceRoot: string,
): { id: string; root: string; cwd: string } | null {
  const raw = asOptionalTrimmedString(workspaceRoot);
  if (!raw || !isAbsolute(raw)) return null;
  if (raw.split(/[\\/]/).some((segment) => segment === "." || segment === "..")) {
    return null;
  }
  try {
    const root = realpathSync(raw);
    if (!isAbsolute(root)) return null;
    return { id: `ws-${root}`, root, cwd: root };
  } catch {
    return null;
  }
}

/**
 * 桌面 turn 的 workspace root 只来自本 turn 的显式 input.cwd（Dialog 绑定的
 * 本地 Project）。显式给了 cwd 就必须是一个**真实存在的目录**：路径不存在、
 * 不可访问、或不是目录时直接拒绝发起 turn——
 *   - 绝不回退 process.cwd()（那会把工具落到发起进程的工作目录上）；
 *   - 绝不以 authorized 身份在一个不存在的 root 上执行工具（authorizedWorkspace
 *     由 cwd 推导，校验放在推导之前，因此不存在的 root 永远拿不到授权）；
 *   - 也不静默降级成「无工作区」（那会让模型以为有目录却写不进去）。
 * 错误信息带该路径，经 handler 的 SSE catch → {type:"error"} 帧回到客户端。
 */
function resolveDesktopTurnWorkspaceDirectory(rawCwd: string): string {
  const resolved = resolvePath(rawCwd);
  const describeSource = resolved === rawCwd ? "" : ` (from cwd "${rawCwd}")`;
  let isDirectory: boolean;
  try {
    isDirectory = statSync(resolved).isDirectory();
  } catch (statError) {
    const code = (statError as NodeJS.ErrnoException)?.code;
    const reason =
      code === "ENOENT"
        ? "does not exist"
        : code === "ENOTDIR"
          ? "is not a directory (a parent segment is not a directory)"
          : code === "EACCES" || code === "EPERM"
            ? "is not accessible (permission denied)"
            : "cannot be inspected";
    throw new Error(
      `Desktop turn workspace directory ${reason}: ${resolved}${describeSource}`,
    );
  }
  if (!isDirectory) {
    throw new Error(
      `Desktop turn workspace path is not a directory: ${resolved}${describeSource}`,
    );
  }
  return resolved;
}

export async function runDesktopAgentRuntimeTurn(
  input: DesktopAgentRuntimeTurnInput
): Promise<LocalAgentTurnResult> {
  enterDesktopTurn();
  try {
    return await runDesktopAgentRuntimeTurnImpl(input);
  } finally {
    exitDesktopTurn(input.env);
  }
}

async function runDesktopAgentRuntimeTurnImpl(
  input: DesktopAgentRuntimeTurnInput
): Promise<LocalAgentTurnResult> {
  // Desktop cwd is resolved from this turn's explicit input.cwd ONLY (the local
  // Project bound to the dialog). The Space record's boundFolder never decides
  // cwd and is never a workspace authorization source — it is context only.
  // Validation runs before any store read, network call or dialog write, so a
  // rejected turn cannot leave a half-created run behind.
  const explicitCwd = asOptionalTrimmedString(input.cwd);
  let cwd = explicitCwd
    ? resolveDesktopTurnWorkspaceDirectory(explicitCwd)
    : undefined;
  let parentSpaceId: string | undefined;
  let workspaceResolutionError: string | undefined;
  let cachedSpaceRecord: Record<string, unknown> | null | undefined;

  const readRemoteRecord = async (dbKey: string) =>
    (await input.store.read(dbKey, { remote: true })) as
      | Record<string, unknown>
      | null;

  // Captured once from the dialog record (T12/T13 truth sources).
  let dialogRecord: Record<string, unknown> | null = null;
  let dialogSummary: string | null = null;
  // userId MUST come from the dialog record (or its key), never from host env.
  // The env user can diverge from the logged-in user whose preferences apply —
  // using env here is the exact D1 trap that was removed (see plan D1/D2).
  let dialogRecordUserId: string | null = null;

  if (input.continueDialogId) {
    try {
      const dialogKey = resolveDesktopTurnDialogKey(input);
      dialogRecord = dialogKey ? await readRemoteRecord(dialogKey) : null;
      parentSpaceId = asOptionalTrimmedString(dialogRecord?.spaceId);
      dialogSummary = asOptionalTrimmedString(dialogRecord?.summary) ?? null;
      dialogRecordUserId =
        asOptionalTrimmedString(dialogRecord?.userId) ?? null;
      // Fall back to parsing the dialog key only when the record lacks userId.
      // dialog key shape: dialog-{userId}-{dialogId}. The dialogId is known
      // (continueDialogId), so userId is the segment between the `dialog-`
      // prefix and the `-{dialogId}` suffix — robust to hyphenated dialogIds.
      if (!dialogRecordUserId && dialogKey && input.continueDialogId) {
        const prefix = "dialog-";
        const suffix = `-${input.continueDialogId}`;
        if (dialogKey.startsWith(prefix) && dialogKey.endsWith(suffix)) {
          const parsed = dialogKey.slice(
            prefix.length,
            dialogKey.length - suffix.length,
          );
          if (parsed) dialogRecordUserId = parsed;
        }
      }
      // Space is an authorization/context container, never a filesystem root.
      const effectiveSpaceId = input.spaceId ?? parentSpaceId;
      if (effectiveSpaceId) {
        cachedSpaceRecord = await readRemoteRecord(spaceRecordKey(effectiveSpaceId));
      }
    } catch (resolveError) {
      workspaceResolutionError =
        resolveError instanceof Error ? resolveError.message : String(resolveError);
      console.warn("[desktop-runtime] Space context resolution failed:", resolveError);
    }
  }

  const turnSpaceId = input.spaceId ?? parentSpaceId;
  const turnContextReadSource = {
    readRecord: async (dbKey: string) => {
      if (
        cachedSpaceRecord !== undefined &&
        turnSpaceId &&
        dbKey === spaceRecordKey(turnSpaceId)
      ) {
        return cachedSpaceRecord;
      }
      // 账号级 settings（globalPrompt / 响应语言偏好）走 desktopAccountSettings：
      // 按 TTL 与服务器对齐，本地副本不再永久陈旧；远端不可用则回退本地副本。
      if (
        dialogRecordUserId &&
        dbKey === createUserKey.settings(dialogRecordUserId)
      ) {
        return (await readDesktopAccountSettings({
          store: input.store,
          userId: dialogRecordUserId,
        })) as Record<string, unknown> | null;
      }
      return readRemoteRecord(dbKey);
    },
  };
  const spaceContextLayer = null; // Content is fetched on demand by authorized tools.
  const workspaceContextLayer = buildWorkspaceContextLayer({
    spaceId: turnSpaceId,
    cwd,
    resolutionError: workspaceResolutionError,
  });

  // P2: discover SKILL.md files in the bound folder's conventional skill
  // directories. The agent sees a list of available skills and can read them
  // on-demand via readFile — no auto-injection into the prompt.
  let skillDiscoveryLayer = null;
  let agentsMdLayer = null;
  if (cwd) {
    try {
      const discoveredSkills = discoverSkills(cwd);
      skillDiscoveryLayer = buildSkillDiscoveryLayer(discoveredSkills, cwd);
    } catch (scanError) {
      console.warn("[desktop-runtime] skill discovery scan failed:", scanError);
    }
    // AGENTS.md project context (session-scope for cache stability；
    // 共享实现：agent-runtime/agentsMd，预算内全文、超预算降级，保留 CLAUDE.md 回退)
    agentsMdLayer = readAgentsMdLayerFromDisk(cwd);
  }

  // T13/T14 三段准备彼此独立：用户全局提示、回复语言、memory overlay。
  // 此前是全串行 —— memory overlay 的远端请求要等两个设置读取都结束才开始，
  // 首帧前白等多一个往返（Sol 2026-11-19 分账研究的结论）。改为并行发起、
  // 一次收齐；每段的失败语义不变（memory 仍是 fail-open，只 warn 不中断）。
  const userGlobalPromptPromise = (async () => {
    const startedAt = desktopTurnTimingNow();
    const layer = dialogRecord
      ? await buildUserGlobalPromptLayer({
          source: turnContextReadSource,
          userId: dialogRecordUserId,
        })
      : null;
    markDesktopTurnTiming("user-global-prompt", startedAt);
    return layer;
  })();

  const userResponseLanguagePromise = (async () => {
    const startedAt = desktopTurnTimingNow();
    const layer = dialogRecord
      ? await buildUserResponseLanguageLayer({
          source: turnContextReadSource,
          userId: dialogRecordUserId,
        })
      : null;
    markDesktopTurnTiming("response-language", startedAt);
    return layer;
  })();

  // T14 — memory overlay. The host performs the network call to
  // {server}/api/memory/query (auth + server config live in env, which
  // agent-runtime must not depend on) and hands the fetched promptBlock to
  // the shared builder. Network failure is visible-but-non-fatal: we warn and
  // omit the layer rather than failing the whole turn. We do NOT emit an
  // explicit "memory unavailable" block because, unlike a space-read failure,
  // a missing memory layer does not make the model claim a false fact — the
  // model simply has no memory to honor; a spurious "memory failed" block
  // would risk the model over-explaining a personalization enhancement that
  // was never guaranteed. The warn keeps the failure visible to the operator.
  const memoryOverlayPromise = (async (): Promise<string | null> => {
    const startedAt = desktopTurnTimingNow();
    const memoryFetchImpl = input.memoryOverlayFetchImpl ?? input.fetchImpl ?? fetch;
    const memoryServerUrl = resolveDesktopAgentRuntimeServerUrl(input.env);
    const memoryAuthToken = resolveDesktopAgentRuntimeAuthToken(input.env);
    let block: string | null = null;
    try {
      if (memoryServerUrl && memoryAuthToken && asOptionalTrimmedString(input.agentRef)) {
        const userInputText = extractDesktopTurnInputText(input.input);
        const memoryResponse = await memoryFetchImpl(
          `${memoryServerUrl}/api/memory/query`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${memoryAuthToken}`,
            },
            body: JSON.stringify({
              agentKey: asOptionalTrimmedString(input.agentRef),
              userInput: userInputText,
              ...(turnSpaceId ? { spaceId: turnSpaceId } : {}),
            }),
            // Memory is an enhancement, not a prerequisite: an unresponsive
            // memory service must never hold the turn open. Without this the
            // user presses send and waits forever on a stalled socket.
            signal: AbortSignal.timeout(DESKTOP_MEMORY_OVERLAY_TIMEOUT_MS),
          },
        );
        if (memoryResponse.ok) {
          const memoryPayload = (await memoryResponse.json().catch(() => null)) as
            | { promptBlock?: unknown }
            | null;
          block = asOptionalTrimmedString(memoryPayload?.promptBlock) ?? null;
        } else {
          console.warn(
            "[desktop-runtime] memory overlay fetch returned non-ok status:",
            memoryResponse.status,
          );
        }
      }
    } catch (memoryError) {
      console.warn(
        "[desktop-runtime] memory overlay fetch failed, omitting memory layer:",
        memoryError,
      );
    }
    markDesktopTurnTiming("memory-overlay", startedAt);
    return block;
  })();

  const [userGlobalPromptLayer, userResponseLanguageLayer, memoryPromptBlock] =
    await Promise.all([
      userGlobalPromptPromise,
      userResponseLanguagePromise,
      memoryOverlayPromise,
    ]);
  const memoryOverlayLayer = buildMemoryOverlayLayer({
    promptBlock: memoryPromptBlock,
  });
  const memoryUseGuidanceLayer = buildMemoryUseGuidanceLayer({
    promptBlock: memoryPromptBlock,
  });

  // T12 — dialog summary (wrapped in stale-replay guard by the builder).
  const dialogSummaryLayer = buildDialogSummaryLayer({
    summary: dialogSummary,
  });

  // Listed in authoring order; partitionScopedBlocks then puts every
  // session-scope layer ahead of every turn-scope one so the cacheable prefix
  // stays contiguous. Ordering by hand is what let the session-scope skill
  // index sit behind turn-scope workspace context and silently truncate the
  // prefix — each layer's own cacheScope is the single source of truth.
  const contextBlockScopes = partitionScopedBlocks(
    renderTurnContextBlocksWithScope([
      agentsMdLayer,
      buildRequestContextLayer(input.contextBlocks),
      userGlobalPromptLayer,
      userResponseLanguageLayer,
      spaceContextLayer,
      memoryUseGuidanceLayer,
      workspaceContextLayer,
      buildHostEnvironmentLayer(),
      skillDiscoveryLayer,
      memoryOverlayLayer,
      dialogSummaryLayer,
    ]),
  );

  // A workspace is user-authorized only when the turn received an explicit cwd
  // process.cwd() fallback
  // is not treated as authorized workspace authority.
  const authorizedWorkspace = Boolean(cwd);

  const baseActions = createDesktopAgentRuntimeActions({
    env: input.env,
    legacyRecordSession: input.legacyRecordSession,
    store: input.store,
    now: input.now ?? Date.now,
    createId: input.createId ?? createDesktopAgentRuntimeDialogId,
    fetchImpl: input.fetchImpl,
    cwd,
    authorizedWorkspace,
    input: input.input,
    readXPost: input.readXPost,
    readXhsProfile: input.readXhsProfile,
    restrictShellToWorkspace: input.restrictShellToWorkspace === true || Boolean(input.cwd),
    workspaceToolsHint: input.workspaceToolsHint === true,
    dialogId: asOptionalTrimmedString(input.continueDialogId),
    spaceId: turnSpaceId,
    runtimeContext: input.runtimeContext,
    parentAgentRef: input.agentRef,
    runChildDesktopTurn: input.runChildDesktopTurn,
  });
  const actions = wrapDesktopActionsWithCodeWorkSkillPack(
    wrapDesktopActionsWithRequestSnapshots(baseActions, input),
    input.workspaceToolsHint === true,
  );
  const adapter = createDesktopAgentRuntimeAdapter({
    env: input.env,
    actions,
    capabilities: ["local-tools"],
  });

  // 累计 reasoning 增量：provider 经 onReasoningDelta 回调逐块吐出。
  // runLocalAgentTurn 返回的 result.reasoning_content 只含最后一轮 provider
  // 调用的 reasoning，多轮工具循环下会丢失前几轮；这里在 service 层把全轮
  // 增量拼起来，turn 完成时覆盖回 result.reasoning_content，让客户端拿到完整
  // 思维链用于持久化 thinkContent（客户端在 turn 完成写库时读取本字段）。
  let accumulatedReasoning = "";
  const onReasoningDelta = (chunk: string) => {
    if (typeof chunk === "string" && chunk.length > 0) {
      accumulatedReasoning += chunk;
    }
    input.onReasoningDelta?.(chunk);
  };

  // F2：本机工具实际执行位置投影（TUI localRuntimeAdapter 同款语义，见
  // ownerOriginExecution.ToolExecutionLocation 契约）。桌面本地 runtime 的工具
  // 就跑在本进程所在设备，位置信息本地可知——detectMachineInfo 给 deviceId/
  // deviceName，workspace 用本 turn 参数解析出的 root（cwd 变量，与
  // createDesktopAgentRuntimeActions 的 workspaceRoot 同源）。workspace.id 与
  // turn workspace 派生规则对齐：`ws-<root>`。任何一项不可信（探测抛错、
  // machineId/hostname 为空、root 非绝对/含 dot segment/realpath 失败）→
  // projectToolExecutionLocation 收敛为 {status:"unknown"}，不猜不补。本机
  // 宿主类型按 EXECUTION_BACKEND_KINDS 取 "local-sandbox"（与 server
  // "hosted-workspace" / connector "machine-connector" 区分：这是发起设备本机
  // 的桌面宿主进程，不是经 connector 注册的另一台机器）。
  const onToolEvent = input.onToolEvent;
  if (onToolEvent) {
    const workspaceRoot = cwd ?? process.cwd();
    let toolExecutionLocation: ToolExecutionLocation;
    try {
      const machine = input.detectToolHostMachineInfo
        ? input.detectToolHostMachineInfo()
        : detectMachineInfo();
      toolExecutionLocation = projectToolExecutionLocation({
        status: "ready",
        hostType: "local-sandbox",
        deviceId: machine?.machineId,
        deviceName: machine?.name,
        workspace: resolveDesktopToolWorkspacePaths(workspaceRoot),
      });
    } catch {
      // 探测/路径解析失败 → 显式 unknown（展示层渲染「执行位置未知」）。
      toolExecutionLocation = { status: "unknown" };
    }
    try {
      input.onToolExecutionLocation?.(toolExecutionLocation);
    } catch {
      // 展示回调失败不影响 turn；宿主拿不到位置时按 unknown 渲染。
    }
    const toolEventWithLocation = (event: LocalAgentToolEvent) => {
      onToolEvent({
        ...event,
        metadata: {
          ...(event.metadata ?? {}),
          executionLocation: toolExecutionLocation,
        },
      });
    };
    input = { ...input, onToolEvent: toolEventWithLocation };
  }

  const result = await runLocalAgentTurn({
    adapter,
    agentRef: input.agentRef,
    input: input.input,
    userMessages: input.userMessages,
    runtimeContext: input.runtimeContext,
    continueDialogId: input.continueDialogId,
    spaceId: turnSpaceId,
    contextBlockScopes,
    parentDialogId: input.parentDialogId,
    resolveLocalTurnSurface: async ({ agentConfig, allowedToolNames, blockedToolNames, disabledToolNames }) => {
      const resolved = await resolveDesktopTurnEffectiveToolNames({
        agentConfig,
        env: input.env,
        store: input.store,
        input: input.input,
        workspaceAuthorized: authorizedWorkspace,
        workspaceToolsHint: input.workspaceToolsHint === true,
        runtimeContext: input.runtimeContext,
      });
      const mergedBlockedToolNames = Array.from(new Set([
        ...(blockedToolNames ?? []),
        ...(resolved.shellEnabled ? [] : SHELL_TOOL_NAMES),
      ]));
      const hasWorkspaceFileTools = resolved.policyToolNames.some((name) =>
        DESKTOP_WORKSPACE_FILE_TOOL_SET.has(name),
      );
      return buildDesktopLocalTurnSurface({
        grantId: asOptionalTrimmedString(input.continueDialogId) || agentConfig.key,
        agentKey: agentConfig.key,
        actorId: resolveDesktopAuthenticatedActorId(input.env),
        isSubtask:
          input.env.NOLO_AGENT_RUN_CHILD === "1" ||
          Boolean(input.parentDialogId) ||
          Boolean(input.runtimeContext?.parentThreadId),
        readOnly: (input.runtimeContext as { readOnly?: unknown } | undefined)?.readOnly === true,
        background: isDesktopBackgroundTurn(input.runtimeContext),
        exposeShellTools: resolved.shellEnabled || hasWorkspaceFileTools,
        processControl: resolved.shellEnabled,
        effectiveToolNames: resolved.policyToolNames,
        allowedToolNames,
        blockedToolNames: mergedBlockedToolNames.length > 0 ? mergedBlockedToolNames : undefined,
        disabledToolNames,
      });
    },
    onTextDelta: input.onTextDelta,
    onToolEvent: input.onToolEvent,
    onReasoningDelta,
    onLoopEvent: input.onLoopEvent,
    ...(input.onActionGate ? { onActionGate: input.onActionGate } : {}),
    abortSignal: input.signal,
    compactionTimeoutMs: input.compactionTimeoutMs,
  });

  // 多轮循环下 provider 末轮的 reasoning_content 可能不全；用累计值补齐。
  if (accumulatedReasoning) {
    return {
      ...result,
      reasoning_content:
        (typeof result.reasoning_content === "string" && result.reasoning_content)
          ? result.reasoning_content
          : accumulatedReasoning,
    };
  }
  return result;
}
