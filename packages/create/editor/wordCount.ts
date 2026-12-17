import { Descendant, Node } from "slate";

/**
 * Zero-allocation word counter matching `/[a-zA-Z0-9]+|[\u4e00-\u9fa5]/g`:
 * - Contiguous ASCII alphanumeric runs count as 1 word
 * - Each CJK Unified Ideograph (`\u4e00`–`\u9fa5`) counts as 1 word
 */
export function countTextWords(text: string): number {
  if (typeof text !== "string" || text.length === 0) return 0;
  let count = 0;
  let inAsciiWord = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (
      (c >= 0x30 && c <= 0x39) || // 0-9
      (c >= 0x41 && c <= 0x5a) || // A-Z
      (c >= 0x61 && c <= 0x7a) // a-z
    ) {
      if (!inAsciiWord) {
        count += 1;
        inAsciiWord = true;
      }
    } else {
      inAsciiWord = false;
      if (c >= 0x4e00 && c <= 0x9fa5) {
        count += 1;
      }
    }
  }
  return count;
}

const blockWordCountCache = new WeakMap<Descendant, number>();

/**
 * Counts words across Slate top-level nodes using per-block `WeakMap` caching.
 * Because Slate preserves object identity for unchanged blocks across edits
 * (structural sharing), typing in 1 block of a 200-block document recounts
 * only the edited block instead of concatenating and regex-scanning the entire doc.
 */
export function countSlateWords(nodes: readonly Descendant[]): number {
  if (!Array.isArray(nodes) || nodes.length === 0) return 0;
  let total = 0;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!node || typeof node !== "object") continue;
    const cached = blockWordCountCache.get(node);
    if (cached !== undefined) {
      total += cached;
      continue;
    }
    const blockCount = countTextWords(Node.string(node));
    blockWordCountCache.set(node, blockCount);
    total += blockCount;
  }
  return total;
}
