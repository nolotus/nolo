import { markdownToSlate } from "create/editor/transforms/markdownToSlate";
import { slateToRenderMarkdown } from "create/editor/transforms/slateToRenderMarkdown";
import { slateToSimplifiedMarkdown } from "create/editor/transforms/slateToSimplifiedMarkdown";
import {
  createEmptyParagraph,
  extractMentionsFromSlate,
  type EditorContent,
} from "create/editor/utils/slateUtils";
import type { PageData } from "./types";

const SKILL_PROTOCOL_COMMENT_RE =
  /<!--\s*(?:skill-config|eval-config|workflow-config)\b[\s\S]*?-->/i;

export type PageDocumentOpsErrorCode = "SKILL_METADATA_PROTECTED";

export class PageDocumentOpsError extends Error {
  constructor(
    readonly code: PageDocumentOpsErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "PageDocumentOpsError";
  }
}

const cloneJsonValue = (value: unknown): unknown => {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    const len = value.length;
    const out = new Array(len);
    for (let i = 0; i < len; i++) {
      if (!(i in value)) {
        out[i] = null;
        continue;
      }
      const item = value[i];
      if (item === undefined || typeof item === "function" || typeof item === "symbol") {
        out[i] = null;
      } else {
        const cloned = cloneJsonValue(item);
        out[i] = cloned === undefined ? null : cloned;
      }
    }
    return out;
  }
  if (typeof value === "object") {
    const maybeToJson = (value as { toJSON?: () => unknown }).toJSON;
    if (typeof maybeToJson === "function") {
      return cloneJsonValue(maybeToJson.call(value));
    }
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key in record) {
      if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
      const v = record[key];
      if (v === undefined || typeof v === "function" || typeof v === "symbol") {
        continue;
      }
      const cloned = cloneJsonValue(v);
      if (cloned === undefined) continue;
      if (key === "__proto__") {
        Object.defineProperty(out, key, {
          value: cloned,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else {
        out[key] = cloned;
      }
    }
    return out;
  }
  return undefined;
};

const cloneJson = <T>(value: T): T => cloneJsonValue(value) as T;

/**
 * True when `slateData` is an authoritative Slate array (including explicit
 * empty `[]` or `[emptyParagraph]`). Only `undefined` / `null` indicates a
 * legacy content-only Page that predates Slate persistence.
 */
export const hasAuthoritativeSlateData = (
  pageData: Pick<PageData, "slateData"> | null | undefined,
): boolean => Array.isArray(pageData?.slateData);

const isPlainEmptyTextLeaf = (child: unknown): boolean => {
  if (!child || typeof child !== "object") return false;
  const record = child as Record<string, unknown>;
  return (
    typeof record.text === "string" &&
    record.text === "" &&
    typeof record.type !== "string"
  );
};

const isEmptyParagraphNode = (node: unknown): boolean => {
  if (!node || typeof node !== "object") return false;
  const record = node as Record<string, unknown>;
  if (record.type !== "paragraph") return false;
  const extraKeys = Object.keys(record).filter(
    (key) => key !== "type" && key !== "children",
  );
  if (extraKeys.length > 0) return false;
  if (!Array.isArray(record.children)) return false;
  return (
    record.children.length === 0 ||
    record.children.every(isPlainEmptyTextLeaf)
  );
};

/**
 * True when a Slate document represents an explicitly empty page (`[]` or one
 * or more plain empty paragraphs with no custom attributes or blocks).
 */
export const isEmptySlateDocument = (nodes: unknown): boolean => {
  if (!Array.isArray(nodes)) return false;
  if (nodes.length === 0) return true;
  return nodes.every(isEmptyParagraphNode);
};

/**
 * Detects embedded Skill / Eval / Workflow YAML protocol comment blocks in
 * Markdown input so ordinary Page writes cannot smuggle executable metadata.
 */
export const hasSkillMetadataCommentBlocks = (markdown: string): boolean =>
  typeof markdown === "string" && SKILL_PROTOCOL_COMMENT_RE.test(markdown);

/**
 * True when a Page carries Skill / Workflow / Eval executable metadata.
 */
export const isProtectedSkillPage = (
  pageData: Pick<PageData, "meta"> | null | undefined,
): boolean => {
  const meta = pageData?.meta;
  if (!meta || typeof meta !== "object") return false;
  return (
    meta.kind === "skill" ||
    Boolean(meta.skillConfig) ||
    Boolean(meta.workflowConfig) ||
    Boolean(meta.evalConfig)
  );
};

/**
 * Converts Markdown text into Slate block nodes without touching any existing
 * document nodes. Returns `[]` for empty/whitespace-only Markdown.
 */
export const markdownToSlateBlocks = (markdown: string): any[] => {
  if (typeof markdown !== "string" || markdown.length === 0) {
    return [];
  }
  const parsed = markdownToSlate(markdown);
  if (Array.isArray(parsed) && parsed.length > 0) {
    return parsed;
  }
  if (markdown.trim().length === 0) {
    return [];
  }
  return [{ type: "paragraph", children: [{ text: markdown }] }];
};

/**
 * Resolves the authoritative Slate nodes for a Page.
 *
 * - When `slateData` is an array (including explicit empty `[]`), returns a
 *   cloned copy of `slateData` and NEVER falls back to stale `content`.
 * - When `slateData` is missing (`null` / `undefined`), treats the record as a
 *   legacy content-only Page and converts `content` to Slate nodes.
 */
export const resolvePageSlateNodes = (
  pageData: Pick<PageData, "slateData" | "content">,
): any[] => {
  if (hasAuthoritativeSlateData(pageData)) {
    return cloneJson(pageData.slateData as any[]);
  }
  if (typeof pageData.content === "string" && pageData.content.length > 0) {
    return markdownToSlateBlocks(pageData.content);
  }
  return [];
};

/**
 * Resolves Markdown projection for reading a Page.
 *
 * - Authoritative `slateData` (including explicit empty `[]` or empty
 *   paragraph) ALWAYS wins over `content` cache.
 * - `content` is used ONLY as a legacy bridge when `slateData` is missing
 *   (`null` / `undefined`).
 */
export const resolvePageMarkdown = (
  pageData: Pick<PageData, "slateData" | "content">,
  options: { format?: "simplified" | "render" } = {},
): string => {
  const format = options.format ?? "simplified";
  if (hasAuthoritativeSlateData(pageData)) {
    const nodes = pageData.slateData as any[];
    if (isEmptySlateDocument(nodes)) {
      return "";
    }
    return format === "render"
      ? slateToRenderMarkdown(nodes)
      : slateToSimplifiedMarkdown(nodes);
  }
  return typeof pageData.content === "string" ? pageData.content : "";
};

const STANDARD_SLATE_BLOCK_TYPES = new Set([
  "paragraph",
  "heading-one",
  "heading-two",
  "heading-three",
  "heading-four",
  "heading-five",
  "heading-six",
  "list",
  "list-item",
  "quote",
  "code-block",
  "code-line",
  "table",
  "table-row",
  "table-cell",
  "image",
  "thematic-break",
  "html-block",
]);

export const summarizePageSlateStructure = (
  pageData: Pick<PageData, "slateData" | "content">,
): {
  blockCount: number;
  blockTypes: string[];
  hasCustomBlocks: boolean;
  legacyContentOnly: boolean;
} => {
  const legacyContentOnly = !hasAuthoritativeSlateData(pageData);
  const nodes = resolvePageSlateNodes(pageData);
  const typeSet = new Set<string>();
  let hasCustomBlocks = false;

  const inspect = (node: any) => {
    if (!node || typeof node !== "object") return;
    if (typeof node.type === "string" && node.type.length > 0) {
      typeSet.add(node.type);
      if (!STANDARD_SLATE_BLOCK_TYPES.has(node.type)) {
        hasCustomBlocks = true;
      }
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        if (child && typeof child === "object" && typeof child.type === "string") {
          inspect(child);
        }
      }
    }
  };

  for (const node of nodes) {
    inspect(node);
  }

  return {
    blockCount: nodes.length,
    blockTypes: Array.from(typeSet),
    hasCustomBlocks,
    legacyContentOnly,
  };
};

export interface ApplyPageContentMutationInput {
  mode: "append" | "replace";
  markdown: string;
  /**
   * Ordinary Page writes MUST leave this false (default). Only dedicated Skill
   * authoring flows may opt in to writing executable Skill metadata.
   */
  allowSkillMetadataWrite?: boolean;
  nowIso?: string;
}

export interface ApplyPageContentMutationResult {
  updatedPage: PageData;
  slateData: any[];
  renderMarkdown: string;
  tools: string[];
}

/**
 * Applies a lossless Slate append or explicit replace mutation to a Page.
 *
 * Invariants:
 * 1. `slateData` is the authoritative source of truth; stale `content` cache
 *    never overwrites newer `slateData`.
 * 2. Append converts ONLY the appended Markdown into Slate nodes and appends
 *    them directly onto existing `slateData` — never round-tripping existing
 *    blocks through Markdown.
 * 3. Ordinary writes (`allowSkillMetadataWrite !== true`) cannot inject or
 *    modify Skill / Eval / Workflow executable metadata.
 */
export const applyPageContentMutation = (
  originalData: PageData,
  input: ApplyPageContentMutationInput,
): ApplyPageContentMutationResult => {
  const {
    mode,
    markdown,
    allowSkillMetadataWrite = false,
    nowIso = new Date().toISOString(),
  } = input;

  if (!allowSkillMetadataWrite && hasSkillMetadataCommentBlocks(markdown)) {
    throw new PageDocumentOpsError(
      "SKILL_METADATA_PROTECTED",
      "Ordinary page content writes cannot inject or modify Skill/Workflow/Eval metadata blocks.",
    );
  }

  const incomingNodes = markdownToSlateBlocks(markdown);
  let finalSlateData: any[];

  if (mode === "append") {
    const baseNodes = resolvePageSlateNodes(originalData);
    if (incomingNodes.length === 0) {
      finalSlateData = baseNodes;
    } else if (isEmptySlateDocument(baseNodes)) {
      finalSlateData = incomingNodes;
    } else {
      finalSlateData = [...baseNodes, ...incomingNodes];
    }
  } else {
    finalSlateData =
      incomingNodes.length > 0 ? incomingNodes : [createEmptyParagraph()];
  }

  const renderMarkdown = isEmptySlateDocument(finalSlateData)
    ? ""
    : slateToRenderMarkdown(finalSlateData);
  const extractedTools = extractMentionsFromSlate(
    finalSlateData as EditorContent,
  );
  const tools =
    !allowSkillMetadataWrite &&
    isProtectedSkillPage(originalData) &&
    Array.isArray(originalData.tools)
      ? [...originalData.tools]
      : extractedTools;

  const updatedPage: PageData = {
    ...originalData,
    slateData: finalSlateData,
    content: renderMarkdown,
    tools,
    ...(originalData.meta !== undefined ? { meta: cloneJson(originalData.meta) } : {}),
    updated_at: nowIso,
  };

  return {
    updatedPage,
    slateData: finalSlateData,
    renderMarkdown,
    tools,
  };
};
