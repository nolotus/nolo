import { compareUtf8Keys } from "./compareUtf8Keys";
import { MAX_AUTHORITY_BATCH_GET_KEYS } from "./authorityStoreTypes";
import type {
  AuthorityBatchGetItem,
  AuthorityBatchOperation,
  AuthorityBatchWriter,
  AuthorityIteratorOptions,
  AuthorityStore,
} from "./authorityStoreTypes";

type MemoryEntry = {
  key: string;
  bytes: Buffer;
  value: unknown;
};

const createNotFoundError = () => {
  const error = new Error("NotFound") as Error & { notFound: true };
  error.notFound = true;
  return error;
};

class MemoryAuthorityBacking {
  readonly location: string;
  status: "closed" | "open" = "closed";
  private readonly data = new Map<string, unknown>();

  constructor(location: string) {
    this.location = location;
  }

  async open() {
    this.status = "open";
  }

  async close() {
    this.status = "closed";
  }

  async get(key: string): Promise<any> {
    if (!this.data.has(key)) {
      throw createNotFoundError();
    }
    return this.data.get(key);
  }

  async batchGet(keys: string[]): Promise<AuthorityBatchGetItem[]> {
    if (!Array.isArray(keys)) {
      throw new Error("batchGet keys must be an array");
    }
    if (keys.length === 0) return [];
    if (keys.length > MAX_AUTHORITY_BATCH_GET_KEYS) {
      throw new Error(`batchGet exceeds maximum batch size (${MAX_AUTHORITY_BATCH_GET_KEYS})`);
    }
    const out = new Array<AuthorityBatchGetItem>(keys.length);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (typeof key !== "string") {
        throw new Error("batchGet keys must be strings");
      }
      if (!this.data.has(key)) {
        out[i] = { ok: false, error: { code: "NOT_FOUND", message: "Key not found" } };
      } else {
        out[i] = { ok: true, value: this.data.get(key) };
      }
    }
    return out;
  }

  async put(key: string, value: unknown) {
    this.data.set(key, value);
  }

  async del(key: string) {
    this.data.delete(key);
  }

  async batchWrite(ops: AuthorityBatchOperation[]) {
    for (const op of ops) {
      if (op.type === "put") {
        this.data.set(op.key, op.value);
      } else {
        this.data.delete(op.key);
      }
    }
  }

  createBatch(): AuthorityBatchWriter {
    const buffered: AuthorityBatchOperation[] = [];
    return {
      put(key: string, value: unknown) {
        buffered.push({ type: "put", key, value });
      },
      del(key: string) {
        buffered.push({ type: "del", key });
      },
      write: async () => {
        await this.batchWrite(buffered);
      },
    };
  }

  async *iterator(
    options: AuthorityIteratorOptions = {}
  ): AsyncIterableIterator<[string, unknown]> {
    const { gt, gte, lte, lt, reverse, values, limit } = options;
    if (limit === 0) return;
    const includeValues = values !== false;
    const entries: MemoryEntry[] = [];

    const lowerExclusive = gt === undefined ? undefined : Buffer.from(gt);
    const lowerInclusive = gte === undefined ? undefined : Buffer.from(gte);
    const upperExclusive = lt === undefined ? undefined : Buffer.from(lt);
    const upperInclusive = lte === undefined ? undefined : Buffer.from(lte);
    // Encode once per key; LevelDB and SQLite BINARY order by UTF-8 bytes.
    for (const [key, value] of this.data) {
      const bytes = Buffer.from(key);
      if (lowerExclusive && compareUtf8Keys(bytes, lowerExclusive) <= 0) continue;
      if (lowerInclusive && compareUtf8Keys(bytes, lowerInclusive) < 0) continue;
      if (upperExclusive && compareUtf8Keys(bytes, upperExclusive) >= 0) continue;
      if (upperInclusive && compareUtf8Keys(bytes, upperInclusive) > 0) continue;
      entries.push({ key, bytes, value: includeValues ? value : undefined });
    }
    entries.sort((left, right) => compareUtf8Keys(left.bytes, right.bytes));

    if (reverse) {
      entries.reverse();
    }

    let remaining = Number.isSafeInteger(limit) && limit! >= 0 ? limit! : Infinity;
    for (const entry of entries) {
      if (remaining === 0) break;
      remaining--;
      yield [entry.key, entry.value];
    }
  }
}

export function createMemoryAuthorityStore(
  location = ":memory:"
): AuthorityStore {
  const backing = new MemoryAuthorityBacking(location);

  return {
    capabilities: { durable: false, atomicBatch: true },
    get location() {
      return backing.location;
    },
    get status() {
      return backing.status;
    },
    async open() {
      await backing.open();
    },
    async close() {
      await backing.close();
    },
    async get(key: string): Promise<any> {
      return backing.get(key);
    },
    async batchGet(keys: string[]) {
      return backing.batchGet(keys);
    },
    async put(key: string, value: unknown) {
      await backing.put(key, value);
    },
    async del(key: string) {
      await backing.del(key);
    },
    async batchWrite(ops: AuthorityBatchOperation[]) {
      await backing.batchWrite(ops);
    },
    createBatch() {
      return backing.createBatch();
    },
    iterator(options: AuthorityIteratorOptions = {}) {
      return backing.iterator(options);
    },
  };
}
