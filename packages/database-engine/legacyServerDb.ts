import {
  authorityBacking,
  type AuthorityBatchGetItem,
  type AuthorityBatchOperation,
  type AuthorityBatchWriter,
  type AuthorityIteratorOptions,
  type AuthorityStore,
} from "./authorityStoreTypes";

export type LegacyServerDb = {
  readonly [authorityBacking]?: object;
  readonly location?: string;
  readonly status?: string;
  open(): Promise<void>;
  close(): Promise<void>;
  get(key: string): Promise<any>;
  get<T>(key: string): Promise<T>;
  batchGet?(keys: string[]): Promise<AuthorityBatchGetItem[]>;
  put(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
  batch(ops: AuthorityBatchOperation[]): Promise<void>;
  batch(): AuthorityBatchWriter;
  iterator(
    options?: AuthorityIteratorOptions
  ): AsyncIterableIterator<[string, unknown]>;
  compactRange?(start: string, end: string): Promise<void>;
};

export function createLegacyServerDb(store: AuthorityStore): LegacyServerDb {
  const batch = (ops?: AuthorityBatchOperation[]) => {
    if (Array.isArray(ops)) {
      return store.batchWrite(ops);
    }
    return store.createBatch();
  };

  return {
    [authorityBacking]: store[authorityBacking] ?? store,
    [Symbol.for("nolo.authorityStore.backing")]: store,
    get location() {
      return store.location;
    },
    get status() {
      return store.status;
    },
    async open() {
      await store.open();
    },
    async close() {
      await store.close();
    },
    async get(key: string): Promise<any> {
      return store.get(key);
    },
    ...(store.batchGet ? { batchGet: (keys: string[]) => store.batchGet!(keys) } : {}),
    async put(key: string, value: unknown) {
      await store.put(key, value);
    },
    async del(key: string) {
      await store.del(key);
    },
    batch: batch as LegacyServerDb["batch"],
    iterator(options: AuthorityIteratorOptions = {}) {
      return store.iterator(options);
    },
    ...(store.compactRange
      ? { compactRange: (start: string, end: string) => store.compactRange!(start, end) }
      : {}),
  };
}
