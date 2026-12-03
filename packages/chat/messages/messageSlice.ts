import { formatChatError } from "./chatErrorFormat";
import { snapshotUserBatchInput, assertUserBatchInput, type UserBatchInputSnapshot } from "./userBatchExecution";
import type { UserBatchExecution } from "./userBatchExecution";
import { isLocalUserBatch, userBatchControl, readClientReceipt } from "./pendingUserBatchControl";
import { capturePendingWriteAck } from "database/actions/writeAck";
import { normalizeTimeFields } from "database/actions/common";
import { writeStoreOps } from "database-engine/storeBatchCompat";
import { admitPersistedUserBatch } from "chat/queue/chatQueueReduxAdapter";
import { createTurnRequest } from "core/chat/internalTurnEvent";
// 文件路径: chat/messages/messageSlice.ts

/*
 * ==================================================================
 *  /chat/messages/messageSlice.ts
 * ==================================================================
 */

import { messageOperation } from "./messageOperation";
import { addReferenceKeysAction } from "chat/dialog/actions/addReferenceKeysAction";
import { selectPendingUserMessages } from "./pendingUserMessages";
import { DataType } from "create/types";
import { normalizeKnownServerOrigin } from "database/config";
import { getRuntimeServerContext } from "database/runtimeServerContext";
import { remove, write, patch, selectById as selectDbRecordById } from "database/dbSlice";
import { createDialogMessageKeyAndId } from "database/keys";
import { inferMessageDialogIdFromDbKey } from "./messageDialogIdentity";
import type { CompletionFinishReason, Message } from "./types";
import { buildEditedMessageContent } from "./messageEditContent";
import { planDeleteMessageCascade } from "./messageDeleteCascade";
import { planEditUserMessageAndReplay } from "./messageEditReplayPlan";
import { resolveFinalizeTransientOnError } from "./messageFinalizeOnError";
import {
  resolveInitMsgsFulfilledWriteMode,
  resolveInitMsgsHasMoreOlder,
} from "./messageInitMsgsPolicy";
import { isValidMessage } from "./messageValidation";
import {
  getRecordTimestamp,
  getTombstoneTimestamp,
  shouldReplaceWithNextRecord,
} from "database/tombstones";
import { selectIdentityUserId } from "identity/selectors";
import {
  fetchAndCacheMessagesWithStatus,
  fetchAndCacheMessagesLocalFirst,
  type FetchAndCacheMessagesResult,
} from "./fetchAndCacheMessages";
import { toErrorMessage } from "core/errorMessage";
import { extractCustomId } from "core/prefix";
import { asTrimmedString } from "core/trimmedString";
import type { DialogConfig } from "app/types";
import { selectCurrentDialogKey, updateDialogTitle, updateTokens } from "chat/dialog/dialogSlice";
import { updateDialogSummaryAction } from "chat/dialog/actions/updateDialogSummaryAction";
import { lastInputTokensFromRecords } from "ai/context/realContextUsage";
import { normalizeAssistantContentBuffer } from "./messageContent";
import {
  appendSaveFailureToContent,
  finalizeAssistantMessageContent,
} from "./messageContract";
import { resolveHandleSendMessageContext } from "chat/dialog/actions/handleSendMessageResolver";
import { resolveMessageOwner } from "./resolveMessageOwner";
import { assemblePersistedUserMessage } from "./messageUserPersistAssemble";
import { assembleFinalAssistantMessage } from "./messageStreamEndAssemble";
import { resolveStreamEndBillingUsages } from "./messageStreamEndBilling";
import { resolveStreamEndFinalMetadata } from "./messageStreamEndFinalMetadata";
import { resolveStreamEndPostWritePolicy } from "./messageStreamEndPostWritePolicy";
import { dispatchStreamEndBilling } from "./messageStreamEndBillingDispatch";
import { prepareStreamEndPersistInputs } from "./messageStreamEndPersistPrep";
import {
  captureUnderstandingFromCompletedUiTurn as captureUnderstandingFromCompletedUiTurnCore,
} from "./messageUnderstandingCapture";
import { sessionForState } from "./messageSessionStore";
import type { MessageStore } from "./messageStore";
import { getMessageStore, selectAllMsgs, selectMessageDeleteScope } from "./storeMessage";

export { selectAllMsgs, selectMsgById, selectLastAssistantMessage } from "./storeMessage";
export { buildEditedMessageContent } from "./messageEditContent";
export { resolveMessageOwner } from "./resolveMessageOwner";
export { MAX_CACHED_INACTIVE_DIALOG_BUCKETS } from "./messageBucketLru";
export {
  GLOBAL_MESSAGE_DIALOG_ID,
  selectFirstStreamProcessed,
  selectIsLoadingInitial,
  selectIsLoadingOlder,
  selectHasMoreOlder,
  selectMessageError,
  selectLastStreamTimestamp,
  selectMessagesLoadingState,
  selectHasStreamingMessage,
  selectCurrentDialogId,
  useCurrentMessageDialogId,
  useFirstStreamProcessed,
  useIsLoadingInitial,
  useIsLoadingOlder,
  useHasMoreOlder,
  useMessageSessionError,
  useLastAbortTimestamp,
  useLastStreamTimestamp,
  useMessagesLoadingState,
  useHasStreamingMessage,
  useForegroundTurnSettledVisible,
} from "./messageSessionStore";

const OLDER_LOAD_LIMIT = 30;

// messageStreamEnd 的 payload 类型
interface MessageStreamEndPayload {
  finalContentBuffer: any[];
  totalUsage: any;
  /** Per-provider-call billing evidence; totalUsage remains the context snapshot. */
  billingUsageRecords?: Array<{
    callId: string;
    usage: Record<string, unknown>;
    model?: string;
    provider?: string;
  }>;
  msgKey: string;
  agentConfig: any;
  dialogId: string;
  dialogKey: string;
  messageId: string;
  reasoningBuffer: string;
  spaceId?: string;
  messageMetadata?: Partial<Message>;
  toolCalls?: Array<{
    id: string;
    type: "function";
    function: {
      name: string;
      arguments: string;
    };
  }>;
  /**
   * Provider 报告的收尾原因，由 streamAgentChatTurn 桌面分支从
   * streamResult.finish_reason 透传下来。assembleFinalAssistantMessage
   * 据此决定是否把 finishReason 写进最终 Message。
   */
  finishReason?: CompletionFinishReason;
  /** Upstream/transport failure; suppresses all client-side billing effects. */
  billingFailed?: boolean;
  /** User abort before reported provider usage; suppresses estimated billing. */
  skipBilling?: boolean;
}

type DialogScopedMessage = Message & { dialogId?: string };
type DialogScopedStreamingMessage = Partial<Message> & {
  id: string;
  dialogId?: string;
};

type MessageScopePayload = { dialogId?: string; dialogKey?: string; all?: boolean };

/** Thin adapter: fills `messages` from Redux so existing call sites stay stable. */
export const captureUnderstandingFromCompletedUiTurn = async (input: {
  state: any;
  signal?: AbortSignal;
  agentKey?: string | null;
  dialogId: string;
  dialogKey?: string;
  spaceId?: string;
  assistantText: string;
  toolCalls?: MessageStreamEndPayload["toolCalls"];
  messages?: Message[];
}) =>
  captureUnderstandingFromCompletedUiTurnCore({
    ...input,
    messages:
      input.messages ??
      (selectAllMsgs(input.state, input.dialogId) as Message[]),
  });

const inferDialogIdFromMessage = (message: Partial<Message> & { dialogId?: string }) =>
  message.dialogId ?? inferMessageDialogIdFromDbKey(message.dbKey);

function messageWrite<Payload>(write: (owner: MessageStore, payload: Payload) => void) {
  return (...args: undefined extends Payload ? [payload?: Payload] : [payload: Payload]) =>
    (_dispatch: any, getState: () => any) => {
      const owner = getMessageStore(getState());
      if (owner) owner.batch(() => write(owner, args[0] as Payload));
    };
}

const addUserMessageOperation = messageWrite((owner, payload: DialogScopedMessage) => {
  const { dialogId, ...message } = payload;
  owner.upsert(owner.resolveDialogId(dialogId ?? inferDialogIdFromMessage(payload)), [{ ...message, isStreaming: false }]);
});

class RecoverableHistory404 extends Error {}

function recordTurnProgress(owner: MessageStore, dialogId: string) {
  const session = owner.session.getMessageSession(dialogId);
  const requestId = session.currentInitMsgsRequestId;
  if (session.historyRequestWithTurnProgress !== requestId) {
    owner.session.patchMessageSession(dialogId, { historyRequestWithTurnProgress: requestId });
  }
  if (session.error instanceof RecoverableHistory404) {
    owner.session.patchMessageSession(dialogId, { error: null });
  }
}

export function clearHistoryErrorAfterSuccessfulSend(state: unknown, dialogId: string) {
  const owner = getMessageStore(state);
  if (owner) recordTurnProgress(owner, dialogId);
}

function isLegacyAssistantError(content?: Message["content"]) {
  // Some client-owned failure paths persist a textual error instead of errorMeta.
  const isErrorText = (text: string) => /(?:^|\n)\s*\[错误:/.test(text);
  return typeof content === "string" ? isErrorText(content) : !!content?.some(
    part => part.type === "text" && isErrorText(part.text),
  );
}

export const messageStreaming = messageWrite((owner, payload: DialogScopedStreamingMessage) => {
  const { dialogId, ...message } = payload;
  const id = dialogId ?? inferDialogIdFromMessage(payload);
  if (!id) throw new Error("messageStreaming requires an explicit dialogId or a valid message dbKey");
  owner.applyMessageStreaming(id, message);
  // The server-owned path publishes an empty assistant placeholder before POST.
  if (message.role === "assistant" && !message.errorMeta &&
      (message.content?.length || message.thinkContent?.trim()) &&
      !isLegacyAssistantError(message.content)) {
    recordTurnProgress(owner, id);
  }
});

export const resetMsgs = messageWrite((owner, payload: MessageScopePayload | undefined) => {
  owner.reset(payload?.all ? undefined : owner.resolveDialogId(payload?.dialogId, payload?.dialogKey));
});

export const clearAllStreaming = messageWrite((owner, payload: MessageScopePayload | undefined) => {
  const ids = payload?.all ? owner.getDialogIds() : [owner.resolveDialogId(payload?.dialogId, payload?.dialogKey)];
  for (const id of ids) {
    const updates = owner.getDialogMessagesSnapshot(id).filter(m => m.isStreaming)
      .map(m => ({ id: m.id, changes: { isStreaming: false } }));
    if (updates.length) owner.update(id, updates);
    owner.session.setStreamingMessageId(id, null);
    owner.session.markMessageSessionAbort(id);
  }
});

export const removeTransientMessage = messageWrite((owner, payload: string | { id: string; dialogId?: string }) => {
  const { id, dialogId } = typeof payload === "string" ? { id: payload } : payload;
  const dialog = owner.resolveDialogId(dialogId ?? owner.findDialogIdByMessageId(id));
  owner.remove(dialog, [id]);
  if (owner.session.getStreamingMessageId(dialog) === id) owner.session.setStreamingMessageId(dialog, null);
});

export const finalizeTransientMessageOnError = messageWrite((owner, payload: string | { id: string; dialogId?: string; error?: string }) => {
  const { id, dialogId, error } = typeof payload === "string" ? { id: payload, error: undefined } : payload;
  const dialog = owner.resolveDialogId(dialogId ?? owner.findDialogIdByMessageId(id));
  const decision = resolveFinalizeTransientOnError(owner.getMessageById(dialog, id), error);
  if (decision.kind === "noop") return;
  if (decision.kind === "remove") owner.remove(dialog, [id]);
  else owner.update(dialog, [{ id, changes: decision.changes }]);
  owner.session.setStreamingMessageId(dialog, null);
});

export const addToolMessage = messageWrite((owner, payload: DialogScopedMessage) => {
  const id = inferDialogIdFromMessage(payload);
  if (!id) throw new Error("addToolMessage requires an explicit dialogId or a valid message dbKey");
  owner.upsert(id, [payload], "add");
});

export const updateToolMessage = messageWrite((owner, payload: { id: string; changes: Partial<Message>; dialogId?: string }) => {
  owner.update(owner.resolveDialogId(payload.dialogId ?? owner.findDialogIdByMessageId(payload.id)), [payload]);
});

const removeMessagesByIdsOperation = messageWrite((owner, payload: { ids: string[]; dialogId?: string }) => {
  owner.remove(owner.resolveDialogId(payload.dialogId), payload.ids);
});

const setMessagesOperation = messageWrite((owner, payload: { dialogId: string; messages: Message[]; isLoadingInitial?: boolean; replace?: boolean }) => {
  owner.upsert(payload.dialogId, payload.messages, payload.replace ? "replace" : "merge");
  if (payload.isLoadingInitial !== undefined) {
    owner.session.patchMessageSession(payload.dialogId, { isLoadingInitial: payload.isLoadingInitial });
  }
});

function applyToBoundStore(getState: () => unknown, action: { type: string }) {
  const owner = getMessageStore(getState());
  if (owner) applyMessageAction(owner, action);
}

const prepareAndPersistMessageOperation = messageOperation("prepareAndPersistMessage",
  async (
    args: {
      message: Omit<Message, "id" | "dbKey" | "userId">;
      dialogConfig: DialogConfig;
      userMessageId?: string;
    },
    thunkApi
  ) => {
    const { message, dialogConfig } = args;
    const { getState, dispatch, rejectWithValue } = thunkApi;
    const state = getState() as any;

    if (!dialogConfig) {
      return rejectWithValue("Missing dialogConfig");
    }

    const dialogKey = dialogConfig.dbKey || dialogConfig.id;
    const dialogId = dialogConfig.id ?? extractCustomId(dialogKey);
    const currentAccountUserId =
      (selectIdentityUserId(state) as string | null | undefined) ?? null;
    const dialogConfigUserId = (dialogConfig as { userId?: unknown })
      .userId;

    const { fullMessage } = assemblePersistedUserMessage({
      message,
      userMessageId: args.userMessageId,
      dialogId,
      dialogKey,
      currentAccountUserId,
      dialogConfigUserId:
        typeof dialogConfigUserId === "string" ? dialogConfigUserId : null,
    });
    const userId = fullMessage.userId;

    // 提取并保存引用 keys（fire-and-forget；保留既有顺序）
    dispatch(
      addReferenceKeysAction({
        content: message.content,
        dialogKey,
      })
    ).catch((err: unknown) => console.error("Failed to add refs:", err));

    // 先做 Redux optimistic add（保持既有顺序，避免回放行为变化）
    dispatch(addUserMessageOperation({ ...fullMessage, dialogId }));

    const { controller, ...messageToWrite } = fullMessage;
    // 必须先 await 本地持久化成功，handleSendMessageAction 已经 await 此 thunk，
    // 才能保证用户消息落盘后 provider 才开始流式回复。
    await dispatch(
      write({
        data: { ...messageToWrite, type: DataType.MSG },
        customKey: fullMessage.dbKey,
        userId,
      })
    ).unwrap();

    return fullMessage;
  },
  applyToBoundStore,
);

export const prepareAndPersistUserMessage = messageOperation("prepareAndPersistUserMessage",
  async (
    args: { userInput: Message["content"]; dialogConfig: DialogConfig; pending?: boolean; userMessageId?: string },
    thunkApi
  ) => {
    const { userInput, dialogConfig } = args;
    const { dispatch } = thunkApi;

    return dispatch(
      prepareAndPersistMessageOperation({
        message: {
          role: "user",
          content: userInput,
          ...(args.pending ? { metadata: { queueState: "pending", source: "web" } } : {}),
        },
        dialogConfig,
        userMessageId: args.userMessageId,
      })
    ).unwrap();
  },
  applyToBoundStore,
);

const admitPendingUserMessagesOperation = messageOperation("admitPendingUserMessages",
  async (args: { dialogKey: string; signal?: AbortSignal; resumeUnrequested?: boolean }, { dispatch, getState, extra }) => {
    const dialogId = extractCustomId(args.dialogKey);
    const pending = selectAllMsgs(getState() as any, dialogId).filter(message =>
      selectPendingUserMessages([message]).length > 0 || (args.resumeUnrequested
        && message.role === "user" && message.metadata?.userBatchPhase === "admitted"));
    if (!pending.length || args.signal?.aborted) return [] as Message[];
    if (!isLocalUserBatch(args.dialogKey)) {
      const control = userBatchControl(getState(), args.dialogKey);
      const durable = await Promise.all(pending.map(message => (extra as any).db.get(message.dbKey)));
      if (durable.some(row => !row || row.role !== "user")) throw new Error("Missing durable pending user message");
      // Always recover an admitted receipt separately from new pending rows.
      const existing = durable.find(row => row.metadata?.userBatchReceipt)?.metadata.userBatchReceipt;
      const batch = existing ? durable.filter(row => existing.messageIds.includes(row.id)) : durable;
      for (const row of batch) {
        if (args.signal?.aborted) return [];
        await control.publish(row);
      }
      if (args.signal?.aborted) return [];
      const result = await control.call({ action: "claim", messageIds: batch.map(row => row.id) });
      if (!result.authorized) throw new Error("User batch owned by another plane; automatic resubmission blocked");
      const receipt = readClientReceipt(result.receipt, batch.map(row => row.id));
      if (receipt.phase !== "admitted") throw new Error("User batch provider outcome is unknown; automatic resubmission blocked");
      // Mirror only a server response to local storage. Never PATCH authority fields.
      const accepted = receipt.messageIds.map(id => batch.find(row => row.id === id)!).map(row => ({ ...row, metadata: { ...row.metadata,
        queueState: "accepted", acceptedUserBatchId: receipt.batchId, userBatchOwner: receipt.owner,
        userBatchPhase: receipt.phase, userBatchReceipt: receipt } }));
      await writeStoreOps((extra as any).db, accepted.map(row => ({ type: "put", key: row.dbKey, value: row })));
      for (const row of accepted) dispatch(addUserMessageOperation({ ...row, dialogId }));
      return args.signal?.aborted ? [] : accepted;
    }
    const batchId = pending.map(message => message.id).join(":");
    const admitted = await admitPersistedUserBatch({
      requests: pending.map(message => ({ ...createTurnRequest(
        typeof message.content === "string" ? message.content : "",
      ), messageId: message.id, source: "web" })),
      signal: args.signal,
      persist: async () => {
        const db = (extra as any).db;
        // Redux is a display projection, not a complete durable record.
        // Patch the authoritative rows so timestamps, type/index fields and
        // metadata absent from the projection cannot be overwritten.
        const accepted = await Promise.all(pending.map(async projected => {
          const stored = await db.get(projected.dbKey);
          if (!stored || stored.id !== projected.id || stored.role !== "user") {
            throw new Error(`Missing durable pending user message ${projected.id}`);
          }
          if (stored.metadata?.queueState !== "pending") return stored;
          return normalizeTimeFields({ ...stored, metadata: { ...stored.metadata,
            queueState: "accepted", acceptedUserBatchId: batchId, userBatchPhase: "admitted",
          } });
        }));
        if (args.signal?.aborted) return;
        await writeStoreOps(db, accepted.map(message => ({ type: "put", key: message.dbKey, value: message })));
        for (const message of accepted) {
          // Replicate accepted state through the existing writer as well;
          // otherwise a stale server pending row wins on page refresh.
          await dispatch(patch({ dbKey: message.dbKey, changes: { metadata: message.metadata } })).unwrap();
          dispatch(addUserMessageOperation({ ...message, dialogId }));
        }
      },
    });
    return admitted.length ? pending : [];
  },
  applyToBoundStore,
);

export const runPendingUserBatchRequest = messageOperation("runPendingUserBatchRequest",
  async (args: { dialogKey: string; signal?: AbortSignal; owns?: () => boolean; execution?: UserBatchExecution; requestUserInput: UserBatchInputSnapshot; start: () => unknown }, { dispatch, getState, extra }) => {
    const dialogId = extractCustomId(args.dialogKey);
    const db = (extra as any).db;
    const valid = () => {
      // A real Stop remains cancellation. Losing ownership without an abort
      // is a failed request boundary, never a successfully completed turn.
      if (args.signal?.aborted) return false;
      if (!(args.owns?.() ?? true) || !(args.execution?.valid() ?? true)) {
        args.execution?.dispose();
        throw new Error("User batch execution ownership lost; blocked");
      }
      return true;
    };
    const assertInput = (expected: UserBatchInputSnapshot, actual: UserBatchInputSnapshot, ids: string[]) => {
      try { assertUserBatchInput(expected, actual, ids); }
      catch (error) { args.execution?.dispose(); throw error; }
    };
    if (!isLocalUserBatch(args.dialogKey)) {
      if (!Array.isArray(args.requestUserInput)) throw new Error("Missing controlled user batch request input; blocked");
      if (!valid()) return undefined;
      const control = userBatchControl(getState(), args.dialogKey);
      // Initial sends predate queueState=pending. Publish/claim their durable
      // original too; never let the legacy no-batch path bypass authority.
      const history = selectAllMsgs(getState() as any, dialogId).filter(message => message.role === "user");
      const latest = history[history.length - 1];
      if (latest?.metadata?.queueState === "pending") {
        if (args.execution?.hasGrant()) throw new Error("New user batch requires its own claim; blocked");
        await dispatch(admitPendingUserMessagesOperation({ dialogKey: args.dialogKey, signal: args.signal, resumeUnrequested: true })).unwrap();
      }
      if (latest) {
        const original = await db.get(latest.dbKey);
        if (original && original.metadata?.queueState !== "pending" && !original.metadata?.userBatchPhase && !original.metadata?.userBatchReceipt) {
          if (args.execution?.hasGrant()) throw new Error("New user batch requires its own claim; blocked");
          const published = await control.publish(original);
          dispatch(addUserMessageOperation({ ...published, dialogId }));
          await dispatch(admitPendingUserMessagesOperation({ dialogKey: args.dialogKey, signal: args.signal, resumeUnrequested: true })).unwrap();
        }
      }
      const users = selectAllMsgs(getState() as any, dialogId).filter(message => message.role === "user");
      const durable = await Promise.all(users.map(message => db.get(message.dbKey)));
      // Select a fixed batch using the latest real user. Tool messages never
      // introduce a user or broaden permission to a later pending input.
      const last = durable[durable.length - 1];
      if (args.execution && last?.metadata?.userBatchReceipt) {
        const receipt = last.metadata.userBatchReceipt;
        const batchRows = durable.filter(row => receipt.messageIds.includes(row?.id));
        const checked = readClientReceipt(receipt, batchRows.map(row => row.id));
        if (args.execution.has(args.dialogKey, checked)) {
          if (durable.some(row => row?.metadata?.queueState === "pending" && !checked.messageIds.includes(row.id))) {
            throw new Error("New user batch requires its own claim; blocked");
          }
          if (!valid()) { args.execution.dispose(); return undefined; }
          userBatchControl(getState(), args.dialogKey);
          const input = snapshotUserBatchInput(batchRows);
          assertInput(input, snapshotUserBatchInput(users), checked.messageIds);
          assertInput(input, args.requestUserInput, checked.messageIds);
          return args.execution.start(args.dialogKey, checked, input, args.start);
        }
      }
      const admitted = durable.filter(row => row?.metadata?.userBatchPhase === "admitted");
      if (!admitted.length) {
        if (durable.some(row => row?.metadata?.queueState === "pending" || row?.metadata?.userBatchPhase)) {
          throw new Error("No admitted authority receipt; automatic resubmission blocked");
        }
        throw new Error("Missing user batch receipt; automatic resubmission blocked");
      }
      const receipt = readClientReceipt(admitted[0].metadata.userBatchReceipt,
        admitted.filter(row => row.metadata?.acceptedUserBatchId === admitted[0].metadata.acceptedUserBatchId).map(row => row.id));
      if (receipt.phase !== "admitted") throw new Error("User batch already requested; automatic resubmission blocked");
      if (!valid()) return undefined;
      // Recheck account after every asynchronous admission boundary.
      userBatchControl(getState(), args.dialogKey);
      const result = await control.call({ action: "requested", batchId: receipt.batchId, token: receipt.token });
      if (result.authorized && result.receipt?.phase !== "requested") throw new Error("Missing requested authority receipt; automatic resubmission blocked");
      if (result.receipt) {
        const returned = readClientReceipt(result.receipt, receipt.messageIds, true);
        if (returned.batchId !== receipt.batchId || returned.token !== receipt.token) throw new Error("Mismatched user batch receipt");
        const records = admitted.filter(row => receipt.messageIds.includes(row.id)).map(row => ({ ...row,
          metadata: { ...row.metadata, userBatchPhase: returned.phase, userBatchReceipt: returned } }));
        await writeStoreOps(db, records.map(row => ({ type: "put", key: row.dbKey, value: row })));
        for (const row of records) dispatch(addUserMessageOperation({ ...row, dialogId }));
      }
      // Even cancellation after requested must not roll back server authority.
      if (!result.authorized) throw new Error("User batch provider outcome is unknown; automatic resubmission blocked");
      if (!valid()) return undefined;
      userBatchControl(getState(), args.dialogKey);
      // requested supplies the authoritative ordered payload, not merely IDs.
      if (!Array.isArray(result.messages) || result.messages.length !== receipt.messageIds.length ||
          result.messages.some((row: any, i: number) => row?.id !== receipt.messageIds[i] || row.role !== "user")) {
        throw new Error("Invalid ordered authorized user messages; blocked");
      }
      const input = snapshotUserBatchInput(result.messages);
      const current = await Promise.all(receipt.messageIds.map(id => db.get(admitted.find(row => row.id === id)!.dbKey)));
      assertInput(input, snapshotUserBatchInput(current), receipt.messageIds);
      assertInput(input, snapshotUserBatchInput(selectAllMsgs(getState() as any, dialogId)), receipt.messageIds);
      assertInput(input, args.requestUserInput, receipt.messageIds);
      if (!valid()) return undefined;
      if (args.execution) {
        args.execution.authorize(args.dialogKey, result.receipt, input);
        return args.execution.start(args.dialogKey, result.receipt, input, args.start);
      }
      return args.start();
    }
    const claimed = selectAllMsgs(getState() as any, dialogId).filter(message =>
      message.role === "user" && message.metadata?.userBatchPhase === "admitted");
    const authoritative = await Promise.all(claimed.map(message => db.get(message.dbKey)));
    if (authoritative.some(row => row?.metadata?.userBatchPhase === "requested")) {
      throw new Error("User batch provider outcome is unknown; automatic resubmission blocked");
    }
    const rows = authoritative.filter(row => row?.metadata?.userBatchPhase === "admitted");
    const phaseRows = (phase: string) => rows.map(row => ({ ...row,
      metadata: { ...row.metadata, userBatchPhase: phase },
    }));
    const persist = async (phase: string) => {
      const records = phaseRows(phase);
      await writeStoreOps(db, records.map(row => ({ type: "put", key: row.dbKey, value: row })));
      for (const row of records) dispatch(addUserMessageOperation({ ...row, dialogId }));
    };
    if (!valid()) return undefined;
    if (rows.length) await persist("requested");
    let canStart: boolean;
    try { canStart = valid(); }
    catch (error) {
      // Local-only, before provider invocation: ownership failure must not
      // leave an unrequested batch permanently blocked as requested.
      if (rows.length) await persist("admitted");
      throw error;
    }
    if (!canStart) {
      // No provider has been invoked in this closure: rollback only the
      // phase, retaining the durable receipt and original identity/time.
      if (rows.length) await persist("admitted");
      return undefined;
    }
    // No await between final ownership check and invocation. Once invoked,
    // failures/unknown outcomes stay requested and cannot auto-resubmit.
    return args.start();
  },
  applyToBoundStore,
);

export const RN_CHAT_INITIAL_LIMIT = 40;

function historyReadError(result: FetchAndCacheMessagesResult, fallback: string): Error {
  const normalizedAuthority =
    result.authorityServer === null ? null : normalizeKnownServerOrigin(result.authorityServer);
  const failure = normalizedAuthority === null
    ? result.remoteFailures[0]
    : result.remoteFailures.find(({ server }) => normalizeKnownServerOrigin(server) === normalizedAuthority);
  const message = formatChatError(failure, fallback);
  return failure?.kind === "http" && failure.status === 404
    ? new RecoverableHistory404(message)
    : new Error(message);
}

function isAuthoritativeUnsyncedCluster404(result: FetchAndCacheMessagesResult): boolean {
  if (result.authoritativeOk) return false;
  if ((result.succeededServers?.length ?? 0) === 0) return false;
  if ((result.remoteMessageCount ?? 0) === 0) return false;

  const normalizedAuthority =
    result.authorityServer === null ? null : normalizeKnownServerOrigin(result.authorityServer);

  if (normalizedAuthority === null) {
    return (
      result.remoteFailures.length > 0 &&
      result.remoteFailures.every((failure) => failure.kind === "http" && failure.status === 404)
    );
  }

  const authoritativeFailure = result.remoteFailures.find(
    ({ server }) => normalizeKnownServerOrigin(server) === normalizedAuthority,
  );
  return authoritativeFailure?.kind === "http" && authoritativeFailure.status === 404;
}

function isAllRemoteHistory404(result: FetchAndCacheMessagesResult) {
  return !result.authoritativeOk && result.remoteFailures.length > 0 && !result.succeededServers?.length &&
    result.remoteFailures.every(failure => failure.kind === "http" && failure.status === 404);
}

const recordInitialHistoryRead = messageWrite((owner, { dialogId, requestId, limit, result, defer404 }: {
  dialogId: string; requestId: string; limit?: number; result: FetchAndCacheMessagesResult;
  defer404: boolean;
}) => {
  const session = owner.session.getMessageSession(dialogId);
  if (session.currentInitMsgsRequestId !== requestId) return;
  const { authoritativeOk, authorityServer, remoteFailures } = result;
  const allRemoteReads404 = isAllRemoteHistory404(result);
  const suppress404 = (allRemoteReads404 && (defer404 || session.historyRequestWithTurnProgress === requestId)) ||
    isAuthoritativeUnsyncedCluster404(result);
  owner.session.patchMessageSession(dialogId, {
    initialHistoryRead: { status: "settled", authoritativeOk, authorityServer, remoteFailures },
    error: authoritativeOk ? null : suppress404
      ? (session.error instanceof RecoverableHistory404 ? null : session.error)
      : historyReadError(result, "暂时无法同步消息，请重试"),
    ...(result.authoritativeOk ? {
      hasMoreOlder: resolveInitMsgsHasMoreOlder({ limit, fetchedCount: result.authoritativeMessages.length }),
    } : {}),
  });
});

const restoreDeferredHistory404 = messageWrite((owner, { dialogId, requestId, result }: {
  dialogId: string; requestId: string; result: FetchAndCacheMessagesResult;
}) => {
  const session = owner.session.getMessageSession(dialogId);
  if (session.currentInitMsgsRequestId !== requestId || session.historyRequestWithTurnProgress === requestId ||
      session.initialHistoryRead?.status !== "settled" || session.initialHistoryRead.authoritativeOk) return;
  owner.session.patchMessageSession(dialogId, { error: historyReadError(result, "暂时无法同步消息，请重试") });
});

/** 初始化当前对话消息 */
export const initMsgs = messageOperation("initMsgs",
  async (
    {
      dialogId,
      dialogKey,
      limit,
      isNew,
      preferredServerOrigin,
    }: {
      dialogId: string;
      dialogKey?: string;
      /** Positive page size, or omit/0 for full history (default). */
      limit?: number;
      isNew?: boolean;
      /**
       * 本轮运行归属 base（前台运行写入的 server）。只用于本次读取的源排序
       * （该 base 先读，早期视图先出），不是唯一权威：完整 reconcile 仍合并
       * 全部 base。
       */
      preferredServerOrigin?: string;
    },
    thunkApi
  ): Promise<Message[]> => {
    const { db } = (thunkApi.extra as { db: any });
    const { getState, signal, dispatch } = thunkApi;

    // This invocation's init identity, fixed BEFORE any await: a newer
    // init's pending overwrites the dialog session field, so reading it
    // after an await could return the newer init's requestId.
    const myInitRequestId = thunkApi.requestId;
    // Hold the exact write that was pending when this history read started.
    const createWrite = isNew && dialogKey ? capturePendingWriteAck(dialogKey) : undefined;
    const messageSession = sessionForState(getState());
    // The pending handler records the owner for store dispatch; direct
    // thunk invocation has no pending, so backfill it here (idempotent
    // when pending already ran).
    if (
      messageSession.getMessageSession(dialogId).currentInitMsgsRequestId !==
      myInitRequestId
    ) {
      messageSession.patchMessageSession(dialogId, {
        currentInitMsgsRequestId: myInitRequestId,
      });
    }

    const state = getState() as any;
    const { currentToken: token, currentServer: authorityServer, remoteServers } =
      preferredServerOrigin
        ? getRuntimeServerContext(state, preferredServerOrigin)
        : getRuntimeServerContext(state);

    const {
      localMessages,
      resultPromise,
      partialPromise,
      finalTombstonesById,
      earlyReturned,
    } = await fetchAndCacheMessagesLocalFirst({
        db,
        dialogId,
        dialogKey,
        limit,
        token,
        remoteServers,
        authorityServer,
        signal,
      });

    const validLocalMessages = localMessages.filter(isValidMessage);
    const publishReadStatus = (result: FetchAndCacheMessagesResult) => {
      const status = createWrite?.status;
      const defer404 = status === "pending" || status === "acked";
      dispatch(recordInitialHistoryRead({ dialogId, requestId: myInitRequestId, limit, result, defer404 }));
      if (createWrite && status === "pending" && isAllRemoteHistory404(result)) {
        // Observe the existing write without delaying history or starting another wait slot.
        void createWrite.outcome.then(outcome => {
          if (outcome !== "acked" && !signal.aborted) {
            dispatch(restoreDeferredHistory404({ dialogId, requestId: myInitRequestId, result }));
          }
        });
      }
    };

    if (earlyReturned) {
      if (signal.aborted || messageSession.getMessageSession(dialogId).currentInitMsgsRequestId !== myInitRequestId) {
        // No view belongs to this request any longer. Still observe both reads.
        void Promise.allSettled([partialPromise, resultPromise]);
        return validLocalMessages;
      }
      const existingIds = new Set(selectAllMsgs(getState(), dialogId).map(message => message.id));
      dispatch(
        setMessagesOperation({
          dialogId,
          messages: validLocalMessages.filter(message => !existingIds.has(message.id)),
          isLoadingInitial: false,
        })
      );

      // Rows this init published to the visible bucket. Background
      // reconciles may only remove what this flow itself published —
      // and only with real tombstone evidence (never from absence).
      const publishedIds = new Set(
        validLocalMessages.map((message) => message.id)
      );

      // Background writes must not apply after a newer init for the same
      // dialog has started — even one that already fulfilled. Ownership
      // is this invocation's `requestId` (fixed before the await), and
      // the per-dialog session field is monotonic: pending (or the
      // pre-await backfill above) sets it, while fulfilled/rejected NEVER
      // clear it. Strict equality is required — treating a cleared owner
      // as "no owner" is what let stale inits write after the newer init
      // finished. `signal.aborted` only proves an explicit thunk abort;
      // route unmount alone does not abort this thunk, so it is one guard
      // here — not an unmount-safety guarantee on its own.
      const backgroundAllowed = () => {
        if (signal?.aborted) return false;
        return (
          messageSession.getMessageSession(dialogId).currentInitMsgsRequestId ===
          myInitRequestId
        );
      };

      // Set once the full reconcile applied its view; a late partial must
      // never roll the visible list back to the earlier snapshot.
      let reconcileApplied = false;

      const currentEntities = (): Record<string, Message> => Object.fromEntries(
        selectAllMsgs(getState(), dialogId).map(message => [message.id, message]),
      );

      // Current-source-first view: show the first source's messages as
      // soon as it settles instead of waiting for slower peers. This view
      // only ADDS rows the dialog is not already showing: existing rows
      // keep their (possibly newer) Redux state, so a stale snapshot can
      // not overwrite a newer local tombstone/restore/stream-end update.
      // Peers still reconcile through the full merge below.
      if (partialPromise) {
        partialPromise
          .then((partialMessages) => {
            if (reconcileApplied || !backgroundAllowed()) return;
            const validPartial = partialMessages.filter(isValidMessage);
            if (validPartial.length === 0) return;
            const entities = currentEntities();
            const additions = validPartial.filter(
              (message) => !entities[message.id]
            );
            if (additions.length === 0) return;
            additions.forEach((message) => publishedIds.add(message.id));
            dispatch(
              setMessagesOperation({
                dialogId,
                messages: additions,
              })
            );
          })
          .catch((err) => {
            console.error("[initMsgs] early source view failed:", err);
          });
      }

      // Remote revalidation continues in the background. Do not block
      // bootstrap completion; the UI already shows local messages.
      resultPromise
        .then((result) => {
          if (!backgroundAllowed()) return;
          reconcileApplied = true;
          const validFinalMessages = result.messages.filter(isValidMessage);
          if (!result.authoritativeOk) {
            const entities = currentEntities();
            dispatch(setMessagesOperation({
              dialogId,
              messages: validFinalMessages.filter(message => !entities[message.id]),
            }));
            publishReadStatus(result);
            return;
          }
          const finalIds = new Set(
            validFinalMessages.map((message) => message.id)
          );
          // Late tombstones win, but only with real evidence: an id this
          // init published that the merge no longer shows AND whose
          // winning record is a tombstone (absence alone is not proof).
          // Never delete over a newer local restore/update.
          const entities = currentEntities();
          const removedIds = [...publishedIds].filter((id) => {
            if (finalIds.has(id)) return false;
            const tombstone = finalTombstonesById?.get?.(id);
            if (!tombstone) return false;
            const current = entities[id];
            // No current row: removal would be a no-op, so skip it.
            if (!current) return false;
            // Delete only when the merge's winning tombstone beats the
            // current record. If `current` is itself a tombstone it loses
            // unless strictly newer, and a restored/updated row wins — so
            // a local restore is never clobbered by a stale tombstone.
            return (
              shouldReplaceWithNextRecord(tombstone, current) &&
              getTombstoneTimestamp(tombstone) >=
                getRecordTimestamp(current)
            );
          });
          if (removedIds.length > 0) {
            dispatch(
              removeMessagesByIdsOperation({
                dialogId,
                ids: removedIds,
              })
            );
          }
          dispatch(
            setMessagesOperation({
              dialogId,
              messages: validFinalMessages,
            })
          );
          publishReadStatus(result);
        })
        .catch((err) => {
          if (!signal.aborted) console.error("[initMsgs] background remote revalidate failed:", err);
        });

      return validLocalMessages;
    }

    const result = await resultPromise;
    if (!signal.aborted) publishReadStatus(result);
    return result.messages.filter(isValidMessage);
  },
  applyToBoundStore,
);

/**
 * 加载更早的历史消息
 */
export const loadOlderMessages = messageOperation("loadOlderMessages",
  async (
    {
      dialogId,
      dialogKey,
      beforeKey,
      limit = OLDER_LOAD_LIMIT,
    }: { dialogId: string; dialogKey?: string; beforeKey?: string; limit?: number },
    thunkApi
  ): Promise<FetchAndCacheMessagesResult & { limit: number }> => {
    const { getState, extra, signal } = thunkApi;
    const { db } = extra as { db: any };

    const state = getState() as any;
    const { currentToken: token, currentServer: authorityServer, remoteServers } =
      getRuntimeServerContext(state);
    const result = await fetchAndCacheMessagesWithStatus({
      db,
      dialogId,
      dialogKey,
      limit,
      beforeKey,
      token,
      remoteServers,
      authorityServer,
      signal,
    });
    // Both clients derive beforeKey from the oldest visible row. On failure
    // do not insert a fallback page that would move that cursor.
    return {
      ...result,
      messages: result.authoritativeOk ? result.messages.filter(isValidMessage) : [],
      limit,
    };
  },
  applyToBoundStore,
);

/**
 * 一条流式回复结束
 */
export const messageStreamEnd = messageOperation("messageStreamEnd",
  async (payload: MessageStreamEndPayload, { dispatch, getState, extra, signal }: any) => {
    const {
      finalContentBuffer,
      totalUsage,
      billingUsageRecords,
      msgKey,
      agentConfig,
      dialogId,
      dialogKey,
      messageId,
      reasoningBuffer,
      toolCalls,
      finishReason,
      billingFailed,
      skipBilling,
    } = payload;

    // 1. 先把 contentBuffer 中的 dataURL 图像上传为文件 URL
    const spaceId = payload.spaceId;
    const rawAgentName = asTrimmedString(agentConfig?.name);
    const normalizedContentBuffer = await normalizeAssistantContentBuffer(
      finalContentBuffer,
      dialogId,
      messageId,
      dispatch,
      getState,
      spaceId ? { spaceId, agentName: rawAgentName || undefined } : undefined
    );

    const {
      thinkContent,
      textContent,
      visibleContent: finalVisibleContent,
    } =
      finalizeAssistantMessageContent(
        normalizedContentBuffer,
        reasoningBuffer
      );
    const {
      billedUsage,
      billedEstimatedUsage,
      hasReportedUsage,
      titleEligible,
    } = resolveStreamEndBillingUsages({
      agentConfig,
      totalUsage,
      finalVisibleContent,
    });

    // Wave20: persist prep (usage / agentName / metadata split) extracted to
    // a Redux-free core. `rawAgentName` above is kept separate for normalize's
    // upload agentName so normalize input behavior is unchanged; the
    // agentName here is the one fed to `assemble`, equivalent to the former
    // second `asTrimmedString(agentConfig?.name)`.
    const {
      finalUsageData,
      agentName,
      persistedMetadata,
      otherPersistedMessageMetadata,
    } = prepareStreamEndPersistInputs({
      totalUsage,
      agentConfig,
      messageMetadata: payload.messageMetadata,
    });
    const { finalMetadata } = resolveStreamEndFinalMetadata({
      persistedMetadata,
      toolCalls,
      messages: selectAllMsgs(getState() as any, dialogId) as any,
      finalContent: finalVisibleContent,
    });

    // Same owner authority as prepareAndPersistMessage: dialogConfig.userId
    // → dialog key (dialog-local-*) → logged-in account → "local".
    // Logged-out local dialogs must stamp userId=local so writeAction and
    // the shared device-local replication guard keep records on-device.
    const state = getState() as any;
    const dialogConfig = selectDbRecordById(state, dialogKey) as
      | DialogConfig
      | null
      | undefined;
    const dialogConfigUserId = (dialogConfig as { userId?: unknown } | null)
      ?.userId;
    const currentAccountUserId =
      (selectIdentityUserId(state) as string | null | undefined) ?? null;
    const userId = resolveMessageOwner({
      dialogConfigUserId:
        typeof dialogConfigUserId === "string" ? dialogConfigUserId : null,
      dialogKey,
      currentAccountUserId,
    });

    const finalMessage: Message = assembleFinalAssistantMessage({
      messageId,
      msgKey,
      finalVisibleContent,
      thinkContent,
      agentConfig,
      finalUsageData,
      toolCalls,
      finishReason,
      otherPersistedMessageMetadata,
      finalMetadata,
      agentName,
      // Authoritative owner last so metadata cannot overwrite it.
      userId,
    });

    const { controller, ...messageToWrite } = finalMessage;

    // Terminal assistant write must settle before this thunk fulfills.
    // Await + unwrap so rejected write takes the standard rejected path
    // (save-failure content / isStreaming:false) instead of a false fulfilled.
    await dispatch(
      write({
        data: { ...messageToWrite, type: DataType.MSG },
        customKey: msgKey,
        userId,
      })
    ).unwrap();

    // Wave18: post-write dispatch policy (Redux-free pure decision).
    const {
      billingMode,
      updateTitle,
      updateSummary,
      summaryForce,
      summaryReason,
      addRefs,
    } = resolveStreamEndPostWritePolicy({
      hasReportedUsage,
      billingFailed,
      skipBilling,
      agentProvider: agentConfig?.provider,
      titleEligible,
      textContent,
      toolCalls,
    });

    // Wave21: billing dispatch extracted to messageStreamEndBillingDispatch.
    // Best-effort: the terminal assistant write already settled above.
    // A token-accounting failure must not reject the whole thunk and stamp
    // "[Failed to save message]" — the message IS saved.
    await dispatchStreamEndBilling({
      dispatch,
      updateTokensAction: updateTokens as any,
      billingMode,
      billingUsageRecords,
      billedUsage,
      billedEstimatedUsage,
      dialogId,
      dialogKey,
      agentConfig,
    });

    if (updateTitle) {
      dispatch((updateDialogTitle as any)({ dialogKey, agentConfig }));
    }

    if (updateSummary) {
      const messagesForSummary = [
        ...selectAllMsgs(getState() as any, dialogId),
        finalMessage,
      ];

      // 后台触发摘要更新（fire-and-forget，不阻塞主流程）。
      // 真实遥测随行：本轮最后一次 provider 调用的真实占用比例——
      // 压缩触发只认它，缺失时决策层落估算兜底。
      updateDialogSummaryAction(
        {
          dialogKey,
          preFetchedMessages: messagesForSummary,
          force: summaryForce,
          reason: summaryReason,
          // 传原始 token 数而非比例：换算由决策侧用它自己解析的
          // contextWindow 完成，保证分子分母同源（W5 窗口错配）。
          lastRealInputTokens:
            lastInputTokensFromRecords(billingUsageRecords),
        },
        { dispatch, getState, extra, signal }
      )
        .catch(err => console.error("Summary update failed:", err));

      if (addRefs) {
        // 提取并保存引用 keys (Assistant)
        dispatch(addReferenceKeysAction({
          content: finalVisibleContent,
          dialogKey
        })).catch((err: unknown) => console.error("Failed to add assistant refs:", err));
      }
    }

    // Fire-and-forget: capture is now a server round-trip, and a
    // best-effort memory write must not add latency to turn completion.
    // Mirrors the summary update above.
    // `state` is a synchronous snapshot taken here, not read later inside
    // the promise, so a message the user sends while this is in flight
    // cannot shift which turn gets captured. Keep it that way — passing a
    // getter instead would reintroduce that race.
    captureUnderstandingFromCompletedUiTurn({
      state: getState() as any,
      signal,
      agentKey: agentConfig?.dbKey,
      dialogId,
      dialogKey,
      spaceId: payload.spaceId,
      assistantText: textContent,
      toolCalls,
    }).then(result => {
      if (result.status === "failed" || (result.status === "native" &&
          (result.capture === "failed" || result.formation === "failed" || result.formation === "deferred"))) {
        console.warn("Understanding memory capture incomplete:", result);
      }
    }).catch((err: unknown) =>
      console.error("Understanding memory capture failed:", err)
    );

    return {
      id: messageId,
      dbKey: msgKey,
      role: "assistant" as const,
      content: finalMessage.content,
      thinkContent: finalMessage.thinkContent,
      usage: finalMessage.usage,
      agentKey: finalMessage.agentKey,
      cybotKey: finalMessage.cybotKey,
      tool_calls: (finalMessage as any).tool_calls,
      dialogId,
      agentName: finalMessage.agentName,
    };
  },
  applyToBoundStore,
);

export const deleteMessage = messageOperation("deleteMessage",
  async (dbKey: string, { dispatch, getState }) => {
    const state = getState() as any;
    const { dialogId, entities } = selectMessageDeleteScope(state, dbKey);

    // 找到被删除的这条 message
    const msg = Object.values(entities).find((m) => m?.dbKey === dbKey);
    // Wave15: cascade plan (tool → orphan assistant stub) is Redux-free core.
    const { id: msgId, extraRemoveId, extraRemoveDbKey } =
      planDeleteMessageCascade(msg, entities);

    // 先删当前这条
    await dispatch(remove(dbKey));

    // 再删 parent stub（如果需要）
    if (extraRemoveDbKey) {
      await dispatch(remove(extraRemoveDbKey));
    }

    return { id: msgId, extraRemoveId, dialogId };
  },
  applyToBoundStore,
);

export const editUserMessageAndReplay = messageOperation("editUserMessageAndReplay",
  async (
    args: {
      dialogKey?: string;
      messageId: string;
      originalContent: Message["content"];
      nextText: string;
      runtimeOptions?: any;
      targetAgentKey?: string;
      quickChatPerfStartedAt?: number;
    },
    thunkApi
  ) => {
    const { dispatch, getState, rejectWithValue } = thunkApi;

    try {
      const state = getState() as any;
      const dialogKey = args.dialogKey ?? selectCurrentDialogKey(state);
      if (!dialogKey) {
        throw new Error("editUserMessageAndReplay: dialogKey is required.");
      }

      const dialogConfig = selectDbRecordById(state, dialogKey) as DialogConfig | null;
      if (!dialogConfig) {
        throw new Error("editUserMessageAndReplay: dialog config is missing.");
      }

      const dialogId = dialogConfig.id ?? extractCustomId(dialogKey);
      const messages = selectAllMsgs(state, dialogId);
      const plan = planEditUserMessageAndReplay({
        messages,
        messageId: args.messageId,
        originalContent: args.originalContent,
        nextText: args.nextText,
      });
      if (!plan.ok) {
        throw new Error(plan.message);
      }

      const { targetMessage, nextContent, trailingMessages } = plan;

      dispatch(
        updateToolMessage({
          id: targetMessage.id,
          dialogId,
          changes: {
            content: nextContent,
          },
        })
      );

      if (trailingMessages.length > 0) {
        dispatch(
          removeMessagesByIdsOperation({
            dialogId,
            ids: trailingMessages.map((message) => message.id),
          })
        );
      }

      await dispatch(
        patch({
          dbKey: targetMessage.dbKey,
          changes: {
            content: nextContent,
          },
        })
      ).unwrap();

      await dispatch(
        patch({
          dbKey: dialogKey,
          changes: {
            summary: null,
            summarizedBeforeId: null,
          },
        })
      ).unwrap();

      await Promise.all(
        trailingMessages.map((m) =>
          m?.dbKey ? dispatch(remove(m.dbKey)).unwrap() : Promise.resolve(),
        ),
      );

      const { agentKeyToUse, agentConfigToUse, effectiveRuntimeOptions } =
        resolveHandleSendMessageContext({
          dialogConfig,
          targetAgentKey: args.targetAgentKey,
          runtimeOptions: args.runtimeOptions,
        });

      if (agentKeyToUse) {
        const { streamAgentChatTurn } = await import("ai/agent/agentSlice");
        await dispatch(
          streamAgentChatTurn({
            agentKey: agentKeyToUse,
            ...(agentConfigToUse ? { agentConfig: agentConfigToUse } : {}),
            userInput: nextContent,
            dialogKey,
            parentMessageId: undefined,
            runtimeOptions: effectiveRuntimeOptions,
            quickChatPerfStartedAt: args.quickChatPerfStartedAt,
          })
        ).unwrap();
      }

      return {
        editedMessageId: targetMessage.id,
        removedMessageIds: trailingMessages.map((message) => message.id),
      };
    } catch (error) {
      return rejectWithValue(toErrorMessage(error));
    }
  },
  applyToBoundStore,
);

// Keep internal composition bound to these implementations even where a
// consumer replaces the public operation (e.g. a test or a runtime adapter).
export const addUserMessage = addUserMessageOperation;
export const setMessages = setMessagesOperation;
export const removeMessagesByIds = removeMessagesByIdsOperation;
export const prepareAndPersistMessage = prepareAndPersistMessageOperation;
export const admitPendingUserMessages = admitPendingUserMessagesOperation;

const lifecycleHandlers: Record<string, (owner: MessageStore, action: { type: string }) => void> = Object.create(null);
function onMessageAction<A extends { type: string }>(
  creator: { type: string; match: (action: unknown) => action is A },
  run: (owner: MessageStore, action: A) => void,
) {
  lifecycleHandlers[creator.type] = (owner, action) => {
    if (creator.match(action)) run(owner, action);
  };
}

export function applyMessageAction(owner: MessageStore, action: { type: string }) {
  const handle = lifecycleHandlers[action.type];
  if (handle) owner.batch(() => handle(owner, action));
}

onMessageAction(initMsgs.pending, (owner, action) => {
    const { dialogId } = action.meta.arg;
    owner.touch(dialogId);

    // Preserve cached and optimistic rows until fulfilled chooses a write mode.
    owner.session.setActiveMessageDialogId(dialogId);
    owner.session.patchMessageSession(dialogId, {
      firstStreamProcessed: false,
      isLoadingInitial: true,
      isLoadingOlder: false,
      currentLoadOlderRequestId: undefined,
      initialHistoryRead: { status: "pending" },
      lastStreamTimestamp: 0,
      currentInitMsgsRequestId: action.meta.requestId,
    });
});

onMessageAction(initMsgs.fulfilled, (owner, action) => {
    const dialogId = action.meta.arg.dialogId;
    owner.touch(dialogId);
    const session = owner.session.getMessageSession(dialogId);
    if (session.currentInitMsgsRequestId !== action.meta.requestId) {
      return;
    }

    // Ownership is intentionally kept (never cleared on settle): this
    // init's own late background writes stay allowed (strict equality
    // in backgroundAllowed), while the next init's pending overwrites
    // it and therefore keeps every older init blocked for good.
    owner.session.patchMessageSession(dialogId, {
      isLoadingInitial: false,
    });
    // The early cache view was already published. Do not overwrite it or
    // a reconciliation that finished before the thunk's fulfilled action.
    if (!session.isLoadingInitial) {
      owner.evictColdBucketsIfNeeded(dialogId);
      return;
    }
    const historyRead = session.initialHistoryRead;
    if (historyRead?.status === "settled" && !historyRead.authoritativeOk) {
      owner.upsert(dialogId, action.payload, "add");
      owner.evictColdBucketsIfNeeded(dialogId);
      return;
    }
    // Write mode policy: messageInitMsgsPolicy (Wave16). Streaming /
    // isNew → upsert so DB snapshot cannot wipe a live reply ("从0").
    // Wave17: a finished server-owned transient awaiting its canonical row
    // is also protected — a lagging snapshot must upsert, not replace
    // (2026-10-03 flicker/disappear: transient wiped before canonical row).
    const hasLocalStreaming =
      owner.session.getHasStreamingMessage(dialogId) ||
      owner.getDialogMessagesSnapshot(dialogId).some(
        (message) => message?.isStreaming
      );
    const hasProtectedTransient =
      owner.session.getCanonicalHandoffTransientId(dialogId) !== null;
    const writeMode = resolveInitMsgsFulfilledWriteMode({
      isNew: action.meta.arg.isNew,
      hasLocalStreaming,
      hasProtectedTransient,
    });
    if (writeMode === "upsert" || (action.meta.arg.limit ?? 0) > 0) {
      owner.upsert(dialogId, action.payload);
    } else {
      owner.upsert(dialogId, action.payload, "replace");
    }
    owner.evictColdBucketsIfNeeded(dialogId);
});

onMessageAction(initMsgs.rejected, (owner, action) => {
    const dialogId = action.meta.arg.dialogId;
    owner.touch(dialogId);
    const session = owner.session.getMessageSession(dialogId);
    if (session.currentInitMsgsRequestId !== action.meta.requestId) {
      return;
    }

    if (action.meta?.aborted) {
      owner.session.patchMessageSession(dialogId, {
        isLoadingInitial: false,
        initialHistoryRead: undefined,
      });
      return;
    }

    // Same as fulfilled: the owner id stays recorded so a late
    // background callback from this init can never re-open behind a
    // newer init.
    owner.session.patchMessageSession(dialogId, {
      isLoadingInitial: false,
      initialHistoryRead: undefined,
      error: new Error(formatChatError(action.error, "暂时无法加载消息，请重试")),
    });
    console.warn(`${action.type} failed:`, action.error);
});

onMessageAction(loadOlderMessages.pending, (owner, action) => {
    const dialogId = action.meta.arg.dialogId;
    owner.touch(dialogId);
    owner.session.patchMessageSession(dialogId, {
      isLoadingOlder: true,
      olderLoadError: null,
      currentLoadOlderRequestId: action.meta.requestId,
    });
});

onMessageAction(loadOlderMessages.fulfilled, (owner, action) => {
    const dialogId = action.meta.arg.dialogId;
    owner.touch(dialogId);
    const session = owner.session.getMessageSession(dialogId);
    if (session.currentLoadOlderRequestId !== action.meta.requestId) {
      return;
    }

    const result = action.payload;
    const { messages, limit } = result;
    owner.session.patchMessageSession(dialogId, {
      isLoadingOlder: false,
      currentLoadOlderRequestId: undefined,
      ...(result.authoritativeOk && result.authoritativeMessages.length < limit
        ? { hasMoreOlder: false } : {}),
      olderLoadError: result.authoritativeOk ? null : historyReadError(result, "暂时无法加载更早的消息，请重试"),
    });

    if (result.authoritativeOk && messages.length > 0) {
      owner.upsert(dialogId, messages);
    }
});

onMessageAction(loadOlderMessages.rejected, (owner, action) => {
    const dialogId = action.meta.arg.dialogId;
    owner.touch(dialogId);
    const session = owner.session.getMessageSession(dialogId);
    if (session.currentLoadOlderRequestId !== action.meta.requestId) {
      return;
    }

    if (action.meta?.aborted) {
      owner.session.patchMessageSession(dialogId, {
        isLoadingOlder: false,
        currentLoadOlderRequestId: undefined,
      });
      return;
    }

    owner.session.patchMessageSession(dialogId, {
      isLoadingOlder: false,
      currentLoadOlderRequestId: undefined,
      olderLoadError: new Error(formatChatError(action.error, "暂时无法加载更早的消息，请重试")),
    });
    console.warn(`${action.type} failed:`, action.error);
});

onMessageAction(messageStreamEnd.fulfilled, (owner, action) => {
    const payload = action.payload as Message & { dialogId: string };
    const dialogId = payload.dialogId;
  owner.touch(dialogId);
    const existing = owner.getMessageById(dialogId, payload.id);
    owner.upsert(dialogId, [{
      ...(existing ?? {}),
      ...payload,
      role: payload.role ?? existing?.role ?? "assistant",
      dbKey: payload.dbKey ?? existing?.dbKey ?? action.meta.arg.msgKey,
      isStreaming: false,
      imageGenerationState: undefined,
    } as Message]);
    if (!action.meta.arg.billingFailed && !action.meta.arg.skipBilling &&
        !action.meta.arg.messageMetadata?.errorMeta && !isLegacyAssistantError(payload.content)) {
      recordTurnProgress(owner, dialogId);
    }
    // Wave11: stream ended cleanly; clear the streaming index.
    owner.session.setStreamingMessageId(payload.dialogId, null);
    owner.evictColdBucketsIfNeeded(payload.dialogId);
});

onMessageAction(messageStreamEnd.rejected, (owner, action) => {
    const arg = action.meta?.arg as MessageStreamEndPayload | undefined;
    const messageId = arg?.messageId;
    const dialogId = arg?.dialogId;

    console.error("messageStreamEnd failed:", action.error);
    if (messageId && dialogId) {
      owner.touch(dialogId);
      owner.update(dialogId, [{
        id: messageId,
        changes: {
          isStreaming: false,
          imageGenerationState: undefined,
          content: appendSaveFailureToContent(
            owner.getMessageById(dialogId, messageId)?.content
          ),
        },
      }]);
    }
    // Wave11: stream ended on error; clear the streaming index for this dialog.
    if (dialogId) {
      owner.session.setStreamingMessageId(dialogId, null);
    }
});

onMessageAction(deleteMessage.fulfilled, (owner, action) => {
    const { id, extraRemoveId, dialogId } = action.payload as {
      id?: string;
      extraRemoveId?: string;
      dialogId?: string;
    };
    owner.remove(owner.resolveDialogId(dialogId), [id, extraRemoveId].filter((id): id is string => !!id));
});
