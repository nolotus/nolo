import { captureNativeCompletedTurn, type NativeCaptureResult } from "./vnext/nativeCapture";
import { penalizeCorrectedVNextStates } from "./vnext/correction";
import { isTombstoneRecord } from "database/tombstones";
import { buildDialogKey, dialogMessageKey } from "database/dialogKey";
import type { RememberMemoryScope } from "./remember";
import type {
  MemoryKind,
  MemoryOwnerType,
  MemorySourceKind,
  MemoryVisibility,
} from "./types";

export type DialogLearningLlmCall = (systemPrompt: string, content: string) => Promise<string>;

export interface BestEffortMemoryRequest {
  content: string;
  scope?: RememberMemoryScope;
  kind?: MemoryKind;
  warningLabel?: string;
}

export interface SavedMemorySummary {
  id: string;
  content: string;
  sourceKind: MemorySourceKind;
  ownerType: MemoryOwnerType;
  ownerId: string;
  visibility: MemoryVisibility;
  kind: MemoryKind;
}

export interface CaptureCompletedMemoryTurnResult {
  savedMemories: SavedMemorySummary[];
  nativeCapture?: NativeCaptureResult;
}

export const captureCompletedMemoryTurn = async (input: {
  db?: any;
  userId?: string | null;
  spaceId?: string | null;
  agentKey: string;
  memorySubjectId?: string | null;
  dialogId: string;
  userInput: string;
  trace?: any[];
  bestEffortMemories?: BestEffortMemoryRequest[];
  llmCall?: DialogLearningLlmCall;
  /** Trusted server adapter opts in; source is loaded from the authoritative DB. */
  nativeCapture?: { userMessageId?: string };
}): Promise<CaptureCompletedMemoryTurnResult> => {
  const invalid = (): CaptureCompletedMemoryTurnResult => ({
    savedMemories: [],
    nativeCapture: { capture: "failed", formation: "deferred", reason: "invalid_input" },
  });
  if (!input.nativeCapture) return invalid();

  const owner = input.userId;
  const messageId = input.nativeCapture.userMessageId;
  if (!owner || owner === "server" || !messageId || !/^[A-Za-z0-9_-]{1,128}$/.test(messageId)) {
    return invalid();
  }

  const getDefaultDb = async () => (await import("database-engine/db")).getServerAuthorityStore();
  const db = input.db ?? (await getDefaultDb());

  try {
    // Never accept a body-supplied owner, text or timestamp as source authority.
    const dialog = await db.get(buildDialogKey(owner, input.dialogId));
    const message = await db.get(dialogMessageKey(input.dialogId, messageId));
    if (
      !dialog ||
      (dialog.userId != null && dialog.userId !== owner) ||
      dialog.id !== input.dialogId ||
      isTombstoneRecord(dialog) ||
      !message ||
      message.id !== messageId ||
      message.role !== "user" ||
      message.userId !== owner ||
      isTombstoneRecord(message) ||
      typeof message.content !== "string" ||
      typeof message.createdAt !== "string"
    ) {
      return invalid();
    }

    const vnextOwnerId = `user:${encodeURIComponent(owner)}`;
    try {
      await penalizeCorrectedVNextStates({
        db,
        ownerId: vnextOwnerId,
        userInput: message.content,
      });
    } catch (err) {
      console.warn("[memory] vnext correction penalty failed", {
        dialogId: input.dialogId,
        error: err,
      });
    }

    const nativeCapture = await captureNativeCompletedTurn(
      db,
      {
        ownerId: vnextOwnerId,
        sourceRef: JSON.stringify(["dialog", input.dialogId, "message", messageId]),
        sourceType: "completed_turn",
        text: message.content,
        occurredAt: message.createdAt,
        agentKey: input.agentKey,
      },
      input.llmCall
        ? { interpret: ({ messages }) => input.llmCall!(messages[0].content, messages[1].content) }
        : {},
    );
    return { savedMemories: [], nativeCapture };
  } catch {
    return {
      savedMemories: [],
      nativeCapture: { capture: "failed", formation: "deferred", reason: "storage_error" },
    };
  }
};
