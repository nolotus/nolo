import { packTextZip } from "./archive";
import type { ChatGptRawConversation } from "./parseChatGpt";
import type { PortableConversation } from "./types";

export interface ChatGptExportUserInfo {
  id?: string;
  email?: string;
}

const msToUnixSeconds = (ms: number | undefined): number => {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) {
    return Math.floor(Date.now() / 1000);
  }
  return Math.round((ms / 1000) * 1000) / 1000;
};

/**
 * Converts a single normalized conversation into ChatGPT's tree-shaped `mapping`
 * structure so the resulting archive is directly accepted by Gemini's
 * "Import chat history" and standard ChatGPT importers.
 */
export function serializeConversationToChatGpt(
  conv: PortableConversation,
): ChatGptRawConversation {
  const rootId = `client-created-root-${conv.externalId}`;
  const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
  const mapping: NonNullable<ChatGptRawConversation["mapping"]> = Object.create(null);
  mapping[rootId] = {
    id: rootId,
    message: null,
    parent: null,
    children: [],
  };

  const usedIds = new Set<string>([rootId]);
  let prevId = rootId;
  let lastTimestampMs = conv.createdAt;

  for (let i = 0; i < conv.messages.length; i += 1) {
    const msg = conv.messages[i];
    if (msg.role !== "user" && msg.role !== "assistant" && msg.role !== "tool") {
      continue;
    }

    const candidateId = msg.externalId?.trim();
    let nodeId =
      candidateId && !RESERVED_KEYS.has(candidateId)
        ? candidateId
        : `${conv.externalId}-msg-${i}`;
    let suffix = 0;
    while (usedIds.has(nodeId) || RESERVED_KEYS.has(nodeId)) {
      suffix += 1;
      nodeId = `${conv.externalId}-msg-${i}-${suffix}`;
    }
    usedIds.add(nodeId);
    const msgTimeMs =
      typeof msg.createdAt === "number" && Number.isFinite(msg.createdAt)
        ? msg.createdAt
        : lastTimestampMs + 1000;
    lastTimestampMs = msgTimeMs;
    const createTimeSec = msToUnixSeconds(msgTimeMs);

    mapping[prevId].children = [...(mapping[prevId].children ?? []), nodeId];
    mapping[nodeId] = {
      id: nodeId,
      parent: prevId,
      children: [],
      message: {
        id: nodeId,
        author: { role: msg.role },
        create_time: createTimeSec,
        update_time: createTimeSec,
        content: {
          content_type: "text",
          parts: [msg.content],
        },
        metadata: {
          ...(msg.model ? { model_slug: msg.model } : {}),
        },
      },
    };
    prevId = nodeId;
  }

  return {
    id: conv.externalId,
    conversation_id: conv.externalId,
    title: conv.title || "Untitled Chat",
    create_time: msToUnixSeconds(conv.createdAt),
    update_time: msToUnixSeconds(conv.updatedAt || lastTimestampMs),
    current_node: prevId,
    mapping,
  };
}

/**
 * Serializes conversations into a ChatGPT-compatible `.zip` (`conversations.json` + `user.json`).
 * Compatible with Google Gemini's official "Import chats" uploader.
 */
export function buildChatGptCompatibleZip(
  conversations: readonly PortableConversation[],
  user?: ChatGptExportUserInfo,
): Uint8Array {
  const serialized = conversations.map(serializeConversationToChatGpt);
  const files: Record<string, string> = {
    "conversations.json": JSON.stringify(serialized),
    "user.json": JSON.stringify({
      id: user?.id ?? "nolo-user",
      ...(user?.email ? { email: user.email } : {}),
    }),
  };
  return packTextZip(files);
}
