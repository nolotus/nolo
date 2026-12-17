import { basename } from "node:path";
import {
  emitTerminalProgramStatus,
  type TerminalProgramStatusReport,
} from "../client/terminalProgramStatus";
import {
  clearTerminalAttentionProgress,
  emitTerminalAttention,
} from "./terminalNotification";
import { buildWindowTitle, displayWidth, stripAnsi, takeDisplayWidth } from "./tuiAnsi";

// 终端窗口标题栏专用 10 帧盲文旋转动画：相对 ACTIVITY_FRAMES（占盲文上 3 行点位）
// 整体下移 1 行（占下 3 行点位，顶部第 1 行点位留空），使旋转动画在比例 UI 字体
// （如标题栏 Sans-Serif）中与中文/英文标题视觉居中对齐，不再浮在文字上方。每帧宽 1 列。
export const TITLE_SPINNER_FRAMES = [
  "⠖",
  "⠲",
  "⢲",
  "⢰",
  "⣰",
  "⣠",
  "⣄",
  "⣆",
  "⡆",
  "⡖",
] as const;

const TITLE_SPINNER_INTERVAL_MS = 200;
const TITLE_SUFFIX_BLOCKED = " · 需接管 — Nolo";
const TITLE_SUFFIX_ERROR = " · 失败需处理 — Nolo";
const TITLE_SUFFIX_IDLE = " — Nolo";
const TITLE_SUFFIX_WIDTH_BLOCKED = displayWidth(TITLE_SUFFIX_BLOCKED);
const TITLE_SUFFIX_WIDTH_ERROR = displayWidth(TITLE_SUFFIX_ERROR);
const TITLE_SUFFIX_WIDTH_IDLE = displayWidth(TITLE_SUFFIX_IDLE);
const TITLE_WORKING_SUFFIXES = TITLE_SPINNER_FRAMES.map((frame) => ` · ${frame} — Nolo`);
const TITLE_WORKING_SUFFIX_WIDTHS = TITLE_WORKING_SUFFIXES.map((suffix) => displayWidth(suffix));

export interface TuiWindowTitleControllerOptions {
  output: NodeJS.WritableStream;
  env: NodeJS.ProcessEnv;
  getDialogLabel: () => string | undefined;
  getCwd: () => string;
  onRegisterRestore?: (restore: () => void) => void;
  onUnregisterRestore?: (restore: () => void) => void;
}

export interface TuiWindowTitleController {
  syncWindowTitle: () => void;
  reportTerminalStatus: (report: TerminalProgramStatusReport) => void;
  restoreTitle: () => void;
  setBackgroundWorkingReader: (reader: () => boolean) => void;
}

/**
 * Owns terminal window title pushing/restoring (CSI 22;0t / 23;0t),
 * working spinner animation, clipped-label caching, and terminal program
 * status / attention notifications for a single TUI workspace session.
 */
export function createTuiWindowTitleController(
  options: TuiWindowTitleControllerOptions,
): TuiWindowTitleController {
  const { output, env, getDialogLabel, getCwd, onRegisterRestore, onUnregisterRestore } = options;

  let lastSentTitle: string | null = null;
  let terminalStatus: TerminalProgramStatusReport = { state: "idle" };
  let readBackgroundWorking = () => false;
  let lastProtocolReport = "";
  const titleEnabled =
    (output as { isTTY?: boolean }).isTTY === true &&
    !["0", "false"].includes((env.NOLO_TUI_TITLE ?? "").trim().toLowerCase());

  let cachedRawTitleLabel: string | null = null;
  let cachedCleanTitleLabel = "";
  let cachedClippedLabelSource: string | null = null;
  let cachedClippedLabelMaxWidth = -1;
  let cachedClippedLabelPrefix = "";
  let titleFrameIndex = 0;
  let titleAnimTimer: ReturnType<typeof setInterval> | null = null;

  const stopTitleAnimation = () => {
    if (titleAnimTimer !== null) {
      clearInterval(titleAnimTimer);
      titleAnimTimer = null;
    }
  };

  let titleRestored = false;
  const restoreTitle = () => {
    stopTitleAnimation();
    if (titleRestored) return;
    titleRestored = true;
    if (titleEnabled) {
      try {
        output.write("\x1b[23;0t");
      } catch {
        /* output already closed */
      }
    }
    onUnregisterRestore?.(restoreTitle);
  };

  if (titleEnabled) {
    try {
      output.write("\x1b[22;0t");
    } catch {
      /* output already closed */
    }
    onRegisterRestore?.(restoreTitle);
  }

  const syncWindowTitle = () => {
    if (titleRestored) return;
    const backgroundWorking = readBackgroundWorking();
    const protocolReport =
      (terminalStatus.state === "done" || terminalStatus.state === "idle") && backgroundWorking
        ? { state: "working" as const }
        : terminalStatus;
    const protocolKey = `${protocolReport.state}:${protocolReport.kind ?? ""}`;
    if (protocolKey !== lastProtocolReport) {
      lastProtocolReport = protocolKey;
      emitTerminalProgramStatus(output, protocolReport);
    }
    if (!titleEnabled) return;
    const phase = terminalStatus.state;
    const isWorking =
      phase !== "blocked" && phase !== "error" && (phase === "working" || backgroundWorking);
    if (!isWorking) {
      stopTitleAnimation();
      titleFrameIndex = 0;
    } else if (titleAnimTimer === null) {
      titleAnimTimer = setInterval(() => {
        titleFrameIndex = (titleFrameIndex + 1) % TITLE_SPINNER_FRAMES.length;
        syncWindowTitle();
      }, TITLE_SPINNER_INTERVAL_MS);
      titleAnimTimer.unref?.();
    }
    const rawDialogLabel = getDialogLabel()?.trim();
    const rawLabel =
      !rawDialogLabel || rawDialogLabel === "new" ? basename(getCwd()) || "Nolo" : rawDialogLabel;
    if (rawLabel !== cachedRawTitleLabel) {
      cachedRawTitleLabel = rawLabel;
      cachedCleanTitleLabel = stripAnsi(rawLabel).replace(/[\x00-\x1f\x7f-\x9f]+/g, " ");
    }
    const label = cachedCleanTitleLabel;
    let suffix: string;
    let suffixWidth: number;
    if (phase === "blocked") {
      suffix = TITLE_SUFFIX_BLOCKED;
      suffixWidth = TITLE_SUFFIX_WIDTH_BLOCKED;
    } else if (phase === "error") {
      suffix = TITLE_SUFFIX_ERROR;
      suffixWidth = TITLE_SUFFIX_WIDTH_ERROR;
    } else if (isWorking) {
      const frameIdx = titleFrameIndex % TITLE_WORKING_SUFFIXES.length;
      suffix = TITLE_WORKING_SUFFIXES[frameIdx]!;
      suffixWidth = TITLE_WORKING_SUFFIX_WIDTHS[frameIdx]!;
    } else if (label === "Nolo") {
      suffix = "";
      suffixWidth = 0;
    } else {
      suffix = TITLE_SUFFIX_IDLE;
      suffixWidth = TITLE_SUFFIX_WIDTH_IDLE;
    }
    // Reserve the status suffix before clipping untrusted dialog text; cache clipped prefix across spinner ticks.
    const maxLabelWidth = 80 - suffixWidth;
    if (label !== cachedClippedLabelSource || maxLabelWidth !== cachedClippedLabelMaxWidth) {
      cachedClippedLabelSource = label;
      cachedClippedLabelMaxWidth = maxLabelWidth;
      cachedClippedLabelPrefix = takeDisplayWidth(label, maxLabelWidth).prefix;
    }
    const currentTitle = cachedClippedLabelPrefix + suffix;
    if (currentTitle === lastSentTitle) return;
    lastSentTitle = currentTitle;
    try {
      output.write(buildWindowTitle(currentTitle));
    } catch {
      stopTitleAnimation();
    }
  };

  const reportTerminalStatus = (report: TerminalProgramStatusReport) => {
    if (titleRestored) return;
    const wasWaiting = terminalStatus.state === "blocked";
    terminalStatus = report;
    if (report.state === "blocked") {
      emitTerminalAttention({ output, env, reason: "input-required" });
    } else if (wasWaiting) {
      clearTerminalAttentionProgress({ output, env });
    }
    syncWindowTitle();
  };

  syncWindowTitle();
  reportTerminalStatus({ state: "idle" });

  return {
    syncWindowTitle,
    reportTerminalStatus,
    restoreTitle,
    setBackgroundWorkingReader: (reader) => {
      readBackgroundWorking = reader;
    },
  };
}
