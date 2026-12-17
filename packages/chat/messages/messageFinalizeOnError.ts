// Wave15 — pure core for finalizeTransientMessageOnError decisions.
// Redux-free so TUI/CLI hosts can reuse the same keep/remove/markError rules.

import type { Message } from "./types";

export type FinalizeTransientOnErrorDecision =
  | { kind: "noop" }
  | { kind: "remove" }
  | {
      kind: "markError";
      changes: Partial<Message>;
    };

function messageHasDisplayContent(existing: Message): boolean {
  const { content, thinkContent, tool_calls: toolCalls } = existing;
  if (typeof content === "string" && content.trim().length > 0) {
    return true;
  }
  if (Array.isArray(content) && content.length > 0) {
    return true;
  }
  if (typeof thinkContent === "string" && thinkContent.trim().length > 0) {
    return true;
  }
  return Array.isArray(toolCalls) && toolCalls.length > 0;
}

/**
 * Decide how to finalize a transient (or any) message after a stream/tool error.
 * Empty content/reasoning/tool-calls → remove; non-empty → stop streaming +
 * error metadata (preserve existing plain-object metadata fields). Missing
 * message → noop.
 */
export function resolveFinalizeTransientOnError(
  existing: Message | undefined,
  error?: string
): FinalizeTransientOnErrorDecision {
  if (!existing) return { kind: "noop" };

  if (!messageHasDisplayContent(existing)) {
    return { kind: "remove" };
  }

  const rawMetadata = (existing as { metadata?: unknown }).metadata;
  const existingMetadata =
    rawMetadata && typeof rawMetadata === "object" && !Array.isArray(rawMetadata)
      ? (rawMetadata as Record<string, unknown>)
      : {};

  return {
    kind: "markError",
    changes: {
      isStreaming: false,
      metadata: {
        ...existingMetadata,
        error: true,
        ...(error ? { message: error } : {}),
      },
    },
  };
}
