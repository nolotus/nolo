import type { DbEntityStore } from "./dbEntityStore";
import { applyDbCacheAction } from "./dbSlice";
import { bindDbEntityStoreState, bindStoreDbEntity } from "./storeDbEntity";

export function createDbReduxBridge(owner: DbEntityStore) {
  let observed = owner.getSnapshot();

  return {
    withState<S extends object, A>(reducer: (state: S | undefined, action: A) => S) {
      return (state: S | undefined, action: A): S => {
        // React-Redux re-runs legacy selectors only when the root changes.
        // Advance the empty shell on DB changes, never store entities in it.
        const snapshot = owner.getSnapshot();
        const next = reducer(snapshot === observed ? state : undefined, action);
        observed = snapshot;
        bindDbEntityStoreState(next, owner);
        Object.freeze(next);
        return next;
      };
    },
    middleware: () => (next: (action: unknown) => unknown) => (action: unknown) => owner.batch(() => {
      applyDbCacheAction(owner, action);
      return next(action);
    }),
    bind(store: { getState: () => object; dispatch: (action: { type: string }) => unknown }) {
      bindStoreDbEntity(store, owner);
      owner.subscribe(() => {
        // Direct owner writes still wake legacy selectors. Dispatched writes
        // already refreshed the shell before the batch notified listeners.
        if (observed !== owner.getSnapshot()) store.dispatch({ type: "db/projectEntitySnapshot" });
      });
    },
  };
}
