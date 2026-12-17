import { isInternalNoticeMessage, isInternalNoticeText } from "ai/agent/dispatchIntent";
import { compactWhitespace } from "core/compactWhitespace";

const GENERATED_DIALOG_TITLE_MAX_CHARS = 28;
const FALLBACK_DIALOG_TITLE_MAX_CHARS = 24;

const WRAPPING_QUOTES_RE = /^[`"'“”‘’「」『』《》]+|[`"'“”‘’「」『』《》]+$/gu;
const TRAILING_TITLE_PUNCTUATION_RE = /[\s。！？!?；;，,、：:\-—–_…/\\|&]+$/u;
const HAS_CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff66-\uff9f\uac00-\ud7af]/u;

let cachedGraphemeSegmenter: Intl.Segmenter | null | undefined;

const getGraphemeSegmenter = (): Intl.Segmenter | null => {
  if (cachedGraphemeSegmenter === undefined) {
    cachedGraphemeSegmenter =
      typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
        ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
        : null;
  }
  return cachedGraphemeSegmenter;
};

const countCodePoints = (value: string): number => {
  let count = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i += 1;
    }
    count += 1;
  }
  return count;
};

/**
 * Truncate only when `text` exceeds `maxChars` code points.
 * - Fast path: UTF-16 length <= maxChars guarantees code points <= maxChars (zero allocation).
 * - Slow path: uses built-in `Intl.Segmenter` so emoji ZWJ / variation-selector grapheme
 *   clusters are never split mid-sequence while keeping total code points <= maxChars - 1.
 */
const truncateToMaxChars = (
  text: string,
  maxChars: number,
): { value: string; truncated: boolean } => {
  if (text.length <= maxChars) {
    return { value: text, truncated: false };
  }

  const limit = Math.max(1, maxChars - 1);
  const segmenter = getGraphemeSegmenter();
  if (segmenter) {
    let totalCodePoints = 0;
    let cutIndex = 0;
    for (const { segment, index } of segmenter.segment(text)) {
      const segCodePoints = countCodePoints(segment);
      if (totalCodePoints + segCodePoints <= limit) {
        cutIndex = index + segment.length;
      } else if (cutIndex === 0) {
        // First grapheme itself exceeds limit: still keep it intact to avoid splitting.
        cutIndex = index + segment.length;
      }
      totalCodePoints += segCodePoints;
      if (totalCodePoints > maxChars) {
        return { value: text.slice(0, cutIndex), truncated: true };
      }
    }
    return { value: text, truncated: false };
  }

  let totalCodePoints = 0;
  let cutIndex = 0;
  for (let i = 0; i < text.length; ) {
    const code = text.charCodeAt(i);
    const step =
      code >= 0xd800 && code <= 0xdbff && i + 1 < text.length &&
      text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff
        ? 2
        : 1;
    totalCodePoints += 1;
    if (totalCodePoints <= limit) {
      cutIndex = i + step;
    }
    if (totalCodePoints > maxChars) {
      return { value: text.slice(0, cutIndex), truncated: true };
    }
    i += step;
  }
  return { value: text, truncated: false };
};

const cleanTrailingPunctuation = (text: string): string => {
  let cleaned = text.trim();
  while (TRAILING_TITLE_PUNCTUATION_RE.test(cleaned)) {
    cleaned = cleaned.replace(TRAILING_TITLE_PUNCTUATION_RE, "").trim();
  }
  return cleaned;
};

const clip = (text: string, maxChars: number): string => {
  const trimmed = text.trim();
  if (!trimmed) return "";

  const isCjk = HAS_CJK_RE.test(trimmed);

  if (isCjk) {
    const { value, truncated } = truncateToMaxChars(trimmed, maxChars);
    if (!truncated) {
      return cleanTrailingPunctuation(trimmed);
    }
    const cleaned = cleanTrailingPunctuation(value);
    return cleaned ? `${cleaned}…` : "…";
  }

  // Cap split to 7 tokens so large non-CJK pastes don't allocate thousands of word slices.
  const words = trimmed.split(/\s+/, 7);
  let isTruncated = false;
  let textToClip = trimmed;

  if (words.length > 6) {
    textToClip = words.slice(0, 6).join(" ");
    isTruncated = true;
  }

  const clipped = truncateToMaxChars(textToClip, maxChars);
  if (clipped.truncated) {
    textToClip = clipped.value;
    isTruncated = true;
  }

  if (isTruncated) {
    const cleaned = cleanTrailingPunctuation(textToClip);
    return cleaned ? `${cleaned}…` : "…";
  }

  return cleanTrailingPunctuation(trimmed);
};

const toSingleLine = (value: string): string => {
  const len = value.length;
  let start = 0;
  while (start < len) {
    let end = start;
    while (end < len) {
      const code = value.charCodeAt(end);
      if (code === 10 || code === 13) break;
      end += 1;
    }
    const trimmed = value.slice(start, end).trim();
    if (trimmed) return trimmed;
    start = end + 1;
    if (
      end < len &&
      value.charCodeAt(end) === 13 &&
      start < len &&
      value.charCodeAt(start) === 10
    ) {
      start += 1;
    }
  }
  return "";
};

const stripTitleFormatting = (value: string): string =>
  value
    .replace(/^(?:[-*#>]+\s*|\d+\.\s+)/, "")
    .replace(WRAPPING_QUOTES_RE, "")
    .replace(TRAILING_TITLE_PUNCTUATION_RE, "")
    .trim();

const isClauseSeparatorColon = (line: string, index: number): boolean => {
  const ch = line[index];
  if (ch === "：") return true;
  if (ch !== ":") return false;
  const prev = line[index - 1] ?? "";
  const next = line[index + 1] ?? "";
  // Do not split URI schemes (`https://`, `http://`, `file://`, `ws://`, etc.)
  if (line.slice(index, index + 3) === "://") return false;
  // Do not split double colons (`std::vector`, IPv6 `::1`)
  if (prev === ":" || next === ":") return false;
  // Do not split Windows drive paths (`C:\...` or `C:/...`)
  if ((next === "\\" || next === "/") && /[A-Za-z]/.test(prev)) {
    return false;
  }
  // Do not split times (`16:47`) or host:port (`localhost:3000`, `127.0.0.1:8080`, `[::1]:3000`)
  if (/\d/.test(next) && /[A-Za-z0-9\]]/.test(prev)) {
    return false;
  }
  return true;
};

const pickLeadingClause = (value: string): string => {
  const firstLine = toSingleLine(value);
  if (!firstLine) return "";

  for (let index = 1; index < firstLine.length; index += 1) {
    if (!isClauseSeparatorColon(firstLine, index)) continue;
    const clause = firstLine.slice(0, index).trim();
    if (clause.length >= 4) return clause;
  }

  return firstLine;
};

const RAW_TOOL_CALL_BLOCK_RE = /<tool_call\b[\s\S]*?(?:<\/tool_call>|$)/gi;

const stripRawToolMarkup = (value: string): string =>
  value.replace(RAW_TOOL_CALL_BLOCK_RE, " ").trim();

export const normalizeDialogTitle = (
  rawTitle: unknown,
  maxChars = GENERATED_DIALOG_TITLE_MAX_CHARS
): string => {
  if (typeof rawTitle !== "string") return "";

  const withoutToolMarkup = stripRawToolMarkup(rawTitle);
  if (!withoutToolMarkup) return "";

  const normalized = stripTitleFormatting(
    compactWhitespace(toSingleLine(withoutToolMarkup))
  );
  if (!normalized) return "";

  return clip(normalized, maxChars);
};

export const buildDialogFallbackTitleFromUserInput = (
  userInput: unknown,
  maxChars = FALLBACK_DIALOG_TITLE_MAX_CHARS
): string => {
  if (typeof userInput !== "string" || isInternalNoticeText(userInput)) return "";

  const candidate = pickLeadingClause(userInput);
  return normalizeDialogTitle(candidate || userInput, maxChars);
};

export const buildDialogFallbackTitleFromMessages = (
  messages: Array<{ role?: unknown; content?: unknown; internalNotice?: unknown }>
): string => {
  for (const message of messages) {
    if (message?.role !== "user" || isInternalNoticeMessage(message)) continue;
    const title = buildDialogFallbackTitleFromUserInput(message?.content);
    if (title) return title;
  }

  return "";
};

export const resolveDialogTitle = (
  generatedTitle: unknown,
  fallbackTitle: string
): string => normalizeDialogTitle(generatedTitle) || fallbackTitle.trim();
