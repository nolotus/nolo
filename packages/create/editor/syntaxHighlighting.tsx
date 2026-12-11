import React, { useCallback, useMemo } from "react";
import {
  Editor,
  Node,
  Element as SlateElement,
  Range,
  NodeEntry,
  Path,
} from "slate";
import { useSlate, ReactEditor } from "slate-react";
import { History } from "slate-history";
import Prism from "./prismRuntime";

// 常用语言静态引入，确保立即可用
import "prismjs/components/prism-javascript";
import "prismjs/components/prism-jsx";
import "prismjs/components/prism-typescript";
import "prismjs/components/prism-tsx";
import "prismjs/components/prism-json";
import "prismjs/components/prism-yaml";
import "prismjs/components/prism-python";
import "prismjs/components/prism-markup-templating";
import "prismjs/components/prism-php";
import "prismjs/components/prism-sql";
import "prismjs/components/prism-java";
import "prismjs/components/prism-markdown";
import "prismjs/components/prism-diff";
import "prismjs/components/prism-mermaid";

import {
  CodeBlockType,
  CodeLineType,
  isCustomElement,
  type CodeBlockElement,
  type CodeLineElement,
} from "./types";
import { normalizeTokens } from "./utils/normalize-tokens";

type CustomEditor = ReactEditor &
  History & {
    nodeToDecorations?: Map<SlateElement, Range[]>;
  };

type NormalizedLineToken = { content: string | string[]; types?: string[] };

interface CachedBlockHighlight {
  language: string;
  codeLines: CodeLineElement[];
  normalized: NormalizedLineToken[][];
  pathKey: string;
  decorations: Map<SlateElement, Range[]>;
}

/**
 * Slate's document tree uses structural sharing: unchanged CodeBlock nodes keep
 * the exact same object reference (`===`) across keystrokes elsewhere in the doc.
 * WeakMap-keyed caching gives O(1) reuse when both block & path are unchanged,
 * and skips Prism.tokenize + normalizeTokens even when a block's path shifts
 * (e.g., inserting/deleting paragraphs above it). Automatically GC'd on edit.
 */
const blockHighlightCache = new WeakMap<SlateElement, CachedBlockHighlight>();

const pathToKey = (path: Path): string => path.join(",");

const buildDecorationsFromNormalized = (
  codeLines: readonly CodeLineElement[],
  normalized: readonly NormalizedLineToken[][],
  blockPath: Path
): Map<SlateElement, Range[]> => {
  const nodeToDecorations = new Map<SlateElement, Range[]>();
  const lineCount = Math.min(normalized.length, codeLines.length);

  for (let lineIndex = 0; lineIndex < lineCount; lineIndex++) {
    const element = codeLines[lineIndex]!;
    const lineTokens = normalized[lineIndex]!;
    const ranges: Range[] = [];
    let offset = 0;
    const path: Path = [...blockPath, lineIndex, 0];

    for (let i = 0; i < lineTokens.length; i++) {
      const token = lineTokens[i]!;
      const content = typeof token.content === "string" ? token.content : "";
      const length = content.length;
      if (length === 0) continue;

      const start = offset;
      const end = start + length;
      const range: Record<string, unknown> = {
        anchor: { path, offset: start },
        focus: { path, offset: end },
        token: true,
      };
      const types = token.types;
      if (types) {
        for (let t = 0; t < types.length; t++) {
          const typeName = types[t]!;
          if (typeName !== "text") {
            range[typeName] = true;
          }
        }
      }

      ranges.push(range as unknown as Range);
      offset = end;
    }

    nodeToDecorations.set(element, ranges);
  }

  return nodeToDecorations;
};

export const getChildNodeToDecorations = (
  [block, blockPath]: NodeEntry,
  prismLib: typeof Prism = Prism
): Map<SlateElement, Range[]> => {
  if (
    !isCustomElement(block) ||
    block.type !== CodeBlockType ||
    !Array.isArray(block.children) ||
    block.preview === "true"
  ) {
    return new Map<SlateElement, Range[]>();
  }

  const language = (block.language || "plain").toLowerCase();
  const pathKey = pathToKey(blockPath);
  const cached = blockHighlightCache.get(block);

  if (cached && cached.language === language) {
    // Tier 1: exact block + exact path → O(1) zero-allocation reuse.
    if (cached.pathKey === pathKey) {
      return cached.decorations;
    }
    // Tier 2: block unchanged, path shifted → skip Prism.tokenize & normalizeTokens.
    const restamped = buildDecorationsFromNormalized(
      cached.codeLines,
      cached.normalized,
      blockPath
    );
    cached.pathKey = pathKey;
    cached.decorations = restamped;
    return restamped;
  }

  const codeLines = block.children.filter(
    (child): child is CodeLineElement =>
      isCustomElement(child) && child.type === CodeLineType
  );
  if (codeLines.length === 0) return new Map<SlateElement, Range[]>();

  const grammar =
    prismLib.languages[language] || prismLib.languages.plain || {};

  let text = "";
  try {
    text = codeLines.map((line) => Node.string(line)).join("\n");
  } catch (e) {
    console.error("从代码行提取文本时出错:", e);
    return new Map<SlateElement, Range[]>();
  }

  let tokens;
  try {
    tokens = prismLib.tokenize(text, grammar);
  } catch (e) {
    console.error(`Prism 在处理 ${language} 时出错:`, e);
    return new Map<SlateElement, Range[]>();
  }

  const normalized = normalizeTokens(tokens) as NormalizedLineToken[][];
  const decorations = buildDecorationsFromNormalized(
    codeLines,
    normalized,
    blockPath
  );

  blockHighlightCache.set(block, {
    language,
    codeLines,
    normalized,
    pathKey,
    decorations,
  });

  return decorations;
};

export const useDecorate = (editor: CustomEditor) => {
  return useCallback(
    ([node]: NodeEntry): Range[] => {
      const decorations = editor.nodeToDecorations;
      if (
        isCustomElement(node) &&
        node.type === CodeLineType &&
        decorations?.has(node)
      ) {
        return decorations.get(node)!;
      }
      return [];
    },
    [editor]
  );
};

interface SetNodeToDecorationsProps {
  highlightEnabled: boolean;
  docVersion: number;
}

export const SetNodeToDecorations: React.FC<SetNodeToDecorationsProps> = ({
  highlightEnabled,
  docVersion,
}) => {
  const editor = useSlate() as CustomEditor;

  const nodeToDecorations = useMemo(() => {
    const merged = new Map<SlateElement, Range[]>();
    if (!highlightEnabled) {
      return merged;
    }
    for (const entry of Editor.nodes(editor, {
      at: [],
      match: (n) =>
        isCustomElement(n) &&
        n.type === CodeBlockType &&
        (n as CodeBlockElement).preview !== "true",
    })) {
      const blockDecorations = getChildNodeToDecorations(entry, Prism);
      for (const [k, v] of blockDecorations) {
        merged.set(k, v);
      }
    }
    return merged;
  }, [editor, docVersion, highlightEnabled]);

  editor.nodeToDecorations = nodeToDecorations;
  return null;
};
