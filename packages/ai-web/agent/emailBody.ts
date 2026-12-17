/**
 * Email body normalization for the agent inbox page.
 *
 * Real inbound mail is stored with `text` holding the raw quoted-printable
 * source of the HTML part and `html` left empty (verified against
 * us.nolo.chat records for agent-0e95801d90-mail-steward). Rendering that
 * source straight into the UI shows `<!DOCTYPE html> ... =3D` instead of the
 * message, so every consumer normalizes here first.
 *
 * Everything in this module is pure and DOM-free: it runs during SSR too.
 */
import { asOptionalTrimmedString } from "core/optionalString";

const HEX_PAIR = /^[0-9A-Fa-f]{2}$/;

// Document-level markers or a closed block element. Deliberately NOT a bare
// `<p>`/`<div>` anywhere in the body: plain-text mail that quotes markup
// (`wrap it in <p>`, `const el = <div className="x">`) must stay plain text,
// otherwise it renders through the HTML branch and loses every newline.
const HTML_DOCUMENT_HINT = /<!doctype\s+html|<html[\s>]|<\/html\s*>|<\/body\s*>/i;
const HTML_FRAGMENT_HINT =
  /<(p|div|table|ul|ol|h[1-6]|blockquote)\b[^>]*>[\s\S]*?<\/(p|div|table|ul|ol|h[1-6]|blockquote)\s*>/i;

// Long marketing mails can be hundreds of KB of markup; the preview only ever
// needs a few hundred characters, so cap the scan instead of regex-ing it all.
const PREVIEW_SCAN_CAP = 200_000;

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

const ENTITY_MAP: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  middot: "·",
  copy: "©",
  reg: "®",
  trade: "™",
  euro: "€",
  pound: "£",
  deg: "°",
  times: "×",
  bull: "•",
};

/**
 * Decodes quoted-printable (`=3D`, `=E4=BD=A0`, soft line breaks `=\r\n`).
 * Malformed sequences are kept verbatim — never throws.
 */
export const decodeQuotedPrintable = (input: string): string => {
  if (!input || input.indexOf("=") === -1) return input;

  const bytes: number[] = [];
  const len = input.length;

  for (let index = 0; index < len; ) {
    const eqIndex = input.indexOf("=", index);
    const runEnd = eqIndex === -1 ? len : eqIndex;
    if (runEnd > index) {
      let asciiOnly = true;
      for (let i = index; i < runEnd; i += 1) {
        if (input.charCodeAt(i) >= 0x80) {
          asciiOnly = false;
          break;
        }
      }
      if (asciiOnly) {
        for (let i = index; i < runEnd; i += 1) bytes.push(input.charCodeAt(i));
      } else {
        for (const byte of utf8Encoder.encode(input.slice(index, runEnd))) {
          bytes.push(byte);
        }
      }
      index = runEnd;
      if (eqIndex === -1) break;
    }

    const next = input[index + 1];
    if (next === "\r" && input[index + 2] === "\n") {
      index += 3;
      continue;
    }
    if (next === "\n") {
      index += 2;
      continue;
    }
    const hex = input.slice(index + 1, index + 3);
    if (HEX_PAIR.test(hex)) {
      bytes.push(Number.parseInt(hex, 16));
      index += 3;
      continue;
    }
    bytes.push(0x3d);
    index += 1;
  }

  return utf8Decoder.decode(new Uint8Array(bytes));
};

const decodeEntities = (value: string): string =>
  value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body: string) => {
    if (body.startsWith("#")) {
      const isHex = body[1] === "x" || body[1] === "X";
      const code = Number.parseInt(isHex ? body.slice(2) : body.slice(1), isHex ? 16 : 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    const lower = body.toLowerCase();
    return Object.prototype.hasOwnProperty.call(ENTITY_MAP, lower) ? ENTITY_MAP[lower] : match;
  });

const collapseWhitespace = (value: string): string =>
  value.replace(/[\s\u00a0]+/g, " ").trim();

const toPreview = (value: string, maxLength: number): string => {
  const text = collapseWhitespace(decodeEntities(value));
  if (!Number.isFinite(maxLength) || maxLength <= 0 || text.length <= maxLength) return text;
  let end = Math.floor(maxLength);
  if (end > 0) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return `${text.slice(0, end).trimEnd()}…`;
};

/** True when the body is an HTML document or a closed fragment, not plain text. */
export const looksLikeHtml = (text: string): boolean => {
  const trimmed = asOptionalTrimmedString(text);
  if (!trimmed) return false;
  const scan =
    trimmed.length > PREVIEW_SCAN_CAP
      ? trimmed.slice(0, PREVIEW_SCAN_CAP)
      : trimmed;
  return HTML_DOCUMENT_HINT.test(scan) || HTML_FRAGMENT_HINT.test(scan);
};

/** Converts an HTML body to a single-line plain-text preview. */
export const htmlToPlainText = (html: string, maxLength = 240): string => {
  const scan =
    html.length > PREVIEW_SCAN_CAP ? html.slice(0, PREVIEW_SCAN_CAP) : html;
  const withoutHidden = scan
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|head|title)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/(p|div|tr|li|h[1-6]|table|blockquote)\s*>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  return toPreview(withoutHidden, maxLength);
};

export interface EmailBodySource {
  text?: string;
  html?: string;
}

export interface ResolvedEmailBody {
  /** Plain-text preview for the list row; never raw markup. */
  previewText: string;
  /** How the detail view must render `content`. */
  kind: "html" | "text";
  content: string;
}

/**
 * Picks the body to render: explicit `html` first, then `text` decoded and
 * sniffed for markup. Handles quoted-printable in both fields.
 */
export const resolveEmailBody = (email?: EmailBodySource | null): ResolvedEmailBody => {
  const rawText = email?.text ?? "";
  const rawHtml = email?.html ?? "";
  const decodedText = decodeQuotedPrintable(rawText);
  const decodedHtml = decodeQuotedPrintable(rawHtml);

  const htmlCandidate = decodedHtml.trim()
    ? decodedHtml
    : looksLikeHtml(decodedText)
      ? decodedText
      : "";

  if (htmlCandidate) {
    return {
      previewText: htmlToPlainText(htmlCandidate),
      kind: "html",
      content: htmlCandidate,
    };
  }

  const label = asOptionalTrimmedString(decodedText) ?? "";
  return {
    previewText: toPreview(label, 240),
    kind: "text",
    content: label,
  };
};

export interface EmailThemePalette {
  isDark: boolean;
  bg: string;
  text: string;
  muted: string;
  border: string;
  link: string;
  adaptDarkColors?: boolean;
}

const SAFE_CSS_COLOR = /^[#a-zA-Z0-9(),.%\s/-]+$/;
const UNSAFE_CSS_VALUE = /\b(?:url|expression)\s*\(/i;
const safeCssColor = (value: string | undefined, fallback: string): string => {
  const trimmed = value?.trim() ?? "";
  return trimmed && SAFE_CSS_COLOR.test(trimmed) && !UNSAFE_CSS_VALUE.test(trimmed)
    ? trimmed
    : fallback;
};

/**
 * Wraps an HTML email body with base typography and light/dark theme alignment
 * for sandboxed iframe (`sandbox=""`) rendering without enabling scripts.
 */
export const buildThemedEmailSrcDoc = (
  html: string,
  palette: EmailThemePalette,
): string => {
  const isDark = palette.isDark;
  const bg = safeCssColor(palette.bg, isDark ? "#14161a" : "#ffffff");
  const text = safeCssColor(palette.text, isDark ? "#e5e7eb" : "#1f2937");
  const muted = safeCssColor(palette.muted, isDark ? "#9ca3af" : "#6b7280");
  const border = safeCssColor(palette.border, isDark ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.1)");
  const link = safeCssColor(palette.link, isDark ? "#60a5fa" : "#2563eb");

  const darkOverrideCss =
    isDark && palette.adaptDarkColors !== false
      ? `
    body, body *:not(img):not(svg):not(picture):not(video):not(canvas):not(a):not(button) {
      background-color: transparent !important;
      color: ${text} !important;
      border-color: ${border} !important;
    }
    a, a * {
      color: ${link} !important;
    }
    blockquote, pre, code {
      background-color: rgba(255, 255, 255, 0.04) !important;
    }`
      : "";

  const styleBlock = `<style data-nolo-email-theme>
    :root { color-scheme: ${isDark ? "dark" : "light"}; }
    html, body {
      margin: 0 !important;
      padding: 16px 20px !important;
      background-color: ${isDark && palette.adaptDarkColors === false ? "#ffffff" : bg} !important;
      color: ${isDark && palette.adaptDarkColors === false ? "#1f2937" : text} !important;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif !important;
      font-size: 14px !important;
      line-height: 1.65 !important;
      word-break: break-word;
      overflow-wrap: anywhere;
      box-sizing: border-box;
    }
    *, *::before, *::after { box-sizing: border-box; }
    img, video, svg { max-width: 100% !important; height: auto !important; border-radius: 4px; }
    table { max-width: 100% !important; border-collapse: collapse; }
    pre, code {
      font-family: "SF Mono", Menlo, Consolas, monospace;
      font-size: 13px;
      white-space: pre-wrap;
      border-radius: 6px;
    }
    pre { padding: 10px 12px; overflow-x: auto; }
    blockquote {
      margin: 10px 0;
      padding: 4px 12px;
      border-left: 3px solid ${border};
      color: ${muted};
    }
    hr { border: 0; border-top: 1px solid ${border}; margin: 16px 0; }
    a { color: ${link}; text-decoration: underline; text-underline-offset: 2px; }
    ${darkOverrideCss}
  </style>`;

  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (match) => `${match}${styleBlock}`);
  }
  if (/<html\b[^>]*>/i.test(html)) {
    return html.replace(/<html\b[^>]*>/i, (match) => `${match}<head>${styleBlock}</head>`);
  }
  return `<!doctype html><html><head><meta charset="utf-8" />${styleBlock}</head><body>${html}</body></html>`;
};
