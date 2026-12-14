/**
 * Pure delta-bridge state machine for resident CLI / ACP conversations.
 *
 * - Single-model continuous turns keep zero bridge overhead (`bridgedCount = 0`)
 *   so resident CLI / ACP KV caches stay hot.
 * - Cross-model round-trips (`A -> B -> A`) bridge only the missed non-system
 *   turns between `syncedNonSystemCount` and `lastUserIndex` with deterministic
 *   bounds and zero dynamic entropy.
 */

export const MAX_DELTA_BRIDGE_MESSAGES = 12;
export const MAX_DELTA_BRIDGE_CHARS = 24_000;

export interface CliDeltaMessage {
  role: string;
  content: string;
}

const TRUNCATED_SUFFIX = "\n...(truncated)";

/**
 * Formats missed messages from newest to oldest within deterministic count and
 * character budgets, prepending them to `currentUserText`.
 */
export function buildCliDeltaBridgePrompt(
  missedMessages: readonly CliDeltaMessage[],
  currentUserText: string,
): string {
  const valid = missedMessages
    .map((m) => ({ role: m.role, content: m.content.trim() }))
    .filter((m) => m.content.length > 0);
  if (valid.length === 0) {
    return currentUserText;
  }

  const kept: CliDeltaMessage[] = [];
  let usedChars = 0;

  for (let i = valid.length - 1; i >= 0; i--) {
    if (kept.length >= MAX_DELTA_BRIDGE_MESSAGES) {
      break;
    }
    const msg = valid[i];
    if (usedChars + msg.content.length <= MAX_DELTA_BRIDGE_CHARS) {
      kept.unshift(msg);
      usedChars += msg.content.length;
      continue;
    }
    if (kept.length === 0) {
      const budget = Math.max(0, MAX_DELTA_BRIDGE_CHARS - TRUNCATED_SUFFIX.length);
      const truncated = `${msg.content.slice(0, budget)}${TRUNCATED_SUFFIX}`;
      kept.unshift({ role: msg.role, content: truncated });
      usedChars += truncated.length;
    }
    break;
  }

  const omittedCount = valid.length - kept.length;
  const omittedHeader =
    omittedCount > 0 ? `[已省略更早的 ${omittedCount} 条换人期间消息]\n\n` : "";
  const body = kept.map((m) => `[${m.role}]\n${m.content}`).join("\n\n");

  return (
    `[对话增量同步（换人期间上下文）]\n` +
    `${omittedHeader}${body}\n\n` +
    `[当前用户消息]\n` +
    `${currentUserText}`
  );
}

/**
 * Computes the turn input and next `syncedNonSystemCount` cursor for a CLI / ACP turn.
 */
export function computeCliTurnDeltaInput(
  messages: readonly CliDeltaMessage[],
  options: {
    hasExistingHistory: boolean;
    syncedNonSystemCount?: number;
  },
): {
  input: string;
  bridgedCount: number;
  nextSyncedNonSystemCount: number;
} {
  const nonSystem: CliDeltaMessage[] = [];
  for (const m of messages) {
    if (m.role !== "user" && m.role !== "assistant") continue;
    const trimmed = m.content.trim();
    if (trimmed.length > 0) {
      nonSystem.push({ role: m.role, content: trimmed });
    }
  }

  if (nonSystem.length === 0) {
    return { input: "", bridgedCount: 0, nextSyncedNonSystemCount: 0 };
  }

  let lastUserIndex = -1;
  for (let i = nonSystem.length - 1; i >= 0; i--) {
    if (nonSystem[i].role === "user") {
      lastUserIndex = i;
      break;
    }
  }

  const nextSyncedNonSystemCount = nonSystem.length + 1;

  if (options.hasExistingHistory && lastUserIndex >= 0) {
    const syncedCount = options.syncedNonSystemCount;
    if (typeof syncedCount === "number" && syncedCount >= 0 && syncedCount < lastUserIndex) {
      const missed = nonSystem.slice(syncedCount, lastUserIndex);
      return {
        input: buildCliDeltaBridgePrompt(missed, nonSystem[lastUserIndex].content),
        bridgedCount: missed.length,
        nextSyncedNonSystemCount,
      };
    }
    return {
      input: nonSystem[lastUserIndex].content,
      bridgedCount: 0,
      nextSyncedNonSystemCount,
    };
  }

  if (!options.hasExistingHistory && nonSystem.length === 1 && lastUserIndex === 0) {
    return {
      input: nonSystem[0].content,
      bridgedCount: 0,
      nextSyncedNonSystemCount,
    };
  }

  return {
    input: nonSystem.map((e) => `[${e.role}]\n${e.content}`).join("\n\n"),
    bridgedCount: 0,
    nextSyncedNonSystemCount,
  };
}
