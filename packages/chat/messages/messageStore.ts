import { extractCustomId } from "core/prefix";
import { planColdMessageBucketEviction, touchDialogBucketLru, type MessageBucketLike } from "./messageBucketLru";
import { createMessageSessionStore, GLOBAL_MESSAGE_DIALOG_ID } from "./messageSessionCore";
import { applyMessageStreamingUpsert } from "./messageStreamApply";
import { normalizeHistoricalReasoningMessage } from "./normalizeHistoricalReasoning";
import type { Message } from "./types";

// Keep the existing Message[] consumer contract; snapshots themselves never mutate.
export const EMPTY_MESSAGES = Object.freeze([]) as unknown as Message[];
export const lastAssistantMessage = (messages: readonly Message[]) => {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "assistant") return messages[i];
  }
};

export type MessageStore = ReturnType<typeof createMessageStore>;
type Bucket = MessageBucketLike & { snapshot: Message[] };
const emptyEntities = Object.freeze(Object.create(null)) as Record<string, Message | undefined>;
const emptyMsgs = Object.freeze({ ids: Object.freeze([]) as unknown as string[], entities: emptyEntities });
const emptyBucket: Bucket = { msgs: emptyMsgs, snapshot: EMPTY_MESSAGES };

export function createMessageStore(session = createMessageSessionStore()) {
  const dialogStateById: Record<string, Bucket> = Object.create(null);
  let lruOrder: string[] = [];
  const dialogListeners = new Map<string, Set<() => void>>();
  const pending = new Map<string, Message[]>();
  let depth = 0;
  let serverSnapshots: Map<string, Message[]> | undefined;

  const getDialogMessagesSnapshot = (id: string) => dialogStateById[id]?.snapshot ?? EMPTY_MESSAGES;
  const getServerSnapshot = (id: string) => serverSnapshots?.get(id) ?? EMPTY_MESSAGES;
  function sealServerSnapshot() {
    serverSnapshots ??= new Map(Object.entries(dialogStateById).map(([id, bucket]) => [id, bucket.snapshot]));
  }

  function subscribeDialog(id: string, listener: () => void) {
    const listeners = dialogListeners.get(id) ?? new Set();
    dialogListeners.set(id, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) dialogListeners.delete(id);
    };
  }
  function batch<T>(run: () => T): T {
    depth++;
    try { return session.batch(run); } finally {
      if (--depth === 0) {
        const changed = [...pending];
        pending.clear();
        for (const [id, previous] of changed) {
          if (getDialogMessagesSnapshot(id) === previous) continue;
          for (const listener of [...(dialogListeners.get(id) ?? [])]) listener();
        }
      }
    }
  }

  const resolveDialogId = (id?: string | null, key?: string | null) =>
    id ?? (key ? extractCustomId(key) : null) ?? session.getActiveMessageDialogId() ?? GLOBAL_MESSAGE_DIALOG_ID;
  const getBucket = (id: string) => dialogStateById[id] ?? emptyBucket;
  const getMessageById = (id: string, messageId: string) => getBucket(id).msgs.entities[messageId];
  const findDialog = (predicate: (bucket: Bucket) => boolean) =>
    Object.keys(dialogStateById).find(id => predicate(dialogStateById[id]));

  function touch(id: string) {
    dialogStateById[id] ??= emptyBucket;
    lruOrder = touchDialogBucketLru(lruOrder, id, dialogStateById);
  }

  function edit(id: string, apply: (entities: Bucket["msgs"]["entities"]) => void, replace = false) {
    batch(() => {
      touch(id);
      const previous = getBucket(id);
      const entities: Bucket["msgs"]["entities"] = Object.assign(Object.create(null), replace ? undefined : previous.msgs.entities);
      apply(entities);
      const keys = Object.keys(entities);
      const previousIds = previous.msgs.ids;
      const sameIds = keys.length === previousIds.length && previousIds.every(key => key in entities);
      if (sameIds && previousIds.every(key => entities[key] === previous.msgs.entities[key])) return;
      const ids = sameIds ? previousIds : keys.sort((a, b) => a.localeCompare(b));
      const snapshot = ids.length ? Object.freeze(ids.map(key => entities[key]!)) as unknown as Message[] : EMPTY_MESSAGES;
      if (!pending.has(id)) pending.set(id, previous.snapshot);
      dialogStateById[id] = { msgs: { ids, entities }, snapshot };
    });
  }
  function upsert(id: string, messages: readonly Message[], mode: "merge" | "add" | "replace" = "merge") {
    edit(id, entities => {
      for (const raw of messages) {
        const message = normalizeHistoricalReasoningMessage(raw);
        const prior = entities[message.id];
        if (!prior) { entities[message.id] = message; continue; }
        if (mode === "merge" && Object.entries(message).some(([key, value]) => !Object.is(prior[key as keyof Message], value))) {
          entities[message.id] = { ...prior, ...message };
        }
      }
    }, mode === "replace");
  }
  function update(id: string, updates: readonly { id: string; changes: Partial<Message> }[]) {
    edit(id, entities => {
      for (const { id: messageId, changes } of updates) {
        const prior = entities[messageId];
        if (!prior || !Object.entries(changes).some(([key, value]) => !Object.is(prior[key as keyof Message], value))) continue;
        const updated = { ...prior, ...changes };
        if (updated.id !== messageId) delete entities[messageId];
        entities[updated.id] = updated;
      }
    });
  }
  const remove = (id: string, ids: readonly string[]) => edit(id, entities => {
    for (const key of ids) delete entities[key];
  });

  function applyMessageStreaming(id: string, message: Partial<Message> & { id: string }) {
    batch(() => {
      upsert(id, [applyMessageStreamingUpsert(getMessageById(id, message.id), message)]);
      session.patchMessageSession(id, {
        streamingMessageId: message.id, firstStreamProcessed: true, lastStreamTimestamp: Date.now(),
      });
    });
  }

  function deleteBucket(id: string) {
    if (!pending.has(id)) pending.set(id, getDialogMessagesSnapshot(id));
    delete dialogStateById[id];
    lruOrder = lruOrder.filter(key => key !== id);
    session.deleteMessageSession(id);
  }
  function reset(id?: string) {
    batch(() => {
      if (id !== undefined) deleteBucket(id);
      else {
        for (const key of Object.keys(dialogStateById)) deleteBucket(key);
        session.resetAllMessageSessions();
      }
    });
  }

  function evictColdBucketsIfNeeded(protectedDialogId?: string | null) {
    const ids = planColdMessageBucketEviction({
      dialogStateById,
      lruOrder,
      activeDialogId: session.getActiveMessageDialogId(),
      protectedDialogIds: [protectedDialogId],
      isDialogProtected(id) {
        const state = session.getMessageSession(id);
        return !!state.streamingMessageId || session.getCanonicalHandoffTransientId(id) !== null ||
          state.isLoadingInitial || state.isLoadingOlder;
      },
    });
    batch(() => { for (const id of ids) deleteBucket(id); });
  }

  return {
    session, batch, subscribeDialog, getDialogMessagesSnapshot, getServerSnapshot, sealServerSnapshot,
    resolveDialogId, getBucket, getMessageById, touch, upsert, update, remove, reset,
    getLruOrder: () => [...lruOrder],
    getDialogIds: () => Object.keys(dialogStateById),
    findDialogIdByMessageId: (id: string) => findDialog(bucket => id in bucket.msgs.entities),
    findDialogIdByMessageDbKey: (key: string) => findDialog(bucket =>
      Object.values(bucket.msgs.entities).some(message => message?.dbKey === key)),
    applyMessageStreaming, evictColdBucketsIfNeeded,
  };
}
