// packages/create/space/spaceApiClient.ts
//
// Unified zero-dependency HTTP client for `/api/v1/spaces/*` (Wave 1B).
// Used by Web/Desktop actions to converge onto the same atomic server-owned
// Space CRUD & subresource endpoints already used by MCP and CLI.

import { googleSessionRequestToken, isGoogleAuthoritySession } from "core/googleSessionScope";
import { normalizeSpaceId } from "create/space/spaceKeys";
import { selectSpaceRemoteAuth } from "create/space/spaceAccess";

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
  const auth = selectSpaceRemoteAuth(state);
  const token = (options?.token ?? auth.token ?? "").trim();
  if (!token) return null;

  const candidates =
    options?.serverOrigin !== undefined ? [options.serverOrigin] : auth.servers;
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
  if (!path.startsWith("/") || path.startsWith("//")) {
    throw new SpaceApiError(400, "invalid_path", `Invalid Space API path "${path}".`);
  }

  const target = resolveSpaceApiTarget(state, options);
  if (!target) {
    throw new SpaceApiError(0, "no_server", "No authenticated server available for Space API.");
  }

  const requestUrl = `${target.serverOrigin}${path}`;
  const doFetch = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? SPACE_API_TIMEOUT_MS;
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
          ? (payload as { code?: string; error?: string; message?: string })
          : null;
      throw new SpaceApiError(
        response.status,
        typeof errObj?.code === "string" ? errObj.code : `http_${response.status}`,
        typeof errObj?.error === "string"
          ? errObj.error
          : typeof errObj?.message === "string"
            ? errObj.message
            : `Space API request failed with HTTP ${response.status}`,
      );
    }

    if (response.status === 204 || response.headers.get("content-length") === "0") {
      return { ok: true } as T;
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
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

const enc = (segment: string, fieldName = "segment"): string => {
  const trimmed = typeof segment === "string" ? segment.trim() : "";
  if (!trimmed) {
    throw new SpaceApiError(400, `invalid_${fieldName}`, `${fieldName} cannot be empty.`);
  }
  return encodeURIComponent(trimmed);
};

const sid = (rawSpaceId: string): string => {
  const normalized = normalizeSpaceId(typeof rawSpaceId === "string" ? rawSpaceId.trim() : "");
  if (!normalized) {
    throw new SpaceApiError(400, "invalid_spaceId", "spaceId cannot be empty.");
  }
  return encodeURIComponent(normalized);
};

export const spaceApiClient = {
  listSpaces: (state: any, opts?: SpaceApiCallOptions) =>
    callSpaceApi(state, "GET", "/api/v1/spaces", undefined, opts),

  createSpace: (
    state: any,
    input: { name: string; description?: string; visibility?: string; spaceId?: string },
    opts?: SpaceApiCallOptions,
  ) => callSpaceApi(state, "POST", "/api/v1/spaces", input, opts),

  updateSpace: (
    state: any,
    spaceId: string,
    input: { name?: string; description?: string; visibility?: string },
    opts?: SpaceApiCallOptions,
  ) => callSpaceApi(state, "PATCH", `/api/v1/spaces/${sid(spaceId)}`, input, opts),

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

  attachItem: (
    state: any,
    spaceId: string,
    input: { contentKey: string; type?: string; title?: string; categoryId?: string | null; pinned?: boolean },
    opts?: SpaceApiCallOptions,
  ) => callSpaceApi(state, "POST", `/api/v1/spaces/${sid(spaceId)}/items`, input, opts),

  patchItem: (
    state: any,
    spaceId: string,
    contentKey: string,
    input: { title?: string; categoryId?: string | null; pinned?: boolean },
    opts?: SpaceApiCallOptions,
  ) =>
    callSpaceApi(
      state,
      "PATCH",
      `/api/v1/spaces/${sid(spaceId)}/items/${enc(contentKey, "contentKey")}`,
      input,
      opts,
    ),

  moveItems: (
    state: any,
    input: { contentKeys: string[]; sourceSpaceId?: string; targetSpaceId: string | null; categoryId?: string },
    opts?: SpaceApiCallOptions,
  ) => callSpaceApi(state, "POST", "/api/v1/spaces/items/move", input, opts),

  unlinkItems: (
    state: any,
    spaceId: string,
    input: { contentKeys: string[] },
    opts?: SpaceApiCallOptions,
  ) => callSpaceApi(state, "POST", `/api/v1/spaces/${sid(spaceId)}/items/unlink`, input, opts),

  deleteItems: (
    state: any,
    input: { spaceId?: string; contentKeys: string[]; dryRun?: boolean },
    opts?: SpaceApiCallOptions,
  ) => callSpaceApi(state, "POST", "/api/v1/spaces/items/delete", input, opts),

  listCategories: (state: any, spaceId: string, opts?: SpaceApiCallOptions) =>
    callSpaceApi(state, "GET", `/api/v1/spaces/${sid(spaceId)}/categories`, undefined, opts),

  createCategory: (
    state: any,
    spaceId: string,
    input: { name: string; order?: number; categoryId?: string },
    opts?: SpaceApiCallOptions,
  ) => callSpaceApi(state, "POST", `/api/v1/spaces/${sid(spaceId)}/categories`, input, opts),

  updateCategory: (
    state: any,
    spaceId: string,
    categoryId: string,
    input: { name?: string; order?: number },
    opts?: SpaceApiCallOptions,
  ) =>
    callSpaceApi(
      state,
      "PATCH",
      `/api/v1/spaces/${sid(spaceId)}/categories/${enc(categoryId, "categoryId")}`,
      input,
      opts,
    ),

  deleteCategory: (state: any, spaceId: string, categoryId: string, opts?: SpaceApiCallOptions) =>
    callSpaceApi(
      state,
      "DELETE",
      `/api/v1/spaces/${sid(spaceId)}/categories/${enc(categoryId, "categoryId")}`,
      undefined,
      opts,
    ),

  listMembers: (state: any, spaceId: string, opts?: SpaceApiCallOptions) =>
    callSpaceApi(state, "GET", `/api/v1/spaces/${sid(spaceId)}/members`, undefined, opts),

  addMember: (
    state: any,
    spaceId: string,
    input: { targetUserId: string; role?: string },
    opts?: SpaceApiCallOptions,
  ) => callSpaceApi(state, "POST", `/api/v1/spaces/${sid(spaceId)}/members`, input, opts),

  removeMember: (state: any, spaceId: string, memberUserId: string, opts?: SpaceApiCallOptions) =>
    callSpaceApi(
      state,
      "DELETE",
      `/api/v1/spaces/${sid(spaceId)}/members/${enc(memberUserId, "memberUserId")}`,
      undefined,
      opts,
    ),
};
