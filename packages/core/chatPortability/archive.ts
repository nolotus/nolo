import {
  strFromU8,
  strToU8,
  Unzip,
  UnzipInflate,
  unzipSync,
  zipSync,
  type UnzipFile,
  type UnzipFileInfo,
} from "fflate";
import type { ArchiveInspection, ArchiveLimits, ArchiveSource } from "./types";

export const DEFAULT_ARCHIVE_LIMITS: Required<ArchiveLimits> = {
  maxEntries: 50_000,
  maxTotalUncompressedBytes: 512 * 1024 * 1024, // 512 MiB for extracted JSON files
  maxSingleEntryBytes: 256 * 1024 * 1024, // 256 MiB per single JSON file
};

const normalizeZipPath = (name: string): string =>
  name.replace(/\\/g, "/").replace(/^\/+/, "");

const isUnsafeOrIgnoredZipPath = (name: string): boolean => {
  if (name.includes("\0")) return true;
  const normalized = normalizeZipPath(name);
  if (normalized.startsWith("__MACOSX/")) return true;
  const segments = normalized.split("/");
  return segments.some((seg) => seg === ".." || seg === ".");
};

const basenameOf = (path: string): string => {
  const normalized = normalizeZipPath(path);
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
};

const isConversationJsonFile = (name: string): boolean => {
  const base = basenameOf(name).toLowerCase();
  if (base === "conversations.json") return true;
  // Newer ChatGPT exports may shard conversations into conversations-000.json, etc.
  return /^conversations-\d+\.json$/.test(base);
};

const isBinaryOrMediaFile = (name: string): boolean => {
  const lower = name.toLowerCase();
  return (
    lower.endsWith(".png") ||
    lower.endsWith(".jpg") ||
    lower.endsWith(".jpeg") ||
    lower.endsWith(".webp") ||
    lower.endsWith(".gif") ||
    lower.endsWith(".mp3") ||
    lower.endsWith(".wav") ||
    lower.endsWith(".ogg") ||
    lower.endsWith(".mp4") ||
    lower.endsWith(".pdf") ||
    lower.endsWith(".dat")
  );
};

export class ArchiveLimitError extends Error {
  readonly code: "TOO_MANY_ENTRIES" | "ENTRY_TOO_LARGE" | "TOTAL_SIZE_EXCEEDED";

  constructor(
    code: "TOO_MANY_ENTRIES" | "ENTRY_TOO_LARGE" | "TOTAL_SIZE_EXCEEDED",
    message: string,
  ) {
    super(message);
    this.name = "ArchiveLimitError";
    this.code = code;
  }
}

/**
 * First pass: scan ZIP central directory without inflating entry bytes.
 * Enforces entry-count limits, skips unsafe/macOS metadata paths, and identifies
 * archive layout (ChatGPT, Claude, or Nolo).
 */
export function inspectChatArchive(
  zipBytes: Uint8Array,
  limits: ArchiveLimits = {},
): ArchiveInspection {
  const maxEntries = limits.maxEntries ?? DEFAULT_ARCHIVE_LIMITS.maxEntries;

  let entryCount = 0;
  let totalUncompressedBytes = 0;
  let skippedBinaryCount = 0;

  const conversationFiles: string[] = [];
  const projectFiles: string[] = [];
  const memoryFiles: string[] = [];
  let manifestFile: string | undefined;
  let userFile: string | undefined;
  let hasUsersPlural = false;
  let hasChatHtml = false;
  let hasDialogsJsonl = false;
  let hasGrokBackendJson = false;
  let hasGeminiTakeoutJson = false;

  unzipSync(zipBytes, {
    filter(file: UnzipFileInfo) {
      entryCount += 1;
      if (entryCount > maxEntries) {
        throw new ArchiveLimitError(
          "TOO_MANY_ENTRIES",
          `Archive exceeds maximum entry count (${maxEntries})`,
        );
      }

      if (isUnsafeOrIgnoredZipPath(file.name)) return false;

      const path = normalizeZipPath(file.name);
      if (path.endsWith("/")) return false;

      totalUncompressedBytes += file.originalSize;
      const base = basenameOf(path).toLowerCase();

      if (isBinaryOrMediaFile(path)) {
        skippedBinaryCount += 1;
        return false;
      }

      if (base === "manifest.json") {
        manifestFile = file.name;
      } else if (base === "dialogs.jsonl") {
        hasDialogsJsonl = true;
        conversationFiles.push(file.name);
      } else if (base === "prod-grok-backend.json") {
        hasGrokBackendJson = true;
        conversationFiles.push(file.name);
      } else if (base === "myactivity.json") {
        if (/gemini/i.test(path)) hasGeminiTakeoutJson = true;
        conversationFiles.push(file.name);
      } else if (isConversationJsonFile(path)) {
        conversationFiles.push(file.name);
      } else if (base === "projects.json") {
        projectFiles.push(file.name);
      } else if (base === "memories.json") {
        memoryFiles.push(file.name);
      } else if (base === "user.json") {
        userFile = file.name;
      } else if (base === "users.json") {
        hasUsersPlural = true;
        userFile = file.name;
      } else if (base === "chat.html") {
        hasChatHtml = true;
      }

      // Never inflate in pass 1.
      return false;
    },
  });

  conversationFiles.sort();
  projectFiles.sort();
  memoryFiles.sort();

  const source = inferArchiveSource({
    hasManifest: Boolean(manifestFile),
    hasDialogsJsonl,
    hasGrokBackendJson,
    hasGeminiTakeoutJson,
    hasConversationsJson: conversationFiles.some(isConversationJsonFile),
    hasProjectsJson: projectFiles.length > 0,
    hasUsersPlural,
    hasUserSingular: Boolean(userFile) && !hasUsersPlural,
    hasChatHtml,
  });

  return {
    source,
    entryCount,
    totalUncompressedBytes,
    conversationFiles,
    projectFiles,
    memoryFiles,
    manifestFile,
    userFile,
    skippedBinaryCount,
  };
}

function inferArchiveSource(signals: {
  hasManifest: boolean;
  hasDialogsJsonl: boolean;
  hasGrokBackendJson: boolean;
  hasGeminiTakeoutJson: boolean;
  hasConversationsJson: boolean;
  hasProjectsJson: boolean;
  hasUsersPlural: boolean;
  hasUserSingular: boolean;
  hasChatHtml: boolean;
}): ArchiveSource | "unknown" {
  if (signals.hasManifest && signals.hasDialogsJsonl) {
    return "nolo";
  }
  if (signals.hasGrokBackendJson) {
    return "grok";
  }
  if (signals.hasGeminiTakeoutJson) {
    return "gemini";
  }
  if (!signals.hasConversationsJson) {
    return "unknown";
  }
  if (signals.hasProjectsJson || signals.hasUsersPlural) {
    return "claude";
  }
  if (signals.hasUserSingular || signals.hasChatHtml) {
    return "chatgpt";
  }
  // Ambiguous bare conversations.json — caller can disambiguate by JSON shape.
  return "unknown";
}

function concatUint8Arrays(chunks: readonly Uint8Array[], totalLength: number): Uint8Array {
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Second pass: streaming selective inflation of ONLY requested safe text entries.
 * Enforces actual inflated byte caps per entry AND cumulatively mid-stream so
 * crafted ZIPs with spoofed `originalSize: 0` headers cannot trigger OOM.
 */
export function extractZipTextEntries(
  zipBytes: Uint8Array,
  targetNames: readonly string[],
  limits: ArchiveLimits = {},
): Record<string, string> {
  if (targetNames.length === 0) return {};

  const maxSingle = limits.maxSingleEntryBytes ?? DEFAULT_ARCHIVE_LIMITS.maxSingleEntryBytes;
  const maxTotal =
    limits.maxTotalUncompressedBytes ?? DEFAULT_ARCHIVE_LIMITS.maxTotalUncompressedBytes;

  const safeTargets = new Set(targetNames.filter((name) => !isUnsafeOrIgnoredZipPath(name)));
  if (safeTargets.size === 0) return {};

  const decoded: Record<string, string> = {};
  let cumulativeInflated = 0;
  let capturedError: Error | null = null;

  const unzipper = new Unzip((file: UnzipFile) => {
    if (capturedError) return;
    if (!safeTargets.has(file.name)) return;

    const chunks: Uint8Array[] = [];
    let entryBytes = 0;

    file.ondata = (err, data, final) => {
      if (capturedError) return;
      if (err) {
        capturedError = err;
        return;
      }
      if (data && data.byteLength > 0) {
        entryBytes += data.byteLength;
        cumulativeInflated += data.byteLength;
        if (entryBytes > maxSingle) {
          capturedError = new ArchiveLimitError(
            "ENTRY_TOO_LARGE",
            `Inflated entry "${file.name}" (${entryBytes} bytes) exceeds limit (${maxSingle} bytes)`,
          );
          file.terminate();
          return;
        }
        if (cumulativeInflated > maxTotal) {
          capturedError = new ArchiveLimitError(
            "TOTAL_SIZE_EXCEEDED",
            `Cumulative inflated size (${cumulativeInflated} bytes) exceeds limit (${maxTotal} bytes)`,
          );
          file.terminate();
          return;
        }
        chunks.push(data);
      }
      if (final) {
        decoded[file.name] = strFromU8(concatUint8Arrays(chunks, entryBytes));
      }
    };

    file.start();
  });

  unzipper.register(UnzipInflate);
  unzipper.push(zipBytes, true);

  if (capturedError) {
    throw capturedError;
  }

  return decoded;
}

/**
 * Packs UTF-8 text files into a standard ZIP archive using fflate.
 */
export function packTextZip(files: Record<string, string>): Uint8Array {
  const input: Record<string, Uint8Array> = {};
  for (const [name, content] of Object.entries(files)) {
    input[name] = strToU8(content);
  }
  return zipSync(input, { level: 6 });
}
