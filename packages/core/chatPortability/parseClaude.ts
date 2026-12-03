import type {
  ImportParseResult,
  ParseWarning,
  PortableAttachmentNote,
  PortableConversation,
  PortableMessage,
} from "./types";

interface ClaudeContentBlock {
  type?: string;
  text?: string;
  thinking?: string;
}

interface ClaudeAttachment {
  file_name?: string;
  file_type?: string;
  extracted_content?: string;
}

interface ClaudeRawMessage {
  uuid?: string;
  text?: string;
  content?: ClaudeContentBlock[];
  sender?: string;
  created_at?: string;
  updated_at?: string;
  attachments?: ClaudeAttachment[];
  files?: Array<{ file_name?: string }>;
}

export interface ClaudeRawConversation {
  uuid?: string;
  name?: string | null;
  summary?: string | null;
  created_at?: string;
  updated_at?: string;
  project_uuid?: string | null;
  chat_messages?: ClaudeRawMessage[];
}

export interface ClaudeRawProject {
  uuid?: string;
  name?: string;
}

const parseIsoMs = (value: unknown): number | undefined => {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
};

export function isClaudeConversationsPayload(parsed: unknown): parsed is ClaudeRawConversation[] {
  if (!Array.isArray(parsed) || parsed.length === 0) return false;
  const first = parsed[0];
  if (!first || typeof first !== "object") return false;
  const rec = first as Record<string, unknown>;
  return typeof rec.uuid === "string" && Array.isArray(rec.chat_messages);
}

function buildProjectNameMap(projectsJsonTexts: readonly string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const raw of projectsJsonTexts) {
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) continue;
      for (const item of parsed as ClaudeRawProject[]) {
        if (typeof item?.uuid === "string" && typeof item?.name === "string" && item.name.trim()) {
          map.set(item.uuid, item.name.trim());
        }
      }
    } catch {
      // Ignore malformed optional projects.json
    }
  }
  return map;
}

function extractClaudeMessageBody(msg: ClaudeRawMessage): {
  text: string;
  reasoningContent?: string;
  attachments: PortableAttachmentNote[];
} {
  const textParts: string[] = [];
  const thinkingParts: string[] = [];
  const attachments: PortableAttachmentNote[] = [];

  if (Array.isArray(msg.content) && msg.content.length > 0) {
    for (const block of msg.content) {
      if (!block || typeof block !== "object") continue;
      if (block.type === "thinking" && typeof block.thinking === "string" && block.thinking.trim()) {
        thinkingParts.push(block.thinking.trim());
      } else if (typeof block.text === "string" && block.text.length > 0) {
        textParts.push(block.text);
      }
    }
  }
  if (textParts.length === 0 && typeof msg.text === "string" && msg.text.length > 0) {
    textParts.push(msg.text);
  }

  if (Array.isArray(msg.attachments)) {
    for (const att of msg.attachments) {
      if (!att || typeof att !== "object") continue;
      attachments.push({
        kind: "file",
        name: typeof att.file_name === "string" ? att.file_name : undefined,
        mimeType: typeof att.file_type === "string" ? att.file_type : undefined,
      });
    }
  }

  if (Array.isArray(msg.files)) {
    for (const f of msg.files) {
      if (!f || typeof f !== "object") continue;
      const name = typeof f.file_name === "string" ? f.file_name : undefined;
      if (name && attachments.some((a) => a.name === name)) continue;
      attachments.push({ kind: "file", name });
    }
  }

  return {
    text: textParts.join("\n").trim(),
    reasoningContent: thinkingParts.length > 0 ? thinkingParts.join("\n") : undefined,
    attachments,
  };
}

export function parseClaudeConversation(
  conv: ClaudeRawConversation,
  projectNames: ReadonlyMap<string, string> = new Map(),
  warnings: ParseWarning[] = [],
): PortableConversation | null {
  if (!conv || typeof conv !== "object") return null;

  const externalId = typeof conv.uuid === "string" ? conv.uuid.trim() : "";
  if (!externalId) {
    warnings.push({
      code: "SKIPPED_CONVERSATION",
      message: "Skipped Claude conversation with missing uuid",
    });
    return null;
  }

  const rawMessages = Array.isArray(conv.chat_messages) ? conv.chat_messages : [];
  const messages: PortableMessage[] = [];

  for (const rawMsg of rawMessages) {
    if (!rawMsg || typeof rawMsg !== "object") continue;
    const role =
      rawMsg.sender === "human"
        ? "user"
        : rawMsg.sender === "assistant"
          ? "assistant"
          : null;
    if (!role) continue;

    const extracted = extractClaudeMessageBody(rawMsg);
    if (!extracted.text && extracted.attachments.length === 0) continue;

    const content =
      extracted.text ||
      extracted.attachments
        .map((a) => `[${a.kind}${a.name ? `: ${a.name}` : ""}]`)
        .join(" ");

    const createdAt = parseIsoMs(rawMsg.created_at);
    messages.push({
      ...(typeof rawMsg.uuid === "string" && rawMsg.uuid ? { externalId: rawMsg.uuid } : {}),
      role,
      content,
      ...(extracted.reasoningContent ? { reasoningContent: extracted.reasoningContent } : {}),
      ...(createdAt !== undefined ? { createdAt } : {}),
      ...(extracted.attachments.length > 0 ? { attachments: extracted.attachments } : {}),
    });
  }

  if (messages.length === 0) {
    warnings.push({
      code: "MISSING_MESSAGES",
      externalId,
      message: `Skipped Claude conversation "${conv.name || externalId}" with no messages`,
    });
    return null;
  }

  const now = Date.now();
  const createdAt = parseIsoMs(conv.created_at) ?? messages[0]?.createdAt ?? now;
  const updatedAt =
    parseIsoMs(conv.updated_at) ??
    messages[messages.length - 1]?.createdAt ??
    createdAt;

  const projectName =
    typeof conv.project_uuid === "string" ? projectNames.get(conv.project_uuid) : undefined;

  return {
    externalId,
    source: "claude",
    title: typeof conv.name === "string" && conv.name.trim() ? conv.name.trim() : "Untitled Claude Chat",
    createdAt,
    updatedAt,
    messages,
    ...(projectName ? { tags: [projectName] } : {}),
    ...(typeof conv.summary === "string" && conv.summary.trim()
      ? { summary: conv.summary.trim() }
      : {}),
  };
}

export function parseClaudeJsonTexts(
  conversationJsonTexts: readonly string[],
  projectJsonTexts: readonly string[] = [],
): ImportParseResult {
  const projectNames = buildProjectNameMap(projectJsonTexts);
  const conversations: PortableConversation[] = [];
  const warnings: ParseWarning[] = [];
  const seenExternalIds = new Set<string>();

  for (let i = 0; i < conversationJsonTexts.length; i += 1) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(conversationJsonTexts[i]);
    } catch {
      warnings.push({
        code: "INVALID_JSON",
        file: `conversations[${i}]`,
        message: `Failed to parse Claude JSON chunk #${i}`,
      });
      continue;
    }

    if (!Array.isArray(parsed)) {
      warnings.push({
        code: "INVALID_JSON",
        file: `conversations[${i}]`,
        message: `Expected JSON array in Claude chunk #${i}`,
      });
      continue;
    }

    for (const item of parsed) {
      const conv = parseClaudeConversation(item as ClaudeRawConversation, projectNames, warnings);
      if (!conv) continue;
      if (seenExternalIds.has(conv.externalId)) continue;
      seenExternalIds.add(conv.externalId);
      conversations.push(conv);
    }
  }

  return {
    source: "claude",
    conversations,
    memories: [],
    warnings,
  };
}
