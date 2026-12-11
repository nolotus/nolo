import { markdownToSlate } from "create/editor/transforms/markdownToSlate";

export type StreamingMarkdownModel =
  | { kind: "plain-text"; content: string }
  | { kind: "structured"; nodes: any[] };

interface IncrementalMarkdownCacheEntry {
  frozenPrefix: string;
  frozenNodes: any[];
  lastContent: string;
  lastModel: StreamingMarkdownModel;
}

const MAX_STREAMING_MARKDOWN_CACHE_ENTRIES = 8;
const incrementalCache: IncrementalMarkdownCacheEntry[] = [];

const FENCE_OPEN_RE = /^[ ]{0,3}(`{3,}|~{3,})/;
const LIST_MARKER_RE = /^[ ]{0,3}(?:[-*+]|\d+[.)])\s/;
const REF_LINK_DEF_RE = /^[ ]{0,3}\[[^\]]+\]:\s/;
const BLOCKQUOTE_RE = /^[ ]{0,3}>/;
const INDENTED_CONTINUATION_RE = /^(?: {2,}|\t)/;

function isPlainTextLeaf(node: any): boolean {
  return (
    typeof node?.text === "string" &&
    Object.keys(node).every((key) => key === "text")
  );
}

function isPlainTextParagraph(node: any): boolean {
  return (
    node?.type === "paragraph" &&
    Array.isArray(node.children) &&
    node.children.every(isPlainTextLeaf)
  );
}

function toStreamingModel(content: string, nodes: any[]): StreamingMarkdownModel {
  if (nodes.length === 1 && isPlainTextParagraph(nodes[0])) {
    return { kind: "plain-text", content };
  }
  if (nodes.length > 0) {
    return { kind: "structured", nodes };
  }
  return { kind: "plain-text", content };
}

/**
 * Finds the furthest byte offset in `tail` that ends a top-level Markdown block
 * guaranteed not to change when more streaming tokens arrive after it:
 * - Never splits inside an open fenced code block (``` or ~~~)
 * - Never splits across loose lists, indented continuations, or blockquotes
 * - Bails out (-1) if a reference-style link definition `[id]: url` is detected,
 *   allowing full-document re-parse so earlier reference links resolve identically.
 */
export function findSafeMarkdownFreezeOffset(tail: string): number {
  let pos = 0;
  const len = tail.length;
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  let sawContentBeforeBlank = false;
  let sawBlankSinceContent = false;
  let splitAfterBlankOffset = 0;
  let lastSafeSplitOffset = 0;

  while (pos < len) {
    let lineEnd = tail.indexOf("\n", pos);
    const hasNewline = lineEnd !== -1;
    if (!hasNewline) lineEnd = len;
    const rawLine =
      lineEnd > pos && tail.charCodeAt(lineEnd - 1) === 13
        ? tail.slice(pos, lineEnd - 1)
        : tail.slice(pos, lineEnd);
    const nextPos = hasNewline ? lineEnd + 1 : len;

    if (fenceChar !== null) {
      const trimmed = rawLine.trim();
      let count = 0;
      while (count < trimmed.length && trimmed.charCodeAt(count) === fenceChar.charCodeAt(0)) {
        count++;
      }
      if (count >= fenceLen && count === trimmed.length && rawLine.length - rawLine.trimStart().length <= 3) {
        fenceChar = null;
        fenceLen = 0;
      }
      pos = nextPos;
      continue;
    }

    if (REF_LINK_DEF_RE.test(rawLine)) {
      return -1;
    }

    const isBlank = rawLine.trim().length === 0;
    if (isBlank) {
      if (sawContentBeforeBlank) {
        sawBlankSinceContent = true;
        splitAfterBlankOffset = nextPos;
      }
      pos = nextPos;
      continue;
    }

    // Non-blank line outside fence: if preceded by a blank line, only freeze once
    // the following line is complete (`hasNewline`) so partial streaming tokens like
    // `-`, `1.`, or `[ref]` never prematurely split a loose list or reference def.
    if (sawBlankSinceContent) {
      const mayContinuePrevBlock =
        !hasNewline ||
        LIST_MARKER_RE.test(rawLine) ||
        INDENTED_CONTINUATION_RE.test(rawLine) ||
        BLOCKQUOTE_RE.test(rawLine);
      if (!mayContinuePrevBlock && splitAfterBlankOffset > 0) {
        lastSafeSplitOffset = splitAfterBlankOffset;
      }
      sawBlankSinceContent = false;
    }

    const fenceMatch = FENCE_OPEN_RE.exec(rawLine);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      // CommonMark: backtick info strings cannot contain backticks.
      const info = rawLine.slice(fenceMatch[0].length);
      if (marker[0] !== "`" || !info.includes("`")) {
        fenceChar = marker[0] as "`" | "~";
        fenceLen = marker.length;
      }
    }

    sawContentBeforeBlank = true;
    pos = nextPos;
  }

  return lastSafeSplitOffset;
}

function findMatchingCacheEntry(content: string): IncrementalMarkdownCacheEntry | null {
  let bestIdx = -1;
  let bestPrefixLen = -1;
  for (let i = incrementalCache.length - 1; i >= 0; i--) {
    const entry = incrementalCache[i]!;
    if (entry.lastContent === content) {
      // Exact cache hit: promote to MRU
      incrementalCache.splice(i, 1);
      incrementalCache.push(entry);
      return entry;
    }
    if (
      entry.frozenPrefix.length > bestPrefixLen &&
      content.length >= entry.frozenPrefix.length &&
      content.startsWith(entry.frozenPrefix) &&
      (entry.frozenPrefix.length > 0 || content.startsWith(entry.lastContent))
    ) {
      bestIdx = i;
      bestPrefixLen = entry.frozenPrefix.length;
    }
  }
  if (bestIdx >= 0) {
    const [entry] = incrementalCache.splice(bestIdx, 1);
    incrementalCache.push(entry!);
    return entry!;
  }
  return null;
}

function storeCacheEntry(entry: IncrementalMarkdownCacheEntry): void {
  const existingIdx = incrementalCache.indexOf(entry);
  if (existingIdx >= 0) {
    incrementalCache.splice(existingIdx, 1);
  } else if (incrementalCache.length >= MAX_STREAMING_MARKDOWN_CACHE_ENTRIES) {
    incrementalCache.shift();
  }
  incrementalCache.push(entry);
}

export function resetStreamingMarkdownCacheForTests(): void {
  incrementalCache.length = 0;
}

/**
 * Incrementally builds the streaming Markdown AST in O(N) total work across a
 * stream instead of O(N^2) full-document re-parses:
 * - Completed top-level blocks before safe blank-line boundaries are parsed once
 *   and kept with stable object references so memoized React blocks skip re-rendering.
 * - Only the active trailing block is re-parsed on each frame.
 */
export function buildStreamingMarkdownModel(content: string): StreamingMarkdownModel {
  if (!content) {
    return { kind: "plain-text", content };
  }

  try {
    const cached = findMatchingCacheEntry(content);
    if (cached && cached.lastContent === content) {
      return cached.lastModel;
    }

    const baseFrozenPrefix = cached ? cached.frozenPrefix : "";
    const baseFrozenNodes = cached ? cached.frozenNodes : [];
    const tail = content.slice(baseFrozenPrefix.length);
    const splitOffset = findSafeMarkdownFreezeOffset(tail);

    // Reference-style link definition detected: fall back to full-document parse
    if (splitOffset === -1) {
      const nodes = markdownToSlate(content) || [];
      const model = toStreamingModel(content, nodes);
      const entry: IncrementalMarkdownCacheEntry = {
        frozenPrefix: "",
        frozenNodes: [],
        lastContent: content,
        lastModel: model,
      };
      storeCacheEntry(entry);
      return model;
    }

    let nextFrozenPrefix = baseFrozenPrefix;
    let nextFrozenNodes = baseFrozenNodes;

    if (splitOffset > 0) {
      const newlyCompletedChunk = tail.slice(0, splitOffset);
      const completedNodes = markdownToSlate(newlyCompletedChunk) || [];
      nextFrozenPrefix = content.slice(0, baseFrozenPrefix.length + splitOffset);
      nextFrozenNodes =
        baseFrozenNodes.length > 0
          ? [...baseFrozenNodes, ...completedNodes]
          : completedNodes;
    }

    const activeTail = content.slice(nextFrozenPrefix.length);
    const tailNodes = activeTail ? markdownToSlate(activeTail) || [] : [];
    const combinedNodes =
      nextFrozenNodes.length > 0
        ? [...nextFrozenNodes, ...tailNodes]
        : tailNodes;
    const model = toStreamingModel(content, combinedNodes);

    if (cached) {
      cached.frozenPrefix = nextFrozenPrefix;
      cached.frozenNodes = nextFrozenNodes;
      cached.lastContent = content;
      cached.lastModel = model;
    } else {
      storeCacheEntry({
        frozenPrefix: nextFrozenPrefix,
        frozenNodes: nextFrozenNodes,
        lastContent: content,
        lastModel: model,
      });
    }

    return model;
  } catch {
    // Fall through to plain-text rendering when markdown parsing fails.
  }

  return { kind: "plain-text", content };
}
