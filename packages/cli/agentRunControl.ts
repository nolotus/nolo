import { attachMcpApprovalHost, type McpApprovalHost } from "./mcp/mcpApprovalTransport";
import { getHostRuntimeExecutable, HOST_RUNTIME_CONTENT_IDENTITY, resolveExactRuntimeEntrypoint, RuntimeVersionMismatchError, AGENT_RUN_PROTOCOL, type RunStartupPhase } from "./agentRunProtocol";
import type { SelectionCheck } from "../ai/agent/dispatchSelectionPolicy";
import { resolveModelTier } from "../ai/agent/dispatchSelectionPolicy";
import type { DispatchSpeedProvenance } from "../ai/agent/dispatchSpeedProvenance";
import type { LocalRunAcceptance } from "./agentRunLocalWorkspace";
import { attachShellApprovalHost, type ShellApprovalHost } from "./client/originShellApprovalTransport";
import { parseStructuredReview, structuredReviewVerdict } from "./client/reviewVerdict";
// Local background agent run control plane.
//
// Provides a small registry under ~/.nolo/runs/ and the commands that
// manage it: ps, status, logs, stop, kill. The registry is intentionally
// simple (one json file + one log file per run) so it can be inspected
// with ordinary shell tools.

import { redactLogLines, REDACTED_CREDENTIAL } from "../core/redactLogLines";
import { shortAgentKey } from "../ai/tools/agent/agentRunName";
import { normalizeRunTitle } from "../ai/tools/agent/runTitle";
import { hostname as nodeHostname, homedir as nodeHomedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

import type { ChildProcess, SpawnOptions } from "node:child_process";
import * as nodeFs from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { execFileSync as nodeExecFileSync, spawn as nodeSpawn } from "node:child_process";
import { isCompiledBinary, resolveCliEntrypointPath } from "./cliEnvHelpers";
import {
  formatHostMemoryLine,
  readHostMemory,
  type HostMemorySnapshot,
} from "./client/hostMemory";
import { reserveHostMemory, type HostMemoryReservationFs, type MemoryReservationHandle } from "./client/hostMemoryReservation";
import { buildResultFileContent } from "./agentRunResultFile";
import type { CacheRunUsageSummary } from "../ai/token/cacheRunSummary";
import { isAgentRunTerminalStatus as sharedIsAgentRunTerminalStatus } from "../ai/tools/agent/agentRunDisplayHelpers";
import {
  classifyRunFailure,
  type RunFailureClass,
} from "../ai/tools/agent/runFailureClass";

type EnvLike = Record<string, string | undefined>;
type OutputLike = { write(chunk: string): unknown };

import type { LocalAgentLoopEvent } from "../agent-runtime/localLoop";
export type { LocalAgentLoopEvent };
import { findPowerShellExecutable } from "agent-runtime/workspaceShell";

export type RunActivity = {
  lastEventAt: string;
  // Historical run records may not include this field.
  lastProgressAt?: string;
  lastToolNames?: string[];
  inFlight: { kind: "llm" | "tool"; name: string; sinceMs: number } | null;
  counters: { llmCalls: number; toolCalls: number; fileEdits: number };
  updatedAt: string;
};

import type { DoDCommandResult } from "./agentRunDoD";

export type RunStatus = "running" | "done" | "failed" | "timeout" | "killed" | "orphaned";

/**
 * 终态正文里可识别的 review 结论。与 `client/reviewVerdict.ts` 的严格闸门
 * （`Verdict` = APPROVE|BLOCK，要求完整分级段）不同：这里是**只读观测**，
 * 允许 WARNING，且只在正文有明确声明时才落盘。判定优先复用正式结构化审查
 * 协议（`parseStructuredReview` + `structuredReviewVerdict`），非结构化正文
 * 只回退到保守的独立结论行扫描。
 */
export type RunReviewVerdict = "APPROVE" | "WARNING" | "BLOCK";

/** 独立结论行：整行只有一个 token（可被列表/引用/强调/反引号包裹），大小写不敏感。 */
const STANDALONE_VERDICT_RE = /^(APPROVE|WARNING|BLOCK)$/i;
/** 具名结论行：`结论：APPROVE` / `结论: **BLOCK**` / `VERDICT: WARNING`。 */
const LABELED_VERDICT_RE = /^(?:结论|判定|VERDICT)\s*[:：]\s*(APPROVE|WARNING|BLOCK)$/i;
/** 独立交接标记行：整行只有 `need_escalation`。 */
const STANDALONE_ESCALATION_RE = /^need_escalation$/i;
/** 带说明的交接标记：`need_escalation: 根因超出 brief`（独立行开头）。 */
const ESCALATION_WITH_DETAIL_RE = /^need_escalation\s*[:：]\s*\S/i;
/** 具名交接标记：`状态：need_escalation 因为…` / `status: need_escalation`。 */
const LABELED_ESCALATION_RE = /^(?:状态|结论|判定|status|escalation|escalated)\s*[:：]\s*need_escalation\b/i;

/** 去掉列表/引用标记与强调、反引号、引号包裹，用于识别「整行只有一个结论」。 */
function stripVerdictDecoration(line: string): string {
  return line
    .replace(/^\s*(?:[-*+>]|\d+[.)])\s*/, "")
    // 只剥 `*`/反引号/引号：不能全局删 `_`，否则 `need_escalation` 会被改成
    // `needescalation`，snake_case 标记直接失效。
    .replace(/[*`"']/g, "")
    .replace(/^_+|_+$/g, "")
    .trim();
}

/** 前导缩进列宽：空格 +1，Tab 按 4 列制表位向上取整（CommonMark 口径）。 */
function leadingColumns(line: string): number {
  let col = 0;
  for (const ch of line) {
    if (ch === " ") col += 1;
    else if (ch === "\t") col += 4 - (col % 4);
    else break;
  }
  return col;
}

/**
 * 只保留「作者自己的断言行」：剥掉 Markdown 代码围栏（含其内容）与引用行
 * （`^>`）。围栏里是被讨论/示例的文本，引用行是别人的话，都不构成本次
 * run 的结论 —— 让 `> need_escalation`、``` 示例 ``` 不误触发观测字段。
 *
 * 缩进按列宽判定（空格 +1，Tab 按 4 列制表位）：CommonMark 只允许前导列宽
 * ≤3 的行开启/闭合顶层面板围栏，列宽 ≥4 的行是缩进代码块 —— 围栏外不算断言，
 * 围栏内也绝不提前闭合围栏。
 *
 * 围栏按 CommonMark 口径配平：开启围栏记住字符（` 或 ~）与长度 n≥3，
 * 闭合围栏必须**同字符、长度 ≥ n、行尾无其他非空白字符**。所以四反引号
 * 围栏里出现三反引号示例不会被提前闭合。
 */
function assertionLines(text: string): string[] {
  const kept: string[] = [];
  let fence: { char: string; length: number } | null = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const indent = leadingColumns(rawLine);
    const content = rawLine.replace(/^[ \t]*/, "");
    if (fence) {
      // 围栏内：缩进 ≥4 列的行是围栏内容，不是闭合。
      if (indent >= 4) continue;
      if (new RegExp(`^\\${fence.char}{${fence.length},}\\s*$`).test(content)) fence = null;
      continue;
    }
    // 缩进 ≥4 列：缩进代码块（不是断言，也不能当开栏）。
    if (indent >= 4) continue;
    const open = /^(`{3,}|~{3,})/.exec(content);
    if (open) {
      fence = { char: open[1][0], length: open[1].length };
      continue;
    }
    if (/^>/.test(content)) continue;
    kept.push(rawLine);
  }
  return kept;
}

/**
 * 整段文本是合法 JSON（对象、数组、基本值均可）时返回 `{ value }`，否则 undefined。
 * 只要整段解析为合法 JSON 就跳过逐行文本扫描，避免多行格式化 JSON 对象或数组内的嵌套字段误触发。
 */
function parseWholeTextJson(text: string): { value: unknown } | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  try {
    return { value: JSON.parse(trimmed) };
  } catch {
    return undefined;
  }
}

/**
 * 从终态正文派生只读观测字段（纯函数，无 IO）。
 *
 * - `escalated`：只认明确交接标记（独立行 `need_escalation`、
 *   `need_escalation: <说明>`、`状态：need_escalation`，以及整段顶层 JSON 对象的
 *   `status === "need_escalation"`）。正文里提到该词（如
 *   「无需返回 need_escalation，已修复。」）、引用行、代码围栏示例、被讨论的
 *   JSON 字段或 JSON 数组元素都不算。
 * - `reviewVerdict`：优先按正式结构化审查协议（`reviewVerdict.ts`）计算；
 *   协议解析失败（invalid）或非审查协议的整段合法 JSON 直接省略，仅 legacy 文本回退到独立结论行扫描。
 *   识别不到或互相矛盾 → 省略（不猜）。
 */
export function deriveRunFinalObservation(text?: string): {
  escalated: boolean;
  reviewVerdict?: RunReviewVerdict;
} {
  if (typeof text !== "string" || !text.trim()) return { escalated: false };
  const lines = assertionLines(text);
  // 整段是合法 JSON 时绝不回退逐行扫描，仅当顶层是对象且 status === "need_escalation" 才判升级。
  const wholeJson = parseWholeTextJson(text);
  const escalated = wholeJson
    ? (typeof wholeJson.value === "object" &&
        wholeJson.value !== null &&
        !Array.isArray(wholeJson.value) &&
        (wholeJson.value as Record<string, unknown>).status === "need_escalation")
    : lines.some((line) => {
      const bare = stripVerdictDecoration(line);
      return STANDALONE_ESCALATION_RE.test(bare) ||
        ESCALATION_WITH_DETAIL_RE.test(bare) ||
        LABELED_ESCALATION_RE.test(bare);
    });

  // 1) 有正式结构化审查结果时以它为准（程序计算，不采信正文自报）。
  const structured = parseStructuredReview(text);
  if (structured.kind === "structured") {
    return { escalated, reviewVerdict: structuredReviewVerdict(structured.review) };
  }
  // 1b) 协议体存在但无效（invalid），或整段是合法 JSON 但非审查协议 → 省略，不回退文本模式。
  if (structured.kind === "invalid" || wholeJson) return { escalated };

  // 2) 回退：只扫描独立结论行，不扫正文里的子串。
  const found = new Set<RunReviewVerdict>();
  for (const line of lines) {
    const bare = stripVerdictDecoration(line);
    const hit = LABELED_VERDICT_RE.exec(bare) ?? STANDALONE_VERDICT_RE.exec(bare);
    if (!hit) continue;
    found.add(hit[1].toUpperCase() as RunReviewVerdict);
  }
  // 矛盾即无结论：不替作者选一个。
  if (found.size !== 1) return { escalated };
  return { escalated, reviewVerdict: [...found][0] };
}

export type RunFailureReason =
  | "runtime_version_mismatch"
  | "runtime_protocol_mismatch"
  | "startup_failed"
  | "history_integrity"
  | "stalled"
  | "provider_rate_limited"
  | "provider_error"
  | "config_unresolved"
  | "cancelled";

/** Host adapter facts only. Missing/unknown facts never authorize adoption or continuation. */
export type LocalExecutionRequest = {
  runtimeKey: "local";
  hostWritesAuthorized: boolean;
  readOnly: boolean;
  allowedToolNames?: string[];
  blockedToolNames?: string[];
  provenance: "cli-command-authorized" | "cli-tool-dispatch-authorized";
};
export type RunExecution = { state: "unknown"; reason: "missing-host-facts" } | {
  state: "known";
  kind: "host-local";
  runtimeKey: "local";
  device: { kind: "localhost"; hostname: string; platform: NodeJS.Platform };
  canonicalCwd: string;
  worktree?: { root: string; gitDir: string; commonDir: string };
  permissions: { hostWritesAuthorized: boolean; readOnly: boolean; allowedToolNames?: string[]; blockedToolNames?: string[] };
  provenance: LocalExecutionRequest["provenance"];
  owner: { state: "unknown" } | {
    state: "verified"; pid: number; startedAt: string; source: "parent-native";
    linux?: { bootId: string; startTicks: string };
  };
};

export type RunRecord = {
  /** Host-derived identity scope for read-only continuation evidence; absent on legacy records. */
  evidenceScope?: { userId: string; serverOrigin: string };
  dispatchSpeedProvenance?: DispatchSpeedProvenance;
  runId: string;
  pid?: number;
  agentKey: string;
  agentName?: string;
  /**
   * 派发者身份：宿主注入的「当前运行这条 run 的 agent」，只用于可观测/归因。
   * 唯一来源是宿主上下文（CLI 侧 `deps.currentAgentKey`），**不是**模型可填的
   * 工具参数，也不从 task 正文/标题猜。缺失 = 未知（绝不编造默认值）；self
   * 派发时与 `agentKey` 相等。
   */
  callerAgentKey?: string;
  /** 派发时调用方给的短标题（展示用）；缺省 = 没有，绝不从任务正文猜。 */
  title?: string;
  cwd?: string;
  /** Host-derived local writer claim; terminal status alone never releases it. */
  execution?: RunExecution;
  writerLaunch?: { protocol: "fenced-launch-v1"; attemptId: string; phase: "prepared" | "granted" | "revoked" };
  /** Parent-native publication intent, not a child/env assertion. */
  ownerPublication?: { state: "pending" | "complete"; parent: Extract<Extract<RunExecution, { state: "known" }>["owner"], { state: "verified" }> };
  /** Same-lock confirmed death evidence retained before PID is cleared. */
  ownerDeath?: { pid: number; processStartedAt?: string; processIdentity?: RunRecord["processIdentity"]; executionOwner?: Extract<RunExecution, { state: "known" }>["owner"]; confirmedAt: string };
  localWriterClaim?: { cwd: string; worktree?: { root: string; gitDir: string }; state: "held" | "released" };
  msgFile?: string;
  startedAt: string;
  timeoutMs?: number;
  status: RunStatus;
  exitCode?: number;
  endedAt?: string;
  /** High-level typed failure cause on terminal failure / stall / cancel. */
  startup?: { protocol: string; phase: RunStartupPhase };
  processExit?: { code: number | null; signal: string | null };
  failureReason?: RunFailureReason;
  /**
   * 结构化失败分类（history_integrity / rate_limited / provider_error / stalled / tool_error /
   * unknown），终态写入时由 classifyRunFailure 推导；编排者据此决定换通道 /
   * 冷却重试 / 调整 brief，不再肉读 logTail。取消类终态（killed）无此字段。
   */
  failureClass?: RunFailureClass;
  /** 盲目重试（不改 brief/不换通道）是否有意义；与 failureClass 同次写入。 */
  retryable?: boolean;
  /**
   * 本 run 所属凭证组（spawn 时由父进程解析 agent 配置写入）。
   * 缺失 = 凭证归属**未知**（不是「独立」），并发扇出守卫按未知处理。
   */
  credentialGroup?: string;
  /** Number of tool calls executed before the run failed/stalled/ended. */
  toolCallCount?: number;
  /** Truncated last assistant text produced before failure/stall. */
  lastAssistantText?: string;
  /** append/continue 产生的新 run 所续接的原 runId（拿不到则缺省）。 */
  continuedFrom?: string;
  /**
   * 完整最终报告落盘路径（`<runsDir>/<runId>.result.md`）。lastAssistantText
   * 只留 2000 字摘要；长报告读这个文件，不要解析带 ANSI 的 .log。
   */
  resultFile?: string;
  /**
   * 终态写回：本 run 实际解析到的模型 ID（run 进程收尾自报，trim 后非空才写）。
   * 缺失 = 未知，绝不编造默认值。
   */
  model?: string;
  /**
   * 终态写回：最终正文明确写了 `need_escalation`（`\bneed_escalation\b/i`）。
   * 只记「正文出现了这个熔断升级标记」这一观测事实；缺省 = 未观察到。
   */
  escalated?: boolean;
  /**
   * 终态写回：最终正文里出现的高置信 review 结论声明
   * （`结论：APPROVE`、独立行 `APPROVE`、JSON `"verdict": "APPROVE"` 等）。
   * 识别不到或相互矛盾时缺省 —— 不猜、不从语义推断。
   */
  reviewVerdict?: RunReviewVerdict;
  /** Exact publisher-owned files; no directory scan or arbitrary-path GC. */
  resultArtifacts?: Array<{
    publisher: "run-result-v1";
    path: string;
    kind: "pending" | "bak";
    dev: string;
    ino: string;
    sha256: string;
  }>;
  /** Bounded observation evidence, never a successful/final result. */
  partialCheckpoint?: {
    final: false;
    source: "local-run.text-delta";
    updatedAt: string;
    /** Text belongs to this LLM round, not necessarily activity.inFlight. */
    sourceRound?: number;
    currentLlmRound?: number;
    text: string;
    truncated: boolean;
    redacted: number;
  };
  /**
   * 本次 run 实际消耗的平台积分（本地进程收尾时自报，sumPlatformCredits 口径，
   * 只含 billing_unit === "credits" 的平台计费轮）。缺省 = 该 run 没有平台计费
   * （自有 API / 订阅制）。dock 行显示「⚡ x.xx」用。
   */
  credits?: number;
  logPath: string;
  queuePath?: string;
  dialogId?: string;
  /**
   * Parent dialog id that spawned this run (the orchestrator's own dialog,
   * NOT the run's own dialog). Persisted at spawn time so a local TUI session
   * can filter "runs belonging to this conversation" the same way the web
   * adapter filters by parentThreadId. Optional — background runs spawned
   * outside any dialog (e.g. `nolo agent run` from a shell) leave it unset.
   */
  parentDialogId?: string;
  note?: string;
  /** Batch id for grouping related runs; auto-generated when not supplied. */
  batchId?: string;
  /** Dispatch evidence only; never inherited as continuation admission. */
  cacheHitRatio?: number | null;
  cacheCachedTokens?: number | null;
  /**
   * 本 run 的输入 token 总量（`cacheUsage.input_tokens`，各次调用相加，含命中
   * 部分）。缺省 = 未知（该 run 没有 provider 调用，或旧记录未写该字段）。
   * 只读观测字段，不参与计费。
   */
  inputTokens?: number;
  /** 本 run 的输出 token 总量（`cacheUsage.output_tokens`）。缺省 = 未知。 */
  outputTokens?: number;
  /**
   * 本次 run 生效的模型档位：`selectionCheck.modelTier` 优先，否则按已解析的
   * `model` 推导（ai/agent/dispatchSelectionPolicy）。缺省 = 未知（旧记录 /
   * 无法判档的模型），绝不写 `"unknown"` 冒充已判档。
   */
  modelTier?: string;
  selectionCheck?: SelectionCheck;
  /** Timestamp the record was reconciled to a terminal status (orphaned). */
  reconciledAt?: string;
  /** OS-reported start time of the spawned process, when the platform exposes it. */
  processStartedAt?: string;
  processIdentity?: "verified" | "unverified";
  activity?: RunActivity;
  /** DoD commands to verify when run reaches terminal state. */
  dodCommands?: string[];
  /**
   * DoD 验收结果，收尾时与终态一起写入（见 finalizeRunRecord）。
   *
   * 刻意和 status 同一次写入：一条只说 done、不带验收结论的记录会让编排者
   * 把「进程退出码 0」当成「活干对了」。`dodCommands` 声明过就必须等结论
   * 一起落盘，哪怕终态因此晚出现几秒。
   */
  dodResults?: DoDCommandResult[];
  /** Git HEAD commit hash at spawn time. */
  spawnHead?: string;
  /**
   * True 表示该 run 处于已被同步消费者 claim、或结果已被最终消费（终局 ack）的状态。
   *
   * 有 ackLease 且未过期时表示「有人在尝试同步读它」；ackLease 被删且 ack:true
   * 时表示「结果已正式交付，claim 从此不可再释放」。
   */
  ack?: boolean;
  /**
   * 同步消费者（controlAgentRun wait）对这条 run 的租约。
   *
   * 只有 ack 这个布尔时，claim 既没有主也没有期限：一个被 abort 孤儿化的
   * 旧 wait 稍后醒来会删掉「别人的」claim，而进程被硬杀则让 claim 永久粘在
   * 磁盘上、这条 run 的完成永远没人来收。租约把两者都关掉——release 必须
   * 出示自己的 token，过期的租约任何读者都可以视为不存在。
   */
  ackLease?: {
    /** 持有者标识；release 时不匹配则说明租约已易主，不得删除。 */
    token: string;
    /** 租约获取时刻（epoch ms）。 */
    claimedAt: number;
    /** 租约有效期（ms）；超过即视为失效，无需任何人来清理。 */
    ttlMs: number;
  };
  /** True when run does not persist a child dialog. */
  ephemeral?: boolean;
};

/**
 * Terminal run statuses. `orphaned` is a terminal status reached when a run
 * record still claims `running` but its pid no longer exists (process was
 * killed / OOM'd / crashed without writing back a terminal status).
 *
 * 跨模块一致性：此集合与共享层 `agentRunDisplayHelpers.AGENT_RUN_TERMINAL_STATUSES`
 * 是同一份真值（B/D1/T 三方均从共享层 `isAgentRunTerminalStatus` 派生）。
 * 本集合保留为 CLI RunStatus 类型的编译期约束；运行时判定委托共享层，
 * 避免两份集合漂移（reviewer 指出的"同一概念两个名字"根因）。
 */
export const RUN_TERMINAL_STATUSES = new Set<RunStatus>([
  "done",
  "failed",
  "timeout",
  "killed",
  "orphaned",
]);

export function isRunTerminalStatus(status: string | undefined): boolean {
  return sharedIsAgentRunTerminalStatus(status);
}

export type FsLike = {
  mkdirSync: typeof nodeFs.mkdirSync;
  writeFileSync: typeof nodeFs.writeFileSync;
  readFileSync: typeof nodeFs.readFileSync;
  readdirSync: typeof nodeFs.readdirSync;
  existsSync: typeof nodeFs.existsSync;
  openSync: typeof nodeFs.openSync;
  closeSync?: typeof nodeFs.closeSync;
  fstatSync?: typeof nodeFs.fstatSync;
  readSync?: typeof nodeFs.readSync;
  unlinkSync: typeof nodeFs.unlinkSync;
  /** Optional: enables directory removal for lock release when present. */
  rmdirSync?: typeof nodeFs.rmdirSync;
  /** Optional: enables append writes to queue files when present. */
  appendFileSync?: typeof nodeFs.appendFileSync;
  /** Optional: enables truncate operations when present. */
  truncateSync?: typeof nodeFs.truncateSync;
  /** Optional: enables atomic tmp+rename record publishing when present. */
  renameSync?: typeof nodeFs.renameSync;
  /** Optional: enables stale lock/temporary detection when present. */
  statSync?: typeof nodeFs.statSync;
  lstatSync?: typeof nodeFs.lstatSync;
  realpathSync?: typeof nodeFs.realpathSync;
};

export type SpawnLike = (
  command: string,
  args: readonly string[],
  options: SpawnOptions
) => ChildProcess;

/**
 * Signal is `string | number` because liveness probing requires the *numeric*
 * 0: Node resolves a string signal by name, and "0" is not a signal name, so
 * `kill(pid, "0")` throws ERR_UNKNOWN_SIGNAL without ever probing the process.
 */
export type KillLike = (pid: number, signal: string | number) => void;

export type SleepLike = (ms: number) => Promise<void>;
export type AgentRunControlDeps = {
  /** Trusted parent closure only; binding run/agent/workspace are overwritten at spawn. */
  shellApprovalHost?: ShellApprovalHost;
  mcpApprovalHost?: McpApprovalHost;
  env?: EnvLike;
  homedir?: () => string;
  spawn?: SpawnLike;
  fs?: FsLike;
  kill?: KillLike;
  now?: () => Date;
  generateRunId?: () => string;
  generateBatchId?: () => string;
  sleep?: SleepLike;
  setSignalHandler?: (handler: () => void) => void;
  clearSignalHandler?: () => void;
  getProcessStartTime?: (pid: number) => Date | null | undefined;
  execFileSync?: typeof nodeExecFileSync;
  platform?: NodeJS.Platform;
  /** 本机内存快照读取（缺省读真实 /proc/meminfo）。 */
  readHostMemory?: () => HostMemorySnapshot | null;
  /**
   * PowerShell 可执行文件解析器（win32 进程探针使用）；缺省走 findPowerShellExecutable。
   */
  resolvePowerShellExecutable?: () => string | null;
};

export function resolveNoloHome(env?: EnvLike, homedir = nodeHomedir): string {
  const fromEnv = env?.NOLO_HOME;
  if (typeof fromEnv === "string" && fromEnv.length > 0) return fromEnv;
  return join(homedir(), ".nolo");
}

export function resolveRunsDir(env?: EnvLike, homedir = nodeHomedir): string {
  return join(resolveNoloHome(env, homedir), "runs");
}

export function resolveRunRecordPath(
  runId: string,
  env?: EnvLike,
  homedir = nodeHomedir
): string {
  return join(resolveRunsDir(env, homedir), `${runId}.json`);
}

export function resolveRunLogPath(
  runId: string,
  env?: EnvLike,
  homedir = nodeHomedir
): string {
  return join(resolveRunsDir(env, homedir), `${runId}.log`);
}

export function resolveRunQueuePath(
  runId: string,
  env?: EnvLike,
  homedir = nodeHomedir
): string {
  return join(resolveRunsDir(env, homedir), `${runId}.queue.jsonl`);
}

export type RunQueueEntry = {
  id: string;
  ts: number;
  text: string;
};

export function defaultGenerateQueueEntryId(): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 10);
  return `qmsg-${ts}-${rand}`;
}

export function _parseQueueLines(content: string): RunQueueEntry[] {
  if (!content.trim()) return [];
  const lines = content.split("\n").map((l) => l.trim()).filter(Boolean);
  const entries: RunQueueEntry[] = [];
  for (const line of lines) {
    try {
      const item = JSON.parse(line);
      if (typeof item?.text === "string" && item.text.trim()) {
        entries.push({
          id: typeof item.id === "string" && item.id.trim() ? item.id.trim() : defaultGenerateQueueEntryId(),
          ts: typeof item.ts === "number" ? item.ts : Date.now(),
          text: item.text.trim(),
        });
      }
    } catch {
      if (line.length > 0) {
        entries.push({
          id: defaultGenerateQueueEntryId(),
          ts: Date.now(),
          text: line,
        });
      }
    }
  }
  return entries;
}

export const parseQueueLines = _parseQueueLines;

export function _serializeQueueEntries(entries: RunQueueEntry[]): string {
  if (entries.length === 0) return "";
  return entries.map((e) => JSON.stringify(e)).join("\n") + "\n";
}

export const serializeQueueEntries = _serializeQueueEntries;

/** 内部锁内快照读：调用方必须已持队列锁 */
export function _countQueueMessagesLocked(queuePath: string, fs: FsLike = nodeFs): number {
  if (!fs.existsSync(queuePath)) return 0;
  try {
    const content = fs.readFileSync(queuePath, "utf8");
    return _parseQueueLines(content).length;
  } catch {
    return 0;
  }
}

/** 内部锁内快照读：调用方必须已持队列锁 */
export function _readQueueMessagesLocked(queuePath: string, fs: FsLike = nodeFs): string[] {
  if (!fs.existsSync(queuePath)) return [];
  try {
    const content = fs.readFileSync(queuePath, "utf8");
    return _parseQueueLines(content).map((e) => e.text);
  } catch {
    return [];
  }
}

/** 内部锁内快照读：调用方必须已持队列锁 */
export function _readQueueEntriesLocked(queuePath: string, fs: FsLike = nodeFs): RunQueueEntry[] {
  if (!fs.existsSync(queuePath)) return [];
  try {
    const content = fs.readFileSync(queuePath, "utf8");
    return _parseQueueLines(content);
  } catch {
    return [];
  }
}

function tryUnlinkFile(fs: FsLike, path: string | undefined): boolean {
  if (typeof path !== "string" || path.length === 0) return true;
  try {
    if (fs.existsSync(path)) {
      fs.unlinkSync(path);
    }
    return true;
  } catch (error) {
    const code = (error as { code?: string }).code;
    return code === "ENOENT";
  }
}

function tryRmdir(fs: FsLike, path: string | undefined): boolean {
  if (typeof path !== "string" || path.length === 0) return true;
  try {
    if (typeof fs.rmdirSync === "function") {
      fs.rmdirSync(path);
    } else {
      fs.unlinkSync(path);
    }
    return true;
  } catch (error: any) {
    if (error?.code === "ENOENT") return true;
    return false;
  }
}

export type QueueLockOwnerToken = {
  ownerId: string;
  pid: number;
  createdAt: string;
  createdAtMs: number;
};

/**
 * 队列互斥锁超时阈值：60 秒。
 *
 * 【不变量论证】
 * withQueueLock 临界区内部仅执行内存 JSON 与单文件读写等亚毫秒级（< 1ms）短文件操作，
 * 绝不允许在锁内发起大文件 IO、网络请求或长时间等待。
 * 将 staleLockMs 设为 60s（60,000ms），比正常持锁操作时间高出 4~5 个数量级，
 * 确保活跃持锁进程永远不会被正常重试误判定为陈旧锁接管。
 */
export const QUEUE_LOCK_STALE_MS = 60_000;
export const QUEUE_LOCK_RETRIES = 20;
export const QUEUE_LOCK_RETRY_INTERVAL_MS = 10;

export function defaultGenerateOwnerTokenId(): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 10);
  return `own-${ts}-${rand}`;
}

function normalizeQueueDeps(depsOrFs?: AgentRunControlDeps | FsLike): AgentRunControlDeps {
  if (!depsOrFs) return {};
  if ("mkdirSync" in depsOrFs) {
    return { fs: depsOrFs as FsLike };
  }
  return depsOrFs as AgentRunControlDeps;
}

export async function withQueueLock<T>(
  queuePath: string,
  fnOrDeps: (() => T | Promise<T>) | AgentRunControlDeps | FsLike,
  depsOrFnOrOpts?: AgentRunControlDeps | FsLike | (() => T | Promise<T>) | { staleLockMs?: number; retries?: number; retryIntervalMs?: number },
  maybeOpts?: {
    staleLockMs?: number;
    retries?: number;
    retryIntervalMs?: number;
  }
): Promise<T> {
  let fn: () => T | Promise<T>;
  let rawDeps: AgentRunControlDeps | FsLike | undefined;
  let opts: { staleLockMs?: number; retries?: number; retryIntervalMs?: number } = maybeOpts ?? {};

  if (typeof fnOrDeps === "function") {
    fn = fnOrDeps;
    if (
      depsOrFnOrOpts &&
      typeof depsOrFnOrOpts === "object" &&
      !("mkdirSync" in depsOrFnOrOpts) &&
      !("fs" in depsOrFnOrOpts) &&
      !("env" in depsOrFnOrOpts)
    ) {
      opts = { ...depsOrFnOrOpts, ...maybeOpts };
      rawDeps = undefined;
    } else {
      rawDeps = depsOrFnOrOpts as (AgentRunControlDeps | FsLike | undefined);
    }
  } else {
    rawDeps = fnOrDeps;
    fn = depsOrFnOrOpts as () => T | Promise<T>;
  }
  const deps = normalizeQueueDeps(rawDeps);
  const fs = deps.fs ?? nodeFs;
  const now = deps.now ?? (() => new Date());
  const staleLockMs = opts.staleLockMs ?? QUEUE_LOCK_STALE_MS;
  const retries = opts.retries ?? QUEUE_LOCK_RETRIES;
  const retryIntervalMs = opts.retryIntervalMs ?? QUEUE_LOCK_RETRY_INTERVAL_MS;
  const lockPath = `${queuePath}.lock`;
  const tokenPath = join(lockPath, "owner.json");

  // Ensure parent directory exists for lock path
  try {
    fs.mkdirSync(dirname(lockPath), { recursive: true });
  } catch {
    // ignore
  }

  const myOwnerId = defaultGenerateOwnerTokenId();
  let held = false;

  const tryAcquire = (): boolean => {
    let created = false;
    try {
      fs.mkdirSync(lockPath);
      created = true;
    } catch {
      // EEXIST or lock directory already exists. Check if stale.
      try {
        if (typeof fs.statSync === "function") {
          const stat = fs.statSync(lockPath);
          const ageMs = stat ? now().getTime() - stat.mtimeMs : 0;
          if (ageMs > staleLockMs) {
            // 陈旧锁接管：清理旧 token 并 rmdir，再 mkdir 并写入自己的 token
            try {
              tryUnlinkFile(fs, tokenPath);
              tryRmdir(fs, lockPath);
            } catch {
              // ignore
            }
            try {
              fs.mkdirSync(lockPath);
              created = true;
            } catch {
              // raced with another taker
            }
          }
        }
      } catch {
        // stat failed or unsupported
      }
    }

    if (created) {
      try {
        const token: QueueLockOwnerToken = {
          ownerId: myOwnerId,
          pid: process.pid,
          createdAt: now().toISOString(),
          createdAtMs: now().getTime(),
        };
        fs.writeFileSync(tokenPath, JSON.stringify(token), "utf8");
        return true;
      } catch (writeTokenErr) {
        tryRmdir(fs, lockPath);
        throw writeTokenErr;
      }
    }

    return false;
  };

  for (let attempt = 0; attempt <= retries; attempt++) {
    if (tryAcquire()) {
      held = true;
      break;
    }
    if (attempt < retries && retryIntervalMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, retryIntervalMs));
    }
  }

  if (!held) {
    throw new Error(`queue busy: ${queuePath}`);
  }

  try {
    return await fn();
  } finally {
    if (held) {
      try {
        // 释放只在「锁仍属于自己」时执行：读 token，匹配自己的 ownerId 才删除
        let currentOwnerId: string | undefined;
        if (fs.existsSync(tokenPath)) {
          try {
            const raw = fs.readFileSync(tokenPath, "utf8");
            const parsed = JSON.parse(raw);
            currentOwnerId = parsed?.ownerId;
          } catch {
            currentOwnerId = undefined;
          }
        }
        if (currentOwnerId === myOwnerId) {
          tryUnlinkFile(fs, tokenPath);
          tryRmdir(fs, lockPath);
        } else {
          console.error(
            `[nolo] Warning: queue lock for ${queuePath} was taken over by another process (owner mismatch: expected ${myOwnerId}, found ${currentOwnerId ?? "none"}). Will not release.`
          );
        }
      } catch (releaseErr) {
        console.error(`[nolo] Warning: failed to release queue lock for ${queuePath}:`, releaseErr);
      }
    }
  }
}

export async function appendRunQueue(
  queuePath: string,
  input: string | { id?: string; text: string },
  depsOrFs: AgentRunControlDeps | FsLike = {}
): Promise<{ queuedCount: number; entryId: string }> {
  const deps = normalizeQueueDeps(depsOrFs);
  const fs = deps.fs ?? nodeFs;
  const now = deps.now ?? (() => new Date());
  const text = typeof input === "string" ? input : input.text;
  const entryId =
    typeof input === "object" && typeof input.id === "string" && input.id.trim()
      ? input.id.trim()
      : defaultGenerateQueueEntryId();
  const entry: RunQueueEntry = { id: entryId, ts: now().getTime(), text };
  const line = JSON.stringify(entry) + "\n";

  return await withQueueLock(queuePath, deps, async () => {
    if (typeof fs.appendFileSync === "function") {
      fs.appendFileSync(queuePath, line, "utf8");
    } else {
      const existing = fs.existsSync(queuePath) ? fs.readFileSync(queuePath, "utf8") : "";
      fs.writeFileSync(queuePath, existing + line, "utf8");
    }
    const currentContent = fs.existsSync(queuePath) ? fs.readFileSync(queuePath, "utf8") : line;
    return { queuedCount: _parseQueueLines(currentContent).length, entryId };
  });
}

export async function countQueueMessages(
  queuePath: string,
  depsOrFs: AgentRunControlDeps | FsLike = {}
): Promise<number> {
  const deps = normalizeQueueDeps(depsOrFs);
  const fs = deps.fs ?? nodeFs;
  if (!fs.existsSync(queuePath)) return 0;
  return await withQueueLock(queuePath, deps, async () => {
    return _countQueueMessagesLocked(queuePath, fs);
  });
}

export async function readQueueMessages(
  queuePath: string,
  depsOrFs: AgentRunControlDeps | FsLike = {}
): Promise<string[]> {
  const deps = normalizeQueueDeps(depsOrFs);
  const fs = deps.fs ?? nodeFs;
  if (!fs.existsSync(queuePath)) return [];
  return await withQueueLock(queuePath, deps, async () => {
    return _readQueueMessagesLocked(queuePath, fs);
  });
}

export async function readQueueEntries(
  queuePath: string,
  depsOrFs: AgentRunControlDeps | FsLike = {}
): Promise<RunQueueEntry[]> {
  const deps = normalizeQueueDeps(depsOrFs);
  const fs = deps.fs ?? nodeFs;
  if (!fs.existsSync(queuePath)) return [];
  return await withQueueLock(queuePath, deps, async () => {
    return _readQueueEntriesLocked(queuePath, fs);
  });
}

export async function popAllQueueEntries(
  queuePath: string,
  depsOrFs: AgentRunControlDeps | FsLike = {}
): Promise<RunQueueEntry[]> {
  const deps = normalizeQueueDeps(depsOrFs);
  const fs = deps.fs ?? nodeFs;
  return await withQueueLock(queuePath, deps, async () => {
    if (!fs.existsSync(queuePath)) return [];
    const content = fs.readFileSync(queuePath, "utf8");
    const entries = _parseQueueLines(content);
    tryUnlinkFile(fs, queuePath);
    return entries;
  });
}

export async function popSingleQueueMessage(
  queuePath: string,
  depsOrFs: AgentRunControlDeps | FsLike = {}
): Promise<RunQueueEntry | null> {
  const deps = normalizeQueueDeps(depsOrFs);
  const fs = deps.fs ?? nodeFs;
  return await withQueueLock(queuePath, deps, async () => {
    if (!fs.existsSync(queuePath)) return null;
    const content = fs.readFileSync(queuePath, "utf8");
    const entries = _parseQueueLines(content);
    if (entries.length === 0) {
      tryUnlinkFile(fs, queuePath);
      return null;
    }
    const [first, ...rest] = entries;
    if (rest.length === 0) {
      tryUnlinkFile(fs, queuePath);
    } else {
      fs.writeFileSync(queuePath, _serializeQueueEntries(rest), "utf8");
    }
    return first;
  });
}

export async function popQueueMessages(
  queuePath: string,
  depsOrFs: AgentRunControlDeps | FsLike = {}
): Promise<string[]> {
  const entries = await popAllQueueEntries(queuePath, depsOrFs);
  return entries.map((e) => e.text);
}

export function defaultGenerateRunId(): string {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const random = Math.random().toString(36).slice(2, 8);
  return `run-${timestamp}-${random}`;
}

/**
 * Default batch id generator: `batch-<ISO>-<rand>`. Same shape as run ids so
 * the two read consistently in logs. A caller that supplies its own batchId
 * bypasses this entirely.
 */
export function defaultGenerateBatchId(): string {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const random = Math.random().toString(36).slice(2, 8);
  return `batch-${timestamp}-${random}`;
}

/**
 * Best-effort exclusive lock around a record's read-modify-write.
 *
 * tmp+rename makes a single publish atomic, but it does not arbitrate between
 * two writers: the child finalizing itself and a reconciler orphaning it can
 * both read, then both publish, and the later rename silently wins. That is
 * exactly how a record ended up with `status:orphaned` next to `exitCode:0`.
 *
 * `wx` (O_CREAT|O_EXCL) is atomic on POSIX, so only one holder exists at a
 * time. A stale lock (holder crashed mid-section) is broken after
 * LOCK_STALE_MS so a dead process can never wedge the registry permanently.
 *
 * Returns the callback's value. If the lock cannot be taken the callback still
 * runs unlocked: losing an arbitration is strictly better than dropping a
 * status update entirely.
 */
const LOCK_STALE_MS = 5_000;

/**
 * Age past which an unclaimed publish temporary is considered abandoned.
 * Generous relative to a write (microseconds) so a live publish is never
 * swept out from under its own rename.
 */
const TMP_STALE_MS = 60_000;

export function withRunRecordLock<T>(
  runId: string,
  deps: AgentRunControlDeps,
  fn: () => T,
  opts: { strict?: boolean; requireDeadOwner?: boolean } = {},
): T | undefined {
  const fs = deps.fs ?? nodeFs;
  const now = deps.now ?? (() => new Date());
  const lockPath = `${resolveRunRecordPath(runId, deps.env, deps.homedir)}.lock`;
  let held = false;
  try {
    fs.mkdirSync(dirname(lockPath), { recursive: true });
    try {
      fs.writeFileSync(lockPath, String(process.pid), { flag: "wx" });
      held = true;
    } catch (err: any) {
      if (err?.code !== "EEXIST") {
        throw err;
      }
      // Contended, or stale from a crashed holder. Break it only when clearly
      // stale, so a live holder's section is never cut short.
      try {
        const stat = fs.statSync?.(lockPath);
        const ageMs = stat ? now().getTime() - stat.mtimeMs : Number.POSITIVE_INFINITY;
        const ownerPid = opts.requireDeadOwner ? Number(String(fs.readFileSync(lockPath, "utf8"))) : undefined;
        const ownerGone = !opts.requireDeadOwner || (Number.isSafeInteger(ownerPid) && ownerPid! > 0 && isPidGone(ownerPid!, deps));
        if (ageMs > LOCK_STALE_MS && ownerGone) {
          fs.unlinkSync(lockPath);
          fs.writeFileSync(lockPath, String(process.pid), { flag: "wx" });
          held = true;
        }
      } catch {
        // Someone else won the race.
      }
    }
    // strict 模式：锁拿不到时不执行 callback，返回 undefined 让调用者知道
    // 仲裁失败。claim 必须用 strict——两个并发 wait 都裸执行读-检查-写会
    // 各自拿到 token，后者覆盖前者，但两个调用者都认为自己持有 claim。
    // 非严格模式（默认）仍裸执行：best-effort 状态更新丢仲裁好过丢更新。
    if (!held && opts.strict) return undefined;
    return fn();
  } finally {
    if (held) {
      try {
        fs.unlinkSync(lockPath);
      } catch {
        // best effort
      }
    }
  }
}

export function writeRunRecord(record: RunRecord, deps: AgentRunControlDeps = {}): void {
  const fs = deps.fs ?? nodeFs;
  const path = resolveRunRecordPath(record.runId, deps.env, deps.homedir);
  fs.mkdirSync(resolveRunsDir(deps.env, deps.homedir), { recursive: true });
  const payload = JSON.stringify(record, null, 2);
  // Atomic publish: a run record has two concurrent writers (the child's
  // activity heartbeat every ~2s, and any reconciler/finalizer in a TUI or
  // tool process). A plain writeFileSync is not atomic, so a reader could
  // observe a truncated file and JSON.parse would fail — readRunRecord
  // swallows that as `null`, which upstream reads as "record gone".
  // tmp + rename makes every read see either the old or the new record.
  if (typeof fs.renameSync === "function") {
    // Unique per write: two writes to the same runId from one process (the
    // heartbeat and a finalize) would otherwise share a tmp path and clobber
    // each other. The rename stays atomic either way.
    const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    try {
      fs.writeFileSync(tmp, payload);
      fs.renameSync(tmp, path);
      return;
    } catch (error) {
      try { fs.unlinkSync(tmp); } catch { /* best effort temporary only */ }
      if (record.writerLaunch) throw error;
    }
  }
  if (record.writerLaunch) throw new Error("[local-writer-resource] fenced launch requires atomic rename");
  fs.writeFileSync(path, payload);
}

/** Called only by the child run: millisecond ISO baseline, without ps/PowerShell. */
export function reportRunProcessIdentity(runId: string, deps: AgentRunControlDeps = {}): void {
  const processStartedAt = new Date(Date.now() - process.uptime() * 1000).toISOString();
  withRunRecordLock(runId, deps, () => {
    const record = readRunRecord(runId, deps);
    if (!record || (record.pid !== undefined && record.pid !== process.pid)) return;
    record.pid = process.pid;
    record.processStartedAt = processStartedAt;
    record.processIdentity = "verified";
    writeRunRecord(record, deps);
  }, { strict: true });
}

const FILE_EDIT_TOOL_NAMES = new Set(["writeFile", "editFile"]);
const DEFAULT_ACTIVITY_WRITE_INTERVAL_MS = 2000;

type InFlightState = {
  kind: "llm" | "tool";
  name: string;
  startMs: number;
};

export type RunActivityTracker = {
  onLoopEvent: (event: LocalAgentLoopEvent) => void;
  onPartialText: (chunk: string) => void;
  getActivity: () => RunActivity;
  flush: () => void;
  dispose: () => void;
};

// Credential markers are redacted without a minimum length: a quoted or
// space-containing value must not escape through a suffix that survives on a
// following line. Mirrors the server-side checkpoint redactor.
const CREDENTIAL_ASSIGNMENT_PATTERN = /(["']?\b[A-Za-z0-9_-]*(?:token|secret|password|passwd|credential|api[_-]?key|machine[_-]?lease|workspace[_-]?lease)[A-Za-z0-9_-]*["']?\s*[:=]\s*)[\s\S]*$/gi;
const BEARER_PATTERN = /\bBearer\s+[\s\S]*$/gi;
const GITHUB_TOKEN_PATTERN = /\b(?:ghp|gho|ghu|ghs|ghr)_[\s\S]*/g;

function stripCredentialMarkers(text: string): { masked: string; credential: boolean } {
  const masked = text
    .replace(CREDENTIAL_ASSIGNMENT_PATTERN, "$1[REDACTED_CREDENTIAL]")
    .replace(BEARER_PATTERN, "Bearer [REDACTED_TOKEN]")
    .replace(GITHUB_TOKEN_PATTERN, "[REDACTED_TOKEN]");
  return { masked, credential: masked !== text };
}

function createCredentialScanner() {
  let identTail = "";           // 当前 [A-Za-z0-9_-] 运行段的尾部（保留约 40 字符）
  let identRunLength = 0;       // 运行段真实长度，不受尾部截断影响
  let identHasKeyword = false;  // 该运行段是否含凭据关键词
  let pendingSeparator = false; // 关键词段已结束，正处于 \s* 间隙、等待 [:=]
  const KEYWORD = /token|secret|password|passwd|credential|api[_-]?key|machine[_-]?lease|workspace[_-]?lease/i;
  const GH = /(?:ghp|gho|ghu|ghs|ghr)_/gi;

  // 原正则的 \b 条件：匹配起点前必须是流开头，或一个非单词字符。
  // 注意 - 属标识符字符但不是单词字符（\w = [A-Za-z0-9_]），所以 foo-bearer
  // 合法命中，而 mybearer 不命中。尾部被截断且起点落在第 0 位时无法证明
  // 边界存在，按不成立处理（与原正则一致）。
  function startsAtWordBoundary(run: string, index: number, runLength: number): boolean {
    if (index > 0) return !/[A-Za-z0-9_]/.test(run[index - 1]);
    return runLength === run.length;
  }

  // 返回本次 feed 中「凭据值起始」的下标（即 [:=] 之后或 Bearer 空白之后），无命中返回 -1
  function feed(text: string): number {
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (/[A-Za-z0-9_-]/.test(ch)) {
        if (pendingSeparator) {
          // 间隙被标识符打断：这不是分隔符，开始一个全新的运行段。
          pendingSeparator = false;
          identTail = "";
          identRunLength = 0;
          identHasKeyword = false;
        }
        identTail = (identTail + ch).slice(-40);
        identRunLength += 1;
        if (KEYWORD.test(identTail)) {
          identHasKeyword = true;
        }
        GH.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = GH.exec(identTail)) !== null) {
          if (startsAtWordBoundary(identTail, m.index, identRunLength)) {
            reset();
            return i + 1;
          }
        }
      } else {
        // Bearer is checked before the keyword branch: a run such as
        // `secret-bearer` carries both a credential keyword and a legitimate,
        // word-boundary `Bearer`, and letting the keyword branch run first
        // would swallow the Bearer match and persist the token value.
        if (
          identTail.toLowerCase().endsWith("bearer") &&
          /\s/.test(ch) &&
          startsAtWordBoundary(identTail, identTail.length - 6, identRunLength)
        ) {
          reset();
          return i + 1;
        }
        if (pendingSeparator) {
          if (ch === ":" || ch === "=") {
            reset();
            return i + 1;
          }
          if (/\s/.test(ch) || ch === '"' || ch === "'") {
            // keep pendingSeparator
          } else {
            reset();
          }
        } else if (identHasKeyword) {
          if (ch === ":" || ch === "=") {
            reset();
            return i + 1;
          }
          if (/\s/.test(ch) || ch === '"' || ch === "'") {
            pendingSeparator = true;
          }
          identTail = "";
          identRunLength = 0;
          identHasKeyword = false;
        } else {
          reset();
        }
      }
    }
    return -1;
  }

  function reset() {
    identTail = "";
    identRunLength = 0;
    identHasKeyword = false;
    pendingSeparator = false;
  }

  return { feed, reset };
}

export function createRunActivityTracker(
  runId: string,
  deps: AgentRunControlDeps = {},
  options: { minWriteIntervalMs?: number; keepAlive?: boolean } = {}
): RunActivityTracker {
  const fs = deps.fs ?? nodeFs;
  const now = deps.now ?? (() => new Date());
  const minWriteIntervalMs =
    options.minWriteIntervalMs ?? DEFAULT_ACTIVITY_WRITE_INTERVAL_MS;
  // 默认自续：进程活着就持续落心跳，覆盖「首个 loop event 之前」与
  // 「两个事件之间的静默段」——这两段此前没有任何 activity，宽限失效。
  const keepAlive = options.keepAlive ?? true;
  // dispose() 是终止态：此前只 clearTimeout 当前句柄，迟到的 onLoopEvent /
  // flush() 会经 doWrite 重新武装自续链，queue-drain 每轮 clearWatchdogs 后
  // 下一轮又把同一 tracker 拉活（agentRunCommand.ts 的 runner 闭包长期持有
  // onLoopEvent 引用）。
  let disposed = false;

  let lastEventAt = now().toISOString();
  let lastProgressAt = now().toISOString();
  let inFlight: InFlightState | null = null;
  const counters = { llmCalls: 0, toolCalls: 0, fileEdits: 0 };
  const lastToolNames: string[] = [];
  let writeTimer: ReturnType<typeof setTimeout> | undefined;
  let lastWriteAt = 0;
  // Only closed lines enter the durable observation. An interrupted trailing
  // line may still be a credential prefix (even before a regex minimum length).
  let partialText = "";
  let pendingLine = "";
  let droppingLine = false;
  // A credential value may continue on the next lines (values may contain
  // newlines). Once a credential marker is seen, the remainder of the round
  // is withheld from the checkpoint: the server-side redactor swallows
  // everything after the assignment, so per-line persistence must do the same
  // or a value suffix escapes as ordinary text.
  let droppingCredential = false;
  const scanner = createCredentialScanner();
  let lineCredentialHit = false;
  let partialTruncated = false;
  let partialRedacted = 0;
  let partialUpdatedAt: string | undefined;
  let sourceRound: number | undefined;
  let currentLlmRound: number | undefined;
  const PARTIAL_LIMIT = 32_000;
  const OMITTED_LINE = "[checkpoint: overlong line omitted]";
  const OMITTED_CREDENTIAL = "[checkpoint: credential content omitted]";

  function closeLine() {
    if (droppingCredential) {
      // Withheld: the credential value may still be arriving on later lines.
      partialTruncated = true;
    } else if (lineCredentialHit) {
      const safe = redactLogLines([stripCredentialMarkers(pendingLine).masked]);
      // One credential, one count: the prefix already carries the synthesized
      // marker, so a redaction the length-based redactor reports here is the
      // same credential, not an additional one.
      partialRedacted += Math.max(1, safe.redacted);
      let maskedPrefix = safe.lines[0];
      if (!maskedPrefix.endsWith(REDACTED_CREDENTIAL) && !maskedPrefix.endsWith("[REDACTED_TOKEN]")) {
        maskedPrefix += REDACTED_CREDENTIAL;
      }
      if (partialText.length < 4000) {
        partialText += maskedPrefix + "\n";
      } else {
        partialTruncated = true;
      }
      if (partialText.length > 4000) partialTruncated = true;
      droppingCredential = true;
      partialTruncated = true;
    } else {
      const safe = redactLogLines([pendingLine]);
      partialRedacted += safe.redacted;
      if (partialText.length < 4000) {
        partialText += (droppingLine ? OMITTED_LINE : safe.lines[0]) + "\n";
      } else {
        partialTruncated = true;
      }
      if (partialText.length > 4000 || droppingLine) partialTruncated = true;
    }
    partialText = partialText.slice(0, 4000);
    pendingLine = "";
    droppingLine = false;
    lineCredentialHit = false;
  }

  function checkpoint(): RunRecord["partialCheckpoint"] {
    if (!partialUpdatedAt) return undefined;
    // A marker is evidence of omitted text, not the incomplete text itself.
    const text = partialText
      || (droppingLine ? OMITTED_LINE : droppingCredential ? OMITTED_CREDENTIAL : "");
    if (!text) return undefined;
    return {
      final: false, source: "local-run.text-delta", updatedAt: partialUpdatedAt,
      sourceRound, currentLlmRound, text,
      truncated: partialTruncated || droppingLine || droppingCredential,
      redacted: partialRedacted,
    };
  }

  function serializeActivity(): RunActivity {
    const nowDate = now();
    const nowMs = nowDate.getTime();
    return {
      lastEventAt,
      lastProgressAt,
      ...(lastToolNames.length > 0 ? { lastToolNames: [...lastToolNames] } : {}),
      inFlight: inFlight
        ? {
            kind: inFlight.kind,
            name: inFlight.name,
            sinceMs: Math.max(0, nowMs - inFlight.startMs),
          }
        : null,
      counters: { ...counters },
      updatedAt: nowDate.toISOString(),
    };
  }

  function doWrite() {
    if (disposed) return;
    writeTimer = undefined;
    // 读-改-写包记录锁（strict：锁被占用就丢弃这次心跳，2s 后下一跳重写，
    // 无害）。此前心跳不参与锁仲裁，会与 backfillRunRecordParentDialog /
    // finalizeRunRecord 的带锁写交错，把旧快照整体写回吞掉对方字段（丢失
    // 更新）。tmp+rename 只防撕裂读，不防 RMW 丢更新。
    const attemptAt = now().getTime();
    withRunRecordLock(
      runId,
      deps,
      () => {
        const record = readRunRecord(runId, deps);
        if (!record || isRunTerminalStatus(record.status)) return;
        const activity = serializeActivity();
        const partialCheckpoint = checkpoint();
        writeRunRecord({ ...record, activity,
          ...(partialCheckpoint ? { partialCheckpoint } : {}),
        }, deps);
        lastWriteAt = now().getTime();
      },
      { strict: true },
    );
    // 节流时钟必须在锁外无条件推进：记录读不到（被并发写撕裂 / 已归档）时
    // 若停在旧值，scheduleWrite 会判 elapsed >= interval → delay 0 → 退化成
    // 1ms 紧循环（实测 200ms 写 188 次，且每次都抢记录锁）。
    if (lastWriteAt < attemptAt) lastWriteAt = attemptAt;
    // 自续必须放在 lastWriteAt 刷新之后：放在函数开头会用上一轮的时间戳算
    // elapsed（正好等于 interval）→ delay 0 → 每轮双写（实测 50ms 间隔写出
    // 25ms  cadence）。
    if (keepAlive) scheduleWrite();
  }

  // 创建即武装第一条心跳（delay 0）。没有 registry 记录时 doWrite 直接 no-op，
  // 因此前台/合成 runId 也不会写文件。
  scheduleWrite();

  function scheduleWrite() {
    if (writeTimer !== undefined) return;
    const elapsed = now().getTime() - lastWriteAt;
    const delay = Math.max(0, minWriteIntervalMs - elapsed);
    writeTimer = setTimeout(doWrite, delay);
  }

  let partialRoundStarted = false;
  function onLoopEvent(event: LocalAgentLoopEvent) {
    if (disposed) return;
    lastEventAt = new Date(event.atMs).toISOString();
    lastProgressAt = lastEventAt;
    switch (event.kind) {
      case "llm-start":
        // Retain recoverable old evidence, but explicitly identify its round.
        currentLlmRound = event.round;
        partialRoundStarted = true;
        // The credential drop state belongs to the round that produced the
        // credential value; a new round starts clean.
        droppingCredential = false;
        scanner.reset();
        lineCredentialHit = false;
        inFlight = { kind: "llm", name: "llm", startMs: event.atMs };
        break;
      case "llm-end":
        if (!partialRoundStarted && event.ok && (pendingLine || droppingLine)) {
          if (sourceRound !== currentLlmRound) {
            partialText = "";
            partialTruncated = false;
            partialRedacted = 0;
            sourceRound = currentLlmRound;
            droppingCredential = false;
            scanner.reset();
            lineCredentialHit = false;
          }
          closeLine();
          partialUpdatedAt = now().toISOString();
        }
        inFlight = null;
        counters.llmCalls += 1;
        break;
      case "tool-start":
        inFlight = {
          kind: "tool",
          name: event.toolName ?? (event as { name?: string }).name ?? "tool",
          startMs: event.atMs,
        };
        break;
      case "tool-end":
        inFlight = null;
        counters.toolCalls += 1;
        const toolEndName = event.toolName ?? (event as { name?: string }).name;
        if (toolEndName && FILE_EDIT_TOOL_NAMES.has(toolEndName)) {
          counters.fileEdits += 1;
        }
        if (toolEndName) {
          // 维护最近使用的工具名列表：重复出现移到末尾以体现最近使用顺序，上限保留 5 个。
          const existingIdx = lastToolNames.indexOf(toolEndName);
          if (existingIdx >= 0) {
            lastToolNames.splice(existingIdx, 1);
          }
          lastToolNames.push(toolEndName);
          if (lastToolNames.length > 5) {
            lastToolNames.splice(0, lastToolNames.length - 5);
          }
        }
        break;
    }
    // Failed requests must flush before command settlement/disposal.
    if (event.kind === "llm-end" && !event.ok) doWrite();
    else scheduleWrite();
  }

  function onPartialText(chunk: string) {
    if (disposed || !chunk) return;
    lastProgressAt = now().toISOString();
    if (partialRoundStarted) {
      // Do not replace recoverable old evidence until the new round has a
      // closed line (or an explicit omission marker).
      // A new round starts clean: the credential drop state belongs to the
      // round that produced the credential value.
      droppingCredential = false;
      pendingLine = "";
      droppingLine = false;
      scanner.reset();
      lineCredentialHit = false;
      partialRoundStarted = false;
    }
    for (let start = 0; start < chunk.length;) {
      const newline = chunk.indexOf("\n", start);
      const end = newline < 0 ? chunk.length : newline;
      const segment = chunk.slice(start, end);
      const hit = scanner.feed(segment);

      if (hit >= 0 && !droppingCredential && !lineCredentialHit) {
        lineCredentialHit = true;
        if (droppingLine || pendingLine.length + segment.length > PARTIAL_LIMIT) {
          droppingLine = true;
          pendingLine = "";
          droppingCredential = true;
          partialTruncated = true;
          partialRedacted += 1;
        } else {
          pendingLine += segment.slice(0, hit);
        }
      } else if (!lineCredentialHit && !droppingLine) {
        if (pendingLine.length + segment.length > PARTIAL_LIMIT) {
          pendingLine = "";
          droppingLine = true;
        } else {
          pendingLine += segment;
        }
      } else if (lineCredentialHit && !droppingLine) {
        if (pendingLine.length + segment.length > PARTIAL_LIMIT) {
          droppingLine = true;
          pendingLine = "";
          droppingCredential = true;
          partialTruncated = true;
          partialRedacted += 1;
        }
      }

      if (newline >= 0) {
        const nlHit = scanner.feed("\n");
        if (nlHit >= 0 && !droppingCredential && !lineCredentialHit) {
          lineCredentialHit = true;
          if (droppingLine) {
            droppingCredential = true;
            partialTruncated = true;
            partialRedacted += 1;
          }
        }
      }

      if (newline >= 0 || droppingLine) {
        if (sourceRound !== currentLlmRound) {
          partialText = "";
          partialTruncated = false;
          partialRedacted = 0;
          sourceRound = currentLlmRound;
          // A new round starts clean: the credential drop state belongs to
          // the round that produced the credential value.
          droppingCredential = false;
        }
        if (newline >= 0) closeLine();
      }
      start = end + 1;
    }
    if (sourceRound === currentLlmRound) partialUpdatedAt = now().toISOString();
    scheduleWrite();
  }

  function getActivity() {
    return serializeActivity();
  }

  function flush() {
    doWrite();
  }

  function dispose() {
    disposed = true;
    if (writeTimer !== undefined) {
      clearTimeout(writeTimer);
      writeTimer = undefined;
    }
  }

  return { onLoopEvent, onPartialText, getActivity, flush, dispose };
}

// The runs directory also contains JSON for other record types. A run record
// must identify itself with the ID used to look up its file.
function parseRunRecord(text: string, runId: string): RunRecord | null {
  const record: unknown = JSON.parse(text);
  if (record === null || typeof record !== "object" || !runId ||
      !("runId" in record) || record.runId !== runId) return null;
  return record as RunRecord;
}

export function readRunRecord(runId: string, deps: AgentRunControlDeps = {}): RunRecord | null {
  const fs = deps.fs ?? nodeFs;
  const path = resolveRunRecordPath(runId, deps.env, deps.homedir);
  // One retry on parse failure: with a concurrent writer, a read can land on a
  // partially written file. Callers treat `null` as "no such run", so silently
  // swallowing that would turn a torn read into a phantom disappearance.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return parseRunRecord(fs.readFileSync(path, "utf8"), runId);
    } catch {
      if (attempt === 1) return null;
    }
  }
  return null;
}

/**
 * 首轮归因回填：新会话的第一轮里 TUI 的 state.dialogId 尚未生成（turn 结束
 * 后才从 runResult 回填），该轮派发的后台 run 记录上没有 parentDialogId，
 * TUI dock 的会话作用域发现（runRegistryPoller）会把它们永久过滤掉，
 * runCompletionWatcher 也无法归因终态唤醒。turn 结束拿到 dialogId 后由
 * tuiTurnRunner 对本轮收集到的 runId 逐条调用本函数补盖章。
 *
 * 只补缺失值：注入路径已盖章的记录原样保留；记录不存在返回 false。终态
 * 记录同样回填——discovery 对终态记录有一次 linger 渲染机会。
 */
export function backfillRunRecordParentDialog(
  runId: string,
  parentDialogId: string,
  deps: AgentRunControlDeps = {},
): boolean {
  if (!parentDialogId) return false;
  const updated = withRunRecordLock(runId, deps, () => {
    const record = readRunRecord(runId, deps);
    if (!record || record.parentDialogId) return false;
    writeRunRecord({ ...record, parentDialogId }, deps);
    return true;
  });
  return updated === true;
}

export function listRunRecords(deps: AgentRunControlDeps = {}): RunRecord[] {
  const fs = deps.fs ?? nodeFs;
  const dir = resolveRunsDir(deps.env, deps.homedir);
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const records: RunRecord[] = [];
  for (const entry of entries) {
    if (!entry.endsWith(".json")) continue;
    const runId = entry.slice(0, -".json".length);
    const record = readRunRecord(runId, deps);
    if (record) records.push(record);
  }
  return records.sort(
    (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()
  );
}

/**
 * 有界读取最近 N 条 run 主记录：runId 自带 ISO 时间戳（run-YYYY-MM-DDTHH-mm-ss-sssZ-...），
 * 按文件名倒序截取后只解析最新 limit 条，避免在海量历史 runs/ 目录下全量读盘。
 */
export function listRecentRunRecords(
  deps: AgentRunControlDeps & { limit?: number } = {}
): RunRecord[] {
  const limit = deps.limit ?? 400;
  if (!Number.isFinite(limit) || limit <= 0) return [];
  const fs = deps.fs ?? nodeFs;
  const dir = resolveRunsDir(deps.env, deps.homedir);
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const timestampedRuns: string[] = [];
  const customRuns: string[] = [];
  for (const entry of entries) {
    if (
      !entry.endsWith(".json") ||
      entry.startsWith("acked-") ||
      entry.startsWith("busy-ack-") ||
      entry.endsWith(".isolation.json") ||
      entry.includes(".result.")
    ) {
      continue;
    }
    if (entry.startsWith("run-")) {
      timestampedRuns.push(entry);
    } else {
      customRuns.push(entry);
    }
  }
  timestampedRuns.sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  const candidates =
    timestampedRuns.length >= limit
      ? timestampedRuns
      : [...timestampedRuns, ...customRuns.sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))];
  const records: RunRecord[] = [];
  for (const entry of candidates) {
    if (records.length >= limit) break;
    const runId = entry.slice(0, -".json".length);
    const record = readRunRecord(runId, deps);
    if (record) records.push(record);
  }
  return records.sort(
    (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()
  );
}

/** Asynchronous full registry scan for latency-sensitive callers. */
export async function listRunRecordsAsync(deps: Pick<AgentRunControlDeps, "env" | "homedir"> = {}): Promise<RunRecord[]> {
  const dir = resolveRunsDir(deps.env, deps.homedir);
  let entries: string[];
  try {
    entries = await nodeFs.promises.readdir(dir);
  } catch {
    return [];
  }
  const records: Array<RunRecord | undefined> = new Array(entries.length);
  let next = 0;
  const readNext = async () => {
    while (next < entries.length) {
      const index = next++;
      const entry = entries[index]!;
      if (!entry.endsWith(".json")) continue;
      const runId = entry.slice(0, -5);
      const path = resolveRunRecordPath(runId, deps.env, deps.homedir);
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          records[index] = parseRunRecord(await nodeFs.promises.readFile(path, "utf8"), runId) ?? undefined;
          break;
        } catch { /* Concurrent writers may temporarily expose partial JSON. */ }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(16, entries.length) }, readNext));
  return records.filter((record): record is RunRecord => Boolean(record)).sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
}

export function findRunRecordByPid(
  pid: number,
  deps: AgentRunControlDeps = {}
): RunRecord | undefined {
  return listRunRecords(deps).find((record) => record.pid === pid);
}

export function findRunRecord(
  target: string,
  deps: AgentRunControlDeps = {}
): RunRecord | undefined {
  if (/^\d+$/.test(target)) {
    const pid = Number(target);
    const byPid = findRunRecordByPid(pid, deps);
    if (byPid) return byPid;
  }
  return readRunRecord(target, deps) ?? undefined;
}

// ── List query: filter + paginate + reconcile ──────────────────────────────

/**
 * Default page size for `controlAgentRun(action:"list")` on the CLI local
 * path. The old list returned the entire registry (1000+ records) in one
 * shot and blew up caller context. A bounded default keeps reads cheap even
 * when the caller passes nothing.
 */
export const DEFAULT_LIST_LIMIT = 20;

/**
 * Upper bound on `limit` so a caller asking for a huge page can't re-trigger
 * the "blow up caller context" problem. Records beyond this are paged.
 */
export const MAX_LIST_LIMIT = 200;

export type ListRunsQuery = {
  /** Only return runs in this batch. */
  batchId?: string;
  /** Only return runs spawned by this parent dialog id. */
  parentDialogId?: string;
  /** One status, or a comma-separated list (e.g. "running,orphaned"). */
  status?: string;
  /** Max records to return; clamped to [1, MAX_LIST_LIMIT], default DEFAULT_LIST_LIMIT. */
  limit?: number;
  /** Number of records to skip before the page (offset pagination). */
  offset?: number;
};

export type ListRunsResult = {
  runs: RunRecord[];
  total: number;
  hasMore: boolean;
};

function parseStatusFilter(status?: string): Set<string> | undefined {
  if (typeof status !== "string" || status.trim() === "" || status === "all") {
    return undefined;
  }
  const parts = status
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return parts.length > 0 ? new Set(parts) : undefined;
}

function clampLimit(limit?: number): number {
  if (typeof limit !== "number" || !Number.isFinite(limit) || limit <= 0) {
    return DEFAULT_LIST_LIMIT;
  }
  const floored = Math.floor(limit);
  if (floored > MAX_LIST_LIMIT) return MAX_LIST_LIMIT;
  if (floored < 1) return 1;
  return floored;
}

/**
 * Query the local run registry with filter + paginate. Lazily reconciles any
 * `running` record whose pid is gone (see `checkStaleRun`) *before* filtering
 * so a newly-orphaned run is visible with its terminal status. `total` is the
 * count of records matching the filter (after reconcile, before pagination),
 * `hasMore` signals whether the page was truncated.
 *
 * Reconcile is lazy and idempotent: a record already reconciled to `orphaned`
 * has no pid and is skipped, so repeated reads don't re-probe.
 */
export function queryRunRecords(
  query: ListRunsQuery,
  deps: AgentRunControlDeps = {}
): ListRunsResult {
  let records = listRunRecords(deps);

  // Lazy reconcile: flip dead-but-still-running records to `orphaned`.
  // Done before filtering so status=orphaned picks them up on the same call.
  records = records.map((record) =>
    record.status === "running" ? (checkStaleRun(record.runId, deps) ?? record) : record
  );

  const statusSet = parseStatusFilter(query.status);
  const batchId = typeof query.batchId === "string" && query.batchId.trim() !== "" ? query.batchId.trim() : undefined;
  const parentDialogId =
    typeof query.parentDialogId === "string" && query.parentDialogId.trim() !== ""
      ? query.parentDialogId.trim()
      : undefined;

  const filtered = records.filter((record) => {
    if (batchId && record.batchId !== batchId) return false;
    if (parentDialogId && record.parentDialogId !== parentDialogId) return false;
    if (statusSet && !statusSet.has(record.status)) return false;
    return true;
  });
  filtered.sort((a, b) => {
    if ((a.status === "running") !== (b.status === "running")) {
      return a.status === "running" ? -1 : 1;
    }
    const aStarted = Date.parse(a.startedAt);
    const bStarted = Date.parse(b.startedAt);
    return ((Number.isNaN(bStarted) ? -Infinity : bStarted) -
      (Number.isNaN(aStarted) ? -Infinity : aStarted)) || b.runId.localeCompare(a.runId);
  });

  const total = filtered.length;
  const limit = clampLimit(query.limit);
  const offset =
    typeof query.offset === "number" && Number.isFinite(query.offset) && query.offset > 0
      ? Math.floor(query.offset)
      : 0;
  const sliced = filtered.slice(offset, offset + limit);
  const hasMore = offset + sliced.length < total;

  return { runs: sliced, total, hasMore };
}

// ── GC: sweep terminal records past retention ─────────────────────────────

/**
 * Retention window for terminal run records (including `orphaned`). Default
 * 7 days. Non-terminal records (`running`) are never swept — a sweep on a
 * live run would corrupt an in-flight run's registry entry.
 */
export const DEFAULT_GC_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export type GcRunRecordsResult = {
  swept: number;
  /** Run ids that were swept (for logging / tests). */
  sweptIds: string[];
  /** Runs retained because at least one file could not be deleted. */
  failedIds: string[];
};

/**
 * Sweep terminal run records whose `endedAt` (or `reconciledAt` for orphaned)
 * is older than `retentionMs`. Removes the `.json`, `.log`, and `.msg.md`
 * triplet from `~/.nolo/runs/`. Non-terminal records are never removed.
 *
 * Deletion order: auxiliary files (.log / .msg.md) first, index file (.json) LAST.
 * If any auxiliary file fails to unlink (e.g. EPERM/EBUSY), the index file is
 * retained so future GC passes can discover and retry sweeping this run.
 * ENOENT is treated as successful cleanup.
 *
 * Intended to be called opportunistically (e.g. on `list`), not on a timer.
 * `now` and `retentionMs` are injectable so the sweep is deterministic in
 * tests — the sweep never reads `Date.now()` directly.
 */
export async function gcRunRecords(
  deps: AgentRunControlDeps = {},
  options: { retentionMs?: number } = {}
): Promise<GcRunRecordsResult> {
  const fs = deps.fs ?? nodeFs;
  const now = (deps.now ?? (() => new Date()))();
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(String(now));
  const retentionMs =
    typeof options.retentionMs === "number" && options.retentionMs >= 0
      ? options.retentionMs
      : DEFAULT_GC_RETENTION_MS;

  const records = listRunRecords(deps);
  const sweptIds: string[] = [];
  const failedIds: string[] = [];

  for (const record of records) {
    if (!isRunTerminalStatus(record.status)) continue;
    if (localWriterStillOwns(record, deps)) continue;
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(record.runId) || record.runId === "." || record.runId === "..") {
      failedIds.push(record.runId);
      continue;
    }

    // Use the most recent terminal timestamp: reconciled orphans carry
    // reconciledAt; normally-ended runs carry endedAt. Fall back to startedAt
    // so a malformed-but-terminal record still ages out rather than leaking
    // forever.
    const ts = record.reconciledAt ?? record.endedAt ?? record.startedAt;
    const ageMs = nowMs - new Date(ts).getTime();
    if (!Number.isFinite(ageMs) || ageMs < retentionMs) continue;

    // A publisher holding this lock may still be creating/renaming artifacts.
    // Do not break its lock or sweep any of this run's files.
    if (fs.existsSync(`${resolveRunRecordPath(record.runId, deps.env, deps.homedir)}.lock`)) {
      failedIds.push(record.runId);
      continue;
    }
    const jsonPath = resolveRunRecordPath(record.runId, deps.env, deps.homedir);
    const logPath = resolveRunLogPath(record.runId, deps.env, deps.homedir);
    const queuePath = record.queuePath ?? resolveRunQueuePath(record.runId, deps.env, deps.homedir);
    const msgPath =
      record.msgFile ?? join(resolveRunsDir(deps.env, deps.homedir), `${record.runId}.msg.md`);

    // 1. Delete auxiliary files FIRST (.log, .msg.md, .queue.jsonl)
    // 队列文件删除走 withQueueLock 互斥，防止与并发读写交错
    const logOk = tryUnlinkFile(fs, logPath);
    const msgOk = tryUnlinkFile(fs, msgPath);
    let queueOk = true;
    if (fs.existsSync(queuePath)) {
      try {
        await withQueueLock(queuePath, deps, () => {
          tryUnlinkFile(fs, queuePath);
        });
      } catch {
        queueOk = false;
      }
    }
    // 历史遗留的报告文件与本 run 同名，顺手带走（不存在则是 no-op）。
    const runsDirForLegacy = resolveRunsDir(deps.env, deps.homedir);
    tryUnlinkFile(fs, join(runsDirForLegacy, `${record.runId}.report.md`));
    tryUnlinkFile(fs, join(runsDirForLegacy, `${record.runId}.report.json`));
    // 终态完整报告（finalize 写入；摘要在 record.lastAssistantText），随 run 一起回收。
    // Never follow an arbitrary resultFile supplied by a registry record.
    let resultOk = false;
    let artifactsOk = true;
    const artifactSweep = withRunRecordLock(record.runId, deps, () => {
      resultOk = tryUnlinkFile(fs, join(runsDirForLegacy, `${record.runId}.result.md`));
      for (const artifact of record.resultArtifacts ?? []) {
        try {
          const prefix = `${record.runId}.result.md.`;
          const name = artifact.path.slice(join(runsDirForLegacy, prefix).length);
          const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
          if (artifact.publisher !== "run-result-v1" || !/^[A-Za-z0-9._-]+$/.test(record.runId) ||
              !["pending", "bak"].includes(artifact.kind) ||
              !new RegExp(`^${uuid}\\.${artifact.kind}$`).test(name) ||
              artifact.path !== join(runsDirForLegacy, prefix + name)) throw new Error("unsafe artifact ownership");
          if (!fs.existsSync(artifact.path)) continue;
          const stat = fs.lstatSync?.(artifact.path);
          if (!stat || !stat.isFile() || stat.isSymbolicLink() ||
              fs.realpathSync?.(artifact.path) !== resolve(artifact.path) ||
              String(stat.dev) !== artifact.dev || String(stat.ino) !== artifact.ino ||
              createHash("sha256").update(fs.readFileSync(artifact.path)).digest("hex") !== artifact.sha256) {
            throw new Error("artifact identity changed");
          }
          if (!tryUnlinkFile(fs, artifact.path)) artifactsOk = false;
        } catch {
          artifactsOk = false;
        }
      }
      return true;
    }, { strict: true });
    if (!artifactSweep) artifactsOk = false;

    // 2. If any auxiliary file failed to delete, KEEP the .json index file
    // so future GC passes can discover and retry sweeping this run.
    if (!logOk || !msgOk || !queueOk || !resultOk || !artifactsOk) {
      failedIds.push(record.runId);
      continue;
    }

    // 3. Delete index .json file LAST
    const jsonOk = tryUnlinkFile(fs, jsonPath);
    if (jsonOk) {
      sweptIds.push(record.runId);
    } else {
      failedIds.push(record.runId);
    }
  }

  // Sweep abandoned publish temporaries. A crash between writeFileSync(tmp)
  // and renameSync leaves an orphan `.tmp` that nothing else ever removes, so
  // without this the runs dir grows unbounded. Only clearly-stale ones are
  // touched, so an in-flight publish from another process is never disturbed.
  try {
    const dir = resolveRunsDir(deps.env, deps.homedir);
    const statSync = fs.statSync;
    for (const entry of fs.readdirSync(dir)) {
      if (typeof entry !== "string" || !entry.endsWith(".tmp")) continue;
      const tmpPath = join(dir, entry);
      try {
        const stat = statSync?.(tmpPath);
        if (stat && nowMs - stat.mtimeMs <= TMP_STALE_MS) continue;
      } catch {
        continue;
      }
      tryUnlinkFile(fs, tmpPath);
    }
  } catch {
    // Sweeping temporaries is opportunistic; never fail a GC pass over it.
  }

  return { swept: sweptIds.length, sweptIds, failedIds };
}

export function stripBackgroundFlag(args: string[]): string[] {
  const result: string[] = [];
  for (const arg of args) {
    if (arg === "--bg" || arg.startsWith("--bg=")) continue;
    result.push(arg);
  }
  return result;
}

/**
 * 后台子进程会以 --cwd 为工作目录重新解析参数（spawnLocalBackgroundRun）。
 * --skill 的值可以是 dbKey 也可以是 md 文件路径；是相对路径时必须按
 * 「调用者的 cwd」转成绝对路径，否则子进程在 run cwd 下找不到文件（ENOENT）。
 */
export function absolutizeSkillArgs(
  args: string[],
  baseCwd: string = process.cwd()
): string[] {
  const result: string[] = [];
  const resolveIfPath = (value: string): string => {
    if (isAbsolute(value)) return value;
    const looksLikePath = value.includes("/") || value.endsWith(".md");
    return looksLikePath ? resolve(baseCwd, value) : value;
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--skill" && typeof args[i + 1] === "string") {
      result.push(arg, resolveIfPath(args[i + 1]));
      i++;
      continue;
    }
    const eqMatch = arg.match(/^--skill=(.+)$/);
    if (eqMatch) {
      result.push(`--skill=${resolveIfPath(eqMatch[1])}`);
      continue;
    }
    result.push(arg);
  }
  return result;
}

/**
 * --msg-file 根治：任务内容不走调用者的本地文件。
 * 父进程已把文件内容读入内存，spawn 前快照进 nolo runs 目录
 * （~/.nolo/runs/<runId>.msg.md），子进程参数里的 --msg-file 一律改写为
 * 该快照的绝对路径——即使调用者随后移动/删除原 spec 文件，run 也不受影响。
 */
export function rewriteMsgFileArg(args: string[], messagePath: string): string[] {
  const result: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--msg-file" && typeof args[i + 1] === "string") {
      result.push(arg, messagePath);
      i++;
      continue;
    }
    if (arg.startsWith("--msg-file=")) {
      result.push(`--msg-file=${messagePath}`);
      continue;
    }
    result.push(arg);
  }
  return result;
}

function resolveValidCliEntrypoint(cliEntrypointPath?: string, fs: FsLike = nodeFs): string {
  const entrypoint = cliEntrypointPath ?? resolveCliEntrypointPath();
  if (!fs.existsSync(entrypoint)) throw new RuntimeVersionMismatchError("runtime entrypoint missing");
  // Injected test filesystems may not implement realpath; production always does.
  return fs === nodeFs ? resolveExactRuntimeEntrypoint(entrypoint) : String(fs.realpathSync?.(entrypoint) ?? entrypoint);
}

export function buildAgentRunChildCommand(
  options: {
    rawArgs: string[];
    commandPath?: string[];
    cliEntrypointPath?: string;
    messagePath?: string;
  },
  deps: AgentRunControlDeps = {}
): { execPath: string; childArgs: string[] } {
  const fs = deps.fs ?? nodeFs;
  const execPath = getHostRuntimeExecutable();
  const commandParts = options.commandPath ?? [];
  // 子进程以 run cwd 启动并重解析参数：--msg-file 改写为 nolo runs 目录里的
  // 内容快照（不依赖调用者本地文件）；--skill 相对路径按调用者 cwd 绝对化。
  let strippedArgs = stripBackgroundFlag(options.rawArgs);
  if (options.messagePath) {
    strippedArgs = rewriteMsgFileArg(strippedArgs, options.messagePath);
  }
  strippedArgs = absolutizeSkillArgs(strippedArgs);
  if (isCompiledBinary() || options.cliEntrypointPath === process.execPath || options.cliEntrypointPath === execPath) {
    const fixed = resolveValidCliEntrypoint(isCompiledBinary() ? execPath : options.cliEntrypointPath ?? execPath, fs);
    return { execPath: fixed, childArgs: [...commandParts, ...strippedArgs] };
  }
  const entrypoint = resolveValidCliEntrypoint(options.cliEntrypointPath, fs);
  if (entrypoint === execPath) {
    return { execPath, childArgs: [...commandParts, ...strippedArgs] };
  }
  return { execPath, childArgs: [entrypoint, ...commandParts, ...strippedArgs] };
}

/**
 * 读一次本机内存；任何失败都退化为 null。
 * 存在的唯一目的是保证「读内存」永远不会成为派发失败的原因。
 */
function safeReadHostMemory(
  reader: () => HostMemorySnapshot | null
): HostMemorySnapshot | null {
  try {
    return reader();
  } catch {
    return null;
  }
}

/**
 * 把内存提示写到已有 output 通道；返回写出去的文案（未写则 undefined）。
 * 写不进去（output.write 抛错）也只是没有这行提示，spawn 结果照常返回。
 */
function emitHostMemoryNotice(
  mem: HostMemorySnapshot | null,
  output: OutputLike | undefined
): string | undefined {
  if (!mem || !output) return undefined;
  let notice: string;
  try {
    notice = formatHostMemoryLine(mem);
  } catch {
    return undefined;
  }
  try {
    output.write(`${notice}\n`);
  } catch {
    // 提示通道坏了不影响派发结果，但字段仍如实反映「读过并格式化成功」。
    return notice;
  }
  return notice;
}

function trustedLocalWorktree(cwd: string, deps: AgentRunControlDeps): { root: string; gitDir: string; commonDir: string } | undefined {
  const fs = deps.fs ?? nodeFs;
    try {
      const env = { ...process.env, ...deps.env };
      for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
      const exec = deps.execFileSync ?? nodeExecFileSync;
      const git = (args: string[]) => exec("git", args, {
        cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000,
      }).trim();
      const real = (path: string) => String((fs.realpathSync ?? nodeFs.realpathSync)(path));
      const [dir, top, common] = git(["rev-parse", "--path-format=absolute", "--git-dir", "--show-toplevel", "--git-common-dir"]).split("\n");
      if (!dir || !top || !common || ![dir, top, common].every(isAbsolute)) return;
      const root = real(top), gitDir = real(dir), commonDir = real(common);
      const marker = join(root, ".git");
      const stat = (path: string) => (fs.lstatSync ?? nodeFs.lstatSync)(path);
      if (stat(marker).isSymbolicLink() || stat(commonDir).isSymbolicLink()) return;
      if (gitDir === commonDir) {
        // Main worktree: its own physical .git directory, not a redirect gitfile.
        if (!stat(marker).isDirectory() || real(marker) !== commonDir) return;
      } else {
        const registry = join(commonDir, "worktrees");
        if (stat(registry).isSymbolicLink() || dirname(gitDir) !== real(registry) ||
            !stat(gitDir).isDirectory() || stat(gitDir).isSymbolicLink() || !stat(marker).isFile()) return;
        const text = String(fs.readFileSync(marker, "utf8")).trim();
        if (!text.startsWith("gitdir: ") || real(resolve(root, text.slice(8))) !== gitDir) return;
        // Check BOTH backlinks, not merely a gitfile pointing at somebody else's repo.
        const back = String(fs.readFileSync(join(gitDir, "gitdir"), "utf8")).trim();
        const commonBack = String(fs.readFileSync(join(gitDir, "commondir"), "utf8")).trim();
        if (real(resolve(gitDir, back)) !== real(marker) || real(resolve(gitDir, commonBack)) !== commonDir) return;
      }
      const registered = git(["worktree", "list", "--porcelain"]).split("\n")
        .filter(line => line.startsWith("worktree ")).map(line => line.slice(9));
      if (!registered.some(path => real(path) === root)) return;
      // Establish ownership of commonDir by the registered main worktree too.
      const mainMarker = registered[0] && join(registered[0], ".git");
      if (!mainMarker || stat(mainMarker).isSymbolicLink() || !stat(mainMarker).isDirectory() ||
          real(mainMarker) !== commonDir) return;
      return { root, gitDir, commonDir };
    } catch { return; } // Untrusted worktree metadata is never recorded as a claim scope.
  }

/** Diagnostic only: absence of a published PID is never absence of a child. */
export function localWriterRecovery(record: RunRecord): {
  state: "required"; reason: "owner-unpublished"; automaticReleaseAllowed: false;
  runId: string; canonicalCwd: string; requiredEvidence: string;
} | undefined {
  if (record.localWriterClaim?.state !== "held" || (typeof record.pid === "number" && record.pid > 0)) return;
  return { state: "required", reason: "owner-unpublished", automaticReleaseAllowed: false,
    runId: record.runId, canonicalCwd: record.localWriterClaim.cwd,
    requiredEvidence: "native launch receipt proving no live child; parent death/timeouts/process-name search are insufficient" };
}

/** Explicit fencing, not death inference. prepared can NEVER run, even after late spawn. */
export function revokePreparedWriterLaunch(runId: string, attemptId: string, deps: AgentRunControlDeps = {}): "revoked" | "already-revoked" | "blocked" {
  if (!/^[A-Za-z0-9_-]+$/.test(runId) || !attemptId) return "blocked";
  return withRunRecordLock("local-writer-admission", deps, () => {
    const snapshot = readRunRecord(runId, deps);
    if (!snapshot) return "blocked" as const;
    return withRunRecordLock(runId, deps, () => {
      const latest = readRunRecord(runId, deps);
      if (!latest || JSON.stringify(latest) !== JSON.stringify(snapshot)) return "blocked" as const;
      const launch = latest.writerLaunch;
      if (launch?.protocol !== "fenced-launch-v1" || launch.attemptId !== attemptId) return "blocked" as const;
      if (launch.phase === "revoked") return latest.localWriterClaim?.state === "released" ? "already-revoked" as const : "blocked" as const;
      if (launch.phase !== "prepared" || latest.localWriterClaim?.state !== "held" ||
          latest.execution?.state !== "known" || latest.execution.owner.state !== "unknown" ||
          latest.execution.canonicalCwd !== latest.localWriterClaim.cwd || latest.pid !== undefined ||
          latest.cwd !== latest.localWriterClaim.cwd || latest.execution.kind !== "host-local" ||
          latest.execution.permissions.readOnly || !latest.execution.permissions.hostWritesAuthorized) return "blocked" as const;
      launch.phase = "revoked";
      latest.localWriterClaim.state = "released";
      writeRunRecord(latest, deps);
      return "revoked" as const;
    }, { strict: true, requireDeadOwner: true }) ?? "blocked";
  }, { strict: true, requireDeadOwner: true }) ?? "blocked";
}

function localWriterStillOwns(record: RunRecord, deps: AgentRunControlDeps): boolean {
  if (record.localWriterClaim?.state !== "held") return false;
  if (typeof record.pid !== "number" || record.pid <= 0) return true;
  const e = record.execution;
  const observed = e?.state === "known" && e.owner.state === "verified" ? nativeOwner(record.pid, deps) : undefined;
  const reused = observed?.state === "verified" && e?.state === "known" && e.owner.state === "verified" &&
    (observed.startedAt !== e.owner.startedAt || (observed.linux?.bootId !== e.owner.linux?.bootId || observed.linux?.startTicks !== e.owner.linux?.startTicks));
  if (!isPidGone(record.pid, deps) && !reused) return true;
  const snapshot = JSON.stringify(record);
  const released = withRunRecordLock(record.runId, deps, () => {
    const latest = readRunRecord(record.runId, deps);
    if (!latest || JSON.stringify(latest) !== snapshot) return false;
    latest.localWriterClaim!.state = "released";
    writeRunRecord(latest, deps);
    return true;
  }, { strict: true });
  return released !== true;
}

function acquireLocalWriterClaim(runId: string, cwd: string, deps: AgentRunControlDeps): string {
  const fs = deps.fs ?? nodeFs;
  // No fallback to a lexical/model-provided identity if canonicalization fails.
  const canonical = String((fs.realpathSync ?? nodeFs.realpathSync)(cwd));
  // Git's environment and arbitrary repository gitfiles are not ownership evidence.
  const worktree = trustedLocalWorktree(canonical, deps);
  const acquired = withRunRecordLock("local-writer-admission", deps, () => {
    const updated = withRunRecordLock(runId, deps, () => {
      const record = readRunRecord(runId, deps);
      if (!record) throw new Error(`[local-writer-resource] missing run ${runId}`);
      if (record.writerLaunch?.phase === "revoked") throw new Error("[local-writer-resource] claim attempt revoked");
      record.localWriterClaim = { cwd: canonical, ...(worktree ? { worktree } : {}), state: "held" };
      if (record.writerLaunch && record.execution?.state === "known" && record.execution.owner.state === "verified" && record.pid === process.pid) {
        record.writerLaunch.phase = "granted";
      }
      writeRunRecord(record, deps);
      return true;
    }, { strict: true });
    if (!updated) throw new Error(`[local-writer-resource] run lock busy: ${runId}`);
    return true;
  }, { strict: true, requireDeadOwner: true });
  if (!acquired) throw new Error("[local-writer-resource] admission lock busy; no child spawned");
  return canonical;
}

/** Native identity only: no environment or self-reported registry fields. */
function nativeOwner(pid: number, deps: AgentRunControlDeps): Extract<RunExecution, { state: "known" }>["owner"] {
  const first = probeProcessStartTime(pid, deps);
  let linux: { bootId: string; startTicks: string } | undefined;
  if ((deps.platform ?? process.platform) === "linux") {
    try {
      const stat = nodeFs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const startTicks = stat.slice(stat.lastIndexOf(")") + 2).split(/\s+/)[19];
      const bootId = nodeFs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
      if (/^\d+$/.test(startTicks) && bootId) linux = { startTicks, bootId };
    } catch { return { state: "unknown" }; }
  }
  const second = probeProcessStartTime(pid, deps);
  if (!first || !second || first.getTime() !== second.getTime() || isPidGone(pid, deps) ||
      ((deps.platform ?? process.platform) === "linux" && !linux)) return { state: "unknown" };
  return { state: "verified", pid, startedAt: first.toISOString(), source: "parent-native", ...(linux ? { linux } : {}) };
}

/** Child validation is read-only and precedes all identity publication/activity writes. */
export function validateLocalWriterChild(runId: string, cwd: string, policy: LocalExecutionRequest, deps: AgentRunControlDeps = {}) {
  const fail = (reason = "facts"): never => { throw new Error(`[local-writer-resource] child binding unknown or mismatched: ${reason}`); };
  if (!/^[A-Za-z0-9_-]+$/.test(runId)) fail();
  const validated = withRunRecordLock(runId, deps, () => {
    const r = readRunRecord(runId, deps), e = r?.execution;
    const launch = r?.writerLaunch;
    if (launch && (launch.protocol !== "fenced-launch-v1" || launch.phase !== "granted" ||
        launch.attemptId !== deps.env?.NOLO_WRITER_LAUNCH_ATTEMPT)) fail("launch grant missing/revoked");
    const native = nativeOwner(process.pid, deps);
    const real = String((deps.fs?.realpathSync ?? nodeFs.realpathSync)(cwd));
    if (!r || r.runId !== runId || r.pid !== process.pid || r.status !== "running" || e?.state !== "known" ||
        e.kind !== "host-local" || e.runtimeKey !== "local" || e.device.kind !== "localhost" ||
        e.device.hostname !== nodeHostname() || e.device.platform !== process.platform ||
        !["cli-command-authorized", "cli-tool-dispatch-authorized"].includes(e.provenance) ||
        e.owner.state !== "verified" || native.state !== "verified" || e.owner.pid !== process.pid ||
        e.owner.startedAt !== native.startedAt || (e.owner.linux?.bootId !== native.linux?.bootId || e.owner.linux?.startTicks !== native.linux?.startTicks) ||
        r.processIdentity !== "verified" || r.processStartedAt !== e.owner.startedAt ||
        e.canonicalCwd !== real || r.cwd !== real ||
        e.permissions.hostWritesAuthorized !== policy.hostWritesAuthorized || e.permissions.readOnly !== policy.readOnly) fail("native identity/authorization");
    if (e?.state !== "known") return fail();
    const set = (v?: string[]) => JSON.stringify(v === undefined ? null : [...new Set(v)].sort());
    if (set(e.permissions.allowedToolNames) !== set(policy.allowedToolNames) ||
        (!policy.readOnly && set(e.permissions.blockedToolNames) !== set(policy.blockedToolNames)) ||
        JSON.stringify(e.worktree) !== JSON.stringify(trustedLocalWorktree(real, deps))) fail("scope/worktree");
    if (!policy.readOnly && (!policy.hostWritesAuthorized || r?.localWriterClaim?.state !== "held" ||
        r.localWriterClaim.cwd !== real ||
        (e.worktree && (r.localWriterClaim.worktree?.root !== e.worktree.root || r.localWriterClaim.worktree.gitDir !== e.worktree.gitDir)))) fail();
    // A source update can change read-only defaults between parent and child launches.
    const blockedToolNames = policy.readOnly
      ? [...new Set([...(e.permissions.blockedToolNames ?? []), ...(policy.blockedToolNames ?? [])])]
      : policy.blockedToolNames;
    return { blockedToolNames };
  }, { strict: true, requireDeadOwner: true });
  return validated ?? fail("registry lock busy");
}

/** Only a native-live publishing parent justifies bounded synchronization. */
export async function awaitLocalWriterChild(runId: string, cwd: string, policy: LocalExecutionRequest, deps: AgentRunControlDeps = {}) {
  if (!/^[A-Za-z0-9_-]+$/.test(runId)) throw new Error("[local-writer-resource] child binding invalid id");
  const deadline = Date.now() + 2000;
  for (;;) {
    const r = readRunRecord(runId, deps);
    const publication = r?.ownerPublication;
    if (r?.writerLaunch && (r.writerLaunch.phase === "revoked" || r.writerLaunch.attemptId !== deps.env?.NOLO_WRITER_LAUNCH_ATTEMPT)) {
      throw new Error("[local-writer-resource] child binding launch revoked/mismatched");
    }
    const native = publication ? nativeOwner(publication.parent.pid, deps) : { state: "unknown" as const };
    const parentLive = publication && native.state === "verified" && publication.parent.startedAt === native.startedAt &&
      publication.parent.linux?.bootId === native.linux?.bootId && publication.parent.linux?.startTicks === native.linux?.startTicks;
    try {
      return validateLocalWriterChild(runId, cwd, policy, deps);
    } catch (error) {
      const lockBusy = String(error).includes("registry lock busy");
      const pending = publication?.state === "pending" && r?.execution?.state === "known" && r.execution.owner.state === "unknown";
      if (!parentLive || (!pending && !lockBusy) || Date.now() >= deadline) throw error;
      // Timer only bounds waiting. It never releases a claim or fabricates identity.
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  }
}

/** Resolve immutable local continuation facts; never recover permissions from today's cwd/env. */
export function resolveLocalContinuation(record: RunRecord, deps: AgentRunControlDeps = {}): { cwd: string; policy: LocalExecutionRequest; rawArgs: string[] } {
  const fail = (why: string): never => { throw new Error(`[local-continuation] ${why}; dispatch a fresh explicitly authorized run`); };
  const e = record.execution;
  if (e?.state !== "known" || e.kind !== "host-local" || e.runtimeKey !== "local" ||
      e.device?.kind !== "localhost" || e.device.hostname !== nodeHostname() || e.device.platform !== process.platform ||
      !["cli-command-authorized", "cli-tool-dispatch-authorized"].includes(e.provenance) ||
      typeof e.permissions?.readOnly !== "boolean" || typeof e.permissions.hostWritesAuthorized !== "boolean" ||
      (!e.permissions.readOnly && !e.permissions.hostWritesAuthorized)) return fail("execution unknown or unsupported");
  const lists = [e.permissions.allowedToolNames, e.permissions.blockedToolNames];
  if (lists.some(v => v !== undefined && (!Array.isArray(v) || v.some(t => typeof t !== "string" || !t || t.startsWith("--"))))) return fail("tool scope invalid");
  let cwd: string;
  try {
    if (!e.canonicalCwd || !isAbsolute(e.canonicalCwd) || record.cwd !== e.canonicalCwd) return fail("cwd identity missing");
    const fs = deps.fs ?? nodeFs;
    cwd = String((fs.realpathSync ?? nodeFs.realpathSync)(e.canonicalCwd));
    if (cwd !== e.canonicalCwd || !(fs.statSync ?? nodeFs.statSync)(cwd).isDirectory()) return fail("cwd drift");
    if (JSON.stringify(e.worktree) !== JSON.stringify(trustedLocalWorktree(cwd, deps))) return fail("cwd worktree changed");
  } catch { return fail("cwd missing or moved"); }
  // Read-only owners also cannot be continued while their process might still execute.
  const death = record.ownerDeath;
  const hasDeath = !record.pid && death && death.pid > 0 &&
    JSON.stringify(death.executionOwner) === JSON.stringify(e.owner) &&
    (!record.localWriterClaim || record.localWriterClaim.state === "released");
  if (!hasDeath && (typeof record.pid !== "number" || record.pid <= 0)) return fail("old owner unknown");
  const current = hasDeath ? { state: "unknown" as const } : nativeOwner(record.pid!, deps);
  const old = e.owner;
  const reused = old?.state === "verified" && current.state === "verified" &&
    (old.pid !== current.pid || old.startedAt !== current.startedAt || old.linux?.bootId !== current.linux?.bootId || old.linux?.startTicks !== current.linux?.startTicks);
  if (!hasDeath && !isPidGone(record.pid!, deps) && !reused) return fail("old owner live or unknown");
  if (!e.permissions.readOnly && (record.localWriterClaim?.cwd !== cwd ||
      !["held", "released"].includes(record.localWriterClaim.state))) return fail("writer claim unknown");
  const policy: LocalExecutionRequest = { runtimeKey: "local", ...e.permissions, provenance: "cli-tool-dispatch-authorized" };
  const rawArgs = ["--runtime-key", "local", ...(policy.hostWritesAuthorized ? ["--allow-host-writes"] : []),
    ...(policy.readOnly ? ["--read-only"] : []),
    ...(policy.allowedToolNames ?? []).flatMap(t => ["--allowed-tool", t]),
    ...(policy.blockedToolNames ?? []).flatMap(t => ["--blocked-tool", t])];
  return { cwd, policy, rawArgs };
}

/** True foreground uses the existing registry and exact same admission lock. */
export function registerLocalForegroundWriter(cwd: string, policy: LocalExecutionRequest, agentKey: string, deps: AgentRunControlDeps = {}): string {
  const fs = deps.fs ?? nodeFs;
  const canonical = String((fs.realpathSync ?? nodeFs.realpathSync)(cwd));
  const owner = nativeOwner(process.pid, deps);
  if (owner.state !== "verified" || policy.readOnly || !policy.hostWritesAuthorized) {
    throw new Error("[local-writer-resource] foreground native identity/authorization unknown");
  }
  const runId = defaultGenerateRunId();
  fs.mkdirSync(resolveRunsDir(deps.env, deps.homedir), { recursive: true });
  const worktree = trustedLocalWorktree(canonical, deps);
  const record: RunRecord = { runId, agentKey, writerLaunch: { protocol: "fenced-launch-v1", attemptId: randomUUID(), phase: "prepared" }, cwd: canonical, startedAt: (deps.now?.() ?? new Date()).toISOString(),
    status: "running", logPath: resolveRunLogPath(runId, deps.env, deps.homedir), pid: process.pid, processStartedAt: owner.startedAt, processIdentity: "verified",
    execution: { state: "known", kind: "host-local", runtimeKey: "local", canonicalCwd: canonical,
      device: { kind: "localhost", hostname: nodeHostname(), platform: process.platform },
      ...(worktree ? { worktree } : {}), permissions: { hostWritesAuthorized: policy.hostWritesAuthorized, readOnly: policy.readOnly,
        ...(policy.allowedToolNames ? { allowedToolNames: [...policy.allowedToolNames] } : {}),
        ...(policy.blockedToolNames ? { blockedToolNames: [...policy.blockedToolNames] } : {}) }, provenance: policy.provenance, owner } };
  writeRunRecord(record, deps);
  try { acquireLocalWriterClaim(runId, canonical, deps); }
  catch (error) { finalizeRunRecord(runId, { status: "failed", exitCode: 1, note: String(error) }, deps); throw error; }
  return runId;
}

function releaseUnspawnedLocalWriterClaim(runId: string, deps: AgentRunControlDeps): void {
  const released = withRunRecordLock(runId, deps, () => {
    const record = readRunRecord(runId, deps);
    if (record?.localWriterClaim) {
      if (record.writerLaunch?.phase === "prepared") record.writerLaunch.phase = "revoked";
      record.localWriterClaim.state = "released";
      writeRunRecord(record, deps);
    }
    return true;
  }, { strict: true });
  if (!released) throw new Error(`[local-writer-resource] release lock busy: ${runId}`);
}

/** Persist startup evidence under the same lock used by terminal arbitration. */
const startupPhaseOrder: Record<RunStartupPhase, number> = { spawn: 0, initializing: 1, protocol_validated: 2, model: 3 };

export async function recordRunStartup(runId: string, phase: RunStartupPhase, deps: AgentRunControlDeps = {}): Promise<void> {
  const attempt = () => withRunRecordLock(runId, deps, () => {
    const record = readRunRecord(runId, deps);
    if (!record || isRunTerminalStatus(record.status)) return true;
    if (record.pid != null && record.pid !== process.pid) return true;
    if (record.startup && startupPhaseOrder[record.startup.phase] >= startupPhaseOrder[phase]) return true;
    record.startup = { protocol: AGENT_RUN_PROTOCOL, phase };
    writeRunRecord(record, deps);
    return true;
  }, { strict: true });
  const deadline = Date.now() + 2000;
  while (!attempt()) {
    if (Date.now() >= deadline) throw new Error(`Startup evidence lock busy: ${runId}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

/** Exit is not success: without a child result even code 0 is a failed run. */
export async function settleBackgroundProcessExit(
  runId: string, code: number | null, signal: string | null, deps: AgentRunControlDeps = {},
): Promise<void> {
  const deadline = Date.now() + 2000;
  while (true) {
    const settled = withRunRecordLock(runId, deps, () => {
      const record = readRunRecord(runId, deps);
      if (!record) return true;
      if (isRunTerminalStatus(record.status)) {
        record.processExit = { code, signal };
        writeRunRecord(record, deps);
        return true;
      }
      return false;
    }, { strict: true });
    if (settled === true) return;
    if (settled === false) {
      const result = transitionRunToTerminal(runId, {
        status: signal === "SIGTERM" || signal === "SIGKILL" ? "killed" : "failed",
        exitCode: code ?? 1, processExit: { code, signal },
        failureReason: signal === "SIGTERM" || signal === "SIGKILL" ? "cancelled" : "startup_failed",
        note: `Child exited without terminal result (code=${code}, signal=${signal})`,
      }, deps);
      if (result.kind !== "contended") return;
    }
    if (Date.now() >= deadline) throw new Error(`Process exit settlement lock busy: ${runId}`);
    await (deps.sleep ?? defaultSleep)(20);
  }
}

export async function spawnLocalBackgroundRun(
  input: {
    /** Host adapter only; not a CLI option or tool argument. */
    evidenceScope?: RunRecord["evidenceScope"];
    dispatchSpeedProvenance?: DispatchSpeedProvenance;
    rawArgs: string[];
    commandPath?: string[];
    cliEntrypointPath?: string;
    agentKey: string;
    agentName?: string;
    /** Host adapter only: 派发者身份（当前运行 agent）；不来自模型工具参数。 */
    callerAgentKey?: string;
    /** 短标题（展示用）；写进 run 记录前会归一化。 */
    title?: string;
    cwd?: string;
    msgFile?: string;
    /** 已解析的任务内容；提供时会快照进 runs 目录并让子进程读快照而非原始文件。 */
    message?: string;
    timeoutMs?: number;
    /**
     * Optional batch id to group this run with siblings. When omitted a new
     * batch id is generated so every run carries one, letting callers filter
     * by batch on the read path. Persisted on the run record.
     */
    batchId?: string;
    selectionCheck?: SelectionCheck;
    /**
     * Parent dialog id (the orchestrator's dialog) that spawns this run.
     * Persisted on the run record so TUI can filter runs by conversation.
     */
    parentDialogId?: string;
    /**
     * 续跑目标对话（continueDialogId）。与 parentDialogId 不同：parent 是发起方
     * 的对话，dialog 是这条 run 正在写的那条对话。必须在 spawn 时就落盘——否则
     * 用户在自己开着该对话的 TUI 里，整段 running 期间都看不到「另一边在跑」。
     */
    dialogId?: string;
    dodCommands?: string[];
    ephemeral?: boolean;
    /** 父进程解析出的凭证组（写进 run 记录，供并发扇出守卫判定）。 */
    credentialGroup?: string;
    /** 续跑时原 run 的 runId（写进新 run 记录与 .result.md 头）。 */
    continuedFrom?: string;
    /** Host adapter only: explicit local + allowHostWrites, not a model resource id. */
    claimLocalWrites?: boolean;
    /** Internal authorized adapter input, never raw model/env metadata. */
    localExecution?: LocalExecutionRequest;
    output: OutputLike;
  },
  deps: AgentRunControlDeps = {}
): Promise<{
  runId: string;
  pid?: number;
  logPath: string;
  queuePath: string;
  batchId: string;
  /** 派发时解析并落盘的展示名（显式优先 → 配置回读 → agentKey 短标识）。 */
  agentName: string;
  /** 派发时打到 output 上的那行本机内存文案（供上层展示/记录）；读不到则无。 */
  hostMemoryNotice?: string;
}> {
  const homedir = deps.homedir ?? nodeHomedir;
  const env: EnvLike = deps.env ?? (deps.homedir ? { ...process.env, NOLO_HOME: join(homedir(), ".nolo") } : process.env);
  const resolvedDeps: AgentRunControlDeps = { ...deps, env, homedir };
  const fs = deps.fs ?? nodeFs;
  const spawn = deps.spawn ?? nodeSpawn;
  const generateRunId = deps.generateRunId ?? defaultGenerateRunId;
  const now = deps.now ?? (() => new Date());

  const runId = generateRunId();
  const batchId = input.batchId ?? (deps.generateBatchId ?? defaultGenerateBatchId)();

  const logPath = resolveRunLogPath(runId, env, homedir);
  const queuePath = resolveRunQueuePath(runId, env, homedir);
  const recordPath = resolveRunRecordPath(runId, env, homedir);
  const runsDir = resolveRunsDir(env, homedir);
  fs.mkdirSync(runsDir, { recursive: true });

  // 任务内容快照：子进程只依赖 nolo runs 目录，不依赖调用者的本地文件。
  let messagePath: string | undefined;
  if (typeof input.message === "string") {
    messagePath = join(runsDir, `${runId}.msg.md`);
    fs.writeFileSync(messagePath, input.message);
  }

  const rawDodCommands: string[] = [];
  if (Array.isArray(input.rawArgs)) {
    for (let index = 0; index < input.rawArgs.length; index += 1) {
      if (input.rawArgs[index] === "--dod" && input.rawArgs[index + 1]) {
        rawDodCommands.push(input.rawArgs[index + 1]);
        index += 1;
      }
    }
  }
  const dodCommands =
    input.dodCommands && input.dodCommands.length > 0
      ? input.dodCommands
      : rawDodCommands.length > 0
        ? rawDodCommands
        : undefined;

  let spawnHead: string | undefined;
  const targetCwd = input.cwd ?? process.cwd();
  try {
    const execFile = deps.execFileSync ?? nodeExecFileSync;
    const out = execFile("git", ["rev-parse", "HEAD"], {
      cwd: targetCwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    }).trim();
    if (out && /^[0-9a-fA-F]{7,40}$/.test(out)) {
      spawnHead = out;
    }
  } catch {
    // git rev-parse 失败留空
  }

  const executionRequest = input.localExecution;
  if (executionRequest && (executionRequest.runtimeKey !== "local" ||
      typeof executionRequest.readOnly !== "boolean" || typeof executionRequest.hostWritesAuthorized !== "boolean" ||
      (!executionRequest.readOnly && !executionRequest.hostWritesAuthorized))) {
    throw new Error("Invalid authorized local execution facts");
  }
  const canonicalCwd = executionRequest
    ? String((fs.realpathSync ?? nodeFs.realpathSync)(targetCwd)) : undefined;
  const executionWorktree = canonicalCwd ? trustedLocalWorktree(canonicalCwd, resolvedDeps) : undefined;
  const execution: RunExecution = executionRequest ? {
    state: "known", kind: "host-local", runtimeKey: "local",
    device: { kind: "localhost", hostname: nodeHostname(), platform: deps.platform ?? process.platform },
    canonicalCwd: canonicalCwd!,
    ...(executionWorktree ? { worktree: executionWorktree } : {}),
    permissions: { hostWritesAuthorized: executionRequest.hostWritesAuthorized, readOnly: executionRequest.readOnly,
      ...(executionRequest.allowedToolNames ? { allowedToolNames: [...executionRequest.allowedToolNames] } : {}),
      ...(executionRequest.blockedToolNames ? { blockedToolNames: [...executionRequest.blockedToolNames] } : {}) },
    provenance: executionRequest.provenance, owner: { state: "unknown" },
  } : { state: "unknown", reason: "missing-host-facts" };
  const title = normalizeRunTitle(input.title);
  const record: RunRecord = {
    ...(input.evidenceScope ? { evidenceScope: input.evidenceScope } : {}),
    ...(input.dispatchSpeedProvenance ? { dispatchSpeedProvenance: input.dispatchSpeedProvenance } : {}),
    runId,
    startup: { protocol: AGENT_RUN_PROTOCOL, phase: "spawn" },
    agentKey: input.agentKey,
    agentName: input.agentName?.trim() || shortAgentKey(input.agentKey),
    ...(typeof input.callerAgentKey === "string" && input.callerAgentKey.trim()
      ? { callerAgentKey: input.callerAgentKey.trim() }
      : {}),
    ...(title ? { title } : {}),
    cwd: canonicalCwd ?? input.cwd,
    execution,
    ...(executionRequest ? { writerLaunch: { protocol: "fenced-launch-v1" as const, attemptId: randomUUID(), phase: "prepared" as const } } : {}),
    ...(executionRequest ? (() => { const parent = nativeOwner(process.pid, resolvedDeps); return parent.state === "verified" ? { ownerPublication: { state: "pending" as const, parent } } : {}; })() : {}),
    ...(messagePath ? { msgFile: messagePath } : input.msgFile ? { msgFile: input.msgFile } : {}),
    startedAt: now().toISOString(),
    ...(typeof input.timeoutMs === "number" ? { timeoutMs: input.timeoutMs } : {}),
    status: "running",
    logPath,
    queuePath,
    batchId,
    ...(input.selectionCheck ? { selectionCheck: input.selectionCheck } : {}),
    ...(typeof input.credentialGroup === "string" && input.credentialGroup.trim()
      ? { credentialGroup: input.credentialGroup.trim() }
      : {}),
    ...(typeof input.parentDialogId === "string" && input.parentDialogId.trim()
      ? { parentDialogId: input.parentDialogId.trim() }
      : {}),
    ...(typeof input.dialogId === "string" && input.dialogId.trim()
      ? { dialogId: input.dialogId.trim() }
      : {}),
    ...(dodCommands && dodCommands.length > 0 ? { dodCommands } : {}),
    ...(spawnHead ? { spawnHead } : {}),
    ...(input.ephemeral ? { ephemeral: true } : {}),
    ...(typeof input.continuedFrom === "string" && input.continuedFrom.trim()
      ? { continuedFrom: input.continuedFrom.trim() }
      : {}),
  };
  fs.writeFileSync(recordPath, JSON.stringify(record, null, 2));

  const rawArgsWithQueue = (input.rawArgs ?? []).some(
    (arg) => arg === "--queue-file" || arg.startsWith("--queue-file=")
  )
    ? input.rawArgs
    : [...(input.rawArgs ?? []), "--queue-file", queuePath];

  let childCommand: ReturnType<typeof buildAgentRunChildCommand>;
  try { childCommand = buildAgentRunChildCommand(
    {
      rawArgs: rawArgsWithQueue,
      commandPath: input.commandPath,
      cliEntrypointPath: input.cliEntrypointPath,
      messagePath,
    },
    deps
  ); } catch (error) {
    const result = await settleRunTerminalAuthoritatively(runId, {
      status: "failed", exitCode: 1,
      failureReason: error instanceof RuntimeVersionMismatchError ? "runtime_version_mismatch" : "startup_failed",
      note: String(error),
    }, resolvedDeps, (id, update, d) => transitionRunToTerminal(id, update, d));
    if (result.kind === "contended") throw new Error(`Startup settlement lock busy: ${runId}; ${error}`);
    throw error;
  }
  const { execPath, childArgs } = childCommand;

  const childEnv: EnvLike = {
    ...env,
    NOLO_AGENT_RUN_PROTOCOL: AGENT_RUN_PROTOCOL,
    NOLO_AGENT_RUN_CONTENT_IDENTITY: HOST_RUNTIME_CONTENT_IDENTITY,
    NOLO_AGENT_RUN_CHILD: "1",
    NOLO_AGENT_RUN_ID: runId,
    ...(record.writerLaunch ? { NOLO_WRITER_LAUNCH_ATTEMPT: record.writerLaunch.attemptId } : {}),
  };

  // Do not propagate retired cumulative budgets, including inherited legacy env.
  if (!record.writerLaunch) delete childEnv.NOLO_WRITER_LAUNCH_ATTEMPT;
  delete childEnv.NOLO_SUBTASK_MAX_TOOL_CALLS;
  delete childEnv.NOLO_SUBTASK_MAX_WALL_CLOCK_MS;

  let hostMemory: HostMemorySnapshot | null = null;
  let reservation: MemoryReservationHandle | undefined;
  const logFd = fs.openSync(logPath, "a");
  // FsLike 是 node:fs 的宽面（readFileSync 带重载），预留模块只声明它真正用到的
  // 窄面。在这里显式收敛签名，而不是把 `fs` 强转过去：转换点集中在一处，越界
  // 调用在编译期就能发现。
  const reservationFs: HostMemoryReservationFs = {
    existsSync: (path) => fs.existsSync(path),
    readFileSync: (path, encoding) => fs.readFileSync(path, encoding as BufferEncoding) as string,
    writeFileSync: (path, data, options) => fs.writeFileSync(path, data, options),
    mkdirSync: (path, options) => fs.mkdirSync(path, options),
    readdirSync: (path) => fs.readdirSync(path),
    ...(fs.renameSync ? { renameSync: (from: string, to: string) => fs.renameSync!(from, to) } : {}),
    ...(fs.statSync
      ? { statSync: (path: string) => ({ mtimeMs: fs.statSync!(path).mtimeMs }) }
      : {}),
  };
  let proc: ChildProcess;
  let preparedScope: string | undefined;
  const launchScope = (r: RunRecord) => JSON.stringify({ cwd: r.cwd, execution: r.execution, claim: r.localWriterClaim, publication: r.ownerPublication });
  try {
    reservation = reserveHostMemory({
      runsDir, runId, fs: reservationFs, now: resolvedDeps.now,
      readHostMemory: () => (hostMemory = (resolvedDeps.readHostMemory ?? readHostMemory)()),
      // Admission remains conservative for existing reservations; no OS probes on startup.
      getProcessStartTime: () => null,
      withLock: (id, fn, opts) => withRunRecordLock(id, resolvedDeps, fn, opts),
    });
    const spawnCwd = input.claimLocalWrites
      ? acquireLocalWriterClaim(runId, input.cwd ?? process.cwd(), resolvedDeps) : canonicalCwd ?? input.cwd;
    if (record.writerLaunch) {
      const prepared = readRunRecord(runId, resolvedDeps);
      if (!prepared || prepared.writerLaunch?.phase !== "prepared" || prepared.writerLaunch.attemptId !== record.writerLaunch.attemptId) throw new Error("[local-writer-resource] launch attempt revoked before spawn");
      preparedScope = launchScope(prepared);
    }
    proc = spawn(execPath, childArgs, {
      cwd: spawnCwd, env: childEnv, detached: true,
      // Detached on Windows means no console; hide the one its children would create.
      windowsHide: true,
      stdio: (deps.shellApprovalHost || deps.mcpApprovalHost) ? ["ignore", logFd, logFd, "ipc"] : ["ignore", logFd, logFd],
    });
  } catch (error) {
    try {
      reservation?.release("spawn_sync_failed");
      if (input.claimLocalWrites) releaseUnspawnedLocalWriterClaim(runId, resolvedDeps);
    } finally {
      finalizeRunRecord(runId, { status: "failed", exitCode: 1, failureReason: error instanceof RuntimeVersionMismatchError ? "runtime_version_mismatch" : "startup_failed", note: String(error) }, resolvedDeps);
    }
    throw error;
  } finally {
    fs.closeSync?.(logFd);
  }
  proc.once?.("error", (error) => {
    let note = String(error);
    try { reservation!.release("child_error"); }
    catch (releaseError) { note += `; reservation release failed: ${releaseError}`; }
    // An error does not prove a spawned PID dead: retain writer ownership.
    void settleRunTerminalAuthoritatively(runId, {
      status: "failed", exitCode: 1, failureReason: "startup_failed", note,
    }, resolvedDeps, (id, update, d) => transitionRunToTerminal(id, update, d)).then((result) => {
      if (result.kind === "contended") throw new Error(`Startup settlement lock busy: ${runId}`);
    }).catch((error) => {
      input.output?.write(`[nolo] background error settlement failed: ${error}\n`);
    });
  });
  proc.once?.("exit", (code, signal) => {
    void settleBackgroundProcessExit(runId, code, signal, resolvedDeps).catch((error) => {
      input.output?.write(`[nolo] background exit settlement failed: ${error}\n`);
    });
    try { reservation!.release("child_exit"); }
    catch (error) { input.output?.write(`[nolo] reservation release failed: ${error}\n`); }
  });
  // spawn 成功后才提示（失败没有任何东西需要用户去并发权衡）。写失败/输出通道
  // 抛错一律吞掉：这行字的价值远小于「派发已经成功了」这件事。
  const hostMemoryNotice = emitHostMemoryNotice(hostMemory, input.output);

  if (typeof proc.pid === "number") {
    // Only the spawning parent probes native identity. Never accept child/env history as proof.
    const nativeStartedAt = executionRequest ? probeProcessStartTime(proc.pid, resolvedDeps) : null;
    let linuxIdentity: { bootId: string; startTicks: string } | undefined;
    if (executionRequest && (deps.platform ?? process.platform) === "linux") {
      try {
        const stat = String(nodeFs.readFileSync(`/proc/${proc.pid}/stat`, "utf8"));
        const startTicks = stat.slice(stat.lastIndexOf(")") + 2).split(/\s+/)[19];
        const bootId = nodeFs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
        if (/^\d+$/.test(startTicks) && bootId) linuxIdentity = { bootId, startTicks };
      } catch { /* Missing/inaccessible native process is unknown, never self-reported. */ }
    }
    const confirmedStart = executionRequest ? probeProcessStartTime(proc.pid, resolvedDeps) : null;
    const stableNativeIdentity = nativeStartedAt && confirmedStart &&
      nativeStartedAt.getTime() === confirmedStart.getTime() && !isPidGone(proc.pid, resolvedDeps);
    // 必须持锁并在锁内重读：子进程此刻已经在跑，它的创建即心跳（keepAlive）
    // 随时可能落盘。无锁的读-改-写会把 pid/processStartedAt 整段丢掉的旧快照
    // rename 回去——pid 一丢，stop 直接拒绝、checkStaleRun 永远提前返回，
    // 真死的子进程会留下永远 running 的幽灵记录；反向交错则抹掉 activity，
    // 重新开出本批要修的那个「无心跳窗口」。
    const publishOwner = () => withRunRecordLock(runId, resolvedDeps, () => {
      const latest = readRunRecord(runId, resolvedDeps);
      if (!latest) throw new Error("[local-writer-resource] publication record missing");
      if (record.writerLaunch) {
        const launch = latest.writerLaunch;
        if (launch?.protocol !== "fenced-launch-v1" || launch.attemptId !== record.writerLaunch.attemptId ||
            launch.phase !== "prepared") {
          throw new Error("[local-writer-resource] publication attempt revoked/mismatched");
        }
        if (launchScope(latest) !== preparedScope) throw new Error("[local-writer-resource] publication scope changed");
      }
      latest.pid = proc.pid;
      if (latest.execution?.state === "known") {
        const verified = stableNativeIdentity && ((deps.platform ?? process.platform) !== "linux" || linuxIdentity);
        latest.execution.owner = verified ? {
          state: "verified", pid: proc.pid!, startedAt: nativeStartedAt!.toISOString(), source: "parent-native",
          ...(linuxIdentity ? { linux: linuxIdentity } : {}),
        } : { state: "unknown" };
        latest.processIdentity = verified ? "verified" : "unverified";
        latest.processStartedAt = verified ? nativeStartedAt!.toISOString() : undefined;
      } else {
        latest.processIdentity ??= "unverified";
      }
      if (latest.writerLaunch && latest.execution?.state === "known" && latest.execution.owner.state === "verified") {
        latest.writerLaunch.phase = "granted";
      }
      if (latest.ownerPublication) latest.ownerPublication.state = "complete";
      writeRunRecord(latest, resolvedDeps);
      return true;
    }, { strict: true, requireDeadOwner: true });
    const publicationDeadline = Date.now() + 2000;
    while (!publishOwner()) {
      if (Date.now() >= publicationDeadline) throw new Error("[local-writer-resource] parent owner publication lock busy");
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    try {
      const persisted = readRunRecord(runId, resolvedDeps);
      reservation!.associate({ runId, pid: proc.pid, processStartedAt: persisted?.processStartedAt });
      if (persisted?.pid !== proc.pid) throw new Error("Child identity persistence failed: pid not bound");
    } catch (error) {
      // The child may already be executing. Keep the reservation and running record;
      // never release its budget or claim spawn success after an association failure.
      throw new Error(`[host-memory-reservation] child ${proc.pid}, run ${runId}: association failed: ${error}`);
    }
  }

  if (deps.mcpApprovalHost) {
    attachMcpApprovalHost(proc, { ...deps.mcpApprovalHost, binding: {
      ...deps.mcpApprovalHost.binding, runId, agentKey: input.agentKey,
      workspaceRoot: nodeFs.realpathSync(input.cwd ?? process.cwd()),
    } });
    proc.channel?.unref?.();
  }
  if (deps.shellApprovalHost) {
    attachShellApprovalHost(proc, { ...deps.shellApprovalHost, binding: {
      ...deps.shellApprovalHost.binding, runId, agentKey: input.agentKey,
      workspaceRoot: nodeFs.realpathSync(input.cwd ?? process.cwd()),
    } });
    proc.channel?.unref?.();
  }
  proc.unref();


  return {
    runId,
    pid: proc.pid,
    logPath,
    queuePath,
    batchId,
    agentName: record.agentName ?? shortAgentKey(input.agentKey),
    ...(input.selectionCheck ? { selectionCheck: input.selectionCheck } : {}),
    ...(hostMemoryNotice ? { hostMemoryNotice } : {}),
  };
}

export function ackRunRecord(
  runId: string,
  deps: AgentRunControlDeps = {}
): void {
  withRunRecordLock(runId, deps, () => {
    const record = readRunRecord(runId, deps);
    if (!record) return;
    if (record.ack) return;
    record.ack = true;
    // 终局 ack（结果已交付）没有主也没有期限——它就是终点，不该再被释放。
    delete record.ackLease;
    writeRunRecord(record, deps);
  });
}

/** 同步消费者租约的默认有效期：足够长于一次 wait，短到崩溃后能自愈。 */
export const DEFAULT_ACK_LEASE_TTL_MS = 15 * 60 * 1000;

/** 租约是否已过期（过期租约任何读者都可视为不存在，无需谁来清理）。 */
export function isAckLeaseExpired(
  lease: NonNullable<RunRecord["ackLease"]> | undefined,
  nowMs: number
): boolean {
  if (!lease) return true;
  const ttl = typeof lease.ttlMs === "number" && lease.ttlMs > 0 ? lease.ttlMs : DEFAULT_ACK_LEASE_TTL_MS;
  const claimedAt = typeof lease.claimedAt === "number" ? lease.claimedAt : 0;
  return nowMs - claimedAt >= ttl;
}

/**
 * run 记录当前是否被「有效」claim 住（供唤醒观察器判断该不该让路）。
 *
 * 终局 ack（wait 已把结果交出去）永远算数；租约则要没过期才算数——否则
 * 一次崩溃就能让这条 run 的完成永远没人来收。
 */
export function isRunRecordClaimed(
  record: Pick<RunRecord, "ack" | "ackLease"> | undefined,
  nowMs: number
): boolean {
  if (!record) return false;
  if (record.ack === true && !record.ackLease) return true;
  return !isAckLeaseExpired(record.ackLease, nowMs);
}

/**
 * 获取一份同步消费者租约，返回释放时要出示的 token；已被他人持有则返回 null。
 *
 * 为什么不是一个布尔：布尔 claim 既无主也无期限。被 abort 孤儿化的旧 wait
 * 稍后醒来会删掉后来者的 claim（「wait 了还收到通知」在窄窗口复现），而进程
 * 被硬杀则让 claim 永久粘在磁盘上（run 完成后永久静默）。token 关掉前者，
 * ttl 关掉后者。
 */
export function claimRunRecord(
  runId: string,
  deps: AgentRunControlDeps & { ttlMs?: number } = {}
): string | null {
  const now = deps.now ?? (() => new Date());
  const nowMs = now().getTime();
  // strict: 锁拿不到时返回 undefined → claim 失败返回 null。
  // 两个并发 wait 抢同一 run 的 claim 时，只有一个能拿到锁并写入 token，
  // 另一个直接 null 退出，不会出现「都认为自己持有 claim」的窄窗口。
  return withRunRecordLock(
    runId,
    deps,
    () => {
      const record = readRunRecord(runId, deps);
      if (!record) return null;
      if (record.ack === true && !record.ackLease) return null;
      if (!isAckLeaseExpired(record.ackLease, nowMs)) return null;
      const token = `${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      record.ack = true;
      record.ackLease = {
        token,
        claimedAt: nowMs,
        ttlMs: deps.ttlMs && deps.ttlMs > 0 ? deps.ttlMs : DEFAULT_ACK_LEASE_TTL_MS,
      };
      writeRunRecord(record, deps);
      return token;
    },
    { strict: true },
  ) ?? null;
}

/**
 * 把租约升级为终局 ack：结果确实由本次 wait 交付，claim 从此不再可释放。
 * token 不匹配（租约已易主）时什么都不做。
 */
export function commitRunRecordClaim(
  runId: string,
  token: string,
  deps: AgentRunControlDeps = {}
): void {
  withRunRecordLock(runId, deps, () => {
    const record = readRunRecord(runId, deps);
    if (!record) return;
    if (record.ackLease && record.ackLease.token !== token) return;
    record.ack = true;
    delete record.ackLease;
    writeRunRecord(record, deps);
  });
}


/**
 * 释放自己持有的租约（恢复到「未被 claim」）。
 *
 * 与 claimRunRecord 配对：wait 没能把结果交出去时释放——这次同步等待放弃
 * 了，run 之后真到终态必须重新走唤醒通道，否则结果永久静默、没人来收。
 *
 * 必须出示 token：一个被 abort 孤儿化的旧 wait 可能在很久之后才醒来执行
 * finally，那时租约早已属于新的 wait，无主释放会把后来者的 claim 删掉。
 *
 * 删字段而非写 `ack: false`：ack 语义是「结果已被谁收走」，未被收走的状态就
 * 是字段不存在，磁盘上不该留一个伪值让后来的读者去分辨 false 和 undefined。
 */
export function releaseRunRecordAck(
  runId: string,
  token: string,
  deps: AgentRunControlDeps = {}
): void {
  withRunRecordLock(runId, deps, () => {
    const record = readRunRecord(runId, deps);
    if (!record) return;
    // 租约已易主或已升级为终局 ack：这次释放不是我的事，放手。
    if (!record.ackLease || record.ackLease.token !== token) return;
    delete record.ackLease;
    delete record.ack;
    writeRunRecord(record, deps);
  });
}

export type TerminalTransitionResult =
  | { kind: "not_found" }
  | { kind: "transitioned"; record: RunRecord }
  | { kind: "kept"; record: RunRecord }
  /** Lock was held by another writer: nothing was written. `record` is the durable record re-read after losing the race. */
  | { kind: "contended"; record: RunRecord };

export function transitionRunToTerminal(
  runId: string,
  update: {
    status: RunRecord["status"];
    exitCode?: number;
    processExit?: RunRecord["processExit"];
    dialogId?: string;
    /** 本次 run 实际消耗的平台积分（run 进程自报）。 */
    credits?: number;
    /** Diagnostic note for callers/logs, persisted on the run record. */
    note?: string;
    /** DoD 验收结果，与终态同一次写入。 */
    dodResults?: DoDCommandResult[];
    failureReason?: RunFailureReason;
    toolCallCount?: number;
    acceptance?: LocalRunAcceptance;
    lastAssistantText?: string;
    /** 结果头元数据（只写进 .result.md 的 front matter，不改 record）。 */
    model?: string;
    dialogServer?: string;
    serverSync?: "awaited" | "best-effort" | "none";
    /** run 级缓存命中汇总：只进 .result.md 的 front matter，不改 record。 */
    cacheUsage?: CacheRunUsageSummary;
  },
  deps: AgentRunControlDeps = {},
  options: { allowOverOrphaned?: boolean; expectedPid?: number } = {},
): TerminalTransitionResult {
  // Strict arbitration: a terminal transition that loses the record lock must
  // never write unlocked — the winner's durable result (e.g. done) would be
  // clobbered by this caller's (e.g. killed).
  const settled = withRunRecordLock(runId, deps, () => {
    const record = readRunRecord(runId, deps);
    if (!record) return { kind: "not_found" as const };
    if (options.expectedPid != null && record.pid != null && record.pid !== options.expectedPid) {
      return { kind: "kept", record } as const;
    }
    // A terminal record is authoritative. Only child self-settlement may
    // correct orphaned, and only with a real outcome (done/failed); all other
    // terminal-to-terminal writes — orphaned → killed/timeout included — are
    // blocked.
    const orphanCorrection =
      options.allowOverOrphaned === true &&
      record.status === "orphaned" &&
      (update.status === "done" || update.status === "failed");
    if (sharedIsAgentRunTerminalStatus(record.status) && !orphanCorrection) {
      // Native exit observation is orthogonal to the child's authoritative result.
      if (update.processExit) {
        record.processExit = update.processExit;
        writeRunRecord(record, deps);
      }
      return { kind: "kept", record } as const;
    }
    const now = deps.now ?? (() => new Date());
    record.status = update.status;
    if (update.processExit) record.processExit = update.processExit;
    if (typeof update.exitCode === "number") record.exitCode = update.exitCode;
    if (update.dialogId) record.dialogId = update.dialogId;
    if (typeof update.credits === "number" && Number.isFinite(update.credits)) {
      record.credits = update.credits;
    }
    if (update.dodResults && update.dodResults.length > 0) {
      record.dodResults = update.dodResults;
    }
    if (update.failureReason) {
      record.failureReason = update.failureReason;
    } else if (update.status === "killed") {
      record.failureReason = "cancelled";
    }
    // 结构化失败分类与终态同一次写入：编排者按 failureClass/retryable 决策，
    // 不再肉读 logTail。取消类终态（killed）classifyRunFailure 返回 undefined，
    // 不写分类字段。
    const classification = classifyRunFailure({
      status: update.status,
      failureReason: record.failureReason,
      errorMessage: update.note ?? record.note,
    });
    if (classification) {
      record.failureClass = classification.failureClass;
      record.retryable = classification.retryable;
    }
    const resolvedToolCount =
      typeof update.toolCallCount === "number"
        ? update.toolCallCount
        : record.activity?.counters?.toolCalls;
    if (typeof resolvedToolCount === "number") {
      record.toolCallCount = resolvedToolCount;
    }
    // 注意：不再用 msgFile（派发给子 run 的任务 brief）回填 lastAssistantText——
    // 那是输入不是输出，回填会让编排者把自己的 brief 当成子 run 的结论。
    if (typeof update.lastAssistantText === "string" && update.lastAssistantText) {
      record.lastAssistantText = update.lastAssistantText.slice(0, 2000);
    }
    // 只读观测字段：与实际终态同一次写入，避免事后重建/猜测。
    // model 是 run 进程收尾自报的已解析模型 ID（同一来源也写 .result.md 头）；
    // trim 后为空即不写，缺失就保持未知。
    if (typeof update.model === "string" && update.model.trim()) {
      record.model = update.model.trim();
    }
    // escalated / reviewVerdict 只从本次终态正文派生：读不到正文即不写。
    // 不使用 msgFile（派发 brief 是输入不是结论），也不扫描 .log。
    const finalObservation = deriveRunFinalObservation(update.lastAssistantText);
    if (finalObservation.escalated) record.escalated = true;
    if (finalObservation.reviewVerdict) record.reviewVerdict = finalObservation.reviewVerdict;
    if (update.cacheUsage) {
      record.cacheHitRatio = update.cacheUsage.cache_hit_ratio;
      record.cacheCachedTokens = update.cacheUsage.cached_tokens;
      // 只读观测：token 总量与命中率同一次写入，缺失就保持未知（不填 0）。
      if (typeof update.cacheUsage.input_tokens === "number") {
        record.inputTokens = update.cacheUsage.input_tokens;
      }
      if (typeof update.cacheUsage.output_tokens === "number") {
        record.outputTokens = update.cacheUsage.output_tokens;
      }
    }
    // 生效档位：selectionCheck.modelTier（派发时的显式判定）优先；没有就按已
    // 解析的 model 推导。推导结果是 "unknown" 且没有显式判定时省略字段。
    const resolvedTier = record.selectionCheck?.modelTier ?? resolveModelTier(record.model);
    if (resolvedTier !== "unknown" || record.selectionCheck?.modelTier) {
      record.modelTier = resolvedTier;
    }
    record.endedAt = now().toISOString();
    let resultWriteFailed = false;
    let pendingResultFile: string | undefined;
    let stagingComplete = false;
    let backupFile: string | undefined;
    let backupVerified = false;
    const registerArtifact = (path: string, kind: "pending" | "bak") => {
      const fs = deps.fs ?? nodeFs;
      // Without no-follow identity support, retain rather than authorize GC.
      const stat = fs.lstatSync?.(path);
      if (!stat || !stat.isFile() || stat.isSymbolicLink()) return;
      const artifact = { publisher: "run-result-v1" as const, path, kind,
        dev: String(stat.dev), ino: String(stat.ino),
        sha256: createHash("sha256").update(fs.readFileSync(path)).digest("hex") };
      record.resultArtifacts = [...(record.resultArtifacts ?? []).filter(a => a.path !== path), artifact];
    };
    // 完整正文或 runtime 命令 receipt 落文件；没有正文时只写机器头，
    // 不把命令证据伪造成 assistant 结论。必须在 endedAt/status
    // 落定之后写，头里的状态/结束时间才与 record 一致。
    if ((typeof update.lastAssistantText === "string" && update.lastAssistantText) ||
        update.acceptance?.checks.observations?.length ||
        update.failureReason === "startup_failed" || update.failureReason === "runtime_protocol_mismatch" ||
        update.failureReason === "runtime_version_mismatch") {
      try {
        const fs = deps.fs ?? nodeFs;
        const resultFile = join(resolveRunsDir(deps.env, deps.homedir), `${runId}.result.md`);
        const startedMs = Date.parse(record.startedAt);
        const endedMs = Date.parse(record.endedAt);
        const content = buildResultFileContent(
          {
            runId,
            acceptance: update.acceptance,
            status: record.status,
            agentName: record.agentName,
            model: update.model,
            startedAt: record.startedAt,
            endedAt: record.endedAt,
            ...(Number.isFinite(startedMs) && Number.isFinite(endedMs)
              ? { durationMs: Math.max(0, endedMs - startedMs) }
              : {}),
            toolCallCount: record.toolCallCount,
            dialogId: record.dialogId,
            server: update.dialogServer ?? "local",
            serverSync: update.serverSync,
            cwd: record.cwd,
            continuedFrom: record.continuedFrom,
            ...(update.cacheUsage ? { cacheUsage: update.cacheUsage } : {}),
            ...(typeof record.inputTokens === "number" ? { inputTokens: record.inputTokens } : {}),
            ...(typeof record.outputTokens === "number" ? { outputTokens: record.outputTokens } : {}),
            ...(record.modelTier ? { modelTier: record.modelTier } : {}),
          },
          update.lastAssistantText ?? "",
        );
        if (typeof fs.renameSync !== "function") throw new Error("atomic result publication requires renameSync");
        // Keep failed staging writes recoverable, outside the generic .tmp GC.
        // Do not fall back to writing the public path after a rename failure.
        pendingResultFile = `${resultFile}.${randomUUID()}.pending`;
        try {
          fs.writeFileSync(pendingResultFile, content, { encoding: "utf8", flag: "wx" });
          stagingComplete = true;
        } finally {
          if (fs.existsSync(pendingResultFile)) registerArtifact(pendingResultFile, "pending");
        }
        // Keep canonical continuously readable. Under the record lock, preserve
        // and verify a complete byte-for-byte history copy before replacement.
        // Never move the old report away or delete a failed backup/staging file.
        if (fs.existsSync(resultFile)) {
          const previous = fs.readFileSync(resultFile);
          const backup = `${resultFile}.${randomUUID()}.bak`;
          backupFile = backup;
          try {
            fs.writeFileSync(backup, previous, { flag: "wx" });
          } finally {
            if (fs.existsSync(backup)) registerArtifact(backup, "bak");
          }
          const sameBytes = (a: unknown, b: unknown) => Buffer.from(a as Uint8Array).equals(Buffer.from(b as Uint8Array));
          if (!sameBytes(previous, fs.readFileSync(backup)) ||
              !sameBytes(previous, fs.readFileSync(resultFile))) {
            throw new Error("previous result backup verification failed");
          }
          backupVerified = true;
        }
        fs.renameSync(pendingResultFile, resultFile);
        record.resultArtifacts = record.resultArtifacts?.filter(a => a.path !== pendingResultFile);
        pendingResultFile = undefined;
        record.resultFile = resultFile;
      } catch {
        // A short registry preview is not a durable replacement for the report.
        // Settle once as failed; do not retry generation or claim a stale file.
        resultWriteFailed = true;
        delete record.resultFile;
        if (record.status === "done") {
          record.status = "failed";
          record.exitCode = 1;
        }
      }
    }
    if (typeof update.note === "string" && update.note.trim()) {
      record.note = update.note.trim();
    }
    if (resultWriteFailed) {
      if (record.note?.startsWith("orphaned:")) record.note = undefined;
      const fs = deps.fs ?? nodeFs;
      const stagingNote = pendingResultFile
        ? fs.existsSync(pendingResultFile)
          ? `${stagingComplete ? "complete staging copy" : "incomplete staging fragment"}: ${pendingResultFile}`
          : `staging not created: ${pendingResultFile}`
        : "staging not created";
      const backupNote = backupFile
        ? `${fs.existsSync(backupFile) ? backupVerified ? "full verified backup" : "partial backup" : "backup not created"}: ${backupFile}`
        : "backup not created";
      record.note = [record.note, `result file write failed; complete final report was not saved; ${stagingNote}; ${backupNote}`].filter(Boolean).join("; ");
    }
    // A self-reported terminal status is ground truth; drop any orphan verdict.
    if (record.note?.startsWith("orphaned:")) record.note = undefined;
    writeRunRecord(record, deps);
    return { kind: "transitioned", record } as const;
  }, { strict: true });
  if (settled !== undefined) return settled;
  // Lock contended: no write. Re-read the durable record so callers can tell
  // "already settled elsewhere" (kept) from "still active — whoever holds the
  // lock owns the transition; retry later if it matters" (contended).
  const record = readRunRecord(runId, deps);
  if (!record) return { kind: "not_found" };
  if (sharedIsAgentRunTerminalStatus(record.status)) return { kind: "kept", record };
  return { kind: "contended", record };
}

/**
 * Authoritative child self-settlement on top of the strict record lock.
 *
 * `transitionRunToTerminal` is deliberately single-attempt: control-plane
 * writers (stop / kill / reconciler) can afford to lose the race and report
 * "pending reconcile". A child settling its own outcome cannot — the update
 * carries ground truth that exists nowhere else (real exitCode / dialogId /
 * credits / DoD results / failure note) and the child process is about to
 * exit, so a silently dropped write leaves the record `running` with the
 * process gone; the next stale reconcile then flips it into a false
 * `orphaned`.
 *
 * This wrapper keeps every invariant of the strict lock (no unlocked write,
 * terminal monotonic, orphan correction only over `orphaned`) and adds one
 * thing: bounded retry while the lock is briefly held. The record critical
 * section is read → modify → tmp write → rename → unlock, so genuine
 * contention resolves in milliseconds — a few short retries suffice.
 *
 * - `transitioned` / `kept` / `not_found` return immediately, no retry.
 * - `kept` on a *different* terminal status than intended: the durable
 *   outcome wins (terminal monotonic); log a warning, never overwrite.
 * - Still `contended` after the last attempt: console.error + the returned
 *   `contended` result — never a silent success.
 */
export const AUTHORITATIVE_SETTLE_MAX_ATTEMPTS = 4;
export const AUTHORITATIVE_SETTLE_RETRY_DELAY_MS = 15;

export async function settleRunTerminalAuthoritatively(
  runId: string,
  update: {
    status: RunRecord["status"];
    exitCode?: number;
    processExit?: RunRecord["processExit"];
    dialogId?: string;
    credits?: number;
    note?: string;
    dodResults?: DoDCommandResult[];
    failureReason?: RunFailureReason;
    toolCallCount?: number;
    acceptance?: LocalRunAcceptance;
    lastAssistantText?: string;
    model?: string;
    dialogServer?: string;
    serverSync?: "awaited" | "best-effort" | "none";
    /** run 级缓存命中汇总：只进 .result.md 的 front matter，不改 record。 */
    cacheUsage?: CacheRunUsageSummary;
  },
  deps: AgentRunControlDeps = {},
  transition: typeof transitionRunToTerminal = transitionRunToTerminal,
  options: { expectedPid?: number } = {},
): Promise<TerminalTransitionResult> {
  const attempt = (): TerminalTransitionResult | undefined =>
    transition(runId, update, deps, {
      allowOverOrphaned: true,
      ...(options.expectedPid != null ? { expectedPid: options.expectedPid } : {}),
    });
  let result: TerminalTransitionResult | undefined = attempt();
  for (
    let attemptNo = 1;
    result?.kind === "contended" && attemptNo < AUTHORITATIVE_SETTLE_MAX_ATTEMPTS;
    attemptNo += 1
  ) {
    await (deps.sleep ?? defaultSleep)(AUTHORITATIVE_SETTLE_RETRY_DELAY_MS);
    result = attempt();
  }
  if (result?.kind === "contended") {
    console.error(
      `[nolo] authoritative settlement for run ${runId} lost the record lock ` +
        `${AUTHORITATIVE_SETTLE_MAX_ATTEMPTS} times; durable record still ` +
        `${result.record.status} — terminal status pending reconcile, child ` +
        `outcome (exitCode/dialogId/credits/DoD) may be lost`,
    );
  } else if (result?.kind === "kept" && result.record.status !== update.status) {
    if (options.expectedPid != null && result.record.pid != null && result.record.pid !== options.expectedPid) {
      console.warn(
        `[nolo] run ${runId} belongs to PID ${result.record.pid}, not ${options.expectedPid}; ` +
          `keeping the durable record (${result.record.status}) over intended ${update.status}`,
      );
    } else {
      console.warn(
        `[nolo] run ${runId} already terminal (${result.record.status}); ` +
          `keeping the durable outcome over intended ${update.status}`,
      );
    }
  }
  // The test seam may return void; callers treat that as "settled by the
  // stub" — surface it as a no-op rather than crashing.
  return result ?? { kind: "not_found" };
}

/**
 * Legacy compatibility shim — do NOT use in new code; call
 * `transitionRunToTerminal` directly. Safe by default: an already-terminal
 * record is never overwritten, `orphaned` included. Child self-settlement
 * that genuinely needs to correct an `orphaned` verdict must call
 * `transitionRunToTerminal` with an explicit `{ allowOverOrphaned: true }`
 * so the extra authority is visible at the call site.
 */
export function finalizeRunRecord(
  runId: string,
  update: {
    status: RunRecord["status"];
    exitCode?: number;
    dialogId?: string;
    credits?: number;
    note?: string;
    dodResults?: DoDCommandResult[];
    failureReason?: RunFailureReason;
    toolCallCount?: number;
    acceptance?: LocalRunAcceptance;
    lastAssistantText?: string;
    model?: string;
    dialogServer?: string;
    serverSync?: "awaited" | "best-effort" | "none";
  },
  deps: AgentRunControlDeps = {}
): void {
  transitionRunToTerminal(runId, update, deps);
}

/**
 * Returns true when `pid` no longer exists, as reported by `kill(pid, 0)`
 * throwing ESRCH. Any other throw (e.g. EPERM, meaning the process still
 * exists but is owned by another user) is treated as "still running".
 */
export function isPidGone(pid: number, deps: AgentRunControlDeps = {}): boolean {
  // Signal 0 must be passed as the *number* 0. Node treats a string signal as
  // a name lookup, and "0" is not a signal name: `process.kill(pid, "0")`
  // throws ERR_UNKNOWN_SIGNAL before it ever probes the process. That error is
  // not ESRCH, so this function used to report every pid — dead or alive — as
  // "not gone", making liveness detection inert.
  const kill = deps.kill ?? ((p, s) => process.kill(p, s as NodeJS.Signals));
  try {
    kill(pid, 0);
    return false;
  } catch (error) {
    return (error as { code?: string }).code === "ESRCH";
  }
}

/**
 * Reads process identity using the native platform process API.
 * Returns null for missing/inaccessible processes; callers must keep identity guards.
 */
export function defaultGetProcessStartTime(
  pid: number,
  deps: Pick<
    AgentRunControlDeps,
    "platform" | "execFileSync" | "env" | "resolvePowerShellExecutable"
  > = {},
): Date | null {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  try {
    const execFileSync = deps.execFileSync ?? nodeExecFileSync;
    if ((deps.platform ?? process.platform) === "win32") {
      // 优先使用共享的 PowerShell 可执行文件探测结果（覆盖 pwsh 及 Store 别名），
      // 拿不到时保留对 SystemRoot 及 powershell.exe 的兜底逻辑。
      const resolvePowerShell =
        deps.resolvePowerShellExecutable ?? findPowerShellExecutable;
      const systemRoot = (deps.env ?? process.env).SystemRoot;
      const shell =
        resolvePowerShell() ??
        (systemRoot
          ? join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
          : "powershell.exe");
      const output = execFileSync(shell, [
        "-NoProfile", "-NonInteractive", "-Command",
        `$ErrorActionPreference='Stop'; (Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`,
      ], {
        encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
        timeout: 5000, windowsHide: true,
      }).trim();
      if (!output) return null;
      const date = new Date(output);
      return Number.isFinite(date.getTime()) ? date : null;
    }
    const output = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 1000,
      // `ps -o lstart` 的日期串随系统 locale 变化：
      //   LANG=en_US.UTF-8 → "Thu Oct  8 08:54:18 2026"（new Date 可解析）
      //   LANG=zh_CN.UTF-8 → "四 10月  8 08:54:18 2026"（new Date → NaN → null）
      // 这会让 isPidReused 的结论依赖调用者环境：同一条 run 记录在英文
      // locale 下被判 pid reused → orphaned，中文 locale 下不判。强制 C
      // locale 让输出恒为可解析的英文格式，结果与 locale 无关。
      env: { ...process.env, LC_ALL: "C", LANG: "C", TZ: "UTC" },
    }).trim();
    if (!output) return null;
    const d = new Date(output.endsWith("Z") || /[+-]\d\d:\d\d$/.test(output) ? output : `${output} UTC`);
    return isNaN(d.getTime()) ? null : d;
  } catch {
    return null;
  }
}

export const MAX_PROCESS_START_TIME_DIFF_MS = 30_000;
// macOS `ps -o lstart` 只精确到秒（不含毫秒），四舍五入可能造成 ±1s 偏差；
// 加上进程 spawn 到记录写入之间的调度延迟，1s 容差会把「刚启动的活进程」
// 误判为 pid reused → orphaned（活进程被提前判死）。放宽到 2s 覆盖最坏情况：
// 秒级四舍五入（±1s）+ 记录写入延迟（<1s）。宁可多容忍 1s 的 pid 复用误判
// （概率极低），也绝不把活进程误判为孤儿。
const MAX_PERSISTED_PROCESS_START_TIME_DIFF_MS = 2_000;

function probeProcessStartTime(pid: number, deps: AgentRunControlDeps): Date | null {
  try {
    const date = deps.getProcessStartTime
      ? deps.getProcessStartTime(pid) : defaultGetProcessStartTime(pid, deps);
    return date && Number.isFinite(date.getTime()) ? date : null;
  } catch { return null; }
}

/**
 * How long a run must be silent before a dead-pid inference may orphan it.
 *
 * The child writes `activity.updatedAt` at least every
 * DEFAULT_ACTIVITY_WRITE_INTERVAL_MS (2s) while it works. A heartbeat newer
 * than this window proves the process was alive far more recently than any
 * `ps`/`kill` inference, so the inference is treated as a transient probe
 * failure rather than evidence of death.
 *
 * 取证事故（2026-09-16 三连 orphaned，run 记录 activity 为 null）：心跳此前
 * **只在首个 loop event 后才开始写**（scheduleWrite 仅由 onLoopEvent 触发），
 * 而 provider 解析 / 鉴权 / connector 握手可以轻易吃掉前 10+s——这段窗口里
 * 记录完全没有 activity，10s 宽限 therefore 形同虚设，一次瞬时的
 * `kill(pid,0)` / `ps` 误判就把活着的 run 盖成 orphaned。因此 tracker 现在
 * 从创建时刻就自续心跳（keepAlive），不再等第一个事件。
 *
 * Deliberately several multiples of the write interval: a genuinely dead
 * process stops writing and is still reclaimed a few seconds later, while a
 * busy-but-alive one is never falsely reclaimed.
 */
export const ORPHAN_HEARTBEAT_GRACE_MS = 10_000;

/** Parse an ISO timestamp to epoch ms; null when absent or unparseable. */
function readTimestampMs(value: string | undefined): number | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Validates process start time against the run record's `startedAt` timestamp.
 * Returns true if the PID exists but belongs to a different process (PID reuse).
 * If start time cannot be fetched (fallback path), returns false (NEVER misjudge live process as dead).
 */
export function isPidReused(
  pid: number,
  expectedStartedAt: string,
  deps: AgentRunControlDeps = {},
  maxDiffMs = MAX_PROCESS_START_TIME_DIFF_MS
): boolean {
  const procStartTime = probeProcessStartTime(pid, deps);
  if (!procStartTime) {
    // Fallback path: platform or test cannot fetch process start time.
    // Safe degradation rule: NEVER misjudge a living process as dead.
    return false;
  }
  const recordTime = new Date(expectedStartedAt).getTime();
  if (isNaN(recordTime)) return false;

  const diffMs = Math.abs(procStartTime.getTime() - recordTime);
  return diffMs > maxDiffMs;
}

/**
 * If a run record claims to be running and carries a pid, verify the pid is
 * still alive via `kill(pid, 0)` and matches the process start time (`startedAt`).
 * When the pid is gone (ESRCH) or the pid was reused by an unrelated process,
 * mark the record as `orphaned` — a terminal status meaning the process died
 * without writing back its own terminal status (killed / OOM / crashed). The pid
 * is cleared on the record to prevent pid-reuse false positives. Returns the
 * (possibly refreshed) record.
 *
 * EPERM (process exists but owned by another user) is treated as still
 * running — never misjudged as dead.
 */
export function checkStaleRun(
  runId: string,
  deps: AgentRunControlDeps = {}
): RunRecord | null {
  const record = readRunRecord(runId, deps);
  if (!record) return null;
  if (record.status !== "running") return record;
  if (typeof record.pid !== "number") return record;

  const pidGone = isPidGone(record.pid, deps);
  // New records persist the OS-reported process start time at spawn. Legacy
  // records fall back to run startedAt with a tolerance for spawn/ps precision.
  const expectedStartedAt = record.processStartedAt ?? record.startedAt;
  const maxStartTimeDiffMs = record.processStartedAt
    ? MAX_PERSISTED_PROCESS_START_TIME_DIFF_MS
    : MAX_PROCESS_START_TIME_DIFF_MS;
  const pidReused =
    !pidGone && record.processIdentity !== "unverified" &&
    isPidReused(record.pid, expectedStartedAt, deps, maxStartTimeDiffMs);

  if (!pidGone && !pidReused) return record;

  const now = deps.now ?? (() => new Date());

  // Liveness beats forensics. `pidGone`/`pidReused` are indirect inferences
  // from `kill(pid,0)` and `ps -o lstart`, both of which can transiently fail
  // (fork under load, EINTR, ps timeout, a truncated record read losing the
  // pid). The activity heartbeat is *direct* evidence: only the run's own
  // process writes it, so a recent heartbeat means the process was alive more
  // recently than this inference. Trusting the inference over the heartbeat is
  // what let live runs be marked orphaned while they kept working for minutes.
  const heartbeatAt = readTimestampMs(record.activity?.updatedAt);
  if (heartbeatAt !== null) {
    const silentMs = now().getTime() - heartbeatAt;
    if (silentMs < ORPHAN_HEARTBEAT_GRACE_MS) return record;
  }

  // Re-read immediately before the destructive write. The record may have been
  // finalized by its own process (done/failed) between our first read and now;
  // writing our stale copy would resurrect it as `orphaned` and clobber the
  // real exit status. This is why records existed with both `status:orphaned`
  // and a live `endedAt`/`exitCode:0`.
  // The re-read and the write must be one critical section. Without the lock,
  // the child could publish `done`/`exitCode:0` between them and this stale
  // copy would rename right over it — reproducing the very corruption this
  // change exists to fix.
  return withRunRecordLock(runId, deps, () => {
    const latest = readRunRecord(runId, deps);
    if (!latest) return record;
    if (latest.status !== "running") return latest;
    // Death evidence belongs to this exact owner snapshot, not a replacement PID.
    if (latest.pid !== record.pid || latest.processStartedAt !== record.processStartedAt ||
        latest.processIdentity !== record.processIdentity) return latest;
    if (latest.activity?.updatedAt !== record.activity?.updatedAt) return latest;

    const at = now().toISOString();
    latest.status = "orphaned";
    latest.note = pidReused
      ? "orphaned: process gone (pid reused by another process)"
      : "orphaned: process gone without writing terminal status";
    // orphaned 与 transitionRunToTerminal 同口径的结构化分类（unknown/不可重试）。
    const orphanClassification = classifyRunFailure({
      status: "orphaned",
      failureReason: latest.failureReason,
      errorMessage: latest.note,
    });
    if (orphanClassification) {
      latest.failureClass = orphanClassification.failureClass;
      latest.retryable = orphanClassification.retryable;
    }
    latest.endedAt = at;
    latest.reconciledAt = at;
    // Clear pid: once dead, it can be reused by the OS for an unrelated
    // process. Keeping it would let a future read-path reconcile mistake the
    // recycled pid for a still-alive run (false "running"). Clearing pins the
    // terminal status.
    // This branch is reached only with confirmed ESRCH / verified PID reuse,
    // never merely a terminal status or elapsed heartbeat. Persist before losing PID.
    if ((pidGone || pidReused) && latest.localWriterClaim?.state === "held") {
      latest.localWriterClaim.state = "released";
    }
    latest.ownerDeath = { pid: latest.pid!, processStartedAt: latest.processStartedAt,
      processIdentity: latest.processIdentity,
      ...(latest.execution?.state === "known" ? { executionOwner: latest.execution.owner } : {}), confirmedAt: at };
    latest.pid = undefined;
    writeRunRecord(latest, deps);
    return latest;
  }) ?? record;
}

function formatDuration(startedAt: string, endedAt?: string): string {
  const start = new Date(startedAt).getTime();
  const end = endedAt ? new Date(endedAt).getTime() : Date.now();
  const elapsedMs = Math.max(0, end - start);
  const seconds = Math.floor(elapsedMs / 1000) % 60;
  const minutes = Math.floor(elapsedMs / 60000) % 60;
  const hours = Math.floor(elapsedMs / 3600000);
  if (hours > 0) {
    return `${hours}h ${minutes}m ${seconds}s`;
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds}s`;
  }
  return `${seconds}s`;
}

function readLastLogLines(logPath: string, count: number, deps: AgentRunControlDeps): string[] {
  const fs = deps.fs ?? nodeFs;
  try {
    const content = fs.readFileSync(logPath, "utf8");
    const lines = content.split("\n");
    if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    return lines.slice(-count);
  } catch {
    return [];
  }
}

function readLogContent(logPath: string, tailCount: number | undefined, deps: AgentRunControlDeps): string {
  const fs = deps.fs ?? nodeFs;
  try {
    const content = fs.readFileSync(logPath, "utf8");
    if (typeof tailCount === "number" && tailCount > 0) {
      const lines = content.split("\n");
      // Drop trailing empty segment from final newline so slice counts real lines.
      if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
      return `${lines.slice(-tailCount).join("\n")}\n`;
    }
    return content;
  } catch {
    return "";
  }
}

const RUNNING_STATUSES: ReadonlySet<RunRecord["status"]> = new Set(["running"]);

function isRunningStatus(status: RunRecord["status"]): boolean {
  return RUNNING_STATUSES.has(status);
}

function parseJsonFlag(args: string[]): { json: boolean; rest: string[] } {
  let json = false;
  const rest: string[] = [];
  for (const arg of args) {
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg.startsWith("--json=")) {
      const value = arg.slice("--json=".length);
      json = value === "" || value === "true" || value === "1";
      continue;
    }
    rest.push(arg);
  }
  return { json, rest };
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runAgentPsCommand(
  args: string[],
  deps: AgentRunControlDeps & { output: OutputLike }
): Promise<number> {
  const { json } = parseJsonFlag(args);
  const records = listRunRecords(deps);
  // Apply stale-pid reconciliation for any running records that carry a pid.
  for (const record of records) {
    if (record.status === "running" && typeof record.pid === "number") {
      checkStaleRun(record.runId, deps);
    }
  }
  // Re-read after reconciliation so the printed/json state reflects any updates.
  const refreshed = records
    .map((r) => readRunRecord(r.runId, deps))
    .filter(Boolean) as RunRecord[];
  if (json) {
    deps.output.write(JSON.stringify(refreshed) + "\n");
    return 0;
  }
  if (refreshed.length === 0) {
    deps.output.write("No local runs found.\n");
    return 0;
  }
  deps.output.write("RUN ID                          STATUS   PID      AGENT\n");
  for (const record of refreshed) {
    const pid = record.pid?.toString() ?? "-";
    deps.output.write(
      `${record.runId.padEnd(32)} ${record.status.padEnd(8)} ${pid.padEnd(8)} ${record.agentKey}\n`
    );
  }
  return 0;
}

function parseStatusArgs(args: string[]): {
  target: string;
  json: boolean;
  watch: boolean;
  intervalMs: number;
} {
  let target = "";
  let json = false;
  let watch = false;
  let intervalMs = 2000;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg.startsWith("--json=")) {
      const value = arg.slice("--json=".length);
      json = value === "" || value === "true" || value === "1";
      continue;
    }
    if (arg === "--watch") {
      watch = true;
      continue;
    }
    if (arg.startsWith("--watch=")) {
      const value = arg.slice("--watch=".length);
      watch = value === "" || value === "true" || value === "1";
      continue;
    }
    if (arg === "--interval-ms") {
      const next = args[i + 1];
      if (next && /^\d+$/.test(next)) {
        intervalMs = Number(next);
        i += 1;
      }
      continue;
    }
    if (arg.startsWith("--interval-ms=")) {
      const value = arg.slice("--interval-ms=".length);
      if (/^\d+$/.test(value)) intervalMs = Number(value);
      continue;
    }
    if (!arg.startsWith("-") && !target) {
      target = arg;
    }
  }
  return { target, json, watch, intervalMs };
}

function printStatusTick(record: RunRecord, deps: AgentRunControlDeps & { output: OutputLike }): void {
  const elapsed = formatDuration(record.startedAt, record.endedAt);
  const note = record.note ? ` (${record.note})` : "";
  deps.output.write(
    `[${new Date().toISOString()}] ${record.runId} status=${record.status} elapsed=${elapsed}${note}\n`
  );
}

export async function runAgentStatusCommand(
  args: string[],
  deps: AgentRunControlDeps & { output: OutputLike }
): Promise<number> {
  const includeCheckpoint = args.includes("--include-checkpoint");
  const { target, json, watch, intervalMs } = parseStatusArgs(
    args.filter((arg) => arg !== "--include-checkpoint"),
  );
  if (!target) {
    deps.output.write("Usage: nolo agent status <runId|pid> [--json] [--include-checkpoint] [--watch] [--interval-ms N]\n");
    return 1;
  }
  const initial = findRunRecord(target, deps);
  if (!initial) {
    deps.output.write(`Run not found: ${target}\n`);
    return 1;
  }

  // Reconcile stale pids before producing output.
  const reconciled = checkStaleRun(initial.runId, deps) ?? initial;

  if (json) {
    const record = readRunRecord(reconciled.runId, deps) ?? reconciled;
    const { partialCheckpoint, ...summary } = record;
    deps.output.write(JSON.stringify({ ...summary,
      ...(localWriterRecovery(record) ? { writerRecovery: localWriterRecovery(record) } : {}),
      ...(includeCheckpoint ? { checkpoint: partialCheckpoint
        ? { ...partialCheckpoint, available: true }
        : { available: false, final: false, reason: "checkpoint_missing" } } : {}),
    }) + "\n");
    return 0;
  }

  if (includeCheckpoint) {
    const record = readRunRecord(reconciled.runId, deps) ?? reconciled;
    deps.output.write(record.partialCheckpoint
      ? `Partial checkpoint (not final; source LLM round: ${record.partialCheckpoint.sourceRound ?? "unknown"}; current LLM round: ${record.partialCheckpoint.currentLlmRound ?? "unknown"}):\n${record.partialCheckpoint.text}\n`
      : "Partial checkpoint unavailable.\n");
  }
  if (!watch) {
    const record = readRunRecord(reconciled.runId, deps) ?? reconciled;
    return printStatusOnce(record, deps);
  }

  return runStatusWatch(reconciled.runId, intervalMs, deps);
}

function formatActivitySummary(activity: RunActivity | undefined): string | undefined {
  if (!activity) return undefined;
  const { counters, inFlight, lastEventAt } = activity;
  const parts: string[] = [`${counters.fileEdits} edits, ${counters.toolCalls} tools`];
  if (inFlight) {
    const elapsedSec = Math.floor(
      (Date.now() - new Date(lastEventAt).getTime()) / 1000
    );
    parts.push(`in-flight ${inFlight.kind}${inFlight.name ? ` ${inFlight.name}` : ""} ${elapsedSec}s`);
  }
  return `activity: ${parts.join(", ")}`;
}

function printStatusOnce(record: RunRecord, deps: AgentRunControlDeps & { output: OutputLike }): number {
  deps.output.write(`runId:    ${record.runId}\n`);
  deps.output.write(`status:   ${record.status}\n`);
  deps.output.write(`pid:      ${record.pid ?? "-"}\n`);
  const recovery = localWriterRecovery(record);
  if (recovery) deps.output.write(`writerRecovery: required (${recovery.reason}); automatic release forbidden; native launch evidence required\n`);
  deps.output.write(`agent:    ${record.agentKey}\n`);
  deps.output.write(`cwd:      ${record.cwd ?? "-"}\n`);
  deps.output.write(`started:  ${record.startedAt}\n`);
  deps.output.write(`elapsed:  ${formatDuration(record.startedAt, record.endedAt)}\n`);
  if (record.endedAt) deps.output.write(`ended:    ${record.endedAt}\n`);
  if (typeof record.exitCode === "number") deps.output.write(`exitCode: ${record.exitCode}\n`);
  if (record.ephemeral) {
    deps.output.write(`dialog:   ephemeral (no persisted child dialog)\n`);
  } else if (record.dialogId) {
    deps.output.write(`dialog:   ${record.dialogId}\n`);
  }
  if (record.note) deps.output.write(`note:     ${record.note}\n`);
  if (record.failureReason) deps.output.write(`failure:  ${record.failureReason}\n`);
  if (record.failureClass) {
    deps.output.write(
      `class:    ${record.failureClass}${typeof record.retryable === "boolean" ? ` (retryable=${record.retryable})` : ""}\n`
    );
  }
  if (record.credentialGroup) {
    deps.output.write(`credGroup: ${record.credentialGroup}\n`);
  }
  const activitySummary = formatActivitySummary(record.activity);
  if (activitySummary) deps.output.write(`${activitySummary}\n`);
  deps.output.write(`log:      ${record.logPath}\n`);

  const logLines = readLastLogLines(record.logPath, 20, deps);
  if (logLines.length > 0) {
    deps.output.write("\n--- last log lines ---\n");
    for (const line of logLines) {
      deps.output.write(`${line}\n`);
    }
  }
  return 0;
}

async function runStatusWatch(
  runId: string,
  intervalMs: number,
  deps: AgentRunControlDeps & { output: OutputLike }
): Promise<number> {
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? (() => new Date());
  let stopped = false;
  const setSignalHandler = deps.setSignalHandler ?? ((handler: () => void) => {
    process.once("SIGINT" as NodeJS.Signals, handler);
  });
  const clearSignalHandler = deps.clearSignalHandler ?? (() => {
    process.removeAllListeners("SIGINT");
  });

  setSignalHandler(() => {
    stopped = true;
  });

  try {
    let record = readRunRecord(runId, deps);
    if (!record) {
      deps.output.write(`Run not found: ${runId}\n`);
      return 1;
    }
    // Initial tick.
    printStatusTick(record, deps);
    while (!stopped && isRunningStatus(record.status)) {
      await sleep(intervalMs);
      if (stopped) break;
      record = checkStaleRun(runId, deps);
      if (!record) {
        deps.output.write(`Run not found: ${runId}\n`);
        return 1;
      }
      printStatusTick(record, deps);
    }
    if (stopped) {
      deps.output.write(`watch stopped by signal\n`);
    }
    return 0;
  } finally {
    clearSignalHandler();
  }
}

function parseLogsArgs(
  args: string[],
  onTail: (count: number) => void
): string {
  let runId = "";
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--tail") {
      const next = args[i + 1];
      if (next && /^\d+$/.test(next)) {
        onTail(Number(next));
        i += 1;
      }
      continue;
    }
    if (arg.startsWith("--tail=")) {
      const value = arg.slice("--tail=".length);
      if (/^\d+$/.test(value)) onTail(Number(value));
      continue;
    }
    if (!arg.startsWith("-") && !runId) {
      runId = arg;
    }
  }
  return runId;
}

export async function runAgentLogsCommand(
  args: string[],
  deps: AgentRunControlDeps & { output: OutputLike }
): Promise<number> {
  let tailCount: number | undefined;
  const runId = parseLogsArgs(args, (count) => {
    tailCount = count;
  });
  if (!runId) {
    deps.output.write("Usage: nolo agent logs <runId> [--tail N]\n");
    return 1;
  }
  const record = readRunRecord(runId, deps) ?? findRunRecordByPid(Number(runId), deps);
  if (!record) {
    deps.output.write(`Run not found: ${runId}\n`);
    return 1;
  }
  const fs = deps.fs ?? nodeFs;
  if (!fs.existsSync(record.logPath)) {
    deps.output.write(`Log not found: ${record.logPath}\n`);
    return 1;
  }
  const content = readLogContent(record.logPath, tailCount, deps);
  deps.output.write(content);
  return 0;
}

/** SIGTERM 优雅退出最长等待窗口。 */
export const TERMINATE_GRACE_MS = 10_000;
/** 存活探测轮询间隔。 */
export const TERMINATE_POLL_MS = 250;
/** SIGKILL 强杀后等待进程被 reaped 的最长时间。 */
export const TERMINATE_KILL_GRACE_MS = 5_000;

/**
 * Terminate a detached agent-run process group and confirm it is actually gone.
 *
 * `spawnLocalBackgroundRun` spawns the child with `detached: true`, so the
 * child's pid doubles as its process-group id. The old stop/kill path signaled
 * only the group leader with `kill(pid)` and immediately finalized the record
 * as "killed" — if the leader swallowed SIGTERM (or stayed blocked waiting on a
 * child execShell), the record said "killed" while the process kept burning
 * quota. This function instead signals the whole group (-pid), probes liveness
 * with signal 0, and escalates to SIGKILL when the graceful signal is ignored.
 * Only a confirmed exit is reported as killed.
 *
 * Returns true when the process group is confirmed gone (or was already gone);
 * false when even SIGKILL could not reap it — the caller must NOT mark the run
 * killed in that case.
 */
export async function terminateRunProcess(
  record: Pick<RunRecord, "runId" | "pid"> & Partial<Pick<RunRecord, "processStartedAt" | "processIdentity" | "startedAt">>,
  initialSignal: "SIGTERM" | "SIGKILL",
  deps: AgentRunControlDeps,
): Promise<boolean> {
  const pid = record.pid;
  if (typeof pid !== "number" || pid <= 0) return true;

  const kill = deps.kill ?? ((p: number, s: string | number) => {
    process.kill(p, s as NodeJS.Signals);
  });
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const nowMs = (): number => (deps.now ? deps.now().getTime() : Date.now());

  const signalGroup = (sig: "SIGTERM" | "SIGKILL"): void => {
    // Re-probe before every destructive signal, including escalation: PID may
    // have been reused during the grace period. Never swallow identity errors.
    const fail = (reason: string): never => {
      throw new Error(`Run ${record.runId}, pid ${pid}, platform ${deps.platform ?? process.platform}: 身份未验证，无法安全终止 (${reason}). 可先确认进程状态或重启该 run；确认身份后重试 stop/kill。`);
    };
    const expectedMs = readTimestampMs(record.processStartedAt ?? record.startedAt);
    if (expectedMs === null) fail("no trusted process start baseline");
    // 容差与 checkStaleRun 对齐：有子进程自报的精确基准时收紧到 2s；
    // 只有 spawn 时刻的粗基准（老记录）时才放宽到 30s。
    const maxDiffMs = record.processStartedAt
      ? MAX_PERSISTED_PROCESS_START_TIME_DIFF_MS
      : MAX_PROCESS_START_TIME_DIFF_MS;
    const actual = probeProcessStartTime(pid, deps);
    if (!actual || Math.abs(actual.getTime() - expectedMs!) > maxDiffMs) {
      fail("identity probe failed or PID start time mismatch");
    }
    const persisted = withRunRecordLock(record.runId, deps, () => {
      const latest = readRunRecord(record.runId, deps);
      if (latest) {
        if (latest.pid !== pid || latest.processStartedAt !== record.processStartedAt ||
            latest.startedAt !== record.startedAt) {
          fail("record changed");
        }
        // Retain the trusted child/spawn baseline; never adopt the OS observation.
        latest.processIdentity = "verified";
        writeRunRecord(latest, deps);
      }
      return true;
    }, { strict: true });
    if (persisted !== true) fail("identity persistence lock contended");
    try {
      if ((deps.platform ?? process.platform) !== "win32") {
        kill(-pid, sig); // negative pid = the whole process group
      } else {
        kill(pid, sig);
      }
    } catch {
      // Group already gone or unavailable — the liveness probe below decides.
    }
  };

  if (isPidGone(pid, deps)) return true;

  signalGroup(initialSignal);
  if (initialSignal === "SIGTERM") {
    const deadline = nowMs() + TERMINATE_GRACE_MS;
    // The injected clock/sleep used by tests (and occasionally a degraded
    // worker scheduler) can make both the deadline and timer callback stop
    // advancing. Keep the synchronous deadline check for normal operation,
    // but also cap polling iterations so termination always converges.
    const maxIterations = Math.ceil(TERMINATE_GRACE_MS / TERMINATE_POLL_MS) + 1;
    let iterations = 0;
    while (!isPidGone(pid, deps) && nowMs() < deadline && iterations < maxIterations) {
      iterations += 1;
      await sleep(TERMINATE_POLL_MS);
    }
  }

  if (!isPidGone(pid, deps)) {
    signalGroup("SIGKILL");
    const killDeadline = nowMs() + TERMINATE_KILL_GRACE_MS;
    const maxIterations = Math.ceil(TERMINATE_KILL_GRACE_MS / TERMINATE_POLL_MS) + 1;
    let iterations = 0;
    while (!isPidGone(pid, deps) && nowMs() < killDeadline && iterations < maxIterations) {
      iterations += 1;
      await sleep(TERMINATE_POLL_MS);
    }
  }

  return isPidGone(pid, deps);
}

async function runSignalCommand(
  args: string[],
  signal: "SIGTERM" | "SIGKILL",
  verb: string,
  deps: AgentRunControlDeps & { output: OutputLike }
): Promise<number> {
  const target = args[0];
  if (!target) {
    deps.output.write(`Usage: nolo agent ${verb} <runId|pid>\n`);
    return 1;
  }
  const record = findRunRecord(target, deps);
  if (!record) {
    deps.output.write(`Run not found: ${target}\n`);
    return 1;
  }
  // Only reconcile a missing process here. A live PID (including a reused
  // one) must pass termination's strict identity checks, never bypass them
  // through stale-run reconciliation.
  const reconciled = record.status === "running" && typeof record.pid === "number" && isPidGone(record.pid, deps)
    ? (checkStaleRun(record.runId, deps) ?? record) : record;
  if (sharedIsAgentRunTerminalStatus(reconciled.status)) {
    deps.output.write(`Run ${reconciled.runId} is already ${reconciled.status}.\n`);
    return 0;
  }
  if (typeof reconciled.pid !== "number") {
    deps.output.write(`Run has no pid: ${reconciled.runId}\n`);
    return 1;
  }
  let confirmed: boolean;
  try {
    confirmed = await terminateRunProcess(reconciled, signal, deps);
  } catch (error) {
    deps.output.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  if (!confirmed) {
    deps.output.write(
      `Failed to ${verb} ${record.runId} (pid ${record.pid}): process still alive after SIGKILL.\n`
    );
    return 1;
  }
  const transition = transitionRunToTerminal(reconciled.runId, { status: "killed" }, deps);
  deps.output.write(
    transition.kind === "contended"
      ? `Stopped ${reconciled.runId} (pid ${reconciled.pid}): process group confirmed gone; terminal status pending reconcile.\n`
      : `Stopped ${reconciled.runId} (pid ${reconciled.pid}): process group confirmed gone.\n`
  );
  return 0;
}

export async function runAgentStopCommand(
  args: string[],
  deps: AgentRunControlDeps & { output: OutputLike }
): Promise<number> {
  return runSignalCommand(args, "SIGTERM", "stop", deps);
}

export async function runAgentKillCommand(
  args: string[],
  deps: AgentRunControlDeps & { output: OutputLike }
): Promise<number> {
  return runSignalCommand(args, "SIGKILL", "kill", deps);
}

/** Explicit local control entry; never infers the target attempt from env. */
export async function runAgentRecoverPreparedWriterCommand(
  args: string[],
  deps: AgentRunControlDeps & { output: OutputLike },
): Promise<number> {
  if (args.length !== 3 || args[1] !== "--attempt-id" ||
      !/^[A-Za-z0-9_-]+$/.test(args[0] ?? "") || !args[2] || args[2].startsWith("-")) {
    deps.output.write("Usage: nolo agent recover-prepared-writer <runId> --attempt-id <attemptId>\n");
    return 1;
  }
  const [runId, , attemptId] = args;
  const outcome = revokePreparedWriterLaunch(runId, attemptId, deps);
  deps.output.write(JSON.stringify({ action: "recoverPreparedWriter", runId, attemptId, outcome }) + "\n");
  return outcome === "blocked" ? 1 : 0;
}
