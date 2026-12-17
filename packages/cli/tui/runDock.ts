/**
 * 后台 run 停靠区（composer 上方那块固定的「执行者状态」面板）。
 *
 * 从 activityIndicator 里抽出来，因为面板此前有三个和编排场景直接冲突的限制：
 *
 * 1. 只存一个 snapshot。编排是 fan-out，两个以上执行者会互相覆盖，面板只剩
 *    最后一次 tool-result 提到的那个 run。
 * 2. 绑在 turn 上（activityIndicator.stop() 顺手清掉 snapshot）。可后台 run
 *    恰恰活得比 turn 长——turn 一结束面板就空了，而这正是用户最想看状态的时候。
 * 3. 只在 tool-result 到达时才更新，也就是说「动态」完全依赖模型去轮询
 *    controlAgentRun：模型不轮询面板就冻住，模型轮询 transcript 就被状态卡片
 *    刷屏。dock 自带 tick，年龄会自己走，把「刷屏换可见性」这笔交易解开。
 *
 * dock 的 timer 独立于 activityIndicator 的 turn timer：有 run 就转，run 全部
 * 消失才停，所以它能跨 turn、也能在用户正在打字时继续跳。
 *
 * 数据仍然只走 agentRunSnapshot.ts 这一个解析器——面板和 transcript 卡片共用
 * 一个 shape，两个界面不可能对同一个 run 的状态各说各话。
 */

import { formatCreditsChip } from "../client/tokenUsage";
import type { AgentRunSnapshot } from "../client/agentRunSnapshot";
import {
  clipText,
  getAgentRunStatusIcon,
  isAgentRunTerminalStatus,
  shortRunId,
} from "../../ai/tools/agent/agentRunDisplayHelpers";
import { displayAgentName } from "./agentRunPanelLines";
import {
  formatToolProgressFact,
  runProgressStalled,
} from "./runProgressHeartbeat";
import { t } from "./i18n";
import { resolveHistoryLayoutGeometry } from "./tuiLayout";
import {
  RUN_ZONE_FRAME_INTERVAL_MS,
  RUN_ZONE_MAX_ROWS,
  formatBackgroundSummary,
  formatProcZoneLines,
  formatRunZoneLines,
  planRunZoneRows,
  PROC_LINGER_MAX_ROWS,
  procZoneFinished,
  remoteTaskIsActive,
  remoteTaskUnsettled,
  resolveRunZoneMaxRows,
  runZoneRunRowBudget,
  type RemoteTaskCarrier,
  type RunZoneLayout,
  type RunZoneProc,
} from "./runZoneLines";
import { activeInFlight, formatInFlightFact, formatTerminalRunAge, formatUnassignedFact, runStatusTone } from "./runSnapshotDisplay";
import { themeText } from "./theme";

/** 活跃 spinner 时按 80ms/帧顺滑推进，与底部活动指示器同频。 */
export const RUN_DOCK_TICK_INTERVAL_MS = RUN_ZONE_FRAME_INTERVAL_MS;
/** 无活跃 spinner（仅终态停留或远端失联）时的低频检查周期，避免空跑重绘。 */
export const RUN_DOCK_IDLE_TICK_INTERVAL_MS = 1000;
/** 终态 run 在面板上多留一会，让用户看到「结束」这一帧而不是凭空消失。 */
export const RUN_DOCK_LINGER_MS = 5_000;
/**
 * 超过这个时长没收到任何更新就把 run 摘掉。没有它，一个我们已经失去跟踪的
 * run（模型不再轮询、进程静默死亡）会让 dock 永远转下去并一直显示 running。
 * P2 的本地 registry 轮询上线后每秒都会刷新 updatedAt，这条基本不会触发。
 */
export const RUN_DOCK_STALE_MS = 5 * 60_000;
/** 同时展开的 run 行数上限；面板吃的是 scroll region，必须有硬顶。 */
export const RUN_DOCK_MAX_ROWS = RUN_ZONE_MAX_ROWS;
/** 记住多少个已退休的 runId，用来挡住对已完成 run 的持续轮询。 */
const RETIRED_MEMORY = 64;

export type RunDockDeps = {
  /** 重绘 composer（含光标隐藏/显示与 isPaused 守卫），由调用方提供。 */
  onRepaint: () => void;
  now?: () => number;
  tickIntervalMs?: number;
  lingerMs?: number;
  staleMs?: number;
  maxRows?: number;
  /**
   * 运行区里的后台进程来源（`processRegistry.listBackground()` 的 running 视图）。
   *
   * 由调用方注入而不是在渲染层直接读 registry 单例：dock 的测试不该依赖全局
   * 进程状态，而「哪些任务算后台」这个判断属于 registry，不属于排板。
   * 缺省 = 面板不显示进程行（旧调用方行为不变）。
   */
  listProcs?: () => readonly RunZoneProc[];
  setIntervalFn?: (cb: () => void, ms: number) => unknown;
  clearIntervalFn?: (handle: unknown) => void;
};

export type RunDock = {
  /** 合并一条 run 快照（按 runId）。not_found 视为摘除。 */
  update(snapshot: AgentRunSnapshot): void;
  /** 摘掉一条 run。 */
  remove(runId: string): void;
  /** 清空面板。 */
  clear(): void;
  /** 当前面板上的 run，活跃在前、同组按首次出现顺序。 */
  getRuns(): AgentRunSnapshot[];
  /** 渲染行；空面板返回 []。 */
  getLines(colorEnabled: boolean, layout?: RunZoneLayout): string[];
  /**
   * 最近一帧真正逐行画出来的 runId（行预算 + 进程预留 + `+N` 折叠后）。
   * 聊天层只在这条 run 确实可见时才省略 startAgentRun 启动回执。
   */
  visibleRunIds(): ReadonlySet<string>;
  /** Compact composer projection; does not claim individual run rows are visible. */
  getSummaryLines(colorEnabled?: boolean, layout?: RunZoneLayout): string[];
  /** 会话结束时调用：停 timer 并清空。 */
  dispose(): void;
};

type DockEntry = {
  snapshot: AgentRunSnapshot;
  /** 首次出现顺序，用来在同组内保持稳定排序。 */
  seq: number;
  updatedAt: number;
  /** 进入终态的时刻，linger 计时用；非终态为 null。 */
  terminalAt: number | null;
};

/**
 * 后一条快照只覆盖它真正带了的字段。
 *
 * 快照是用条件展开构造的（缺失字段直接不存在，而不是 undefined），所以一次
 * 只报 status 的轮询不会把 startAgentRun 带来的 taskPreview / startedAt 抹掉。
 *
 * errorMessage 是唯一的例外，因为它是唯一「会被撤回」的字段：一次瞬时错误
 * （重试中的 ETIMEDOUT）之后，恢复正常的轮询根本不带这个 key，粘住的话面板
 * 会给一个健康的 run 一直挂着红字。run 一旦进终态，错误就是结论，留住。
 */
function mergeSnapshot(prev: AgentRunSnapshot, next: AgentRunSnapshot): AgentRunSnapshot {
  const merged = { ...prev, ...next };
  if (
    merged.errorMessage &&
    next.errorMessage === undefined &&
    !isAgentRunTerminalStatus(merged.status)
  ) {
    delete merged.errorMessage;
  }
  // inFlight 的三个值各有各的意思：对象 = 此刻在做这件事；null = 我刚看过，
  // 它空着（工具刚跑完、还没进下一个）；undefined = 这个来源根本不知道。
  // 只有本地 registry 轮询报得出前两者，模型那条路永远是 undefined，所以
  // 一次模型轮询不该把轮询器刚读到的动作抹掉。
  if (next.inFlight === undefined) {
    if (prev.inFlight !== undefined) merged.inFlight = prev.inFlight;
  }
  return merged;
}

export function createRunDock(deps: RunDockDeps): RunDock {
  const now = deps.now ?? (() => Date.now());
  const tickIntervalMs = deps.tickIntervalMs ?? RUN_DOCK_TICK_INTERVAL_MS;
  const lingerMs = deps.lingerMs ?? RUN_DOCK_LINGER_MS;
  const staleMs = deps.staleMs ?? RUN_DOCK_STALE_MS;
  const maxRows = deps.maxRows ?? RUN_DOCK_MAX_ROWS;
  const listProcs = deps.listProcs;
  /**
   * 当前仍在跑的后台进程。
   *
   * 这份数据来自外部 registry 的投影，读取时刻可能与别的写入路径（tool 结果、
   * 通知注入）交错，所以异常一律吞掉：面板少一行进程是可接受的降级，让整帧
   * 重绘在渲染线程上抛出异常不是。
   */
  const runningProcs = (): readonly RunZoneProc[] => {
    if (!listProcs) return [];
    try {
      return listProcs() ?? [];
    } catch {
      return [];
    }
  };
  const setIntervalFn =
    deps.setIntervalFn ??
    ((cb, ms) => {
      const handle = setInterval(cb, ms);
      (handle as { unref?: () => void }).unref?.();
      return handle;
    });
  const clearIntervalFn =
    deps.clearIntervalFn ??
    ((handle) => clearInterval(handle as ReturnType<typeof setInterval>));

  /**
   * 「这一帧没有任何 run 被确认可见」。
   *
   * 可见集合只在**刚刚真的画出的那一帧**内有效：状态一变、面板清空、或根本没
   * 重绘，旧的 runId 就不再是证据。携带过期值会让迟到的启动回执在一条已经消失
   * 的 run 上被静默吞掉——所以这类路径一律回退到这个空集，宁可多打一次回执。
   */
  const EMPTY_VISIBLE_RUN_IDS: ReadonlySet<string> = new Set();

  const entries = new Map<string, DockEntry>();
  /**
   * linger 走完、已经从面板上退休的终态 runId。
   *
   * 没有它，编排 agent 对一个已完成的 run 继续轮询（截图里就是这么跑的）会让
   * 它以「新 run」的身份重新插回来，terminalAt 重置、linger 重新计时——已结束
   * 的 run 于是每 8 秒「消失一次又冒出来一次」，永远退不掉。
   *
   * 只收终态退休的 run：因为 stale 摘掉的 run 未必真的结束了，它后面要是又开始
   * 报状态，说明我们只是短暂失联，应该让它重新上板。
   */
  const retired = new Set<string>();
  let seqCounter = 0;
  let timer: unknown = null;
  let timerMs: number | null = null;
  let disposed = false;
  let lastIdleSignature: string | null = null;
  let hadActiveSpinner = false;

  const activeTickMs = tickIntervalMs;
  const idleTickMs = Math.max(tickIntervalMs, RUN_DOCK_IDLE_TICK_INTERVAL_MS);

  const hasActiveSpinner = (procs: readonly RunZoneProc[]): boolean => {
    if (procs.some((proc) => !procZoneFinished(proc))) return true;
    for (const entry of entries.values()) {
      const carrier = entry.snapshot as RemoteTaskCarrier;
      if (
        entry.snapshot.status === "running" &&
        (!carrier.remoteTask || remoteTaskIsActive(carrier))
      ) {
        return true;
      }
    }
    return false;
  };

  const computeIdleSignature = (at: number, procs: readonly RunZoneProc[]): string => {
    const ordered = orderedEntries().map((entry) => entry.snapshot);
    const runText = formatRunZoneLines(ordered, false, at, maxRows).join("\n");
    const procText = formatProcZoneLines(procs, false, at, maxRows).join("\n");
    return `${runText}\n--\n${procText}`;
  };

  const stopTimer = () => {
    if (timer !== null) {
      clearIntervalFn(timer);
      timer = null;
      timerMs = null;
    }
  };

  /** 摘掉已经 linger 到期的终态 run 和失联太久的 run。返回是否有变化。 */
  const prune = (): boolean => {
    const at = now();
    let changed = false;
    for (const [runId, entry] of entries) {
      const expiredTerminal = entry.terminalAt !== null && at - entry.terminalAt >= lingerMs;
      const stale = at - entry.updatedAt >= staleMs;
      if (!expiredTerminal && !stale) continue;
      // 远程任务还没收敛（远端仍在跑 / 停止未确认）时不退休：run 的终态只说明
      // 本机 agent 结束了，摘掉这条就等于告诉用户「远端也停了」——那是撒谎。
      if (remoteTaskUnsettled(entry.snapshot as RemoteTaskCarrier)) continue;
      entries.delete(runId);
      changed = true;
      if (expiredTerminal) {
        retired.add(runId);
        // 退休名单是防重生用的，不是历史档案；留个上限免得长会话里无限涨。
        if (retired.size > RETIRED_MEMORY) {
          const oldest = retired.values().next().value;
          if (oldest !== undefined) retired.delete(oldest);
        }
      }
    }
    // 面板清空了就该停表——不管是谁触发的 prune。此前只有 tick() 检查这件事，
    // 于是从 getLines() 里摘掉最后一条 run 后，timer 还会空转一格。
    // 进程行也在走秒，所以「还有 procs」同样需要这份心跳：
    // 只按 entries 判空会让「只有后台进程」时的时间戳冻住不动。
    if (entries.size === 0 && runningProcs().length === 0) stopTimer();
    return changed;
  };

  const syncTimer = (procs: readonly RunZoneProc[] = runningProcs()) => {
    // 已销毁的实例绝不能再起表：dispose() 之后的残余重绘（会话已退出，但某个
    // 迟到的 repaint 仍可能跑进来）会读 getLines()，而 getLines 发现有 procs
    // 就会来这里补心跳——没有这道守卫就是一条泄漏的定时器。
    if (disposed) return;
    if (entries.size === 0 && procs.length === 0) {
      stopTimer();
      return;
    }
    const active = hasActiveSpinner(procs);
    hadActiveSpinner = active;
    const targetMs = active ? activeTickMs : idleTickMs;
    if (timer !== null && timerMs === targetMs) return;
    stopTimer();
    timerMs = targetMs;
    timer = setIntervalFn(tick, targetMs);
  };

  const tick = () => {
    const pruned = prune();
    const procs = runningProcs();
    syncTimer(procs);
    if (entries.size === 0 && procs.length === 0) {
      const hadContent = pruned || lastIdleSignature !== null || hadActiveSpinner;
      lastIdleSignature = null;
      hadActiveSpinner = false;
      if (hadContent) deps.onRepaint();
      return;
    }
    if (pruned || hasActiveSpinner(procs)) {
      lastIdleSignature = null;
      deps.onRepaint();
      return;
    }
    const sig = computeIdleSignature(now(), procs);
    if (sig !== lastIdleSignature) {
      lastIdleSignature = sig;
      deps.onRepaint();
    }
  };

  const update = (snapshot: AgentRunSnapshot) => {
    // 会话已经退出：迟到的 tool-result 不该把 dock 复活，更不该重开一个往
    // 已经不归自己管的终端上重绘的 timer。
    if (disposed) return;
    // 上一帧的可见证据在状态变化这一刻就作废；重绘会把新的一帧写回来。
    lastVisibleRunIds = EMPTY_VISIBLE_RUN_IDS;
    const runId = snapshot.runId;
    // 没有 runId 就无法合并也无法去重；这种事件对面板没有意义。
    if (!runId) return;
    // 「忘掉这条 run」的信号：服务端已经不认识它了，或者轮询器判定它不属于
    // 当前对话（runRegistryPoller 的对话作用域裁剪借用了同一个信号）。摘掉，
    // 而不是挂一条 `? not_found` 在那。只摘除、不留墓碑，所以它归属回来时
    // 还能重新上板。
    if (snapshot.status === "not_found") {
      remove(runId);
      return;
    }
    // 已经退休的终态 run：模型还在轮询它，但用户已经看过结果了。
    if (retired.has(runId)) return;

    const at = now();
    const prev = entries.get(runId);
    // 远程证据（§10.2 / M3）从同一个 update() 入口进来，规则却相反：本机字段
    // 「缺省不覆盖」，远程字段是「粘」的——本轮控制面没带远端字段，不等于远端
    // 没事了。远端收敛只由轮询器显式 remove 表达，不由缺省撤回。
    const before = prev?.snapshot as RemoteTaskCarrier | undefined;
    const incoming = snapshot as RemoteTaskCarrier;
    const remoteTask = incoming.remoteTask ?? before?.remoteTask;
    const lastEvidenceAt = incoming.lastEvidenceAt ?? before?.lastEvidenceAt;
    const logTail = incoming.logTail ?? before?.logTail;
    const remote =
      remoteTask || lastEvidenceAt !== undefined || logTail !== undefined
        ? {
            ...(remoteTask ? { remoteTask } : {}),
            ...(lastEvidenceAt !== undefined ? { lastEvidenceAt } : {}),
            ...(logTail !== undefined ? { logTail } : {}),
          }
        : undefined;
    const base = prev ? mergeSnapshot(prev.snapshot, snapshot) : snapshot;
    const merged = remote ? { ...base, ...remote } : base;
    const terminal = isAgentRunTerminalStatus(merged.status);
    entries.set(runId, {
      snapshot: merged,
      seq: prev ? prev.seq : seqCounter++,
      updatedAt: at,
      // terminalAt 只在首次进入终态时记一次：终态 run 后续还会被轮询到，
      // 每次都刷新的话 linger 永远走不完，面板会一直挂着已完成的 run。
      terminalAt: terminal ? (prev?.terminalAt ?? at) : null,
    });
    const procs = runningProcs();
    syncTimer(procs);
    lastIdleSignature = hasActiveSpinner(procs) ? null : computeIdleSignature(at, procs);
    deps.onRepaint();
  };

  const remove = (runId: string) => {
    lastVisibleRunIds = EMPTY_VISIBLE_RUN_IDS;
    if (!entries.delete(runId)) return;
    // 判停条件必须和 prune 保持一致：还有后台进程时表要继续转（进程行在走秒），
    // 否则这里停表、紧接着 onRepaint 同步调 getLines 又立刻重启一次，每摘一个
    // run 就多一轮无意义的停/启。
    const procs = runningProcs();
    syncTimer(procs);
    lastIdleSignature =
      (entries.size === 0 && procs.length === 0) || hasActiveSpinner(procs)
        ? null
        : computeIdleSignature(now(), procs);
    if (entries.size === 0 && procs.length === 0) hadActiveSpinner = false;
    deps.onRepaint();
  };

  const clear = () => {
    lastVisibleRunIds = EMPTY_VISIBLE_RUN_IDS;
    if (entries.size === 0) return;
    entries.clear();
    // clear 只清 run 面板，不代表后台进程也没了：进程行还需要秒表。
    const procs = runningProcs();
    syncTimer(procs);
    lastIdleSignature =
      procs.length === 0 || hasActiveSpinner(procs)
        ? null
        : computeIdleSignature(now(), procs);
    if (procs.length === 0) hadActiveSpinner = false;
    deps.onRepaint();
  };

  /** 活跃在前、终态在后，组内按首次出现顺序。 */
  const orderedEntries = (): DockEntry[] =>
    [...entries.values()].sort((a, b) => {
      const aTerminal = a.terminalAt !== null ? 1 : 0;
      const bTerminal = b.terminalAt !== null ? 1 : 0;
      if (aTerminal !== bTerminal) return aTerminal - bTerminal;
      return a.seq - b.seq;
    });

  const getRuns = () => orderedEntries().map((entry) => entry.snapshot);

  /**
   * 最近一帧真正逐行画出来的 runId 集合（rows 预算 + 进程预留 + `+N` 折叠后）。
   *
   * 聊天层的 startAgentRun 回执只在这条 run 已经可见时才省略：查询不到
   * （面板还没画过一帧、dock 里还没有这条 run）一律返回空集 → 回执保留。
   * 宁可重复一次，也不静默丢掉看不见的 run 的启动回执。
   */
  let lastVisibleRunIds: ReadonlySet<string> = EMPTY_VISIBLE_RUN_IDS;

  const getLines = (colorEnabled: boolean, layout?: RunZoneLayout): string[] => {
    // 这一帧还没画出来之前，上一帧的可见集合不算证据：先作废，再由下面的
    // 行计划写回真实结果。中途 return（空面板/无 run）就停在空集上。
    lastVisibleRunIds = EMPTY_VISIBLE_RUN_IDS;
    // 读也顺手 prune：终端可能在两次 tick 之间就要重绘（比如按键），
    // 这时不该把一条已经该消失的 run 再画一帧。
    prune();
    const ordered = orderedEntries();
    const procs = runningProcs();
    // 活跃项（run + 仍在跑的后台进程）与残留项（刚退出、短暂停留）分开排队：
    // 残留永远排在活跃项之后，且有自己的条数上限，不挤占活跃项的行预算。
    const activeProcs = procs.filter((proc) => !procZoneFinished(proc));
    const lingeringProcs = procs
      .filter(procZoneFinished)
      .sort((a, b) => {
        // 失败优先（`exit 1` 更需要被看见），同类按拉起时刻新的在前。
        const aFail = a.status === "killed" || (a.exitCode ?? 0) !== 0 ? 1 : 0;
        const bFail = b.status === "killed" || (b.exitCode ?? 0) !== 0 ? 1 : 0;
        if (aFail !== bFail) return bFail - aFail;
        return b.startedAt - a.startedAt;
      })
      .slice(0, PROC_LINGER_MAX_ROWS);
    if (ordered.length === 0 && activeProcs.length === 0 && lingeringProcs.length === 0) {
      lastIdleSignature = null;
      hadActiveSpinner = false;
      stopTimer();
      return [];
    }
    if (layout?.maxEntries === 0) return [];
    // 进程行只在此时才可能发现自己该转表：后台进程是外部 registry 拉起来的，
    // dock 不会收到它们的 update()，靠每一次重绘自检补上心跳（残留行也要转，
    // 否则它永远不会到点消失）。
    const at = now();
    syncTimer(procs);
    lastIdleSignature = hasActiveSpinner(procs) ? null : computeIdleSignature(at, procs);
    // 契约（沿用既有运行区语义，别改）：resolveRunZoneMaxRows 给出的是**条目**
    // 预算，条目溢出时格式化器会额外追加一行 `+N more`。所以面板的真实行高上限
    // 是 totalRows + 1，既有用例（短终端 1 条 + `+2 more` = 2 行）就是这个语义。
    const totalRows = layout?.maxEntries ?? Math.max(ordered.length > 0 && activeProcs.length > 0 ? 2 : 1,
      resolveRunZoneMaxRows(maxRows, layout?.rows));
    // One entry budget across both sources. Overflow is one shared metadata row.
    const runSnapshots = ordered.map(entry => entry.snapshot);
    const runBudget = runZoneRunRowBudget(totalRows, activeProcs.length);
    const shownRuns = runSnapshots.slice(0, runBudget);
    const procBudget = Math.max(0, totalRows - shownRuns.length);
    const shownProcs = activeProcs.slice(0, procBudget);
    const lingerShown = lingeringProcs.slice(0, Math.min(PROC_LINGER_MAX_ROWS,
      Math.max(0, totalRows - shownRuns.length - shownProcs.length)));
    const formatLayout = { columns: layout?.columns };
    lastVisibleRunIds = new Set(shownRuns.map(snapshot => snapshot.runId).filter(Boolean));
    const runLines = formatRunZoneLines(shownRuns, colorEnabled, at, shownRuns.length, formatLayout);
    const procLines = formatProcZoneLines(shownProcs, colorEnabled, at, shownProcs.length, formatLayout);
    const lingerLines = formatProcZoneLines(lingerShown, colorEnabled, at, lingerShown.length, formatLayout);
    const hidden = runSnapshots.length - shownRuns.length + activeProcs.length - shownProcs.length;
    if (hidden > 0) {
      const leftPad =
        typeof layout?.columns === "number" && layout.columns > 0
          ? " ".repeat(resolveHistoryLayoutGeometry(layout.columns).marginLeft)
          : "";
      const more = `${leftPad}  ${t("runZoneMore", String(hidden))}`;
      lingerLines.push(colorEnabled ? themeText(more, "chrome") : more);
    }

    return [...runLines, ...procLines, ...lingerLines];
  };

  return {
    update,
    remove,
    clear,
    getRuns,
    getLines,
    getSummaryLines: (colorEnabled = false, layout?: RunZoneLayout): string[] => {
      // Summary does not establish or erase the detailed projection's visibility.
      prune();
      const procs = runningProcs();
      syncTimer(procs);
      return formatBackgroundSummary(getRuns(), procs, colorEnabled, layout?.columns);
    },
    visibleRunIds: (): ReadonlySet<string> => lastVisibleRunIds,
    dispose() {
      disposed = true;
      entries.clear();
      retired.clear();
      lastIdleSignature = null;
      hadActiveSpinner = false;
      stopTimer();
      lastVisibleRunIds = EMPTY_VISIBLE_RUN_IDS;
    },
  };
}

/** `2 running · 1 done · 1 failed` —— 活跃合并计数，终态按状态词分组。 */
function summarize(snapshots: AgentRunSnapshot[]): string {
  let running = 0;
  const terminal = new Map<string, number>();
  for (const snapshot of snapshots) {
    if (!isAgentRunTerminalStatus(snapshot.status)) {
      running += 1;
      continue;
    }
    terminal.set(snapshot.status, (terminal.get(snapshot.status) ?? 0) + 1);
  }
  const parts: string[] = [];
  if (running > 0) parts.push(`${running} running`);
  for (const [status, count] of terminal) parts.push(`${count} ${status}`);
  return parts.join(" · ");
}

/**
 * 多 run 形态：一行表头 + 每条 run 一行 + 溢出行。
 *
 * 每条 run 严格一行（不带 detail 子行）：面板占的是 scroll region 的高度，
 * 三个执行者各带一条日志尾巴就能吃掉半屏历史。
 */
export function formatRunDockLines(
  snapshots: AgentRunSnapshot[],
  colorEnabled: boolean,
  now: number = Date.now(),
  maxRows: number = RUN_DOCK_MAX_ROWS
): string[] {
  // 空面板没有表头可言。getLines() 已经拦了这一路，但这个函数是导出的，
  // 直接调用它的人不该拿到一行 `◈ runs · `。
  if (snapshots.length === 0) return [];
  const lines: string[] = [];
  const summary = summarize(snapshots);
  const header = `◈ runs · ${summary}`;
  lines.push(colorEnabled ? themeText(header, "muted", true) : header);

  const shown = snapshots.slice(0, Math.max(1, maxRows));
  // 标题只在「唯一」时才能替代短 id 去区分 run：同一面板里重复的标题保留短 id。
  const titleCounts = new Map<string, number>();
  for (const snapshot of shown) {
    const title = snapshot.title?.trim();
    if (title) titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
  }
  const duplicateTitles = new Set(
    [...titleCounts].filter(([, count]) => count > 1).map(([title]) => title)
  );
  for (const snapshot of shown) {
    lines.push(formatRunDockRow(snapshot, colorEnabled, now, duplicateTitles));
  }

  const hidden = snapshots.length - shown.length;
  if (hidden > 0) {
    const more = `  +${hidden} more`;
    lines.push(colorEnabled ? themeText(more, "chrome") : more);
  }
  return lines;
}

/** `  ⏳ 复审额度 diff · AGY Flash · 6m12s · …`；标题重复时 `复审 #26f2ye · AGY Flash`；无标题 `AGY Flash #26f2ye · …` */
function formatRunDockRow(
  snapshot: AgentRunSnapshot,
  colorEnabled: boolean,
  now: number,
  /** 当前面板里重复出现的标题；它们的短 id 不能省，否则两行长得一模一样。 */
  duplicateTitles: ReadonlySet<string> = new Set()
): string {
  const name = displayAgentName(snapshot);
  const short = shortRunId(snapshot.runId);
  const icon = getAgentRunStatusIcon(snapshot.status);
  const terminal = isAgentRunTerminalStatus(snapshot.status);
  const statusColor = runStatusTone(snapshot.status);

  const facts: string[] = [];
  const age = formatTerminalRunAge(snapshot, now);
  // 终态行把状态词写出来（`done 42s`）：图标区分得了成功失败，区分不了
  // killed 和 timeout，而那两个的处理方式完全不同。
  if (terminal) facts.push(age ? `${snapshot.status} ${age}` : snapshot.status);
  else if (age) facts.push(age);
  const unassigned = formatUnassignedFact(snapshot);
  if (unassigned) facts.push(unassigned);
  // 工具信息存在时保持原样；纯推理 run（0 次工具调用）改用模型调用次数当心跳。
  const toolFact = formatToolProgressFact(snapshot);
  if (toolFact) facts.push(toolFact);
  // 停滞信号：次数不涨才是真正的异常（终态 run 不参与判定）。
  const stalled = runProgressStalled(snapshot, now);
  if (stalled) facts.push(t("runStalled"));
  // 平台积分（收尾自报）。多 run 行宽有限，用紧凑形式「⚡0.04」。
  if (typeof snapshot.credits === "number" && Number.isFinite(snapshot.credits)) {
    facts.push(formatCreditsChip(snapshot.credits, { compact: true }));
  }
  // 「此刻在做什么」压过「最后做过什么」：前者由本地 registry 轮询提供且带
  // 自己的计时，后者只是历史。终态 run 没有此刻，直接跳过。
  const inFlight = activeInFlight(snapshot);
  if (inFlight) {
    facts.push(formatInFlightFact(inFlight, now));
  } else {
    // 退而求其次：最后一个工具名。多 run 行宽有限，全列出来会把 run 名挤掉。
    const lastTool = snapshot.lastToolNames?.[snapshot.lastToolNames.length - 1];
    if (lastTool) facts.push(clipText(lastTool, 20));
  }
  if (snapshot.errorMessage) facts.push(clipText(snapshot.errorMessage, 40));

  // 有标题时标题在前、agent 名退为次要信息，并省掉短 id：标题已经承担了区分
  // 并发 run 的职责。没有标题时短 id 是唯一的区分手段，必须保留（旧行为不变）。
  const title = snapshot.title?.trim();
  const idSuffix = short ? ` #${short}` : "";
  const label = title
    ? `${title}${duplicateTitles.has(title) ? idSuffix : ""} · ${name}`
    : `${name}${idSuffix}`;
  const factsPart = facts.length > 0 ? ` · ${facts.join(" · ")}` : "";
  if (!colorEnabled) return `  ${icon} ${label}${factsPart}`;

  const errorTail = snapshot.errorMessage;
  return (
    themeText("  ", "chrome") +
    themeText(icon, statusColor, true) +
    " " +
    themeText(label, "chrome", true) +
    themeText(factsPart, errorTail ? "danger" : stalled ? "warning" : "chrome")
  );
}
