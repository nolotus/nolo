import { getTopReservedRows, setTopReservedRows, resolveTopTaskEntryBudget } from "./tuiLayout";
/**
 * TUI 固定输入区（docked composer）与 raw input 解码。
 *
 * 从 readlineWorkspace.ts 抽出。createFixedInput 负责底部输入栏的渲染、
 * 滚动区域、鼠标上报；splitRawInput/createRawInputDecoder 负责把终端 raw
 * mode 字节流切成语义 token（按键、粘贴块、CSI 序列）。
 *
 * 依赖：
 * - ./tuiAnsi：displayWidth / fitAnsiLine / wrapTextToLines
 * - ../client/terminalStyles：dimCliText / resolveCliColorEnabled
 * - ./theme：themeColorSequence
 * - ./i18n：t
 * - ./sessionInput：completeSlashCommand
 * - ./session：PASTE_TOKEN_PREFIX
 */
import {
  COLLAPSED_PASTE_PLACEHOLDER_RE,
  shouldCollapsePaste,
} from "core/collapsedPaste";
import { boxGlyphs, displayWidth, fitAnsiLine, resolveBoxCharset, stripAnsi, visibleWidth, wrapTextToLines } from "./tuiAnsi";
import { parseColorSchemeReport, parseOsc11Background, type DetectedTerminalBackground } from "./detectBackground";
import { consumeSgrMouseSequence } from "./tuiMouse";
import { dimCliText, resolveCliColorEnabled } from "../client/terminalStyles";
import { type TuiBrightness, themeColorSequence, themeText } from "./theme";
import { getCliLocale, t } from "./i18n";
import {
  getCompletionMenuSelection,
  resolveComposerCompletionMenu,
} from "./sessionInput";
import { isShellPassthroughInput } from "./sessionDispatch";
import { PASTE_TOKEN_PREFIX } from "./session";
import { resetHistoryFrameDiffCache } from "./tuiHistory";
import { resolveSurfacePaintWidth, resolveHistoryLayoutGeometry } from "./tuiLayout";

function normalizePasteNewlines(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

/**
 * Alternate-screen (DECSET 1049) bookkeeping, keyed per output stream.
 *
 * The TUI renders on the *main* screen by default, which shares scrollback
 * with the shell: a wheel scroll moves the terminal's own scrollback while
 * the TUI keeps its own `scrollTop`, and the next 150ms repaint lands in a
 * shifted viewport. Entering the alternate screen gives the TUI a private
 * buffer so the two scroll states can no longer desync.
 *
 * Idempotency matters because every exit path (disable(), SIGINT, SIGTERM,
 * SIGHUP, process exit, uncaughtException, unhandledRejection) writes the
 * leave sequence, and several can fire for one shutdown (e.g. SIGINT then
 * exit). The map records whether each output is currently *on* the
 * alternate screen so the enter/leave sequences are each written at most
 * once per output. Non-TTY outputs (pipes, redirects, tests) are skipped
 * entirely — entering/leaving an alternate screen there is a no-op.
 */
const altScreenOn = new WeakMap<NodeJS.WritableStream, boolean>();
const altScreenInvalidators = new WeakMap<object, Set<() => void>>();
const barCursorActive = new WeakSet<NodeJS.WritableStream>();
const colorSchemeNotifyActive = new WeakSet<NodeJS.WritableStream>();

function notifyAltScreenInvalidators(output: object) {
  const set = altScreenInvalidators.get(output);
  if (set) {
    for (const fn of set) {
      fn();
    }
  }
}

function outputIsTty(output: NodeJS.WritableStream): boolean {
  return Boolean((output as { isTTY?: boolean }).isTTY);
}

/**
 * Enter the alternate screen on `output` (idempotent). Returns true iff a
 * sequence was actually written, so callers can pair it with a redraw.
 */
export function enterAltScreen(output: NodeJS.WritableStream): boolean {
  if (!outputIsTty(output)) return false;
  if (altScreenOn.get(output)) return false;
  altScreenOn.set(output, true);
  resetHistoryFrameDiffCache(output);
  notifyAltScreenInvalidators(output);
  output.write("\x1b[?1049h");
  return true;
}

/**
 * Leave the alternate screen on `output` (idempotent). Safe to call from
 * disable(), signal handlers, and process.exit — repeats are no-ops once
 * the output has already returned to the main screen.
 */
export function leaveAltScreen(output: NodeJS.WritableStream): boolean {
  if (!outputIsTty(output)) return false;
  if (barCursorActive.has(output)) {
    barCursorActive.delete(output);
    output.write("\x1b[0 q");
  }
  if (colorSchemeNotifyActive.has(output)) {
    colorSchemeNotifyActive.delete(output);
    output.write("\x1b[?2031l");
  }
  if (!altScreenOn.get(output)) return false;
  altScreenOn.set(output, false);
  resetHistoryFrameDiffCache(output);
  notifyAltScreenInvalidators(output);
  output.write("\x1b[?1049l");
  return true;
}

/** True iff `output` is currently on the alternate screen (mainly for tests). */
export function isAltScreenOn(output: NodeJS.WritableStream): boolean {
  return Boolean(altScreenOn.get(output));
}

/** Soft-highlight collapsed paste chips and image paths so they read as chips, not typed text. */
function styleCollapsedPastePlaceholders(
  text: string,
  colorEnabled: boolean,
): string {
  if (!colorEnabled) return text;
  let result = text;
  if (result.includes("[paste #")) {
    COLLAPSED_PASTE_PLACEHOLDER_RE.lastIndex = 0;
    result = result.replace(COLLAPSED_PASTE_PLACEHOLDER_RE, (match) =>
      themeText(match, "accent", true),
    );
  }
  // Soft highlight image path tokens (e.g. .png, .jpg, .webp) in composer without shifting column width
  result = result.replace(
    /(?:^|\s)(["']?(?:~|\/|[a-zA-Z]:|\.\.?[\\/])[^\s"']+\.(?:png|jpg|jpeg|gif|webp)["']?)/gi,
    (match, p1) => {
      const prefix = match.slice(0, match.indexOf(p1));
      return `${prefix}${themeText(p1, "accent", true)}`;
    },
  );
  return result;
}

export type FixedInputController = {
  active: boolean;
  init(): void;
  /**
   * Enter the mid-turn phase after the user submits a line.
   *
   * `submittedText` is accepted for call-site clarity but intentionally not
   * rendered here — the transcript history owns the submitted user turn. The
   * docked composer stays visible with an empty draft so the bottom chrome
   * does not flash away during the agent turn.
   */
  enterOutputMode(submittedText: string): void;
  exitOutputMode(buffer: string, cursorPos?: number): void;
  repaint(buffer: string, cursorPos?: number, force?: boolean): void;
  pause(): void;
  resumeFromSubprocess(): void;
  resumeFromDialog(): void;
  disable(): void;
  /**
   * True after disable(): the controller no longer owns the terminal and every
   * write-heavy entry point (repaint / exitOutputMode / alt-screen / init /
   * resume) is a no-op. disable() is terminal and one-way on purpose — the
   * session teardown has already handed the screen back to the shell.
   */
  isDisabled(): boolean;
  getInputLines(): number;
  /** True while a picker/confirm dialog or subprocess owns the screen. */
  isPaused(): boolean;
  /**
   * Toggle terminal mouse reporting. Off = the terminal handles drag-select
   * natively (copy works without Shift) but the wheel no longer scrolls the
   * transcript; keyboard scrolling stays available.
   */
  setMouseEnabled(enabled: boolean): void;
  isMouseEnabled(): boolean;
  /**
   * Toggle the terminal alternate-screen buffer (DECSET 1049).
   *
   * On  = enter the private screen so the TUI's own scroll state is isolated
   *        from the shell's scrollback (wheel no longer desyncs the viewport).
   * Off = leave the alternate screen, restoring the shell's prior content.
   *
   * Both directions are idempotent (guarded per-output) so repeated disable()
   * calls and process-exit/signal handlers never write the sequence twice.
   */
  setAltScreenEnabled(enabled: boolean): void;
};

export function createNoopFixedInput(): FixedInputController {
  return {
    active: false,
    init() {},
    enterOutputMode() {},
    exitOutputMode() {},
    repaint() {},
    pause() {},
    resumeFromSubprocess() {},
    resumeFromDialog() {},
    disable() {},
    isDisabled: () => true,
    getInputLines: () => 1,
    isPaused: () => false,
    setMouseEnabled() {},
    isMouseEnabled: () => true,
    setAltScreenEnabled() {},
  };
}

type FixedInputConfig = {
  getTaskLines?: (layout: { columns: number; rows: number; maxEntries: number }) => string[];
  getReservedRows?: () => number;
  getStatusLine: (maxWidth?: number) => string;
  /** Optional title line rendered above the status line. */
  getTitleLine?: () => string | null;
  /** turn 进行中的活动行；无活动时返回 null。 */
  getActivityLine?: () => string | null;
  /** 可选多行活动面板（如子 Agent 执行状态与日志行）。优先于 getActivityLine。 */
  getActivityLines?: (layout?: { columns: number; rows: number }) => string[] | string | null;
  /**
   * Optional extra lines rendered above the composer (below the status line),
   * e.g. a preview of queued follow-up messages. Each entry is one line.
   */
  getQueueLines?: () => string[];
  /**
   * 附件条：Ctrl+V 贴图成功后显示在输入提示行上方的一行（如
   * `📎 clip-xxx.png (12 KB)`）。内容由调用方拼装，composer 只负责布局与
   * 超宽截断（fitAnsiLine），保证不破坏光标定位。返回 null 时隐藏该行，
   * 高度变化走既有 scroll-region 路径（同活动行先例）。
   */
  getAttachmentLine?: () => string | null;
  /**
   * Composer 高度变化时通知外部，让 readlineWorkspace 触发一次历史重绘。
   * 活动行首次出现时 composer 从 3 行变 4 行，repaintAt 据此 setScrollRegion
   * 收缩历史可视区，但历史是按旧 inputLines 画的、最底行被盖住；这个回调
   * 让外部在 scrollRegion 改变后补一次 renderHistory。在 setScrollRegion
   * 之后调用，避免回调里又读旧 region。
   */
  onInputLinesChange?: (lines: number) => void;
  /**
   * 当前 working directory（来自 TuiState.cwd）。用于 `/cd <部分路径>` 的
   * 目录候选渲染；缺省时仅显示命令名补全候选。
   */
  getCwd?: () => string | undefined;
  /**
   * Enable terminal-pushed color-scheme notifications (DECSET 2031) while the
   * composer owns the terminal, resetting cleanly on pause / disable / exit.
   */
  autoThemeNotifications?: boolean;
};

export function createFixedInput(
  output: NodeJS.WritableStream,
  config: FixedInputConfig,
): FixedInputController {
  const isTTY = (output as { isTTY?: boolean }).isTTY;
  if (!isTTY) return createNoopFixedInput();
  const getRows = () => (output as { rows?: number }).rows ?? 24;
  const getColumns = () => (output as { columns?: number }).columns ?? 80;
  let inputLines = 1;
  let paused = false;
  // disable() 之后本控制器不再拥有终端：会话收尾已经把自动换行/鼠标/滚动区
  // 交还给 shell 并离开备用屏，此时迟到的异步续体（一个 turn 在 /exit 或
  // stdin 关闭之后才结算）若继续 repaint / exitOutputMode，就会把 DECSTBM 与
  // CUP 写进已经不属于自己的屏幕，弄坏用户的 shell。所有写入统一在这里闸掉。
  let disabled = false;

  const write = (seq: string) => {
    if (disabled) return;
    output.write(seq);
  };

  let lastScrollBottom = -1;
  let lastScrollTop = -1;
  let lastTaskText = "";
  const setScrollRegion = (lines: number, force = false) => {
    const bottom = Math.max(1, getRows() - lines - (config.getReservedRows?.() ?? 0));
    const top = Math.min(bottom, getTopReservedRows(output) + 1);
    if (force || lastScrollBottom !== bottom || lastScrollTop !== top) {
      write(`\x1b[${top};${bottom}r`);
      lastScrollTop = top;
      lastScrollBottom = bottom;
    }
  };
  const saveCursor = () => write("\x1b7");
  const resetScrollRegion = () => {
    lastScrollBottom = -1;
    write("\x1b[r");
  };

  // Wheel & drag reporting: SGR format (1006) + normal tracking / drag (1002).
  // Without these the terminal never delivers wheel or drag events, so the
  // transcript could not be scrolled or drag-selected by mouse.
  let mouseEnabled = true;
  const enableMouse = () => {
    if (mouseEnabled) write("\x1b[?1006h\x1b[?1002h");
  };
  const disableMouse = () => write("\x1b[?1002l\x1b[?1006l");

  let lastRenderedText: string | null = null;
  let lastStartRow = -1;
  let lastCursorRow = -1;
  let lastCursorCol = -1;
  const invalidateComposerCache = () => {
    lastScrollBottom = -1;
    lastTaskText = "\0";
    lastRenderedText = null;
    lastStartRow = -1;
    lastCursorRow = -1;
    lastCursorCol = -1;
  };

  let invalidatorSet = altScreenInvalidators.get(output);
  if (!invalidatorSet) {
    invalidatorSet = new Set();
    altScreenInvalidators.set(output, invalidatorSet);
  }
  invalidatorSet.add(invalidateComposerCache);

  /**
   * Minimal line-style composer:
   * ──────────────────────── rule
   * ❯ Type a message...
   *   ~/path · ⑂ branch                 ✦ model
   * No background wash, no side borders, status line anchors the bottom edge.
   */
  const renderInputArea = (
    buffer: string,
    cursorPos?: number,
  ): { text: string; lines: number; cursorCol: number; cursorRow: number } => {
    const colorEnabled = resolveCliColorEnabled();
    const cols = Math.max(1, getColumns());
    const rows = Math.max(1, getRows());

    const cwd = config.getCwd?.();
    const completionMenu = resolveComposerCompletionMenu(buffer, cursorPos, cwd);
    const completions = completionMenu?.candidates ?? [];
    const paintWidth = Math.max(1, resolveSurfacePaintWidth(cols));
    const {
      contentWidth: bandContentWidth,
      marginLeft,
    } = resolveHistoryLayoutGeometry(cols);
    const leftPad = marginLeft > 0 ? " ".repeat(marginLeft) : "";
    const bandLineBudget = Math.max(1, marginLeft + bandContentWidth);
    const bodySections: string[] = [];

    // Activity line(s) (e.g. active tool execution or sub-agent run panel)
    // sit ABOVE the divider rule so ongoing step operations appear in the
    // scrollback stream area, keeping the composer chrome cleanly below.
    const rawActivity = config.getActivityLines
      ? config.getActivityLines({ columns: cols, rows })
      : config.getActivityLine
        ? config.getActivityLine()
        : null;
    const activityLines = Array.isArray(rawActivity)
      ? rawActivity.filter((line) => line !== null && line !== undefined)
      : typeof rawActivity === "string" && rawActivity.length > 0
        ? [rawActivity]
        : [];

    for (const actLine of activityLines) {
      bodySections.push(fitAnsiLine(actLine.replace(/\r?\n/g, " "), paintWidth));
    }

    // The composer rule follows the theme's chrome token rather than a
    // hardcoded bright-black, so /theme actually reaches the input area
    // instead of leaving it stuck on the terminal's default gray.
    // 字形跟 resolveBoxCharset：EA=A=wide 的终端（WT `compatibility.ambiguousWidth: wide`）
    // 下 `─` 占 2 列，`repeat(cols)` 会变成 2*cols 格把输入区撑破，故退化为 ascii `-`。
    const ruleGlyph = boxGlyphs(resolveBoxCharset()).h;
    const ruleBody = ruleGlyph.repeat(bandContentWidth);
    const rule = colorEnabled
      ? `${leftPad}${themeColorSequence("chrome")}${ruleBody}\x1b[0m`
      : `${leftPad}${ruleBody}`;
    bodySections.push(rule);

    // Queued follow-up preview lines sit between the divider rule and the input
    // prompt so the user sees the actual staged text before the draft.
    const queueLines = config.getQueueLines?.() ?? [];
    for (const line of queueLines) {
      // Collapse any newline so each queued entry occupies exactly one physical
      // row. headerRows counts entries, not physical rows, so an embedded "\n"
      // would emit extra rows and drift the input cursor upward.
      bodySections.push(fitAnsiLine(line.replace(/\r?\n/g, " "), paintWidth));
    }

    // 附件条：紧贴输入提示行上方（草稿的组成部分，优先级高于队列预览）。
    // 同样折叠换行占恰好一行；超宽交给 fitAnsiLine 截断。
    const attachmentLine = config.getAttachmentLine?.() ?? null;
    if (attachmentLine) {
      bodySections.push(fitAnsiLine(attachmentLine.replace(/\r?\n/g, " "), paintWidth));
    }

    const promptRaw = t("promptLabel");
    const promptWidth = displayWidth(promptRaw);
    // 与 sessionDispatch.ts (`isShellPassthroughInput`) 保持 100% 一致的 Shell 直通态判定。
    const isShellMode = isShellPassthroughInput(buffer);
    // Shell 直通态切为等宽琥珀色 "$ "，保持与 promptWidth 列宽严格相等以防光标跳动。
    const activePromptRaw = isShellMode
      ? promptWidth >= 1
        ? "$".padEnd(promptWidth, " ")
        : "$"
      : promptRaw;
    // Accent-colored chevron so the input area feels active, not inert.
    const prompt = colorEnabled
      ? `${themeColorSequence(isShellMode ? "warning" : "accent")}${activePromptRaw}\x1b[39m`
      : activePromptRaw;

    const bodyHeaderRows = bodySections.length;
    const contentWidth = Math.max(1, bandContentWidth - promptWidth);
    const logicalLines = buffer.length === 0 ? [""] : buffer.split("\n");

    const targetPos = Math.max(0, Math.min(buffer.length, cursorPos ?? buffer.length));
    let charOffset = 0;
    let cursorCol = marginLeft + promptWidth;
    let cursorRow = 0;
    let inputRows = 0;
    let cursorFound = false;

    for (let i = 0; i < logicalLines.length; i += 1) {
      const logical = logicalLines[i] ?? "";
      const isFirst = i === 0;
      const prefix = isFirst
        ? `${leftPad}${prompt}`
        : `${leftPad}${" ".repeat(promptWidth)}`;

      if (buffer.length === 0) {
        const placeholder = themeText(t("placeholder"), "chrome", colorEnabled);
        bodySections.push(fitAnsiLine(`${prefix}${placeholder}`, bandLineBudget));
        cursorCol = marginLeft + promptWidth;
        cursorRow = 0;
        inputRows = 1;
        cursorFound = true;
        continue;
      }

      const wrapped = wrapTextToLines(logical, contentWidth);
      const wrappedRows = wrapped.length > 0 ? wrapped : [""];
      for (let j = 0; j < wrappedRows.length; j += 1) {
        const rowPrefix = j === 0 ? prefix : `${leftPad}${" ".repeat(promptWidth)}`;
        const rowText = wrappedRows[j] ?? "";
        const shellGhostHint =
          isShellMode && buffer === "!" && targetPos === 1 && i === 0 && j === 0
            ? themeText(
                getCliLocale() === "zh"
                  ? " 输入本机命令（直接执行，不耗 Token）"
                  : " type a local shell command",
                "chrome",
                colorEnabled,
              )
            : "";
        const renderedRow = `${rowPrefix}${styleCollapsedPastePlaceholders(rowText, colorEnabled)}${shellGhostHint}`;
        bodySections.push(
          shellGhostHint
            ? fitAnsiLine(renderedRow, bandLineBudget)
            : renderedRow,
        );

        const rowLen = rowText.length;
        if (!cursorFound) {
          if (
            targetPos <= charOffset + rowLen ||
            (j === wrappedRows.length - 1 && i === logicalLines.length - 1)
          ) {
            const subOffset = Math.max(0, Math.min(rowLen, targetPos - charOffset));
            const subStr = rowText.slice(0, subOffset);
            cursorCol = marginLeft + promptWidth + displayWidth(subStr);
            cursorRow = inputRows;
            cursorFound = true;
          }
        }
        charOffset += rowLen;
        inputRows += 1;
      }
      charOffset += 1; // count newline between logical lines
    }

    // Title (if any) and status line anchor the bottom edge below the draft,
    // keeping breathing room between the input row and the terminal frame.
    const titleLine = config.getTitleLine?.();
    if (titleLine) {
      bodySections.push(fitAnsiLine(titleLine.replace(/\r?\n/g, " "), paintWidth));
    }
    const maxStatusLineWidth = bandLineBudget;
    const statusBudget = Math.max(1, bandContentWidth);
    const shellBadgeLabel =
      getCliLocale() === "zh" ? "$ 本地 Shell 直通" : "$ Local shell";
    const shellBadgeFullWidth = displayWidth(` · ${shellBadgeLabel}`);
    const effectiveStatusBudget =
      isShellMode && statusBudget > shellBadgeFullWidth + 10
        ? statusBudget - shellBadgeFullWidth
        : statusBudget;
    const rawStatus = config.getStatusLine(effectiveStatusBudget);
    const statusLeadingSpaces = stripAnsi(rawStatus).match(/^ */)?.[0].length ?? 0;
    const hasSurfaceLeadingPad = /^\x1b\[48;/.test(rawStatus) && statusLeadingSpaces > 0;
    const effectiveLeadingPad = hasSurfaceLeadingPad
      ? statusLeadingSpaces
      : statusLeadingSpaces <= marginLeft
        ? statusLeadingSpaces
        : 0;
    const statusText =
      rawStatus.length > 0 && leftPad && effectiveLeadingPad < marginLeft
        ? `${leftPad.slice(0, marginLeft - effectiveLeadingPad)}${rawStatus}`
        : rawStatus;
    let combinedStatus = statusText;
    if (isShellMode) {
      const styledBadge = themeText(shellBadgeLabel, "warning", colorEnabled);
      const styledSep =
        rawStatus.length > 0 ? themeText(" · ", "chrome", colorEnabled) : "";
      const badgeSuffix = `${styledSep}${styledBadge}`;
      const badgeWidth = visibleWidth(badgeSuffix);
      const statusWithLeftPad = rawStatus.length > 0 ? statusText : leftPad;
      if (visibleWidth(statusWithLeftPad) + badgeWidth <= maxStatusLineWidth) {
        combinedStatus = `${statusWithLeftPad}${badgeSuffix}`;
      } else if (
        rawStatus.length > 0 &&
        maxStatusLineWidth >= badgeWidth + 10
      ) {
        const clippedStatus = fitAnsiLine(
          statusText,
          maxStatusLineWidth - badgeWidth,
        );
        combinedStatus = `${clippedStatus}${badgeSuffix}`;
      } else {
        combinedStatus = `${statusWithLeftPad}${badgeSuffix}`;
      }
    }
    bodySections.push(fitAnsiLine(combinedStatus, maxStatusLineWidth));

    // Clamp the vertical completion menu to the remaining screen rows above the
    // composer body while reserving at least 1–2 rows for transcript history.
    const reservedRows = Math.max(0, config.getReservedRows?.() ?? 0);
    const minHistoryRows = rows >= 8 ? 2 : 1;
    const maxMenuRows = Math.max(
      0,
      Math.min(6, rows - bodySections.length - reservedRows - minHistoryRows),
    );
    const menuSections: string[] = [];
    if (completions.length > 0 && maxMenuRows > 0) {
      const selectedIndex = Math.max(
        0,
        getCompletionMenuSelection(buffer, cursorPos, cwd, completions, completionMenu),
      );
      const hasOverflow = completions.length > maxMenuRows;
      const itemBudget =
        maxMenuRows === 1
          ? 1
          : hasOverflow
            ? maxMenuRows - 1
            : completions.length;
      const startIdx = hasOverflow
        ? Math.max(
            0,
            Math.min(
              selectedIndex - Math.floor(itemBudget / 2),
              completions.length - itemBudget,
            ),
          )
        : 0;
      const endIdx = startIdx + itemBudget;
      const visible = completions.slice(startIdx, endIdx);
      const maxLabelWidth = Math.min(
        28,
        Math.max(...visible.map((c) => displayWidth(c.label))),
      );
      const labelColWidth = maxLabelWidth + 2;

      for (let i = 0; i < visible.length; i += 1) {
        const item = visible[i]!;
        const actualIdx = startIdx + i;
        const isSelected = actualIdx === selectedIndex;
        const marker = isSelected
          ? themeText("❯ ", "accent", colorEnabled)
          : "  ";
        const label = isSelected
          ? themeText(item.label, "accent", colorEnabled)
          : themeText(item.label, "chrome", colorEnabled);
        if (item.description) {
          const gap = " ".repeat(Math.max(2, labelColWidth - displayWidth(item.label)));
          const desc = themeText(item.description, "muted", colorEnabled);
          menuSections.push(fitAnsiLine(`${leftPad}${marker}${label}${gap}${desc}`, paintWidth));
        } else {
          menuSections.push(fitAnsiLine(`${leftPad}${marker}${label}`, paintWidth));
        }
      }

      if (hasOverflow && maxMenuRows > 1) {
        const remainingBelow = completions.length - endIdx;
        const hint =
          startIdx > 0 && remainingBelow > 0
            ? `↑${startIdx} · +${remainingBelow} more`
            : remainingBelow > 0
              ? `+${remainingBelow} more`
              : `↑${startIdx} above`;
        menuSections.push(fitAnsiLine(`${leftPad}  ${dimCliText(hint, colorEnabled)}`, paintWidth));
      }
    }

    const sections = [...menuSections, ...bodySections];
    const headerRows = menuSections.length + bodyHeaderRows;
    const text = sections.join("\n");
    const lines = sections.length;
    return { text, lines, cursorCol, cursorRow: headerRows + cursorRow };
  };

  const repaintAt = (buffer: string, cursorPos?: number, force = false) => {
    // disable() 之后连外部副作用也一律不做了：旧实现在此之后仍会改写模块级
    // topReservedRows（setTopReservedRows）并回调 config.onInputLinesChange，
    // 而该回调通向整帧历史重绘（renderHistoryToOutput）。只闸 write() 会让
    // 迟到帧变成「历史照画、composer 静默」的半帧残影，比整帧更难判断用户
    // 历史是否被覆盖，所以闸门放在这个入口最前面。
    if (disabled) return;
    const { text, lines, cursorCol, cursorRow } = renderInputArea(buffer, cursorPos);
    let linesChanged = false;
    if (lines !== inputLines) {
      inputLines = lines;
      linesChanged = true;
    }
    const oldTop = getTopReservedRows(output);
    // Reserve 1 extra row for the closing top divider rule when tasks are shown.
    const maxEntries = resolveTopTaskEntryBudget(getRows(), inputLines, config.getReservedRows?.() ?? 0, 1);
    // Zero-budget renders also invalidate the dock's prior visible-run projection.
    const projectedTasks = config.getTaskLines?.({ columns: getColumns(), rows: getRows(), maxEntries }) ?? [];
    const taskEntries = maxEntries > 0 ? projectedTasks : [];
    const taskCols = getColumns();
    const taskWidth = Math.max(1, resolveSurfacePaintWidth(taskCols));
    const topGeometry = resolveHistoryLayoutGeometry(taskCols);
    const topLeftPad = topGeometry.marginLeft > 0 ? " ".repeat(topGeometry.marginLeft) : "";
    const topColorEnabled = resolveCliColorEnabled();
    const taskLines = taskEntries.map((line) =>
      fitAnsiLine(line.replace(/\r?\n/g, " "), taskWidth),
    );
    if (taskEntries.length > 0) {
      const ruleGlyph = boxGlyphs(resolveBoxCharset()).h;
      const topRuleBody = ruleGlyph.repeat(topGeometry.contentWidth);
      const topRule = topColorEnabled
        ? `${topLeftPad}${themeColorSequence("chrome")}${topRuleBody}\x1b[0m`
        : `${topLeftPad}${topRuleBody}`;
      taskLines.push(topRule);
    }
    const topText = taskLines.join("\n");
    setTopReservedRows(output, taskLines.length);
    if (oldTop !== taskLines.length) linesChanged = true;
    setScrollRegion(inputLines);
    if (force || oldTop !== taskLines.length || topText !== lastTaskText) {
      for (let i = 0; i < Math.max(oldTop, taskLines.length); i++) {
        const line = taskLines[i] ?? "";
        // Clear only former header rows; history callback repaints freed rows below.
        if (i < getRows() - inputLines) write(`\x1b[${i + 1};1H\x1b[2K${line}`);
      }
      lastTaskText = topText;
    }
    // composer 高度变化后通知外部补一次历史重绘：历史是按旧 inputLines 画的，
    // repaintAt 只重画 composer 不重画历史，活动行首次出现那帧历史最底行会被
    // 长高一行的 composer 盖住（刚提交的用户消息正好在那）。必须在
    // setScrollRegion 之后回调，否则回调里读到的还是旧 region。
    if (linesChanged) {
      config.onInputLinesChange?.(inputLines);
    }
    const startRow = Math.max(1, getRows() - inputLines + 1);
    const cursorLine = Math.max(1, startRow + cursorRow);
    const targetCursorCol = cursorCol + 1;

    const contentChanged =
      force ||
      linesChanged ||
      lastRenderedText !== text ||
      lastStartRow !== startRow;
    const cursorChanged =
      force ||
      linesChanged ||
      lastCursorRow !== cursorLine ||
      lastCursorCol !== targetCursorCol;

    if (contentChanged) {
      write(`\x1b[${startRow};1H\x1b[J${text}`);
      lastRenderedText = text;
      lastStartRow = startRow;
    }

    // CUP (H), not CHA (G): G takes only a column — extra params make Ghostty
    // drop the whole sequence (cursor stays at the end of the bottom rule),
    // and xterm-family would move to column=row on the wrong line.
    //
    // Always position the hardware cursor to the input composer row/column.
    // Even when composer text/dimensions did not change, external writes
    // (transcript history streaming, status messages, completed turns) leave
    // the hardware cursor in the message scroll region. Sending CUP here
    // guarantees the cursor is reliably returned to the input area without
    // redrawing or wiping (\x1b[J) the composer body.
    write(`\x1b[${cursorLine};${targetCursorCol}H`);
    lastCursorRow = cursorLine;
    lastCursorCol = targetCursorCol;
  };

  // Steady bar cursor (DECSCUSR 6) while the input composer owns focus so a
  // block cursor does not box the first character of the placeholder/draft;
  // reset to terminal default (0) whenever leaving input focus.
  const setBarCursor = () => {
    barCursorActive.add(output);
    write("\x1b[6 q");
  };
  const resetCursorStyle = () => {
    barCursorActive.delete(output);
    write("\x1b[0 q");
  };
  const enableColorSchemeNotify = () => {
    if (!config.autoThemeNotifications || colorSchemeNotifyActive.has(output)) return;
    colorSchemeNotifyActive.add(output);
    write("\x1b[?2031h");
  };
  const disableColorSchemeNotify = () => {
    if (!colorSchemeNotifyActive.has(output)) return;
    colorSchemeNotifyActive.delete(output);
    write("\x1b[?2031l");
  };

  return {
    active: true,
    init() {
      if (disabled) return;
      invalidateComposerCache();
      saveCursor();
      setScrollRegion(inputLines);
      enableMouse();
      enableColorSchemeNotify();
      setBarCursor();
    },
    enterOutputMode(_submittedText: string) {
      // Keep the docked composer visible while the agent turn runs. The
      // submitted text is already painted into the history pane; tearing the
      // bottom chrome down here is what made the bar flash away on Enter.
      repaintAt("");
    },
    exitOutputMode(buffer: string, cursorPos?: number) {
      saveCursor();
      setBarCursor();
      repaintAt(buffer, cursorPos);
    },
    repaint(buffer: string, cursorPos?: number, force?: boolean) {
      repaintAt(buffer, cursorPos, force);
    },
    pause() {
      paused = true;
      invalidateComposerCache();
      disableMouse();
      disableColorSchemeNotify();
      resetScrollRegion();
      resetCursorStyle();
    },
    resumeFromSubprocess() {
      // 禁用是终态：收尾之后不再有「恢复」，否则会留下 paused=false、
      // active=true 却完全静默的空白 composer（无异常、难排查）。
      if (disabled) return;
      paused = false;
      invalidateComposerCache();
      resetHistoryFrameDiffCache(output);
      setScrollRegion(inputLines);
      enableMouse();
      enableColorSchemeNotify();
      setBarCursor();
      const scrollBottom = Math.max(1, getRows() - inputLines);
      write(`\x1b[${scrollBottom};1H\n`);
    },
    resumeFromDialog() {
      if (disabled) return;
      paused = false;
      invalidateComposerCache();
      resetHistoryFrameDiffCache(output);
      saveCursor();
      setScrollRegion(inputLines);
      enableMouse();
      enableColorSchemeNotify();
      setBarCursor();
    },
    disable() {
      setTopReservedRows(output, 0);
      invalidatorSet?.delete(invalidateComposerCache);
      disableMouse();
      disableColorSchemeNotify();
      resetScrollRegion();
      resetCursorStyle();
      // Leave the alternate screen last: mouse reporting and the scroll
      // region belong to the private buffer, so they must be reset while we
      // still own it. Switching back to the main screen restores the shell's
      // prior content, so the old cursor-positioning write below is dropped
      // (it cleared a row that the main screen already repopulated).
      leaveAltScreen(output);
      // 兜住顺序：上面的复位序列必须在离开备用屏前真实发出，之后一律静默。
      disabled = true;
    },
    isDisabled: () => disabled,
    getInputLines: () => inputLines,
    isPaused: () => paused,
    setMouseEnabled(enabled: boolean) {
      mouseEnabled = enabled;
      if (enabled) {
        write("\x1b[?1006h\x1b[?1002h");
      } else {
        write("\x1b[?1002l\x1b[?1006l");
      }
    },
    isMouseEnabled: () => mouseEnabled,
    setAltScreenEnabled(enabled: boolean) {
      // 备用屏开关是终端所有权的另一半：disable() 已经离开备用屏后，任何
      // 再次打开都会把用户丢进一个不再有人收尾的备用缓冲。
      if (disabled) return;
      if (enabled) {
        enterAltScreen(output);
      } else {
        leaveAltScreen(output);
      }
    },
  };
}

function readCsiSequence(input: string, start: number): string | null {
  if (!input.startsWith("\x1b[", start)) return null;
  let index = start + 2;
  while (index < input.length) {
    const code = input.charCodeAt(index);
    if (code >= 0x30 && code <= 0x3f) {
      index += 1;
      continue;
    }
    if (code >= 0x20 && code <= 0x2f) {
      index += 1;
      continue;
    }
    if (code >= 0x40 && code <= 0x7e) {
      index += 1;
      return input.slice(start, index);
    }
    return null;
  }
  return null;
}

/** OSC (DCS-equivalent) starts with ESC ] and ends at BEL (0x07) or ST (ESC \). */
function parseOscEnd(input: string, start: number): number | null {
  if (!input.startsWith("\x1b]", start)) return null;
  const bodyStart = start + 2;
  const bel = input.indexOf("\x07", bodyStart);
  const st = input.indexOf("\x1b\\", bodyStart);
  let end = -1;
  if (bel !== -1) end = bel + 1;
  if (st !== -1) {
    const stEnd = st + 2;
    if (end === -1 || stEnd < end) end = stEnd;
  }
  return end === -1 ? null : end;
}

/** An OSC reply that has not yet reached its BEL (0x07) or ST (ESC \\) terminator. */
function isIncompleteOsc(input: string): boolean {
  return input.startsWith("\x1b]") && parseOscEnd(input, 0) === null;
}

function isIncompleteTail(input: string, start: number): boolean {
  if (start >= input.length) return false;
  const rem = input.slice(start);
  if (rem === "\x1b") return true;
  if (rem === "\x1b[") return true;
  if (rem.startsWith("\x1b[")) {
    let index = start + 2;
    while (index < input.length) {
      const code = input.charCodeAt(index);
      if ((code >= 0x30 && code <= 0x3f) || (code >= 0x20 && code <= 0x2f)) {
        index += 1;
        continue;
      }
      if (code >= 0x40 && code <= 0x7e) {
        return false;
      }
      return false;
    }
    return true;
  }
  if (parseOscEnd(input, start) === null && input.startsWith("\x1b]", start)) {
    // An OSC reply that hasn't reached its BEL / ST terminator yet — hold it
    // until the next chunk arrives.
    return true;
  }
  if (rem.startsWith("\x1bO") && rem.length < 3) {
    return true;
  }
  return false;
}

/**
 * Bracketed-paste markers the *terminal sends* around clipboard content.
 *
 * Do not confuse with DECSET 2004 enable/disable (`\x1b[?2004h` / `\x1b[?2004l`),
 * which the app writes *to* the terminal. Using those here silently disables
 * paste detection: real pastes arrive as `\x1b[200~…\x1b[201~` and get treated
 * as ordinary keystrokes, so collapse-to-chip never fires.
 */
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

/**
 * xterm bracketed-paste end marker. Per protocol the *first* CSI 201~ after
 * CSI 200~ terminates the paste — a literal `\x1b[201~` inside the payload
 * therefore closes early (inherent limitation; remainder is reparsed and may
 * still collapse via the unmarked-burst heuristic below).
 */
function findBracketedPasteEnd(input: string, contentStart: number): number {
  return input.indexOf(PASTE_END, contentStart);
}

function emitPlainRunAsTokens(run: string): string[] {
  if (run.length === 0) return [];
  // Ctrl+G is the explicit activation boundary, not a generic paste splitter.
  // Tabs/newlines belong to the whole unmarked paste classification below.
  if (run.includes("\x07")) {
    return run.split(/(\x07)/).flatMap((part, index) => {
      if (part === "\x07") return [part];
      return emitPlainRunAsTokens(part);
    });
  }
  if (shouldCollapsePaste(normalizePasteNewlines(run))) {
    return [`${PASTE_TOKEN_PREFIX}${run}`];
  }
  const tokens: string[] = [];
  for (let index = 0; index < run.length; ) {
    const codePoint = run.codePointAt(index);
    if (codePoint === undefined) break;
    const value = String.fromCodePoint(codePoint);
    tokens.push(value);
    index += value.length;
  }
  return tokens;
}

export type SplitRawInputOptions = {
  forceCompleteOpenPaste?: boolean;
  onOsc11Background?: (detected: DetectedTerminalBackground) => void;
  onColorSchemeReport?: (brightness: TuiBrightness) => void;
};

export function splitRawInputWithTail(
  input: string,
  options?: SplitRawInputOptions,
): { tokens: string[]; tail: string } {
  const tokens: string[] = [];
  for (let index = 0; index < input.length; ) {
    if (isIncompleteTail(input, index)) {
      return { tokens, tail: input.slice(index) };
    }
    const oscEnd = parseOscEnd(input, index);
    if (oscEnd !== null) {
      // Terminal OSC reply (e.g. \x1b]11;rgb:… from a background query) — skip
      // wholesale, it is not a keystroke.
      if (options?.onOsc11Background) {
        const bg = parseOsc11Background(input.slice(index, oscEnd));
        if (bg) options.onOsc11Background(bg);
      }
      index = oscEnd;
      continue;
    }
    if (input.startsWith(PASTE_START, index)) {
      const contentStart = index + PASTE_START.length;
      const endPos = findBracketedPasteEnd(input, contentStart);
      if (endPos !== -1) {
        const payload = input.slice(contentStart, endPos);
        tokens.push(`${PASTE_TOKEN_PREFIX}${payload}`);
        index = endPos + PASTE_END.length;
      } else if (options?.forceCompleteOpenPaste) {
        // Explicit flush / non-streaming callers only: terminal dropped the
        // end marker. Treat remainder as paste.
        const payload = input.slice(contentStart);
        tokens.push(`${PASTE_TOKEN_PREFIX}${payload}`);
        index = input.length;
      } else {
        // Paste start seen but end not yet — keep buffered across data chunks.
        return { tokens, tail: input.slice(index) };
      }
      continue;
    }
    if (input.startsWith("\x1b[13;2~", index)) {
      tokens.push("\x1b[13;2~");
      index += "\x1b[13;2~".length;
      continue;
    }
    if (input.startsWith("\x1b[27;2;13~", index)) {
      tokens.push("\x1b[27;2;13~");
      index += "\x1b[27;2;13~".length;
      continue;
    }
    if (input.startsWith("\x1b\r", index)) {
      tokens.push("\x1b\r");
      index += 2;
      continue;
    }
    if (
      input[index] === "\x1b" &&
      (input[index + 1] === "b" ||
        input[index + 1] === "B" ||
        input[index + 1] === "f" ||
        input[index + 1] === "F" ||
        input[index + 1] === "\x7f")
    ) {
      tokens.push(input.slice(index, index + 2));
      index += 2;
      continue;
    }
    const csi = readCsiSequence(input, index);
    if (csi) {
      const scheme = parseColorSchemeReport(csi);
      if (scheme) {
        options?.onColorSchemeReport?.(scheme);
        index += csi.length;
        continue;
      }
      tokens.push(csi);
      index += csi.length;
      continue;
    }

    // Plain run until next ESC (or end). Oversized unmarked bursts become one
    // PASTE token here — this is the real unmarked-paste path (decoder feeds
    // whole chunks; per-code-point applyTuiInputKey never sees them).
    const nextEsc = input.indexOf("\x1b", index);
    const runEnd = nextEsc === -1 ? input.length : nextEsc;
    const run = input.slice(index, runEnd);
    if (run.length === 0) {
      const codePoint = input.codePointAt(index);
      if (codePoint === undefined) break;
      const value = String.fromCodePoint(codePoint);
      tokens.push(value);
      index += value.length;
      continue;
    }
    tokens.push(...emitPlainRunAsTokens(run));
    index = runEnd;
  }
  return { tokens, tail: "" };
}

export function splitRawInput(input: string): string[] {
  // Force-complete an open paste so callers that don't stream (tests / flush)
  // still get a PASTE token instead of leaking raw `\x1b[200~` + body chars.
  const { tokens, tail } = splitRawInputWithTail(input, {
    forceCompleteOpenPaste: true,
  });
  if (!tail) return tokens;
  return [...tokens, ...emitPlainRunAsTokens(tail)];
}

export type RawInputDecoder = {
  (chunk: Buffer | string): void;
  flush(): void;
  destroy(): void;
  hasPendingInput(): boolean;
};

/**
 * A bare ESC arriving within this window after a complete mouse report is
 * treated as the head of a split report rather than an Esc keypress.
 */
const MOUSE_ACTIVE_WINDOW_MS = 250;

/** Decode bytes once before graphics filtering; never split UTF-8 at chunk boundaries. */
export function createWorkspaceInputStream(filter: (text: string) => string, emit: (text: string) => void) {
  const utf8 = new TextDecoder("utf-8", { ignoreBOM: true });
  return (chunk: Buffer | string) => {
    const text = typeof chunk === "string" ? chunk : utf8.decode(chunk, { stream: true });
    if (!text) return;
    const filtered = filter(text);
    if (filtered) emit(filtered);
  };
}

export function createRawInputDecoder(
  emitToken: (token: string) => void,
  options?: {
    escTimeoutMs?: number;
    /** @deprecated Open pastes no longer force-complete on a timer. */
    openPasteTimeoutMs?: number;
    /** Debounce for coalescing multi-chunk unmarked paste bursts. */
    unmarkedPasteDebounceMs?: number;
    /**
     * Grace window for a bare ESC that arrived while the mouse was actively
     * reporting — it is far more likely the head of a split wheel report than
     * a real Esc keypress. Defaults to 120ms.
     */
    mouseSplitGraceMs?: number;
    onOsc11Background?: (detected: DetectedTerminalBackground) => void;
    onColorSchemeReport?: (brightness: TuiBrightness) => void;
  },
): RawInputDecoder {
  const decoder = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true });
  let pendingBuffer = "";
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutMs = options?.escTimeoutMs ?? 15;
  const MAX_INCOMPLETE_OSC_CHARS = 4096;
  const MAX_INCOMPLETE_MOUSE_CHARS = 64;
  const unmarkedPasteDebounceMs = options?.unmarkedPasteDebounceMs ?? 40;
  const mouseSplitGraceMs = options?.mouseSplitGraceMs ?? 120;
  // Timestamp of the last complete mouse report seen. Used to widen the bare-ESC
  // grace window only while the mouse is actively reporting (see decodeFn).
  let lastMouseReportAt = -Infinity;

  /**
   * Single emit path: records when a complete mouse report goes out so the
   * bare-ESC handling can tell "mouse is streaming reports right now" from
   * "user pressed Esc".
   */
  const onToken = (token: string) => {
    if (consumeSgrMouseSequence(token)) lastMouseReportAt = Date.now();
    emitToken(token);
  };

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const emitCodePoints = (text: string) => {
    for (let index = 0; index < text.length; ) {
      const codePoint = text.codePointAt(index);
      if (codePoint === undefined) break;
      const value = String.fromCodePoint(codePoint);
      onToken(value);
      index += value.length;
    }
  };

  const flushPlainPending = () => {
    clearTimer();
    if (pendingBuffer.length === 0) return;
    const text = pendingBuffer;
    pendingBuffer = "";
    for (const token of emitPlainRunAsTokens(text)) onToken(token);
  };

  const flushEscPending = (forceCompleteOpenPaste: boolean) => {
    clearTimer();
    if (pendingBuffer.length === 0) return;
    const textToFlush = pendingBuffer;
    pendingBuffer = "";
    const { tokens, tail } = splitRawInputWithTail(textToFlush, {
      forceCompleteOpenPaste,
      onOsc11Background: options?.onOsc11Background,
      onColorSchemeReport: options?.onColorSchemeReport,
    });
    for (const token of tokens) {
      onToken(token);
    }
    if (!tail) return;
    if (forceCompleteOpenPaste) {
      // Stream/explicit end: never stall on a partial CSI — emit raw.
      // Except a partial SGR mouse report (\x1b[<… without trailing M/m)
      // or an unterminated OSC reply (\x1b]… without BEL/ST): neither is a
      // keypress, and emitting them raw would surface as a lone \x1b
      // (cooperative stop) plus `[<65;…` / `]11;rgb:…` typed into the
      // composer. Drop them — the report either completes in a later chunk
      // or is lost (one scroll step / a dropped theme probe, harmless).
      if (
        consumeSgrMouseSequence(tail) === undefined ||
        isIncompleteOsc(tail)
      ) {
        return;
      }
      emitCodePoints(tail);
      return;
    }
    // Keep incomplete open-paste / CSI buffered.
    pendingBuffer = tail;
  };

  const decodeFn = (chunk: Buffer | string) => {
    clearTimer();
    const bytes = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    const text = decoder.decode(bytes, { stream: true });
    pendingBuffer += text;

    // Open bracketed paste: keep buffering until 201~ (or explicit flush).
    // Never arm a force-complete timer — slow SSH would tear the paste into
    // a half chip + keystroke flood.
    if (pendingBuffer.startsWith(PASTE_START)) {
      const endPos = findBracketedPasteEnd(
        pendingBuffer,
        PASTE_START.length,
      );
      if (endPos === -1) return;
      const { tokens, tail } = splitRawInputWithTail(pendingBuffer, {
        onOsc11Background: options?.onOsc11Background,
        onColorSchemeReport: options?.onColorSchemeReport,
      });
      pendingBuffer = tail;
      for (const token of tokens) onToken(token);
      if (pendingBuffer.startsWith(PASTE_START)) return;
      // Fall through to handle any plain remainder (e.g. early 201~ close).
    }

    if (pendingBuffer.includes("\x1b")) {
      const { tokens, tail } = splitRawInputWithTail(pendingBuffer, {
        onOsc11Background: options?.onOsc11Background,
        onColorSchemeReport: options?.onColorSchemeReport,
      });
      pendingBuffer = tail;
      for (const token of tokens) onToken(token);
      if (pendingBuffer.startsWith(PASTE_START)) return;
      if (pendingBuffer.length > 0) {
        // Incomplete SGR mouse report (`\x1b[<…`) or OSC reply (`\x1b]…`):
        // wait for the completing chunk without arming the short ESC timer
        // (emitting them raw would leak report bytes into the composer), but
        // cap buffered length so an unterminated sequence cannot grow without
        // bound or permanently deadlock subsequent keyboard input.
        const incompleteMouse =
          consumeSgrMouseSequence(pendingBuffer) === undefined ||
          (pendingBuffer.startsWith("\x1b[<") && pendingBuffer.length > MAX_INCOMPLETE_MOUSE_CHARS);
        const incompleteOsc = isIncompleteOsc(pendingBuffer);
        if (incompleteMouse || incompleteOsc) {
          const maxPending = incompleteOsc
            ? MAX_INCOMPLETE_OSC_CHARS
            : MAX_INCOMPLETE_MOUSE_CHARS;
          if (pendingBuffer.length > maxPending) {
            pendingBuffer = "";
          }
          return;
        }
        if (pendingBuffer === "\x1b") {
          // Bare ESC: normally the Esc key, but a wheel/drag report can be
          // split exactly at `\x1b` | `[<…M` when a streaming repaint stalls
          // the event loop. While the mouse is actively reporting, give the
          // next chunk a longer grace window before committing to "Esc
          // pressed" — otherwise scrolling mid-stream stops the turn and leaks
          // the report body as text. Esc still works, just a frame later.
          const graceMs =
            Date.now() - lastMouseReportAt < MOUSE_ACTIVE_WINDOW_MS
              ? mouseSplitGraceMs
              : timeoutMs;
          timer = setTimeout(() => flushEscPending(true), graceMs);
          return;
        }
        // Generic partial CSI/SS3 (`\x1b[`, `\x1bO`, malformed `\x1b[…]`) that
        // isn't a recognized report: it's never a keypress on its own, and
        // force-emitting it would type `[<65;…` into the composer. Wait a
        // bounded timeout for the rest; if it never completes, DROP the bytes
        // rather than leak them or stall input forever.
        timer = setTimeout(() => {
          pendingBuffer = "";
        }, timeoutMs);
      }
      return;
    }

    // Control keys must not be collapsed into a pasted text payload. Bracketed
    // paste has already been parsed above and remains atomic data.
    if (pendingBuffer.includes("\x07")) {
      flushPlainPending();
      return;
    }

    // Pure plain text: coalesce briefly so multi-chunk unmarked pastes merge,
    // then promote oversized bursts to a PASTE token.
    if (shouldCollapsePaste(normalizePasteNewlines(pendingBuffer))) {
      timer = setTimeout(flushPlainPending, unmarkedPasteDebounceMs);
      return;
    }

    if (!pendingBuffer.includes("\n") && !pendingBuffer.includes("\r")) {
      emitCodePoints(pendingBuffer);
      pendingBuffer = "";
      return;
    }

    // Some newlines but below collapse threshold — wait one debounce tick in
    // case more chunks arrive and push it over the threshold.
    timer = setTimeout(flushPlainPending, unmarkedPasteDebounceMs);
  };

  decodeFn.flush = () => {
    if (
      pendingBuffer.startsWith(PASTE_START) ||
      pendingBuffer.includes("\x1b")
    ) {
      flushEscPending(true);
      return;
    }
    flushPlainPending();
  };
  decodeFn.destroy = () => {
    clearTimer();
    pendingBuffer = "";
    decoder.decode();
  };
  decodeFn.hasPendingInput = () => pendingBuffer.length > 0;

  return decodeFn;
}
