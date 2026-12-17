import { assertPaidPlatformAgentApproval } from "../../ai/agent/platformPaidCall";
import "../../agent-runtime/redLineScope.node";
import { workspaceChildEnv } from "../../agent-runtime/workspaceShell";
import {
  getActiveRedLineTargets,
  getDialogRedLineTargets,
  matchesDeniedAgentPattern,
  mergeDeniedExecutionTargets,
} from "../../ai/context/redLineLedger";
import { prepareWorkspaceIsolation, rollbackWorkspaceIsolation, type WorkspaceIsolation } from "./workspaceIsolation";
import { type McpApprovalHost } from "../mcp/mcpApprovalTransport";
import { validateChildImagePaths, validateChildImages } from "./childRunImages";
import { assertDispatchSelectionAdmission } from "../../ai/agent/dispatchSelectionPolicy";
import { parseAgentRunArgs } from "../agentRunArgs";
import {
  didResolveFromExplicitEffort,
  resolveDispatchReasoningEffort,
} from "../../ai/agent/defaultReasoningEffort";
import type { ReasoningEffort } from "../../ai/agent/createAgentSchema";
import { parseUserIdFromAuthToken, resolveAuthToken, resolveServerUrl } from "../cliEnvHelpers";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { normalizeContinueDialogId, resolveRunContextFacts } from "../../ai/tools/agent/continueDialogId";
import type { ShellApprovalHost } from "./originShellApprovalTransport";
// packages/cli/client/cliAgentRunToolExecutors.ts
//
// CLI 本地实现 startAgentRun / controlAgentRun（agent-orchestration 能力包）。
// 复用 agentRunControl.ts 的 ~/.nolo/runs/ 注册表机制（spawnLocalBackgroundRun /
// findRunRecord / listRunRecords / checkStaleRun / finalizeRunRecord），把能力包
// 的两个编排工具接到 CLI 本地 --bg 路径上。
// controlAgentRun 支持 list / status / wait / stop / todo / append：wait 轮询本地 run 记录
// 直到终态（复用 checkStaleRun 惰性对账），超时返回 status="timeout"（非失败）。
// append 支持终态 continuation（--continue <dialogId> 启动新后台 run 续跑）。
//
// 返回格式与 web 端 executor 一致：{ content: JSON(rawData), metadata.displayData }，
// 由 localToolExecutors 分发（host adapter executeTool）。

import { resolveAgentRunName } from "../../ai/tools/agent/agentRunName";
import { normalizeRunTitle } from "../../ai/tools/agent/runTitle";
import * as nodeFs from "node:fs";
import { waitForRunTerminal } from "../../agent-runtime/waitForRunTerminal";
import { existsSync, readFileSync } from "node:fs";
import {
  formatListRunsCard,
  formatNotFoundRunCard,
  formatControlRunMessageCard,
  formatStartRunCard,
  formatStatusRunCard,
  formatStopRunCard,
  isAgentRunTerminalStatus,
  resolveRunLabel,
  TASK_PREVIEW_MAX,
} from "../../ai/tools/agent/agentRunDisplayHelpers";
import {
  buildDelegatedTaskContent,
  calculateDelegatedPayloadMetrics,
} from "./cliProviderHelpers";
import {
  type AgentRunControlDeps,
  type FsLike,
  type RunRecord,
  appendRunQueue,
  checkStaleRun,
  ackRunRecord,
  claimRunRecord,
  commitRunRecordClaim,
  releaseRunRecordAck,
  transitionRunToTerminal,
  findRunRecord,
  gcRunRecords,
  _readQueueEntriesLocked,
  popQueueMessages,
  serializeQueueEntries,
  withQueueLock,
  queryRunRecords,
  listRunRecords,
  resolveRunsDir,
  spawnLocalBackgroundRun,
  defaultGenerateRunId,
  resolveLocalContinuation,
  localWriterRecovery,
  revokePreparedWriterLaunch,
  terminateRunProcess,
  finalizeRunRecord,
  writeRunRecord,
  readRunRecord,
  isRunTerminalStatus,
} from "../agentRunControl";
import { readTimestamp } from "./agentRunSnapshot";
import { resolveLocalUserId } from "./cliAgentConfigHelpers";
import { deliverDialogNotification } from "../dialogNotifyCommand";
import { DialogNotifyError, sha256Hex } from "../dialogNotifyMailbox";
import { agentRunCardLabels, t } from "../tui/i18n";
import {
  aggregateBatch,
  type BatchRunSummary,
} from "../../ai/tools/agent/batchAggregation";
import { checkCredentialFanout } from "../../ai/tools/agent/credentialFanoutGuard";
import { assertRuntimeKeyDispatchableByHost, buildCliLocalRuntimeForwardArgs, resolveCliLocalSpawnDispatch } from "../../ai/tools/agent/runtimeKeyDispatchGuard";
import {
  resolveStartAgentRunCwd,
  type StartAgentRunCwdVerdict,
} from "../../ai/tools/agent/agentRunCwd";
import {
  deriveAgentRunTodoStatus,
  type AgentRunTodoRecord,
  type AgentRunTodoRunSummary,
  type AgentRunTodoStore,
} from "../../ai/tools/agent/agentRunTodo";
import { createFileSystemTodoStore } from "./fileSystemStores";
import type { HostMemorySnapshot, HostMemoryDeps } from "./hostMemory";
import {
  evaluateAutoInstaboxPlacement,
  type TrustedInstaboxPlacementEvidence,
} from "./localMemoryPlacement";

type EnvLike = Record<string, string | undefined>;
type OutputLike = { write(chunk: string): unknown };

/** trim 过且非空才算给了值；其它（缺失/空白/非字符串）统一视为未知。 */
const normalizeNonEmptyString = (value: unknown): string =>
  typeof value === "string" && value.trim() ? value.trim() : "";

/**
 * 派发者身份（宿主上下文，绝非模型工具参数）：当前运行的 agent 优先，
 * 缺失时回退宿主注入的 coordination source.agentKey。都拿不到 = 未知。
 */
const resolveHostCallerAgentKey = (deps: CliAgentRunToolExecutorDeps): string =>
  normalizeNonEmptyString(deps.currentAgentKey) ||
  normalizeNonEmptyString(deps.source?.agentKey);


/**
 * CLI executor 接线所需的依赖。所有新增字段可选，不破坏现有调用方
 * （入参只增不改）。
 *
 - todoStore：缺省时惰性创建文件实现（~/.nolo/todos.json）；测试可注入内存实现。
 - now：缺省 Date.now()。CLI 适配层允许取时钟。
 */
export type CliAgentRunToolExecutorDeps = {
  /** Host-only typed-review scope; tool arguments cannot supply this. */
  /** Read only the current user's dialog namespace; absence fails closed. */
  dialogExistsForCurrentUser?: (dialogId: string) => Promise<boolean | { primaryAgentKey?: unknown }>;
  shellApprovalHostForAgent?: (agentKey: string) => Promise<ShellApprovalHost | undefined>;
  mcpApprovalHostForAgent?: (agentKey: string) => Promise<McpApprovalHost | undefined>;
  env?: EnvLike;
  /** CLI entrypoint path（spawn 子进程重启动用）。 */
  cliEntrypoint?: string;
  /** run 的工作目录；缺省用 process.cwd()。 */
  cwd?: string;
  prepareIsolation?: typeof prepareWorkspaceIsolation;
  rollbackIsolation?: typeof rollbackWorkspaceIsolation;
  /** T todo 存储适配；缺省惰性建文件实现。 */
  todoStore?: AgentRunTodoStore;
  /** 时钟（epoch ms）；缺省 Date.now()。共享层禁止取，适配层允许。 */
  nowMs?: () => number;
  terminateRunProcess?: typeof terminateRunProcess;
  /**
   * 解析候选 agent 的 credentialGroup（父进程侧，供并发扇出守卫判定）。
   * 已注入时，返回 undefined / 抛错 = 凭证归属**未知**，不得用调用方组名覆盖。
   * 未注入时才兼容调用方传入的 credentialGroup。
   */
  /**
   * 派发前权威配置存在性检查：未命中（或已删除）必须在起进程/计费前以 config_unresolved 失败；
   * 命中时返回配置中的真实展示名（显示名只取配置，不从 key 片段拼凑）。
   */
  resolveAgentExists?: (agentKey: string) => Promise<{ exists: boolean; name?: string }>;
  resolveAgentName?: (agentKey: string) => Promise<string | undefined>;
  resolveAgentCredentialGroup?: (agentKey: string) => Promise<string | undefined>;
  /** 当前主进程运行的 agentKey（供 startAgentRun 缺省回填自身派发用）。 */
  currentAgentKey?: string | null;
  /** Host-provided coordination origin; never taken from tool arguments. */
  source?: { parentDialogId?: string; agentKey?: string | null };
  /** Optional monotonic env var & subagent denylists from runtimeToolPolicy / red-line ledger. */
  deniedEnvVars?: readonly string[];
  deniedAgentPatterns?: readonly string[];
  /**
   * 解析候选 agent 的 `runtimeBinding.machineId`（F3：binding 参与派发判定）。
   * 缺省 / 返回空 = 绑定信息未知（不等于"无绑定"）。
   */
  resolveAgentRuntimeBindingMachineId?: (agentKey: string) => Promise<string | undefined>;
  /**
   * 解析候选 agent 的展示名（写进 run 记录，供卡片/列表显示）。
   * 调用方通常只给 agentKey 不传 agentName；缺省时卡片只能退回通用「子智能体」。
   */
  resolveAgentImageSupport?: (agentKey: string) => Promise<boolean>;
  resolveAgentModel?: (agentKey: string) => Promise<string | undefined>;
  resolveAgentRequiresPaidApproval?: (agentKey: string) => Promise<boolean | undefined>;
  /**
   * 推理档自动联动的输入：目标 agent 记录里的真实 `provider` 与**已显式设置**的
   * `reasoning_effort`（两者从同一份生产 agent 记录读，避免分头解析出互相矛盾的
   * 真值）。缺省/返回 undefined = 未能确认 → 派发侧 fail-closed：不追加
   * `--reasoning-effort`，也不会覆盖用户固定档位。
   */
  resolveAgentReasoningProfile?: (
    agentKey: string,
  ) => Promise<{ provider?: string; reasoningEffort?: string } | undefined>;
  resolveAgentDisplayName?: (agentKey: string) => Promise<string | undefined>;
  /**
   * 本机 machineId（判定「绑定机就是本机」用）。未知 = 无法证明，binding 判定
   * fail-closed（拒绝把绑定到别的机器的 run 伪装成本机执行）。
   */
  resolveLocalMachineId?: () => Promise<string | undefined>;
  /** 读取宿主内存快照（测试/环境注入）。 */
  readHostMemory?: (deps?: HostMemoryDeps) => HostMemorySnapshot | null;
  /** 宿主内存探针依赖。 */
  hostMemoryDeps?: HostMemoryDeps;
  /** 是否启用 Instabox 自动内存分流（同义于环境变量 NOLO_INSTABOX_AUTO=1）。 */
  autoInstaboxPlacementEnabled?: boolean;
  /** 读取受控 placement evidence（测试/可信宿主注入）。 */
  readInstaboxPlacementEvidence?: () => Promise<TrustedInstaboxPlacementEvidence | undefined>;
  /** 服务端准入 / 就绪探测。 */
  checkInstaboxReadiness?: () => Promise<{ ready: boolean; reason?: string }> | { ready: boolean; reason?: string };
  /** runs 目录（测试/环境注入；缺省时由 resolveRunsDir 解析）。 */
  runsDir?: string;
} & AgentRunControlDeps;

const noopOutput: OutputLike = { write: () => {} };

const parseCallArgs = (call: any): Record<string, any> => {
  try {
    return JSON.parse(call?.arguments || "{}");
  } catch {
    return {};
  }
};

const resolveFs = (deps: CliAgentRunToolExecutorDeps): FsLike =>
  (deps.fs ?? { existsSync, readFileSync }) as FsLike;

/**
 * startAgentRun 的 cwd 探针：判定注入 fs 里的路径是不是目录。
 *
 * 走 `deps.fs` 这一份适配层（测试注入内存实现）；精简实现没带 statSync 时回落
 * node fs。任何 stat 失败都按「不存在或不可用」上报——子 run 反正起不来，报错比
 * 让 spawn 抛 ENOENT/ENOTDIR 更接近模型能自纠的粒度。
 */
const probeRunCwd = (
  deps: CliAgentRunToolExecutorDeps,
): ((absolutePath: string) => StartAgentRunCwdVerdict) => {
  const fs = deps.fs as (FsLike & { statSync?: typeof nodeFs.statSync }) | undefined;
  const stat = fs?.statSync ?? nodeFs.statSync;
  return (absolutePath: string) => {
    try {
      return stat(absolutePath).isDirectory() ? "directory" : "not-a-directory";
    } catch {
      return "missing";
    }
  };
};

const tailFile = (
  logPath: string,
  tailLines: number,
  fs: FsLike,
): string | undefined => {
  if (!fs.existsSync(logPath)) return undefined;
  try {
    const content = fs.readFileSync(logPath, "utf8");
    const lines = String(content).split(/\r?\n/);
    // 去掉文件末尾换行产生的空元素，避免污染最后一行。
    if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    return lines.slice(Math.max(0, lines.length - tailLines)).join("\n");
  } catch {
    return undefined;
  }
};

// ─────────────────────────── 接线适配 helpers ───────────────────────────
//
// 以下 helpers 把共享层（零 I/O）的纯函数接到 CLI 本地执行路径上。
// 共享层契约缺省时惰性创建文件实现，测试可注入内存实现。

const resolveTodoStore = (deps: CliAgentRunToolExecutorDeps): AgentRunTodoStore =>
  deps.todoStore ?? createFileSystemTodoStore({ env: deps.env, homedir: deps.homedir, fs: deps.fs as any });

const boundedOutputPage = <T>(items: T[], total: number, offset: number, budget = 8 * 1024) => {
  const bytes = (page: T[]) => new TextEncoder().encode(JSON.stringify({ todos: page, count: page.length, total, hasMore: offset + page.length < total, nextOffset: offset + page.length })).byteLength;
  if (items.length > 0 && bytes([items[0]]) > budget) {
    throw new Error("output_item_too_large: first todo exceeds 8 KiB output budget");
  }
  while (items.length > 1 && bytes(items) > budget) items.pop();
  return { items, hasMore: offset + items.length < total, nextOffset: offset + items.length };
};

const resolveNowMs = (deps: CliAgentRunToolExecutorDeps): number =>
  typeof deps.nowMs === "function" ? deps.nowMs() : Date.now();

/**
 * 给 `status` 的返回值补一段紧凑的进度，让 tailLines:0 真的能回答「它卡住了
 * 吗」。
 *
 * 只有非终态 run 才有进度可言：跑完了就看 status 和 exitCode。字段刻意精简
 * ——这段每次轮询都要进模型上下文，一条 run 的诊断信息不该比它的结果还长。
 *
 * - `idleMs` 是距上次真实事件（不是距上次写盘）多久：这是判定卡死的那个数。
 * - `inFlight` 有值说明它此刻正卡在某个具体动作上，配合 `inFlightMs` 就能
 *   区分「跑得好好的」和「同一个工具吊了两分钟」。
 */
function buildProgressField(
  record: RunRecord,
  nowMs: number
): { progress?: Record<string, unknown> } {
  const activity = record.activity;
  if (!activity || isAgentRunTerminalStatus(record.status)) return {};
  const lastEventAt = Date.parse(activity.lastEventAt ?? "");
  const inFlight = activity.inFlight;
  const progress: Record<string, unknown> = {
    toolCalls: activity.counters?.toolCalls ?? 0,
    llmCalls: activity.counters?.llmCalls ?? 0,
    fileEdits: activity.counters?.fileEdits ?? 0,
    ...(Number.isFinite(lastEventAt)
      ? { idleMs: Math.max(0, nowMs - lastEventAt) }
      : {}),
  };
  if (inFlight) {
    progress.inFlight = inFlight.name ? `${inFlight.kind}:${inFlight.name}` : inFlight.kind;
    if (Number.isFinite(inFlight.sinceMs)) progress.inFlightMs = Math.max(0, inFlight.sinceMs);
  }
  return { progress };
}

/** action="wait" 的轮询间隔（ms）。 */
const WAIT_POLL_INTERVAL_MS = 500;
/** action="wait" 的默认等待上限（ms），与 web 端 controlAgentRun 的 timeoutMs 默认一致。 */
const DEFAULT_WAIT_TIMEOUT_MS = 100000;

/**
 * 租约 ttl 相对本次 wait 超时的宽限：租约必须活得比这次等待久一点（否则
 * 自己的 claim 会在还在等的时候过期），又不能久太多（进程被硬杀后要尽快
 * 自愈）。
 */
const ACK_LEASE_GRACE_MS = 60_000;

/** status/wait 共用的 run 结果载荷（含 dialogId/exitCode/progress；日志可选）。 */
function buildRunStatusPayload(
  reconciled: RunRecord,
  deps: CliAgentRunToolExecutorDeps,
  opts: { logTail?: string; includeCheckpoint?: boolean } = {},
): { content: string; metadata?: Record<string, unknown> } {
  const logLines = opts.logTail ? opts.logTail.split("\n") : undefined;
  const name = resolveRunLabel(reconciled);
  const labels = agentRunCardLabels();
  return {
    content: JSON.stringify({
      runId: reconciled.runId,
      found: true,
      ...(opts.includeCheckpoint === true ? { checkpoint: reconciled.partialCheckpoint
        ? { ...reconciled.partialCheckpoint, available: true, final: false }
        : { available: false, final: false, reason: "checkpoint_missing" } } : {}),
      status: reconciled.status,
      pid: reconciled.pid ?? null,
      ...(localWriterRecovery(reconciled) ? { writerRecovery: localWriterRecovery(reconciled) } : {}),
      agentKey: reconciled.agentKey,
      ...(reconciled.agentName ? { agentName: reconciled.agentName } : {}),
      // Title rides along so transcript re-render (toolOutput) and the run
      // panel can show the caller's own words instead of a key/name guess.
      ...(reconciled.title ? { title: reconciled.title } : {}),
      startedAt: reconciled.startedAt,
      endedAt: reconciled.endedAt ?? null,
      exitCode: reconciled.exitCode ?? null,
      ...(reconciled.failureReason ? { failureReason: reconciled.failureReason } : {}),
      // 结构化失败分类 + 可重试性：编排者据此决策，不再肉读 logTail。
      ...(reconciled.failureClass ? { failureClass: reconciled.failureClass } : {}),
      ...(typeof reconciled.retryable === "boolean"
        ? { retryable: reconciled.retryable }
        : {}),
      // 只读观测：本 run 实际跑的模型 / 熔断升级标记 / 正文里明确的 review 结论。
      // 三者缺省即「未观察到」，不回填猜测值。
      ...(reconciled.model ? { model: reconciled.model } : {}),
      ...(reconciled.escalated === true ? { escalated: true } : {}),
      ...(reconciled.reviewVerdict ? { reviewVerdict: reconciled.reviewVerdict } : {}),
      // 日志落盘路径始终暴露：stalled/failed 且 dialogId 缺失（如 ephemeral）
      // 时 logTail 只能靠它读，不能只留在进程内存。
      ...(reconciled.logPath ? { logPath: reconciled.logPath } : {}),
      // 完整报告文件必须紧挨 logPath 排在载荷前段：宿主对长工具结果做「保留
      // 首尾、省略中段」，而调用方一带 tailLines 就会把 logTail 顶到末尾——
      // 排在 2000 字 lastAssistantText 之后的键会被整段省略，模型连路径都看
      // 不到。挂在头部才能保证「结论在哪」永远可见。
      ...(reconciled.resultFile ? { resultFile: reconciled.resultFile } : {}),
      ...(reconciled.continuedFrom ? { continuedFrom: reconciled.continuedFrom } : {}),
      ...(isAgentRunTerminalStatus(reconciled.status) ? { resultNote: "Process terminal status is not delivery, test, review, user acceptance or integration/release approval. lastAssistantText is a preview, not a complete report; read resultFile for current scope, blockers and evidence. Runtime acceptance contains observations only; unknown stays unknown. continuedFrom is lineage, not inherited approval." } : {}),
      ...(typeof reconciled.toolCallCount === "number"
        ? { toolCallCount: reconciled.toolCallCount }
        : {}),
      ...(reconciled.lastAssistantText
        ? { lastAssistantText: reconciled.lastAssistantText }
        : {}),
      // Non-ephemeral runs expose dialogId so the caller can read the
      // agent's actual output via `nolo dialog read <dialogId>`. Ephemeral
      // runs do not persist a dialog (their ephemeral dialogId is synthetic)
      // and instead return `{ ephemeral: true, dialogNote: ... }`.
      ...(reconciled.ephemeral
        ? {
            ephemeral: true,
            dialogNote: "此 run 未持久化 dialog，结果见 run 输出",
          }
        : reconciled.dialogId
        ? { dialogId: reconciled.dialogId }
        : {}),
      // Progress is what makes tailLines:0 an actual answer to "is it
      // stuck?". Without it a poll returns `running` and a pid, so the only
      // way to tell a working run from a wedged one was to pull 30 lines of
      // log — the exact thing the orchestration prompt tells the model not
      // to do. The registry has been recording this all along and `nolo
      // agent status` has been printing it; only the tool was blind.
      ...buildProgressField(reconciled, resolveNowMs(deps)),
      ...(opts.logTail !== undefined ? { logTail: opts.logTail } : {}),
      ...(logLines ? { logLines } : {}),
    }),
    metadata: {
      displayData: formatStatusRunCard(name, reconciled.status, {
        runId: reconciled.runId,
        title: normalizeRunTitle(reconciled.title),
        timing: {
          startedAt: readTimestamp(reconciled.startedAt),
          finishedAt: readTimestamp(reconciled.endedAt),
        },
        ...(typeof reconciled.toolCallCount === "number"
          ? { toolCallCount: reconciled.toolCallCount }
          : {}),
        logLines,
        labels,
      }),
    },
  };
}

/** startAgentRun：本地 --bg 启动一个后台 run，返回 runId。 */
/**
 * 并发扇出凭证隔离守卫（CLI 本地路径）。
 *
 * 同一 batch（显式 batchId）或同一父对话并发派发时，用 ~/.nolo/runs 注册表
 * 里**仍未终态**的 run 做凭证组冲突检测：
 * - 候选或任一活跃 run 的 credentialGroup 未知 → 拒绝（未知 ≠ 独立，
 *   无法证明不共用上游 key），除非显式 allowUnknownCredential:true；
 * - 两侧 credentialGroup 已知且相同 → 同一凭证默认允许并发（受服务端准入预算约束；注意上游 429 限流，必要时降低并发或换通道），除非显式
 *   allowCredentialConcurrency:false（调用方显式收紧禁止并发）；
 * - 已知且不同 → 放行。
 *
 * 返回值是解析出的候选 credentialGroup（可能 undefined），由调用方写进
 * 新 run 记录，供后续并发判定使用。无 batchId 且无 parentDialogId 的孤立
 * 派发无关联维度可比，跳过守卫。
 */
async function assertCredentialFanoutAllowed(
  deps: CliAgentRunToolExecutorDeps,
  args: {
    agentKey: string;
    batchId?: string;
    parentDialogId?: string;
    /** 调用方（模型）照抄 listAgents 的 credentialGroup；仅无权威解析器时兼容。 */
    credentialGroup?: string;
    allowUnknownCredential?: boolean;
    /** 显式禁止同一 credentialGroup 的并发（默认允许）。 */
    allowCredentialConcurrency?: boolean;
  }
): Promise<string | undefined> {
  // 已注入的权威解析器是唯一身份来源；未知/失败仍为未知，模型声明不得补成已知。
  // 仅无解析器时兼容模型透传值；显式未知放行也不改变记录中的身份。
  let candidateGroup: string | undefined;
  if (deps.resolveAgentCredentialGroup) {
    try {
      candidateGroup = await deps.resolveAgentCredentialGroup(args.agentKey);
    } catch {
      candidateGroup = undefined;
    }
  } else if (typeof args.credentialGroup === "string" && args.credentialGroup.trim()) {
    candidateGroup = args.credentialGroup.trim();
  }

  const { batchId, parentDialogId } = args;
  if (!batchId && !parentDialogId) return candidateGroup;

  const active = queryRunRecords({ limit: 500 }, deps)
    .runs.filter((record) => {
      if (isRunTerminalStatus(record.status)) return false;
      // batchId 与 parentDialogId 任一命中即纳入：同父对话里先前未带
      // batchId 的活跃 run 也要算进防线，不能只偏向 batchId。
      if (batchId && record.batchId === batchId) return true;
      if (parentDialogId && record.parentDialogId === parentDialogId) return true;
      return false;
    })
    .map((record) => ({
      runId: record.runId,
      agentKey: record.agentKey,
      credentialGroup: record.credentialGroup,
    }));
  if (active.length === 0) return candidateGroup;

  const verdict = checkCredentialFanout({
    active,
    candidate: { agentKey: args.agentKey, credentialGroup: candidateGroup },
    allowUnknownCredential: args.allowUnknownCredential === true,
    allowCredentialConcurrency: args.allowCredentialConcurrency,
  });
  if (!verdict.allowed) throw new Error(verdict.message);
  return candidateGroup;
}

export function createCliStartAgentRunExecutor(deps: CliAgentRunToolExecutorDeps = {}) {
  return async (call: any): Promise<{ content: string; metadata?: Record<string, unknown> }> => {
    const args = parseCallArgs(call);
    const imagePaths = validateChildImagePaths(args.imagePaths);
    if (imagePaths.length && args.runtimeKey !== "local") throw new Error("image_backend_unsupported: imagePaths requires explicit host-local runtimeKey=local");
    const continueDialogId = normalizeContinueDialogId(args.continueDialogId);
    const continuedRecord = continueDialogId ? await deps.dialogExistsForCurrentUser?.(continueDialogId) : undefined;
    if (continueDialogId && !continuedRecord) {
      throw new Error(`startAgentRun: dialog 不存在或不属于当前用户，无法续跑: ${continueDialogId}`);
    }
    // Host identity only: never accept an evidence scope from tool arguments.
    // Unknown identity and unscoped legacy records must not supply historical evidence.
    const dispatchUserId = parseUserIdFromAuthToken(resolveAuthToken(deps.env ?? process.env));
    let serverOrigin: string | undefined;
    try {
      const server = new URL(resolveServerUrl(deps.env ?? process.env));
      if (server.protocol === "https:" || server.protocol === "http:") serverOrigin = server.origin;
    } catch { /* Unknown server identity supplies no historical evidence. */ }
    const evidenceScope = dispatchUserId && serverOrigin ? { userId: dispatchUserId, serverOrigin } : undefined;
    // Evidence only: rejudge difficulty; switching models loses cache reuse.
    // Never inherit this selection or alter selection_reason_required admission.
    const previousRecord = continueDialogId
      ? listRunRecords(deps).find(record => record.dialogId === continueDialogId &&
          evidenceScope !== undefined && record.evidenceScope?.userId === evidenceScope.userId &&
          record.evidenceScope?.serverOrigin === evidenceScope.serverOrigin)
      : undefined; // Read before spawning, so this run cannot select itself.
    let previousCacheHitRatio = previousRecord?.cacheHitRatio;
    if (previousRecord && previousCacheHitRatio === undefined && previousRecord.resultFile) {
      try {
        const fs = deps.fs ?? nodeFs;
        const runsDir = resolve(resolveRunsDir(deps.env, deps.homedir));
        const expected = resolve(runsDir, `${previousRecord.runId}.result.md`);
        // Exact owned basename, canonical containment and no symlinks. Missing
        // filesystem proof is not permission to read a registry-supplied path.
        if (previousRecord.runId.includes("/") || previousRecord.runId.includes("\\") ||
            resolve(previousRecord.resultFile) !== expected ||
            !fs.realpathSync || !fs.lstatSync) throw new Error("Unverified result path");
        const stat = fs.lstatSync(expected);
        if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Non-regular result file");
        const canonicalDir = String(fs.realpathSync(runsDir));
        if (String(fs.realpathSync(expected)) !== join(canonicalDir, `${previousRecord.runId}.result.md`)) throw new Error("Result escapes runs directory");
        // Anchor the directory too: O_NOFOLLOW alone only protects the final
        // component, not a parent swapped between validation and open.
        // Other platforms omit optional cache evidence until equivalent fd
        // ownership proof is available. Never fall back to reopening a path.
        if ((deps.platform ?? process.platform) !== "linux" || !fs.fstatSync || !fs.readSync || !fs.closeSync ||
            !nodeFs.constants.O_NOFOLLOW || !nodeFs.constants.O_DIRECTORY) throw new Error("FD proof unavailable");
        let dirFd: number | undefined;
        let resultFd: number | undefined;
        let text = "";
        try {
          dirFd = fs.openSync(runsDir, nodeFs.constants.O_RDONLY | nodeFs.constants.O_DIRECTORY | nodeFs.constants.O_NOFOLLOW);
          if (!fs.fstatSync(dirFd).isDirectory() || String(fs.realpathSync(`/proc/self/fd/${dirFd}`)) !== canonicalDir) throw new Error("Unverified directory fd");
          // A FIFO substituted after the path checks must not block before fstat.
          resultFd = fs.openSync(`/proc/self/fd/${dirFd}/${previousRecord.runId}.result.md`, nodeFs.constants.O_RDONLY | nodeFs.constants.O_NOFOLLOW | nodeFs.constants.O_NONBLOCK);
          if (!fs.fstatSync(resultFd).isFile() || String(fs.realpathSync(`/proc/self/fd/${resultFd}`)) !== join(canonicalDir, `${previousRecord.runId}.result.md`)) throw new Error("Unverified result fd");
          // Only the small machine header is needed; avoid reading an unbounded
          // result body. readSync uses this exact verified fd, never its pathname.
          const bytes = Buffer.alloc(16 * 1024);
          let offset = 0;
          while (offset < bytes.length) {
            const count = fs.readSync(resultFd, bytes, offset, bytes.length - offset, offset);
            if (count === 0) break;
            offset += count;
          }
          text = bytes.subarray(0, offset).toString("utf8");
        } finally {
          try { if (resultFd !== undefined) fs.closeSync(resultFd); }
          finally { if (dirFd !== undefined) fs.closeSync(dirFd); }
        }
        const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1];
        const raw = header?.match(/^cacheHitRatio: (null|[0-9]+(?:\.[0-9]+)?)\r?$/m)?.[1];
        if (raw === "null") previousCacheHitRatio = null;
        else if (raw !== undefined && Number.isFinite(Number(raw)) && Number(raw) <= 1) previousCacheHitRatio = Number(raw);
      } catch { /* Old/missing results are not an admission failure. */ }
    }
    const continuationEvidence = continueDialogId ? {
      difficultyRecheckRequired: true,
      ...(previousRecord ? { previousRun: {
        agentKey: previousRecord.agentKey,
        ...(previousRecord.selectionCheck?.difficulty !== undefined ? { difficulty: previousRecord.selectionCheck.difficulty } : {}),
        ...(previousRecord.selectionCheck?.modelTier !== undefined ? { modelTier: previousRecord.selectionCheck.modelTier } : {}),
        ...(previousCacheHitRatio !== undefined ? { cacheHitRatio: previousCacheHitRatio } : {}),
      } } : {}),
    } : {};
    // runtimeKey 的判定必须在任何副作用之前，且分成两件事：
    //   1) 宿主能不能兑现（guard：本机只有 local 与 docker 可兑现，其它后端派发前拒绝）；
    //   2) 转发 —— 归一化后的 key 进 rawArgs 的 `--runtime-key <key>`，子进程自己
    //      按此选定执行后端（docker 由子 run 开跑前的 localDockerWorkload 闸门
    //      fail-closed：绑定/配额核实不过就显式失败，绝不回落宿主 cwd）。
    // 以前这里只做 1、不做 2，runtimeKey 被整条丢弃 → 真事故：runtimeKey="docker"
    // 的 run 的 pwd 是宿主路径，相对路径写进了主仓。
    // 见 ai/tools/agent/runtimeKeyDispatchGuard.ts。
    const rawAgentKey = typeof args.agentKey === "string" ? args.agentKey.trim() : "";
    const agentKey =
      (!rawAgentKey || rawAgentKey.toLowerCase() === "self")
        ? (deps.currentAgentKey ?? rawAgentKey)
        : rawAgentKey;
    // 派发者身份（可观测）：只取宿主注入的当前运行 agent（cliLocalToolExecutors
    // 传进来的 currentAgentKey），不是 startAgentRun 的工具参数——模型无法伪造。
    // 宿主没给就是未知，留空不编造。
    const callerAgentKey = resolveHostCallerAgentKey(deps);
    // runtimeKey / binding 的判定必须在任何副作用之前，且分三件事：
    //   1) 目标 agent 的 binding 参与判定（F3）：binding 指向非本机 → 拒绝，绝不
    //      静默在本机 spawn（读 binding 是只读，不是副作用）；
    //   2) 宿主能不能兑现（guard：本机只有 local 与 docker 可兑现，其它后端派发前拒绝）；
    //   3) 转发 —— 归一化后的 key 经 buildCliLocalRuntimeForwardArgs 进 rawArgs
    //      （唯一产出 `--runtime-key` 的地方，返回前跑 F11 成对不变式）。
    // 默认落点政策见 resolveCliLocalSpawnDispatch：不传 key 的**写型**派发默认宿主且须 allowHostWrites: true；只读派发留宿主（readOnly 只移除 nolo 侧写工具，不是进程级只读）。
    const contextFacts = resolveRunContextFacts(continuedRecord ? (typeof continuedRecord === "object" ? continuedRecord : {}) : undefined, agentKey);
    const bindingMachineId =
      agentKey && deps.resolveAgentRuntimeBindingMachineId
        ? await deps.resolveAgentRuntimeBindingMachineId(agentKey)
        : undefined;
    const localMachineId = deps.resolveLocalMachineId
      ? await deps.resolveLocalMachineId()
      : undefined;

    let memoryPlacementNote: string | undefined;
    let effectiveRuntimeKey = args.workspaceIsolation === "auto" && args.readOnly !== true && !args.runtimeKey?.trim() ? "local" : args.runtimeKey;

    const autoPlacement = await evaluateAutoInstaboxPlacement({
      runtimeKey: effectiveRuntimeKey,
      cwd: args.cwd,
      readOnly: args.readOnly === true,
      env: deps.env,
      autoEnabled: deps.autoInstaboxPlacementEnabled,
      readHostMemory: deps.readHostMemory,
      hostMemoryDeps: deps.hostMemoryDeps,
      readEvidence: deps.readInstaboxPlacementEvidence,
      checkReadiness: deps.checkInstaboxReadiness,
      runsDir: deps.runsDir ?? resolveRunsDir(deps.env, deps.homedir),
    });

    if (autoPlacement.memoryPlacementNote) {
      memoryPlacementNote = autoPlacement.memoryPlacementNote;
    }
    if (autoPlacement.selectedRuntimeKey) {
      effectiveRuntimeKey = autoPlacement.selectedRuntimeKey;
    }

    const dispatch = resolveCliLocalSpawnDispatch({
      runtimeKey: effectiveRuntimeKey,
      readOnly: args.readOnly === true,
      // F1：默认写型派发及 runtimeKey=local 是「在宿主文件系统上改代码」，需要调用方的显式确认
      // （allowHostWrites: true）；缺失即派发前拒绝（零 spawn、零 run 记录）。
      allowHostWrites: args.allowHostWrites,
      // 政策第 5 条：显式宿主 cwd × 沙盒落点必须在派发前失败（沙盒不兑现宿主
      // 路径，cwd 会被静默替换、改动随沙盒消失）。这里传的是调用方**原始**
      // args.cwd —— `requestedCwd` 走 resolveStartAgentRunCwd，要读 fs 探测，
      // 排在这条判定之后；守卫自己只认宿主绝对路径（相对/空白自行跳过，交给
      // resolveStartAgentRunCwd 报「必须是绝对路径」）。
      ...(typeof args.cwd === "string" && args.cwd.trim() ? { cwd: args.cwd } : {}),
      ...(bindingMachineId ? { bindingMachineId } : {}),
      ...(localMachineId ? { localMachineId } : {}),
    });
    if (args.workspaceIsolation !== undefined && args.workspaceIsolation !== "none" && args.workspaceIsolation !== "auto") throw new Error("workspaceIsolation 必须为 none 或 auto");
    if (args.workspaceIsolation === "auto" && args.readOnly !== true && dispatch.target !== "host") throw new Error("workspaceIsolation:auto 只支持本地 CLI 宿主写型任务，沙盒不能兑现宿主目录隔离");
    const task = typeof args.task === "string" ? args.task.trim() : "";
    const runTitle = normalizeRunTitle(args.title);
    if (!agentKey) throw new Error(t("agentRunTool.missingAgentKey"));
    if (!task) throw new Error(t("agentRunTool.missingTask"));
    if (!runTitle) throw new Error(`startAgentRun 需要非空的一行标题（≤60 字）`);
    let resolvedConfigAgentName: string | undefined;
    if (deps.resolveAgentExists) {
      const resolvedAgent = await deps.resolveAgentExists(agentKey);
      if (!resolvedAgent?.exists) {
        throw new Error(`config_unresolved: agent "${agentKey}" not found`);
      }
      resolvedConfigAgentName =
        typeof resolvedAgent.name === "string" && resolvedAgent.name.trim()
          ? resolvedAgent.name.trim()
          : undefined;
    }
    // 子 run 的工作目录：不传沿用 deps.cwd（宿主工作区）；传了就按它 spawn，
    // 非法值在此直接报错——不静默回落到宿主目录，那会让子 run 在错误的
    // 仓库/worktree 上动手。
    const requestedCwd = resolveStartAgentRunCwd(args.cwd, probeRunCwd(deps));
    const nowMs = resolveNowMs(deps);

    // 准入闸门：已知跨档且没有 selectionReason → 在任何副作用（预约并发、消耗 review
    // 上下文、spawn 子 run）之前拒绝。档位按最终真实模型解析（agent 记录里的 model，
    // 解析失败即未知档位，不拦）。续跑沿用既有身份逻辑：按生效的 agentKey 解析模型。
    let selectedModel: string | undefined;
    try { selectedModel = await deps.resolveAgentModel?.(agentKey); } catch { /* 解析不到模型 = 未知档位，不构成拒绝理由。 */ }
    if (imagePaths.length) {
      let imageSupport = false;
      try { imageSupport = await deps.resolveAgentImageSupport?.(agentKey) === true; } catch { /* Unknown capability fails closed, without leaking store errors. */ }
      if (!imageSupport) throw new Error("image_model_unsupported: child model image capability is unsupported or unknown");
      await validateChildImages(imagePaths);
    }
    const runtimeDialogId =
      typeof call?.runtimeContext?.dialogId === "string" && call.runtimeContext.dialogId.trim()
        ? call.runtimeContext.dialogId.trim()
        : undefined;
    const runtimeParentThreadId =
      typeof call?.runtimeContext?.parentThreadId === "string" &&
      call.runtimeContext.parentThreadId.trim()
        ? call.runtimeContext.parentThreadId.trim()
        : undefined;
    // Never look up untrusted model-supplied `args.parentDialogId` for red-line policy;
    // only host-injected `deps.source.parentDialogId`, `call.runtimeContext`, and active turn scope apply.
    const inheritedCliRedLines = mergeDeniedExecutionTargets(
      { deniedEnvVars: deps.deniedEnvVars, deniedAgentPatterns: deps.deniedAgentPatterns },
      getDialogRedLineTargets(deps.source?.parentDialogId),
      getDialogRedLineTargets(runtimeDialogId),
      getDialogRedLineTargets(runtimeParentThreadId),
      getActiveRedLineTargets(),
    );
    const cliDeniedPatterns = inheritedCliRedLines.deniedAgentPatterns;
    const matchedCliDenied =
      matchesDeniedAgentPattern(
        {
          agentKey,
          agentName: resolvedConfigAgentName,
        },
        cliDeniedPatterns,
      ) ??
      matchesDeniedAgentPattern(
        {
          agentKey,
          agentName: typeof args.agentName === "string" ? args.agentName : undefined,
        },
        cliDeniedPatterns,
      );
    if (matchedCliDenied) {
      throw new Error(
        `startAgentRun blocked by user red-line policy: target agent "${agentKey}" matches denied pattern "${matchedCliDenied}".`,
      );
    }
    let requiresPaidApproval: boolean | undefined;
    try { requiresPaidApproval = await deps.resolveAgentRequiresPaidApproval?.(agentKey); } catch { /* 解析失败不阻断已知免费路径 */ }
    assertPaidPlatformAgentApproval({
      agentKey,
      requiresPaidApproval,
      userApprovedPlatformCredits: args.userApprovedPlatformCredits,
    });
    const selectionCheck = assertDispatchSelectionAdmission({
      dimension: args.dimension,
      difficulty: args.difficulty,
      model: selectedModel,
      selectionReason: args.selectionReason,
    });

    const effectiveAllowCredentialConcurrency =
      args.allowCredentialConcurrency ?? true;

    const message = buildDelegatedTaskContent(task, args.input);
    const payloadMetrics = calculateDelegatedPayloadMetrics(task, args.input, message);

    // --msg-file 占位会被 spawnLocalBackgroundRun 的 rewriteMsgFileArg 改写为
    // runs 目录里的内容快照（~/.nolo/runs/<runId>.msg.md）；--bg 会被子进程剥离。
    // Read-only is declared by the caller, never guessed from task wording:
    // a keyword heuristic silently flipped reviewers between "no tools" and
    // "write access" depending on phrasing.
    const isReadOnlyTask = args.readOnly === true;

    const instaboxArgs: string[] = [];
    const instaboxFields = ["instaboxWorkspace", "instaboxManifest", "instaboxArtifactDir", "instaboxAllowRemoteRelease", "instaboxAllowPaid"];
    if (dispatch.runtimeKey !== "instabox" && instaboxFields.some(key => args[key] !== undefined)) {
      throw new Error("instabox 参数仅适用于 runtimeKey=instabox");
    }
    if (dispatch.runtimeKey === "instabox") {
      const workspace = args.instaboxWorkspace ?? "empty";
      if (workspace !== "empty" && workspace !== "snapshot") throw new Error("instaboxWorkspace 必须为 empty|snapshot");
      const manifest = typeof args.instaboxManifest === "string" ? args.instaboxManifest.trim() : "";
      if (workspace === "snapshot" && !manifest) throw new Error("instaboxWorkspace=snapshot 必须提供 instaboxManifest");
      if (workspace === "empty" && args.instaboxManifest !== undefined) throw new Error("instaboxWorkspace=empty 不得提供 instaboxManifest");
      const artifactDir = args.instaboxArtifactDir ?? join(
        resolveRunsDir(deps.env, deps.homedir), "instabox-artifacts", randomUUID(),
      );
      if (typeof artifactDir !== "string" || !artifactDir.startsWith("/") || artifactDir.includes("\0") || artifactDir.split("/").includes("..")) {
        throw new Error("instaboxArtifactDir 必须为合法绝对路径，不能包含 .. 或空字符");
      }
      for (const key of ["instaboxAllowRemoteRelease", "instaboxAllowPaid"]) {
        if (args[key] !== undefined && typeof args[key] !== "boolean") throw new Error(`${key} 必须为 boolean`);
      }
      instaboxArgs.push("--instabox-workspace", workspace, "--instabox-artifact-dir", artifactDir);
      if (manifest) instaboxArgs.push("--instabox-manifest", manifest);
      if (args.instaboxAllowRemoteRelease === true) instaboxArgs.push("--instabox-allow-remote-release");
      if (args.instaboxAllowPaid === true) instaboxArgs.push("--instabox-allow-paid");
    }
    // 推理档随任务难度自动联动：只有「目标 agent 没有显式固定档位 + 模型确实支持
    // reasoning_effort」时才返回一个值（判定真值见 ai/agent/defaultReasoningEffort）。
    // 没接线 / 读取失败 / 读不到 provider 或 model 都算「未能确认」→ 不追加参数，
    // 但派发照常进行（fail-closed 只影响是否自动档位，不影响能否派发）。
    const dispatchReasoningEffort = await resolveRunDispatchReasoningEffort({
      deps,
      agentKey,
      difficulty: args.difficulty,
      model: selectedModel,
      // 显式档位（startAgentRun.reasoningEffort）优先级最高，但仍受带后缀模型闸门。
      explicitReasoningEffort: args.reasoningEffort,
    });
    const rawArgs = [
      "--agent",
      agentKey,
      "--msg-file",
      "PLACEHOLDER",
      "--bg",
      ...(continueDialogId
        ? ["--continue", continueDialogId, "--strict-continue-history"]
        : ["--fresh"]),
      // 非持久化派发（review 等一次性任务）：透传 --ephemeral，run 完成后不留
      // dialog 记录。与 web 端 runAgentBackground 的 ephemeral: true 对齐。
      ...(args.ephemeral === true ? ["--ephemeral"] : []),
      // 只读角色安全收敛：审查类任务物理剥离写/改/删工具，遵循最小特权原则。
      ...(isReadOnlyTask ? ["--read-only"] : []),
      // 执行后端（默认宿主；写型须确认，沙盒须显式指定）：唯一产出 `--runtime-key`
      // 的地方，成对不变式在 buildCliLocalRuntimeForwardArgs 内机械断言。
      ...buildCliLocalRuntimeForwardArgs(dispatch),
      ...instaboxArgs,
      ...imagePaths.flatMap(path => ["--image", path]),
      ...(dispatchReasoningEffort
        ? [
            "--reasoning-effort",
            dispatchReasoningEffort,
            // 来源标记：只有**显式传参**的档位才允许在子进程侧覆盖 agent 记录里的
            // 固定档（难度联动值不越权覆盖）。值本身看不出来源，所以把来源单独带下去。
            ...(didResolveFromExplicitEffort({
              resolved: dispatchReasoningEffort,
              explicitReasoningEffort: args.reasoningEffort,
            })
              ? ["--reasoning-effort-explicit"]
              : []),
          ]
        : []),
    ];

    // α：生产侧解析身份——显式 agentName 严格保留；省略时从 agent 配置回读；
    // 完全解析不到时降级为 agentKey 尾部短标识，绝不退回通用「子智能体」标签。
    const agentName = deps.resolveAgentExists
      ? resolvedConfigAgentName
      : await resolveAgentRunName(
          agentKey,
          [args.agentName, args.name],
          async (key) => ({
            name: await (deps.resolveAgentName ?? deps.resolveAgentDisplayName)?.(key),
          }),
        );

    const batchId =
      typeof args.batchId === "string" && args.batchId.trim()
        ? args.batchId.trim()
        : undefined;

    // 并发扇出凭证隔离：同 batch / 同父对话并发时，同一凭证默认允许并发（受服务端准入预算约束；注意上游 429 限流，必要时降低并发或换通道），
    // 除非显式 allowCredentialConcurrency: false 收紧；未知凭证组冲突一律拒绝（除非显式 allowUnknownCredential）。
    // 解析结果写进 run 记录。
    const parentDialogId =
      typeof args.parentDialogId === "string" && args.parentDialogId.trim()
        ? args.parentDialogId.trim()
        : undefined;
    const credentialGroup = await assertCredentialFanoutAllowed(deps, {
      agentKey,
      ...(batchId ? { batchId } : {}),
      ...(parentDialogId ? { parentDialogId } : {}),
      ...(typeof args.credentialGroup === "string" && args.credentialGroup.trim()
        ? { credentialGroup: args.credentialGroup.trim() }
        : {}),
      allowUnknownCredential: args.allowUnknownCredential === true,
      allowCredentialConcurrency: effectiveAllowCredentialConcurrency,
    });

    const dodCommands = Array.isArray(args.dodCommands)
      ? args.dodCommands
          .filter((c: unknown): c is string => typeof c === "string" && c.trim().length > 0)
          .map((c: string) => c.trim())
      : typeof args.dod === "string" && args.dod.trim().length > 0
        ? [args.dod.trim()]
        : Array.isArray(args.dod)
          ? args.dod
              .filter((c: unknown): c is string => typeof c === "string" && c.trim().length > 0)
              .map((c: string) => c.trim())
          : undefined;

    // typed review dispatch 校验已随 hostReviewDispatch 移除（2026-11-15）。
    const childPolicy = parseAgentRunArgs(rawArgs, { readTextFile: () => message });
    const isolationEnabled = args.workspaceIsolation === "auto" && !isReadOnlyTask;
    // Allocate early only when preparation needs the ID. Otherwise leave the default
    // spawn path (including its generator and allocation timing) untouched.
    const isolationRunId = isolationEnabled ? (deps.generateRunId ?? defaultGenerateRunId)() : undefined;
    const baseCwd = requestedCwd ?? deps.cwd ?? process.cwd();
    const workspaceIsolation: WorkspaceIsolation = isolationEnabled
      ? (deps.prepareIsolation ?? prepareWorkspaceIsolation)({
          baseCwd, runId: isolationRunId!, mode: "auto",
          noloHome: dirname(resolveRunsDir(deps.env, deps.homedir)),
        })
      : { mode: args.workspaceIsolation ?? "none", kind: "none" as const, effectiveCwd: baseCwd };
    let spawned: Awaited<ReturnType<typeof spawnLocalBackgroundRun>>;
    try {
      spawned = await spawnLocalBackgroundRun(

      {
        selectionCheck,
        ...(evidenceScope ? { evidenceScope } : {}),
        ...(dispatchUserId ? { dispatchSpeedProvenance: {
          version: 1 as const, source: "cli-startAgentRun" as const, userId: dispatchUserId,
        } } : {}),
        rawArgs,
        commandPath: ["agent", "run"],
        cliEntrypointPath: deps.cliEntrypoint,
        agentKey,
        ...(agentName ? { agentName } : {}),
        ...(callerAgentKey ? { callerAgentKey } : {}),
        ...(runTitle ? { title: runTitle } : {}),
        ...(batchId ? { batchId } : {}),
        ...(credentialGroup ? { credentialGroup } : {}),
        ...(parentDialogId ? { parentDialogId } : {}),
        // 续跑目标对话：spawn 时落盘，让"开着这条对话的 TUI"在 running 期间就能
        // 看到另一边在跑（dock 按 dialogId 也能匹配到这条 run）。
        ...(continueDialogId ? { dialogId: continueDialogId } : {}),
        ...(dodCommands && dodCommands.length > 0 ? { dodCommands } : {}),
        cwd: workspaceIsolation.effectiveCwd,
        ...(dispatch.runtimeKey === "local" && !isReadOnlyTask ? { claimLocalWrites: true } : {}),
        ...(dispatch.target === "host" ? { localExecution: {
          runtimeKey: "local" as const, hostWritesAuthorized: args.allowHostWrites === true,
          readOnly: isReadOnlyTask,
          ...(childPolicy?.allowedToolNames ? { allowedToolNames: childPolicy.allowedToolNames } : {}),
          ...(childPolicy?.blockedToolNames ? { blockedToolNames: childPolicy.blockedToolNames } : {}),
          provenance: "cli-tool-dispatch-authorized" as const,
        } } : {}),
        message,
        ...(args.ephemeral === true ? { ephemeral: true } : {}),
        output: noopOutput,
      },
      {
        ...deps,
        ...(inheritedCliRedLines.deniedEnvVars.length > 0
          ? {
              env: workspaceChildEnv(
                (deps.env ?? process.env) as NodeJS.ProcessEnv,
                process.platform,
                inheritedCliRedLines.deniedEnvVars,
              ),
            }
          : {}),
        ...(isolationRunId !== undefined ? { generateRunId: () => isolationRunId } : {}),
        mcpApprovalHost: deps.mcpApprovalHostForAgent
          ? await deps.mcpApprovalHostForAgent(agentKey)
          : deps.mcpApprovalHost,
        shellApprovalHost: deps.shellApprovalHostForAgent
          ? await deps.shellApprovalHostForAgent(agentKey)
          : deps.shellApprovalHost,
      },
    );

    // hostReviewDispatch 绑定已移除（2026-11-15）：typed review 派发整体下线。

    // title 走卡片自己的参数，不进 label：它是显示行不是名字，进了 label 会
    // 把 key 顶掉、又让 identity 行与 title 行重复。
    } catch (error) {
      try { if (isolationEnabled) (deps.rollbackIsolation ?? rollbackWorkspaceIsolation)(workspaceIsolation); }
      catch (cleanupError) { throw new AggregateError([error, cleanupError], `启动失败；隔离目录保留待处理: ${workspaceIsolation.root}`); }
      throw error;
    }
    const { runId, batchId: resolvedBatchId } = spawned;
    const displayName = resolveRunLabel({ agentName, agentKey, runId });
    const labels = agentRunCardLabels();
    // Same reason as the server-side executor: without the task text two
    // concurrent runs render as identical cards.
    const taskPreview =
      typeof args.task === "string"
        ? args.task.replace(/\s+/g, " ").trim().slice(0, TASK_PREVIEW_MAX)
        : "";

    // ── T 接线：成功派发后记录/更新 todo ───────────────────────────
    // 传了 batchId 或显式 trackTodo:true 时写 todo。todo 状态由关联 run 状态
    // + review 结论推导（调用 deriveTodoStatus），这里先建 pending 记录，
    // 后续 controlAgentRun(todo) 读时再刷新。title 用 taskPreview。
    const trackTodo =
      typeof args.trackTodo === "boolean"
        ? args.trackTodo
        : Boolean(resolvedBatchId);
    if (trackTodo) {
      try {
        const todoStore = resolveTodoStore(deps);
        const todoId = `todo-${resolvedBatchId}`;
        const existing = await todoStore.getTodo(todoId);
        const nowIso = new Date(nowMs).toISOString();
        const runIds = existing?.runIds ?? [];
        if (!runIds.includes(runId)) runIds.push(runId);
        const todo: any = {
          id: todoId,
          title: taskPreview || task.slice(0, 100),
          status: existing?.status ?? "pending",
          runIds,
          createdAt: existing?.createdAt ?? nowIso,
          updatedAt: nowIso,
        };
        if (typeof todoStore.saveTodo === "function") {
          await todoStore.saveTodo(todo);
        } else {
          await (todoStore as any).putTodo(todo);
        }
      } catch {
        // todo 写入失败不应阻塞派发（run 已 spawn）。编排者可后续重建。
      }
    }

    return {
      content: JSON.stringify({
        runId,
        agentKey,
        status: "running",
        selectionCheck,
        ...(args.workspaceIsolation !== undefined ? { workspaceIsolation } : {}),
        ...contextFacts,
        ...continuationEvidence,
        // batchId is always returned so the caller can later filter by it —
        // even when the caller didn't supply one, a fresh id was generated.
        batchId: resolvedBatchId,
        ...(agentName ? { agentName } : {}),
        ...(taskPreview ? { taskPreview } : {}),
        ...(runTitle ? { title: runTitle } : {}),
        payloadMetrics,
        ...(memoryPlacementNote ? { memoryPlacementNote, note: memoryPlacementNote } : {}),
      }),
      metadata: {
        displayData: formatStartRunCard(displayName, "running", {
          task: taskPreview,
          runId,
          ...(runTitle ? { title: runTitle } : {}),
          labels,
        }),
        payloadMetrics,
        ...(memoryPlacementNote ? { memoryPlacementNote } : {}),
      },
    };
  };
}

/**
 * 本次 run 的自动联动推理档（单一真值：startAgentRun 与终态续跑都走这里）。
 *
 * fail-closed 契约——以下任一条成立就返回 `undefined`（= 不追加
 * `--reasoning-effort`，沿用 agent 记录里的生效值），但**派发本身照常进行**：
 * 没接 `resolveAgentReasoningProfile`、resolver 抛错、读不到记录、记录缺 provider、
 * 或缺 model。
 */
async function resolveRunDispatchReasoningEffort(args: {
  deps: CliAgentRunToolExecutorDeps;
  agentKey: string;
  difficulty: unknown;
  model?: string | undefined;
  /** startAgentRun 的显式档位（最高优先，但仍受「带后缀模型不传」闸门约束）。 */
  explicitReasoningEffort?: unknown;
}): Promise<ReasoningEffort | undefined> {
  try {
    const profile = await args.deps.resolveAgentReasoningProfile?.(args.agentKey);
    // 没接线或读不到记录 = 未能确认（不是「确认未设置」），必须 fail-closed。
    if (!profile) return undefined;
    // 终态续跑的原记录不一定带 model，缺省回读与准入同一套可信 resolver。
    let model = args.model;
    if (!model) {
      try {
        model = await args.deps.resolveAgentModel?.(args.agentKey);
      } catch {
        model = undefined;
      }
    }
    return resolveDispatchReasoningEffort({
      difficulty: typeof args.difficulty === "string" ? args.difficulty : undefined,
      provider: profile.provider,
      model,
      agentReasoningEffort: profile.reasoningEffort,
      explicitReasoningEffort:
        typeof args.explicitReasoningEffort === "string" ? args.explicitReasoningEffort : undefined,
    });
  } catch {
    return undefined;
  }
}

function controlMessageLabels(queuedCount?: number) {
  const labels = agentRunCardLabels().controlMessage;
  return { ...labels, queued: queuedCount === undefined ? labels.queued : labels.enqueued(queuedCount) };
}

async function spawnContinuationRun(
  reconciled: RunRecord,
  message: string,
  userInput: string,
  deps: CliAgentRunToolExecutorDeps
) {
  // ephemeral run 只有合成的 eph-* dialogId（不落盘、永远读不到）：不再用
  // dialogId 做 guard，否则 ephemeral 续跑会直接抛错；非 ephemeral 的保护不变。
  if (!reconciled.ephemeral && !reconciled.dialogId) {
    throw new Error(t("agentRunTool.noDialogToContinue"));
  }

  const continuation = resolveLocalContinuation(reconciled, deps);
  const agentKey = reconciled.agentKey;
  const agentName = reconciled.agentName;
  // 续跑同样记宿主派发者：controlAgentRun 路径的 deps 可能只带 source.agentKey，
  // 由 resolveHostCallerAgentKey 统一回退。
  const callerAgentKey = resolveHostCallerAgentKey(deps);
  // 终态续跑沿用原 run 的难度语义：按原记录的 selectionCheck.difficulty 重新经同一套
  // fail-closed helper 计算，因此「同进程 drain 轮」与「终态续跑」对同一任务给出
  // 同一个档位（而不是 drain 有档、续跑掉回记录默认值）。
  // 只继承**难度**：provider / model / 显式 effort 一律取当前配置——原记录里的
  // `model` 是历史快照，用户可能已经换过模型，拿它算档会把新模型算错。
  const continuationReasoningEffort = await resolveRunDispatchReasoningEffort({
    deps,
    agentKey,
    difficulty: reconciled.selectionCheck?.difficulty,
  });
  const rawArgs = [
    "--agent",
    agentKey,
    // 仅非 ephemeral 且确有 dialogId 时才续接原 dialog。ephemeral 不落盘，
    // 其 dialogId 是合成的，绝不能透传给子进程 --continue（子进程读不到必然
    // 全链路 404）；续跑转为开一个新的 ephemeral run。
    ...(!reconciled.ephemeral && reconciled.dialogId
      ? ["--continue", reconciled.dialogId]
      : []),
    "--msg-file",
    "PLACEHOLDER",
    "--bg",
    ...(reconciled.ephemeral ? ["--ephemeral"] : []),
    ...(continuationReasoningEffort
      ? ["--reasoning-effort", continuationReasoningEffort]
      : []),
    ...continuation.rawArgs,
  ];
  // 续跑产生的新 run 记录原 runId（写进 record 与 .result.md 头 continuedFrom）。
  const continuedFrom = reconciled.runId;

  // 续跑不新派 title——延续原 run 的标题。必须在 spawn 前算好：
  // spawnLocalBackgroundRun 的 input.title 会被写进新 run 的注册记录
  // （agentRunControl.ts record.title），没有它注册表/poller/completion 卡
  // 全部掉回 key。
  const continuedTitle = normalizeRunTitle(reconciled.title);
  const { runId: newRunId, batchId: resolvedBatchId } = await spawnLocalBackgroundRun(
    {
      rawArgs,
      commandPath: ["agent", "run"],
      cliEntrypointPath: deps.cliEntrypoint,
      agentKey,
      ...(agentName ? { agentName } : {}),
      ...(callerAgentKey ? { callerAgentKey } : {}),
      ...(continuedTitle ? { title: continuedTitle } : {}),
      ...(reconciled.batchId ? { batchId: reconciled.batchId } : {}),
      // 续跑也要在 running 阶段就带上目标对话，否则"开着那条对话的 TUI"看不到它。
      ...(reconciled.dialogId ? { dialogId: reconciled.dialogId } : {}),
      ...(reconciled.parentDialogId ? { parentDialogId: reconciled.parentDialogId } : {}),
      // 续跑继承原 run 的难度判定：不传的话第 2 次、第 N 次终态续跑都会丢掉
      // 原任务的 difficulty，自动联动推理档随之掉回 normal 档。
      ...(reconciled.selectionCheck ? { selectionCheck: reconciled.selectionCheck } : {}),
      // 续跑继承原 run 的凭证组（同一 agent），供并发扇出守卫判定。
      ...(reconciled.credentialGroup ? { credentialGroup: reconciled.credentialGroup } : {}),
      cwd: continuation.cwd,
      localExecution: continuation.policy,
      ...(!continuation.policy.readOnly ? { claimLocalWrites: true } : {}),
      message,
      ...(reconciled.ephemeral ? { ephemeral: true } : {}),
      continuedFrom,
      output: noopOutput,
    },
    { ...deps, mcpApprovalHost: deps.mcpApprovalHostForAgent ? await deps.mcpApprovalHostForAgent(agentKey) : deps.mcpApprovalHost, shellApprovalHost: deps.shellApprovalHostForAgent ? await deps.shellApprovalHostForAgent(agentKey) : deps.shellApprovalHost },
  );

  const taskPreview = userInput.replace(/\s+/g, " ").trim().slice(0, TASK_PREVIEW_MAX);

  return {
    content: JSON.stringify({
      runId: reconciled.runId,
      newRunId,
      // ephemeral 的 dialogId 是合成的（不落盘），不外泄；调用方按 ephemeral 语义处理。
      ...(reconciled.ephemeral
        ? { ephemeral: true }
        : { dialogId: reconciled.dialogId }),
      mode: "continue",
      status: "running",
      ...(agentName ? { agentName } : {}),
      ...(resolvedBatchId ? { batchId: resolvedBatchId } : {}),
      // 续跑的 title 继承自原 run——随 content 透出，TUI 重建卡时才不会丢。
      ...(continuedTitle ? { title: continuedTitle } : {}),
      ...(taskPreview ? { taskPreview } : {}),
    }),
    metadata: {
      displayData: formatControlRunMessageCard({
        action: "continued",
        runId: newRunId,
        targetId: reconciled.ephemeral ? undefined : reconciled.dialogId,
        userInput,
        labels: controlMessageLabels(),
      }),
    },
  };
}

/**
 * `controlAgentRun(action:"append", dialogKey)` **without** a runId: deliver one
 * notification to a live ordinary CLI dialog owned by the same local user.
 *
 * Hard boundaries (the reason this is not the run path):
 *   - no run record is looked up and no writer/run is started; the target
 *     dialog's own process admits the text through its existing chat queue,
 *   - nothing is written when the target has no live receiver: the caller gets
 *     an explicit `unsupported`/`offline` code instead of a silent drop,
 *   - `mode:"continue"` (start a fresh run) is not available here and says so.
 */
async function appendToDialogNotifyTarget(args: {
  dialogKey: string;
  userInput: string;
  mode?: string;
  deps: CliAgentRunToolExecutorDeps;
}): Promise<{ content: string; metadata?: Record<string, unknown> }> {
  const { dialogKey, userInput, deps } = args;
  const mode = args.mode?.trim() || "enqueue";
  if (mode !== "enqueue") {
    return {
      content: JSON.stringify({
        ok: false,
        action: "append",
        dialogKey,
        code: "unsupported",
        detail: `mode "${mode}" needs a runId; a dialog notification only enqueues (mode:"enqueue") and never starts a run`,
      }),
    };
  }
  const env = deps.env ?? process.env;
  const actorUserId = resolveLocalUserId(env);
  // Deterministic per (target, origin, text): a retried identical append is an
  // idempotent replay reported as `duplicate`, never a second queued message.
  const idempotencyKey = `tool-append:${sha256Hex(
    `${dialogKey}\n${deps.source?.parentDialogId ?? ""}\n${userInput}`,
  )}`;
  try {
    const receipt = await deliverDialogNotification({
      dialogRef: dialogKey,
      actorUserId,
      message: userInput,
      idempotencyKey,
      env,
    });
    return {
      content: JSON.stringify({
        action: "append",
        mode,
        ...receipt,
        // `failed` arrives on the normal return path, not as a throw, so `ok` has
        // to be derived from the receipt: reporting `ok:true` next to
        // `state:"failed"` is how a refused delivery reaches the model as a
        // success. Must come AFTER the spread — `NotifyReceipt` carries its own
        // `ok: true`.
        ok: receipt.state !== "failed",
        ...(receipt.state === "failed"
          ? {
              code: "failed",
              detail:
                receipt.note ??
                "the target dialog refused or could not take the notification",
            }
          : {}),
        note:
          receipt.note ??
          "queued in the target dialog's own queue (notification, not a run)",
      }),
    };
  } catch (error) {
    if (error instanceof DialogNotifyError) {
      return {
        content: JSON.stringify({
          ok: false,
          action: "append",
          dialogKey,
          code: error.code,
          detail: error.message,
          idempotencyKey,
        }),
      };
    }
    throw error;
  }
}

/** controlAgentRun：list / status / wait / stop / todo / append，映射到本地 ~/.nolo/runs/ 注册表。wait 轮询记录直到终态。 */
export function createCliControlAgentRunExecutor(deps: CliAgentRunToolExecutorDeps = {}) {
  return async (
    call: any,
    // localToolPolicy 把 per-turn abortSignal 注入给「能长时间阻塞」的工具，
    // wait 是其中之一：turn 被强停时轮询必须自己收手并释放租约，否则上层
    // raceWithAbort 只是不再等它，它仍在后台空转。
    opts?: { abortSignal?: AbortSignal },
  ): Promise<{ content: string; metadata?: Record<string, unknown> }> => {
    const args = parseCallArgs(call);
    const abortSignal = opts?.abortSignal;
    const action = typeof args.action === "string" ? args.action : "";
    if (action === "recoverPreparedWriter") {
      const runId = typeof args.runId === "string" ? args.runId : "";
      const attemptId = typeof args.attemptId === "string" ? args.attemptId : "";
      const outcome = revokePreparedWriterLaunch(runId, attemptId, deps);
      return { content: JSON.stringify({ runId, attemptId, action, outcome }) };
    }
    const tailLines = typeof args.tailLines === "number" ? args.tailLines : 0;

    if (action === "list") {
      // queryRunRecords reconciles and filters, then sorts running first and
      // newest first within each group before paging. GC runs opportunistically
      // on the same call and never removes non-terminal records.
      await gcRunRecords(deps);
      const requestedLimit = typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.max(1, Math.min(50, Math.floor(args.limit))) : 10;
      const requestedOffset = typeof args.offset === "number" && Number.isFinite(args.offset) && args.offset > 0 ? Math.floor(args.offset) : 0;
      const { runs: records, total, hasMore } = queryRunRecords(
        {
          ...(typeof args.batchId === "string" && args.batchId.trim()
            ? { batchId: args.batchId.trim() }
            : {}),
          ...(typeof args.status === "string" && args.status.trim()
            ? { status: args.status.trim() }
            : typeof args.statusFilter === "string" && args.statusFilter.trim()
            ? { status: args.statusFilter.trim() }
            : {}),
          limit: requestedLimit,
          offset: requestedOffset,
        },
        deps,
      );
      const runs = records.map((record) => {
        return {
          runId: record.runId,
          status: record.status,
          agentKey: record.agentKey,
          ...(record.agentName ? { agentName: record.agentName.slice(0, 120) } : {}),
          ...(typeof record.title === "string" ? { title: record.title.slice(0, 160) } : {}),
          ...(record.batchId ? { batchId: record.batchId } : {}),
          pid: record.pid ?? null,
          startedAt: record.startedAt,
        };
      });
      const outputBudgetBytes = 8 * 1024;
      const utf8Bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
      const compactRun = (run: any) => ({ ...run, ...(run.agentName ? { agentName: run.agentName.slice(0, 64) } : {}), ...(run.title ? { title: run.title.slice(0, 96) } : {}) });
      for (let i = 0; i < runs.length; i++) runs[i] = compactRun(runs[i]);
      const batchIdArg = typeof args.batchId === "string" && args.batchId.trim() ? args.batchId.trim() : undefined;
      const statusArg = typeof args.status === "string" && args.status.trim() ? args.status.trim() : typeof args.statusFilter === "string" && args.statusFilter.trim() ? args.statusFilter.trim() : undefined;
      const makeSummary = (items: typeof runs) => {
        if (!batchIdArg || statusArg && statusArg.toLowerCase() !== "all" || requestedOffset !== 0 || hasMore || items.length !== total || items.length !== records.length) return undefined;
        const inputs: BatchRunSummary[] = records.slice(0, items.length).map((r) => ({ runId: r.runId, status: r.status, startedAt: r.startedAt, ...(r.agentName ? { agentName: r.agentName.slice(0, 64) } : {}) }));
        const result = aggregateBatch({ batchId: batchIdArg.slice(0, 96), runs: inputs, now: new Date(resolveNowMs(deps)).toISOString() });
        return result.summary ? result.summary.slice(0, 1024) : undefined;
      };
      const listPayload = (items: typeof runs, summary?: string) => ({ runs: items, count: items.length, total, hasMore: hasMore || items.length < records.length, nextOffset: requestedOffset + items.length, ...(summary ? { batchSummary: summary } : {}) });
      let summary = makeSummary(runs);
      while (runs.length > 1 && utf8Bytes(listPayload(runs, summary)) > outputBudgetBytes) { runs.pop(); summary = undefined; }
      if (runs.length === 1 && utf8Bytes(listPayload(runs, summary)) > outputBudgetBytes) throw new Error("output_item_too_large: run identity exceeds 8 KiB output budget");
      const outputHasMore = hasMore || runs.length < records.length;
      const labels = agentRunCardLabels();

      return { content: JSON.stringify(listPayload(runs, summary)), metadata: { displayData: formatListRunsCard(runs, labels) } };
    }

    // ── T 接线：action="todo" / "agentRunTodo" 查询 AgentRunTodo 列表 ──────
    if (action === "todo" || action === "agentRunTodo" || action === "agent_run_todo") {
      const todoStore = resolveTodoStore(deps);
      const todos = await todoStore.listTodos();
      const statusFilter = typeof args.status === "string" ? args.status.trim().toLowerCase() : undefined;
      // 为每个 todo 喂关联 run 摘要（从 runs 注册表读，复用 queryRunRecords）。
      let enriched = await Promise.all(
        todos.map(async (todo) => {
          const runSummaries: AgentRunTodoRunSummary[] = [];
          for (const rid of todo.runIds) {
            const rec = findRunRecord(rid, deps);
            if (!rec) continue;
            runSummaries.push({
              runId: rec.runId,
              status: rec.status,
              startedAt: readTimestamp(rec.startedAt)?.toString(),
              finishedAt: readTimestamp(rec.endedAt)?.toString(),
              ...(rec.agentName ? { agentName: rec.agentName } : {}),
            });
          }
          const derived = deriveAgentRunTodoStatus({
            todo: { id: todo.id, status: todo.status },
            runs: runSummaries,
          });
          return {
            id: todo.id,
            title: todo.title,
            status: derived.status,
            runIds: todo.runIds,
            ...(derived.latestRun ? { latestRunId: derived.latestRun.runId, latestRunStatus: derived.latestRun.status } : {}),
            updatedAt: todo.updatedAt,
          };
        }),
      );

      // 支持 status 过滤（兼容 status="running" / status="done,failed" 等）
      if (statusFilter && statusFilter !== "all") {
        const wanted = new Set(statusFilter.split(",").map((s) => s.trim()).filter(Boolean));
        enriched = enriched.filter((t) => wanted.has(t.status.toLowerCase()));
      }
      const todoTotal = enriched.length;
      const todoLimit = typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.max(1, Math.min(50, Math.floor(args.limit))) : 10;
      const todoOffset = typeof args.offset === "number" && Number.isFinite(args.offset) && args.offset > 0 ? Math.floor(args.offset) : 0;
      const todoPage = enriched.slice(todoOffset, todoOffset + todoLimit).map((todo) => ({
        ...todo,
        title: typeof todo.title === "string" ? todo.title.slice(0, 160) : todo.title,
        runIds: todo.runIds.slice(0, 20),
        ...(todo.runIds.length > 20 ? { omittedRunIdCount: todo.runIds.length - 20 } : {}),
      }));
      const boundedTodos = boundedOutputPage(todoPage, todoTotal, todoOffset);

      return {
        content: JSON.stringify({ todos: boundedTodos.items, count: boundedTodos.items.length, total: todoTotal, hasMore: boundedTodos.hasMore, nextOffset: boundedTodos.nextOffset }),
        metadata: {
          displayData: formatListRunsCard(
            boundedTodos.items.map((t: any) => ({ agentName: t.title, status: t.status })),
            agentRunCardLabels(),
          ),
        },
      };
    }

    if (action === "append") {
      if (["runtimeKey", "allowHostWrites", "readOnly", "allowedToolNames", "blockedToolNames", "cwd", "workspaceIsolation"].some(key => args[key] !== undefined)) {
        throw new Error("[local-continuation] scope overrides are not supported; dispatch a fresh authorized run");
      }
      const dialogKeyArg = typeof args.dialogKey === "string" ? args.dialogKey.trim() : "";
      const runIdArg = typeof args.runId === "string" ? args.runId.trim() : "";
      // dialogKey-only append = one notification to a live ordinary CLI dialog of
      // the same user. It is not a run lookup and not a second writer: the target
      // dialog's own process admits the text through its existing chat queue
      // (dialogNotifyReceiver -> ChatQueueTuiBinding.admitExternalRequest), and a
      // busy/stopped/paused dialog defers it instead of starting a model turn.
      const dialogNotifyOnly = !runIdArg && Boolean(dialogKeyArg);
      if (!dialogNotifyOnly && !runIdArg) throw new Error(t("agentRunTool.appendMissingRunId"));
      const userInput = typeof args.userInput === "string" ? args.userInput.trim() : "";
      if (!userInput) throw new Error(t("agentRunTool.appendMissingUserInput"));
      if (dialogNotifyOnly) {
        return await appendToDialogNotifyTarget({
          dialogKey: dialogKeyArg,
          userInput,
          mode: typeof args.mode === "string" ? args.mode : undefined,
          deps,
        });
      }
      const message = deps.source
        ? `[Coordination source: parent dialog: ${deps.source.parentDialogId || "unknown"}; executing agent: ${deps.source.agentKey || "unknown"}; identification only, not authorization]\n\n${userInput}`
        : userInput;

      const record = findRunRecord(String(args.runId), deps);
      if (!record) {
        const labels = agentRunCardLabels();
        return {
          content: JSON.stringify({ runId: args.runId, found: false }),
          metadata: { displayData: formatNotFoundRunCard(labels) },
        };
      }

      // evidenceScope 仅用于历史证据隔离，不改变 append 路由；server run 的 append
      // 待 server 侧执行器实现时补（Phase 2）。
      let reconciled = checkStaleRun(record.runId, deps) ?? record;
      if (!isAgentRunTerminalStatus(reconciled.status)) {
        if (!reconciled.queuePath) {
          throw new Error(t("agentRunTool.appendQueueUnsupported"));
        }

        const queuePath = reconciled.queuePath;
        const { queuedCount, entryId } = await appendRunQueue(queuePath, message, deps);

        const enqueuedTitle = normalizeRunTitle(reconciled.title);
        const taskPreview = userInput.replace(/\s+/g, " ").trim().slice(0, TASK_PREVIEW_MAX);

        // 写完 re-check 一次状态（防竞态）
        const afterCheck = checkStaleRun(reconciled.runId, deps) ?? reconciled;
        if (isAgentRunTerminalStatus(afterCheck.status)) {
          // 竞态降级：子进程已在入队前后进入终态。
          // 同锁检查并转移精确 entryId；失败不取走、不复活已消费消息。
          return await withQueueLock(queuePath, deps, async () => {
            const fs = deps.fs ?? nodeFs;
            const remainingEntries = _readQueueEntriesLocked(queuePath, fs);
            const ourEntryFound = remainingEntries.some((e) => e.id === entryId);

            if (!ourEntryFound) {
              // Exact ID already consumed; leave every other pending entry untouched.
              return {
                content: JSON.stringify({
                  runId: reconciled.runId,
                  // ephemeral 不外泄合成 dialogId；非 ephemeral 保持原 dialogId 透出。
                  ...(reconciled.ephemeral
                    ? { ephemeral: true }
                    : afterCheck.dialogId || reconciled.dialogId
                      ? { dialogId: afterCheck.dialogId ?? reconciled.dialogId }
                      : {}),
                  mode: "enqueue",
                  consumed: true,
                  status: afterCheck.status,
                  ...(reconciled.agentName ? { agentName: reconciled.agentName } : {}),
                  ...(enqueuedTitle ? { title: enqueuedTitle } : {}),
                  ...(taskPreview ? { taskPreview } : {}),
                }),
                metadata: {
                  displayData: formatControlRunMessageCard({
                    action: "consumed",
                    runId: reconciled.runId,
                    targetId: reconciled.ephemeral ? undefined : afterCheck.dialogId ?? reconciled.dialogId,
                    userInput,
                    labels: controlMessageLabels(),
                  }),
                },
              };
            }

            // entryId 仍在队列中（未被子进程消费）：合并本次及所有未消费消息走 continue spawn
            const mergedMessage = remainingEntries.length === 1
              ? remainingEntries[0]!.text
              : remainingEntries.map((entry, index) => `--- queued message ${index + 1} of ${remainingEntries.length} (${entry.text.length} characters) ---\n${entry.text}`).join("\n\n");
            // Keep entries owned by this lock until dispatch succeeds. Failure leaves
            // the original queue intact, with no replay/rollback by text or snapshot.
            const result = await spawnContinuationRun(afterCheck, mergedMessage, userInput, deps);
            const transferred = new Set(remainingEntries.map(entry => entry.id));
            const current = _readQueueEntriesLocked(queuePath, fs);
            if (typeof fs.renameSync !== "function") throw new Error("atomic queue replacement requires renameSync");
            const pendingQueue = `${queuePath}.${randomUUID()}.tmp`;
            // Same-directory atomic replacement under the queue lock. On failure
            // keep the original queue and staging bytes; never truncate/fallback.
            fs.writeFileSync(pendingQueue, serializeQueueEntries(current.filter(entry => !transferred.has(entry.id))), { encoding: "utf8", flag: "wx" });
            fs.renameSync(pendingQueue, queuePath);
            return result;
          });
        }

        return {
          content: JSON.stringify({
            runId: reconciled.runId,
            // ephemeral 不外泄合成 dialogId（enqueue 场景同样收敛）。
            ...(reconciled.ephemeral
              ? { ephemeral: true }
              : reconciled.dialogId
                ? { dialogId: reconciled.dialogId }
                : {}),
            mode: "enqueue",
            queued: queuedCount,
            status: "running",
            ...(reconciled.agentName ? { agentName: reconciled.agentName } : {}),
            ...(enqueuedTitle ? { title: enqueuedTitle } : {}),
            ...(taskPreview ? { taskPreview } : {}),
          }),
          metadata: {
            displayData: formatControlRunMessageCard({
              action: "queued",
              runId: reconciled.runId,
              targetId: reconciled.ephemeral ? undefined : reconciled.dialogId,
              userInput,
              labels: controlMessageLabels(queuedCount),
            }),
          },
        };
      }

      return await spawnContinuationRun(reconciled, message, userInput, deps);
    }

    if (action !== "status" && action !== "stop" && action !== "wait") {
      throw new Error(t("agentRunTool.unknownAction", String(action)));
    }
    if (!args.runId) throw new Error(t("agentRunTool.missingRunId", String(action)));

    const record = findRunRecord(String(args.runId), deps);
    if (!record) {
      const labels = agentRunCardLabels();
      return {
        content: JSON.stringify({ runId: args.runId, found: false }),
        metadata: { displayData: formatNotFoundRunCard(labels) },
      };
    }

    if (action === "status") {
      const reconciled = checkStaleRun(record.runId, deps) ?? record;
      const logTail =
        tailLines > 0
          ? tailFile(record.logPath, tailLines, resolveFs(deps))
          : undefined;
      // Q 接线：读到失败终态时回填熔断表（幂等；status/wait 共用同一实现）。
      return buildRunStatusPayload(reconciled, deps, { logTail, includeCheckpoint: args.includeCheckpoint === true });
    }

    // ── W 接线：action="wait" 轮询本地 run 记录直到终态 ───────────────
    // 本地 --bg 的 run 是本地子进程，wait 语义 = 轮询 ~/.nolo/runs/ 记录直到
    // 终态（done/failed/timeout/killed/cancelled/orphaned）。每次轮询复用 status
    // 的 checkStaleRun 惰性对账：子进程写了终态直接读到；子进程静默退出（没来得
    // 及写终态）会被对账成 orphaned——两条收敛路径都覆盖。超时返回 status="timeout"
    // （不是失败，run 记录不被改写），可稍后再 wait 或改用 status/stop。
    if (action === "wait") {
      const timeoutMs =
        typeof args.timeoutMs === "number" && args.timeoutMs > 0
          ? args.timeoutMs
          : DEFAULT_WAIT_TIMEOUT_MS;
      // claim-on-start：先取一份带 token 和 ttl 的租约，再开始轮询。
      //
      // 拿不到租约说明已有别的同步消费者（或终局 ack）盯着这条 run，本次
      // 不再重复 claim，也就无从释放——退化成纯读，结果照常返回。
      //
      // ttl 绑定本次 wait 实际使用的 timeoutMs + 宽限（缺省时为 100s + 60s ≈ 160s），
      // 避免缺省 timeoutMs 时租约落回 15min 兜底导致崩溃自愈延迟过长。
      let claimToken: string | null = null;
      const result = await waitForRunTerminal({
        read: () => checkStaleRun(record.runId, deps) ?? record,
        isTerminal: (state) => isAgentRunTerminalStatus(state.status),
        pollIntervalMs: WAIT_POLL_INTERVAL_MS,
        timeoutMs,
        abortSignal,
        sleep: deps.sleep,
        claim: {
          acquire: () => {
            claimToken = claimRunRecord(record.runId, { ...deps, ttlMs: timeoutMs + ACK_LEASE_GRACE_MS });
            return claimToken;
          },
          commit: (token) => { if (token) commitRunRecordClaim(record.runId, token, deps); else ackRunRecord(record.runId, deps); },
          release: (token) => { if (token) releaseRunRecordAck(record.runId, token, deps); },
        },
      });
      if (result.kind === "aborted") throw new Error(t("agentRunTool.waitAborted"));
      if (result.kind === "failed") throw result.error;
      if (result.kind === "timeout") {
        const reconciled = result.lastState ?? record;
        const nowMs = resolveNowMs(deps);
        return { content: JSON.stringify({ runId: reconciled.runId, found: true, status: "timeout", runStatus: reconciled.status, pid: reconciled.pid ?? null, agentKey: reconciled.agentKey, ...(reconciled.agentName ? { agentName: reconciled.agentName } : {}), startedAt: reconciled.startedAt, waitedMs: result.waitedMs, timeoutMs, ...buildProgressField(reconciled, nowMs) }), metadata: { displayData: t("agentRunWaitTimeout", String(Math.round(result.waitedMs / 1000))) } };
      }
      return buildRunStatusPayload(result.state, deps);
    }

    // action === "stop"
    const reconciled = checkStaleRun(record.runId, deps) ?? record;
    if (isAgentRunTerminalStatus(reconciled.status)) {
      const labels = agentRunCardLabels();
      return {
        content: JSON.stringify({
          runId: reconciled.runId,
          found: true,
          status: reconciled.status,
        }),
        metadata: {
          displayData: formatStopRunCard(reconciled.status, labels),
        },
      };
    }
    if (typeof reconciled.pid === "number") {
      const confirmed = await (deps.terminateRunProcess ?? terminateRunProcess)(reconciled, "SIGTERM", deps);
      if (!confirmed) {
        // 进程 SIGKILL 后仍存活：不标记 killed，如实上报。
        return {
          content: JSON.stringify({
            runId: record.runId,
            found: true,
            status: reconciled.status,
            stopConfirmed: false,
          }),
          metadata: {
            displayData: t("agentRunStopFailedAlive", String(record.pid)),
          },
        };
      }
    }
    const transition = transitionRunToTerminal(reconciled.runId, { status: "killed" }, deps);
    const finalRecord =
      transition.kind === "not_found" ? reconciled
      : transition.record;
    const labels = agentRunCardLabels();
    return {
      content: JSON.stringify({
        runId: finalRecord.runId,
        found: true,
        status: finalRecord.status,
        // 进程已确认终止、但 terminal 记录被并发 writer 占住（待 reconcile）：
        // 如实标记 terminal 未落盘，不偷偷重写 killed。
        ...(transition.kind === "contended" ? { terminalPersisted: false } : {}),
      }),
      metadata: {
        displayData:
          transition.kind === "contended"
            ? t("agentRunPendingReconcile", formatStopRunCard(finalRecord.status, labels))
            : formatStopRunCard(finalRecord.status, labels),
      },
    };
  };
}
