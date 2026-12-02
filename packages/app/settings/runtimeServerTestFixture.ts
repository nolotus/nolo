import { bindStoreRuntimeServer, getRuntimeServerStore } from "./storeRuntimeServer";
import type { RuntimeServerSnapshot } from "./runtimeServerStore";

/** Attach a real runtime owner to a focused test's Redux/thunk host. */
export function withTestRuntimeServer<S extends { getState: () => object; subscribe: (listener: () => void) => () => void }>(store: S, initial?: Partial<RuntimeServerSnapshot>): S {
  bindStoreRuntimeServer(store, initial);
  return store;
}

/** Give standalone selector tests a state key without a Redux settings slice. */
export function runtimeState<T extends object>(state: T, initial?: Partial<RuntimeServerSnapshot>): T {
  withTestRuntimeServer({ getState: () => state, subscribe: () => () => {} }, initial);
  return state;
}

export function testRuntimeOwner(store: object) {
  return getRuntimeServerStore(store)!;
}
