import { normalizeServerOrigin } from "core/serverOrigin";
import { isLevelNotFoundError } from "database/levelNotFoundError";
import { DEFAULT_NOLO_SERVER_URL } from "../defaultServer";
import { NOLO_CLUSTER_SERVERS } from "../../database/config";
import { resolvePlatformAuthToken } from "../../agent-runtime/providerResolution";
import {
  createHybridRecordStore,
  parseSyncServersEnv,
  shouldCacheHybridRemoteRecord,
  DEFAULT_HYBRID_READ_TIMEOUT_MS,
  type HybridRecordKvDb,
  type HybridRecordStore as BaseHybridRecordStore,
} from "../agentRuntimeLocal";
import type { CliFetchImpl } from "../cliFetch";
import {
  propagateLocalDialogTurnAuthority,
  registerHybridStoreUnderlyingDb,
} from "./localDialogTurnAuthority";

type EnvLike = Record<string, string | undefined>;

export type ConditionalPutFn = (
  key: string,
  expectedRevision: number | null,
  value: unknown,
) => Promise<{ status: "updated" | "conflict" }>;

export type CliKvDb = HybridRecordKvDb & {
  conditionalPut?: ConditionalPutFn;
};

export type HybridRecordStore = BaseHybridRecordStore & {
  conditionalPut?: ConditionalPutFn;
};

type CliHybridRecordStoreDeps = {
  db: CliKvDb;
  env: EnvLike;
  fetchImpl?: CliFetchImpl;
};

function resolveFallbackServers(env: EnvLike) {
  const values = [
    env.NOLO_SERVER_URL,
    env.BASE_URL,
    ...parseSyncServersEnv(env),
    ...NOLO_CLUSTER_SERVERS,
  ].filter((value): value is string => typeof value === "string" && value.trim().length > 0);
  return [...new Set(values.map(normalizeServerOrigin))];
}

function resolveAuthToken(env: EnvLike) {
  // Single source of truth: delegate to resolvePlatformAuthToken so the
  // machine key (NOLO_MACHINE_API_KEY) counts as a valid bearer here too.
  return resolvePlatformAuthToken(env);
}

export function shouldCacheRemoteRecord(remoteRecord: any, localRecord: any) {
  return shouldCacheHybridRemoteRecord(remoteRecord, localRecord);
}

/**
 * PERF(H2): read 路径远端 fallback 超时的 env 覆盖（毫秒）。
 * 默认 DEFAULT_HYBRID_READ_TIMEOUT_MS（250ms，整体预算跨 server 共享）；
 * 0=关闭超时；负数/非法值回退默认（不会关闭超时）。
 */
export function resolveHybridReadTimeoutMs(
  env: EnvLike = process.env
): number {
  const raw = env.NOLO_HYBRID_READ_TIMEOUT_MS?.trim();
  if (!raw) return DEFAULT_HYBRID_READ_TIMEOUT_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_HYBRID_READ_TIMEOUT_MS;
  }
  return parsed;
}

const inProcessConditionalPutQueues = new WeakMap<object, Promise<unknown>>();

function serializeInProcessDb<T>(db: object, task: () => Promise<T>): Promise<T> {
  const prev = inProcessConditionalPutQueues.get(db) ?? Promise.resolve();
  const next = prev.then(task, task);
  const settled = next.then(() => undefined, () => undefined);
  inProcessConditionalPutQueues.set(db, settled);
  void settled.then(() => {
    if (inProcessConditionalPutQueues.get(db) === settled) {
      inProcessConditionalPutQueues.delete(db);
    }
  });
  return next;
}

export function createInProcessConditionalPut(
  db: Pick<HybridRecordKvDb, "get" | "put">,
): ConditionalPutFn {
  return (key: string, expectedRevision: number | null, value: unknown) => {
    if (
      typeof key !== "string" ||
      key.length === 0 ||
      (expectedRevision !== null &&
        (!Number.isSafeInteger(expectedRevision) ||
          expectedRevision < 0 ||
          expectedRevision >= Number.MAX_SAFE_INTEGER)) ||
      typeof value !== "object" ||
      value === null ||
      Array.isArray(value) ||
      !Object.hasOwn(value, "revision") ||
      (value as { revision: unknown }).revision !==
        (expectedRevision === null ? 1 : expectedRevision + 1)
    ) {
      return Promise.reject(new Error("Invalid conditionalPut arguments"));
    }
    return serializeInProcessDb(db, async () => {
      let current: unknown;
      try {
        current = await db.get(key);
      } catch (error) {
        if (!isLevelNotFoundError(error)) throw error;
      }
      const matches =
        expectedRevision === null
          ? current === undefined
          : typeof current === "object" &&
            current !== null &&
            !Array.isArray(current) &&
            Object.hasOwn(current, "revision") &&
            (current as { revision: unknown }).revision === expectedRevision;
      if (!matches) {
        return { status: "conflict" as const };
      }
      await db.put(key, value);
      return { status: "updated" as const };
    });
  };
}

export function createCliHybridRecordStore(
  deps: CliHybridRecordStoreDeps
): HybridRecordStore {
  const baseStore = createHybridRecordStore({
    db: deps.db,
    defaultServer: normalizeServerOrigin(
      deps.env.NOLO_SERVER || deps.env.BASE_URL || DEFAULT_NOLO_SERVER_URL
    ),
    fallbackServers: resolveFallbackServers(deps.env),
    authToken: resolveAuthToken(deps.env),
    fetchImpl: deps.fetchImpl,
    requestTimeoutMs: resolveHybridReadTimeoutMs(deps.env),
  });
  const conditionalPut: ConditionalPutFn =
    typeof deps.db.conditionalPut === "function"
      ? deps.db.conditionalPut.bind(deps.db)
      : createInProcessConditionalPut(deps.db);
  const store: HybridRecordStore = {
    ...baseStore,
    conditionalPut,
  };
  registerHybridStoreUnderlyingDb(store, deps.db);
  return propagateLocalDialogTurnAuthority(deps.db, store);
}
