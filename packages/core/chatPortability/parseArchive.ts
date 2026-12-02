import { extractZipTextEntries, inspectChatArchive } from "./archive";
import { parseNoloNativeFiles } from "./noloFormat";
import { isChatGptConversationsPayload, parseChatGptJsonTexts } from "./parseChatGpt";
import { isClaudeConversationsPayload, parseClaudeJsonTexts } from "./parseClaude";
import { isDeepSeekConversationsPayload, parseDeepSeekJsonTexts } from "./parseDeepSeek";
import { isGeminiTakeoutPayload, parseGeminiTakeoutJsonTexts } from "./parseGeminiTakeout";
import { isGrokPayload, parseGrokJsonTexts } from "./parseGrok";
import type { ArchiveLimits, ImportParseResult } from "./types";

/**
 * End-to-end pure ZIP parser:
 * 1. Pre-scans central directory with fflate (no media inflation, anti-zip-bomb).
 * 2. Selectively inflates only conversation / project / manifest / memory JSON(L) files.
 * 3. Auto-detects ChatGPT, Claude, DeepSeek, Grok, Gemini Takeout, or Nolo native format.
 */
export function parseChatArchiveZip(
  zipBytes: Uint8Array,
  limits: ArchiveLimits = {},
): ImportParseResult {
  const inspection = inspectChatArchive(zipBytes, limits);

  if (inspection.conversationFiles.length === 0) {
    return {
      source: "chatgpt",
      conversations: [],
      memories: [],
      warnings: [
        {
          code: "UNSUPPORTED_ARCHIVE",
          message:
            "Archive does not contain a supported export file (conversations.json, prod-grok-backend.json, MyActivity.json, or dialogs.jsonl)",
        },
      ],
    };
  }

  const filesToExtract = [
    ...inspection.conversationFiles,
    ...inspection.projectFiles,
    ...inspection.memoryFiles,
    ...(inspection.manifestFile ? [inspection.manifestFile] : []),
  ];

  const extracted = extractZipTextEntries(zipBytes, filesToExtract, limits);

  if (inspection.source === "nolo") {
    const dialogsFile = inspection.conversationFiles[0];
    const memoryFile = inspection.memoryFiles[0];
    return parseNoloNativeFiles({
      manifestText: inspection.manifestFile ? extracted[inspection.manifestFile] : undefined,
      dialogsJsonlText: extracted[dialogsFile] ?? "",
      memoriesJsonText: memoryFile ? extracted[memoryFile] : undefined,
    });
  }

  const convTexts = inspection.conversationFiles
    .map((name) => extracted[name])
    .filter((text): text is string => typeof text === "string");

  if (inspection.source === "grok") {
    return parseGrokJsonTexts(convTexts);
  }

  if (inspection.source === "gemini") {
    return parseGeminiTakeoutJsonTexts(convTexts);
  }

  if (inspection.source === "claude") {
    const projectTexts = inspection.projectFiles
      .map((name) => extracted[name])
      .filter((text): text is string => typeof text === "string");
    return parseClaudeJsonTexts(convTexts, projectTexts);
  }

  // DeepSeek and ChatGPT both ship `conversations.json` + `user.json`, so inspect payload shape first.
  const firstText = convTexts[0];
  if (firstText) {
    try {
      const sample = JSON.parse(firstText);
      if (isDeepSeekConversationsPayload(sample)) {
        return parseDeepSeekJsonTexts(convTexts);
      }
      if (isChatGptConversationsPayload(sample)) {
        return parseChatGptJsonTexts(convTexts);
      }
      if (isClaudeConversationsPayload(sample)) {
        return parseClaudeJsonTexts(convTexts);
      }
      if (isGrokPayload(sample)) {
        return parseGrokJsonTexts(convTexts);
      }
      if (isGeminiTakeoutPayload(sample)) {
        return parseGeminiTakeoutJsonTexts(convTexts);
      }
    } catch {
      // Fall through
    }
  }

  if (inspection.source === "chatgpt") {
    return parseChatGptJsonTexts(convTexts);
  }

  return {
    source: "chatgpt",
    conversations: [],
    memories: [],
    warnings: [
      {
        code: "UNSUPPORTED_ARCHIVE",
        message:
          "Could not identify archive schema as ChatGPT, Claude, DeepSeek, Grok, Gemini Takeout, or Nolo",
      },
    ],
  };
}
