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
import { normalizeHttpUrl, normalizeLocalTarget } from "../tui/tuiUrlOpener";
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

// Bare http(s) URLs (not [label](url)): same OSC 8 + underline/accent
// treatment as markdown links so they read as links in terminals whose own
// matcher would otherwise leave them unstyled. Trailing sentence
// punctuation is excluded from the styled span (kept as plain text after).
const BARE_URL_RE = /https?:\/\/[^\s<>"'`\[\]\u0000-\u001f\u007f-\u009f]+/gi;

function styleBareUrl(rawMatch: string, brightness: TuiBrightness): string {
  // Split off trailing junk the same way click-hit does (sentence-final
  // punctuation / unbalanced closers belong to the sentence, not the URL).
  let url = rawMatch;
  let suffix = "";
  for (;;) {
    const stripped = url.replace(/[.,;:!?*~'"”‘。，、！？：；…」』〉]+$/, "");
    if (stripped !== url) {
      suffix = url.slice(stripped.length) + suffix;
      url = stripped;
      continue;
    }
    const closers: Array<[string, string]> = [
      ["(", ")"],
      ["[", "]"],
      ["{", "}"],
      ["<", ">"],
      ["（", "）"],
      ["【", "】"],
      ["《", "》"],
    ];
    let trimmed = false;
    for (const [opener, closer] of closers) {
      if (
        url.endsWith(closer) &&
        url.split(closer).length - 1 > url.split(opener).length - 1
      ) {
        suffix = closer + suffix;
        url = url.slice(0, -1);
        trimmed = true;
        break;
      }
    }
    if (!trimmed) break;
  }
  const safeHttpUrl = normalizeHttpUrl(url);
  if (safeHttpUrl === null) return rawMatch;
  if (!resolveCliHyperlinkEnabled()) return rawMatch;
  return wrapOsc8Link(safeHttpUrl, url, suffix, brightness);
}

function wrapOsc8Link(
  uri: string,
  label: string,
  suffix: string,
  brightness: TuiBrightness,
): string {
  if (!resolveCliColorEnabled()) {
    return `\x1b]8;;${uri}\x1b\\${label}\x1b]8;;\x1b\\${suffix}`;
  }
  const linkColor = colorSeq("accent", brightness);
  return `\x1b]8;;${uri}\x1b\\\x1b[4m${linkColor}${label}${STYLE.reset}\x1b]8;;\x1b\\${suffix}`;
}

// Bare local paths (absolute / ~/ / ./ / ../ / file:// / Windows drive):
// same OSC 8 treatment so files read as links and click through the
// file-hit path. The OSC 8 URI is the path as written (click resolution
// re-validates via normalizeLocalTarget against the session cwd).
const BARE_FILE_RE =
  /(?:file:\/\/[^\s<>\"'`\[\]\u0000-\u001f\u007f-\u009f]+|~\/[^\s<>\"'`\[\]\u0000-\u001f\u007f-\u009f]+|\.{1,2}\/[^\s<>\"'`\[\]\u0000-\u001f\u007f-\u009f]+|(?<![A-Za-z0-9._~+\-])\/(?!\d+(?:\/|$))(?:[A-Za-z0-9._~+\-]+\/)+[A-Za-z0-9._~+\-]*|[A-Za-z]:\\[^\s<>\"'`\[\]\u0000-\u001f\u007f-\u009f]+)/g;
const BARE_COMBINED_RE = new RegExp(
  `(?:${BARE_URL_RE.source}|${BARE_FILE_RE.source})`,
  "gi",
);

function splitTrailingJunk(rawMatch: string): { core: string; suffix: string } {
  let core = rawMatch;
  let suffix = "";
  for (;;) {
    const stripped = core.replace(/[.,;:!?*~'"”‘。，、！？：；…」』〉]+$/, "");
    if (stripped !== core) {
      suffix = core.slice(stripped.length) + suffix;
      core = stripped;
      continue;
    }
    const closers: Array<[string, string]> = [
      ["(", ")"],
      ["[", "]"],
      ["{", "}"],
      ["<", ">"],
      ["（", "）"],
      ["【", "】"],
      ["《", "》"],
    ];
    let trimmed = false;
    for (const [opener, closer] of closers) {
      if (
        core.endsWith(closer) &&
        core.split(closer).length - 1 > core.split(opener).length - 1
      ) {
        suffix = closer + suffix;
        core = core.slice(0, -1);
        trimmed = true;
        break;
      }
    }
    if (!trimmed) break;
  }
  return { core, suffix };
}

function styleBareFilePath(rawMatch: string, brightness: TuiBrightness): string {
  const { core, suffix } = splitTrailingJunk(rawMatch);
  if (!core || core.startsWith("-")) return rawMatch;
  // Renderer has no session cwd: validate shape only (relative resolution
  // happens at click time). Reject remote file:// hosts here too.
  if (normalizeLocalTarget(core, { cwd: "/placeholder" }) === null) return rawMatch;
  if (!resolveCliHyperlinkEnabled()) return rawMatch;
  return wrapOsc8Link(core, core, suffix, brightness);
}


// Style bare URLs outside existing OSC 8 spans. Spans rendered by the
// markdown-link pass (opener ESC]8;;<uri>ST ... closer ESC]8;;ST) are
// copied verbatim, opener URI included.
function styleBareUrlsOutsideOsc8(text: string, brightness: TuiBrightness): string {
  const out: string[] = [];
  let cursor = 0;
  const oscOpen = "\x1b]8;;";
  const oscClose = "\x1b]8;;\x1b\\";
  while (cursor < text.length) {
    const openAt = text.indexOf(oscOpen, cursor);
    const sentinelAt = text.indexOf("\x00B", cursor);
    const plainEnd =
      openAt === -1
        ? sentinelAt === -1
          ? text.length
          : sentinelAt
        : sentinelAt === -1
          ? openAt
          : Math.min(openAt, sentinelAt);
    const plain = text.slice(cursor, plainEnd);
    out.push(
      plain.replace(BARE_COMBINED_RE, (match) =>
        /^https?:\/\//i.test(match)
          ? styleBareUrl(match, brightness)
          : styleBareFilePath(match, brightness),
      ),
    );
    if (plainEnd >= text.length) break;
    if (text.startsWith("\x00B", plainEnd)) {
      const sentinelEnd = text.indexOf("\x00B\x00", plainEnd + 2);
      if (sentinelEnd === -1) {
        // Phantom opener: a code/math sentinel's trailing \x00 followed by
        // a literal "B" (e.g. `code`Bold) looks like \x00B but has no
        // closing \x00B\x00. Treat those two chars as plain text (the
        // code/math restore later consumes the \x00) and keep scanning,
        // instead of abandoning styling for the rest of the line.
        // `plain` (already pushed above) ends right before the phantom;
        // append just the two phantom chars verbatim and keep scanning.
        out.push(text.slice(plainEnd, plainEnd + 2));
        cursor = plainEnd + 2;
        continue;
      }
      out.push(text.slice(plainEnd, sentinelEnd + 3));
      cursor = sentinelEnd + 3;
      continue;
    }
    if (openAt === -1) break;
    const closeAt = text.indexOf(oscClose, openAt + oscOpen.length);
    if (closeAt === -1) {
      // Unterminated opener: copy the rest verbatim rather than risk
      // styling inside a span we cannot delimit.
      out.push(text.slice(openAt));
      break;
    }
    const spanEnd = closeAt + oscClose.length;
    out.push(text.slice(openAt, spanEnd));
    cursor = spanEnd;
  }
  return out.join("");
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
const INLINE_MD_TRIGGER_RE = /[`*~[\$\\\x00]|https?:\/\/|(?:file:\/\/|~\/|\.{1,2}\/|\/(?!\d+(?:\/|$))(?:[A-Za-z0-9._~+\-]+\/)+[A-Za-z0-9._~+\-]*|[A-Za-z]:\\)/i;
const INLINE_MATH_TRIGGER_RE = /[$\\]/;
const INLINE_STYLE_AFTER_CODE_RE = /[*~\[]|https?:\/\/|(?:file:\/\/|~\/|\.{1,2}\/|\/(?!\d+(?:\/|$))(?:[A-Za-z0-9._~+\-]+\/)+[A-Za-z0-9._~+\-]*|[A-Za-z]:\\)/i;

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
      styled = styled.replace(MARKDOWN_LINK_RE, (match, text, url) => {
        if (text === undefined) return match;
        const rendered = renderMarkdownLink(text, url, brightness);
        // Rejected-link fallback is plain "text (url)" with no OSC 8; wrap
        // it in sentinels so the bare-URL pass below leaves it untouched
        // (its URL contains controls and must never be resurrected).
        // Accepted links render as OSC 8; everything else (rejected URL
        // fallback, hyperlinks disabled) is plain text that the bare pass
        // must not restyle.
        return rendered.startsWith("\x1b]8;;")
          ? rendered
          : "\x00B" + rendered + "\x00B\x00";
      });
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
    if (/https?:\/\/|file:\/\/|~\/|\.{1,2}\//.test(styled) || /\/(?:[^\s/]+\/)+/.test(styled)) {
      // Style bare URLs, but never inside an OSC 8 span rendered above
      // (markdown short links, or the plain `(url)` fallback of a rejected
      // markdown link whose URL carried controls): restyling there would
      // nest OSC 8 and resurrect the rejected target. Scan region by
      // region so spans are copied verbatim.
      styled = styleBareUrlsOutsideOsc8(styled, brightness);
    }

  }

  const afterCodeRestore = codeMask ? codeMask.restore(styled) : styled;
  const unstripped = mathMask ? mathMask.restore(afterCodeRestore) : afterCodeRestore;
  // Strip only the sentinel pairs this pass created (opener \x00B ...
  // closer \x00B\x00). A phantom \x00B from a code/math sentinel tail
  // (\x00C0\x00 + literal B) has no closer and must survive: restoring
  // it would eat the code sentinel's terminator.
  if (!unstripped.includes("\x00B\x00")) return unstripped;
  return unstripped.replace(/\x00B([\s\S]*?)\x00B\x00/g, "$1");
}
