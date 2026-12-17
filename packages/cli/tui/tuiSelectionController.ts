import { getCliLocale } from "./i18n";
import {
  getAllTurnEntries,
  resolveHistoryLayoutGeometry,
  type TurnHistory,
} from "./tuiHistory";
import { getTopReservedRows, resolveHistoryViewportHeight } from "./tuiLayout";
import { autoScrollStepForTicks } from "./tuiScrollbar";
import {
  areSelectionPointsEqual,
  hitTestHistory,
  type TuiSelectionState,
} from "./tuiSelection";

export interface TuiSelectionControllerOptions {
  selectionState: TuiSelectionState;
  history: TurnHistory;
  output: NodeJS.WritableStream;
  isPaused: () => boolean;
  getInputLines: () => number;
  getReservedRows: () => number;
  cancelScrollAnimation: () => void;
  onCopyNoticeExpired: () => void;
  getLocale?: () => string;
}

export interface TuiSelectionController {
  stopAutoScroll: () => void;
  startAutoScroll: (direction: "up" | "down", mouseX: number, paintFrame: () => void) => void;
  setLastDragMouseX: (mouseX: number) => void;
  clearSelection: () => void;
  hasNonEmptySelection: () => boolean;
  getSelectionCopyNotice: () => string | null;
  clearSelectionCopyFeedback: () => void;
  showSelectionCopyFeedback: (busyCopy: boolean) => void;
}

const AUTO_SCROLL_INTERVAL_MS = 60;
const COPY_FEEDBACK_DURATION_MS = 2000;

/**
 * Owns mouse-drag edge auto-scroll timers, selection clearing/non-empty checks,
 * and transient copy-confirmation notice timers for a single TUI workspace session.
 */
export function createTuiSelectionController(
  options: TuiSelectionControllerOptions,
): TuiSelectionController {
  const {
    selectionState,
    history,
    output,
    isPaused,
    getInputLines,
    getReservedRows,
    cancelScrollAnimation,
    onCopyNoticeExpired,
    getLocale = getCliLocale,
  } = options;

  let autoScrollTimer: ReturnType<typeof setInterval> | null = null;
  let lastDragMouseX = 1;
  // 边缘拖拽动态加速的 tick 计数：持续按住边缘的 tick 数决定单步行数，
  // 阶梯加速 1 → 3 → 6（封顶），stopAutoScroll（鼠标移开）时重置。
  let autoScrollTicks = 0;
  let autoScrollDirection: "up" | "down" = "up";

  const stopAutoScroll = () => {
    if (autoScrollTimer) {
      clearInterval(autoScrollTimer);
      autoScrollTimer = null;
    }
    autoScrollTicks = 0;
  };

  const clearSelection = () => {
    stopAutoScroll();
    selectionState.dragging = false;
    selectionState.anchor = null;
    selectionState.head = null;
  };

  const hasNonEmptySelection = () =>
    selectionState.anchor !== null &&
    selectionState.head !== null &&
    !areSelectionPointsEqual(selectionState.anchor, selectionState.head);

  let selectionCopyNotice: string | null = null;
  let selectionCopyTimer: ReturnType<typeof setTimeout> | null = null;

  const clearSelectionCopyFeedback = () => {
    if (selectionCopyTimer !== null) {
      clearTimeout(selectionCopyTimer);
      selectionCopyTimer = null;
    }
    selectionCopyNotice = null;
  };

  const showSelectionCopyFeedback = (busyCopy: boolean) => {
    clearSelectionCopyFeedback();
    const isZh = getLocale() === "zh";
    selectionCopyNotice = busyCopy
      ? isZh
        ? "✓ 已复制 · 按 Esc 停止生成"
        : "✓ Copied · Esc to stop generating"
      : isZh
        ? "✓ 已复制"
        : "✓ Copied";
    selectionCopyTimer = setTimeout(() => {
      selectionCopyTimer = null;
      selectionCopyNotice = null;
      onCopyNoticeExpired();
    }, COPY_FEEDBACK_DURATION_MS);
    selectionCopyTimer.unref?.();
  };

  let activePaintFrame: () => void = () => {};
  const startAutoScroll = (direction: "up" | "down", mouseX: number, paintFrame: () => void) => {
    activePaintFrame = paintFrame;
    autoScrollDirection = direction;
    lastDragMouseX = mouseX;
    // 选区边缘自动滚动与滚轮动画互斥：接管 scrollTop 前先停推进器。
    cancelScrollAnimation();
    if (autoScrollTimer) return;
    autoScrollTimer = setInterval(() => {
      if (!selectionState.dragging || !selectionState.anchor || isPaused()) {
        stopAutoScroll();
        return;
      }
      const tty = output as { rows?: number; columns?: number };
      const rows = tty.rows ?? 24;
      const columns = tty.columns ?? 80;
      const reservedRows = getReservedRows();
      const visibleHeight = Math.max(
        1,
        resolveHistoryViewportHeight(
          rows,
          getInputLines(),
          reservedRows,
          getTopReservedRows(output),
        ),
      );
      const { contentWidth, marginLeft } = resolveHistoryLayoutGeometry(columns);
      const step = autoScrollStepForTicks(++autoScrollTicks);

      if (autoScrollDirection === "up") {
        if (history.scrollTop > 0) {
          history.scrollTop = Math.max(0, history.scrollTop - step);
          history.followBottom = false;
        } else {
          stopAutoScroll();
        }
      } else {
        const { totalLines } = getAllTurnEntries(history, contentWidth);
        const maxScroll = Math.max(0, totalLines - visibleHeight);
        if (history.scrollTop < maxScroll) {
          history.scrollTop = Math.min(maxScroll, history.scrollTop + step);
        } else {
          stopAutoScroll();
        }
      }

      const screenRow = autoScrollDirection === "up" ? 0 : visibleHeight - 1;
      const dragCol = Math.max(0, Math.min(contentWidth, lastDragMouseX - 1 - marginLeft));
      const hit = hitTestHistory(
        history,
        screenRow,
        dragCol,
        contentWidth,
        history.scrollTop,
        visibleHeight,
      );
      if (hit) {
        selectionState.head = hit;
      }
      activePaintFrame();
    }, AUTO_SCROLL_INTERVAL_MS);
    autoScrollTimer.unref?.();
  };

  return {
    stopAutoScroll,
    startAutoScroll,
    setLastDragMouseX: (mouseX) => {
      lastDragMouseX = mouseX;
    },
    clearSelection,
    hasNonEmptySelection,
    getSelectionCopyNotice: () => selectionCopyNotice,
    clearSelectionCopyFeedback,
    showSelectionCopyFeedback,
  };
}
