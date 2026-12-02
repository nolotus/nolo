import type {
  ImportParseResult,
  ParseWarning,
  PortableConversation,
  PortableMessage,
} from "./types";

interface DeepSeekFragment {
  type?: string;
  content?: string;
}

interface DeepSeekRawNodeMessage {
  id?: string | number;
  model?: string;
  inserted_at?: string | number;
  fragments?: DeepSeekFragment[];
  role?: string;
  content?: string;
  reasoning_content?: string;
}

interface DeepSeekRawNode {
  id?: string;
  parent?: string | null;
  children?: string[];
  message?: DeepSeekRawNodeMessage | null;
}

export interface DeepSeekRawConversation {
  id?: string;
  title?: string | null;
  inserted_at?: string | number;
  updated_at?: string | number;
  mapping?: Record<string, DeepSeekRawNode>;
  messages?: DeepSeekRawNodeMessage[];
}

const MAX_EPOCH_MS = 281_474_976_710_655;

const clampEpochMs = (ms: number): number | undefined =>
  Number.isFinite(ms) && ms >= 0 && ms <= MAX_EPOCH_MS ? Math.round(ms) : undefined;

const parseTimestampMs = (value: unknown): number | undefined => {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return clampEpochMs(value > 1e12 ? value : value * 1000);
  }
  if (typeof value === "string" && value.trim()) {
    return clampEpochMs(Date.parse(value));
  }
  return undefined;
};

/**
 * Distinguishes DeepSeek official `conversations.json` from ChatGPT's `mapping`
 * format by checking for DeepSeek-specific `fragments` arrays or `inserted_at` fields.
 */
export function isDeepSeekConversationsPayload(
  parsed: unknown,
): parsed is DeepSeekRawConversation[] {
  if (!Array.isArray(parsed) || parsed.length === 0) return false;
  const first = parsed[0];
  if (!first || typeof first !== "object") return false;
  const rec = first as Record<string, unknown>;

  if (typeof rec.mapping === "object" && rec.mapping !== null && !Array.isArray(rec.mapping)) {
    const nodes = Object.values(rec.mapping as Record<string, unknown>);
    const hasFragments = nodes.some(
      (n) =>
        Boolean(
          n &&
            typeof n === "object" &&
            Array.isArray((n as DeepSeekRawNode).message?.fragments),
        ),
    );
    if (hasFragments) return true;
    if (typeof rec.inserted_at === "string" && !("create_time" in rec)) return true;
  }

  return Array.isArray(rec.messages) && typeof rec.inserted_at === "string";
}

function collectDeepSeekBranchNodes(
  mapping: Record<string, DeepSeekRawNode>,
  warnings: ParseWarning[],
  externalId: string,
): DeepSeekRawNode[] {
  const rootId = Object.hasOwn(mapping, "root")
    ? "root"
    : Object.keys(mapping).find((id) => !mapping[id]?.parent);
  if (!rootId) return [];

  const nodes: DeepSeekRawNode[] = [];
  const visited = new Set<string>();
  let cursor: string | undefined = rootId;

  while (cursor && Object.hasOwn(mapping, cursor)) {
    if (visited.has(cursor)) {
      warnings.push({
        code: "CYCLE_DETECTED",
        externalId,
        message: `Cycle detected in DeepSeek mapping at node "${cursor}"`,
      });
      break;
    }
    visited.add(cursor);
    const node: DeepSeekRawNode = mapping[cursor];
    if (!node || typeof node !== "object") break;
    if (node.message) nodes.push(node);
    const children = Array.isArray(node.children) ? node.children : [];
    // Follow the latest active branch (last child)
    cursor = children.length > 0 ? children[children.length - 1] : undefined;
  }

  return nodes;
}

function convertDeepSeekMessage(msg: DeepSeekRawNodeMessage): PortableMessage | null {
  const createdAt = parseTimestampMs(msg.inserted_at);
  const externalId = msg.id !== undefined && msg.id !== null ? String(msg.id) : undefined;
  const model = typeof msg.model === "string" && msg.model ? msg.model : undefined;

  if (Array.isArray(msg.fragments) && msg.fragments.length > 0) {
    const requestParts: string[] = [];
    const thinkParts: string[] = [];
    const responseParts: string[] = [];

    for (const frag of msg.fragments) {
      if (!frag || typeof frag !== "object" || typeof frag.content !== "string") continue;
      const text = frag.content.trim();
      if (!text) continue;
      const type = typeof frag.type === "string" ? frag.type.toUpperCase() : "";
      if (type === "REQUEST" || type === "USER") {
        requestParts.push(text);
      } else if (type === "THINK" || type === "REASONING") {
        thinkParts.push(text);
      } else {
        responseParts.push(text);
      }
    }

    if (requestParts.length > 0) {
      return {
        ...(externalId ? { externalId } : {}),
        role: "user",
        content: requestParts.join("\n"),
        ...(createdAt !== undefined ? { createdAt } : {}),
        ...(model ? { model } : {}),
      };
    }

    const responseText = responseParts.join("\n");
    if (!responseText && thinkParts.length === 0) return null;
    return {
      ...(externalId ? { externalId } : {}),
      role: "assistant",
      content: responseText || "(thinking only)",
      ...(thinkParts.length > 0 ? { reasoningContent: thinkParts.join("\n") } : {}),
      ...(createdAt !== undefined ? { createdAt } : {}),
      ...(model ? { model } : {}),
    };
  }

  // Fallback linear message shape
  const role =
    msg.role === "user" || msg.role === "assistant" || msg.role === "system"
      ? msg.role
      : null;
  if (!role || typeof msg.content !== "string" || !msg.content.trim()) return null;

  return {
    ...(externalId ? { externalId } : {}),
    role,
    content: msg.content.trim(),
    ...(typeof msg.reasoning_content === "string" && msg.reasoning_content.trim()
      ? { reasoningContent: msg.reasoning_content.trim() }
      : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(model ? { model } : {}),
  };
}

export function parseDeepSeekConversation(
  conv: DeepSeekRawConversation,
  warnings: ParseWarning[] = [],
): PortableConversation | null {
  if (!conv || typeof conv !== "object") return null;

  const externalId = typeof conv.id === "string" ? conv.id.trim() : "";
  if (!externalId) {
    warnings.push({
      code: "SKIPPED_CONVERSATION",
      message: "Skipped DeepSeek conversation with missing id",
    });
    return null;
  }

  const rawMessages: DeepSeekRawNodeMessage[] = conv.mapping
    ? collectDeepSeekBranchNodes(conv.mapping, warnings, externalId)
        .map((n) => n.message)
        .filter((m): m is DeepSeekRawNodeMessage => Boolean(m))
    : Array.isArray(conv.messages)
      ? conv.messages
      : [];

  const messages: PortableMessage[] = [];
  for (const raw of rawMessages) {
    const converted = convertDeepSeekMessage(raw);
    if (converted) messages.push(converted);
  }

  if (messages.length === 0) {
    warnings.push({
      code: "MISSING_MESSAGES",
      externalId,
      message: `Skipped DeepSeek conversation "${conv.title || externalId}" with no messages`,
    });
    return null;
  }

  const now = Date.now();
  const createdAt = parseTimestampMs(conv.inserted_at) ?? messages[0]?.createdAt ?? now;
  const updatedAt =
    parseTimestampMs(conv.updated_at) ??
    messages[messages.length - 1]?.createdAt ??
    createdAt;

  return {
    externalId,
    source: "deepseek",
    title:
      typeof conv.title === "string" && conv.title.trim()
        ? conv.title.trim()
        : "Untitled DeepSeek Chat",
    createdAt,
    updatedAt,
    messages,
  };
}

export function parseDeepSeekJsonTexts(jsonTexts: readonly string[]): ImportParseResult {
  const conversations: PortableConversation[] = [];
  const warnings: ParseWarning[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < jsonTexts.length; i += 1) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonTexts[i]);
    } catch {
      warnings.push({
        code: "INVALID_JSON",
        file: `deepseek[${i}]`,
        message: `Failed to parse DeepSeek JSON chunk #${i}`,
      });
      continue;
    }

    if (!Array.isArray(parsed)) continue;
    for (const item of parsed) {
      const conv = parseDeepSeekConversation(item as DeepSeekRawConversation, warnings);
      if (!conv || seen.has(conv.externalId)) continue;
      seen.add(conv.externalId);
      conversations.push(conv);
    }
  }

  return {
    source: "deepseek",
    conversations,
    memories: [],
    warnings,
  };
}
