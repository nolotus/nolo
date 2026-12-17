/**
 * Canonical, framework-free types for cross-platform chat & memory portability
 * (ChatGPT, Claude, Gemini-compatible ChatGPT ZIP, and Nolo native archives).
 */

export type ArchiveSource = "chatgpt" | "claude" | "deepseek" | "grok" | "gemini" | "nolo";

export type PortableMessageRole = "user" | "assistant" | "system" | "tool";

export interface PortableAttachmentNote {
  kind: "image" | "file" | "audio" | "unknown";
  name?: string;
  mimeType?: string;
  assetPointer?: string;
}

export interface PortableMessage {
  /** Original message ID from the source platform, if present. */
  externalId?: string;
  role: PortableMessageRole;
  content: string;
  /** Optional chain-of-thought / reasoning text (Claude thinking, ChatGPT thoughts, Nolo reasoning_content). */
  reasoningContent?: string;
  /** Epoch milliseconds when the message was created. */
  createdAt?: number;
  /** Model identifier recorded by the source platform, if available. */
  model?: string;
  /** Non-text attachment metadata preserved as notes when binary media is not imported. */
  attachments?: PortableAttachmentNote[];
  /** Preserved verbatim for Nolo native lossless round-trip. */
  toolCalls?: unknown[];
  toolCallId?: string;
  toolName?: string;
}

export interface PortableConversation {
  /** Stable identifier from the source platform used for idempotent re-imports. */
  externalId: string;
  source: ArchiveSource;
  title: string;
  /** Epoch milliseconds. */
  createdAt: number;
  /** Epoch milliseconds. */
  updatedAt: number;
  messages: PortableMessage[];
  tags?: string[];
  /** Nolo-native lossless metadata (ignored by ChatGPT/Claude serializers). */
  spaceId?: string;
  summary?: string;
}

export interface PortableMemoryItem {
  id?: string;
  content: string;
  kind?: "episodic" | "semantic" | "procedural";
  facet?: string;
  resident?: boolean;
  tags?: string[];
  createdAt?: string;
  updatedAt?: string;
}

export interface ArchiveInspection {
  source: ArchiveSource | "unknown";
  entryCount: number;
  totalUncompressedBytes: number;
  conversationFiles: string[];
  projectFiles: string[];
  memoryFiles: string[];
  manifestFile?: string;
  userFile?: string;
  skippedBinaryCount: number;
}

export interface ParseWarning {
  code:
    | "SKIPPED_CONVERSATION"
    | "INVALID_JSON"
    | "CYCLE_DETECTED"
    | "MISSING_MESSAGES"
    | "UNSUPPORTED_ARCHIVE";
  message: string;
  externalId?: string;
  file?: string;
}

export interface ImportParseResult {
  source: ArchiveSource;
  conversations: PortableConversation[];
  memories: PortableMemoryItem[];
  warnings: ParseWarning[];
}

export interface ArchiveLimits {
  maxEntries?: number;
  maxTotalUncompressedBytes?: number;
  maxSingleEntryBytes?: number;
}

export interface NoloArchiveManifest {
  format: "nolo-chat-export";
  version: 1;
  exportedAt: string;
  conversationCount: number;
  memoryCount: number;
}

export interface MemoryExportOptions {
  /** Language of section headings and intro line. Defaults to "en". */
  locale?: "zh" | "en";
  /** Optional display name or label to include in the header. */
  userLabel?: string;
}

export interface ParsedMemoryCandidate {
  content: string;
  kind: "semantic" | "procedural" | "episodic";
  facet?: string;
  resident?: boolean;
}

export function parseConversationJsonChunks<TEntry>(options: {
  source: ArchiveSource;
  jsonTexts: readonly string[];
  filePrefix: string;
  label: string;
  extractEntries: (parsed: unknown, index: number, warnings: ParseWarning[]) => readonly TEntry[];
  parseEntry: (entry: TEntry, warnings: ParseWarning[]) => PortableConversation | null;
}): ImportParseResult {
  const conversations: PortableConversation[] = [];
  const warnings: ParseWarning[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < options.jsonTexts.length; i += 1) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(options.jsonTexts[i]);
    } catch {
      warnings.push({
        code: "INVALID_JSON",
        file: `${options.filePrefix}[${i}]`,
        message: `Failed to parse ${options.label} JSON chunk #${i}`,
      });
      continue;
    }

    for (const entry of options.extractEntries(parsed, i, warnings)) {
      const conv = options.parseEntry(entry, warnings);
      if (!conv || seen.has(conv.externalId)) continue;
      seen.add(conv.externalId);
      conversations.push(conv);
    }
  }

  return {
    source: options.source,
    conversations,
    memories: [],
    warnings,
  };
}
