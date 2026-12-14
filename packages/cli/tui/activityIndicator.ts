/**
 * TUI 活动行状态机（docked composer 上方的 "⠋ label · Esc to stop  0:03" 行）。
 *
 * 从 readlineWorkspace.ts 抽出，目的是把「显式活动标签 + 静默看门狗 fallback」
 * 的状态变迁变成可单测的纯逻辑。readlineWorkspace 只负责把它接到
 * fixedInput.repaint、state.agentName 和 activeTurnAbort 上。
 *
 * 两类状态：
 * - explicit label：来自 activityReporter 的具体标签（llm-start 的 "working
 *   locally"、工具调用标签）。非空时优先显示。
 * - fallback：turn 进行中（isTurnActive），但距上次 report 已超过
 *   fallbackDelayMs 且当前没有 explicit label 时自动激活。用来填补「文本流完
 *   模型在憋 tool_call」「tool-result 到下一轮 llm-start 之间」「网络卡顿」
 *   这些静默空窗——此前这些窗口活动行是全黑的，用户会误以为 turn 已结束。
 *
 * 流式输出期间 report(null) 会被每个 chunk 频繁调用，lastActivityAt 始终保持
 * 新鲜，fallback 不会触发（chunk 间隔 < fallbackDelayMs），因此不会和滚动的
 * 文本重复指示。
 */

import {
  formatCompactClock,
  PROC_LINGER_FAILURE_MS,
  PROC_LINGER_SUCCESS_MS,
  type RunZoneLayout,
  type RunZoneProc,
} from "./runZoneLines";
import { resolveCliColorEnabled } from "../client/terminalStyles";
import type { AgentRunSnapshot } from "../client/agentRunSnapshot";
import { createRunDock, type RunDock } from "./runDock";
import { getProcessRegistry, type ProcessRegistry } from "../../agent-runtime/processRegistry";
import { getCliLocale, t } from "./i18n";
import { fitAnsiLine, visibleWidth } from "./tuiAnsi";
import { resolveHistoryLayoutGeometry } from "./tuiLayout";
import { themeText } from "./theme";

// Braille spinner：10 帧一轮。10 帧在 narrow / wide 两种宽度约定下都被
// displayWidth / visibleWidth 判定为 1 列（帧间宽度稳定），因此不改变活动行的
// 宽度预算与重绘几何。
//
// 80ms/帧（一轮 0.8s）：与前台 turn 的 Spinner（client/agentRunSpinner.ts）
// 同节奏，两条指示器观感一致。曾经的 150ms（一轮 1.5s）在 subagent 运行区
// 看起来像卡住不动（owner 反馈 2026-11-17）。
export const ACTIVITY_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
export const ACTIVITY_FRAME_INTERVAL_MS = 80;
/** 无可见输出超过此时长（且 turn 仍活跃）时，补一行 working fallback。 */
export const ACTIVITY_FALLBACK_DELAY_MS = 1200;

function isThinkingLabel(label: string): boolean {
  return /^(Thinking|思考中)[：:…]/i.test(label) || label === "Thinking" || label === "思考中";
}

function isRetryLabel(label: string): boolean {
  return /^(自动重试|服务器紧张|上游流中断|Retry|Retrying)/i.test(label);
}

function isSamePhase(prev: string, next: string): boolean {
  if (prev === next) return true;
  if (isThinkingLabel(prev) && isThinkingLabel(next)) return true;
  if (isRetryLabel(prev) && isRetryLabel(next)) return true;
  return false;
}

/**
 * 渲染层归一化：把上游 runtime 传入的英文活动词（如 `<agent> -> working locally`、
 * `working`、`thinking...`）转为符合当前 `getCliLocale()` 的干净短词，消除中英混杂。
 * 不改动 `getView()` 原始值，也不匹配 `Run inspect -> working directory` 等带后缀路径标签。
 */
function normalizeActivityLabel(rawLabel: string): string {
  const trimmed = rawLabel.trim();
  if (
    /^(?:.+?\s*->\s*)?working(?:\s+locally)?$/i.test(trimmed) ||
    /^thinking(?:\.\.\.|…)?$/i.test(trimmed)
  ) {
    return t("activityThinking");
  }
  const thinkingPreview = trimmed.match(/^thinking:\s*(.+)$/i);
  if (thinkingPreview && getCliLocale() === "zh") {
    return t("thinkingActivePreview", thinkingPreview[1]!);
  }
  return rawLabel;
}

export type ActivityIndicatorView = {
  frame: string;
  label: string;
  elapsedSec: number;
};

/**
 * The panel renders the same snapshot the transcript cards do — one parser,
 * one shape, so the two surfaces cannot disagree about a run's state.
 */
export type AgentRunStatusSnapshot = AgentRunSnapshot;

export type ActivityIndicatorDeps = {
  /** turn 是否进行中（readlineWorkspace 用 () => activeTurnAbort !== null）。 */
  isTurnActive: () => boolean;
  /** fallback 行文案，readlineWorkspace 用 () => `${state.agentName} -> working`。 */
  fallbackLabel: () => string;
  /** 停止中文案，readlineWorkspace 用 () => t("turnStopping")。 */
  stoppingLabel: () => string;
  /** 重绘 composer（含光标隐藏/显示与 isPaused 守卫），由调用方提供。 */
  onRepaint: () => void;
  now?: () => number;
  frameIntervalMs?: number;
  fallbackDelayMs?: number;
  setIntervalFn?: (cb: () => void, ms: number) => unknown;
  clearIntervalFn?: (handle: unknown) => void;
  /** 注入停靠区（测试用）；默认自建一个，共用同一套 now/timer 依赖。 */
  runDock?: RunDock;
  /** Optional isolated registry for rendering tests. */
  processRegistry?: ProcessRegistry;
};

export type ActivityIndicator = {
  /** 外部活动上报：非空 = 具体标签；null = 标签清空（文本/工具输出正在流动）。 */
  report(label: string | null): void;
  /** 合并一条后台 run 快照到停靠区（按 runId，多 run 并存）。 */
  updateAgentRun(snapshot: AgentRunStatusSnapshot): void;
  /** 清空停靠区的全部 run。 */
  clearAgentRun(): void;
  /** 停靠区里的全部 run，活跃在前。 */
  getAgentRuns(): AgentRunStatusSnapshot[];
  /** 固定运行区此刻逐行可见的 runId（行预算 + `+N` 折叠后的真实结果）。 */
  getVisibleRunIds(): ReadonlySet<string>;
  /** 当前应渲染的活动行数据；explicit 优先，其次 fallback，都没有返回 null。 */
  getView(): ActivityIndicatorView | null;
  /** Activity line; legacy callers may include detailed tasks. Workspace splits composer activity and screen-top tasks. */
  getActivityLines(colorEnabled?: boolean, layout?: RunZoneLayout, includeTasks?: boolean): string[] | null;
  getTaskLines(colorEnabled?: boolean, layout?: RunZoneLayout): string[];
  /** Composer activity only; background runs/processes are projected by getTaskLines. */
  getBackgroundLines(colorEnabled?: boolean, layout?: RunZoneLayout): string[] | null;
  /** Esc 即时反馈：把活动行切到「停止中」文案，frame 冻结不再动。 */
  markStopping(): void;
  /** 是否已处于停止中状态（第二次 Esc 判定用）。 */
  isStopping(): boolean;
  /**
   * turn 结束时调用：清 timer 与活动行状态。
   *
   * 刻意不碰 run 停靠区——后台 run 活得比 turn 长，turn 结束恰恰是用户最需要
   * 看到它们状态的时候。停靠区靠自己的 linger/stale 规则收尾。
   */
  stop(): void;
  /** 会话结束时调用：停掉停靠区的 timer 并清空。 */
  dispose(): void;
};

export function createActivityIndicator(
  deps: ActivityIndicatorDeps,
): ActivityIndicator {
  const now = deps.now ?? (() => Date.now());
  const frameIntervalMs = deps.frameIntervalMs ?? ACTIVITY_FRAME_INTERVAL_MS;
  const fallbackDelayMs = deps.fallbackDelayMs ?? ACTIVITY_FALLBACK_DELAY_MS;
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

  let disposed = false;
  const repaint = () => { if (!disposed) deps.onRepaint(); };
  let explicitLabel: string | null = null;
  let explicitStartedAt = 0;
  let fallbackActive = false;
  let fallbackStartedAt = 0;
  let lastActivityAt = 0;
  let frameIndex = 0;
  let timer: unknown = null;
  // 停止中：用户按了 Esc，链路正在 unwind。冻结 frame、显示停止中文案，
  // 第二次 Esc 据此判定强制停止。stop() 必须清掉它，否则下一轮 turn 一开始
  // 就显示"停止中"。
  let stopping = false;

  const elapsedSecFrom = (startedAt: number) =>
    startedAt > 0 ? Math.max(0, Math.floor((now() - startedAt) / 1000)) : 0;

  const tick = () => {
    // 停止中：冻结 frame，只重绘（让停止中文案持续显示但不闪动）。
    // 不推进看门狗，因为用户已发起停止，无需再补 working fallback。
    if (stopping) {
      repaint();
      return;
    }
    frameIndex += 1;
    // 看门狗：turn 活跃、无 explicit label、距上次 report 超过阈值 → 激活 fallback。
    // lastActivityAt > 0 只是防御性守卫（真实环境 Date.now() 恒 > 0）。
    if (
      explicitLabel === null &&
      !fallbackActive &&
      deps.isTurnActive() &&
      lastActivityAt > 0 &&
      now() - lastActivityAt >= fallbackDelayMs
    ) {
      fallbackActive = true;
      fallbackStartedAt = lastActivityAt;
    }
    repaint();
  };

  const ensureTimer = () => {
    if (disposed) return;
    if (timer === null) {
      timer = setIntervalFn(tick, frameIntervalMs);
    }
  };

  const report = (label: string | null) => {
    if (disposed) return;
    lastActivityAt = now();
    if (label !== null) {
      if (explicitLabel === null || !isSamePhase(explicitLabel, label)) {
        explicitStartedAt = lastActivityAt;
      }
      explicitLabel = label;
      fallbackActive = false;
      fallbackStartedAt = 0;
    } else {
      explicitLabel = null;
      explicitStartedAt = 0;
      fallbackActive = false;
      fallbackStartedAt = 0;
    }
    // timer 贯穿整个 turn（直到 stop()），看门狗靠它探测静默空窗。
    ensureTimer();
    // 立即重绘一次，让标签的出现/消失不必等下一个 150ms 帧。
    repaint();
  };

  const markStopping = () => {
    stopping = true;
    // 不改 frameIndex：冻结在当前帧，让活动行不闪。
    // 不清 explicitLabel/fallbackActive：它们在 stop() 时统一清。
    // 立即重绘一帧让停止中文案显示出来，不必等下一个 150ms tick。
    repaint();
  };

  const isStopping = () => stopping;

  const getView = (): ActivityIndicatorView | null => {
    // turn 结束后 stop() 前的收尾窗口：不渲染残留活动行（abort 会跳过 finish 的 report(null)）。
    if (!deps.isTurnActive()) return null;
    const frame = ACTIVITY_FRAMES[frameIndex % ACTIVITY_FRAMES.length]!;
    // 停止中：固定文案优先于 explicit/fallback，让用户立刻看到反馈。
    if (stopping) {
      return {
        frame,
        label: deps.stoppingLabel(),
        elapsedSec: 0,
      };
    }
    if (explicitLabel !== null) {
      return {
        frame,
        label: explicitLabel,
        elapsedSec: elapsedSecFrom(explicitStartedAt),
      };
    }
    if (fallbackActive) {
      return {
        frame,
        label: deps.fallbackLabel(),
        elapsedSec: elapsedSecFrom(fallbackStartedAt),
      };
    }
    return null;
  };

  const processRegistry = deps.processRegistry ?? getProcessRegistry();
  // 停靠区自带 timer，和上面那个 turn-scoped 的 frame timer 各转各的：
  // 活动行只在 turn 内有意义，后台 run 跨 turn 存在。
  const runDock =
    deps.runDock ??
    createRunDock({
      onRepaint: repaint,
      now,
      setIntervalFn,
      clearIntervalFn,
      // 后台进程与子 agent 运行排在同一块面板里。数据源仍是 processRegistry
      // 的 listBackground()（transient 前台 grace 包络不算后台），这里只把
      // 渲染需要的四个字段投影过去，registry 记录本身不进 UI 层。
      listProcs: (): RunZoneProc[] => {
        const nowMs = now();
        return processRegistry
          .listBackground()
          .filter((proc) => {
            if (proc.status === "running") return true;
            // 残留窗口：成功留 3s、失败留 10s。退出时刻用 registry 记的
            // endedAt 为准；旧记录再用 durationMs 或 startedAt 兜底。
            const endedAt = proc.endedAt ?? proc.startedAt + (proc.resultCapsule?.durationMs ?? 0);
            const failed = proc.status === "stopped" || proc.status === "failed" || (proc.exitCode ?? 0) !== 0;
            const window = failed ? PROC_LINGER_FAILURE_MS : PROC_LINGER_SUCCESS_MS;
            return nowMs - endedAt <= window;
          })
          .map((proc) => ({
            pid: proc.pid,
            label: proc.label,
            command: proc.command,
            startedAt: proc.startedAt,
            status: proc.status === "stopped" ? "killed" : proc.status,
            exitCode: proc.exitCode,
            durationMs: proc.resultCapsule?.durationMs ?? (proc.endedAt !== undefined ? proc.endedAt - proc.startedAt : undefined),
          }));
      },
    });

  const unsubscribeBackground = processRegistry.onBackgroundChange(repaint);

  const updateAgentRun = (snapshot: AgentRunStatusSnapshot) => {
    runDock.update(snapshot);
  };

  const clearAgentRun = () => {
    runDock.clear();
  };

  const getAgentRuns = () => runDock.getRuns();

  const getActivityLines = (
    colorEnabled = resolveCliColorEnabled(),
    layout?: RunZoneLayout,
    includeTasks = true,
  ): string[] | null => {
    const lines: string[] = [];
    const rawView = getView();
    const hLayout =
      typeof layout?.columns === "number" && Number.isFinite(layout.columns) && layout.columns > 0
        ? resolveHistoryLayoutGeometry(layout.columns)
        : null;
    const leftPad = hLayout && hLayout.marginLeft > 0 ? " ".repeat(hLayout.marginLeft) : "";
    const contentWidth = hLayout?.contentWidth;

    if (rawView && stopping) {
      // 停止中只显示停止文案本身：它已经告诉用户「再按一次 Esc 强制停止」，
      // 再拼 `· Esc 停止回复  0:00` 就是两句互相矛盾的提示。
      let stopLabel = rawView.label;
      if (contentWidth !== undefined) {
        const prefixWidth = visibleWidth(`${rawView.frame} `);
        const roomForLabel = Math.max(1, contentWidth - prefixWidth);
        if (visibleWidth(stopLabel) > roomForLabel) {
          stopLabel = fitAnsiLine(stopLabel, roomForLabel);
        }
      }
      const lineBody = colorEnabled
        ? `${themeText(rawView.frame, "accent")} ${themeText(stopLabel, "muted")}`
        : `${rawView.frame} ${stopLabel}`;
      lines.push(
        `${leftPad}${contentWidth !== undefined && visibleWidth(lineBody) > contentWidth ? fitAnsiLine(lineBody, contentWidth) : lineBody}`,
      );
    } else if (rawView) {
      let label = normalizeActivityLabel(rawView.label);
      const clockStr = formatCompactClock(Math.max(0, rawView.elapsedSec) * 1000);
      const stopHint = t("stopHint");
      let showStopHint = true;

      if (contentWidth !== undefined) {
        const framePrefixWidth = visibleWidth(`${rawView.frame} `);
        const clockSuffixWidth = visibleWidth(`  ${clockStr}`);
        const stopSuffixWidth = visibleWidth(` · ${stopHint}`);
        const fullWidth =
          framePrefixWidth + visibleWidth(label) + stopSuffixWidth + clockSuffixWidth;
        if (fullWidth > contentWidth) {
          const roomWithStop =
            contentWidth - framePrefixWidth - stopSuffixWidth - clockSuffixWidth;
          // 窄屏优先保状态词与尾部计时；仅当停止提示不会把状态词挤到过短时才保留停止提示。
          if (roomWithStop >= Math.min(visibleWidth(label), 12)) {
            if (visibleWidth(label) > roomWithStop) {
              label = fitAnsiLine(label, Math.max(1, roomWithStop));
            }
          } else {
            showStopHint = false;
            const roomWithoutStop = contentWidth - framePrefixWidth - clockSuffixWidth;
            if (roomWithoutStop > 0 && visibleWidth(label) > roomWithoutStop) {
              label = fitAnsiLine(label, Math.max(1, roomWithoutStop));
            }
          }
        }
      }

      const lineBody = !colorEnabled
        ? `${rawView.frame} ${label}${showStopHint ? ` · ${stopHint}` : ""}  ${clockStr}`
        : themeText(rawView.frame, "accent") +
          " " +
          themeText(label, "muted") +
          (showStopHint ? themeText(` · ${stopHint}`, "chrome") : "") +
          themeText(`  ${clockStr}`, "chrome");
      lines.push(
        `${leftPad}${contentWidth !== undefined && visibleWidth(lineBody) > contentWidth ? fitAnsiLine(lineBody, contentWidth) : lineBody}`,
      );
    }

    // Legacy callers can request a combined panel; workspace uses getTaskLines at screen top.
    if (includeTasks) lines.push(...runDock.getLines(colorEnabled, layout));

    return lines.length > 0 ? lines : null;
  };

  const stop = () => {
    if (timer !== null) {
      clearIntervalFn(timer);
      timer = null;
    }
    explicitLabel = null;
    explicitStartedAt = 0;
    fallbackActive = false;
    fallbackStartedAt = 0;
    lastActivityAt = 0;
    stopping = false;
    // runDock 不清：后台 run 不随 turn 结束而结束。
  };

  return {
    report,
    updateAgentRun,
    clearAgentRun,
    getAgentRuns,
    /** 固定运行区此刻逐行可见的 runId（见 runDock.visibleRunIds）。 */
    getVisibleRunIds: (): ReadonlySet<string> => runDock.visibleRunIds(),
    getView,
    getActivityLines,
    // Only the parent turn stays by the composer; background work lives in the top dock.
    getBackgroundLines: (colorEnabled = resolveCliColorEnabled(), layout?: RunZoneLayout) =>
      getActivityLines(colorEnabled, layout, false),
    getTaskLines: (colorEnabled = resolveCliColorEnabled(), layout?: RunZoneLayout) => runDock.getLines(colorEnabled, layout),
    markStopping,
    isStopping,
    stop,
    dispose() {
      disposed = true;
      unsubscribeBackground();
      stop();
      runDock.dispose();
    },
  };
}
