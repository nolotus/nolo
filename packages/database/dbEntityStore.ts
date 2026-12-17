export type DbEntitySnapshot = { ids: string[]; entities: Record<string, any> };
type Listener = () => void;

// Preserve the adapter's immutable JSON record snapshots without introducing a
// Redux dependency. Non-record values (e.g. Date) are kept as-is.
const SHOULD_FREEZE_ENTITIES =
  typeof process === "undefined" || process.env?.NODE_ENV !== "production";

function freezeRecord(value: unknown): void {
  if (!SHOULD_FREEZE_ENTITIES || !value || typeof value !== "object" || Object.isFrozen(value)) return;
  const proto = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) return;
  Object.freeze(value);
  for (const child of Object.values(value)) freezeRecord(child);
}

export function createDbEntityStore(initial?: Partial<DbEntitySnapshot>) {
  function prepare(input?: Partial<DbEntitySnapshot>): DbEntitySnapshot {
    const result = { ids: [...(input?.ids ?? [])], entities: { ...input?.entities } };
    freezeRecord(result);
    return result;
  }
  let snapshot = prepare(initial);
  const listeners = new Set<Listener>();
  const keyListeners = new Map<string, Set<Listener>>();
  // Redux batches around the reducer so cache listeners see the committed root.
  let batchKeys: Set<string> | undefined;

  function notify(previous: DbEntitySnapshot, keys: Iterable<string>) {
    const current = snapshot;
    for (const listener of [...listeners]) listener();
    for (const key of keys) {
      if (!Object.is(previous.entities[key], current.entities[key])) {
        for (const listener of [...(keyListeners.get(key) ?? [])]) listener();
      }
    }
  }

  function publish(next: DbEntitySnapshot, keys: Iterable<string>) {
    const previous = snapshot;
    freezeRecord(next);
    snapshot = next;
    if (batchKeys) {
      for (const key of keys) batchKeys.add(key);
    } else {
      notify(previous, keys);
    }
  }

  function batch<T>(write: () => T): T {
    if (batchKeys) return write();
    const keys = new Set<string>();
    const previous = snapshot;
    batchKeys = keys;
    try {
      return write();
    } finally {
      batchKeys = undefined;
      if (previous !== snapshot) notify(previous, keys);
    }
  }

  function upsertOne(entity: any) {
    const key = entity.dbKey as string;
    if (key === undefined && (typeof process === "undefined" || process.env?.NODE_ENV !== "production")) {
      console.warn(
        "The entity passed to the `selectId` implementation returned undefined.",
        "You should probably provide your own `selectId` implementation.",
        "The entity that was passed:", entity,
      );
    }
    const { ids, entities } = snapshot;
    // The legacy adapter ignores new keys inherited by its ordinary object map.
    if (key in entities && !Object.hasOwn(entities, key)) return;
    const exists = ids.includes(key) && Object.hasOwn(entities, key);
    const next = exists ? { ...entities[key], ...entity } : entity;
    publish({ ids: key in entities ? ids : [...ids, key], entities: { ...entities, [key]: next } }, [String(key)]);
  }

  function removeOne(dbKey: string) {
    const { ids, entities } = snapshot;
    if (!Object.hasOwn(entities, dbKey)) return;
    const next = { ...entities };
    delete next[dbKey];
    publish({ ids: ids.filter(id => Object.hasOwn(next, id)), entities: next }, [String(dbKey)]);
  }

  function hydrate(input: Partial<DbEntitySnapshot>) {
    const next = prepare(input);
    const { ids, entities } = snapshot;
    const keys = Object.keys(next.entities);
    const sameEntities = keys.length === Object.keys(entities).length &&
      keys.every(key => Object.hasOwn(entities, key) && Object.is(next.entities[key], entities[key]));
    const sameIds = next.ids.length === ids.length && next.ids.every((id, index) => Object.is(id, ids[index]));
    if (sameIds && sameEntities) return;
    publish({ ids: sameIds ? ids : next.ids, entities: sameEntities ? entities : next.entities }, keyListeners.keys());
  }

  function subscribe(listener: Listener) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }

  function subscribeKey(dbKey: string, listener: Listener) {
    const subscribers = keyListeners.get(dbKey) ?? new Set();
    keyListeners.set(dbKey, subscribers);
    subscribers.add(listener);
    return () => {
      subscribers.delete(listener);
      if (subscribers.size === 0 && keyListeners.get(dbKey) === subscribers) keyListeners.delete(dbKey);
    };
  }

  return {
    upsertOne,
    removeOne,
    getById: (dbKey: string) => (Object.hasOwn(snapshot.entities, dbKey) ? snapshot.entities[dbKey] : undefined),
    getEntities: () => snapshot.entities,
    getSnapshot: () => snapshot,
    serialize: () => snapshot,
    hydrate,
    subscribe,
    subscribeKey,
    batch,
  };
}

export type DbEntityStore = ReturnType<typeof createDbEntityStore>;
