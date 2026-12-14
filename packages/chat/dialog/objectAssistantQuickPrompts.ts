import type { ObjectAssistantKind } from "./objectAssistantRegistry";
import type { AssistantQuickPrompt } from "./PageAssistantPanel";

export const EPUB_QUICK_PROMPTS: ReadonlyArray<AssistantQuickPrompt> = [
  {
    label: "提炼本章要点",
    prompt: "请提炼当前这一章的核心论点、关键案例和可跳读部分。",
  },
  {
    label: "核查本章争议说法",
    prompt:
      "请核查当前这一章里有哪些缺乏可靠出处、容易引起争议或把推测说成定论的说法，并给出反方视角或原始出处线索。",
  },
  {
    label: "整理成空间笔记",
    prompt:
      "请把当前这一章的核心观点和关键结论整理成一篇结构化的读书笔记（适合直接保存到当前空间）。",
  },
] as const;

export const buildObjectAssistantQuickPrompts = (
  kind: ObjectAssistantKind,
  t: (key: string, fallback?: string) => string,
  options?: { hasEpubContext?: boolean },
): ReadonlyArray<AssistantQuickPrompt> | undefined => {
  if (kind === "file") {
    return options?.hasEpubContext ? EPUB_QUICK_PROMPTS : undefined;
  }

  if (kind === "table") {
    return [
      {
        label: t(
          "chat:objectAssistantQuickPrompts.table.buildDashboard.label",
          "生成看板应用",
        ),
        prompt: t(
          "chat:objectAssistantQuickPrompts.table.buildDashboard.prompt",
          "基于当前表格的数据结构，帮我生成一个可视化看板微应用并预览。",
        ),
      },
      {
        label: t(
          "chat:objectAssistantQuickPrompts.table.summarizeTrends.label",
          "汇总关键趋势",
        ),
        prompt: t(
          "chat:objectAssistantQuickPrompts.table.summarizeTrends.prompt",
          "帮我分析当前表格的数据分布，提炼关键结论与趋势。",
        ),
      },
      {
        label: t(
          "chat:objectAssistantQuickPrompts.table.auditAnomalies.label",
          "排查异常与空值",
        ),
        prompt: t(
          "chat:objectAssistantQuickPrompts.table.auditAnomalies.prompt",
          "帮我检查当前表格里的重复项、缺失值或异常数据，并给出清理建议。",
        ),
      },
    ];
  }

  if (kind === "page") {
    return [
      {
        label: t(
          "chat:objectAssistantQuickPrompts.page.summarizeKeyPoints.label",
          "提炼核心要点",
        ),
        prompt: t(
          "chat:objectAssistantQuickPrompts.page.summarizeKeyPoints.prompt",
          "帮我提炼这篇文档的核心结论与待办行动项。",
        ),
      },
      {
        label: t(
          "chat:objectAssistantQuickPrompts.page.polishStructure.label",
          "润色结构与表达",
        ),
        prompt: t(
          "chat:objectAssistantQuickPrompts.page.polishStructure.prompt",
          "帮我优化这篇文档的段落结构与文字表达，使其更清晰精炼。",
        ),
      },
      {
        label: t(
          "chat:objectAssistantQuickPrompts.page.extractIntoTable.label",
          "提取为数据表",
        ),
        prompt: t(
          "chat:objectAssistantQuickPrompts.page.extractIntoTable.prompt",
          "帮我把这篇文档里的结构化信息提取并创建为一张数据表。",
        ),
      },
    ];
  }

  return undefined;
};
