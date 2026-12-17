/**
 * 压缩摘要结构化质量自检（纯函数、零内容泄露）。
 *
 * 只返回数值计数与布尔值，绝不返回摘要原文、消息正文或文件路径，
 * 以便安全落入 compaction.jsonl 做长期趋势与回归观测。
 */

import type { FileOperation } from "./compactionShared";

export const COMPACTION_REQUIRED_SECTIONS = [
  "关键事实档案",
  "对话进展与待办",
  "文件操作清单",
] as const;

export const COMPACTION_REQUIRED_SLOTS = [
  "原始目标",
  "目标演化",
  "用户禁令与禁用资源",
  "已证伪的假设",
  "卡点与需用户决定",
  "输入未覆盖",
] as const;

export type CompactionSummaryQuality = {
  /** 命中的必填章节数（0..3）：关键事实档案 / 对话进展与待办 / 文件操作清单。 */
  sectionsPresent: number;
  sectionsComplete: boolean;
  /** 命中的关键槽位数（0..6）：原始目标 / 目标演化 / 用户禁令与禁用资源 / 已证伪的假设 / 卡点与需用户决定 / 输入未覆盖。 */
  requiredSlotsPresent: number;
  hasOriginalGoal: boolean;
  /**
   * 增量压缩时「原始目标」是否被保留：
   * - null：无前序摘要，或前序摘要本身未含可提取的「原始目标」；
   * - true：新摘要保留了前序「原始目标」核心文本；
   * - false：前序存在「原始目标」，但新摘要丢失或完全改写。
   */
  originalGoalPreserved: boolean | null;
  /** 待压缩消息中去重后的 write/edit 路径总数；未传 fileOps 时为 null。 */
  writtenPathsTotal: number | null;
  /** 上述 write/edit 路径在新摘要中原文命中的条数；未传 fileOps 时为 null。 */
  writtenPathsCovered: number | null;
};

const SECTION_HEADING_PATTERNS: ReadonlyArray<RegExp> = COMPACTION_REQUIRED_SECTIONS.map(
  (heading) => new RegExp(`^\\s*(?:#{1,6}\\s*)?${heading}\\s*[:：]?\\s*$`, "m"),
);

const SLOT_MARKER_PATTERNS: ReadonlyArray<{ slot: (typeof COMPACTION_REQUIRED_SLOTS)[number]; pattern: RegExp }> =
  COMPACTION_REQUIRED_SLOTS.map((slot) => ({
    slot,
    pattern: new RegExp(
      `(?:^|\\n)\\s*(?:[-*•]\\s*)?(?:\\*\\*)?[「【\\[]?${slot}[」】\\]]?(?:\\*\\*)?\\s*[:：]`,
      "m",
    ),
  }));

/** 提取「原始目标」所在行的正文（用于增量压缩前后比对，不对外暴露）。 */
function extractOriginalGoalText(text: string): string | null {
  const match = text.match(
    /(?:^|\n)\s*(?:[-*•]\s*)?(?:\*\*)?[「【\[]?原始目标[」】\]]?(?:\*\*)?\s*[:：]\s*([^\n]+)/,
  );
  if (!match?.[1]) return null;
  const normalized = normalizeForComparison(match[1]);
  return normalized.length > 0 ? normalized : null;
}

function normalizeForComparison(raw: string): string {
  return raw
    .replace(/[`*_~「」『』【】\[\]()"'“”‘’]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function isGoalPreserved(prevGoal: string, nextGoal: string | null): boolean {
  if (!nextGoal) return false;
  if (nextGoal === prevGoal || nextGoal.includes(prevGoal) || prevGoal.includes(nextGoal)) {
    return true;
  }
  // 字符 2-gram 重叠率（兼顾中英文，无外部依赖）：≥ 0.6 视为语义保留而非重写。
  const toBigrams = (s: string): Set<string> => {
    const compact = s.replace(/\s+/g, "");
    const grams = new Set<string>();
    if (compact.length < 2) {
      if (compact.length === 1) grams.add(compact);
      return grams;
    }
    for (let i = 0; i < compact.length - 1; i++) {
      grams.add(compact.slice(i, i + 2));
    }
    return grams;
  };
  const prevGrams = toBigrams(prevGoal);
  const nextGrams = toBigrams(nextGoal);
  if (prevGrams.size === 0) return true;
  let hits = 0;
  for (const g of prevGrams) {
    if (nextGrams.has(g)) hits++;
  }
  return hits / prevGrams.size >= 0.6;
}

export function inspectCompactionSummaryQuality(args: {
  newSummary: string;
  previousSummary?: string;
  fileOps?: readonly FileOperation[];
}): CompactionSummaryQuality {
  const text = typeof args.newSummary === "string" ? args.newSummary : "";

  let sectionsPresent = 0;
  for (const pattern of SECTION_HEADING_PATTERNS) {
    if (pattern.test(text)) sectionsPresent++;
  }

  let requiredSlotsPresent = 0;
  let hasOriginalGoal = false;
  for (const { slot, pattern } of SLOT_MARKER_PATTERNS) {
    if (pattern.test(text)) {
      requiredSlotsPresent++;
      if (slot === "原始目标") hasOriginalGoal = true;
    }
  }

  const prevGoal =
    typeof args.previousSummary === "string" && args.previousSummary.trim().length > 0
      ? extractOriginalGoalText(args.previousSummary)
      : null;
  const nextGoal = extractOriginalGoalText(text);
  const originalGoalPreserved = prevGoal === null ? null : isGoalPreserved(prevGoal, nextGoal);

  let writtenPathsTotal: number | null = null;
  let writtenPathsCovered: number | null = null;
  if (Array.isArray(args.fileOps)) {
    const writtenPaths = new Set<string>();
    for (const op of args.fileOps) {
      if ((op.type === "write" || op.type === "edit") && typeof op.path === "string" && op.path.trim()) {
        writtenPaths.add(op.path.trim());
      }
    }
    writtenPathsTotal = writtenPaths.size;
    let covered = 0;
    for (const path of writtenPaths) {
      if (text.includes(path)) covered++;
    }
    writtenPathsCovered = covered;
  }

  return {
    sectionsPresent,
    sectionsComplete: sectionsPresent === COMPACTION_REQUIRED_SECTIONS.length,
    requiredSlotsPresent,
    hasOriginalGoal,
    originalGoalPreserved,
    writtenPathsTotal,
    writtenPathsCovered,
  };
}
