import { createContext, useContext, useMemo, useSyncExternalStore } from "react";
import { useOptionalReduxStore } from "app/reduxContext";
import type { DbEntityStore } from "./dbEntityStore";

const owners = new WeakMap<object, DbEntityStore>();
export const DbEntityStoreContext = createContext<DbEntityStore | null>(null);

export function getDbEntityStore(key: unknown) {
  return key != null && (typeof key === "object" || typeof key === "function") ? owners.get(key) : undefined;
}

export function bindDbEntityStoreState(state: object, owner: DbEntityStore) {
  owners.set(state, owner);
}

export function bindStoreDbEntity(store: { getState: () => object }, owner: DbEntityStore) {
  owners.set(store, owner);
  owners.set(store.getState, owner);
  bindDbEntityStoreState(store.getState(), owner);
}

export function useDbEntityStore() {
  const owner = useContext(DbEntityStoreContext);
  const store = useOptionalReduxStore();
  return owner ?? getDbEntityStore(store);
}

const noopSubscribe = () => () => {};
const readMissing = () => undefined;
const EMPTY_ENTITIES: Record<string, any> = Object.freeze({});
const readEmpty = () => EMPTY_ENTITIES;

export function useDbEntity(dbKey?: string | null) {
  const owner = useDbEntityStore();
  const { subscribe, read } = useMemo(() => ({
    subscribe: owner && dbKey ? (listener: () => void) => owner.subscribeKey(dbKey, listener) : noopSubscribe,
    read: owner && dbKey ? () => owner.getById(dbKey) : readMissing,
  }), [owner, dbKey]);
  return useSyncExternalStore(subscribe, read, read);
}

export function useDbEntities() {
  const owner = useDbEntityStore();
  const read = owner?.getEntities ?? readEmpty;
  return useSyncExternalStore(owner?.subscribe ?? noopSubscribe, read, read);
}
