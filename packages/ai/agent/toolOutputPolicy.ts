import { sanitizeToolOutputText } from "../../agent-runtime/toolOutputSanitizer";
import { sliceUtf16SafeHead, sliceUtf16SafeTail } from "../context/tokenUtils";
import { scrubSecrets } from "../../agent-runtime/secretScrubber";
/** Bounded executor-attested payload; safety processing precedes projection.
 * Payload bytes are capped separately from formatted-message characters.
 */
export const PROJECT_INSTRUCTION_MAX_BYTES = 24 * 1024;
export const PROJECT_INSTRUCTION_MAX_CHARS = PROJECT_INSTRUCTION_MAX_BYTES + 2048;
export function isCompleteInstructionOutput(toolName: string | undefined, metadata: unknown, content: string): boolean {
  return (toolName === "readFile" || toolName === "read_file" || toolName === "readWorkspaceFile") &&
    typeof metadata === "object" && metadata !== null && (metadata as Record<string, unknown>).projectInstruction === true &&
    content.length <= PROJECT_INSTRUCTION_MAX_CHARS;
}

export type ToolOutputProjectionProfile = {
  maxChars: number;
  headRatio: number;
  /**
   * Optional historical-retention cap. Read-family tools set it so small read
   * results survive historical compression intact: the model keeps the content
   * in context and does not pay another tool step to re-read the same range.
   * Tools without it keep the caller-provided historicalMaxChars. The read
   * executors reuse the same cap (resolveHistoricalToolContentCap) as their
   * dedup-ledger retention gate, so "not resending" and "still in history"
   * can never disagree.
   */
  historicalMaxChars?: number;
};

// Aligns with server read_file upstream compaction so multi-round tool loops do
// not resend huge tool payloads on every LLM call within the same turn.
// In-turn, cross-turn and first-appearance budgets are all the per-tool profile
// `maxChars` below (single stable projection); MAX_IN_TURN_TOOL_CONTENT_CHARS is
// retained as the default profile value.
export const MAX_IN_TURN_TOOL_CONTENT_CHARS = 4000;
// Dedicated, finite candidate discovery budget; never used by logs or shell.
export const LIST_AGENTS_OUTPUT_BUDGET = 30720;
export const LIST_AGENTS_PAGE_BUDGET = LIST_AGENTS_OUTPUT_BUDGET - 1600;

export const DEFAULT_TOOL_OUTPUT_PROFILE: ToolOutputProjectionProfile = {
  maxChars: MAX_IN_TURN_TOOL_CONTENT_CHARS,
  headRatio: 0.5,
};

export const TOOL_OUTPUT_PROFILES: Record<string, ToolOutputProjectionProfile> = {
  listAgents: { maxChars: LIST_AGENTS_OUTPUT_BUDGET, headRatio: 0.5, historicalMaxChars: LIST_AGENTS_OUTPUT_BUDGET },
  readFile: { maxChars: 4800, headRatio: 0.68, historicalMaxChars: 4800 },
  read_file: { maxChars: 4800, headRatio: 0.68, historicalMaxChars: 4800 },
  readWorkspaceFile: { maxChars: 4800, headRatio: 0.68, historicalMaxChars: 4800 },
  globFiles: { maxChars: 2800, headRatio: 0.85 },
  execShell: { maxChars: 4000, headRatio: 0.35 },
  runCommand: { maxChars: 4000, headRatio: 0.35 },
  launchProcess: { maxChars: 2800, headRatio: 0.35 },
  manageProcess: { maxChars: 2800, headRatio: 0.35 },
  editFile: { maxChars: 1200, headRatio: 0.62 },
  applyEdit: { maxChars: 1200, headRatio: 0.62 },
  writeFile: { maxChars: 1000, headRatio: 0.62 },
  readPastedText: { maxChars: 4800, headRatio: 0.5, historicalMaxChars: 4800 },
  // loadSkill 内联的是文档正文（SKILL.md 全文），与 readFile 同类，不该因为工具名未登记就退回
  // DEFAULT 的 4000。历史事故（nolo-plan omitted middle）正是 headRatio 0.5 掐掉中段，把
  // 「MUST / 禁止」所在的中段静默省略。取 4800（与 readFile 同级），不激进放大；headRatio 同 DEFAULT。
  loadSkill: { maxChars: 4800, headRatio: 0.5 },
};

function normalizeToolProfileName(toolName?: string): string | undefined {
  if (!toolName) return undefined;
  return toolName.startsWith("functions.") ? toolName.slice("functions.".length) : toolName;
}

export function resolveToolOutputProfile(
  toolName?: string,
): ToolOutputProjectionProfile {
  const normalized = normalizeToolProfileName(toolName);
  return (normalized ? TOOL_OUTPUT_PROFILES[normalized] : undefined) ?? DEFAULT_TOOL_OUTPUT_PROFILE;
}

/**
 * Historical-retention cap for one tool message. Tools with a profile
 * historicalMaxChars keep that many characters in history (read results stay
 * reusable, so the model does not re-read unchanged content just because the
 * flat historical budget compressed it away); every other tool falls back to
 * the caller-provided historicalMaxChars.
 */
export function resolveHistoricalToolContentCap(
  toolName: string | undefined,
  historicalMaxChars: number,
): number {
  const normalized = normalizeToolProfileName(toolName);
  const profile = normalized ? TOOL_OUTPUT_PROFILES[normalized] : undefined;
  return profile?.historicalMaxChars !== undefined
    ? Math.max(historicalMaxChars, profile.historicalMaxChars)
    : historicalMaxChars;
}

/** Web/server 路径下单条 tool 消息的投影决策（纯函数）。
 *
 * 抽成纯函数而非内联在 `compressOldToolResults` 里，是因为
 * `streamAgentChatTurn.test.ts` 用 `mock.module("./streamAgentChatTurnUtils")`
 * 把 `compressOldToolResults` 换成了恒等桩，而 Bun 的 `mock.module` 是全局的、
 * `mock.restore()` 清不掉（见该文件顶部注释）。任何针对包装函数的断言都会被那个
 * 桩静默架空。此处的纯函数不在被 mock 的模块里，覆盖率 mock 不掉。
 */
export function projectToolMessageContent(input: {
  content: string;
  toolName?: string;
  metadata?: unknown;
}): string {
  const { content, toolName } = input;
  if (isCompleteInstructionOutput(toolName, input.metadata, content)) return scrubSecrets(sanitizeToolOutputText(content)).cleaned;

  // 单一稳定预算（stable provider-visible projection）：同一条 tool 消息从第一
  // 次进入 provider transcript 起，fresh / 同 turn 更早轮 / 跨 turn 历史
  // 全部使用同一个 per-tool profile 预算，投影是 (content, toolName) 的纯函数
  // → 后续轮次 byte-identical，prompt 前缀缓存不在旧 tool 消息处断裂。
  // 旧「fresh 32k 宽窗口 vs 历史 800/1600 紧上限」的双档会让同一执行在不同轮
  // 被改写成不同字节（cache-prefix break，见 2026-08-25 事故与
  // docs/plans/2026-09-05-tool-output-cache-stability.md）。
  const profile = resolveToolOutputProfile(toolName);
  if (content.length <= profile.maxChars) return content;
  return clipToolOutputForTool({
    content,
    toolName,
    maxChars: profile.maxChars,
    headRatio: profile.headRatio,
    marker: `\n…[截断，原始长度 ${content.length} 字符]`,
  });
}

export function clipToolText(
  content: string,
  maxChars: number,
  headRatio: number,
  marker: string = "\n\n[... tool output middle omitted; head/tail preserved ...]\n\n",
): string {
  const normalized = content.replace(/\r\n/g, "\n").trim();
  if (Number.isNaN(maxChars) || maxChars <= 0) return "";
  if (maxChars === Number.POSITIVE_INFINITY) return normalized;
  const limit = Math.floor(maxChars);
  if (normalized.length <= limit) return normalized;
  if (limit <= marker.length + 2) return sliceUtf16SafeHead(normalized, limit);
  const ratio = Number.isFinite(headRatio) ? Math.min(1, Math.max(0, headRatio)) : 0.5;
  const available = limit - marker.length;
  const headChars = Math.min(available - 1, Math.max(1, Math.floor(available * ratio)));
  const tailChars = Math.max(1, available - headChars);
  return `${sliceUtf16SafeHead(normalized, headChars)}${marker}${sliceUtf16SafeTail(normalized, tailChars)}`;
}

const SHELL_DIAGNOSTIC_TOOLS: ReadonlySet<string> = new Set([
  "execShell",
  "runCommand",
  "launchProcess",
]);

const MIN_DIAGNOSTIC_CLIP_BUDGET = 400;
const MIN_DIAGNOSTIC_AVAILABLE_CHARS = 140; // 40 (head) + 60 (tail) + 40 (diag)
const MAX_DIAGNOSTIC_WINDOWS = 3;
const DIAGNOSTIC_CONTEXT_BEFORE = 1;
const DIAGNOSTIC_CONTEXT_AFTER = 3;
const MAX_SINGLE_DIAGNOSTIC_LINE_CHARS = 320;
const ANSI_SGR_RE = /\u001b\[[0-9;]*m/g;

const DIAGNOSTIC_LINE_PATTERNS: readonly RegExp[] = [
  /\berror\s+TS\d+:/,
  /^\s*\(fail\)\s+/,
  /^\s*FAIL\b/,
  /^\s*FAILED\b/,
  /^\s*---\s+FAIL:/,
  /^\s*test\s+.+\.\.\.\s+FAILED\b/,
  /^\s*(?:error|fatal)(?:\[E\d+\])?:\s+/i,
  /\b[A-Z][A-Za-z0-9]*(?:Error|Exception):\s+/,
  /\b(?:AssertionError|TypeError|ReferenceError|SyntaxError|RangeError|UnhandledPromiseRejection)\b/,
  /(?:^|\s)(?:Error|FATAL|panic):\s+/,
  /^Traceback \(most recent call last\):/,
  /^[^:\n]+:\d+(?::\d+)?:\s*(?:fatal\s+)?error:/i,
  /\b(?:Command failed|exit code [1-9]\d*)\b/i,
];

export function isShellDiagnosticTool(toolName?: string): boolean {
  const normalized = normalizeToolProfileName(toolName);
  return Boolean(normalized && SHELL_DIAGNOSTIC_TOOLS.has(normalized));
}

export function isDiagnosticOutputLine(line: string): boolean {
  const prefix = line.slice(0, MAX_SINGLE_DIAGNOSTIC_LINE_CHARS).replace(ANSI_SGR_RE, "");
  if (!prefix.trim()) return false;
  for (const pattern of DIAGNOSTIC_LINE_PATTERNS) {
    if (pattern.test(prefix)) return true;
  }
  return false;
}

/**
 * Diagnostic-aware clipper for shell tool outputs (`execShell`, `runCommand`,
 * `launchProcess`). Pure & deterministic (KV-cache safe):
 * - When the omitted middle contains no failure/diagnostic lines (or budget is
 *   too small), delegates to exact `clipToolText(...)` (zero behavior change).
 * - When failure lines appear in the omitted middle (e.g. `error TS...`,
 *   `(fail)`, `FAIL`, `AssertionError`, `error:`, stack traces), allocates a
 *   bounded middle diagnostic excerpt with 1-based line numbers (`L142: ...`,
 *   aligned with raw/spill line numbers even when leading blank lines exist)
 *   alongside head and tail without duplicating lines into `tailText`.
 */
export function clipToolOutputForTool(args: {
  content: string;
  toolName?: string;
  maxChars: number;
  headRatio?: number;
  marker?: string;
}): string {
  const headRatio = args.headRatio ?? resolveToolOutputProfile(args.toolName).headRatio;
  const marker = args.marker ?? "\n\n[... tool output middle omitted; head/tail preserved ...]\n\n";
  if (!isShellDiagnosticTool(args.toolName) || !Number.isFinite(args.maxChars) || args.maxChars < MIN_DIAGNOSTIC_CLIP_BUDGET) {
    return clipToolText(args.content, args.maxChars, headRatio, marker);
  }
  const crlfNormalized = args.content.replace(/\r\n/g, "\n");
  const trimmedStart = crlfNormalized.trimStart();
  const leadingTrimmedChars = crlfNormalized.length - trimmedStart.length;
  let leadingTrimmedLines = 0;
  for (let i = 0; i < leadingTrimmedChars; i++) {
    if (crlfNormalized.charCodeAt(i) === 10) leadingTrimmedLines += 1;
  }
  const normalized = trimmedStart.trimEnd();
  if (normalized.length <= args.maxChars) return normalized;

  const standardAvailable = args.maxChars - marker.length;
  if (standardAvailable <= 2) {
    return clipToolText(args.content, args.maxChars, headRatio, marker);
  }
  const stdHeadChars = Math.max(1, Math.floor(standardAvailable * headRatio));
  const stdTailChars = Math.max(1, standardAvailable - stdHeadChars);
  const omitStartOffset = stdHeadChars;
  const omitEndOffset = normalized.length - stdTailChars;
  if (omitEndOffset <= omitStartOffset) {
    return clipToolText(args.content, args.maxChars, headRatio, marker);
  }

  const lines = normalized.split("\n");
  if (lines.length < 4) {
    return clipToolText(args.content, args.maxChars, headRatio, marker);
  }

  // Locate 0-based line indices strictly inside the omitted middle slice.
  const lineStarts: number[] = new Array(lines.length);
  let cursor = 0;
  for (let i = 0; i < lines.length; i++) {
    lineStarts[i] = cursor;
    cursor += lines[i]!.length + 1;
  }

  const anchorIndices: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const start = lineStarts[i]!;
    const end = start + lines[i]!.length;
    if (end <= omitStartOffset) continue;
    if (start >= omitEndOffset) break;
    if (isDiagnosticOutputLine(lines[i]!)) {
      anchorIndices.push(i);
    }
  }

  if (anchorIndices.length === 0) {
    return clipToolText(args.content, args.maxChars, headRatio, marker);
  }

  // Build up to MAX_DIAGNOSTIC_WINDOWS merged context ranges within the omitted region.
  const windows: Array<[number, number]> = [];
  for (const idx of anchorIndices) {
    const winStart = Math.max(0, idx - DIAGNOSTIC_CONTEXT_BEFORE);
    const winEnd = Math.min(lines.length - 1, idx + DIAGNOSTIC_CONTEXT_AFTER);
    const prev = windows[windows.length - 1];
    if (prev && winStart <= prev[1] + 1) {
      prev[1] = Math.max(prev[1], winEnd);
    } else if (windows.length < MAX_DIAGNOSTIC_WINDOWS) {
      windows.push([winStart, winEnd]);
    } else {
      break;
    }
  }

  const headMarker = `${marker.trimEnd()}\n[diagnostic lines preserved from omitted middle]\n`;
  const tailMarker = "\n[... omitted middle continues ...]\n";
  const overhead = headMarker.length + tailMarker.length;
  const available = args.maxChars - overhead;
  if (available < MIN_DIAGNOSTIC_AVAILABLE_CHARS) {
    return clipToolText(args.content, args.maxChars, headRatio, marker);
  }

  const headBudget = Math.max(40, Math.floor(available * 0.2));
  const tailBudget = Math.max(60, Math.floor(available * 0.4));
  const diagBudget = Math.max(40, available - headBudget - tailBudget);

  // Exclude lines already fully shown in the new head or new tail.
  const newTailStartOffset = normalized.length - tailBudget;
  const excerptParts: string[] = [];
  let usedDiagChars = 0;
  let lastDiagEndOffset = headBudget;
  for (const [winStart, winEnd] of windows) {
    const blockLines: string[] = [];
    for (let i = winStart; i <= winEnd; i++) {
      const start = lineStarts[i]!;
      const end = start + lines[i]!.length;
      if (end <= headBudget || start >= newTailStartOffset) continue;
      const rawLine = lines[i]!;
      const linePrefix = `L${i + 1 + leadingTrimmedLines}: `;
      const sepLen = blockLines.length > 0 ? 1 : excerptParts.length > 0 ? 5 : 0; // "\n" or "\n...\n"
      const remainingForLine = diagBudget - usedDiagChars - sepLen - linePrefix.length;
      if (remainingForLine < 24) {
        break;
      }
      const maxLineChars = Math.min(MAX_SINGLE_DIAGNOSTIC_LINE_CHARS, remainingForLine);
      const clampedLine =
        rawLine.length > maxLineChars
          ? `${sliceUtf16SafeHead(rawLine, Math.max(1, maxLineChars - 1))}…`
          : rawLine;
      const formatted = `${linePrefix}${clampedLine}`;
      usedDiagChars += sepLen + formatted.length;
      blockLines.push(formatted);
      lastDiagEndOffset = Math.max(lastDiagEndOffset, end + 1);
    }
    if (blockLines.length > 0) {
      excerptParts.push(blockLines.join("\n"));
    }
    if (usedDiagChars >= diagBudget) break;
  }

  if (excerptParts.length === 0) {
    return clipToolText(args.content, args.maxChars, headRatio, marker);
  }

  const diagText = excerptParts.join("\n...\n");
  // Give unused diagnostic budget back to tail without extending back over the
  // preserved diagnostic lines (prevents duplicating diagnostics in tailText).
  const maxAllowedTailBudget = Math.max(1, available - headBudget - diagText.length);
  const nonOverlappingTailCap = Math.max(1, normalized.length - lastDiagEndOffset);
  const finalTailBudget = Math.min(maxAllowedTailBudget, nonOverlappingTailCap);
  const headText = sliceUtf16SafeHead(normalized, headBudget);
  const tailText = sliceUtf16SafeTail(normalized, finalTailBudget);
  const combined = `${headText}${headMarker}${diagText}${tailMarker}${tailText}`;
  return combined.length <= args.maxChars ? combined : sliceUtf16SafeHead(combined, args.maxChars);
}
