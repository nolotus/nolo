import type {
  MemoryExportOptions,
  ParsedMemoryCandidate,
  PortableMemoryItem,
} from "./types";

const MAX_MEMORY_ITEM_CHARS = 500;
const MIN_MEMORY_ITEM_CHARS = 4;

/**
 * Copyable prompt templates (aligned with Gemini's "Import memory" UX) that
 * users paste into ChatGPT, Claude, or Gemini to extract portable memories.
 */
export const MEMORY_IMPORT_PROMPTS: Record<"zh" | "en", string> = {
  zh: [
    "请把你记住的关于我的所有重要信息、偏好、工作流和长期背景，按以下分类用简洁的要点列表输出，方便我迁移到其他 AI 平台：",
    "",
    "## 个人背景与角色",
    "- ...",
    "",
    "## 偏好与沟通风格",
    "- ...",
    "",
    "## 正在进行的项目与目标",
    "- ...",
    "",
    "## 工作流程与常用规则",
    "- ...",
    "",
    "要求：每条独立完整、只写已确认的事实或偏好，不要编造，不要包含一次性临时问题。",
  ].join("\n"),
  en: [
    "Please export all important facts, preferences, workflows, and ongoing context you remember about me as concise bullet points grouped under these headings so I can import them into another AI platform:",
    "",
    "## Background & Role",
    "- ...",
    "",
    "## Preferences & Communication Style",
    "- ...",
    "",
    "## Ongoing Projects & Goals",
    "- ...",
    "",
    "## Workflows & Rules",
    "- ...",
    "",
    "Keep each bullet self-contained and factual. Include only confirmed details and skip one-off questions.",
  ].join("\n"),
};

/**
 * Formats Nolo's structured memories into clean, paste-ready Markdown text
 * suitable for pasting directly into Gemini's "Add memory" field or other AI apps.
 */
export function formatMemoriesForExport(
  items: readonly PortableMemoryItem[],
  options: MemoryExportOptions = {},
): string {
  const locale = options.locale ?? "en";
  const active = items
    .map((item) => ({ ...item, content: item.content.trim() }))
    .filter((item) => item.content.length > 0);

  if (active.length === 0) return "";

  const residentItems = active.filter((i) => i.resident);
  const proceduralItems = active.filter((i) => !i.resident && i.kind === "procedural");
  const semanticItems = active.filter(
    (i) => !i.resident && (i.kind === "semantic" || !i.kind),
  );
  const episodicItems = active.filter((i) => !i.resident && i.kind === "episodic");

  const labels =
    locale === "zh"
      ? {
          header: options.userLabel
            ? `# 关于 ${options.userLabel} 的记忆与偏好`
            : "# 个人记忆与偏好",
          resident: "## 核心偏好与常驻规则",
          procedural: "## 工作流与操作习惯",
          semantic: "## 背景与长期事实",
          episodic: "## 近期重要进展",
        }
      : {
          header: options.userLabel
            ? `# Memories & Preferences for ${options.userLabel}`
            : "# Personal Memories & Preferences",
          resident: "## Core Preferences & Standing Rules",
          procedural: "## Workflows & Habits",
          semantic: "## Background & Facts",
          episodic: "## Recent Context & Milestones",
        };

  const sections: string[] = [labels.header];
  const pushSection = (heading: string, group: PortableMemoryItem[]) => {
    if (group.length === 0) return;
    sections.push("", heading);
    for (const item of group) {
      sections.push(`- ${item.content}`);
    }
  };

  pushSection(labels.resident, residentItems);
  pushSection(labels.procedural, proceduralItems);
  pushSection(labels.semantic, semanticItems);
  pushSection(labels.episodic, episodicItems);

  return sections.join("\n").trim();
}

function inferMetadataFromHeading(heading: string): {
  kind: "semantic" | "procedural" | "episodic";
  facet?: string;
  resident?: boolean;
} {
  const h = heading.toLowerCase();
  if (/偏好|风格|preference|style|standing|rule|常驻/.test(h)) {
    return { kind: "procedural", facet: "preference", resident: true };
  }
  if (/流程|习惯|workflow|habit|rule|规则/.test(h)) {
    return { kind: "procedural", facet: "style" };
  }
  if (/项目|目标|project|goal|近期|recent|milestone/.test(h)) {
    return { kind: "episodic", facet: "goal" };
  }
  return { kind: "semantic", facet: "explicit-memory" };
}

/**
 * Parses pasted memory text (from ChatGPT, Claude, or Gemini) into deduplicated
 * candidate memory items for checklist review prior to calling `/api/memory/remember`.
 */
export function parseImportedMemoryText(rawText: string): ParsedMemoryCandidate[] {
  if (typeof rawText !== "string" || !rawText.trim()) return [];

  const lines = rawText.split(/\r?\n/);
  const candidates: ParsedMemoryCandidate[] = [];
  const seenNormalized = new Set<string>();

  let currentMeta: {
    kind: "semantic" | "procedural" | "episodic";
    facet?: string;
    resident?: boolean;
  } = { kind: "semantic", facet: "explicit-memory" };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    // Track Markdown section headings as metadata hints.
    const headingMatch = /^#{1,6}\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      currentMeta = inferMetadataFromHeading(headingMatch[1]);
      continue;
    }

    // Skip horizontal rules or placeholder ellipses.
    if (/^[-*_]{3,}$/.test(trimmed) || /^[-*•]\s*\.{3,}$/.test(trimmed)) {
      continue;
    }

    // Strip leading bullet/numbered markers and surrounding bold labels cleanly.
    const cleaned = trimmed
      .replace(/^(?:[-*•▪︎◦]|\d+[.)、])\s+/, "")
      .replace(/^\*\*([^*]+)\*\*\s*[:：]\s*/, "$1: ")
      .trim();

    if (cleaned.length < MIN_MEMORY_ITEM_CHARS) continue;

    const clipped =
      cleaned.length > MAX_MEMORY_ITEM_CHARS
        ? `${cleaned.slice(0, MAX_MEMORY_ITEM_CHARS - 1).trimEnd()}…`
        : cleaned;

    const dedupeKey = clipped.toLowerCase().replace(/\s+/g, " ");
    if (seenNormalized.has(dedupeKey)) continue;
    seenNormalized.add(dedupeKey);

    candidates.push({
      content: clipped,
      kind: currentMeta.kind,
      ...(currentMeta.facet ? { facet: currentMeta.facet } : {}),
      ...(currentMeta.resident ? { resident: true } : {}),
    });
  }

  return candidates;
}
