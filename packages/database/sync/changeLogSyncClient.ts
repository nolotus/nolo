// packages/database/sync/changeLogSyncClient.ts
//
// A2-Thin Phase 1B: Cross-platform (Web / RN / Desktop / CLI) incremental sync
// client consuming `GET /api/v1/sync/changes` with monotonic `afterSeq` cursors.

import { AUTH_TOKEN_DEVICE_ID_RE } from "core/authToken";
import { DataType } from "create/types";
import { inferTypeFromDbKey } from "../keys";
import {
  parseHomeMovedResponse,
  writeStandbyServers,
  type HomeMovedDirective,
} from "./homeAuthorityClient";
import { notifyDeviceRevokedListeners } from "./deviceRevokedBus";

export interface SyncCursorStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface StoredChangeLogCursor {
  seq: number;
  epoch: number;
  updatedAt: number;
}

export interface RemoteChangeLogEntry {
  key: string;
  op: "put" | "tombstone";
  seq: number;
  epoch: number;
  ts: number;
  tombstone: boolean;
  value?: unknown;
}

export interface RemoteChangeLogResponse {
  ok: boolean;
  schemaVersion?: number;
  stream?: string;
  epoch?: number;
  afterSeq?: number;
  latestSeq?: number;
  hasMore?: boolean;
  entries?: RemoteChangeLogEntry[];
  authorityServer?: string;
  authorityEpoch?: string;
  standbyServers?: string[];
}

export type StreamHeadResult =
  | { ok: true; seq: number; epoch: number; standbyServers?: string[] }
  | { ok: false; unsupported?: boolean; status?: number; homeMoved?: HomeMovedDirective };

export type IncrementalUserChangesResult<TItem extends Record<string, any> = Record<string, any>> =
  | {
      status: "ok";
      items: TItem[];
      latestSeq: number;
      epoch: number;
      pagesFetched: number;
    }
  | {
      status: "resync_required";
      reason: "epoch_mismatch" | "too_many_changes";
    }
  | {
      status: "home_moved";
      directive: HomeMovedDirective;
    }
  | {
      status: "unsupported";
    }
  | {
      status: "error";
      httpStatus?: number;
    };

/**
 * DataTypes fully backed by `chg:usr:{userId}:*` pointers.
 * DataType.APP is intentionally excluded in Phase 1B because `query.ts` merges
 * `listManagedCatalogUserDataRecords` (managed/git app authority keys).
 */
const CHANGE_LOG_USER_STREAM_TYPES: ReadonlySet<string> = new Set([
  DataType.DIALOG,
  DataType.DOC,
  DataType.IMAGE,
  DataType.FILE,
  DataType.TABLE,
  DataType.AGENT,
]);

const CURSOR_PREFIX = "nolo-chg-cursor:v1";
const DEFAULT_PAGE_LIMIT = 200;
const DEFAULT_MAX_PAGES = 5;

// Session-scoped cache of server origins that returned 404/405 for `/api/v1/sync/changes`
// so older self-hosted nodes degrade immediately without repeated 404 probes.
const unsupportedOrigins = new Set<string>();
const CLIENT_DEVICE_ID_KEY = "nolo:auth:device-id:v1";

function detectLazyDevicePlatform(): "ios" | "android" | "web" | "desktop" | "cli" {
  const hasWindow = typeof navigator !== "undefined" && typeof window !== "undefined";
  const ua = typeof navigator !== "undefined" ? String(navigator.userAgent ?? "") : "";
  const isDesktop =
    typeof window !== "undefined" &&
    (Boolean((window as unknown as { __electrobun?: unknown }).__electrobun) || /NoloDesktop/i.test(ua));
  if (isDesktop) return "desktop";
  if (!hasWindow) return "cli";
  if (/iPhone|iPad|iPod/i.test(ua)) return "ios";
  if (/Android/i.test(ua)) return "android";
  return "web";
}

function generateLazyDeviceId(): string {
  const platform = detectLazyDevicePlatform();
  try {
    if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
      const bytes = new Uint8Array(8);
      crypto.getRandomValues(bytes);
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
      return `dev_${platform}_${hex}`;
    }
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return `dev_${platform}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    }
  } catch {
    // Fallback below
  }
  const fallback = `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`.padEnd(16, "0").slice(0, 16);
  return `dev_${platform}_${fallback}`;
}

function readClientDeviceIdBestEffort(): string | null {
  try {
    const storage = (globalThis as { localStorage?: Storage }).localStorage;
    const raw = storage?.getItem?.(CLIENT_DEVICE_ID_KEY)?.trim();
    return raw && AUTH_TOKEN_DEVICE_ID_RE.test(raw) ? raw : null;
  } catch {
    return null;
  }
}

function getOrCreateClientDeviceIdBestEffort(): string | null {
  const existing = readClientDeviceIdBestEffort();
  if (existing) return existing;
  try {
    const storage = (globalThis as { localStorage?: Storage }).localStorage;
    if (storage && typeof storage.setItem === "function") {
      const generated = generateLazyDeviceId();
      storage.setItem(CLIENT_DEVICE_ID_KEY, generated);
      return generated;
    }
    return null;
  } catch {
    return null;
  }
}

function buildSyncAuthHeaders(authToken: string, explicitDeviceId?: string): Record<string, string> {
  const trimmedExplicit = explicitDeviceId?.trim();
  const deviceId =
    trimmedExplicit && AUTH_TOKEN_DEVICE_ID_RE.test(trimmedExplicit)
      ? trimmedExplicit
      : getOrCreateClientDeviceIdBestEffort();
  return deviceId
    ? { Authorization: `Bearer ${authToken}`, "X-Nolo-Device-Id": deviceId }
    : { Authorization: `Bearer ${authToken}` };
}

async function notifyIfDeviceRevoked401(res: Response, explicitDeviceId?: string): Promise<void> {
  if (res.status !== 401) return;
  try {
    const reader = typeof res.clone === "function" ? res.clone() : res;
    if (typeof reader.json !== "function") return;
    const body = (await reader.json()) as {
      code?: string;
      deviceId?: string;
      wipeLocalCache?: boolean;
    } | null;
    if (body?.code === "DEVICE_REVOKED") {
      const bodyDeviceId = typeof body.deviceId === "string" ? body.deviceId.trim() : "";
      const targetDeviceId =
        bodyDeviceId || explicitDeviceId?.trim() || readClientDeviceIdBestEffort();
      if (targetDeviceId) {
        notifyDeviceRevokedListeners({
          deviceId: targetDeviceId,
          wipeLocalCache: body.wipeLocalCache !== false,
          revokedAt: Date.now(),
        });
      }
    }
  } catch {
    // Non-JSON 401 body; ignore
  }
}

export function resetUnsupportedSyncOriginsForTest(): void {
  unsupportedOrigins.clear();
}

function normalizeSyncOrigin(serverOrigin: string): string {
  return String(serverOrigin ?? "").trim().replace(/\/+$/, "");
}

export function isEligibleForUserChangeLogSync(
  types: readonly string[],
  queryUserId: string,
  currentUserId?: string | null,
): boolean {
  if (!types || types.length === 0) return false;
  const qid = String(queryUserId ?? "").trim();
  const cid = String(currentUserId ?? "").trim();
  if (!qid || !cid || qid === "local" || qid === "undefined" || qid !== cid) {
    return false;
  }
  return types.every((t) => CHANGE_LOG_USER_STREAM_TYPES.has(t));
}

function getDefaultStorage(): SyncCursorStorage | null {
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Restricted storage environment (SSR / private mode)
  }
  return null;
}

export function hasChangeLogCursorStorage(
  storage: SyncCursorStorage | null = getDefaultStorage(),
): boolean {
  return storage !== null;
}

function buildChangeLogCursorKey(params: {
  serverOrigin: string;
  stream: "user" | "space";
  streamId: string;
  scopeKey?: string;
}): string {
  const origin = normalizeSyncOrigin(params.serverOrigin);
  const scope = params.scopeKey && params.scopeKey.trim() ? params.scopeKey.trim() : "all";
  return `${CURSOR_PREFIX}:${origin}:${params.stream}:${params.streamId}:${scope}`;
}

export function readChangeLogCursor(
  params: {
    serverOrigin: string;
    stream: "user" | "space";
    streamId: string;
    scopeKey?: string;
  },
  storage: SyncCursorStorage | null = getDefaultStorage(),
): StoredChangeLogCursor | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(buildChangeLogCursorKey(params));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredChangeLogCursor>;
    if (
      typeof parsed.seq === "number" &&
      Number.isSafeInteger(parsed.seq) &&
      parsed.seq >= 0 &&
      typeof parsed.epoch === "number" &&
      Number.isSafeInteger(parsed.epoch) &&
      parsed.epoch >= 1
    ) {
      return {
        seq: parsed.seq,
        epoch: parsed.epoch,
        updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0,
      };
    }
  } catch {
    // Ignore malformed cursor
  }
  return null;
}

export function writeChangeLogCursor(
  params: {
    serverOrigin: string;
    stream: "user" | "space";
    streamId: string;
    scopeKey?: string;
    seq: number;
    epoch: number;
  },
  storage: SyncCursorStorage | null = getDefaultStorage(),
): void {
  if (!storage) return;
  if (!Number.isSafeInteger(params.seq) || params.seq < 0) return;
  if (!Number.isSafeInteger(params.epoch) || params.epoch < 1) return;
  try {
    const existing = readChangeLogCursor(params, storage);
    // Monotonic within the same epoch: never regress cursor across concurrent hooks/tabs
    if (existing && existing.epoch === params.epoch && existing.seq > params.seq) {
      return;
    }
    const payload: StoredChangeLogCursor = {
      seq: params.seq,
      epoch: params.epoch,
      updatedAt: Date.now(),
    };
    storage.setItem(buildChangeLogCursorKey(params), JSON.stringify(payload));
  } catch {
    // Best-effort persistence
  }
}

export function clearChangeLogCursor(
  params: {
    serverOrigin: string;
    stream: "user" | "space";
    streamId: string;
    scopeKey?: string;
  },
  storage: SyncCursorStorage | null = getDefaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(buildChangeLogCursorKey(params));
  } catch {
    // Best-effort cleanup
  }
}

export async function fetchStreamHeadSeq(params: {
  serverOrigin: string;
  authToken?: string | null;
  stream: "user" | "space";
  spaceId?: string;
  fetchImpl?: typeof fetch;
}): Promise<StreamHeadResult> {
  const origin = normalizeSyncOrigin(params.serverOrigin);
  if (!origin || !params.authToken) return { ok: false };
  if (unsupportedOrigins.has(origin)) return { ok: false, unsupported: true };

  const qs = new URLSearchParams({ stream: params.stream, headOnly: "1" });
  if (params.stream === "space" && params.spaceId) {
    qs.set("spaceId", params.spaceId);
  }
  const doFetch = params.fetchImpl ?? fetch;
  const signal =
    typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
      ? AbortSignal.timeout(1500)
      : undefined;
  try {
    const res = await doFetch(`${origin}/api/v1/sync/changes?${qs.toString()}`, {
      method: "GET",
      headers: buildSyncAuthHeaders(params.authToken),
      ...(signal ? { signal } : {}),
    });
    if (res.status === 404 || res.status === 405) {
      unsupportedOrigins.add(origin);
      return { ok: false, unsupported: true, status: res.status };
    }
    if (res.status === 409) {
      const moved = parseHomeMovedResponse(409, await res.json().catch(() => null));
      if (moved) {
        if (moved.standbyServers.length > 0) writeStandbyServers(moved.authorityServer, moved.standbyServers);
        return { ok: false, status: 409, homeMoved: moved };
      }
      return { ok: false, status: 409 };
    }
    if (!res.ok) {
      await notifyIfDeviceRevoked401(res);
      return { ok: false, status: res.status };
    }
    const body = (await res.json()) as RemoteChangeLogResponse;
    if (Array.isArray(body?.standbyServers)) {
      writeStandbyServers(origin, body.standbyServers);
    }
    if (
      !body?.ok ||
      typeof body.latestSeq !== "number" ||
      !Number.isSafeInteger(body.latestSeq) ||
      body.latestSeq < 0
    ) {
      return { ok: false };
    }
    const epoch =
      typeof body.epoch === "number" && Number.isSafeInteger(body.epoch) && body.epoch >= 1
        ? body.epoch
        : 1;
    return {
      ok: true,
      seq: body.latestSeq,
      epoch,
      ...(Array.isArray(body.standbyServers) ? { standbyServers: body.standbyServers } : {}),
    };
  } catch {
    return { ok: false };
  }
}

function resolveEntryDataType(entry: RemoteChangeLogEntry): string | null {
  // Automation records share `agent-` prefix physically but are not DataType.AGENT
  if (entry.key.startsWith("agent-automation-")) return null;
  const val = entry.value;
  if (val && typeof val === "object" && !Array.isArray(val)) {
    const explicitType = (val as Record<string, unknown>).type;
    if (typeof explicitType === "string" && explicitType.trim()) {
      return explicitType.trim();
    }
  }
  return inferTypeFromDbKey(entry.key);
}

function materializeEntryItem(
  entry: RemoteChangeLogEntry,
  resolvedType: string,
  serverOrigin: string,
): Record<string, any> | null {
  const val = entry.value;
  if (val && typeof val === "object" && !Array.isArray(val)) {
    const rec = val as Record<string, any>;
    const normalized: Record<string, any> = {
      ...rec,
      dbKey: typeof rec.dbKey === "string" && rec.dbKey ? rec.dbKey : entry.key,
      type: typeof rec.type === "string" && rec.type ? rec.type : resolvedType,
      serverOrigin,
    };
    if (entry.tombstone && !normalized.deletedAt) {
      const ts = entry.ts > 0 ? entry.ts : Date.now();
      normalized.deletedAt = ts;
      normalized.isDeleted = true;
      if (!normalized.updatedAt) normalized.updatedAt = ts;
    }
    return normalized;
  }

  // Hard-deleted (forcePurge) record: synthesize a tombstone so local UI & cache drop it
  if (entry.tombstone) {
    const ts = entry.ts > 0 ? entry.ts : Date.now();
    return {
      dbKey: entry.key,
      id: entry.key,
      type: resolvedType,
      deletedAt: ts,
      updatedAt: ts,
      isDeleted: true,
      serverOrigin,
    };
  }

  return null;
}

export async function fetchIncrementalUserChanges<
  TItem extends Record<string, any> = Record<string, any>,
>(params: {
  serverOrigin: string;
  authToken?: string | null;
  afterSeq: number;
  expectedEpoch?: number;
  types: readonly string[];
  limit?: number;
  maxPages?: number;
  fetchImpl?: typeof fetch;
}): Promise<IncrementalUserChangesResult<TItem>> {
  const origin = normalizeSyncOrigin(params.serverOrigin);
  if (!origin || !params.authToken) return { status: "error" };
  if (unsupportedOrigins.has(origin)) return { status: "unsupported" };

  const typeSet = new Set(params.types);
  const rawLimit =
    typeof params.limit === "number" && Number.isFinite(params.limit)
      ? params.limit
      : DEFAULT_PAGE_LIMIT;
  const limit = Math.max(1, Math.min(500, Math.floor(rawLimit)));
  const rawMaxPages =
    typeof params.maxPages === "number" && Number.isFinite(params.maxPages)
      ? params.maxPages
      : DEFAULT_MAX_PAGES;
  const maxPages = Math.max(1, Math.min(100, Math.floor(rawMaxPages)));
  const doFetch = params.fetchImpl ?? fetch;

  let cursorSeq =
    typeof params.afterSeq === "number" && Number.isFinite(params.afterSeq)
      ? Math.max(0, Math.floor(params.afterSeq))
      : 0;
  let latestEpoch = params.expectedEpoch ?? 1;
  let pagesFetched = 0;
  const dedupByKey = new Map<string, TItem>();

  while (pagesFetched < maxPages) {
    const qs = new URLSearchParams({
      stream: "user",
      afterSeq: String(cursorSeq),
      limit: String(limit),
      includeValues: "1",
    });
    const signal =
      typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(15_000)
        : undefined;
    let res: Response;
    try {
      res = await doFetch(`${origin}/api/v1/sync/changes?${qs.toString()}`, {
        method: "GET",
        headers: buildSyncAuthHeaders(params.authToken),
        ...(signal ? { signal } : {}),
      });
    } catch {
      return { status: "error" };
    }

    if (res.status === 404 || res.status === 405) {
      unsupportedOrigins.add(origin);
      return { status: "unsupported" };
    }
    if (res.status === 409) {
      const moved = parseHomeMovedResponse(409, await res.json().catch(() => null));
      if (moved) {
        if (moved.standbyServers.length > 0) writeStandbyServers(moved.authorityServer, moved.standbyServers);
        return { status: "home_moved", directive: moved };
      }
      return { status: "error", httpStatus: 409 };
    }
    if (!res.ok) {
      await notifyIfDeviceRevoked401(res);
      return { status: "error", httpStatus: res.status };
    }

    let body: RemoteChangeLogResponse;
    try {
      body = (await res.json()) as RemoteChangeLogResponse;
    } catch {
      return { status: "error" };
    }

    if (
      !body?.ok ||
      typeof body.latestSeq !== "number" ||
      !Number.isSafeInteger(body.latestSeq) ||
      body.latestSeq < 0 ||
      !Array.isArray(body.entries)
    ) {
      return { status: "error" };
    }
    if (Array.isArray(body.standbyServers)) {
      writeStandbyServers(origin, body.standbyServers);
    }

    const pageEpoch =
      typeof body.epoch === "number" && Number.isSafeInteger(body.epoch) && body.epoch >= 1
        ? body.epoch
        : 1;
    if (params.expectedEpoch !== undefined && pageEpoch !== params.expectedEpoch) {
      return { status: "resync_required", reason: "epoch_mismatch" };
    }
    latestEpoch = pageEpoch;
    pagesFetched += 1;

    for (const entry of body.entries) {
      if (!entry || typeof entry.key !== "string") continue;
      const resolvedType = resolveEntryDataType(entry);
      if (!resolvedType || !typeSet.has(resolvedType)) continue;
      const materialized = materializeEntryItem(entry, resolvedType, origin);
      if (materialized) {
        dedupByKey.set(entry.key, materialized as TItem);
      }
    }

    const prevCursorSeq = cursorSeq;
    const nextSeq = Math.max(cursorSeq, body.latestSeq);
    const hasMore = body.hasMore === true;
    cursorSeq = nextSeq;

    if (!hasMore) {
      return {
        status: "ok",
        items: Array.from(dedupByKey.values()),
        latestSeq: cursorSeq,
        epoch: latestEpoch,
        pagesFetched,
      };
    }

    // Defensive guard against non-advancing pagination on any page
    if (body.entries.length === 0 && nextSeq <= prevCursorSeq) {
      break;
    }
  }

  return { status: "resync_required", reason: "too_many_changes" };
}

export interface SyncHintEvent {
  kind: "user" | "space";
  id: string;
  seq: number;
  epoch: number;
}

/**
 * Parses a ~50-byte `sync_hint` SSE payload (`{ s: "u" | "sp", id, seq, ep }`).
 */
export function parseSyncHintEvent(raw: unknown): SyncHintEvent | null {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const rec = obj as Record<string, unknown>;
  const kind = rec.s === "u" ? "user" : rec.s === "sp" ? "space" : null;
  const id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : null;
  const seq = typeof rec.seq === "number" && Number.isSafeInteger(rec.seq) && rec.seq >= 0 ? rec.seq : null;
  const epoch = typeof rec.ep === "number" && Number.isSafeInteger(rec.ep) && rec.ep >= 1 ? rec.ep : null;
  if (!kind || !id || seq === null || epoch === null) return null;
  return { kind, id, seq, epoch };
}

/**
 * Returns true when an incoming `sync_hint` indicates the local cursor is behind
 * or on a different epoch and should trigger an immediate O(delta) sync catch-up.
 */
export function shouldTriggerSyncFromHint(
  hint: SyncHintEvent,
  cursor: { seq: number; epoch: number } | null | undefined,
): boolean {
  if (!cursor) return true;
  if (hint.epoch !== cursor.epoch) return true;
  return hint.seq > cursor.seq;
}
