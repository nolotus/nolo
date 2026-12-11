/**
 * 3A: Compacted-history recallable archive snapshot.
 *
 * When localAutoCompaction folds older turns into a summary, this helper writes
 * a secret-scrubbed JSONL snapshot of the folded slice into the existing
 * `toolSpillStore` directory (.nolo/spills or NOLO_SPILL_DIR, reusing its
 * 50MB LRU / 24h TTL / publication-grace lifecycle) and appends a single-line
 * pointer to the summary so the model can grep/read pre-compaction details on
 * demand without paying permanent context tokens or breaking KV prefix cache.
 */
import { existsSync } from "node:fs";
import { scrubSecrets } from "./secretScrubber";
import { spillToolOutput } from "./toolSpillStore";
import type { AgentRuntimeChatMessage } from "./types";

export const COMPACTED_ARCHIVE_PREFIX = "[compacted_archive]";
const MAX_ARCHIVE_CACHE_ENTRIES = 64;
const archiveBySourceHash = new Map<string, CompactedArchiveResult>();

export function getCompactedArchiveBySourceHash(sourceHash?: string): CompactedArchiveResult | undefined {
  if (!sourceHash) return undefined;
  const hit = archiveBySourceHash.get(sourceHash);
  if (!hit) return undefined;
  if (!existsSync(hit.spillPath)) {
    archiveBySourceHash.delete(sourceHash);
    return undefined;
  }
  // Refresh LRU order on hit so hot archives are retained under capacity pressure.
  archiveBySourceHash.delete(sourceHash);
  archiveBySourceHash.set(sourceHash, hit);
  return hit;
}

export function __getCompactedArchiveCacheSizeForTests(): number {
  return archiveBySourceHash.size;
}

export function __resetCompactedArchiveCacheForTests(): void {
  archiveBySourceHash.clear();
}

export type CompactedArchiveResult = {
  spillPath: string;
  displayPath: string;
  messageCount: number;
};

function stringifyMessageContent(content: AgentRuntimeChatMessage["content"]): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part: any) => {
        if (typeof part === "string") return part;
        if (part && typeof part.text === "string") return part.text;
        if (part && part.type === "image_url") return "[image]";
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

/**
 * Serializes a folded message slice into secret-scrubbed JSONL and spills it
 * to disk. Strictly fail-open: returns `undefined` if the slice is empty or
 * disk storage is unavailable.
 */
export function archiveCompactedHistorySlice(args: {
  messages: readonly AgentRuntimeChatMessage[];
  sourceHash?: string;
  workspaceRoot?: string;
  baseDir?: string;
}): CompactedArchiveResult | undefined {
  if (!args.messages.length) return undefined;
  try {
    const lines: string[] = [];
    for (let i = 0; i < args.messages.length; i++) {
      const msg = args.messages[i]!;
      const rawText = stringifyMessageContent(msg.content);
      const safeContent = rawText ? scrubSecrets(rawText).cleaned : "";
      const record: Record<string, unknown> = {
        idx: i,
        role: msg.role,
        ...(msg.toolName ? { toolName: msg.toolName } : {}),
        ...(msg.tool_call_id ? { tool_call_id: msg.tool_call_id } : {}),
        ...(Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0
          ? {
              tool_calls: msg.tool_calls.map((c) => ({
                id: c.id,
                name: c.function?.name,
                arguments: c.function?.arguments ? scrubSecrets(c.function.arguments).cleaned : "",
              })),
            }
          : {}),
        ...(safeContent ? { content: safeContent } : {}),
      };
      lines.push(JSON.stringify(record));
    }
    const spilled = spillToolOutput({
      content: lines.join("\n") + "\n",
      toolName: "compacted-history",
      workspaceRoot: args.workspaceRoot,
      baseDir: args.baseDir,
    });
    const result: CompactedArchiveResult = {
      spillPath: spilled.spillPath,
      displayPath: spilled.displayPath,
      messageCount: args.messages.length,
    };
    if (args.sourceHash) {
      if (archiveBySourceHash.has(args.sourceHash)) {
        archiveBySourceHash.delete(args.sourceHash);
      } else if (archiveBySourceHash.size >= MAX_ARCHIVE_CACHE_ENTRIES) {
        const oldestHash = archiveBySourceHash.keys().next().value;
        if (oldestHash !== undefined) {
          archiveBySourceHash.delete(oldestHash);
        }
      }
      archiveBySourceHash.set(args.sourceHash, result);
    }
    return result;
  } catch {
    return undefined;
  }
}

export function appendCompactedArchivePointer(
  summary: string,
  archive: CompactedArchiveResult | undefined,
): string {
  const trimmed = summary.trim();
  if (!trimmed || !archive) return trimmed;
  const pointerLine = `${COMPACTED_ARCHIVE_PREFIX} ${archive.messageCount} msgs -> ${archive.displayPath} (searchFiles/readFile on demand)`;
  const cleanedLines = trimmed
    .split("\n")
    .filter((line) => !line.trimStart().startsWith(COMPACTED_ARCHIVE_PREFIX));
  const base = cleanedLines.join("\n").trimEnd();
  if (!base) return pointerLine;
  return `${base}\n${pointerLine}`;
}
