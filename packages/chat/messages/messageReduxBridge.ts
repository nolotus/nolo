import type { MessageStore } from "./messageStore";
import { bindMessageStoreState } from "./storeMessage";

// Bind every new root before Redux subscribers can read it.
export function withMessageStoreState<S, A, P>(
  reducer: (state: S | P | undefined, action: A) => S,
  owner: MessageStore,
): (state: S | P | undefined, action: A) => S {
  return (state, action) => {
    const next = reducer(state, action);
    if (next && typeof next === "object") bindMessageStoreState(next, owner);
    return next;
  };
}
