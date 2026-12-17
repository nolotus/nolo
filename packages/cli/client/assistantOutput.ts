import {
  classifyDiffLine,
  renderDiffLine,
  resolveTuiBrightness,
  type TuiBrightness,
} from "../tui/theme";
import { toolFamilyOf, toolLabelVariants } from "../tui/i18n";
import { boxGlyphs, displayWidth, graphemeSegmenter, resolveBoxCharset, stripAnsi } from "../tui/tuiAnsi";
import { renderMermaidBlock } from "./mermaid";
import {
  isTableRow,
  isTableSeparatorLine,
  parseMarkdownTableBlock,
  renderMarkdownTable,
} from "./markdownTable";
import { renderMathBlock } from "./mathText";
import { colorSeq, STYLE, styleInlineMarkdown } from "./inlineMarkdown";

type CodeFenceOpen = {
  char: "`" | "~";
  len: number;
  rawLang: string;
};

/**
 * CommonMark §4.5 fenced code block opener:
 * up to 3 leading spaces, 3+ backticks or tildes; backtick info strings
 * cannot contain backticks.
 */
function parseCodeFenceOpen(line: string): CodeFenceOpen | null {
  const m = line.match(/^[ ]{0,3}(`{3,}|~{3,})(.*)$/);
  if (!m) return null;
  const marker = m[1]!;
  const rest = m[2] ?? "";
  const char = marker[0] as "`" | "~";
  if (char === "`" && rest.includes("`")) return null;
  const langMatch = rest.trim().match(/^([a-zA-Z0-9+#_-]*)/);
  return {
    char,
    len: marker.length,
    rawLang: (langMatch?.[1] ?? "").toLowerCase(),
  };
}

/**
 * CommonMark §4.5 closing fence:
 * up to 3 leading spaces, same fence char with length >= opening length,
 * followed only by optional spaces/tabs.
 */
function isCodeFenceClose(line: string, char: "`" | "~", minLen: number): boolean {
  const m = line.match(/^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/);
  if (!m) return false;
  const marker = m[1]!;
  return marker[0] === char && marker.length >= minLen;
}

function isCodeFenceLine(line: string): boolean {
  return parseCodeFenceOpen(line) !== null || /^[ ]{0,3}(?:`{3,}|~{3,})[ \t]*$/.test(line);
}

// ─── Code-block syntax highlighting (line-local) ───────────────────────────
// The highlighter is deliberately LINE-LOCAL: it only ever looks at the single
// line passed to it. The streaming path emits one line at a time and a line
// can't be revised once written, so any cross-line state would desync under
// streaming. Consequences (intentional trade-offs, NOT bugs to fix):
//   - Multi-line `/* ... */` block comments: only the part after `/*` on the
//     OPENING line is treated as a comment; middle/end lines are NOT.
//   - Python `"""..."""` triple-quoted strings: same — only the opening line.
// The only cross-line state allowed is the `inFence` flag plus the current
// fence's language, both maintained across lines by FenceTracker.


export type CodeLang =
  | "js"
  | "py"
  | "sh"
  | "json"
  | "diff"
  | "ini"
  | "yaml"
  | "sql"
  | "go"
  | "rust"
  | "unknown";

/** Normalize a fence language hint or file extension into one of the supported highlight langs. */
export function normalizeCodeLang(raw: string): CodeLang {
  switch (raw.toLowerCase()) {
    case "js":
    case "jsx":
    case "ts":
    case "tsx":
    case "mjs":
    case "cjs":
    case "javascript":
    case "typescript":
      return "js";
    case "py":
    case "python":
      return "py";
    case "sh":
    case "bash":
    case "zsh":
    case "shell":
    case "console":
      return "sh";
    case "json":
    case "jsonc":
      return "json";
    case "diff":
      return "diff";
    case "ini":
    case "toml":
    case "conf":
    case "cfg":
    case "systemd":
    case "service":
    case "env":
    case "dotenv":
    case "properties":
    case "dosini":
      return "ini";
    case "yaml":
    case "yml":
      return "yaml";
    case "sql":
    case "sqlite":
    case "postgres":
    case "postgresql":
    case "mysql":
      return "sql";
    case "go":
    case "golang":
      return "go";
    case "rs":
    case "rust":
      return "rust";
    default:
      return "unknown";
  }
}

const KEYWORDS: Record<Exclude<CodeLang, "unknown" | "ini" | "yaml">, ReadonlySet<string>> = {
  js: new Set([
    "const", "let", "var", "function", "return", "if", "else", "for", "while",
    "class", "new", "await", "async", "import", "export", "from", "type",
    "interface", "extends", "implements", "null", "undefined", "true", "false",
    "readonly", "boolean", "string", "number", "void", "unknown", "never",
    "any", "as", "typeof", "keyof", "satisfies", "enum", "try", "catch",
    "throw", "switch", "case", "of", "in", "instanceof",
  ]),
  py: new Set([
    "def", "class", "return", "if", "elif", "else", "for", "while", "import",
    "from", "as", "with", "try", "except", "finally", "lambda", "None", "True",
    "False", "self",
  ]),
  sh: new Set([
    "if", "then", "else", "fi", "for", "do", "done", "while", "case", "esac",
    "function", "export", "local", "return", "source", "echo", "cd",
  ]),
  json: new Set(["true", "false", "null"]),
  diff: new Set([]),
  sql: new Set([
    "select", "from", "where", "insert", "into", "values", "update", "set",
    "delete", "create", "table", "index", "alter", "drop", "join", "left",
    "right", "inner", "outer", "on", "group", "by", "order", "limit", "offset",
    "as", "and", "or", "not", "in", "is", "null", "true", "false", "distinct",
    "case", "when", "then", "else", "end", "with", "union", "having",
  ]),
  go: new Set([
    "func", "package", "import", "return", "if", "else", "for", "range",
    "switch", "case", "default", "struct", "interface", "type", "var", "const",
    "defer", "go", "chan", "select", "map", "nil", "true", "false", "make",
  ]),
  rust: new Set([
    "fn", "let", "mut", "pub", "use", "mod", "struct", "enum", "impl", "trait",
    "for", "while", "loop", "if", "else", "match", "return", "async", "await",
    "const", "static", "type", "where", "self", "Self", "true", "false", "Some", "None", "Ok", "Err",
  ]),
};

// A single "segment" is a maximal run of plain (non-string, non-comment) text
// between string/comment regions. We collect string+comment regions first, then
// scan the gaps for keywords/numbers. This ordering is what keeps `"def"` from
// being colored as a keyword — strings are carved out before keyword matching.
export type Region = { start: number; end: number; kind: "string" | "comment" };

/** Find string and comment regions in a line for the given language. */
export function scanStringCommentRegions(line: string, lang: CodeLang): Region[] {
  const regions: Region[] = [];
  const n = line.length;
  let i = 0;
  // sh and py use `#` for comments; js and json use `//`. We only recognize the
  // line-comment form (line-local: no block-comment state).
  const commentMarkers: string[] =
    lang === "py" || lang === "sh" || lang === "yaml"
      ? ["#"]
      : lang === "ini"
        ? ["#", ";"]
        : lang === "sql"
          ? ["--"]
          : ["//"];
  while (i < n) {
    const ch = line[i];
    // Strings: ', ", ` (js only for backtick). Pair on the same line; an
    // unclosed quote runs to end-of-line.
    if (ch === "'" || ch === '"' || (lang === "js" && ch === "`")) {
      const quote = ch;
      const start = i;
      i += 1;
      while (i < n) {
        if (line[i] === "\\") {
          i += 2; // skip escaped char
          continue;
        }
        if (line[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      regions.push({ start, end: i, kind: "string" });
      continue;
    }
    // Comments: highest priority once we hit a marker outside a string.
    let matched = false;
    for (const marker of commentMarkers) {
      if (line.startsWith(marker, i)) {
        regions.push({ start: i, end: n, kind: "comment" });
        i = n;
        matched = true;
        break;
      }
    }
    if (matched) continue;
    i += 1;
  }
  // Regions are produced in increasing start order by construction.
  return regions;
}

export function detectCodeLangFromPath(filePath?: string): CodeLang {
  if (!filePath) return "unknown";
  const ext = filePath.split(".").pop() ?? "";
  return normalizeCodeLang(ext);
}

/**
 * Highlight a single code line with theme tokens. Line-local only.
 * `lang === "unknown"` returns the EXACT pre-change result (whole line in info),
 * so unannotated code blocks are byte-identical to before — zero regression.
 */
function highlightIniLine(line: string, brightness: TuiBrightness): string {
  const chrome = colorSeq("chrome", brightness);
  const success = colorSeq("success", brightness);
  const warning = colorSeq("warning", brightness);
  const reset = STYLE.reset;
  if (/^\s*[#;]/.test(line)) {
    return `${chrome}${line}${reset}`;
  }
  const section = line.match(/^(\s*)(\[[^\]]+\])(.*)$/);
  if (section) {
    const [, indent, header, rest] = section;
    const tail = rest ? `${chrome}${rest}${reset}` : "";
    return `${indent}${success}${header}${reset}${tail}`;
  }
  const kv = line.match(/^(\s*)([^=\s][^=]*?)(\s*=\s*)(.*)$/);
  if (kv) {
    const [, indent, key, eq, val] = kv;
    const commentIdx = val.search(/\s+[#;]/);
    if (commentIdx >= 0) {
      const valuePart = val.slice(0, commentIdx);
      const commentPart = val.slice(commentIdx);
      return `${indent}${key}${eq}${warning}${valuePart}${reset}${chrome}${commentPart}${reset}`;
    }
    return `${indent}${key}${eq}${warning}${val}${reset}`;
  }
  return line;
}

function highlightYamlLine(line: string, brightness: TuiBrightness): string {
  const chrome = colorSeq("chrome", brightness);
  const accent = colorSeq("accent", brightness);
  const success = colorSeq("success", brightness);
  const warning = colorSeq("warning", brightness);
  const reset = STYLE.reset;
  if (/^\s*#/.test(line)) {
    return `${chrome}${line}${reset}`;
  }
  const kv = line.match(/^(\s*(?:-\s+)?)([^:#\n]+?)(:)(\s*)(.*)$/);
  if (kv) {
    const [, lead, key, colon, space, rest] = kv;
    let styledRest = rest;
    if (rest) {
      if (/^#/.test(rest)) {
        styledRest = `${chrome}${rest}${reset}`;
      } else if (/^["'].*["']$/.test(rest)) {
        styledRest = `${success}${rest}${reset}`;
      } else if (/^(?:true|false|null|~|-?\d+(?:\.\d+)?)$/.test(rest)) {
        styledRest = `${warning}${rest}${reset}`;
      }
    }
    return `${lead}${accent}${key}${reset}${colon}${space}${styledRest}`;
  }
  return line;
}

export function highlightCodeLine(line: string, lang: CodeLang, brightness: TuiBrightness): string {
  if (lang === "unknown") {
    // Unannotated / text fences stay in the terminal's crisp default foreground
    // instead of washing the whole block in dim cyan (`info`).
    return line;
  }
  if (lang === "diff") {
    // Shared classification + renderer with renderDiffCodeBlock so streamed
    // lines and a full redraw paint identically. renderDiffLine resolves its
    // own env/brightness (same source as the `brightness` arg here) and resets
    // with \x1b[0m so the background tint never leaks to the next line.
    return renderDiffLine({ kind: classifyDiffLine(line), text: line, colorEnabled: true });
  }
  if (lang === "ini") {
    return highlightIniLine(line, brightness);
  }
  if (lang === "yaml") {
    return highlightYamlLine(line, brightness);
  }
  const regions = scanStringCommentRegions(line, lang);
  const keywords = KEYWORDS[lang];
  const caseInsensitive = lang === "sql";
  const accent = colorSeq("accent", brightness);
  const info = colorSeq("info", brightness);
  const success = colorSeq("success", brightness);
  const warning = colorSeq("warning", brightness);
  const chrome = colorSeq("chrome", brightness);
  const reset = STYLE.reset;
  const highlightTypes = lang === "js" || lang === "go" || lang === "rust";

  const out: string[] = [];
  let cursor = 0;
  for (const region of regions) {
    // Plain gap before this region: scan for keywords + PascalCase types + numbers, default foreground.
    if (region.start > cursor) {
      out.push(
        emitPlainGap(line.slice(cursor, region.start), keywords, accent, warning, reset, caseInsensitive, highlightTypes ? info : undefined),
      );
    }
    const text = line.slice(region.start, region.end);
    if (region.kind === "string") {
      out.push(`${success}${text}${reset}`);
    } else {
      out.push(`${chrome}${text}${reset}`);
    }
    cursor = region.end;
  }
  // Trailing plain gap after the last region.
  if (cursor < line.length) {
    out.push(
      emitPlainGap(line.slice(cursor), keywords, accent, warning, reset, caseInsensitive, highlightTypes ? info : undefined),
    );
  }
  return out.join("");
}

const PASCAL_TYPE_RE = /^[A-Z][A-Za-z0-9_]*[a-z][A-Za-z0-9_]*$/;

/** Emit a plain (non-string, non-comment) gap: keywords→accent, PascalCase types→info, numbers→warning, else→default foreground. */
function emitPlainGap(
  text: string,
  keywords: ReadonlySet<string>,
  accent: string,
  warning: string,
  reset: string,
  caseInsensitive = false,
  typeColor?: string,
): string {
  // Only match keywords, PascalCase type names, and numbers; ordinary identifiers,
  // spaces, and punctuation stay in the terminal's default foreground.
  const parts: string[] = [];
  const re = /([A-Za-z_]\w*)|(\d+(?:\.\d+)?)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[1] !== undefined) {
      const word = m[1];
      if (keywords.has(caseInsensitive ? word.toLowerCase() : word)) {
        if (m.index > last) parts.push(text.slice(last, m.index));
        parts.push(`${accent}${word}${reset}`);
      } else if (typeColor && PASCAL_TYPE_RE.test(word)) {
        if (m.index > last) parts.push(text.slice(last, m.index));
        parts.push(`${typeColor}${word}${reset}`);
      } else {
        continue;
      }
    } else if (m[2] !== undefined) {
      if (m.index > last) parts.push(text.slice(last, m.index));
      parts.push(`${warning}${m[2]}${reset}`);
    }
    last = re.lastIndex;
  }
  if (last === 0) return text;
  if (last < text.length) parts.push(text.slice(last));
  return parts.join("");
}

// ─── List rendering ─────────────────────────────────────────────────────────
// Normalize markdown list markers so bullet style stays consistent and
// indentation is preserved across levels. We keep the original leading
// whitespace as the indentation (it's what AI models produce), and only
// swap the marker.
//   "- item"   / "* item"  / "+ item"  →  "• item"
//   "1. item" / "2. item"             →  "1. item"  (keep number)
//   "- [ ] item"                      →  "☐ item"
//   "- [x] item"                      →  "☑ item"
// Nested lists keep their leading spaces, so multi-level structure is visible.
const UNORDERED_LIST_RE = /^(\s*)([-*+])\s+(.+)$/;
const ORDERED_LIST_RE = /^(\s*)(\d+)\.\s+(.+)$/;
const TASK_LIST_RE = /^(\s*)([-*+])\s+\[([ xX])\]\s+(.+)$/;

/**
 * CommonMark thematic break pattern: at least 3 matching characters (---, ***, ___)
 * optionally separated by horizontal whitespace. Characters may not be mixed.
 * CommonMark spec: up to 3 leading spaces are permitted (4+ spaces is an indented code block).
 */
const THEMATIC_BREAK_PATTERN = "(?:(-[ \\t]*){3,}|(\\*[ \\t]*){3,}|(_[ \\t]*){3,})";
const THEMATIC_BREAK_RE = new RegExp(`^[ ]{0,3}${THEMATIC_BREAK_PATTERN}$`);
const THEMATIC_BREAK_BEFORE_RE = new RegExp(`([^\\n])\\n([ ]{0,3}${THEMATIC_BREAK_PATTERN})$`, "gm");
const THEMATIC_BREAK_AFTER_RE = new RegExp(`^([ ]{0,3}${THEMATIC_BREAK_PATTERN})\\n(?!\\n)`, "gm");

function normalizeListLine(line: string): string {
  // CommonMark: Thematic break has higher precedence than list item marker.
  if (THEMATIC_BREAK_RE.test(line)) {
    return line;
  }
  // Task list: "- [ ] item" / "- [x] item" → "☐ item" / "☑ item"
  const task = line.match(TASK_LIST_RE);
  if (task) {
    const checked = task[3] === "x" || task[3] === "X";
    return `${task[1]}${checked ? "☑" : "☐"} ${task[4]}`;
  }
  const unordered = line.match(UNORDERED_LIST_RE);
  if (unordered) {
    return `${unordered[1]}• ${unordered[3]}`;
  }
  // Ordered list: keep the number but ensure consistent ". " spacing.
  const ordered = line.match(ORDERED_LIST_RE);
  if (ordered) {
    return `${ordered[1]}${ordered[2]}. ${ordered[3]}`;
  }
  return line;
}

const TOOL_TREE_HEADER_RE = /^(?:▸|•|●)\s+(.+?)\s+\((\d+)\)(?:\s+·)?\s+(.*?)(?:\s{2}✓)?$/;
const TOOL_SINGLE_RE = /^▸\s+(.+?)(?:\s+·\s+(.*?))?(?:\s{2}(✓|✗|!)(?:\s+(.*))?)$/;
const TOOL_UNIFIED_LINE_RE = /^(●|✗|!)\s+(.+)$/;
const TOOL_DETAIL_INDENT_RE = /^  (?:▎|\||◎|◦|★|…|● |✓ )/;

function plainToolLine(line: string) {
  return stripAnsi(line);
}

function isUnifiedToolHeaderLine(line: string): boolean {
  return TOOL_UNIFIED_LINE_RE.test(plainToolLine(line));
}

function isToolDetailLine(line: string): boolean {
  return TOOL_DETAIL_INDENT_RE.test(plainToolLine(line));
}

function isAnyToolLine(line: string): boolean {
  const plain = plainToolLine(line);
  return (
    isUnifiedToolHeaderLine(plain) ||
    isToolDetailLine(plain) ||
    isToolSingleLine(plain) ||
    isToolTreeHeaderLine(plain) ||
    /^(?:▸|✦)\s+/.test(plain)
  );
}

/**
 * Tree group labels are matched in EVERY locale, not just the active one.
 * A tree row carries the spelling it was rendered with, so recognizing it by
 * the current locale alone made `/lang` switches (and the repaint that follows)
 * silently demote existing tool groups to ordinary bullets — losing both the
 * group label weight and the inter-group breathing row. The set is closed:
 * toolOutput's treeKind only ever emits these four labels.
 */
const TOOL_TREE_GROUP_LABELS = new Set(
  ["execShell", "readFile", "fetchWebpage", "exa_search"].flatMap((name) => {
    const fam = toolFamilyOf(name);
    return [
      fam.icon,
      fam.en,
      fam.zh,
      ...toolLabelVariants(name),
    ];
  }),
);

function isKnownToolGroupLabel(label: string): boolean {
  return TOOL_TREE_GROUP_LABELS.has(label);
}

function toolTreeHeaderMatch(line: string): RegExpMatchArray | null {
  const match = plainToolLine(line).match(TOOL_TREE_HEADER_RE);
  return match && isKnownToolGroupLabel(match[1]) ? match : null;
}

function isToolTreeHeaderLine(line: string): boolean {
  return toolTreeHeaderMatch(line) !== null;
}

function isToolSingleLine(line: string): boolean {
  return TOOL_SINGLE_RE.test(plainToolLine(line));
}

/**
 * 顶层工具行的分组键。
 *
 * flat 行（▸ <label> · <gist>  ✓）→ "flat:<label>"；树头（• <Label> (n)）→
 * "tree:<Label>"。摘要行携带完整的 item 列表。
 *
 * flat 与 tree 用不同命名空间：同一工具的 flat 行与它的树块仍然是两个分组。
 */
function toolGroupKeyOf(line: string): string | null {
  const plain = plainToolLine(line);
  const flat = plain.match(TOOL_SINGLE_RE);
  if (flat) {
    const label = (flat[1] ?? "").trim();
    return label ? `flat:${label}` : null;
  }
  const header = toolTreeHeaderMatch(plain);
  if (header) {
    const label = (header[1] ?? "").trim();
    return label ? `tree:${label}` : null;
  }
  return null;
}

/**
 * 「工具行 ↔ 工具行」相邻对的分组边界判定。
 *
 * 统一工具节奏类（0 空行）：任意连续工具头行与缩进详情/diff 行（`  ▎`, `  ◎`,
 * `  ◦`, `  ★`, `  …`）之间保持紧贴；仅在工具块 ↔ 正文/标题/表格/围栏边界留 1 行呼吸。
 */
function toolRowBoundary(cur: string, next: string): boolean | null {
  if (isAnyToolLine(cur) && isAnyToolLine(next)) return false;
  return null;
}

function detectUnifiedDotKind(rawLine: string, plainMarker: string, brightness: TuiBrightness): "ok" | "error" | "action" {
  if (plainMarker === "✗") return "error";
  if (plainMarker === "!") return "action";
  const prefix = rawLine.slice(0, rawLine.indexOf("●"));
  if (prefix) {
    const dangerSeq = colorSeq("danger", brightness);
    const warningSeq = colorSeq("warning", brightness);
    if (dangerSeq && prefix.includes(dangerSeq)) return "error";
    if (warningSeq && prefix.includes(warningSeq)) return "action";
    if (/\x1b\[31m/.test(prefix)) return "error";
    if (/\x1b\[33m/.test(prefix)) return "action";
  }
  return "ok";
}

function styleDiffStatsSpan(stats: string, brightness: TuiBrightness): string {
  const chrome = colorSeq("chrome", brightness);
  const success = colorSeq("success", brightness);
  const danger = colorSeq("danger", brightness);
  const match = stats.match(/^\(([^)]+)\)$/);
  if (!match) return `${chrome}${stats}${STYLE.reset}`;
  const parts = match[1]!.split(", ").map((part) => {
    if (part.startsWith("+")) return `${success}${part}${STYLE.reset}`;
    if (part.startsWith("-")) return `${danger}${part}${STYLE.reset}`;
    return `${chrome}${part}${STYLE.reset}`;
  });
  return `${chrome}(${STYLE.reset}${parts.join(`${chrome}, ${STYLE.reset}`)}${chrome})${STYLE.reset}`;
}

function styleUnifiedToolBody(
  body: string,
  kind: "ok" | "error" | "action",
  brightness: TuiBrightness,
): string {
  const chrome = colorSeq("chrome", brightness);
  const muted = colorSeq("muted", brightness);
  const danger = colorSeq("danger", brightness);
  const warning = colorSeq("warning", brightness);
  const dotColor = kind === "ok" ? colorSeq("success", brightness) : kind === "error" ? danger : warning;
  const dot = `${dotColor}●${STYLE.reset}`;

  // Split verb (`🤖 Read agent`, `🤖 智能体`, `修改`, `Edit`, etc.) from remainder.
  const verbMatch = body.match(/^(🤖\s+(?:Read agent|Start agent|Agents|读取智能体|启动智能体|智能体|\S+)|\S+)(?:\s+(.*))?$/);
  const verb = verbMatch?.[1] ?? body;
  let rest = verbMatch?.[2] ?? "";

  if (!rest) {
    return `${dot} ${STYLE.bold}${verb}${STYLE.reset}`;
  }

  // Extract trailing error/action reason after the last ` · ` for failed/action rows.
  let reasonPart = "";
  if (kind !== "ok") {
    const sepIdx = rest.lastIndexOf(" · ");
    if (sepIdx >= 0) {
      const reason = rest.slice(sepIdx + 3);
      rest = rest.slice(0, sepIdx);
      const reasonColor = kind === "error" ? danger : warning;
      reasonPart = `${chrome} · ${STYLE.reset}${reasonColor}${reason}${STYLE.reset}`;
    } else if (rest.startsWith("· ")) {
      const reason = rest.slice(2);
      rest = "";
      const reasonColor = kind === "error" ? danger : warning;
      reasonPart = `${chrome} · ${STYLE.reset}${reasonColor}${reason}${STYLE.reset}`;
    }
  }

  // Extract trailing chrome metadata: ` · <stats/duration/hint>` or trailing `(72 B)` / `(Ctrl+O ...)`.
  let metaPart = "";
  if (rest.startsWith("· ")) {
    metaPart = `${chrome} ${rest}${STYLE.reset}`;
    rest = "";
  } else {
    const trailingMeta = rest.match(/^(.*?)(\s+·\s+.+)$/);
    if (trailingMeta) {
      rest = trailingMeta[1]!;
      metaPart = `${chrome}${trailingMeta[2]}${STYLE.reset}`;
    }
  }
  const trailingParen = rest.match(/^(.*?)(\s+\((?:\d+(?:\.\d+)?\s*(?:B|KB|MB)|Ctrl\+O[^)]*)\)|\s*（Ctrl\+O[^）]*）)$/);
  if (trailingParen) {
    rest = trailingParen[1]!;
    metaPart = `${chrome}${trailingParen[2]}${STYLE.reset}${metaPart}`;
  }

  // Extract inline diff stats `(+N, -M)` before metadata.
  let statsPart = "";
  const statsMatch = rest.match(/^(.*?)\s+(\([+-]\d+(?:,\s*-\d+)?\))$/);
  if (statsMatch) {
    rest = statsMatch[1]!;
    statsPart = ` ${styleDiffStatsSpan(statsMatch[2]!, brightness)}`;
  }

  const targetPart = rest ? ` ${muted}${rest}${STYLE.reset}` : "";
  return `${dot} ${STYLE.bold}${verb}${STYLE.reset}${targetPart}${statsPart}${metaPart}${reasonPart}`;
}

function statusColorSeq(marker: string, brightness: TuiBrightness): string {
  if (marker === "✓") return colorSeq("success", brightness);
  if (marker === "✗") return colorSeq("danger", brightness);
  return colorSeq("warning", brightness);
}

/**
 * Tool activity is lower-priority than assistant prose, but its own hierarchy
 * still needs to be scannable. The renderer uses distance for grouping and
 * brightness for depth: group label > leaf/detail > metadata; only failures
 * and warnings are allowed to demand attention with status color.
 */
function styleToolDetailSegments(
  detail: string,
  muted: string,
  chrome: string,
): string {
  // Split trailing runtime stats (`· 19 lines`, `· 12 bytes written`, etc.)
  // so the primary operand/summary stays clear in `muted` while metadata recedes.
  const metaMatch = detail.match(/^(.*?)(\s+·\s+(?:\d+\s+(?:lines?|bytes?\s+written|replacements?|matches?)(?:\s+·\s+truncated)?|truncated))$/);
  if (!metaMatch) {
    return `${muted}${detail}${STYLE.reset}`;
  }
  return `${muted}${metaMatch[1]}${STYLE.reset}${chrome}${metaMatch[2]}${STYLE.reset}`;
}

function styleTuiToolLine(line: string, brightness: TuiBrightness): string | null {
  const plain = plainToolLine(line);
  const chrome = colorSeq("chrome", brightness);
  const muted = colorSeq("muted", brightness);
  const danger = colorSeq("danger", brightness);

  // New unified `● ` (and NO_COLOR `✗ ` / `! `) tool lines.
  const unified = plain.match(TOOL_UNIFIED_LINE_RE);
  if (unified) {
    const [, marker, body] = unified;
    const kind = detectUnifiedDotKind(line, marker!, brightness);
    return styleUnifiedToolBody(body!, kind, brightness);
  }

  // Legacy `▸` / `•` tree header and single lines (preserved for historical transcripts).
  const header = toolTreeHeaderMatch(plain);
  if (header) {
    const glyph = plain.startsWith("•") ? "•" : "▸";
    return `${chrome}${glyph}${STYLE.reset} ${STYLE.bold}${muted}${header[1]}${STYLE.reset} ${chrome}(${header[2]})${STYLE.reset} ${chrome}·${STYLE.reset} ${muted}${header[3]}${STYLE.reset}  ${statusColorSeq("✓", brightness)}✓${STYLE.reset}`;
  }

  const single = plain.match(TOOL_SINGLE_RE);
  if (single) {
    const [, label, detail, marker, statusDetail] = single;
    const isError = marker === "✗";
    const labelColor = isError ? danger : muted;
    let rendered = `${chrome}▸${STYLE.reset} ${STYLE.bold}${labelColor}${label}${STYLE.reset}`;
    if (detail) {
      rendered += ` ${chrome}·${STYLE.reset} ${styleToolDetailSegments(detail, muted, chrome)}`;
    }
    rendered += `  ${statusColorSeq(marker, brightness)}${marker}${STYLE.reset}`;
    if (statusDetail) {
      if (isError) {
        rendered += ` ${danger}${statusDetail}${STYLE.reset}`;
      } else {
        rendered += ` ${chrome}${statusDetail}${STYLE.reset}`;
      }
    }
    return rendered;
  }

  return null;
}

/**
 * polishAssistantStructure 的列表↔prose 呼吸空行判定（H1 splice 守卫用）。
 * 判定必须作用在 convertMarkdownTablesForTerminal 的行归一化之后
 * （"- item" 会先被改写成 "• item" 才参与 LIST_LIKE 匹配）。
 */
export function isPolishListLikeLine(line: string): boolean {
  return LIST_LIKE_RE_FOR_GUARD.test(normalizeListLine(plainToolLine(line)));
}

const LIST_LIKE_RE_FOR_GUARD =
  /^\s*(?:•|◦|☐|☑|\d+\.)\s|^\s*[\u2460-\u2473]|^\s*[├└]─{1,2}\s|^\s*(?:▸|●|✦|✗|!)\s|^  (?:▎|│|\||◎|◦|★|…|● |✓ )/;

/**
 * 围栏内部的行在 polish 里被遮罩成 \x00F<n>\x00 哨兵。
 * 呼吸判定必须整块跳过：哨兵与围栏标记相邻时若当成普通 prose，
 * 会在代码块内部（最后一行代码与闭围栏之间）插进一个空行。
 */
const TABLE_MASK_SENTINEL_RE = /^\x00T(\d+)\x00$/;

function isPolishFenceInteriorLine(line: string): boolean {
  return /^\x00F\d+\x00$/.test(line);
}

/** 标题层级（1-6）；非标题返回 null。剥掉 ANSI 后判定。 */
export function polishHeadingLevel(line: string): number | null {
  const match = stripAnsi(line).match(/^(#{1,6})\s/);
  return match ? match[1]!.length : null;
}

export function isPolishHeadingLine(line: string): boolean {
  return polishHeadingLevel(line) !== null;
}

/**
 * 引导句：以全角/半角冒号结尾的 prose 行（"实现要点："）。
 * 它直接引出紧随其后的列表，所以两者之间不插呼吸空行。
 */
export function isPolishIntroLine(line: string): boolean {
  const plain = stripAnsi(line).trimEnd();
  return plain.endsWith("：") || plain.endsWith(":");
}

/**
 * polish 呼吸规则：cur/next 相邻两行之间是否会插入空行。
 * 与 polishAssistantStructure 的逐对判定严格对齐（blank 两侧不插），
 * 也是流式路径 needsListProseBreath 的单一事实来源。
 *
 * 层级由距离表达：围栏进出、工具组、列表↔prose 各 1 行；
 * 引导句→列表、标题→自己的正文（H1/H2 由标题规则单独补行）为 0 行。
 */
export function polishBreathInsertsBlankBetween(cur: string, next: string): boolean {
  if (cur === "" || next === "") return false;
  // 围栏内部（遮罩行）不参与呼吸。
  if (isPolishFenceInteriorLine(cur) || isPolishFenceInteriorLine(next)) {
    return false;
  }
  // 引导句直接引出列表：贴紧。
  if (isPolishIntroLine(cur) && isPolishListLikeLine(next)) return false;
  // 标题空行由标题正则单独负责：标题贴紧自己的正文；
  // 标题上方那 1 行也只由正则补，避免这里再插一行。
  if (isPolishHeadingLine(cur) || isPolishHeadingLine(next)) return false;
  // 代码/mermaid 围栏进出各 1 行（空围栏的两个标记之间不插）。
  if (isCodeFenceLine(cur) !== isCodeFenceLine(next)) return true;
  // A window's indented collapse hint is a continuation, not prose after a ▸ bullet.
  if (plainToolLine(cur).startsWith("▸ ") && plainToolLine(next).startsWith("  …")) return false;
  // 工具分组边界优先于通用列表/散文规则：同一组的工具行紧贴，不同组之间
  // 留一行呼吸（flat 行换 label、树叶之后接新的工具行）。
  const toolBoundary = toolRowBoundary(cur, next);
  if (toolBoundary !== null) return toolBoundary;
  return isPolishListLikeLine(cur) !== isPolishListLikeLine(next);
}

function convertMarkdownTablesInternal(
  text: string,
  options: { width?: number; collectMasks?: string[] } = {},
) {
  const lines = text.split("\n");
  const out: string[] = [];
  let activeFence: { char: "`" | "~"; len: number } | null = null;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (activeFence !== null) {
      if (isCodeFenceClose(line, activeFence.char, activeFence.len)) {
        activeFence = null;
      }
      out.push(line);
      continue;
    }
    const open = parseCodeFenceOpen(line);
    if (open !== null) {
      activeFence = { char: open.char, len: open.len };
      out.push(line);
      continue;
    }
    const next = lines[index + 1] ?? "";
    if (isTableRow(line) && isTableSeparatorLine(next)) {
      // 收集完整表格块：header + 分隔行 + 连续 body 行。
      const block: string[] = [line, next];
      let cursor = index + 2;
      while (
        cursor < lines.length &&
        isTableRow(lines[cursor] ?? "") &&
        !isTableSeparatorLine(lines[cursor] ?? "")
      ) {
        block.push(lines[cursor] ?? "");
        cursor += 1;
      }
      index = cursor - 1; // 外层 for 会 += 1
      const table = parseMarkdownTableBlock(block);
      const hasBody = table !== null && table.rows.length > 0;
      if (table && hasBody) {
        // 真实框线表（超宽自动压缩列宽 + 软换行，极窄降级为记录卡片）。
        // 宽度/主题在此解析，/theme 切换后重绘自动跟随。
        const rendered = renderMarkdownTable(
          table,
          options.width ? { width: options.width } : undefined,
        );
        if (options.collectMasks) {
          const id = options.collectMasks.length;
          options.collectMasks.push(rendered);
          out.push(`\x00T${id}\x00`);
        } else {
          out.push(rendered);
        }
        if (out[out.length - 1] !== "") out.push("");
      } else {
        // 退化块（header-only / 无 body）：整块保持原样，避免空表格。
        for (const l of block) out.push(l);
      }
      continue;
    }
    out.push(normalizeListLine(line));
  }

  return out.join("\n");
}

export function convertMarkdownTablesForTerminal(
  text: string,
  options: { width?: number } = {},
) {
  return convertMarkdownTablesInternal(text, options);
}

function polishAssistantStructureInternal(
  text: string,
  options: { trimEdges?: boolean; width?: number; keepTableMasks?: boolean } = {},
): { text: string; maskedTables: string[] } {
  // Drop NUL before masking. The fence/table masks below encode interior lines
  // as \x00F<n>\x00 / \x00T<n>\x00, so text that already contained a literal
  // \x00 could be mistaken for a sentinel and restored as the wrong line.
  const sanitized = text.replace(/\r\n/g, "\n").replace(/\x00/g, "");
  const maskedTables: string[] = [];
  const converted = convertMarkdownTablesInternal(sanitized, {
    width: options.width,
    collectMasks: options.keepTableMasks ? maskedTables : undefined,
  });
  const lines = converted.split("\n");

  // 遮罩：逐行扫描并标记围栏内部（遵循 CommonMark 围栏字符与长度配对）。
  // 围栏标记行本身不属于围栏内部内容，保持参与围栏外逻辑；
  // 而开围栏与闭围栏之间的行被判定为围栏内部，替换为形如 \x00F<n>\x00 的非空哨兵串，
  // 避免匹配标题加空行正则，且防止围栏内连续空行被正则压缩。
  let activeFence: { char: "`" | "~"; len: number } | null = null;
  const maskedLines = lines.map((line, index) => {
    if (activeFence !== null) {
      if (isCodeFenceClose(line, activeFence.char, activeFence.len)) {
        activeFence = null;
        return line;
      }
      return `\x00F${index}\x00`;
    }
    const open = parseCodeFenceOpen(line);
    if (open !== null) {
      activeFence = { char: open.char, len: open.len };
      return line;
    }
    return line;
  });

  const afterHeading = maskedLines
    .join("\n")
    // Blank line before a heading, and one after it. Only the "before" half
    // existed, so a heading sat flush against its own body text and sections
    // ran together — the breathing room is what makes the structure scannable
    // once the heading itself is just colored text with no "###" marker left.
    // Level hierarchy: H1/H2 are document sections and keep a row on both
    // sides; H3-H6 are labels for the block they introduce, so they keep the
    // row above and stay glued to their own body instead of pushing it away.
    .replace(/([^\n])\n(#{1,6} )/g, "$1\n\n$2")
    .replace(/^(#{1,2} .+)\n(?!\n)/gm, "$1\n\n")
    // 分割线前后保证有干净的空行呼吸（仅匹配最多 3 空格缩进的合法分割线）
    .replace(THEMATIC_BREAK_BEFORE_RE, "$1\n\n$2")
    .replace(THEMATIC_BREAK_AFTER_RE, "$1\n\n")
    // Paragraph rhythm: one blank row is a paragraph break; a second blank row
    // carries no extra meaning on a terminal and only pushes content apart.
    // Fence interiors are masked above, so their blank lines are untouched.
    .replace(/\n{3,}/g, "\n\n");

  // List/prose and tool/prose breathing: outside a work block, distance carries
  // hierarchy. A completed summary followed by another
  // tool group gets one separating row; tool work and assistant prose also get
  // one row so the final answer cannot visually merge into the activity log.
  const headingLines = afterHeading.split("\n");
  const breathed: string[] = [];
  let inToolBlock = false;
  for (let i = 0; i < headingLines.length; i++) {
    const cur = headingLines[i]!;
    const curPlain = plainToolLine(cur);
    if (isAnyToolLine(curPlain)) {
      inToolBlock = true;
    } else if (inToolBlock && /^  \s*\S/.test(curPlain)) {
      // Indented expanded child detail (e.g. `  ├─ ...`, `  └─ $ ...`, or continuation lines) stays in the tool block.
    } else {
      inToolBlock = false;
    }
    breathed.push(cur);
    const next = headingLines[i + 1];
    if (next === undefined) continue;
    const nextPlain = plainToolLine(next);
    const nextIsToolChild = inToolBlock && /^  \s*\S/.test(nextPlain);
    if (inToolBlock && (nextIsToolChild || isAnyToolLine(nextPlain))) {
      // 0 blank lines inside a tool block (parent ↔ expanded child ↔ next tool row).
      continue;
    }
    if (inToolBlock && nextPlain !== "" && !isPolishFenceInteriorLine(next) && !isPolishHeadingLine(next)) {
      // Tool block (including expanded child) → prose/table/fence gets 1 breathing row.
      breathed.push("");
      continue;
    }
    if (polishBreathInsertsBlankBetween(cur, next)) breathed.push("");
  }
  const polishedMasked = breathed.join("\n");

  // 还原：将围栏哨兵串按行号还原为原始围栏行
  const polished = polishedMasked.replace(
    /\x00F(\d+)\x00/g,
    (_, id) => lines[Number(id)] ?? ""
  );

  // Streamed per-line blocks must keep their indentation (bullets, list items);
  // only whole-message formatting trims outer whitespace.
  return {
    text: options.trimEdges === false ? polished : polished.trim(),
    maskedTables,
  };
}

export function polishAssistantStructure(
  text: string,
  options: { trimEdges?: boolean; width?: number } = {}
) {
  return polishAssistantStructureInternal(text, options).text;
}

function styleRichMarkdownLine(line: string, brightness: TuiBrightness) {
  const toolLine = styleTuiToolLine(line, brightness);
  if (toolLine !== null) return toolLine;

  const heading = line.match(/^(#{1,6})\s+(.+)$/);
  if (heading) {
    const level = heading[1].length;
    const title = heading[2];
    // High-contrast heading hierarchy:
    //   H1  → bold + underline in crisp default foreground
    //   H2  → bold in crisp default foreground
    //   H3+ → subtle chrome ▪ marker + bold in crisp default foreground
    const headingPrefix =
      level === 1
        ? `${STYLE.bold}\x1b[4m`
        : `${STYLE.bold}`;
    const styledTitle = styleInlineMarkdown(title, brightness)
      .split(STYLE.reset)
      .join(`${STYLE.reset}${headingPrefix}`);
    const marker = level >= 3 ? `${colorSeq("chrome", brightness)}▪${STYLE.reset} ` : "";
    return `${marker}${headingPrefix}${styledTitle}${STYLE.reset}`;
  }
  // 状态行弱化：repo 规范强制每条回复首句是"进入 nolo-plan…"，连续多条
  // 回复堆叠时视觉噪声大。把它降级成 chrome 的弱化行，和正文拉开
  // 层级（不叠 STYLE.dim，避免在暗色 chrome 上双重减亮）。
  if (line.startsWith("进入 nolo-plan")) {
    return `${colorSeq("chrome", brightness)}${line}${STYLE.reset}`;
  }
  // Blockquote: "> text" → chrome left border + crisp muted prose (avoids SGR dim washout on light terminals)
  const blockquote = line.match(/^>\s?(.*)$/);
  if (blockquote) {
    const border = colorSeq("chrome", brightness);
    const muted = colorSeq("muted", brightness);
    const content = blockquote[1];
    const styled = styleInlineMarkdown(content, brightness).split(STYLE.reset).join(`${STYLE.reset}${muted}`);
    return `${border}│${STYLE.reset} ${muted}${styled}${STYLE.reset}`;
  }
  // Horizontal rule: elegant 36-cell divider line with subtle chrome styling.
  // 字形跟 resolveBoxCharset（EA=A=wide 的终端下 `─` 占 2 列，36 字符会变成 72 格）。
  if (THEMATIC_BREAK_RE.test(line)) {
    return `${colorSeq("chrome", brightness)}${boxGlyphs(resolveBoxCharset()).h.repeat(36)}${STYLE.reset}`;
  }
  // List bullets: primary level uses accent '•', nested lists (indent >= 2)
  // use elegant open circle '◦' in chrome for rhythmic visual depth.
  const bullet = line.match(/^(\s*)(•)\s(.+)$/);
  if (bullet) {
    const indent = bullet[1];
    const styled = styleInlineMarkdown(bullet[3], brightness);
    const marker = indent.length >= 2 ? "◦" : "•";
    const markerColor =
      indent.length >= 2
        ? colorSeq("chrome", brightness)
        : colorSeq("accent", brightness);
    return `${indent}${markerColor}${marker}${STYLE.reset} ${styled}`;
  }
  // Ordered list markers (`1.`, `2.` …): chrome, not accent. The number is
  // structural chrome — accent made it compete with the body text it labels,
  // and a column of saturated blue digits read as noise in long numbered lists
  // (owner feedback 2026-08-02). Chrome keeps `1.` legible as a marker while
  // letting the content lead. Task markers below stay accent: ☐/☑ carry state,
  // not just position, so they earn the emphasis.
  const ordered = line.match(/^(\s*)(\d+\.)\s(.+)$/);
  if (ordered) {
    const styled = styleInlineMarkdown(ordered[3], brightness);
    return `${ordered[1]}${colorSeq("chrome", brightness)}${ordered[2]}${STYLE.reset} ${styled}`;
  }
  const task = line.match(/^(\s*)(☐|☑)\s(.+)$/);
  if (task) {
    const styled = styleInlineMarkdown(task[3], brightness);
    return `${task[1]}${colorSeq("accent", brightness)}${task[2]}${STYLE.reset} ${styled}`;
  }
  return styleInlineMarkdown(line, brightness);
}

/**
 * Event produced by `FenceTracker.processLine(line)`.
 */
type FenceEvent =
  | { kind: "open-code"; rawLang: string }
  | { kind: "open-mermaid" }
  | { kind: "close-code" }
  | { kind: "close-mermaid"; body: string[] }
  | { kind: "mermaid-body" }
  | { kind: "code-line"; lang: CodeLang }
  | { kind: "outside" };

/**
 * Minimalist borderless code fence opener: quiet chrome language label for
 * annotated code blocks, omitted for unlabeled and `diff` fences.
 */
function renderCodeFenceOpen(rawLang: string, brightness: TuiBrightness): string | null {
  if (!rawLang || rawLang === "diff") return null;
  const chrome = colorSeq("chrome", brightness);
  return `  ${chrome}${rawLang}${STYLE.reset}`;
}

function renderCodeFenceLine(
  line: string,
  lang: CodeLang,
  brightness: TuiBrightness
): string {
  return `  ${highlightCodeLine(line, lang, brightness)}`;
}

/**
 * Pure state machine tracking Markdown code fences and mermaid block bodies.
 * Shared by `formatAssistantDisplay` (whole-message) and `createRenderAwareStreamWriter` (streaming).
 *
 * Why: The line-local syntax highlighter (`highlightCodeLine`) cannot revise
 * already emitted lines, so `fenceLang` is the only cross-line state it is
 * allowed to consume. Maintaining both fence boundaries and mermaid body
 * buffering in a single state machine ensures the whole-message pass and the
 * streaming pass handle unclosed blocks and language tags identically.
 */
class FenceTracker {
  private inFence = false;
  private inMermaid = false;
  private fenceChar: "`" | "~" = "`";
  private fenceLen = 3;
  private fenceLang: CodeLang = "unknown";
  private mermaidBody: string[] = [];

  isInFence(): boolean {
    return this.inFence;
  }

  isInMermaid(): boolean {
    return this.inMermaid;
  }

  processLine(line: string): FenceEvent {
    if (this.inFence) {
      if (isCodeFenceClose(line, this.fenceChar, this.fenceLen)) {
        if (this.inMermaid) {
          const body = this.mermaidBody;
          this.mermaidBody = [];
          this.inMermaid = false;
          this.inFence = false;
          this.fenceLang = "unknown";
          return { kind: "close-mermaid", body };
        }
        this.inFence = false;
        this.fenceLang = "unknown";
        return { kind: "close-code" };
      }
      if (this.inMermaid) {
        this.mermaidBody.push(line);
        return { kind: "mermaid-body" };
      }
      return { kind: "code-line", lang: this.fenceLang };
    }

    const open = parseCodeFenceOpen(line);
    if (open !== null) {
      this.fenceChar = open.char;
      this.fenceLen = open.len;
      this.fenceLang = normalizeCodeLang(open.rawLang);
      this.inFence = true;
      if (/^mermaid$/i.test(open.rawLang)) {
        this.inMermaid = true;
        this.mermaidBody = [];
        return { kind: "open-mermaid" };
      }
      return { kind: "open-code", rawLang: open.rawLang };
    }

    return { kind: "outside" };
  }

  /**
   * Take unclosed mermaid body lines if currently inside a mermaid block.
   * Resets mermaid and fence state. Returns null if not in a mermaid block.
   */
  flushMermaid(extraLines?: string[]): string[] | null {
    if (!this.inMermaid) return null;
    if (extraLines && extraLines.length > 0) {
      this.mermaidBody.push(...extraLines);
    }
    const body = this.mermaidBody;
    this.mermaidBody = [];
    this.inMermaid = false;
    this.inFence = false;
    this.fenceLang = "unknown";
    return body;
  }
}

/**
 * Render a complete ```mermaid ``` block (body lines only, no fences) as a
 * terminal diagram. Falls back to the raw body rendered as a normal code block
 * when the content isn't a parseable flowchart (so user content is preserved).
 */
function renderMermaidBody(
  bodyLines: string[],
  brightness: TuiBrightness
): string {
  const body = bodyLines.join("\n");
  const rendered = renderMermaidBlock(body, brightness, true);
  // Only use the diagram if it actually parsed into something; otherwise keep
  // the normal per-line code highlighting.
  if (rendered === body) {
    return bodyLines.map((l) => highlightCodeLine(l, "unknown", brightness)).join("\n");
  }
  return rendered;
}

/** Private-use markers (stripped by tuiHistory) tagging rendered code rows for copy/selection. */
export const CODE_ROW_MARKER = "\uE000";
export const CODE_LABEL_ROW_MARKER = "\uE001";

export function formatAssistantDisplay(
  text: string,
  options: { trimEdges?: boolean; width?: number; markCodeRows?: boolean } = {}
) {
  const brightness = resolveTuiBrightness();
  const { text: polished, maskedTables } = polishAssistantStructureInternal(text, {
    ...options,
    keepTableMasks: true,
  });
  const lines = polished.split("\n");
  const out: string[] = [];
  let i = 0;
  let inToolBlock = false;
  const tracker = new FenceTracker();

  while (i < lines.length) {
    const line = lines[i];
    const event = tracker.processLine(line);
    if (event.kind === "close-mermaid") {
      out.push(renderMermaidBody(event.body, brightness));
      i++;
      continue;
    }
    if (event.kind === "open-mermaid" || event.kind === "mermaid-body") {
      i++;
      continue;
    }
    if (event.kind === "open-code") {
      const openLine = renderCodeFenceOpen(event.rawLang, brightness);
      if (openLine !== null) out.push(options.markCodeRows ? `${CODE_LABEL_ROW_MARKER}${openLine}` : openLine);
      i++;
      continue;
    }
    if (event.kind === "close-code") {
      i++;
      continue;
    }
    if (event.kind === "code-line") {
      const codeLine = renderCodeFenceLine(line, event.lang, brightness);
      out.push(options.markCodeRows ? `${CODE_ROW_MARKER}${codeLine}` : codeLine);
      i++;
      continue;
    }

    // Math block detection: $$...$$ or \[...\]
    const trimmed = line.trim();
    if (trimmed.startsWith("$$") || trimmed.startsWith("\\[")) {
      const isBracket = trimmed.startsWith("\\[");
      const closeMarker = isBracket ? "\\]" : "$$";

      if (trimmed.length > 2 && trimmed.endsWith(closeMarker)) {
        const inner = trimmed.slice(2, trimmed.length - 2);
        out.push(renderMathBlock(inner));
        i++;
        continue;
      }

      // Multi-line block
      const blockLines: string[] = [];
      const firstInner = trimmed.slice(2).trim();
      if (firstInner) blockLines.push(firstInner);
      let j = i + 1;
      let closed = false;
      while (j < lines.length) {
        const curLine = lines[j] ?? "";
        const curTrim = curLine.trim();
        if (curTrim.endsWith(closeMarker) || curTrim === closeMarker) {
          const lastInner = curTrim.slice(0, curTrim.length - 2).trim();
          if (lastInner) blockLines.push(lastInner);
          closed = true;
          j++;
          break;
        }
        blockLines.push(curLine);
        j++;
      }

      if (closed) {
        out.push(renderMathBlock(blockLines.join("\n")));
        i = j;
        continue;
      }
    }

    const tableMask = line.match(TABLE_MASK_SENTINEL_RE);
    if (tableMask) {
      out.push(maskedTables[Number(tableMask[1])] ?? "");
      i++;
      continue;
    }

    const plainLine = plainToolLine(line);
    if (isAnyToolLine(plainLine)) {
      inToolBlock = true;
    } else if (inToolBlock && /^  \s*\S/.test(plainLine)) {
      // Expanded tool child line (e.g. `  ├─ ...`, `  └─ $ ...`, or continuation lines):
      // keep subtle chrome/muted styling and bypass Markdown inline styling so shell
      // metacharacters (`*`, `_`, `` ` ``) are never mangled as Markdown.
      out.push(line.includes("\x1b") ? line : `${colorSeq("chrome", brightness)}${line}${STYLE.reset}`);
      i++;
      continue;
    } else {
      inToolBlock = false;
    }

    out.push(styleRichMarkdownLine(line, brightness));
    i++;
  }
  // Trailing unclosed mermaid: flush whatever we collected.
  const unclosed = tracker.flushMermaid();
  if (unclosed !== null) {
    out.push(renderMermaidBody(unclosed, brightness));
  }
  return out.join("\n");
}

function emitFormattedAssistantBlock(
  write: (chunk: string) => void,
  text: string,
  trailingNewline = false,
  width?: number,
) {
  if (!text) return;
  write(formatAssistantDisplay(text, { trimEdges: false, width }));
  if (trailingNewline) write("\n");
}

/**
 * Stream-path line kind for list↔prose breathing. The whole-message polish
 * sees all lines at once; the stream writer emits one finished line at a time,
 * so it must remember the previous kind and inject the same blank line the
 * polish step would have inserted.
 */
type StreamLineKind =
  | "list"
  | "prose"
  | "blank"
  | "other"
  | "heading"
  | "fence"
  | "tool-header"
  | "tool";

function classifyStreamLine(line: string): StreamLineKind {
  if (line === "") return "blank";
  const plain = plainToolLine(line);
  if (isToolTreeHeaderLine(plain)) return "tool-header";
  if (isAnyToolLine(plain)) return "tool";
  // Raw markdown forms (stream input) plus already-normalized markers.
  if (
    TASK_LIST_RE.test(plain) ||
    UNORDERED_LIST_RE.test(plain) ||
    ORDERED_LIST_RE.test(plain) ||
    /^\s*(?:•|◦|☐|☑)\s/.test(plain) ||
    /^\s*[\u2460-\u2473]/.test(plain)
  ) {
    return "list";
  }
  // Anything else that the polish pass treats as list-shaped must breathe the
  // same way here, or the finalized render inserts a row the live stream never
  // showed. Activity-like prose and user-written box-drawing lists are still
  // list-shaped for polishAssistantStructure (not legacy tool tree output)
  // (isPolishListLikeLine) — single source of truth on purpose, so the two
  // paths cannot drift apart again.
  if (isPolishListLikeLine(plain)) return "list";
  // Headings are their own rhythm class: the row above them, and (H1/H2 only)
  // the row below them, come from the same rule polishAssistantStructure
  // applies to raw markdown.
  if (polishHeadingLevel(plain) !== null) return "heading";
  return "prose";
}

function isStreamToolKind(kind: StreamLineKind | null): boolean {
  return kind === "tool-header" || kind === "tool";
}

function isStreamListLike(kind: StreamLineKind): boolean {
  return kind === "list" || kind === "tool-header" || kind === "tool";
}

function needsListProseBreath(
  prev: StreamLineKind | null,
  next: StreamLineKind,
  prevLine = "",
  nextLine = "",
): boolean {
  if (prev === null || prev === "blank" || next === "blank") return false;
  // 标题：上方 1 行；H1/H2 下方再补 1 行，H3-H6 贴紧自己的正文。
  if (next === "heading") return true;
  if (prev === "heading") return (polishHeadingLevel(prevLine) ?? 7) <= 2;
  // 代码/mermaid 围栏进出各 1 行；围栏内部行也归为 fence，
  // 这样闭围栏不会和最后一行代码之间多出一个空行。
  if ((prev === "fence") !== (next === "fence")) return true;
  // 引导句（"…："）直接引出列表：贴紧，不插呼吸空行。
  if (isStreamListLike(next) && isPolishIntroLine(prevLine)) return false;
  // 工具行之间的分组边界与整段 polish 共用同一判定（toolRowBoundary）：
  // 同一分组紧贴，不同分组之间留一行呼吸。两条路径必须一致，否则实时渲染
  // 与定稿渲染会在工具组之间出现漂移。
  if (isStreamToolKind(prev) && isStreamToolKind(next)) {
    const boundary = toolRowBoundary(prevLine, nextLine);
    if (boundary !== null) return boundary;
  }
  // Tool work behaves like a structured list for spacing: dense inside the
  // group, one blank row when entering/leaving prose.
  return isStreamListLike(prev) !== isStreamListLike(next);
}

export function createRenderAwareStreamWriter(args: {
  write: (chunk: string) => void;
  width?: number | (() => number | undefined);
  /** True in TUI where the first non-tool block gets a leading `◈ ` anchor. */
  anchorFirstBlock?: boolean;
}) {
  const brightness = resolveTuiBrightness();
  const resolveWidth = (boxBlock = false): number | undefined => {
    const raw = typeof args.width === "function" ? args.width() : args.width;
    if (typeof raw !== "number" || raw <= 0) return undefined;
    if (boxBlock && args.anchorFirstBlock && lastKind === null) {
      return Math.max(1, raw - displayWidth("◈ "));
    }
    return raw;
  };
  let buffer = "";
  const tracker = new FenceTracker();
  // Last emitted line kind outside (and across) fences — drives stream-path
  // list↔prose breathing so live TUI matches whole-message polish.
  let lastKind: StreamLineKind | null = null;
  // Raw text of the last emitted line. The intro-colon splice and the H1/H2
  // vs H3-H6 after-heading row need the line itself, not only its kind.
  let lastLine = "";
  // Blank line seen in the source but not written yet. Writing it eagerly would
  // add a leading/trailing row that polishAssistantStructure trims away; writing
  // every blank line would keep runs the polish pass collapses to one row.
  // Deferring it to the next real line reproduces the polish rhythm exactly:
  // one row between paragraphs, nothing at the edges.
  let pendingBlankRow = false;
  // Keep the live transcript moving even when a provider sends a long prose
  // line without a newline. Complete lines still take the structured path
  // below; this is only a safe, whitespace-boundary fallback for prose.
  const PARTIAL_FLUSH_THRESHOLD = 48;

  const emitBreathIfNeeded = (nextKind: StreamLineKind, nextLine = "") => {
    if (pendingBlankRow) {
      args.write("\n");
      pendingBlankRow = false;
      // The row is already there: the pair rules must not add a second one.
      lastKind = "blank";
    }
    if (needsListProseBreath(lastKind, nextKind, lastLine, nextLine)) args.write("\n");
  };

  const flushPartialProse = () => {
    if (tracker.isInFence() || buffer.length < PARTIAL_FLUSH_THRESHOLD) return;
    const firstLine = buffer.split("\n", 1)[0] ?? "";
    // Only flush lines that are definitely plain prose. Any Markdown marker
    // stays buffered so a later chunk can be rendered as one complete span;
    // otherwise a partial `**bold`/`code`/link could leak raw syntax or differ
    // from the whole-message renderer. Lists and headings also need their
    // structural line boundary for spacing decisions.
    if (isTableRow(firstLine) || classifyStreamLine(firstLine) !== "prose") return;
    // Use grapheme segments rather than String#slice so emoji and combining
    // marks cannot be split in the middle of a user-visible character.
    const graphemes = Array.from(graphemeSegmenter.segment(firstLine), (part) => part.segment);
    if (graphemes.length < PARTIAL_FLUSH_THRESHOLD) return;
    let cut = PARTIAL_FLUSH_THRESHOLD;
    const whitespaceIndex = graphemes
      .slice(0, cut)
      .findLastIndex((part) => /\s/.test(part));
    if (whitespaceIndex > 0) cut = whitespaceIndex + 1;
    const prefix = graphemes.slice(0, cut).join("");
    // Only the emitted prefix needs to be structurally safe. Markdown that
    // starts later in the still-buffered suffix cannot affect this chunk.
    const hasUnsafeMarkdownPrefix =
      /[`*_~\[$]/.test(prefix) ||
      /^\s*[#>]/.test(prefix) ||
      /!\[/.test(prefix);
    if (hasUnsafeMarkdownPrefix) return;
    emitBreathIfNeeded("prose");
    emitFormattedAssistantBlock(args.write, prefix, false, resolveWidth());
    lastKind = "prose";
    lastLine = prefix;
    buffer = prefix.length === buffer.length
      ? ""
      : buffer.slice(prefix.length);
  };

  const flushCompleteBlocks = () => {
    let nl = buffer.indexOf("\n");
    while (nl !== -1) {
      const firstLine = buffer.slice(0, nl);
      const consumeFirstLine = () => {
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf("\n");
      };

      const event = tracker.processLine(firstLine);
      if (event.kind === "close-mermaid") {
        const diagram = renderMermaidBody(event.body, brightness);
        args.write(diagram + "\n");
        lastKind = "fence";
        lastLine = firstLine;
        consumeFirstLine();
        continue;
      }
      if (event.kind === "open-mermaid") {
        emitBreathIfNeeded("fence", firstLine);
        lastKind = "fence";
        lastLine = firstLine;
        consumeFirstLine();
        continue;
      }
      if (event.kind === "open-code") {
        // Fence markers are their own kind ("fence"), so a prose line or list
        // run flush against ``` gets the same blank row polishAssistantStructure
        // inserts, while the code interior (also "fence") never breathes.
        emitBreathIfNeeded("fence", firstLine);
        const openLine = renderCodeFenceOpen(event.rawLang, brightness);
        if (openLine !== null) args.write(`${openLine}\n`);
        lastKind = "fence";
        lastLine = firstLine;
        consumeFirstLine();
        continue;
      }
      if (event.kind === "close-code") {
        emitBreathIfNeeded("fence", firstLine);
        lastKind = "fence";
        lastLine = firstLine;
        consumeFirstLine();
        continue;
      }
      if (event.kind === "mermaid-body") {
        consumeFirstLine();
        continue;
      }
      if (event.kind === "code-line") {
        // Line-local highlighting, matching formatAssistantDisplay. No trim,
        // no table conversion inside fences. Interior never breathes as lists.
        args.write(`${renderCodeFenceLine(firstLine, event.lang, brightness)}\n`);
        // 围栏内部保持 fence：闭围栏贴紧最后一行代码，不在块内插空行。
        lastKind = "fence";
        lastLine = firstLine;
        consumeFirstLine();
        continue;
      }

      // Math block detection in stream buffer
      const trimmedFirst = firstLine.trim();
      if (
        (trimmedFirst.startsWith("$$") || trimmedFirst.startsWith("\\[")) &&
        !tracker.isInFence()
      ) {
        const isBracket = trimmedFirst.startsWith("\\[");
        const closeMarker = isBracket ? "\\]" : "$$";

        // Same-line closed math block
        if (trimmedFirst.length > 2 && trimmedFirst.endsWith(closeMarker)) {
          emitBreathIfNeeded("other");
          const inner = trimmedFirst.slice(2, trimmedFirst.length - 2);
          args.write(renderMathBlock(inner) + "\n");
          lastKind = "other";
          lastLine = trimmedFirst;
          consumeFirstLine();
          continue;
        }

        // Multi-line math block: split only when actually inside a multi-line math block
        const lines = buffer.split("\n");
        let closeIndex = -1;
        for (let j = 1; j < lines.length; j++) {
          const curTrim = lines[j]?.trim() ?? "";
          if (curTrim.endsWith(closeMarker) || curTrim === closeMarker) {
            closeIndex = j;
            break;
          }
        }

        if (closeIndex === -1) {
          // Incomplete math block: wait for more chunks to arrive
          break;
        }

        // Complete multi-line math block
        emitBreathIfNeeded("other");
        const blockLines = lines.slice(0, closeIndex + 1);
        const firstInner = blockLines[0].trim().slice(2).trim();
        const middleLines = blockLines.slice(1, -1);
        const lastTrim = blockLines[blockLines.length - 1].trim();
        const lastInner = lastTrim.slice(0, lastTrim.length - 2).trim();

        const innerParts: string[] = [];
        if (firstInner) innerParts.push(firstInner);
        innerParts.push(...middleLines);
        if (lastInner) innerParts.push(lastInner);

        args.write(renderMathBlock(innerParts.join("\n")) + "\n");
        lastKind = "other";
        lastLine = trimmedFirst;
        buffer = lines.slice(closeIndex + 1).join("\n");
        nl = buffer.indexOf("\n");
        continue;
      }

      if (isTableRow(firstLine)) {
        // The line after the first row decides between a real table (separator
        // next) and an orphan row. Wait until that line is complete instead of
        // leaking the header as raw `| … |` text.
        const lines = buffer.split("\n");
        const nextLineComplete = lines.length > 2;
        if (!nextLineComplete) break;

        if (isTableSeparatorLine(lines[1] ?? "")) {
          let end = 2;
          while (
            end < lines.length &&
            isTableRow(lines[end] ?? "") &&
            !isTableSeparatorLine(lines[end] ?? "")
          ) {
            end += 1;
          }
          const tableComplete = end < lines.length - 1;
          if (!tableComplete) break;

          const tableWidth = resolveWidth(true);
          emitBreathIfNeeded("list");
          emitFormattedAssistantBlock(
            args.write,
            lines.slice(0, end).join("\n"),
            true,
            tableWidth,
          );
          lastKind = "list";
          lastLine = lines[end - 1] ?? firstLine;
          buffer = lines.slice(end).join("\n");
          nl = buffer.indexOf("\n");
          continue;
        }
      }

      const rawKind = classifyStreamLine(firstLine);
      const isStreamToolChild = isStreamToolKind(lastKind) && /^  \s*\S/.test(plainToolLine(firstLine));
      const kind: StreamLineKind = isStreamToolChild ? "tool" : rawKind;
      if (kind === "blank") {
        // 围栏外的连续空行折叠为最多 1 行（与 polish 的空白压缩一致），
        // 而且只在后面还有内容时才写：收尾的 polish 会 trim 掉边缘空白。
        if (lastKind !== null && lastKind !== "blank") pendingBlankRow = true;
        lastKind = "blank";
        lastLine = "";
        consumeFirstLine();
        continue;
      }
      emitBreathIfNeeded(kind, firstLine);
      if (isStreamToolChild) {
        args.write(
          firstLine.includes("\x1b")
            ? `${firstLine}\n`
            : `${colorSeq("chrome", brightness)}${firstLine}${STYLE.reset}\n`,
        );
      } else {
        emitFormattedAssistantBlock(args.write, firstLine, true, resolveWidth());
      }
      lastKind = kind;
      lastLine = firstLine;
      consumeFirstLine();
    }
  };

  return {
    push(chunk: string) {
      if (!chunk) return;
      buffer += chunk;
      flushCompleteBlocks();
      flushPartialProse();
    },
    flush() {
      // Handle an unclosed mermaid block first: buffer may already be empty
      // (lines were consumed into tracker's mermaid buffer), but we must still render it.
      // 取舍披露：flush 视为新流开始：之后再送来的闭围栏会被按新开围栏处理
      if (tracker.isInMermaid()) {
        if (buffer && isCodeFenceLine(buffer)) {
          const event = tracker.processLine(buffer);
          buffer = "";
          if (event.kind === "close-mermaid") {
            args.write(renderMermaidBody(event.body, brightness));
            lastKind = "fence";
            lastLine = "```";
            return;
          }
        }
        const extra = buffer ? buffer.split("\n") : undefined;
        const unclosed = tracker.flushMermaid(extra);
        if (unclosed !== null) {
          args.write(renderMermaidBody(unclosed, brightness) + "\n");
        }
        buffer = "";
        return;
      }
      if (!buffer) return;
      const event = tracker.processLine(buffer);
      if (event.kind === "open-mermaid") {
        emitBreathIfNeeded("fence", buffer);
        lastKind = "fence";
        lastLine = buffer;
      } else if (event.kind === "open-code") {
        emitBreathIfNeeded("fence", buffer);
        const openLine = renderCodeFenceOpen(event.rawLang, brightness);
        if (openLine !== null) args.write(openLine);
        lastKind = "fence";
        lastLine = buffer;
      } else if (event.kind === "close-code") {
        emitBreathIfNeeded("fence", buffer);
        lastKind = "fence";
        lastLine = buffer;
      } else if (event.kind === "code-line") {
        args.write(renderCodeFenceLine(buffer, event.lang, brightness));
        lastKind = "fence";
        lastLine = buffer;
      } else {
        // 收尾的未完行也要走一次与完整行相同的呼吸判定：否则末行没有结尾
        // 换行时，流式渲染会少一行整段 polish 会插的呼吸空行（既有缺口，
        // 工具组规则只是沿用了同一条路径）。判据与整段 polish 共用
        // needsListProseBreath，两条路径不能漂移。
        const tailWidth = resolveWidth(isTableRow(buffer.split("\n", 1)[0] ?? ""));
        emitBreathIfNeeded(classifyStreamLine(buffer), buffer);
        emitFormattedAssistantBlock(args.write, buffer, false, tailWidth);
      }
      buffer = "";
    },
  };
}
/**
 * Clean assistant text for CLI display. Think tags are stripped because
 * thinking content arrives via separate "thinking" events (shown on the
 * spinner line), not inline in the content stream.
 */
export function formatAssistantTextForCli(text: string): string {
  return text
    .replace(/\u003cthink\u003e[\s\S]*?\u003c\/think\u003e\s*/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
