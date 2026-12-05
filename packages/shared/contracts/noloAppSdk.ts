import {
  APP_RUNTIME_DEFAULT_TIMEOUT_MS,
  APP_RUNTIME_MAX_PAYLOAD_BYTES,
  APP_RUNTIME_PROTOCOL_VERSION,
  safeParseAppRuntimeResponse,
  utf8ByteLength,
  type AppRuntimeResourceKind,
  type AppSdkOperation,
} from "./appRuntimeProtocol";

/**
 * Lightweight, cross-platform Nolo App SDK (Phase 2B + 3B).
 *
 * - Pure JS/TS, Promise + JSON/Binary + AbortSignal + structured NoloSdkError.
 * - Zero React, Redux, DOM, or Node-only dependencies.
 * - Zero hardcoded hostnames (works identically on Local, Cloud, and Self-hosted).
 * - One public contract across MessagePort, HTTP, and Mock transports:
 *   `nolo.table(alias)`, `nolo.page(alias)`, `nolo.attachment(alias)`.
 */
export class NoloSdkError extends Error {
  readonly code: string;
  readonly status?: number;
  readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, status?: number, details?: Record<string, unknown>) {
    super(message);
    this.name = "NoloSdkError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export interface NoloSdkCallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface NoloTableDescribeResult {
  alias: string;
  title: string;
  schemaVersion: number;
  columns: Array<Record<string, unknown>>;
  indexes: Array<{
    id: string;
    name?: string;
    columns: string[];
    unique: boolean;
    status: string;
    generation: number;
  }>;
  jsonSchema: Record<string, unknown>;
  capabilities: {
    effectiveOperations: string[];
    supportsProtectedRevision: boolean;
  };
}

export interface NoloTableRowItem {
  rowId: string;
  revision: string;
  createdAt?: string;
  updatedAt?: string;
  [field: string]: unknown;
}

export interface NoloTableQueryParams {
  filters?: Record<string, unknown>;
  range?: Record<string, { gte?: unknown; gt?: unknown; lte?: unknown; lt?: unknown }>;
  sortBy?: string;
  sortOrder?: "asc" | "desc";
  limit?: number;
  cursor?: string;
  columns?: string[];
}

export interface NoloTableQueryResult {
  items: NoloTableRowItem[];
  returned: number;
  scanned: number;
  scanTruncated: boolean;
  complete: boolean;
  totalIsExact: boolean;
  nextCursor?: string;
  queryStrategy: string;
}

export interface NoloTableWriteOptions extends NoloSdkCallOptions {
  expectedRevision?: string;
  mutationId?: string;
  createOnly?: boolean;
}

export interface NoloTableMutationResult {
  rowId: string;
  revision: string;
  row: NoloTableRowItem;
  idempotentReplay?: boolean;
}

export interface NoloTableUpsertParams {
  uniqueBy: string[];
  rows: Array<Record<string, unknown>>;
  updateExisting?: boolean;
}

export interface NoloTableUpsertResult {
  uniqueEnforced: boolean;
  items: Array<{ index: number; mode: "insert" | "update"; rowId: string }>;
}

export interface NoloPageReadResult {
  alias: string;
  title: string;
  revision: string;
  contentFormat: "markdown" | "structured";
  markdown?: string;
  structuredContent?: unknown[];
  updatedAt?: string;
}

export interface NoloPageAppendParams {
  markdown: string;
  expectedRevision: string;
  mutationId: string;
}

export interface NoloPageAppendResult {
  revision: string;
  title: string;
  markdown?: string;
}

export interface NoloSpaceQueryParams {
  /** 1..100 (default 20). */
  limit?: number;
}

export interface NoloSpaceDocumentItem {
  contentKey: string;
  title: string;
  categoryId: string | null;
  categoryName: string | null;
  updatedAt: number;
}

export interface NoloSpaceQueryResult {
  alias: string;
  items: NoloSpaceDocumentItem[];
}

export interface NoloSpaceGetResult {
  alias: string;
  contentKey: string;
  title: string;
  categoryId: string | null;
  categoryName: string | null;
  markdown: string;
  updatedAt: number;
}

export interface NoloAttachmentDescribeResult {
  alias: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  isActiveContent: boolean;
  updatedAt?: string;
}

export interface NoloAttachmentReadResult {
  metadata: NoloAttachmentDescribeResult;
  /** Raw binary bytes (ArrayBuffer — NEVER Base64 JSON). */
  bytes: ArrayBuffer;
}

export interface NoloAppRuntimeTransport {
  invoke<T = unknown>(
    alias: string,
    operation: AppSdkOperation,
    payload: Record<string, unknown>,
    options?: NoloSdkCallOptions & { resourceKind?: AppRuntimeResourceKind },
  ): Promise<T>;
  close?(): void;
}

export interface NoloTableClient {
  describe(options?: NoloSdkCallOptions): Promise<NoloTableDescribeResult>;
  query(params?: NoloTableQueryParams, options?: NoloSdkCallOptions): Promise<NoloTableQueryResult>;
  get(rowId: string, options?: NoloSdkCallOptions): Promise<NoloTableRowItem>;
  insert(values: Record<string, unknown>, options?: NoloTableWriteOptions): Promise<NoloTableMutationResult>;
  update(
    rowId: string,
    changes: Record<string, unknown>,
    options?: NoloTableWriteOptions,
  ): Promise<NoloTableMutationResult>;
  upsert(params: NoloTableUpsertParams, options?: NoloSdkCallOptions): Promise<NoloTableUpsertResult>;
}

export interface NoloPageClient {
  read(params?: { format?: "markdown" | "structured" }, options?: NoloSdkCallOptions): Promise<NoloPageReadResult>;
  append(params: NoloPageAppendParams, options?: NoloSdkCallOptions): Promise<NoloPageAppendResult>;
}

/** Read-only Space document collection client (`kind: "space"` binding). */
export interface NoloSpaceClient {
  query(params?: NoloSpaceQueryParams, options?: NoloSdkCallOptions): Promise<NoloSpaceQueryResult>;
  get(contentKey: string, options?: NoloSdkCallOptions): Promise<NoloSpaceGetResult>;
}

export interface NoloAttachmentClient {
  describe(options?: NoloSdkCallOptions): Promise<NoloAttachmentDescribeResult>;
  read(options?: NoloSdkCallOptions): Promise<NoloAttachmentReadResult>;
}

export interface NoloAgentRunParams {
  prompt: string;
  idempotencyKey?: string;
  inputRefs?: ReadonlyArray<Record<string, unknown>>;
  metadata?: Record<string, unknown>;
}

export interface NoloAgentClient {
  run<T = Record<string, unknown>>(params: NoloAgentRunParams, options?: NoloSdkCallOptions): Promise<T>;
  get<T = Record<string, unknown>>(runId: string, options?: NoloSdkCallOptions): Promise<T>;
  cancel<T = Record<string, unknown>>(runId: string, options?: NoloSdkCallOptions): Promise<T>;
}

/**
 * Minimal app-scoped identity projection (Phase 6A Section D.14).
 * Never exposes raw account userId, email, phone, tokens, or secrets.
 */
export interface NoloAppUser {
  subject: string;
  displayName?: string;
  avatarUrl?: string;
}

export interface NoloAuthClient {
  getUser(options?: NoloSdkCallOptions): Promise<NoloAppUser | null>;
}

export interface NoloAppSdk {
  auth: NoloAuthClient;
  table(alias: string): NoloTableClient;
  page(alias: string): NoloPageClient;
  attachment(alias: string): NoloAttachmentClient;
  space(alias: string): NoloSpaceClient;
  agent(alias: string): NoloAgentClient;
  close(): void;
}

export function createNoloAppSdk(config: { transport: NoloAppRuntimeTransport }): NoloAppSdk {
  const { transport } = config;
  return {
    auth: {
      getUser: (options) =>
        transport.invoke<NoloAppUser | null>("self", "getUser", {}, { ...options, resourceKind: "auth" }),
    },
    table(alias: string): NoloTableClient {
      return {
        describe: (options) => transport.invoke(alias, "describe", {}, { ...options, resourceKind: "table" }),
        query: (params = {}, options) =>
          transport.invoke(alias, "query", params as Record<string, unknown>, { ...options, resourceKind: "table" }),
        get: (rowId, options) => transport.invoke(alias, "get", { rowId }, { ...options, resourceKind: "table" }),
        insert: (values, options) =>
          transport.invoke(
            alias,
            "insert",
            {
              values,
              ...(options?.mutationId ? { mutationId: options.mutationId } : {}),
              ...(options?.createOnly !== undefined ? { createOnly: options.createOnly } : {}),
            },
            { ...options, resourceKind: "table" },
          ),
        update: (rowId, changes, options) =>
          transport.invoke(
            alias,
            "update",
            {
              rowId,
              changes,
              ...(options?.expectedRevision ? { expectedRevision: options.expectedRevision } : {}),
              ...(options?.mutationId ? { mutationId: options.mutationId } : {}),
            },
            { ...options, resourceKind: "table" },
          ),
        upsert: (params, options) =>
          transport.invoke(alias, "upsert", params as unknown as Record<string, unknown>, {
            ...options,
            resourceKind: "table",
          }),
      };
    },
    page(alias: string): NoloPageClient {
      return {
        read: (params = {}, options) =>
          transport.invoke(alias, "read", params as Record<string, unknown>, { ...options, resourceKind: "page" }),
        append: (params, options) =>
          transport.invoke(alias, "append", params as unknown as Record<string, unknown>, {
            ...options,
            resourceKind: "page",
          }),
      };
    },
    attachment(alias: string): NoloAttachmentClient {
      return {
        describe: (options) =>
          transport.invoke(alias, "describe", {}, { ...options, resourceKind: "attachment" }),
        read: (options) =>
          transport.invoke(alias, "read", {}, { ...options, resourceKind: "attachment" }),
      };
    },
    space(alias: string): NoloSpaceClient {
      return {
        query: (params = {}, options) =>
          transport.invoke(alias, "query", params as Record<string, unknown>, { ...options, resourceKind: "space" }),
        get: (contentKey, options) =>
          transport.invoke(alias, "get", { contentKey }, { ...options, resourceKind: "space" }),
      };
    },
    agent(alias: string): NoloAgentClient {
      return {
        run: (params, options) =>
          transport.invoke(alias, "run", params as unknown as Record<string, unknown>, {
            ...options,
            resourceKind: "agent",
          }),
        get: (runId, options) =>
          transport.invoke(alias, "get", { runId }, { ...options, resourceKind: "agent" }),
        cancel: (runId, options) =>
          transport.invoke(alias, "cancel", { runId }, { ...options, resourceKind: "agent" }),
      };
    },
    close() {
      transport.close?.();
    },
  };
}

/**
 * Transport 1: HTTP transport for Local Nolo Server, Self-hosted instances, or Server-side tests.
 * Never hardcodes `nolo.chat`; caller provides explicit `baseUrl`.
 */
export function createHttpAppRuntimeTransport(config: {
  baseUrl: string;
  appId: string;
  deploymentId?: string;
  getAuthHeaders?: () => Record<string, string> | Promise<Record<string, string>>;
  fetchImpl?: typeof fetch;
}): NoloAppRuntimeTransport {
  const baseUrl = config.baseUrl.replace(/\/+$/, "");
  const fetchImpl = config.fetchImpl ?? fetch;

  return {
    async invoke<T>(
      alias: string,
      operation: AppSdkOperation,
      payload: Record<string, unknown>,
      options?: NoloSdkCallOptions & { resourceKind?: AppRuntimeResourceKind },
    ): Promise<T> {
      if (utf8ByteLength(payload) > APP_RUNTIME_MAX_PAYLOAD_BYTES) {
        throw new NoloSdkError("PAYLOAD_TOO_LARGE", "Runtime request payload exceeds 64KB limit", 413);
      }
      const kind = options?.resourceKind ?? "table";
      const authHeaders = config.getAuthHeaders ? await config.getAuthHeaders() : {};
      const url = `${baseUrl}/api/apps/${encodeURIComponent(config.appId)}/runtime/${encodeURIComponent(kind)}/${encodeURIComponent(alias)}/${encodeURIComponent(operation)}`;
      const controller = new AbortController();
      const timeoutMs = options?.timeoutMs ?? APP_RUNTIME_DEFAULT_TIMEOUT_MS;
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const onExternalAbort = () => controller.abort();
      options?.signal?.addEventListener("abort", onExternalAbort, { once: true });

      try {
        const res = await fetchImpl(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(config.deploymentId ? { "X-Nolo-Deployment-Id": config.deploymentId } : {}),
            ...authHeaders,
          },
          body: JSON.stringify(payload ?? {}),
          signal: controller.signal,
        });

        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as Record<string, any> | null;
          throw new NoloSdkError(
            typeof body?.code === "string" ? body.code : `HTTP_${res.status}`,
            typeof body?.error === "string"
              ? body.error
              : typeof body?.message === "string"
                ? body.message
                : `Runtime call failed (${res.status})`,
            res.status,
            typeof body?.details === "object" && body.details ? body.details : undefined,
          );
        }

        // Binary attachment read returns raw bytes (never Base64 JSON)
        if (kind === "attachment" && operation === "read") {
          const bytes = await res.arrayBuffer();
          const metaHeader = res.headers.get("X-Nolo-Attachment-Meta");
          const metadata = metaHeader ? (JSON.parse(decodeURIComponent(metaHeader)) as NoloAttachmentDescribeResult) : {
            alias,
            fileName: "attachment",
            mimeType: res.headers.get("Content-Type") ?? "application/octet-stream",
            sizeBytes: bytes.byteLength,
            isActiveContent: false,
          };
          return { metadata, bytes } as T;
        }

        const body = (await res.json().catch(() => null)) as Record<string, any> | null;
        return (body?.data ?? body) as T;
      } catch (err) {
        if (err instanceof NoloSdkError) throw err;
        if ((err as Error)?.name === "AbortError") {
          throw new NoloSdkError("ABORTED", "Runtime request aborted or timed out");
        }
        throw new NoloSdkError("NETWORK_ERROR", (err as Error)?.message ?? "Runtime request failed");
      } finally {
        clearTimeout(timer);
        options?.signal?.removeEventListener("abort", onExternalAbort);
      }
    },
  };
}

/**
 * Transport 2: MessagePort transport for sandboxed opaque-origin browser Apps
 * communicating with the Trusted Host over a transferred MessageChannel port.
 */
export function createMessagePortAppRuntimeTransport(port: MessagePort): NoloAppRuntimeTransport {
  let closed = false;
  let seq = 0;
  const pending = new Map<
    string,
    { resolve: (val: any) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();

  port.onmessage = (event: MessageEvent) => {
    const parsed = safeParseAppRuntimeResponse(event.data);
    if (!parsed.success) return;
    const msg = parsed.output;
    const entry = pending.get(msg.requestId);
    if (!entry) return;
    pending.delete(msg.requestId);
    clearTimeout(entry.timer);
    if (msg.ok) {
      entry.resolve(msg.data);
    } else {
      entry.reject(
        new NoloSdkError(
          msg.error?.code ?? "RUNTIME_ERROR",
          msg.error?.message ?? "Runtime request failed",
          msg.error?.status,
          msg.error?.details,
        ),
      );
    }
  };
  port.start?.();

  return {
    invoke<T>(
      alias: string,
      operation: AppSdkOperation,
      payload: Record<string, unknown>,
      options?: NoloSdkCallOptions & { resourceKind?: AppRuntimeResourceKind },
    ): Promise<T> {
      if (closed) {
        return Promise.reject(new NoloSdkError("CHANNEL_CLOSED", "App runtime channel is closed"));
      }
      if (options?.signal?.aborted) {
        return Promise.reject(new NoloSdkError("ABORTED", "Request aborted"));
      }
      if (utf8ByteLength(payload) > APP_RUNTIME_MAX_PAYLOAD_BYTES) {
        return Promise.reject(
          new NoloSdkError("PAYLOAD_TOO_LARGE", "Runtime request payload exceeds 64KB limit", 413),
        );
      }

      const requestId = `req_${++seq}_${Date.now()}`;
      const timeoutMs = options?.timeoutMs ?? APP_RUNTIME_DEFAULT_TIMEOUT_MS;

      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(requestId);
          reject(new NoloSdkError("TIMEOUT", `Runtime request timed out after ${timeoutMs}ms`));
        }, timeoutMs);

        const onAbort = () => {
          if (!pending.has(requestId)) return;
          pending.delete(requestId);
          clearTimeout(timer);
          reject(new NoloSdkError("ABORTED", "Runtime request aborted"));
        };
        options?.signal?.addEventListener("abort", onAbort, { once: true });

        pending.set(requestId, {
          resolve: (val) => {
            options?.signal?.removeEventListener("abort", onAbort);
            resolve(val);
          },
          reject: (err) => {
            options?.signal?.removeEventListener("abort", onAbort);
            reject(err);
          },
          timer,
        });

        port.postMessage({
          version: APP_RUNTIME_PROTOCOL_VERSION,
          type: "nolo:runtime:request",
          requestId,
          resourceKind: options?.resourceKind ?? "table",
          alias,
          operation,
          payload,
        });
      });
    },
    close() {
      if (closed) return;
      closed = true;
      for (const [, entry] of pending) {
        clearTimeout(entry.timer);
        entry.reject(new NoloSdkError("CHANNEL_CLOSED", "App runtime channel closed"));
      }
      pending.clear();
      port.close();
    },
  };
}

/**
 * Transport 3: In-memory Mock transport for local App development & unit tests.
 */
export function createMockAppRuntimeTransport(
  handler: (
    alias: string,
    operation: AppSdkOperation,
    payload: Record<string, unknown>,
    resourceKind: AppRuntimeResourceKind,
  ) => unknown | Promise<unknown>,
): NoloAppRuntimeTransport {
  return {
    async invoke<T>(
      alias: string,
      operation: AppSdkOperation,
      payload: Record<string, unknown>,
      options?: NoloSdkCallOptions & { resourceKind?: AppRuntimeResourceKind },
    ): Promise<T> {
      return (await handler(alias, operation, payload, options?.resourceKind ?? "table")) as T;
    },
  };
}
