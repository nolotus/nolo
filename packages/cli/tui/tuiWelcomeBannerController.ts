import { renderWelcome } from "./sessionRender";
import { padOrTruncateToWidth } from "./tuiAnsi";
import { resolveHistoryLayoutGeometry } from "./tuiHistory";
import { getTopReservedRows, resolveSurfacePaintWidth } from "./tuiLayout";

// Welcome logo sweep animation timing: the static first frame prints
// synchronously before composer mount, then the sweep timer replays frames
// through repaintBanner (~0.6s total).
export const WELCOME_ANIM_MAX_FRAME = 8;
export const WELCOME_ANIM_INTERVAL_MS = 70;

export interface TuiWelcomeBannerControllerOptions {
  output: NodeJS.WritableStream;
  getState: () => Parameters<typeof renderWelcome>[0];
  getPinnedAgentNotice: () => string | null;
  getInitialBannerLineCount: () => number;
  isFixedInputActive: () => boolean;
  isFixedInputPaused: () => boolean;
  getInputLines: () => number;
  repaintFixedInput: () => void;
  isKeyboardClaimed: () => boolean;
  getReservedRows: () => number;
  shouldStopAnimation: () => boolean;
}

export interface TuiWelcomeBannerController {
  repaintBanner: (frame?: number, maxFrames?: number, underDialog?: boolean) => void;
  startSweepAnimation: () => void;
}

/**
 * Owns wrap-safe, BSU/ESU-wrapped welcome banner repaints (resize, update
 * arrival, dialog underlay) and the startup sweep animation timer for a single
 * TUI workspace session.
 */
export function createTuiWelcomeBannerController(
  options: TuiWelcomeBannerControllerOptions,
): TuiWelcomeBannerController {
  const {
    output,
    getState,
    getPinnedAgentNotice,
    getInitialBannerLineCount,
    isFixedInputActive,
    isFixedInputPaused,
    getInputLines,
    repaintFixedInput,
    isKeyboardClaimed,
    getReservedRows,
    shouldStopAnimation,
  } = options;

  let repaintingBanner = false;

  const repaintBanner = (frame = 0, maxFrames = 0, underDialog = false) => {
    if (repaintingBanner) return;
    if (!(output as { isTTY?: boolean }).isTTY) return;
    // modal / dialog 拥有屏幕（如 /help、confirm）时不重绘，否则会擦掉弹层。
    if (!underDialog && isFixedInputPaused()) return;
    if (!underDialog && isKeyboardClaimed()) return;
    repaintingBanner = true;
    try {
      // Establish the new top reservation before positioning a resized welcome page.
      if (isFixedInputActive() && getTopReservedRows(output) > 0) repaintFixedInput();
      const currentColumns = (output as { columns?: number }).columns ?? 80;
      const currentRows = (output as { rows?: number }).rows ?? 24;
      const { contentWidth: bannerContentWidth, marginLeft: bannerMarginLeft } =
        resolveHistoryLayoutGeometry(currentColumns);
      const welcome = renderWelcome(getState(), frame, maxFrames, bannerContentWidth);
      const lines = (welcome + (getPinnedAgentNotice() ?? "")).split("\n");
      const bannerLeftPad = bannerMarginLeft > 0 ? " ".repeat(bannerMarginLeft) : "";
      const bannerPaintWidth = Math.max(1, resolveSurfacePaintWidth(currentColumns));
      const safeLines = lines.map(
        (line) => `${padOrTruncateToWidth(`${bannerLeftPad}${line}`, bannerPaintWidth)}\x1b[K`,
      );
      const topRows = getTopReservedRows(output);
      const historyBottom = Math.max(
        topRows,
        currentRows - getInputLines() - getReservedRows(),
      );
      const clearLines = Math.min(
        Math.max(getInitialBannerLineCount(), safeLines.length),
        historyBottom - topRows,
      );
      output.write("\x1b[?2026h\x1b[?25l");
      try {
        let frameBuf = "";
        for (let i = 0; i < clearLines; i++) frameBuf += `\x1b[${i + 1 + topRows};1H\x1b[2K`;
        safeLines.slice(0, clearLines).forEach((line, i) => {
          frameBuf += `\x1b[${i + 1 + topRows};1H${line}`;
        });
        output.write(frameBuf);
        if (isFixedInputActive()) {
          repaintFixedInput();
          const composerStartRow = Math.max(1, currentRows - getInputLines() + 1);
          if (composerStartRow > clearLines + 1) {
            let stale = "\x1b7";
            for (
              let i = topRows + clearLines;
              i < composerStartRow - 1 - getReservedRows();
              i += 1
            ) {
              stale += `\x1b[${i + 1};1H\x1b[2K`;
            }
            output.write(`${stale}\x1b8`);
          }
        }
      } finally {
        output.write("\x1b[?25h\x1b[?2026l");
      }
    } finally {
      repaintingBanner = false;
    }
  };

  const startSweepAnimation = () => {
    let animFrame = 0;
    const animTimer = setInterval(() => {
      animFrame += 1;
      if (shouldStopAnimation() || animFrame >= WELCOME_ANIM_MAX_FRAME) {
        clearInterval(animTimer);
        return;
      }
      repaintBanner(animFrame, WELCOME_ANIM_MAX_FRAME);
    }, WELCOME_ANIM_INTERVAL_MS);
    animTimer.unref?.();
  };

  return {
    repaintBanner,
    startSweepAnimation,
  };
}
