// packages/agent-runtime/processTaskTools.ts
//
// Phase 1 tool layer for the ProcessTask stream: taskWait / taskLogs /
// taskStop / tasks (see
// docs/archive/handoff/2026-08-27-async-task-agents-research-handoff.md §1.4).
//
// Scope discipline:
// - These four tools ONLY observe / stop tasks that were already spawned by
//   execShell (timeout-detach promotion) or launchProcess. There is
//   deliberately NO mode/async/background parameter on the spawning tools
//   (§3.1) — the model never chooses an execution mode, it only follows up on
//   handles it already holds.
// - Status reporting goes through `reportedTaskStatus()` exclusively (§1.2);
//   no local re-derivation of the event axis → status axis mapping.
// - `taskStop` reaches the OS only after `registry.kill()` authorized the
//   stop, so the transient guard that lives inside `kill()` (§1.3) can never
//   be bypassed here. `stopAll()` is intentionally NOT used.
// - Storage: no new persistence. Oversized taskLogs output reuses the existing
//   tool spill store (`toolSpillStore`), same threshold as execShell's
//   `truncateToolOutput`.

import type { RegisteredProcess } from "./processRegistry";
import {
  isProcessTaskTerminalStatus,
  reportedTaskStatus,
  type ProcessTaskEvent,
  type ProcessTaskStatus,
} from "./processTask";
import { truncateToolOutput } from "./workspaceShell";
import { formatToolOverflowMarker, spillToolOutput } from "./toolSpillStore";
// B9（契约 §3.2 / §6.3 / §11.4）：cleanup 值域从 core 引用，本包不另造第二份。
// 仅类型引用（编译期擦除），core 不反向依赖本包。
import type { RemoteTaskCleanupStatus } from "core/remoteTaskView";

/**
 * Default wait budget for one taskWait call — deliberately equal to the ceiling.
 *
 * 它曾经是 60s，而上限是 5min。差额不是「更安全」，是钱：一次 tool 往返等于
 * 一次完整的模型请求（整个对话重发），所以一个跑 4 分钟的构建在 60s 预算下要
 * 花掉 4 次全量重发，而这 4 次里有 3 次的内容是「还没好」。等待循环放在工具
 * 里一分钱不要，放在模型手上按轮计费——同样的墙上时间，成本差一个量级。
 *
 * 短预算仍然拿得到：显式传一个小 timeoutMs 就是一次快速探活。默认值只决定
 * 「没想过这件事的调用」落在哪边，而那一边应该是便宜的一边。
 */
export const TASK_WAIT_DEFAULT_TIMEOUT_MS = 5 * 60_000;
/**
 * Hard ceiling for `timeoutMs`. A model asking for "wait an hour" must not be
 * able to pin one agent turn open: the request is clamped and the caller gets
 * a `running` result plus a cursor so it can decide to wait again.
 */
export const TASK_WAIT_MAX_TIMEOUT_MS = 5 * 60_000;
/** Poll cadence of the wait loop (injectable; tests never sleep for real). */
export const TASK_WAIT_POLL_INTERVAL_MS = 250;
/** Grace window between SIGTERM and the SIGKILL fallback in taskStop. */
export const TASK_STOP_GRACE_MS = 2_000;
/** Poll cadence while waiting for a SIGTERM'd process group to exit in taskStop. */
export const TASK_STOP_POLL_INTERVAL_MS = 40;

/** Structural view of ProcessRegistry used by the four tools (test seams). */
export type TaskToolsRegistry = {
  getByTaskId(taskId: string): RegisteredProcess | undefined;
  listBackground(): RegisteredProcess[];
  getTaskEvents(taskId: string, cursor?: number): ProcessTaskEvent[];
  latestTaskSeq(taskId: string): number;
  hasTaskEvents(taskId: string): boolean;
  kill(pid: number, signal?: "SIGTERM" | "SIGKILL"): boolean;
};

export type SignalSender = (pid: number, signal: NodeJS.Signals | 0) => void;

export type TaskWaitResult =
  | {
      outcome: "terminal";
      taskId: string;
      status: ProcessTaskStatus;
      exitCode?: number;
      cursor: number;
      events: ProcessTaskEvent[];
      waitedMs: number;
    }
  | {
      outcome: "timeout";
      taskId: string;
      status: "running";
      cursor: number;
      events: ProcessTaskEvent[];
      waitedMs: number;
      timeoutMs: number;
      timeoutClamped?: true;
    }
  | { outcome: "not-found"; taskId: string; detail: string }
  | {
      outcome: "evicted";
      taskId: string;
      cursor: 0;
      events: [];
      /** Last status still known to the registry, when the envelope survived. */
      status?: ProcessTaskStatus;
      detail: string;
    };

export type TaskLogsResult =
  | {
      outcome: "ok";
      taskId: string;
      cursor: number;
      events: ProcessTaskEvent[];
      status: ProcessTaskStatus;
      terminal: boolean;
      /** 空页且仍在运行时给出「别继续轮询」的明确提示（见 runTaskLogs）。 */
      hint?: string;
    }
  | { outcome: "not-found"; taskId: string; detail: string }
  | {
      outcome: "evicted";
      taskId: string;
      cursor: 0;
      events: [];
      status?: ProcessTaskStatus;
      detail: string;
    };

/**
 * 停止语义的**单一状态映射实现**（契约 §6.3 失败语义表 / §11.4 条款 4）。
 *
 * 两条执行链（本地 `runTaskStop`、云侧 `scripts/ci/dockerVerification.ts` 的 cleanup 上报）
 * 都只从这里取值 —— 云侧不再持有 `cleanupStatusForTtl` 之类的第二份真值。
 * 值域 `RemoteTaskCleanupStatus` 来自 core（§3.2），core 不反向依赖本包。
 */
export type StopCleanupEvidence = {
  /** 执行者已**直接**确认目标不存在：本地＝signal-0 探测已死；云侧＝`sbx ls` 返回 stopped。 */
  confirmedStopped: boolean;
  /** 云侧硬兜底：沙箱已按 TTL 自动回收（资源确定不存在，但未经 ls 确认）。`expired` ≠ `stopped`。 */
  ttlExpired?: boolean;
  /** 重复 stop：目标已是终态 → 幂等路径（不覆盖状态、不重复发事件）。 */
  alreadyTerminal?: boolean;
  /** 诊断码（投递/网络失败、kill 被拒、目标未知…）：失败链上的唯一保留点，绝不因它伪装成功。 */
  diagnostic?: string;
};

export interface CleanupReport {
  status: RemoteTaskCleanupStatus;
  pending: boolean;
  /** 幂等路径标记：调用方不得覆盖既有状态、不得重复发事件。 */
  idempotent?: boolean;
  /** 诊断码；成功/确认路径不带。 */
  diagnostic?: string;
}

/**
 * 证据 → cleanup 报告的唯一点。
 *
 * 优先级即契约表的优先级：已确认停止 > 终态幂等 > TTL 到期 > 未确认。
 * 「未确认」一律 `stop-unverified` + `pending: true`，任何分支都不产出「已停止」文案。
 */
export function resolveCleanupReport(
  evidence: StopCleanupEvidence,
  previousStatus?: RemoteTaskCleanupStatus,
): CleanupReport {
  const diagnostic = evidence.diagnostic ? { diagnostic: evidence.diagnostic } : {};

  if (evidence.confirmedStopped) {
    return { status: "stopped", pending: false };
  }

  if (evidence.alreadyTerminal) {
    // 幂等：终态 run 的重复 stop 原样返回既有状态。无既有记录时，本地进程已终态即 stopped。
    const status = previousStatus ?? "stopped";
    // 条款3：只有「停止未确认」才保留 pending；expired/stopped 都不得再挂 pending。
    return { status, pending: status === "stop-unverified", idempotent: true, ...diagnostic };
  }

  if (evidence.ttlExpired) {
    // TTL 到期：资源已被回收，但不是「已停止」（未经 ls 确认）；不再保留无限期 pending。
    return { status: "expired", pending: false, ...diagnostic };
  }

  return { status: "stop-unverified", pending: true, ...diagnostic };
}

export type TaskStopResult =
  | {
      outcome: "stopped";
      taskId: string;
      pid: number;
      status: ProcessTaskStatus;
      signal: "SIGTERM" | "SIGKILL";
      escalated: boolean;
      /** §6.3 统一 cleanup 表达：本地 stop 与云侧 cleanup 同一映射、同一值域。 */
      cleanup: CleanupReport;
    }
  | { outcome: "not-found"; taskId: string; detail: string; cleanup: CleanupReport }
  | {
      outcome: "not-stoppable";
      taskId: string;
      pid: number;
      status: ProcessTaskStatus;
      reason: "transient-foreground" | "already-terminal" | "kill-refused";
      detail: string;
      cleanup: CleanupReport;
    };

export type TaskSummary = {
  taskId: string;
  pid: number;
  label: string;
  status: ProcessTaskStatus;
  startedAt: number;
  persist: boolean;
};

export type TasksResult = { tasks: TaskSummary[]; count: number };

const TERMINAL_EVENT_TYPES = new Set(["exited", "killed"]);

function defaultSleep(ms: number): Promise<void> {
  const safeMs = Number.isFinite(ms) && ms > 0 ? ms : 0;
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, safeMs);
    timer.unref?.();
  });
}

function defaultSignalSender(pid: number, signal: NodeJS.Signals | 0): void {
  process.kill(pid, signal as NodeJS.Signals);
}

/** Status of an envelope on the reporting axis (§1.2 single mapping point). */
function statusOf(record: RegisteredProcess): ProcessTaskStatus {
  return reportedTaskStatus(record.status, record.exitCode);
}

/**
 * Presence of a taskId across both carriers. The event log and the envelope
 * map have independent lifetimes: an envelope can outlive its (evicted) event
 * trail, and an event trail can outlive its (grace-GC'd) envelope. "Known"
 * means at least one of them still answers for the taskId.
 */
function inspectTask(registry: TaskToolsRegistry, taskId: string) {
  const record = registry.getByTaskId(taskId);
  const hasEvents = registry.hasTaskEvents(taskId);
  return { record, hasEvents, known: hasEvents || record !== undefined };
}

function notFoundDetail(taskId: string): string {
  return `No task ${taskId} is known: it was never started, or both its envelope and its event trail have been dropped. Call tasks to list current handles.`;
}

function evictedDetail(taskId: string): string {
  return `Event trail of ${taskId} is gone (retention window elapsed). No further events will appear; do not wait again.`;
}

function lastTerminalEvent(events: ProcessTaskEvent[]): ProcessTaskEvent | undefined {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]!;
    if (TERMINAL_EVENT_TYPES.has(event.type)) return event;
  }
  return undefined;
}

export function resolveTaskWaitTimeoutMs(raw: unknown): {
  timeoutMs: number;
  clamped: boolean;
} {
  const value = typeof raw === "number"
    ? raw
    : typeof raw === "string" && raw.trim() !== ""
      ? Number(raw)
      : Number.NaN;
  if (!Number.isFinite(value)) {
    return { timeoutMs: TASK_WAIT_DEFAULT_TIMEOUT_MS, clamped: false };
  }
  if (value <= 0) return { timeoutMs: 0, clamped: value < 0 };
  if (value > TASK_WAIT_MAX_TIMEOUT_MS) {
    return { timeoutMs: TASK_WAIT_MAX_TIMEOUT_MS, clamped: true };
  }
  return { timeoutMs: value, clamped: false };
}

/**
 * Block until the task reaches a terminal event (`exited` / `killed`) or the
 * (clamped) timeout elapses.
 *
 * Hang safety — three independent brakes, because this is the only tool that
 * can hold an agent turn open:
 * 1. `timeoutMs` is clamped to TASK_WAIT_MAX_TIMEOUT_MS.
 * 2. Every iteration pairs `getTaskEvents()` with `hasTaskEvents()`: an empty
 *    read is ambiguous (§1.1), so a vanished trail returns `evicted` instead
 *    of polling forever.
 * 3. A poll-count ceiling derived from timeout/interval bounds the loop even
 *    if an injected clock never advances.
 */
export async function runTaskWait(args: {
  taskId: string;
  timeoutMs?: unknown;
  registry: TaskToolsRegistry;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  pollIntervalMs?: number;
}): Promise<TaskWaitResult> {
  const { registry, taskId } = args;
  const now = args.now ?? Date.now;
  const sleep = args.sleep ?? defaultSleep;
  const pollIntervalMs = Math.max(1, args.pollIntervalMs ?? TASK_WAIT_POLL_INTERVAL_MS);
  const { timeoutMs, clamped } = resolveTaskWaitTimeoutMs(args.timeoutMs);

  const initial = inspectTask(registry, taskId);
  if (!initial.known) {
    return { outcome: "not-found", taskId, detail: notFoundDetail(taskId) };
  }

  const startedAt = now();
  const deadline = startedAt + timeoutMs;
  const maxPolls = Math.ceil(timeoutMs / pollIntervalMs) + 2;

  for (let poll = 0; poll < maxPolls; poll += 1) {
    const events = registry.getTaskEvents(taskId, 0);
    // Pairing is mandatory: [] means "nothing new" OR "trail evicted".
    if (!registry.hasTaskEvents(taskId)) {
      const record = registry.getByTaskId(taskId);
      return {
        outcome: "evicted",
        taskId,
        cursor: 0,
        events: [],
        ...(record ? { status: statusOf(record) } : {}),
        detail: evictedDetail(taskId),
      };
    }

    const terminal = lastTerminalEvent(events);
    if (terminal) {
      return {
        outcome: "terminal",
        taskId,
        status: reportedTaskStatus(terminal.type, terminal.exitCode),
        ...(terminal.exitCode !== undefined ? { exitCode: terminal.exitCode } : {}),
        cursor: registry.latestTaskSeq(taskId),
        events,
        waitedMs: Math.max(0, now() - startedAt),
      };
    }

    if (now() >= deadline) {
      return {
        outcome: "timeout",
        taskId,
        status: "running",
        cursor: registry.latestTaskSeq(taskId),
        events,
        waitedMs: Math.max(0, now() - startedAt),
        timeoutMs,
        ...(clamped ? { timeoutClamped: true as const } : {}),
      };
    }

    await sleep(Math.min(pollIntervalMs, Math.max(1, deadline - now())));
  }

  // Poll ceiling hit (only reachable with a frozen/rewound clock): report the
  // same shape as a timeout rather than looping.
  return {
    outcome: "timeout",
    taskId,
    status: "running",
    cursor: registry.latestTaskSeq(taskId),
    events: registry.getTaskEvents(taskId, 0),
    waitedMs: Math.max(0, now() - startedAt),
    timeoutMs,
    ...(clamped ? { timeoutClamped: true as const } : {}),
  };
}

/** Incremental cursor read of one task's event trail. Pure, never blocks. */
export function runTaskLogs(args: {
  taskId: string;
  cursor?: unknown;
  registry: TaskToolsRegistry;
}): TaskLogsResult {
  const { registry, taskId } = args;
  const cursorRaw = typeof args.cursor === "number"
    ? args.cursor
    : typeof args.cursor === "string" && args.cursor.trim() !== ""
      ? Number(args.cursor)
      : Number.NaN;
  const cursor = Number.isFinite(cursorRaw) && cursorRaw > 0 ? Math.floor(cursorRaw) : 0;

  const { record, hasEvents, known } = inspectTask(registry, taskId);
  if (!known) {
    return { outcome: "not-found", taskId, detail: notFoundDetail(taskId) };
  }
  if (!hasEvents) {
    return {
      outcome: "evicted",
      taskId,
      cursor: 0,
      events: [],
      ...(record ? { status: statusOf(record) } : {}),
      detail: evictedDetail(taskId),
    };
  }

  const events = registry.getTaskEvents(taskId, cursor);
  const allEvents = registry.getTaskEvents(taskId, 0);
  const terminal = lastTerminalEvent(allEvents);
  const status = terminal
    ? reportedTaskStatus(terminal.type, terminal.exitCode)
    : record
      ? statusOf(record)
      : "running";
  // 空页 + 任务仍在跑：这是「轮询了一轮但什么都没变」的唯一可判据形态。
  // 不提示，模型就会反复 re-read 同一游标，每次都是一次完整请求。
  // 文本只依赖输入（cursor/status），不引入时变量，保持前缀稳定。
  const hint = events.length === 0 && !isProcessTaskTerminalStatus(status)
    ? `no new events since cursor ${cursor}; the task is still running and there is nothing more to read right now. Don't re-read the same cursor immediately: later events are returned once they exist. Where the host reports completions, wait for that signal; otherwise use taskWait with an explicit budget.`
    : undefined;
  return {
    outcome: "ok",
    taskId,
    cursor: registry.latestTaskSeq(taskId),
    events,
    status,
    terminal: isProcessTaskTerminalStatus(status),
    ...(hint ? { hint } : {}),
  };
}

/**
 * Render a taskLogs payload for the model. Small payloads go inline; oversized
 * ones spill through the SAME store execShell output uses (`toolSpillStore`)
 * and the returned envelope carries the `logRef` path. No second storage path.
 */
export function formatTaskLogsContent(
  result: TaskLogsResult,
  options?: { outputLimit?: number; workspaceRoot?: string },
): { content: string; logRef?: string } {
  const full = JSON.stringify(result);
  const limit = options?.outputLimit && options.outputLimit > 0
    ? options.outputLimit
    : undefined;
  const effectiveLimit = limit ?? 20_000;
  if (full.length <= effectiveLimit) return { content: full };

  try {
    const spill = spillToolOutput({
      content: full,
      toolName: "taskLogs",
      workspaceRoot: options?.workspaceRoot,
    });
    const omitted = result.outcome === "ok" ? result.events.length : 0;
    const head = JSON.stringify({
      ...result,
      events: [],
      eventsOmitted: omitted,
      logRef: spill.displayPath,
    });
    return {
      content: `${head}${formatToolOverflowMarker({
        spillRef: spill.displayPath,
        totalChars: spill.totalChars,
        totalLines: spill.totalLines,
        omittedChars: Math.max(0, full.length - head.length),
        toolName: "taskLogs",
      })}`.trimEnd(),
      logRef: spill.displayPath,
    };
  } catch {
    // Spill failures must not break the tool call: fall back to execShell's
    // truncation helper (identical threshold semantics).
    return { content: truncateToolOutput(full, effectiveLimit) };
  }
}

/**
 * Signal-0 liveness probe of a process group.
 *
 * Signal 0 MUST be the number 0 (`process.kill(pid, "0")` throws
 * ERR_UNKNOWN_SIGNAL before probing anything). EPERM means "alive but owned by
 * someone else"; ESRCH (and anything else) means gone.
 */
export function isProcessGroupAlive(pgid: number, kill: SignalSender = defaultSignalSender): boolean {
  try {
    kill(-pgid, 0);
    return true;
  } catch (error) {
    return (error as { code?: string }).code === "EPERM";
  }
}

/**
 * Stop one background task: registry-authorized SIGTERM, short grace window,
 * then SIGKILL to the process group if it is still alive.
 *
 * The escalation never bypasses the transient guard: the raw SIGKILL is only
 * reachable after `registry.kill()` returned true, and `kill()` refuses
 * transient envelopes outright (§1.3). `stopAll()` is never called.
 */
export async function runTaskStop(args: {
  taskId: string;
  registry: TaskToolsRegistry;
  graceMs?: number;
  sleep?: (ms: number) => Promise<void>;
  kill?: SignalSender;
}): Promise<TaskStopResult> {
  const { registry, taskId } = args;
  const sleep = args.sleep ?? defaultSleep;
  const kill = args.kill ?? defaultSignalSender;
  const graceMs = Math.max(0, args.graceMs ?? TASK_STOP_GRACE_MS);

  const record = registry.getByTaskId(taskId);
  if (!record) {
    return {
      outcome: "not-found",
      taskId,
      detail: notFoundDetail(taskId),
      cleanup: resolveCleanupReport({ confirmedStopped: false, diagnostic: "task-not-found" }),
    };
  }

  const termed = registry.kill(record.pid, "SIGTERM");
  if (!termed) {
    const reason = record.transient
      ? "transient-foreground"
      : record.status !== "running"
        ? "already-terminal"
        : "kill-refused";
    const detail = reason === "transient-foreground"
      ? `${taskId} is a foreground command still inside its grace window, not a background task; its lifecycle belongs to the running execShell call.`
      : reason === "already-terminal"
        ? `${taskId} is already ${statusOf(record)}; nothing to stop.`
        : `Registry refused to stop ${taskId}.`;
    return {
      outcome: "not-stoppable",
      taskId,
      pid: record.pid,
      status: statusOf(record),
      reason,
      detail,
      // 终态 → 幂等路径（原样返回，不覆盖、不重复发事件）；其余拒绝理由保留诊断码，
      // 绝不把「没停成」写成「已停止」（§6.3、§11.4 条款 4）。
      cleanup: resolveCleanupReport(
        reason === "already-terminal"
          ? { confirmedStopped: false, alreadyTerminal: true }
          : { confirmedStopped: false, diagnostic: reason },
      ),
    };
  }

  let alive = isProcessGroupAlive(record.pgid, kill);
  if (alive && graceMs > 0) {
    let remaining = graceMs;
    while (remaining > 0 && alive) {
      const step = Math.min(TASK_STOP_POLL_INTERVAL_MS, remaining);
      await sleep(step);
      remaining -= step;
      alive = isProcessGroupAlive(record.pgid, kill);
    }
  }

  if (!alive) {
    return {
      outcome: "stopped",
      taskId,
      pid: record.pid,
      status: reportedTaskStatus("killed"),
      signal: "SIGTERM",
      escalated: false,
      cleanup: resolveCleanupReport({ confirmedStopped: true }),
    };
  }

  try {
    kill(-record.pgid, "SIGKILL");
  } catch {
    // Raced with exit between probe and signal; the status is terminal either way.
  }
  return {
    outcome: "stopped",
    taskId,
    pid: record.pid,
    status: reportedTaskStatus("killed"),
    signal: "SIGKILL",
    escalated: true,
    cleanup: resolveCleanupReport({ confirmedStopped: true }),
  };
}

/** Handle recovery: the background tasks this agent can still act on. */
export function runTasks(args: { registry: TaskToolsRegistry }): TasksResult {
  const tasks = args.registry.listBackground().map((record) => ({
    taskId: record.taskId,
    pid: record.pid,
    label: record.label,
    status: statusOf(record),
    startedAt: record.startedAt,
    persist: record.persist,
  }));
  return { tasks, count: tasks.length };
}
