// Test composition for harnesses that own a minimal Redux root rather than createAppStore.
import { combineReducers, configureStore } from "@reduxjs/toolkit";
import { withMessageStoreState } from "./messageReduxBridge";
import { createMessageStore, type MessageStore } from "./messageStore";
import { legacyMessageSession } from "./messageSessionCore";
import { bindStoreMessage, bindMessageStoreState } from "./storeMessage";
import { applyMessageAction } from "./messageSlice";
import type { UnknownAction } from "@reduxjs/toolkit";
import type { MessageBucketLike } from "./messageBucketLru";

type TestStoreOptions = Omit<Parameters<typeof configureStore<any>>[0], "middleware" | "reducer"> & {
  reducer?: Parameters<typeof configureStore<any>>[0]["reducer"];
  middleware?: (getDefault: (options?: any) => ReturnType<NonNullable<Parameters<typeof configureStore<any>>[0]["middleware"]>>) => any;
};

export function configureMessageTestStore(options: TestStoreOptions, owner = createMessageStore()) {
  const reducer = typeof options.reducer === "function" ? options.reducer : options.reducer ? combineReducers(options.reducer) : (state = {}) => state;
  const { message, ...preload } = options.preloadedState ?? {};
  seed(owner, message);
  const store = configureStore({
    ...options,
    ...(options.preloadedState && { preloadedState: preload }),
    reducer: withMessageStoreState(reducer, owner),
    middleware: (defaults: any) => (options.middleware?.(defaults) ?? defaults()),
  });
  bindStoreMessage(store, owner);
  return store as any;
}

function seed(owner: MessageStore, state?: { dialogStateById?: Record<string, MessageBucketLike>; lruOrder?: string[] }) {
  const buckets = state?.dialogStateById ?? {};
  for (const id of new Set([...Object.keys(buckets).filter(key => !state?.lruOrder?.includes(key)), ...state?.lruOrder ?? []])) {
    const bucket = buckets[id];
    if (!bucket) continue;
    owner.upsert(id, bucket.msgs.ids.flatMap(key => bucket.msgs.entities[key] ? [bucket.msgs.entities[key]!] : []));
  }
}

// Older action replay tests inspect this shape directly. Synthesize it for the
// assertions only; the production reducer never stores it.
export function replayMessageAction(state: any, action: UnknownAction | ((dispatch: any, getState: () => any) => unknown)) {
  const owner = createMessageStore(legacyMessageSession);
  seed(owner, state);
  const root = {};
  bindMessageStoreState(root, owner);
  if (typeof action === "function") action(() => undefined, () => root);
  else applyMessageAction(owner, action);
  const ids = owner.getDialogIds();
  const global = "__global__";
  return {
    dialogStateById: Object.fromEntries([...new Set([global, ...ids])].map(id => [id, owner.getBucket(id)])),
    lruOrder: owner.getLruOrder(),
  };
}

export function bindTestMessages<State extends object>(state: State, dialogId: string, messages: any[]): State {
  const owner = createMessageStore();
  owner.upsert(dialogId, messages);
  bindMessageStoreState(state, owner);
  return state;
}
