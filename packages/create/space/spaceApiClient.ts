// packages/create/space/spaceApiClient.ts
//
// Unified zero-dependency HTTP client for Space read & compound command endpoints
// (`/api/v1/spaces/*`), plus shared transport (`callSpaceApi`, `canUseRemoteSpaceApi`,
// `SpaceApiError`) reused by C1+ `POST /api/v1/db/mutate` (`dbMutateClient.ts`).

import { getRuntimeServerSnapshot } from "app-contracts/storeRuntimeServer";
import {
  googleSessionRequestToken,
  isGoogleAuthoritySession,
  scopeGoogleSessionServers,
} from "core/googleSessionScope";
import { normalizeSpaceId } from "create/space/spaceKeys";
import { getAllServers } from "database/actions/common";
import * as identitySelectors from "identity/selectors";

export const SPACE_API_TIMEOUT_MS = 10_000;

export class SpaceApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "SpaceApiError";
    this.status = status;
    this.code = code;
  }
}

export interface SpaceApiCallOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  serverOrigin?: string;
  token?: string;
}

function isDesktopEmbeddedOrigin(origin: string): boolean {
  if (typeof window === "undefined") return false;
  const shellWindow = window as Window & { __NOLO_EMBEDDED_RUNTIME__?: boolean };
  if (shellWindow.__NOLO_EMBEDDED_RUNTIME__ !== true) return false;
  const runtimeOrigin = shellWindow.location?.origin?.replace(/\/+$/, "");
  return Boolean(runtimeOrigin && origin === runtimeOrigin);
}

function resolveSpaceApiTarget(
  state: any,
  options?: SpaceApiCallOptions,
): { token: string; serverOrigin: string } | null {
  const rawToken =
    options?.token ??
    (typeof identitySelectors.selectIdentityToken === "function"
      ? identitySelectors.selectIdentityToken(state)
      : null);
  const token = (rawToken ?? "").trim();
  if (!token) return null;

  let candidates: string[];
  if (options?.serverOrigin !== undefined) {
    candidates = [options.serverOrigin];
  } else {
    const { currentServer } = getRuntimeServerSnapshot(state);
    candidates = scopeGoogleSessionServers(
      token,
      currentServer,
      getAllServers(currentServer),
    );
  }
  for (const raw of candidates) {
    if (typeof raw !== "string") continue;
    const normalized = raw.trim().replace(/\/+$/, "");
    if (!normalized) continue;
    if (isDesktopEmbeddedOrigin(normalized)) continue;
    return { token, serverOrigin: normalized };
  }
  return null;
}

export function canUseRemoteSpaceApi(state: any, options?: SpaceApiCallOptions): boolean {
  return resolveSpaceApiTarget(state, options) !== null;
}

export async function callSpaceApi<T = Record<string, any>>(
  state: any,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: Record<string, unknown>,
  options?: SpaceApiCallOptions,
): Promise<T> {
  if (!path.startsWith("/") || path.startsWith("//") || path.startsWith("/\\")) {
    throw new SpaceApiError(400, "invalid_path", `Invalid Space API path "${path}".`);
  }

  const target = resolveSpaceApiTarget(state, options);
  if (!target) {
    throw new SpaceApiError(0, "no_server", "No authenticated server available for Space API.");
  }

  const requestUrl = `${target.serverOrigin}${path}`;
  const doFetch = options?.fetchImpl ?? fetch;
  const rawTimeoutMs = options?.timeoutMs;
  const timeoutMs =
    typeof rawTimeoutMs === "number" && Number.isFinite(rawTimeoutMs) && rawTimeoutMs > 0
      ? rawTimeoutMs
      : SPACE_API_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const requestToken = googleSessionRequestToken(target.token, requestUrl);
    const response = await doFetch(requestUrl, {
      method,
      ...(isGoogleAuthoritySession(target.token)
        ? { redirect: "error" as const, credentials: "omit" as const }
        : {}),
      headers: {
        Authorization: `Bearer ${requestToken}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal,
    });

    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      const errObj =
        payload && typeof payload === "object"
          ? (payload as { code?: unknown; error?: unknown; message?: unknown })
          : null;
      const nestedErr =
        errObj?.error && typeof errObj.error === "object"
          ? (errObj.error as { code?: unknown; message?: unknown })
          : null;
      const code =
        typeof errObj?.code === "string"
          ? errObj.code
          : typeof nestedErr?.code === "string"
            ? nestedErr.code
            : `http_${response.status}`;
      const message =
        typeof errObj?.error === "string"
          ? errObj.error
          : typeof nestedErr?.message === "string"
            ? nestedErr.message
            : typeof errObj?.message === "string"
              ? errObj.message
              : `Space API request failed with HTTP ${response.status}`;
      throw new SpaceApiError(response.status, code, message);
    }

    if (response.status === 204 || response.headers.get("content-length") === "0") {
      return { ok: true } as T;
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch (err) {
      if (controller.signal.aborted || (err as { name?: string })?.name === "AbortError") {
        throw err;
      }
      throw new SpaceApiError(
        response.status,
        "invalid_response",
        "Space API returned a non-JSON response.",
      );
    }
    if (!payload || typeof payload !== "object") {
      throw new SpaceApiError(
        response.status,
        "invalid_response",
        "Space API returned an unexpected payload.",
      );
    }

    return payload as T;
  } catch (err) {
    if (err instanceof SpaceApiError) throw err;
    if (controller.signal.aborted || (err as { name?: string })?.name === "AbortError") {
      throw new SpaceApiError(0, "timeout", `Space API request timed out after ${timeoutMs}ms.`);
    }
    throw new SpaceApiError(
      0,
      "network_error",
      err instanceof Error ? err.message : String(err),
    );
  } finally {
    clearTimeout(timer);
  }
}

const sid = (rawSpaceId: string): string => {
  const normalized = normalizeSpaceId(typeof rawSpaceId === "string" ? rawSpaceId.trim() : "");
  if (!normalized) {
    throw new SpaceApiError(400, "invalid_spaceId", "spaceId cannot be empty.");
  }
  return encodeURIComponent(normalized);
};

/**
 * Space read queries & strong-constraint compound commands only.
 * Lightweight single/batch mutations (`meta`, `cat`, `item`, `mem`) go through
 * C1+ `mutateDbOps` (`POST /api/v1/db/mutate`) in `./dbMutateClient`.
 */
export const spaceApiClient = {
  listSpaces: (state: any, opts?: SpaceApiCallOptions) =>
    callSpaceApi(state, "GET", "/api/v1/spaces", undefined, opts),

  createSpace: (
    state: any,
    input: { name: string; description?: string; visibility?: string; spaceId?: string },
    opts?: SpaceApiCallOptions,
  ) => callSpaceApi(state, "POST", "/api/v1/spaces", input, opts),

  deleteSpace: (
    state: any,
    spaceId: string,
    input: { itemDisposition: "unlink" | "move" | "delete"; targetSpaceId?: string; dryRun?: boolean },
    opts?: SpaceApiCallOptions,
  ) => callSpaceApi(state, "POST", `/api/v1/spaces/${sid(spaceId)}/delete`, input, opts),

  mergeSpaces: (
    state: any,
    input: { sourceSpaceIds: string[]; targetSpaceId: string; dryRun?: boolean },
    opts?: SpaceApiCallOptions,
  ) => callSpaceApi(state, "POST", "/api/v1/spaces/merge", input, opts),

  listItems: (state: any, spaceId: string, opts?: SpaceApiCallOptions) =>
    callSpaceApi(state, "GET", `/api/v1/spaces/${sid(spaceId)}/items`, undefined, opts),

  moveItems: (
    state: any,
    input: { contentKeys: string[]; sourceSpaceId?: string; targetSpaceId: string | null; categoryId?: string },
    opts?: SpaceApiCallOptions,
  ) => callSpaceApi(state, "POST", "/api/v1/spaces/items/move", input, opts),

  deleteItems: (
    state: any,
    input: { spaceId?: string; contentKeys: string[]; dryRun?: boolean },
    opts?: SpaceApiCallOptions,
  ) => callSpaceApi(state, "POST", "/api/v1/spaces/items/delete", input, opts),

  listCategories: (state: any, spaceId: string, opts?: SpaceApiCallOptions) =>
    callSpaceApi(state, "GET", `/api/v1/spaces/${sid(spaceId)}/categories`, undefined, opts),

  listMembers: (state: any, spaceId: string, opts?: SpaceApiCallOptions) =>
    callSpaceApi(state, "GET", `/api/v1/spaces/${sid(spaceId)}/members`, undefined, opts),
};
