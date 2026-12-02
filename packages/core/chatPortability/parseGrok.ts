import type {
  ImportParseResult,
  ParseWarning,
  PortableConversation,
  PortableMessage,
} from "./types";

interface GrokRawResponseInner {
  _id?: string;
  id?: string;
  message?: string;
  sender?: string;
  create_time?: string | number | { $date?: string | { $numberLong?: string } };
  model?: string;
  thinking_trace?: string;
}

interface GrokRawResponseWrapper {
  response?: GrokRawResponseInner;
  _id?: string;
  id?: string;
  message?: string;
  sender?: string;
  create_time?: string | number | { $date?: string | { $numberLong?: string } };
  model?: string;
  thinking_trace?: string;
}

interface GrokRawConversationMeta {
  id?: string;
  title?: string | null;
  create_time?: string | number;
  modify_time?: string | number;
}

export interface GrokRawConversationEntry {
  conversation?: GrokRawConversationMeta;
  responses?: GrokRawResponseWrapper[];
}

export interface GrokBackendPayload {
  conversations?: GrokRawConversationEntry[];
}

const MAX_EPOCH_MS = 281_474_976_710_655;

const clampEpochMs = (ms: number): number | undefined =>
  Number.isFinite(ms) && ms >= 0 && ms <= MAX_EPOCH_MS ? Math.round(ms) : undefined;

function parseGrokTimestampMs(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return clampEpochMs(value > 1e12 ? value : value * 1000);
  }
  if (typeof value === "string" && value.trim()) {
    const asNum = Number(value);
    if (Number.isFinite(asNum) && asNum > 1e9) {
      return clampEpochMs(asNum > 1e12 ? asNum : asNum * 1000);
    }
    return clampEpochMs(Date.parse(value));
  }
  if (value && typeof value === "object" && "$date" in (value as Record<string, unknown>)) {
    const d = (value as { $date?: unknown }).$date;
    if (typeof d === "string") return parseGrokTimestampMs(d);
    if (d && typeof d === "object" && "$numberLong" in (d as Record<string, unknown>)) {
      return parseGrokTimestampMs((d as { $numberLong?: string }).$numberLong);
    }
  }
  return undefined;
}

export function isGrokPayload(parsed: unknown): parsed is GrokBackendPayload | GrokRawConversationEntry[] {
  if (Array.isArray(parsed)) {
    const first = parsed[0];
    return Boolean(
      first &&
        typeof first === "object" &&
        "conversation" in (first as Record<string, unknown>) &&
        Array.isArray((first as GrokRawConversationEntry).responses),
    );
  }
  if (!parsed || typeof parsed !== "object") return false;
  const rec = parsed as GrokBackendPayload;
  if (!Array.isArray(rec.conversations)) return false;
  if (rec.conversations.length === 0) return true;
  const first = rec.conversations[0];
  return Boolean(first && typeof first === "object" && "conversation" in first);
}

export function parseGrokConversationEntry(
  entry: GrokRawConversationEntry,
  warnings: ParseWarning[] = [],
): PortableConversation | null {
  if (!entry || typeof entry !== "object") return null;
  const meta = entry.conversation;
  const externalId = typeof meta?.id === "string" ? meta.id.trim() : "";
  if (!externalId) {
    warnings.push({
      code: "SKIPPED_CONVERSATION",
      message: "Skipped Grok conversation with missing conversation.id",
    });
    return null;
  }

  const rawResponses = Array.isArray(entry.responses) ? entry.responses : [];
  const messages: PortableMessage[] = [];

  for (const wrapper of rawResponses) {
    const item = wrapper?.response ?? wrapper;
    if (!item || typeof item !== "object") continue;

    const sender = typeof item.sender === "string" ? item.sender.toLowerCase() : "";
    const role =
      sender === "human" || sender === "user"
        ? "user"
        : sender === "assistant" || sender === "grok" || sender === "model"
          ? "assistant"
          : null;
    if (!role) continue;

    const content = typeof item.message === "string" ? item.message.trim() : "";
    if (!content) continue;

    const createdAt = parseGrokTimestampMs(item.create_time);
    const externalMsgId =
      (typeof item._id === "string" && item._id) ||
      (typeof item.id === "string" && item.id) ||
      undefined;

    messages.push({
      ...(externalMsgId ? { externalId: externalMsgId } : {}),
      role,
      content,
      ...(typeof item.thinking_trace === "string" && item.thinking_trace.trim()
        ? { reasoningContent: item.thinking_trace.trim() }
        : {}),
      ...(createdAt !== undefined ? { createdAt } : {}),
      ...(typeof item.model === "string" && item.model ? { model: item.model } : {}),
    });
  }

  if (messages.length === 0) {
    warnings.push({
      code: "MISSING_MESSAGES",
      externalId,
      message: `Skipped Grok conversation "${meta?.title || externalId}" with no messages`,
    });
    return null;
  }

  // Only sort chronologically when every message has a valid timestamp; otherwise keep source order.
  if (messages.every((m) => typeof m.createdAt === "number")) {
    messages.sort((a, b) => (a.createdAt as number) - (b.createdAt as number));
  }

  const now = Date.now();
  const createdAt = parseGrokTimestampMs(meta?.create_time) ?? messages[0]?.createdAt ?? now;
  const updatedAt =
    parseGrokTimestampMs(meta?.modify_time) ??
    messages[messages.length - 1]?.createdAt ??
    createdAt;

  return {
    externalId,
    source: "grok",
    title:
      typeof meta?.title === "string" && meta.title.trim()
        ? meta.title.trim()
        : "Untitled Grok Chat",
    createdAt,
    updatedAt,
    messages,
  };
}

export function parseGrokJsonTexts(jsonTexts: readonly string[]): ImportParseResult {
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
        file: `grok[${i}]`,
        message: `Failed to parse Grok JSON chunk #${i}`,
      });
      continue;
    }

    const entries: GrokRawConversationEntry[] = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as GrokBackendPayload)?.conversations)
        ? (parsed as GrokBackendPayload).conversations!
        : [];

    for (const entry of entries) {
      const conv = parseGrokConversationEntry(entry, warnings);
      if (!conv || seen.has(conv.externalId)) continue;
      seen.add(conv.externalId);
      conversations.push(conv);
    }
  }

  return {
    source: "grok",
    conversations,
    memories: [],
    warnings,
  };
}
