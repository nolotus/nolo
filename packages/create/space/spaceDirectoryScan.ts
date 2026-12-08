import { googleSessionRequestToken, isGoogleAuthoritySession } from "core/googleSessionScope";
import type { SpaceData, SpaceMemberWithSpaceInfo } from "app-contracts/types";
import { normalizeSpaceId } from "create/space/spaceKeys";
import { API_ENDPOINTS } from "database/config";
import { isTombstoneRecord } from "database/tombstones";

type CachedSpaceReplica = {
  watermark: number;
  meta: Record<string, any> | null;
  categories: Map<string, Record<string, any>>;
  items: Map<string, Record<string, any>>;
  members: Map<string, Record<string, any>>;
  hasObservedMembers: boolean;
  tombstoned: boolean;
};

type CachedUserSpacesReplica = {
  watermark: number;
  memberships: Map<string, SpaceMemberWithSpaceInfo>;
};

const replicaStore = new Map<string, CachedSpaceReplica>();
const userSpacesReplicaStore = new Map<string, CachedUserSpacesReplica>();
const unsupportedScanOrigins = new Set<string>();
const inFlightSpaceScans = new Map<string, Promise<SpaceScanFetchOutcome>>();
const membershipFetchInvalidators = new Set<() => void>();

export function registerMembershipFetchCacheInvalidator(fn: () => void): () => void {
  membershipFetchInvalidators.add(fn);
  return () => {
    membershipFetchInvalidators.delete(fn);
  };
}

/**
 * 写后失效短期 membership 列表请求缓存（保留 `userSpacesReplicaStore` 增量水位，
 * 下一次读取直接发轻量 `&since=` 增量同步而不是等 30s TTL）。
 */
export function invalidateMembershipFetchCache(): void {
  for (const fn of membershipFetchInvalidators) {
    fn();
  }
}

const WATERMARK_OVERLAP_MS = 5_000;
const DEFAULT_SCAN_PAGE_SIZE = 500;
const DEFAULT_MAX_SCAN_PAGES = 200;
export const MAX_SPACE_REPLICAS = 64;
export const MAX_USER_SPACE_REPLICAS = 16;
export const MAX_UNSUPPORTED_ORIGINS = 32;

function getLru<K, V>(map: Map<K, V>, key: K): V | undefined {
  const value = map.get(key);
  if (value !== undefined) {
    map.delete(key);
    map.set(key, value);
  }
  return value;
}

function setLru<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= maxSize) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

function addBoundedOrigin(origin: string): void {
  if (unsupportedScanOrigins.has(origin)) {
    unsupportedScanOrigins.delete(origin);
  } else if (unsupportedScanOrigins.size >= MAX_UNSUPPORTED_ORIGINS) {
    const oldest = unsupportedScanOrigins.values().next().value;
    if (oldest !== undefined) unsupportedScanOrigins.delete(oldest);
  }
  unsupportedScanOrigins.add(origin);
}

const replicaCacheKey = (server: string, userId: string, spaceId: string): string =>
  `${server}|${userId}|${spaceId}`;

const userSpacesCacheKey = (server: string, userId: string): string =>
  `${server}|${userId}`;

export function clearSpaceDirectoryScanCache(spaceId?: string): void {
  if (!spaceId) {
    replicaStore.clear();
    userSpacesReplicaStore.clear();
    unsupportedScanOrigins.clear();
    inFlightSpaceScans.clear();
    return;
  }
  const normalized = normalizeSpaceId(spaceId);
  if (!normalized) return;
  for (const key of replicaStore.keys()) {
    if (key.endsWith(`|${normalized}`)) {
      replicaStore.delete(key);
    }
  }
  for (const key of inFlightSpaceScans.keys()) {
    if (key.endsWith(`|${normalized}`)) {
      inFlightSpaceScans.delete(key);
    }
  }
}

export function clearUserSpaceMembershipsScanCache(userId?: string): void {
  if (!userId) {
    userSpacesReplicaStore.clear();
    unsupportedScanOrigins.clear();
    return;
  }
  for (const key of userSpacesReplicaStore.keys()) {
    if (key.endsWith(`|${userId}`)) {
      userSpacesReplicaStore.delete(key);
    }
  }
}

function projectReplicaToSpaceData(
  spaceId: string,
  replica: CachedSpaceReplica,
): SpaceData | null {
  if (replica.tombstoned) return null;
  if (
    !replica.meta &&
    replica.categories.size === 0 &&
    replica.items.size === 0 &&
    replica.members.size === 0
  ) {
    return null;
  }

  const meta = replica.meta ?? {};
  const categories: Record<string, any> = {};
  for (const [catId, catVal] of replica.categories) {
    categories[catId] = catVal;
  }
  const contents: Record<string, any> = {};
  for (const [contentKey, itemVal] of replica.items) {
    contents[contentKey] = itemVal;
  }

  const ownerId = typeof meta.ownerId === "string" ? meta.ownerId : "";
  let members: string[];
  if (replica.hasObservedMembers) {
    const memberSet = new Set<string>(replica.members.keys());
    if (ownerId) memberSet.add(ownerId);
    members = Array.from(memberSet);
  } else {
    members = Array.isArray(meta.members) ? meta.members : [];
  }

  return {
    id: spaceId,
    name: typeof meta.name === "string" && meta.name.trim() ? meta.name : spaceId,
    description: typeof meta.description === "string" ? meta.description : "",
    ownerId,
    visibility: meta.visibility ?? "private",
    members,
    categories,
    contents,
    createdAt: typeof meta.createdAt === "number" ? meta.createdAt : 0,
    updatedAt: typeof meta.updatedAt === "number" ? meta.updatedAt : replica.watermark,
  } as SpaceData;
}

function applyScanEntriesToReplica(
  spaceId: string,
  replica: CachedSpaceReplica,
  entries: ReadonlyArray<{
    key: string;
    value: Record<string, any>;
    updatedAt: number;
    tombstone: boolean;
  }>,
  isFullSnapshot: boolean,
): void {
  if (isFullSnapshot) {
    replica.meta = null;
    replica.categories.clear();
    replica.items.clear();
    replica.members.clear();
    replica.hasObservedMembers = false;
    replica.tombstoned = false;
  }

  const metaKey = `sp:${spaceId}:meta`;
  const catPrefix = `sp:${spaceId}:cat:`;
  const itemPrefix = `sp:${spaceId}:item:`;
  const memPrefix = `sp:${spaceId}:mem:`;

  for (const entry of entries) {
    if (!entry || typeof entry.key !== "string") continue;
    const isDeleted = Boolean(entry.tombstone) || (entry.value ? isTombstoneRecord(entry.value) : false);
    if (!isDeleted && !entry.value) continue;
    if (entry.key === metaKey) {
      if (isDeleted) {
        replica.tombstoned = true;
        replica.meta = null;
        replica.categories.clear();
        replica.items.clear();
        replica.members.clear();
        replica.hasObservedMembers = false;
      } else {
        replica.tombstoned = false;
        replica.meta = entry.value;
      }
    } else if (entry.key.startsWith(catPrefix)) {
      const catId = entry.key.slice(catPrefix.length);
      if (!catId) continue;
      if (isDeleted) {
        replica.categories.delete(catId);
      } else {
        replica.categories.set(catId, {
          name: typeof entry.value.name === "string" ? entry.value.name : "",
          order: typeof entry.value.order === "number" ? entry.value.order : 0,
          updatedAt: entry.updatedAt,
        });
      }
    } else if (entry.key.startsWith(itemPrefix)) {
      const contentKey = entry.key.slice(itemPrefix.length);
      if (!contentKey) continue;
      if (isDeleted) {
        replica.items.delete(contentKey);
      } else {
        replica.items.set(contentKey, {
          ...entry.value,
          contentKey:
            typeof entry.value.contentKey === "string"
              ? entry.value.contentKey
              : contentKey,
        });
      }
    } else if (entry.key.startsWith(memPrefix)) {
      const memberUserId = entry.key.slice(memPrefix.length);
      if (!memberUserId) continue;
      // Only establish authoritative member completeness from a full snapshot (since=0)
      // so an incremental delta on a previously member-less replica never drops older members.
      if (isFullSnapshot) {
        replica.hasObservedMembers = true;
      }
      if (isDeleted) {
        replica.members.delete(memberUserId);
      } else {
        replica.members.set(memberUserId, entry.value);
      }
    }
  }
}

export type SpaceScanFetchOutcome =
  | { status: "ok"; record: SpaceData | null; membersAuthoritative: boolean }
  | { status: "unsupported" }
  | { status: "forbidden"; message: string };

export async function scanSpaceDirectoryOnServer(args: {
  server: string;
  token: string;
  userId: string;
  spaceId: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  pageSize?: number;
  maxPages?: number;
}): Promise<SpaceScanFetchOutcome> {
  const {
    server,
    token,
    userId,
    timeoutMs = 5_000,
    fetchImpl = fetch,
    pageSize = DEFAULT_SCAN_PAGE_SIZE,
    maxPages = DEFAULT_MAX_SCAN_PAGES,
  } = args;
  const normalizedSpaceId = normalizeSpaceId(args.spaceId);
  if (!normalizedSpaceId || !server || !token || !userId) {
    return { status: "ok", record: null, membersAuthoritative: false };
  }

  const cleanOrigin = server.replace(/\/+$/, "");
  if (unsupportedScanOrigins.has(cleanOrigin)) {
    return { status: "unsupported" };
  }

  googleSessionRequestToken(token, cleanOrigin);

  const cacheKey = replicaCacheKey(cleanOrigin, userId, normalizedSpaceId);
  const flightKey = `${cleanOrigin}|${userId}|${token}|${timeoutMs}|${pageSize}|${maxPages}|${normalizedSpaceId}`;
  const canDedup = args.fetchImpl === undefined;
  if (canDedup) {
    const existingFlight = inFlightSpaceScans.get(flightKey);
    if (existingFlight) return existingFlight;
  }

  const runPromise = runScanSpaceDirectoryOnServer({
    cleanOrigin,
    cacheKey,
    token,
    userId,
    normalizedSpaceId,
    timeoutMs,
    fetchImpl,
    pageSize,
    maxPages,
  });

  if (!canDedup) return runPromise;

  inFlightSpaceScans.set(flightKey, runPromise);
  return runPromise.finally(() => {
    if (inFlightSpaceScans.get(flightKey) === runPromise) {
      inFlightSpaceScans.delete(flightKey);
    }
  });
}

async function runScanSpaceDirectoryOnServer(params: {
  cleanOrigin: string;
  cacheKey: string;
  token: string;
  userId: string;
  normalizedSpaceId: string;
  timeoutMs: number;
  fetchImpl: typeof fetch;
  pageSize: number;
  maxPages: number;
}): Promise<SpaceScanFetchOutcome> {
  const {
    cleanOrigin,
    cacheKey,
    token,
    normalizedSpaceId,
    timeoutMs,
    fetchImpl,
    pageSize,
    maxPages,
  } = params;
  const existing = getLru(replicaStore, cacheKey);
  const since = existing && existing.watermark > 0
    ? Math.max(0, existing.watermark - WATERMARK_OVERLAP_MS)
    : 0;
  const prefix = `sp:${normalizedSpaceId}:`;

  const collectedEntries: Array<{
    key: string;
    value: Record<string, any>;
    updatedAt: number;
    tombstone: boolean;
  }> = [];
  let cursor: string | null = null;
  let firstPageWatermark: number | null = null;
  let completedAllPages = false;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
      const params = new URLSearchParams({
        prefix,
        limit: String(pageSize),
      });
      if (since > 0) params.set("since", String(since));
      if (cursor) params.set("cursor", cursor);

      const response = await fetchImpl(
        `${cleanOrigin}${API_ENDPOINTS.DATABASE}/scan?${params.toString()}`,
        {
          method: "GET",
          ...(isGoogleAuthoritySession(token)
            ? { redirect: "error" as const, credentials: "omit" as const }
            : {}),
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
          },
          signal: controller.signal,
        },
      );

      if (response.status === 404 || response.status === 405 || response.status === 501) {
        addBoundedOrigin(cleanOrigin);
        return { status: "unsupported" };
      }

      if (response.status === 401 || response.status === 403) {
        replicaStore.delete(cacheKey);
        return {
          status: "forbidden",
          message: `Access denied scanning space ${normalizedSpaceId} (${response.status})`,
        };
      }

      if (!response.ok) {
        throw new Error(`db/scan failed on ${cleanOrigin} (${response.status})`);
      }

      const payload = await response.json();
      if (
        !payload ||
        typeof payload !== "object" ||
        payload.schemaVersion !== 1 ||
        !Array.isArray(payload.entries)
      ) {
        addBoundedOrigin(cleanOrigin);
        return { status: "unsupported" };
      }

      if (
        firstPageWatermark === null &&
        typeof payload.serverWatermark === "number" &&
        Number.isFinite(payload.serverWatermark)
      ) {
        firstPageWatermark = payload.serverWatermark;
      }

      for (const item of payload.entries) {
        collectedEntries.push(item);
      }

      if (payload.hasMore) {
        if (typeof payload.nextCursor !== "string" || !payload.nextCursor) {
          throw new Error(`db/scan on ${cleanOrigin} reported hasMore without nextCursor`);
        }
        cursor = payload.nextCursor;
      } else {
        completedAllPages = true;
        break;
      }
    }
  } finally {
    clearTimeout(timer);
  }
  const latestWatermark = Math.max(existing?.watermark ?? 0, firstPageWatermark ?? 0);

  // Never commit a truncated scan as a complete replica or advance watermark past unread tail keys.
  if (!completedAllPages) {
    throw new Error(
      `db/scan exceeded page budget (${maxPages} pages) for space ${normalizedSpaceId}; refusing partial watermark commit`,
    );
  }

  const replica: CachedSpaceReplica = existing ?? {
    watermark: 0,
    meta: null,
    categories: new Map(),
    items: new Map(),
    members: new Map(),
    hasObservedMembers: false,
    tombstoned: false,
  };

  applyScanEntriesToReplica(normalizedSpaceId, replica, collectedEntries, since === 0);
  replica.watermark = latestWatermark;
  setLru(replicaStore, cacheKey, replica, MAX_SPACE_REPLICAS);

  return {
    status: "ok",
    record: projectReplicaToSpaceData(normalizedSpaceId, replica),
    membersAuthoritative: replica.hasObservedMembers,
  };
}

export type UserSpacesScanFetchOutcome =
  | { status: "ok"; memberships: SpaceMemberWithSpaceInfo[] }
  | { status: "unsupported" }
  | { status: "forbidden"; message: string }
  | { status: "error"; message: string };

/**
 * Incremental user Space membership list reader powered by `GET /api/v1/db/scan?prefix=usr:{userId}:sp:` + `since`.
 * Caches per `(server, userId)` watermark and applies delta updates & tombstones cleanly.
 */
export async function scanUserSpaceMembershipsOnServer(args: {
  server: string;
  token: string;
  userId: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  pageSize?: number;
  maxPages?: number;
}): Promise<UserSpacesScanFetchOutcome> {
  const {
    server,
    token,
    userId,
    timeoutMs = 5_000,
    fetchImpl = fetch,
    pageSize = DEFAULT_SCAN_PAGE_SIZE,
    maxPages = DEFAULT_MAX_SCAN_PAGES,
  } = args;
  if (!server || !token || !userId) {
    return { status: "forbidden", message: "Missing server, token, or userId" };
  }

  const cleanOrigin = server.replace(/\/+$/, "");
  if (unsupportedScanOrigins.has(cleanOrigin)) {
    return { status: "unsupported" };
  }

  googleSessionRequestToken(token, cleanOrigin);

  const cacheKey = userSpacesCacheKey(cleanOrigin, userId);
  const existing = getLru(userSpacesReplicaStore, cacheKey);
  const since = existing && existing.watermark > 0
    ? Math.max(0, existing.watermark - WATERMARK_OVERLAP_MS)
    : 0;
  const prefix = `usr:${userId}:sp:`;

  const collectedEntries: Array<{
    key: string;
    value: Record<string, any>;
    updatedAt: number;
    tombstone: boolean;
  }> = [];
  let cursor: string | null = null;
  let firstPageWatermark: number | null = null;
  let completedAllPages = false;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
      const params = new URLSearchParams({
        prefix,
        limit: String(pageSize),
      });
      if (since > 0) params.set("since", String(since));
      if (cursor) params.set("cursor", cursor);

      const response = await fetchImpl(
        `${cleanOrigin}${API_ENDPOINTS.DATABASE}/scan?${params.toString()}`,
        {
          method: "GET",
          ...(isGoogleAuthoritySession(token)
            ? { redirect: "error" as const, credentials: "omit" as const }
            : {}),
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
          },
          signal: controller.signal,
        },
      );

      if (response.status === 404 || response.status === 405 || response.status === 501) {
        addBoundedOrigin(cleanOrigin);
        return { status: "unsupported" };
      }

      if (response.status === 401 || response.status === 403) {
        userSpacesReplicaStore.delete(cacheKey);
        return {
          status: "forbidden",
          message: `Access denied scanning user spaces for ${userId} (${response.status})`,
        };
      }

      if (!response.ok) {
        return {
          status: "error",
          message: `db/scan failed on ${cleanOrigin} (${response.status})`,
        };
      }

      let payload: any;
      try {
        payload = await response.json();
      } catch {
        return {
          status: "error",
          message: `db/scan returned non-JSON payload on ${cleanOrigin}`,
        };
      }
      if (
        !payload ||
        typeof payload !== "object" ||
        payload.schemaVersion !== 1 ||
        !Array.isArray(payload.entries)
      ) {
        addBoundedOrigin(cleanOrigin);
        return { status: "unsupported" };
      }

      if (
        firstPageWatermark === null &&
        typeof payload.serverWatermark === "number" &&
        Number.isFinite(payload.serverWatermark)
      ) {
        firstPageWatermark = payload.serverWatermark;
      }

      for (const item of payload.entries) {
        collectedEntries.push(item);
      }

      if (payload.hasMore) {
        if (typeof payload.nextCursor !== "string" || !payload.nextCursor) {
          return {
            status: "error",
            message: `db/scan on ${cleanOrigin} reported hasMore without nextCursor`,
          };
        }
        cursor = payload.nextCursor;
      } else {
        completedAllPages = true;
        break;
      }
    }
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }

  if (!completedAllPages) {
    return {
      status: "error",
      message: `db/scan exceeded page budget (${maxPages} pages) for user ${userId}`,
    };
  }

  const replica: CachedUserSpacesReplica = existing ?? {
    watermark: 0,
    memberships: new Map(),
  };

  if (since === 0) {
    replica.memberships.clear();
  }

  for (const entry of collectedEntries) {
    if (!entry || typeof entry.key !== "string" || !entry.key.startsWith(prefix)) {
      continue;
    }
    const rawSpaceId = entry.key.slice(prefix.length);
    const normalizedSpaceId = normalizeSpaceId(rawSpaceId);
    if (!normalizedSpaceId) continue;
    const isDeleted = Boolean(entry.tombstone) || (entry.value ? isTombstoneRecord(entry.value) : false);
    if (!isDeleted && !entry.value) continue;
    if (isDeleted) {
      replica.memberships.delete(normalizedSpaceId);
    } else {
      replica.memberships.set(normalizedSpaceId, {
        ...(entry.value as SpaceMemberWithSpaceInfo),
        userId: typeof entry.value.userId === "string" ? entry.value.userId : userId,
        spaceId: normalizedSpaceId,
      });
    }
  }

  replica.watermark = Math.max(existing?.watermark ?? 0, firstPageWatermark ?? 0);
  setLru(userSpacesReplicaStore, cacheKey, replica, MAX_USER_SPACE_REPLICAS);

  return {
    status: "ok",
    memberships: Array.from(replica.memberships.values()),
  };
}
