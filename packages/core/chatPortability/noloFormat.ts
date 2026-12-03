import { packTextZip } from "./archive";
import type {
  ImportParseResult,
  NoloArchiveManifest,
  ParseWarning,
  PortableConversation,
  PortableMemoryItem,
} from "./types";

export const NOLO_ARCHIVE_FORMAT = "nolo-chat-export" as const;
export const NOLO_ARCHIVE_VERSION = 1 as const;

export function buildNoloNativeZip(args: {
  conversations: readonly PortableConversation[];
  memories?: readonly PortableMemoryItem[];
  exportedAt?: string;
}): Uint8Array {
  const memories = args.memories ?? [];
  const manifest: NoloArchiveManifest = {
    format: NOLO_ARCHIVE_FORMAT,
    version: NOLO_ARCHIVE_VERSION,
    exportedAt: args.exportedAt ?? new Date().toISOString(),
    conversationCount: args.conversations.length,
    memoryCount: memories.length,
  };

  const dialogsJsonl = args.conversations.map((conv) => JSON.stringify(conv)).join("\n");
  const files: Record<string, string> = {
    "manifest.json": JSON.stringify(manifest, null, 2),
    "dialogs.jsonl": dialogsJsonl,
  };

  if (memories.length > 0) {
    files["memories.json"] = JSON.stringify(memories, null, 2);
  }

  return packTextZip(files);
}

export function parseNoloNativeFiles(args: {
  manifestText?: string;
  dialogsJsonlText: string;
  memoriesJsonText?: string;
}): ImportParseResult {
  const warnings: ParseWarning[] = [];
  const conversations: PortableConversation[] = [];
  const memories: PortableMemoryItem[] = [];

  if (args.manifestText) {
    try {
      const manifest = JSON.parse(args.manifestText) as Partial<NoloArchiveManifest>;
      if (manifest.format !== NOLO_ARCHIVE_FORMAT || manifest.version !== NOLO_ARCHIVE_VERSION) {
        warnings.push({
          code: "UNSUPPORTED_ARCHIVE",
          file: "manifest.json",
          message: `Unexpected Nolo archive manifest format/version: ${String(manifest.format)}@${String(manifest.version)}`,
        });
      }
    } catch {
      warnings.push({
        code: "INVALID_JSON",
        file: "manifest.json",
        message: "Failed to parse manifest.json",
      });
    }
  }

  const lines = args.dialogsJsonlText.split(/\r?\n/);
  const seenExternalIds = new Set<string>();

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      warnings.push({
        code: "INVALID_JSON",
        file: `dialogs.jsonl:${i + 1}`,
        message: `Invalid JSON on line ${i + 1} of dialogs.jsonl`,
      });
      continue;
    }

    if (!parsed || typeof parsed !== "object") continue;
    const rec = parsed as Partial<PortableConversation>;
    const externalId = typeof rec.externalId === "string" ? rec.externalId.trim() : "";
    const validMessages = Array.isArray(rec.messages)
      ? rec.messages.filter(
          (m): m is PortableConversation["messages"][number] =>
            Boolean(
              m &&
                typeof m === "object" &&
                (m.role === "user" || m.role === "assistant" || m.role === "system" || m.role === "tool") &&
                typeof m.content === "string",
            ),
        )
      : [];
    if (!externalId || validMessages.length === 0) {
      warnings.push({
        code: "SKIPPED_CONVERSATION",
        file: `dialogs.jsonl:${i + 1}`,
        externalId: externalId || undefined,
        message: `Skipped invalid Nolo conversation on line ${i + 1}`,
      });
      continue;
    }

    if (seenExternalIds.has(externalId)) continue;
    seenExternalIds.add(externalId);

    conversations.push({
      externalId,
      source: "nolo",
      title: typeof rec.title === "string" && rec.title.trim() ? rec.title.trim() : "Untitled Chat",
      createdAt:
        typeof rec.createdAt === "number" && Number.isFinite(rec.createdAt)
          ? rec.createdAt
          : Date.now(),
      updatedAt:
        typeof rec.updatedAt === "number" && Number.isFinite(rec.updatedAt)
          ? rec.updatedAt
          : Date.now(),
      messages: validMessages,
      ...(Array.isArray(rec.tags) ? { tags: rec.tags.filter((t): t is string => typeof t === "string") } : {}),
      ...(typeof rec.spaceId === "string" && rec.spaceId ? { spaceId: rec.spaceId } : {}),
      ...(typeof rec.summary === "string" && rec.summary ? { summary: rec.summary } : {}),
    });
  }

  if (args.memoriesJsonText) {
    try {
      const parsedMem = JSON.parse(args.memoriesJsonText);
      if (Array.isArray(parsedMem)) {
        for (const item of parsedMem) {
          if (!item || typeof item !== "object") continue;
          const m = item as Partial<PortableMemoryItem>;
          if (typeof m.content !== "string" || !m.content.trim()) continue;
          memories.push({
            ...(typeof m.id === "string" ? { id: m.id } : {}),
            content: m.content.trim(),
            ...(m.kind === "episodic" || m.kind === "semantic" || m.kind === "procedural" ? { kind: m.kind } : {}),
            ...(typeof m.facet === "string" ? { facet: m.facet } : {}),
            ...(typeof m.resident === "boolean" ? { resident: m.resident } : {}),
            ...(Array.isArray(m.tags) ? { tags: m.tags.filter((t): t is string => typeof t === "string") } : {}),
            ...(typeof m.createdAt === "string" ? { createdAt: m.createdAt } : {}),
            ...(typeof m.updatedAt === "string" ? { updatedAt: m.updatedAt } : {}),
          });
        }
      }
    } catch {
      warnings.push({
        code: "INVALID_JSON",
        file: "memories.json",
        message: "Failed to parse memories.json",
      });
    }
  }

  return {
    source: "nolo",
    conversations,
    memories,
    warnings,
  };
}
