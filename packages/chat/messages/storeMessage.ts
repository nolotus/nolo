import { createContext, useContext, useMemo, useSyncExternalStore } from "react";
import { useOptionalReduxStore } from "app-contracts/reduxContext";
import { EMPTY_MESSAGES, lastAssistantMessage, type MessageStore } from "./messageStore";
import { inferMessageDialogIdFromDbKey } from "./messageDialogIdentity";
import type { Message } from "./types";

const owners = new WeakMap<object, MessageStore>();
export const MessageStoreContext = createContext<MessageStore | null>(null);

export function getMessageStore(key: unknown) {
  return key != null && (typeof key === "object" || typeof key === "function") ? owners.get(key) : undefined;
}

export function bindMessageStoreState(state: object, owner: MessageStore) {
  owners.set(state, owner);
}

export function bindStoreMessage(store: { getState: () => object }, owner: MessageStore) {
  owners.set(store, owner);
  owners.set(store.getState, owner);
  bindMessageStoreState(store.getState(), owner);
}

export function useMessageStore() {
  const owner = useContext(MessageStoreContext);
  const store = useOptionalReduxStore();
  return owner ?? getMessageStore(store);
}

const noopSubscribe = () => () => {};
function useDialogRead<T>(
  dialogId: string | null | undefined,
  read: (owner: MessageStore, id: string) => T,
  readServer: (messages: Message[]) => T,
  empty: T,
) {
  const owner = useMessageStore();
  const reads = useMemo(() => {
    // Only unscoped legacy readers need to follow changes to the active dialog.
    const resolve = () => dialogId === null ? null : owner?.resolveDialogId(dialogId);
    return {
      subscribe: !owner || dialogId === null ? noopSubscribe : (listener: () => void) => {
        let id = resolve();
        let unsubscribe = id ? owner.subscribeDialog(id, listener) : noopSubscribe();
        const unsubscribeActive = dialogId !== undefined ? noopSubscribe() : owner.session.subscribe(() => {
          const next = resolve();
          if (id === next) return;
          unsubscribe();
          id = next;
          unsubscribe = id ? owner.subscribeDialog(id, listener) : noopSubscribe();
          listener();
        });
        return () => { unsubscribe(); unsubscribeActive(); };
      },
      getSnapshot: () => {
        const id = resolve();
        return owner && id ? read(owner, id) : empty;
      },
      getServerSnapshot: () => {
        const id = resolve();
        return owner && id ? readServer(owner.getServerSnapshot(id)) : empty;
      },
    };
  }, [dialogId, owner, read, readServer, empty]);
  return useSyncExternalStore(reads.subscribe, reads.getSnapshot, reads.getServerSnapshot);
}

const readMessages = (owner: MessageStore, id: string) => owner.getDialogMessagesSnapshot(id);
const identity = (messages: Message[]) => messages;
export const useDialogMessages = (dialogId?: string | null) => useDialogRead(dialogId, readMessages, identity, EMPTY_MESSAGES);

export function useDialogMessageById(dialogId: string | null | undefined, messageId?: string | null) {
  const { read, readServer } = useMemo(() => ({
    read: (owner: MessageStore, id: string) => messageId == null ? undefined : owner.getMessageById(id, messageId),
    readServer: (messages: Message[]) => messages.find(message => message.id === messageId),
  }), [messageId]);
  return useDialogRead(messageId == null ? null : dialogId, read, readServer, undefined);
}
const readLastAssistant = (owner: MessageStore, id: string) => lastAssistantMessage(readMessages(owner, id));
export const useLastAssistantMessage = (dialogId?: string | null) => useDialogRead(dialogId, readLastAssistant, lastAssistantMessage, undefined);
const lastAssistantId = (messages: Message[]) => lastAssistantMessage(messages)?.id;
const readLastAssistantId = (owner: MessageStore, id: string) => lastAssistantId(readMessages(owner, id));
export const useLastAssistantMessageId = (dialogId?: string | null) => useDialogRead(dialogId, readLastAssistantId, lastAssistantId, undefined);

// Read-only compatibility for old callers with a plain, unbound state fixture.
export function selectAllMsgs(state: unknown, dialogId?: string | null): Message[] {
  const owner = getMessageStore(state);
  return owner?.getDialogMessagesSnapshot(owner.resolveDialogId(dialogId)) ?? EMPTY_MESSAGES;
}

// Preserve the existing (state, messageId, dialogId?) argument order.
export function selectMsgById(state: unknown, messageId: string, dialogId?: string | null) {
  const owner = getMessageStore(state);
  return owner?.getMessageById(owner.resolveDialogId(dialogId), messageId);
}
export const selectLastAssistantMessage = (state: unknown, dialogId?: string | null) =>
  lastAssistantMessage(selectAllMsgs(state, dialogId));
export function selectMessageDeleteScope(state: unknown, dbKey: string) {
  const owner = getMessageStore(state);
  const dialogId = owner?.findDialogIdByMessageDbKey(dbKey) ?? inferMessageDialogIdFromDbKey(dbKey);
  const entities = dialogId ? owner?.getBucket(dialogId).msgs.entities : undefined;
  return { dialogId, entities: entities ?? {} };
}
