import type {
  ImportParseResult,
  ParseWarning,
  PortableAttachmentNote,
  PortableConversation,
  PortableMessage,
  PortableMessageRole,
} from "./types";

interface ChatGptRawContent {
  content_type?: string;
  parts?: unknown[];
  text?: string;
  thoughts?: Array<{ summary?: string; content?: string }>;
  result?: string;
}

interface ChatGptRawMessage {
  id?: string;
  author?: {
    role?: string;
    name?: string;
  };
  create_time?: number | null;
  update_time?: number | null;
  content?: ChatGptRawContent | null;
  metadata?: {
    model_slug?: string;
    default_model_slug?: string;
    is_visually_hidden_from_conversation?: boolean;
  };
}

interface ChatGptRawNode {
  id?: string;
  message?: ChatGptRawMessage | null;
  parent?: string | null;
  children?: string[];
}

export interface ChatGptRawConversation {
  id?: string;
  conversation_id?: string;
  title?: string | null;
  create_time?: number | null;
  update_time?: number | null;
  current_node?: string | null;
  mapping?: Record<string, ChatGptRawNode>;
}

const unixSecondsToMs = (value: unknown): number | undefined => {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  // Guard against inputs already in milliseconds (>= year 2286 in seconds).
  return value > 1e12 ? Math.round(value) : Math.round(value * 1000);
};

export function isChatGptConversationsPayload(parsed: unknown): parsed is ChatGptRawConversation[] {
  if (!Array.isArray(parsed)) return false;
  if (parsed.length === 0) return false;
  const first = parsed[0];
  if (!first || typeof first !== "object") return false;
  const rec = first as Record<string, unknown>;
  return typeof rec.mapping === "object" && rec.mapping !== null && !Array.isArray(rec.mapping);
}

function normalizeChatGptRole(role: unknown): PortableMessageRole | null {
  if (role === "user") return "user";
  if (role === "assistant") return "assistant";
  if (role === "tool") return "tool";
  return null;
}

function extractChatGptContent(content: ChatGptRawContent | null | undefined): {
  text: string;
  reasoningContent?: string;
  attachments: PortableAttachmentNote[];
} {
  if (!content || typeof content !== "object") {
    return { text: "", attachments: [] };
  }

  const contentType = content.content_type ?? "text";

  if (contentType === "thoughts" && Array.isArray(content.thoughts)) {
    const reasoning = content.thoughts
      .map((t) => [t.summary, t.content].filter(Boolean).join(": "))
      .filter(Boolean)
      .join("\n")
      .trim();
    return { text: "", reasoningContent: reasoning || undefined, attachments: [] };
  }

  if (contentType === "code" && typeof content.text === "string") {
    return { text: `\`\`\`\n${content.text}\n\`\`\``, attachments: [] };
  }

  if (contentType === "execution_output" && typeof content.text === "string") {
    return { text: content.text.trim(), attachments: [] };
  }

  const textParts: string[] = [];
  const attachments: PortableAttachmentNote[] = [];

  if (Array.isArray(content.parts)) {
    for (const part of content.parts) {
      if (typeof part === "string") {
        if (part.length > 0) textParts.push(part);
        continue;
      }
      if (!part || typeof part !== "object") continue;
      const obj = part as Record<string, unknown>;
      if (typeof obj.text === "string" && obj.text.length > 0) {
        textParts.push(obj.text);
        continue;
      }
      if (obj.content_type === "image_asset_pointer" || typeof obj.asset_pointer === "string") {
        attachments.push({
          kind: obj.content_type === "image_asset_pointer" ? "image" : "file",
          assetPointer: typeof obj.asset_pointer === "string" ? obj.asset_pointer : undefined,
        });
      }
    }
  } else if (typeof content.text === "string") {
    textParts.push(content.text);
  } else if (typeof content.result === "string") {
    textParts.push(content.result);
  }

  return {
    text: textParts.join("\n").trim(),
    attachments,
  };
}

function findFallbackLeafNodeId(mapping: Record<string, ChatGptRawNode>): string | null {
  let bestId: string | null = null;
  let bestTime = -1;

  for (const [nodeId, node] of Object.entries(mapping)) {
    if (!node || typeof node !== "object") continue;
    const isLeaf = !Array.isArray(node.children) || node.children.length === 0;
    if (!isLeaf) continue;
    const ts = node.message?.create_time ?? 0;
    if (bestId === null || ts > bestTime) {
      bestId = nodeId;
      bestTime = ts;
    }
  }

  return bestId;
}

function collectActiveBranchNodes(
  conv: ChatGptRawConversation,
  warnings: ParseWarning[],
  externalId: string,
): ChatGptRawNode[] {
  const mapping = conv.mapping;
  if (!mapping || typeof mapping !== "object") return [];

  const leafId =
    (typeof conv.current_node === "string" && Object.hasOwn(mapping, conv.current_node)
      ? conv.current_node
      : null) ?? findFallbackLeafNodeId(mapping);

  if (!leafId) return [];

  const reversed: ChatGptRawNode[] = [];
  const visited = new Set<string>();
  let cursor: string | null | undefined = leafId;

  while (cursor && Object.hasOwn(mapping, cursor)) {
    if (visited.has(cursor)) {
      warnings.push({
        code: "CYCLE_DETECTED",
        externalId,
        message: `Cycle detected in ChatGPT mapping at node "${cursor}"`,
      });
      break;
    }
    visited.add(cursor);
    const node: ChatGptRawNode = mapping[cursor];
    reversed.push(node);
    cursor = node.parent;
  }

  reversed.reverse();
  return reversed;
}

export function parseChatGptConversation(
  conv: ChatGptRawConversation,
  warnings: ParseWarning[] = [],
): PortableConversation | null {
  if (!conv || typeof conv !== "object") return null;

  const externalId =
    (typeof conv.conversation_id === "string" && conv.conversation_id.trim()) ||
    (typeof conv.id === "string" && conv.id.trim()) ||
    "";
  if (!externalId) {
    warnings.push({
      code: "SKIPPED_CONVERSATION",
      message: "Skipped ChatGPT conversation with missing id",
    });
    return null;
  }

  const branchNodes = collectActiveBranchNodes(conv, warnings, externalId);
  const messages: PortableMessage[] = [];
  let pendingReasoning = "";

  for (const node of branchNodes) {
    const rawMsg = node.message;
    if (!rawMsg || typeof rawMsg !== "object") continue;
    if (rawMsg.metadata?.is_visually_hidden_from_conversation) continue;

    const role = normalizeChatGptRole(rawMsg.author?.role);
    if (!role) continue;
    if (role === "user") pendingReasoning = "";

    const extracted = extractChatGptContent(rawMsg.content);

    // ChatGPT stores reasoning as a separate assistant "thoughts" node preceding the reply.
    if (role === "assistant" && extracted.reasoningContent && !extracted.text) {
      pendingReasoning = pendingReasoning
        ? `${pendingReasoning}\n${extracted.reasoningContent}`
        : extracted.reasoningContent;
      continue;
    }

    if (!extracted.text && extracted.attachments.length === 0) continue;

    const content =
      extracted.text ||
      extracted.attachments
        .map((a) => `[${a.kind}${a.name ? `: ${a.name}` : ""}]`)
        .join(" ");

    const message: PortableMessage = {
      ...(typeof rawMsg.id === "string" && rawMsg.id ? { externalId: rawMsg.id } : {}),
      role,
      content,
      ...(role === "assistant" && (pendingReasoning || extracted.reasoningContent)
        ? {
            reasoningContent: [pendingReasoning, extracted.reasoningContent]
              .filter(Boolean)
              .join("\n"),
          }
        : {}),
      ...(unixSecondsToMs(rawMsg.create_time) !== undefined
        ? { createdAt: unixSecondsToMs(rawMsg.create_time) }
        : {}),
      ...(rawMsg.metadata?.model_slug || rawMsg.metadata?.default_model_slug
        ? { model: rawMsg.metadata.model_slug ?? rawMsg.metadata.default_model_slug }
        : {}),
      ...(extracted.attachments.length > 0 ? { attachments: extracted.attachments } : {}),
    };

    if (role === "assistant") {
      pendingReasoning = "";
    }
    messages.push(message);
  }

  if (messages.length === 0) {
    warnings.push({
      code: "MISSING_MESSAGES",
      externalId,
      message: `Skipped ChatGPT conversation "${conv.title || externalId}" with no user/assistant messages`,
    });
    return null;
  }

  const now = Date.now();
  const createdAt = unixSecondsToMs(conv.create_time) ?? messages[0]?.createdAt ?? now;
  const updatedAt =
    unixSecondsToMs(conv.update_time) ??
    messages[messages.length - 1]?.createdAt ??
    createdAt;

  return {
    externalId,
    source: "chatgpt",
    title: typeof conv.title === "string" && conv.title.trim() ? conv.title.trim() : "Untitled ChatGPT Chat",
    createdAt,
    updatedAt,
    messages,
  };
}

/**
 * Parses one or more ChatGPT conversations JSON strings (supports sharded exports).
 */
export function parseChatGptJsonTexts(
  jsonTexts: readonly string[],
): ImportParseResult {
  const conversations: PortableConversation[] = [];
  const warnings: ParseWarning[] = [];
  const seenExternalIds = new Set<string>();

  for (let i = 0; i < jsonTexts.length; i += 1) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonTexts[i]);
    } catch {
      warnings.push({
        code: "INVALID_JSON",
        file: `conversations[${i}]`,
        message: `Failed to parse ChatGPT JSON chunk #${i}`,
      });
      continue;
    }

    if (!Array.isArray(parsed)) {
      warnings.push({
        code: "INVALID_JSON",
        file: `conversations[${i}]`,
        message: `Expected JSON array in ChatGPT chunk #${i}`,
      });
      continue;
    }

    for (const item of parsed) {
      const conv = parseChatGptConversation(item as ChatGptRawConversation, warnings);
      if (!conv) continue;
      if (seenExternalIds.has(conv.externalId)) continue;
      seenExternalIds.add(conv.externalId);
      conversations.push(conv);
    }
  }

  return {
    source: "chatgpt",
    conversations,
    memories: [],
    warnings,
  };
}
