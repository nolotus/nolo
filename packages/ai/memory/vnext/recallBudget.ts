import { estimateTokenCount } from "../../context/tokenUtils";
import { DEFAULT_MEMORY_OVERLAY_TOKEN_BUDGET } from "../overlay";

// No deep-recall-specific default is specified in the proposal. Reuse the
// existing memory allowance (3200 estimated tokens); callers can trade context
// cost for coverage via maxInputTokens/maxContextTokens. This is an estimator
// hard cap, not a claim about a provider's tokenizer or wire-level framing.
const DEFAULT_DEEP_MEMORY_TOKENS = DEFAULT_MEMORY_OVERLAY_TOKEN_BUDGET;
export const resolveMemoryBudget = (value?: number): number => {
  const budget = value ?? DEFAULT_DEEP_MEMORY_TOKENS;
  if (!Number.isSafeInteger(budget) || budget < 512) {
    throw new Error("memory budget must be a safe integer >= 512 estimated tokens");
  }
  return budget;
};

export interface MemoryBudgetTrace {
  maxTokens: number;
  usedTokens: number;
  truncated: boolean;
  queryTruncated?: boolean;
  omittedCandidates?: number;
  offeredCandidates: number;
  totalCandidates: number;
}

const CLIP_SUFFIX = "…[truncated]";
const CLIP_SUFFIX_QUARTER_TOKENS = CLIP_SUFFIX.length; // all non-CJK chars => 1 quarter-token each

// Token-aware prefix truncation in O(min(text.length, maxTokens * 4)) time
// using exact additive quarter-token weights matching estimateTokenCount.
export const clipMemoryText = (text: string, maxTokens: number): string => {
  if (!Number.isFinite(maxTokens) || maxTokens <= 0) return "";
  const maxQuarterTokens = Math.floor(maxTokens) * 4;
  if (maxQuarterTokens <= 0) return "";
  const prefixLimitQuarterTokens = maxQuarterTokens - CLIP_SUFFIX_QUARTER_TOKENS;
  const len = text.length;
  let quarterTokens = 0;
  let fitEnd = 0;
  for (let i = 0; i < len; i++) {
    const code = text.charCodeAt(i);
    quarterTokens +=
      (code >= 0x4e00 && code <= 0x9fa5) || (code >= 0x3400 && code <= 0x4dbf) ? 6 : 1;
    if (quarterTokens <= prefixLimitQuarterTokens) {
      fitEnd = i + 1;
    } else if (quarterTokens > maxQuarterTokens) {
      if (prefixLimitQuarterTokens < 0) return "";
      // Avoid leaving a dangling UTF-16 high surrogate.
      if (fitEnd > 0) {
        const lastCode = text.charCodeAt(fitEnd - 1);
        if (lastCode >= 0xd800 && lastCode <= 0xdbff) fitEnd--;
      }
      return text.slice(0, fitEnd) + CLIP_SUFFIX;
    }
  }
  return text;
};

export type MemoryPromptRow = Record<string, unknown>;
const DESCRIPTIVE_FIELDS = new Set(["text", "name", "facet", "subtype", "value", "aliases"]);

const UNSAFE_ROW_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const compactMemoryRowWithFlag = (
  row: MemoryPromptRow,
  fieldTokens = 128,
): { row: MemoryPromptRow; clipped: boolean } => {
  const safeFieldTokens =
    typeof fieldTokens === "number" && Number.isFinite(fieldTokens) && fieldTokens > 0
      ? Math.floor(fieldTokens)
      : 128;
  let clipped = false;
  const compacted: MemoryPromptRow = {};
  for (const [key, value] of Object.entries(row)) {
    if (UNSAFE_ROW_KEYS.has(key)) continue;
    if (DESCRIPTIVE_FIELDS.has(key)) {
      const text = typeof value === "string" ? value : JSON.stringify(value) ?? "";
      const clippedText = clipMemoryText(text, safeFieldTokens);
      if (clippedText !== text) {
        compacted[key] = clippedText;
        clipped = true;
        continue;
      }
    }
    compacted[key] = value;
  }
  return { row: compacted, clipped };
};

export const compactMemoryRow = (row: MemoryPromptRow, fieldTokens = 128): MemoryPromptRow =>
  compactMemoryRowWithFlag(row, fieldTokens).row;

export const memoryMessageTokens = (messages: Array<{ content: string }>): number =>
  messages.reduce((sum, message) => sum + estimateTokenCount(message.content) + 8, 0);

/**
 * Exact additive quarter-token weight matching `estimateTokenCount` in `ai/context/tokenUtils.ts`:
 * - CJK char (U+4E00..U+9FA5, U+3400..U+4DBF): 1.5 tokens = 6 quarter-tokens
 * - Any other UTF-16 code unit: 0.25 tokens = 1 quarter-token
 * Therefore `estimateTokenCount(a + b) === Math.ceil((quarterTokens(a) + quarterTokens(b)) / 4)`
 * with zero boundary error.
 */
const countQuarterTokens = (text: string): number => {
  const len = text.length;
  if (len === 0) return 0;
  let chineseChars = 0;
  for (let i = 0; i < len; i++) {
    const code = text.charCodeAt(i);
    if ((code >= 0x4e00 && code <= 0x9fa5) || (code >= 0x3400 && code <= 0x4dbf)) {
      chineseChars++;
    }
  }
  return len + chineseChars * 5;
};

const SYSTEM_BUDGET_DISCLAIMER =
  "\nThis is a budgeted subset. Omitted candidates are unknown, not absent. Select only supplied exact ids; never infer nonexistence from omissions.";

export const buildBudgetedMemoryInput = (input: {
  system: string;
  query: string;
  rows: MemoryPromptRow[];
  maxTokens?: number;
}) => {
  const maxTokens = resolveMemoryBudget(input.maxTokens);
  const query = clipMemoryText(input.query, Math.floor(maxTokens / 4));
  const systemContent = input.system + SYSTEM_BUDGET_DISCLAIMER;
  const systemTokens = estimateTokenCount(systemContent) + 8;

  const userPrefix = `Query:\n${query}\n\nMemory catalog:\n{"candidates":[`;
  const userSuffix = "]}";
  let userQuarterTokens = countQuarterTokens(userPrefix) + countQuarterTokens(userSuffix);

  if (systemTokens + Math.ceil(userQuarterTokens / 4) + 8 > maxTokens) {
    throw new Error("memory budget cannot fit instructions and query");
  }

  const rows: MemoryPromptRow[] = [];
  const serializedRows: string[] = [];
  let clipped = false;

  for (const original of input.rows) {
    const { row, clipped: rowClipped } = compactMemoryRowWithFlag(original);
    const serialized = JSON.stringify(row);
    const commaQuarterTokens = serializedRows.length > 0 ? 1 : 0;
    const nextUserQuarterTokens = userQuarterTokens + commaQuarterTokens + countQuarterTokens(serialized);
    if (systemTokens + Math.ceil(nextUserQuarterTokens / 4) + 8 > maxTokens) {
      continue;
    }
    rows.push(row);
    serializedRows.push(serialized);
    userQuarterTokens = nextUserQuarterTokens;
    if (rowClipped) clipped = true;
  }

  const result = [
    { role: "system" as const, content: systemContent },
    { role: "user" as const, content: `${userPrefix}${serializedRows.join(",")}${userSuffix}` },
  ];
  const usedTokens = systemTokens + Math.ceil(userQuarterTokens / 4) + 8;

  return {
    messages: result,
    rows,
    budget: {
      maxTokens,
      usedTokens,
      truncated: clipped || rows.length !== input.rows.length || query !== input.query,
      queryTruncated: query !== input.query,
      offeredCandidates: rows.length,
      totalCandidates: input.rows.length,
      omittedCandidates: input.rows.length - rows.length,
    } satisfies MemoryBudgetTrace,
  };
};
