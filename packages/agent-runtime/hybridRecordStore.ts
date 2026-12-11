import { toErrorMessage } from "core/errorMessage";
import { asOptionalPositiveFiniteNumber } from "core/optionalPositiveNumber";
import { normalizeServerOrigin } from "core/serverOrigin";

export type HybridRecordKvDb = {
  get(key: string): Promise<any>;
  put(key: string, value: any): Promise<unknown>;
  del(key: string): Promise<unknown>;
  batch(ops: Array<{ type: "put"; key: string; value: any }>): Promise<unknown>;
  iterator(options: { gte: string; lte?: string; lt?: string; reverse?: boolean; limit?: number }): AsyncIterable<[string, any]>;
};

export type HybridRecordStore = {
  /**
   * `timeoutMs`：**按这一次调用**覆盖远端 fallback 的整体预算（ms）。
   * 只接受有限正数；缺省 / 非法值（0、负数、NaN、Infinity）一律回退到 store
   * 级别的 `requestTimeoutMs`（默认 250ms），因此不传就是原有行为，其它调用方不受影响。
   * 目的是给个别「必须跟服务器对齐」的关键读单独放宽预算（例如账号 settings 同步，
   * 实测服务器往返 600ms+，而默认 250ms 必然超时），而不是全局调大所有 hybrid 读的预算。
   */
  read(dbKey: string, options?: { preferredServerOrigin?: string | null; remote?: boolean; onRemoteUnavailable?: () => void; timeoutMs?: number }): Promise<any>;
  write(dbKey: string, record: any): Promise<any>;
  batch(ops: Array<{ type: "put"; key: string; value: any }>): Promise<unknown>;
  iterator(options: { gte: string; lte?: string; lt?: string; reverse?: boolean; limit?: number }): AsyncIterable<[string, any]>;
};

type HybridRecordStoreDeps = {
  db: HybridRecordKvDb;
  defaultServer: string;
  authToken?: string;
  fetchImpl?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  /** Remote-read timeout in ms. Prevents a slow/dead authoritative server from
   * blocking the read indefinitely. Defaults to DEFAULT_HYBRID_READ_TIMEOUT_MS. */
  requestTimeoutMs?: number;
};

function resolveHybridServers(
  defaultServer: string,
  preferredServerOrigin?: string | null
): string[] {
  const target =
    typeof preferredServerOrigin === "string" && preferredServerOrigin.trim().length > 0
      ? preferredServerOrigin
      : defaultServer;
  const trimmed = target.trim();
  return trimmed.length > 0 ? [normalizeServerOrigin(trimmed)] : [];
}

function normalizeHybridRecord(dbKey: string, record: any, serverOrigin?: string | null) {
  if (!record || typeof record !== "object") return null;
  return {
    ...record,
    dbKey: typeof record.dbKey === "string" && record.dbKey ? record.dbKey : dbKey,
    ...(serverOrigin ? { serverOrigin } : {}),
  };
}

function getHybridRecordTimestamp(record: any): number {
  if (!record || typeof record !== "object") return 0;
  const candidates = [
    record.updatedAt,
    record.updated_at,
    record.createdAt,
    record.created,
    record?.meta?.createdAt,
  ];
  for (const candidate of candidates) {
    const asNumber = asOptionalPositiveFiniteNumber(candidate);
    if (asNumber !== undefined) return asNumber;
    if (typeof candidate === "string" && candidate.trim()) {
      const parsed = asOptionalPositiveFiniteNumber(Date.parse(candidate));
      if (parsed !== undefined) return parsed;
    }
  }
  return 0;
}

function isHybridTombstoneRecord(record: any): boolean {
  if (!record || typeof record !== "object") return false;
  if (typeof record.deletedAt === "string") return record.deletedAt.trim().length > 0;
  return Boolean(record.deletedAt);
}

function shouldReplaceWithHybridRecord(nextRecord: any, currentRecord: any): boolean {
  const nextTs = getHybridRecordTimestamp(nextRecord);
  const currentTs = getHybridRecordTimestamp(currentRecord);
  if (nextTs !== currentTs) return nextTs > currentTs;
  return isHybridTombstoneRecord(nextRecord) && !isHybridTombstoneRecord(currentRecord);
}

function isHybridNotFoundError(error: unknown) {
  const message = toErrorMessage(error);
  return /not found|notfound|leveldb: not found|key not found/i.test(message);
}

async function readHybridLocalRecord(db: HybridRecordKvDb, dbKey: string) {
  try {
    return await db.get(dbKey);
  } catch (error) {
    if (!isHybridNotFoundError(error)) throw error;
    return null;
  }
}

async function fetchHybridRemoteRecord(args: {
  dbKey: string;
  server: string;
  authToken?: string;
  fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  signal?: AbortSignal;
  onUnavailable?: () => void;
}) {
  const response = await args.fetchImpl(
    `${args.server}/api/v1/db/read/${encodeURIComponent(args.dbKey)}`,
    {
      headers: {
        "Content-Type": "application/json",
        ...(args.authToken ? { Authorization: `Bearer ${args.authToken}` } : {}),
      },
      ...(args.signal ? { signal: args.signal } : {}),
    }
  );
  if (!response.ok) {
    if (response.status !== 404) args.onUnavailable?.();
    return null;
  }
  let payload: any;
  try {
    payload = await response.json();
  } catch {
    args.onUnavailable?.();
    return null;
  }
  const record = payload && typeof payload === "object" && "data" in payload
    ? payload.data : payload;
  if (record !== null && (!record || typeof record !== "object" || Array.isArray(record))) {
    args.onUnavailable?.();
    return null;
  }
  return normalizeHybridRecord(args.dbKey, record, args.server);
}

export function shouldCacheHybridRemoteRecord(remoteRecord: any, localRecord: any) {
  if (!remoteRecord || typeof remoteRecord !== "object") return false;
  if (!localRecord || typeof localRecord !== "object") return true;
  return shouldReplaceWithHybridRecord(remoteRecord, localRecord);
}

/** Read 路径单站点远端回源的超时预算（ms），requestTimeoutMs 未传时生效；0/负数=关闭超时。 */
export const DEFAULT_HYBRID_READ_TIMEOUT_MS = 250;

export function createHybridRecordStore(
  deps: HybridRecordStoreDeps
): HybridRecordStore {
  const fetchImpl = deps.fetchImpl ?? fetch;
  // PERF(H2): 本地 miss → 单权威站点远端回源超时保护。未显式配置时默认 250ms；
  // requestTimeoutMs <= 0 → 关闭超时（保持历史行为）。
  const requestTimeoutMs = deps.requestTimeoutMs ?? DEFAULT_HYBRID_READ_TIMEOUT_MS;

  return {
    read: async (dbKey, options) => {
      const localRecord = await readHybridLocalRecord(deps.db, dbKey);
      const normalizedLocalRecord = normalizeHybridRecord(dbKey, localRecord);
      if (normalizedLocalRecord && options?.remote !== true) return normalizedLocalRecord;
      if (options?.remote === false) return null;

      const [server] = resolveHybridServers(
        deps.defaultServer,
        options?.preferredServerOrigin
      );
      if (!server) return normalizedLocalRecord ?? null;

      // 单次调用可用 options.timeoutMs 覆盖本次预算（仅接受有限正数，见类型注释），
      // 未覆盖时沿用 store 级预算；effectiveTimeoutMs <= 0 表示关闭超时。
      const effectiveTimeoutMs =
        typeof options?.timeoutMs === "number" &&
        Number.isFinite(options.timeoutMs) &&
        options.timeoutMs > 0
          ? options.timeoutMs
          : requestTimeoutMs;

      let remoteRecord = null;
      try {
        remoteRecord = await fetchHybridRemoteRecord({
          dbKey,
          server,
          authToken: deps.authToken,
          fetchImpl,
          onUnavailable: options?.onRemoteUnavailable,
          ...(effectiveTimeoutMs > 0
            ? { signal: AbortSignal.timeout(effectiveTimeoutMs) }
            : {}),
        });
      } catch {
        options?.onRemoteUnavailable?.();
        return normalizedLocalRecord ?? null;
      }
      if (!remoteRecord) return normalizedLocalRecord ?? null;
      if (shouldCacheHybridRemoteRecord(remoteRecord, localRecord)) {
        await deps.db.put(dbKey, remoteRecord);
        return remoteRecord;
      }
      return normalizedLocalRecord ?? remoteRecord;
    },
    write: async (dbKey, record) => {
      const nextRecord = normalizeHybridRecord(dbKey, record) ?? { dbKey };
      await deps.db.put(dbKey, nextRecord);
      return nextRecord;
    },
    batch: async (ops) => deps.db.batch(ops.map((op) => ({
      ...op,
      value: normalizeHybridRecord(op.key, op.value) ?? { dbKey: op.key },
    }))),
    iterator: (options) => deps.db.iterator(options),
  };
}
