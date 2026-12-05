/**
 * 行内 Markdown → ANSI 样式（叶子模块，无循环依赖）。
 *
 * 从 assistantOutput.ts 抽出：styleInlineMarkdown + renderMarkdownLink +
 * MARKDOWN_LINK_RE 被 markdownTable.ts 与 assistantOutput.ts 共同使用。
 * 抽到独立叶子模块后，markdownTable.ts 与 assistantOutput.ts 都只单向
 * import 本模块，消除 markdownTable ⇄ assistantOutput 的循环依赖。
 *
 * 本模块只依赖 theme / mathText / tuiAnsi 等更底层的叶子模块，不反向依赖
 * 任何表格渲染或 assistant 输出逻辑。
 */
import {
  themeColorSequence,
  type TuiBrightness,
} from "../tui/theme";
import { normalizeHttpUrl } from "../tui/tuiUrlOpener";
import { maskMathInLine } from "./mathText";
import {
  resolveCliColorEnabled,
  resolveCliHyperlinkEnabled,
  sanitizeHyperlinkLabel,
} from "./terminalStyles";

// ANSI style codes that don't depend on color (bold, dim, reset).
export const STYLE = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
};

/**
 * Color SGR sequences resolved from the TUI theme. Used both inside the TUI
 * (where theme brightness is known) and in one-shot CLI output (where we fall
 * back to default brightness). The brightness is resolved once per call chain
 * so a single assistant reply stays internally consistent.
 */
export function colorSeq(
  token: "accent" | "chrome" | "info" | "muted" | "success" | "warning" | "danger",
  brightness: TuiBrightness,
) {
  // "success" is added for syntax-highlight string literals; themeColorSequence
  // already supports it (it's a TuiThemeToken), so theme.ts needs no change.
  return themeColorSequence(token, process.env, brightness);
}

/**
 * Render a markdown link `[text](url)` as a clickable OSC 8 hyperlink when
 * terminal hyperlinks are enabled (`resolveCliHyperlinkEnabled()`) and `url`
 * is a valid `http(s)` target (`normalizeHttpUrl`, matching TUI click-to-open).
 *
 * - Valid `http(s)` + hyperlinks enabled + `text.trim() !== url.trim()`:
 *   emits a compact OSC 8 short link (`text ↗`, styled when color is enabled).
 *   Note `NO_COLOR` disables ANSI color/underline SGR while preserving OSC 8
 *   clickability per `resolveCliHyperlinkEnabled()`.
 * - Valid `http(s)` + hyperlinks enabled + `text.trim() === url.trim()`:
 *   emits OSC 8 around `text` without duplicating `(url)` or adding `↗`.
 * - Non-`http(s)` targets (e.g. `/readme`, `./a.md`, `mailto:`) or hyperlinks
 *   disabled (pipes / `NOLO_CLI_HYPERLINKS=0`): emits readable `${text} (${url})`
 *   fallback (never hides an unclickable target behind `↗`).
 * - Both `text` and `url` are sanitized against C0/DEL/ESC/BEL controls.
 */
function renderMarkdownLink(
  text: string,
  url: string,
  brightness: TuiBrightness,
): string {
  const safeText = sanitizeHyperlinkLabel(text);
  const safeHttpUrl = normalizeHttpUrl(url);
  if (safeHttpUrl === null) {
    const safeRawUrl = sanitizeHyperlinkLabel(url);
    return safeText.trim() === safeRawUrl.trim()
      ? safeText
      : `${safeText} (${safeRawUrl})`;
  }

  const sameAsUrl = safeText.trim() === safeHttpUrl.trim();
  if (!resolveCliHyperlinkEnabled()) {
    return sameAsUrl ? safeText : `${safeText} (${safeHttpUrl})`;
  }

  const colorEnabled = resolveCliColorEnabled();
  if (sameAsUrl || !safeText.trim()) {
    const label = safeText.trim() ? safeText : safeHttpUrl;
    if (!colorEnabled) {
      return `\x1b]8;;${safeHttpUrl}\x1b\\${label}\x1b]8;;\x1b\\`;
    }
    const linkColor = colorSeq("accent", brightness);
    return `\x1b]8;;${safeHttpUrl}\x1b\\\x1b[4m${linkColor}${label}${STYLE.reset}\x1b]8;;\x1b\\`;
  }

  if (!colorEnabled) {
    return `\x1b]8;;${safeHttpUrl}\x1b\\${safeText} ↗\x1b]8;;\x1b\\`;
  }
  const linkColor = colorSeq("accent", brightness);
  const muted = colorSeq("muted", brightness);
  // OSC 8: ESC ] 8 ; params URI ST  text  ESC ] 8 ; ; ST
  // Reset SGR inside OSC 8 after text and after ` ↗` so soft-wrapping table
  // cells cleanly clear underline/color before closing OSC 8.
  return `\x1b]8;;${safeHttpUrl}\x1b\\\x1b[4m${linkColor}${safeText}${STYLE.reset}${muted} ↗${STYLE.reset}\x1b]8;;\x1b\\`;
}

// Match a complete SGR first so its `[` cannot start a Markdown label.
// An orphan ESC before a real link is discarded, not used to skip cleaning it.
const MARKDOWN_LINK_RE = /\x1b\[[0-9;]*m|\x1b?\[([^\]]+)\]\(([^)\s]+)\)/g;
const CODE_SPAN_SENTINEL_RE = /\x00C(\d+)\x00/g;

/**
 * Mask CommonMark inline code spans (supporting multi-backtick delimiters like
 * `` `` `code` `` ``) before link/bold/italic/strikethrough rules run, so
 * characters like `*`, `**`, `~~`, and `[a](b)` inside code spans are never
 * corrupted by outer inline markdown rules.
 */
function maskCodeSpans(
  text: string,
  inlineCode: string,
  reset: string,
): { maskedText: string; restore: (styled: string) => string } {
  const spans: string[] = [];
  let out = "";
  let i = 0;

  while (i < text.length) {
    if (text[i] === "`") {
      let runLen = 1;
      while (i + runLen < text.length && text[i + runLen] === "`") {
        runLen += 1;
      }
      // CommonMark: closing backtick string must have the exact same length.
      let closeIdx = -1;
      let j = i + runLen;
      while (j < text.length) {
        if (text[j] === "`") {
          let closeRun = 1;
          while (j + closeRun < text.length && text[j + closeRun] === "`") {
            closeRun += 1;
          }
          if (closeRun === runLen) {
            closeIdx = j;
            break;
          }
          j += closeRun;
          continue;
        }
        j += 1;
      }

      if (closeIdx !== -1 && closeIdx > i + runLen) {
        let inner = text.slice(i + runLen, closeIdx);
        // CommonMark §6.1: strip one leading & trailing space if both exist
        // and the span is not entirely spaces.
        if (
          inner.length >= 2 &&
          inner.startsWith(" ") &&
          inner.endsWith(" ") &&
          !/^ +$/.test(inner)
        ) {
          inner = inner.slice(1, -1);
        }
        const id = spans.length;
        spans.push(`${inlineCode}${inner}${reset}`);
        out += `\x00C${id}\x00`;
        i = closeIdx + runLen;
        continue;
      }

      // Unmatched backtick run: emit verbatim so we never rescan inside it.
      out += text.slice(i, i + runLen);
      i += runLen;
      continue;
    }

    out += text[i];
    i += 1;
  }

  return {
    maskedText: out,
    restore: (styled: string) =>
      styled.replace(CODE_SPAN_SENTINEL_RE, (_, id) => spans[Number(id)] ?? ""),
  };
}

/**
 * Wrap inner inline-styled text with an outer SGR prefix and reset, ensuring
 * that any nested reset (from links, code spans, etc.) re-applies `openSeq`
 * so the trailing half of `**bold \`code\` bold**` does not lose its styling.
 */
function wrapNestedInlineStyle(
  inner: string,
  openSeq: string,
  closeSeq: string,
  reset: string,
): string {
  const reapplied = inner
    .split(reset)
    .join(`${reset}${openSeq}`)
    .replace(CODE_SPAN_SENTINEL_RE, `$&${openSeq}`);
  return `${openSeq}${reapplied}${closeSeq}`;
}

// Characters that can trigger any inline markdown or math rule.
// eslint-disable-next-line no-control-regex
const INLINE_MD_TRIGGER_RE = /[`*~[\$\\\x00]/;
const INLINE_MATH_TRIGGER_RE = /[$\\]/;
const INLINE_STYLE_AFTER_CODE_RE = /[*~\[]/;

export function styleInlineMarkdown(line: string, brightness: TuiBrightness) {
  // Fast path: plain prose with no markdown/math delimiters needs zero work.
  if (!INLINE_MD_TRIGGER_RE.test(line)) return line;

  // Inline code uses `info` (crisp sky/cyan across light and dark palettes) so
  // commands, paths, and identifiers stand out cleanly from prose instead of
  // receding into muted gray. Streamed replies and history repaints share
  // this single renderer, so colors stay identical across scroll/redraw.
  const reset = STYLE.reset;
  const cleanLine = line.includes("\x00") ? line.replace(/\x00/g, "") : line;

  // 1. Only invoke math masking when `$` or `\` is present.
  const mathMask = INLINE_MATH_TRIGGER_RE.test(cleanLine)
    ? maskMathInLine(cleanLine, brightness)
    : null;
  const afterMath = mathMask ? mathMask.maskedText : cleanLine;

  // 2. Only invoke code-span masking when backticks are present.
  const codeMask = afterMath.includes("`")
    ? maskCodeSpans(afterMath, colorSeq("info", brightness), reset)
    : null;
  const work = codeMask ? codeMask.maskedText : afterMath;

  // 3. Skip link/bold/italic/strikethrough regexes if none of their triggers exist.
  let styled = work;
  if (INLINE_STYLE_AFTER_CODE_RE.test(work)) {
    const bold = STYLE.bold;
    const dim = STYLE.dim;
    if (work.includes("[")) {
      styled = styled.replace(MARKDOWN_LINK_RE, (match, text, url) =>
        text === undefined ? match : renderMarkdownLink(text, url, brightness),
      );
    }
    if (styled.includes("*")) {
      styled = styled
        .replace(/\*\*(.+?)\*\*/g, (_m, inner: string) =>
          wrapNestedInlineStyle(inner, bold, reset, reset),
        )
        // Italic: only `*x*`, not `_x_`. CommonMark gives `_` an intra-word
        // limitation (snake_case identifiers must not trigger italic), which
        // requires a word-boundary guard. Agent output contains snake_case
        // variables frequently; supporting `_italic_` would corrupt them.
        // Enforce CommonMark flanking whitespace boundaries so globs (`*.ts and *.tsx`)
        // and multiplication (`a * b * c`) are never misparsed as italic.
        .replace(/(?<!\*)\*(?!\*|\s)([^*]*?(?<!\s))\*(?!\*)/g, (_m, inner: string) =>
          wrapNestedInlineStyle(inner, dim, reset, reset),
        );
    }
    if (styled.includes("~~")) {
      styled = styled.replace(/~~([^~]+?)~~/g, (_m, inner: string) =>
        wrapNestedInlineStyle(inner, `${dim}\x1b[9m`, `\x1b[29m${reset}`, reset),
      );
    }
  }

  const afterCodeRestore = codeMask ? codeMask.restore(styled) : styled;
  return mathMask ? mathMask.restore(afterCodeRestore) : afterCodeRestore;
}
