/**
 * 等价于 Slate `Node.string` 的纯文本提取（拼接全部后代 Text 节点的 text）。
 * 本地实现以避免静态依赖 slate 运行时：本模块被 CLI/agent 的静态模块图引用。
 */
const slateNodeToString = (node: any): string => {
  if (typeof node?.text === "string") return node.text;
  const children = Array.isArray(node?.children) ? node.children : [];
  return children.map(slateNodeToString).join("");
};

// ================ 类型定义 ================
export type EditorContent = Array<{
  type: string;
  children: Array<{ text: string;[key: string]: any }>;
  [key: string]: any;
}>;

export const createEmptyParagraph = () => ({
  type: "paragraph",
  children: [{ text: "" }],
});

const ensureEditorContent = (
  slateData: EditorContent | null | undefined
): EditorContent =>
  Array.isArray(slateData) && slateData.length > 0
    ? slateData
    : [createEmptyParagraph()];

// ================ 工具函数 ================

/**
 * 从 Slate 数据中提取页面标题
 * @param slateData Slate 编辑器内容数据
 * @returns {string} 提取的标题或默认值 "新页面"
 */
export const extractTitleFromSlate = (slateData: EditorContent): string => {
  if (!Array.isArray(slateData) || slateData.length === 0) return "新页面";

  // 优先查找 heading-one 元素作为标题
  const titleNode = slateData.find((node) => node.type === "heading-one");

  if (titleNode) {
    // 使用 Slate 内置的 Node.string 工具，可靠地提取所有文本，即使标题中有格式
    const text = slateNodeToString(titleNode).trim();
    if (text) {
      return text;
    }
  }

  // 回退到查找第一个包含非空文本的块元素
  for (const node of slateData) {
    const text = slateNodeToString(node).trim();
    if (text) {
      if (text.length <= 30) return text;
      const last = text.charCodeAt(29);
      const end = last >= 0xd800 && last <= 0xdbff ? 29 : 30;
      return `${text.slice(0, end)}...`;
    }
  }

  return "新页面";
};

export const splitSlateTitleAndBody = (
  slateData: EditorContent | null | undefined,
  explicitTitle?: string | null
): { title: string; body: EditorContent } => {
  const content = ensureEditorContent(slateData);
  const firstNode = content[0];
  const hasExplicitTitle = explicitTitle !== undefined && explicitTitle !== null;
  const normalizedExplicitTitle = hasExplicitTitle
    ? explicitTitle.trim()
    : null;
  const firstNonEmptyText = content
    .map((node) => slateNodeToString(node).trim())
    .find(Boolean);

  if (firstNode?.type === "heading-one") {
    const firstText = slateNodeToString(firstNode).trim();
    const shouldTreatAsTitle =
      !!firstText &&
      (normalizedExplicitTitle == null || normalizedExplicitTitle === firstText);

    if (shouldTreatAsTitle) {
      const body = content.slice(1);
      return {
        title: firstText,
        body: ensureEditorContent(body),
      };
    }
  }

  return {
    title: normalizedExplicitTitle ?? (firstNonEmptyText || ""),
    body: content,
  };
};

export interface CategorizedMentions {
  tools: string[];
  pages: string[];
  agents: string[];
  spaces: string[];
}

/**
 * Extract categorized mentions for Context assembly
 */
export const extractCategorizedMentions = (slateData: EditorContent): CategorizedMentions => {
  const buckets = {
    tool: new Set<string>(),
    page: new Set<string>(),
    agent: new Set<string>(),
    space: new Set<string>(),
  };

  const traverse = (nodes: unknown[]) => {
    for (const node of nodes) {
      if (!node || typeof node !== "object") continue;
      const rec = node as Record<string, unknown>;
      if (
        rec.type === "mention" &&
        typeof rec.resourceId === "string" &&
        rec.resourceId &&
        typeof rec.resourceType === "string" &&
        Object.hasOwn(buckets, rec.resourceType)
      ) {
        buckets[rec.resourceType as keyof typeof buckets].add(rec.resourceId);
      }
      if (Array.isArray(rec.children)) {
        traverse(rec.children);
      }
    }
  };

  if (Array.isArray(slateData)) {
    traverse(slateData);
  }

  return {
    tools: [...buckets.tool],
    pages: [...buckets.page],
    agents: [...buckets.agent],
    spaces: [...buckets.space],
  };
};

/**
 * 从 Slate 数据中提取所有工具提及 (Mention) 的资源 ID
 * @param slateData Slate 编辑器内容数据
 * @returns {string[]} 去重后的工具资源 ID 列表
 */
export const extractMentionsFromSlate = (slateData: EditorContent): string[] =>
  extractCategorizedMentions(slateData).tools;
