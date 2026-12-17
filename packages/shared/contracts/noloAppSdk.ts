import {
  APP_RUNTIME_DEFAULT_TIMEOUT_MS,
  APP_RUNTIME_MAX_PAYLOAD_BYTES,
  APP_RUNTIME_MAX_UPLOAD_BYTES,
  APP_RUNTIME_PROTOCOL_VERSION,
  safeParseAppRuntimeResponse,
  safeParseAppRuntimeStreamChunk,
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
  /** Optional item type filter (default "all" returns authorized pages and files). */
  type?: "page" | "file" | "all";
}

export interface NoloSpaceDocumentItem {
  contentKey: string;
  title: string;
  categoryId: string | null;
  categoryName: string | null;
  updatedAt: number;
  type?: "page" | "file";
  fileId?: string;
  mimeType?: string;
  size?: number;
  sha256?: string;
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
  type?: "page" | "file";
  fileId?: string;
  mimeType?: string;
  size?: number;
  sha256?: string;
}

export interface NoloSpaceUploadOptions extends NoloSdkCallOptions {
  name?: string;
  mimeType?: string;
  categoryId?: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
}

export type NoloSpaceUploadInput =
  | File
  | Blob
  | Uint8Array
  | ArrayBuffer
  | {
      file?: File | Blob;
      data?: Uint8Array | ArrayBuffer | string;
      base64?: string;
      name?: string;
      mimeType?: string;
      categoryId?: string;
      tags?: string[];
      metadata?: Record<string, unknown>;
    };

export interface NoloSpaceUploadResult {
  fileId: string;
  fileKey: string;
  contentKey: string;
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
  categoryId?: string | null;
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


export type NoloAiTier = "fast" | "balanced" | "reasoning";
export type NoloAiBillingMode = "visitor_pays" | "publisher_sponsored" | "public_metered";

export type NoloAiContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail?: "low" | "high" | "auto" } };

export interface NoloAiMessage {
  role: "system" | "user" | "assistant";
  content: string | ReadonlyArray<NoloAiContentPart>;
}

export interface NoloAiPromptParams {
  prompt?: string;
  system?: string;
  messages?: ReadonlyArray<NoloAiMessage>;
  tier?: NoloAiTier;
  responseFormat?: "text" | "json";
  maxTokens?: number;
  temperature?: number;
  alias?: string;
}

export interface NoloAiUsage {
  inputTokens?: number;
  outputTokens?: number;
}

export interface NoloAiStreamChunk {
  delta: string;
  reasoningDelta?: string;
  usage?: NoloAiUsage;
  finishReason?: string;
  done?: boolean;
}

export interface NoloAiCompleteResult {
  text: string;
  usage?: NoloAiUsage;
  finishReason?: string;
  model?: string;
  billingMode?: NoloAiBillingMode;
}

export interface NoloAiJsonResult<T = Record<string, unknown>> extends NoloAiCompleteResult {
  data: T;
}

export interface NoloAiStreamOptions extends NoloSdkCallOptions {
  onDelta?: (delta: string, chunk: NoloAiStreamChunk) => void;
}

export interface NoloAiClient {
  complete(params: NoloAiPromptParams, options?: NoloSdkCallOptions): Promise<NoloAiCompleteResult>;
  json<T = Record<string, unknown>>(params: NoloAiPromptParams, options?: NoloSdkCallOptions): Promise<NoloAiJsonResult<T>>;
  stream(params: NoloAiPromptParams, options?: NoloAiStreamOptions): AsyncIterable<NoloAiStreamChunk>;
}

export interface NoloAppRuntimeTransport {
  invoke<T = unknown>(
    alias: string,
    operation: AppSdkOperation,
    payload: Record<string, unknown>,
    options?: NoloSdkCallOptions & { resourceKind?: AppRuntimeResourceKind },
  ): Promise<T>;
  invokeStream?(
    alias: string,
    operation: AppSdkOperation,
    payload: Record<string, unknown>,
    options?: NoloSdkCallOptions & { resourceKind?: AppRuntimeResourceKind },
  ): AsyncIterable<NoloAiStreamChunk>;
  close?(): void;
}

export interface NoloTableClient {
  describe(options?: NoloSdkCallOptions): Promise<NoloTableDescribeResult>;
  query(params?: NoloTableQueryParams, options?: NoloSdkCallOptions): Promise<NoloTableQueryResult>;
  queryAll(params?: Omit<NoloTableQueryParams, 'cursor' | 'offset'>, options?: NoloSdkCallOptions & { maxPages?: number }): Promise<NoloTableQueryResult>;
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

/** Space collection client (`kind: "space"` binding; defaults to read-only, opt-in `write` enables `upload`). */
export interface NoloSpaceClient {
  query(params?: NoloSpaceQueryParams, options?: NoloSdkCallOptions): Promise<NoloSpaceQueryResult>;
  get(contentKey: string, options?: NoloSdkCallOptions): Promise<NoloSpaceGetResult>;
  upload(input: NoloSpaceUploadInput, options?: NoloSpaceUploadOptions): Promise<NoloSpaceUploadResult>;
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
  stream(params: NoloAgentRunParams, options?: NoloSdkCallOptions): AsyncIterable<NoloAiStreamChunk>;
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

export interface NoloSecretSlotStatus {
  slot: string;
  label?: string;
  description?: string;
  required: boolean;
  configured: boolean;
  maskedPreview?: string;
  updatedAt?: number;
}

export interface NoloSecretsStatusResult {
  slots: NoloSecretSlotStatus[];
}

export interface NoloSecretMutationResult {
  slot: string;
  configured: boolean;
  maskedPreview?: string;
  updatedAt?: number;
  deleted?: boolean;
}

export interface NoloSecretsClient {
  status(options?: NoloSdkCallOptions): Promise<NoloSecretsStatusResult>;
  set(slot: string, value: string, options?: NoloSdkCallOptions): Promise<NoloSecretMutationResult>;
  delete(slot: string, options?: NoloSdkCallOptions): Promise<NoloSecretMutationResult>;
}

export interface NoloEgressFetchParams {
  path: string;
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  headers?: Record<string, string>;
  query?: Record<string, string>;
  body?: string | Record<string, unknown>;
}

export interface NoloEgressFetchResult<T = unknown> {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  body: string;
  json?: T;
}

export interface NoloEgressClient {
  fetch<T = unknown>(
    endpointAlias: string,
    params: NoloEgressFetchParams,
    options?: NoloSdkCallOptions,
  ): Promise<NoloEgressFetchResult<T>>;
}

export interface NoloAppRuntimeMeta {
  readonly appId: string;
  readonly deploymentId?: string;
  readonly isPreview: boolean;
  readonly previewToken?: string;
  readonly apiBasePath?: string;
}

export interface NoloAssetsClient {
  /**
   * Builds the platform `/api/apps/:appId/asset-proxy` URL for an external asset
   * declared in `nolo.app.json` (`externalAssets`), automatically attaching
   * preview deployment context without parsing `window.location.pathname`.
   */
  proxyUrl(rawUrl: string): string;
}

export interface NoloAppSdk {
  readonly runtime: NoloAppRuntimeMeta | null;
  auth: NoloAuthClient;
  ai: NoloAiClient;
  assets: NoloAssetsClient;
  secrets: NoloSecretsClient;
  egress: NoloEgressClient;
  table(alias: string): NoloTableClient;
  page(alias: string): NoloPageClient;
  attachment(alias: string): NoloAttachmentClient;
  space(alias: string): NoloSpaceClient;
  agent(alias: string): NoloAgentClient;
  close(): void;
}

export function sanitizeAppApiBasePath(raw?: string | null): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed) || trimmed.includes("\\") || trimmed.includes("?") || trimmed.includes("#")) {
    return "";
  }
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//")) return "";
    const parts = trimmed.split("/").filter(Boolean);
    if (parts.some((seg) => seg === "." || seg === "..")) return "";
    return parts.length > 0 ? `/${parts.join("/")}` : "";
  }
  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    ) {
      return "";
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    if (cleanPath.split("/").some((seg) => seg === "." || seg === "..")) return "";
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return "";
  }
}

export function normalizeRuntimeMeta(meta?: NoloAppRuntimeMeta | null): NoloAppRuntimeMeta | null {
  if (!meta || typeof meta.appId !== "string" || !meta.appId.trim()) return null;
  const appId = meta.appId.trim();
  const deploymentId = meta.deploymentId?.trim() || undefined;
  const isPreview = Boolean(meta.isPreview && deploymentId);
  const previewToken = isPreview ? meta.previewToken?.trim() || undefined : undefined;
  const apiBasePath = sanitizeAppApiBasePath(meta.apiBasePath);
  return Object.freeze({
    appId,
    ...(deploymentId ? { deploymentId } : {}),
    isPreview,
    ...(previewToken ? { previewToken } : {}),
    ...(apiBasePath ? { apiBasePath } : {}),
  });
}

export function buildAppAssetProxyUrl(
  runtimeMeta: NoloAppRuntimeMeta | null | undefined,
  rawUrl: string,
): string {
  const meta = normalizeRuntimeMeta(runtimeMeta);
  if (!meta) {
    throw new NoloSdkError(
      "RUNTIME_META_UNAVAILABLE",
      "App runtime metadata (appId) is unavailable for asset-proxy URL construction",
    );
  }
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new NoloSdkError("INVALID_INPUT", "Asset proxy URL must be a valid absolute http(s) URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new NoloSdkError("INVALID_INPUT", "Asset proxy URL must use http or https protocol");
  }
  const qs = new URLSearchParams({ url: parsed.href });
  if (meta.isPreview && meta.deploymentId) {
    qs.set("__preview", meta.deploymentId);
    if (meta.previewToken) {
      qs.set("__preview_token", meta.previewToken);
    }
  }
  const base = meta.apiBasePath ?? "";
  return `${base}/api/apps/${encodeURIComponent(meta.appId)}/asset-proxy?${qs.toString()}`;
}

function parseAiJsonResponse<T>(text: string): T {
  const cleaned = text.replace(/^\s*```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  const arrStart = cleaned.indexOf("[");
  const arrEnd = cleaned.lastIndexOf("]");
  const slice =
    start !== -1 && end > start && (arrStart === -1 || start < arrStart)
      ? cleaned.slice(start, end + 1)
      : arrStart !== -1 && arrEnd > arrStart
        ? cleaned.slice(arrStart, arrEnd + 1)
        : cleaned;
  try {
    return JSON.parse(slice) as T;
  } catch {
    throw new NoloSdkError("INVALID_JSON_RESPONSE", "AI response did not contain valid JSON");
  }
}

function decodeBase64ToBytes(raw: string): Uint8Array {
  const cleaned = raw.trim().replace(/^data:[^;]*;base64,/i, "").replace(/\s+/g, "");
  if (!cleaned) return new Uint8Array(0);
  if (typeof atob === "function") {
    let bin: string;
    try {
      bin = atob(cleaned);
    } catch {
      throw new NoloSdkError("INVALID_INPUT", "Invalid base64 upload payload", 400);
    }
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(cleaned, "base64");
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  throw new NoloSdkError("UNSUPPORTED_OPERATION", "Base64 decoding is unavailable in this environment");
}

function toOwnedArrayBuffer(bytes: Uint8Array | ArrayBuffer): ArrayBuffer {
  if (bytes instanceof ArrayBuffer) {
    return bytes.slice(0);
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function extractBinaryByteLength(value: unknown): number | null {
  if (value instanceof ArrayBuffer) return value.byteLength;
  if (ArrayBuffer.isView(value)) return value.byteLength;
  return null;
}

function validateSpaceUploadTransportPayload(payload: Record<string, unknown>): {
  bytes: ArrayBuffer;
  name: string;
  mimeType: string;
} {
  const rawBytes = payload.bytes;
  let bytes: ArrayBuffer;
  if (rawBytes instanceof ArrayBuffer) {
    bytes = rawBytes;
  } else if (ArrayBuffer.isView(rawBytes)) {
    const copy = new Uint8Array(rawBytes.byteLength);
    copy.set(new Uint8Array(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength));
    bytes = copy.buffer;
  } else {
    throw new NoloSdkError("INVALID_INPUT", "Space upload requires binary bytes", 400);
  }
  if (bytes.byteLength === 0) {
    throw new NoloSdkError("INVALID_INPUT", "Uploaded file cannot be empty", 400);
  }
  if (bytes.byteLength > APP_RUNTIME_MAX_UPLOAD_BYTES) {
    throw new NoloSdkError(
      "PAYLOAD_TOO_LARGE",
      `Uploaded file exceeds maximum allowed size (${APP_RUNTIME_MAX_UPLOAD_BYTES} bytes)`,
      413,
    );
  }
  const { bytes: _ignoredBytes, ...metaOnly } = payload;
  if (utf8ByteLength(metaOnly) > APP_RUNTIME_MAX_PAYLOAD_BYTES) {
    throw new NoloSdkError("PAYLOAD_TOO_LARGE", "Upload metadata exceeds 64KB limit", 413);
  }
  const name = typeof payload.name === "string" ? payload.name.trim() : "";
  if (!name) {
    throw new NoloSdkError("INVALID_INPUT", "Uploaded file requires a non-empty name", 400);
  }
  const mimeType =
    typeof payload.mimeType === "string" && payload.mimeType.trim()
      ? payload.mimeType.trim()
      : "application/octet-stream";
  return { bytes, name, mimeType };
}

function buildSpaceUploadFormData(payload: Record<string, unknown>): FormData {
  const { bytes, name, mimeType } = validateSpaceUploadTransportPayload(payload);
  const form = new FormData();
  form.append("file", new Blob([bytes], { type: mimeType }), name);
  form.append("name", name);
  form.append("mimeType", mimeType);
  if (typeof payload.categoryId === "string" && payload.categoryId.trim()) {
    form.append("categoryId", payload.categoryId.trim());
  }
  if (Array.isArray(payload.tags) && payload.tags.length > 0) {
    form.append("tags", JSON.stringify(payload.tags));
  }
  if (payload.metadata && typeof payload.metadata === "object" && !Array.isArray(payload.metadata)) {
    form.append("metadata", JSON.stringify(payload.metadata));
  }
  return form;
}

async function normalizeSpaceUploadPayload(
  input: NoloSpaceUploadInput,
  options?: NoloSpaceUploadOptions,
): Promise<Record<string, unknown>> {
  const isBlobLike = (val: unknown): val is Blob =>
    typeof Blob !== "undefined" && val instanceof Blob;

  let blob: Blob | undefined;
  let rawBytes: Uint8Array | ArrayBuffer | undefined;
  let name = options?.name;
  let mimeType = options?.mimeType;
  let categoryId = options?.categoryId;
  let tags = options?.tags;
  let metadata = options?.metadata;

  if (isBlobLike(input)) {
    blob = input;
    if (!name && "name" in input && typeof (input as File).name === "string") {
      name = (input as File).name;
    }
    if (!mimeType && typeof input.type === "string" && input.type.trim()) {
      mimeType = input.type.trim();
    }
  } else if (input instanceof ArrayBuffer || input instanceof Uint8Array) {
    rawBytes = input;
  } else if (input && typeof input === "object") {
    name = name ?? input.name;
    mimeType = mimeType ?? input.mimeType;
    categoryId = categoryId ?? input.categoryId;
    tags = tags ?? input.tags;
    metadata = metadata ?? input.metadata;

    if (input.file !== undefined) {
      if (!isBlobLike(input.file)) {
        throw new NoloSdkError("INVALID_INPUT", "upload.file must be a File or Blob", 400);
      }
      blob = input.file;
      if (!name && "name" in input.file && typeof (input.file as File).name === "string") {
        name = (input.file as File).name;
      }
      if (!mimeType && typeof input.file.type === "string" && input.file.type.trim()) {
        mimeType = input.file.type.trim();
      }
    } else if (input.data !== undefined) {
      if (input.data instanceof ArrayBuffer || input.data instanceof Uint8Array) {
        rawBytes = input.data;
      } else if (typeof input.data === "string") {
        rawBytes = decodeBase64ToBytes(input.data);
      } else {
        throw new NoloSdkError("INVALID_INPUT", "upload.data must be Uint8Array, ArrayBuffer, or base64 string", 400);
      }
    } else if (typeof input.base64 === "string") {
      rawBytes = decodeBase64ToBytes(input.base64);
    }
  } else {
    throw new NoloSdkError("INVALID_INPUT", "Invalid space upload input", 400);
  }

  const trimmedName = typeof name === "string" ? name.trim() : "";
  if (!trimmedName) {
    throw new NoloSdkError("INVALID_INPUT", "Space upload requires a non-empty file name", 400);
  }

  let bytes: ArrayBuffer;
  if (blob) {
    if (blob.size <= 0) {
      throw new NoloSdkError("INVALID_INPUT", "Uploaded file cannot be empty", 400);
    }
    if (blob.size > APP_RUNTIME_MAX_UPLOAD_BYTES) {
      throw new NoloSdkError(
        "PAYLOAD_TOO_LARGE",
        `Uploaded file exceeds maximum allowed size (${APP_RUNTIME_MAX_UPLOAD_BYTES} bytes)`,
        413,
      );
    }
    bytes = await blob.arrayBuffer();
  } else if (rawBytes !== undefined) {
    const len = extractBinaryByteLength(rawBytes) ?? 0;
    if (len <= 0) {
      throw new NoloSdkError("INVALID_INPUT", "Uploaded file cannot be empty", 400);
    }
    if (len > APP_RUNTIME_MAX_UPLOAD_BYTES) {
      throw new NoloSdkError(
        "PAYLOAD_TOO_LARGE",
        `Uploaded file exceeds maximum allowed size (${APP_RUNTIME_MAX_UPLOAD_BYTES} bytes)`,
        413,
      );
    }
    bytes = toOwnedArrayBuffer(rawBytes);
  } else {
    throw new NoloSdkError("INVALID_INPUT", "Space upload requires file, data, or base64 content", 400);
  }

  return {
    name: trimmedName,
    mimeType: typeof mimeType === "string" && mimeType.trim() ? mimeType.trim() : "application/octet-stream",
    bytes,
    ...(typeof categoryId === "string" && categoryId.trim() ? { categoryId: categoryId.trim() } : {}),
    ...(Array.isArray(tags) && tags.length > 0 ? { tags } : {}),
    ...(metadata && typeof metadata === "object" && !Array.isArray(metadata) ? { metadata } : {}),
  };
}

export function createNoloAppSdk(config: {
  transport: NoloAppRuntimeTransport;
  runtimeMeta?: NoloAppRuntimeMeta | null;
  getRuntimeMeta?: () => NoloAppRuntimeMeta | null | undefined;
}): NoloAppSdk {
  const { transport } = config;
  const staticRuntime = normalizeRuntimeMeta(config.runtimeMeta);
  const readRuntime = (): NoloAppRuntimeMeta | null =>
    config.getRuntimeMeta ? normalizeRuntimeMeta(config.getRuntimeMeta()) : staticRuntime;
  return {
    get runtime() {
      return readRuntime();
    },
    assets: {
      proxyUrl: (rawUrl: string) => buildAppAssetProxyUrl(readRuntime(), rawUrl),
    },
    auth: {
      getUser: (options) =>
        transport.invoke<NoloAppUser | null>("self", "getUser", {}, { ...options, resourceKind: "auth" }),
    },
    secrets: {
      status: (options) =>
        transport.invoke<NoloSecretsStatusResult>("all", "status", {}, { ...options, resourceKind: "secret" }),
      set: (slot, value, options) =>
        transport.invoke<NoloSecretMutationResult>(slot, "set", { value }, { ...options, resourceKind: "secret" }),
      delete: (slot, options) =>
        transport.invoke<NoloSecretMutationResult>(slot, "delete", {}, { ...options, resourceKind: "secret" }),
    },
    egress: {
      fetch: <T = unknown>(
        endpointAlias: string,
        params: NoloEgressFetchParams,
        options?: NoloSdkCallOptions,
      ) =>
        transport.invoke<NoloEgressFetchResult<T>>(
          endpointAlias,
          "fetch",
          params as unknown as Record<string, unknown>,
          { ...options, resourceKind: "egress" },
        ),
    },
    ai: {
      complete: (params, options) => {
        const { alias = "default", ...rest } = params;
        return transport.invoke<NoloAiCompleteResult>(
          alias,
          "complete",
          rest as Record<string, unknown>,
          { ...options, resourceKind: "ai" },
        );
      },
      async json<T = Record<string, unknown>>(params: NoloAiPromptParams, options?: NoloSdkCallOptions): Promise<NoloAiJsonResult<T>> {
        const { alias = "default", ...rest } = params;
        const result = await transport.invoke<NoloAiCompleteResult>(
          alias,
          "complete",
          { ...rest, responseFormat: "json" } as Record<string, unknown>,
          { ...options, resourceKind: "ai" },
        );
        return { ...result, data: parseAiJsonResponse<T>(result.text ?? "") };
      },
      stream(params: NoloAiPromptParams, options?: NoloAiStreamOptions): AsyncIterable<NoloAiStreamChunk> {
        const { alias = "default", ...rest } = params;
        const onDelta = options?.onDelta;
        return {
          async *[Symbol.asyncIterator]() {
            if (transport.invokeStream) {
              for await (const chunk of transport.invokeStream(
                alias,
                "stream",
                rest as Record<string, unknown>,
                { ...options, resourceKind: "ai" },
              )) {
                if (chunk.delta && onDelta) onDelta(chunk.delta, chunk);
                yield chunk;
              }
              return;
            }
            // Graceful fallback when transport only supports unary invoke
            const result = await transport.invoke<NoloAiCompleteResult>(
              alias,
              "complete",
              rest as Record<string, unknown>,
              { ...options, resourceKind: "ai" },
            );
            const finalChunk: NoloAiStreamChunk = {
              delta: result.text ?? "",
              usage: result.usage,
              finishReason: result.finishReason,
              done: true,
            };
            if (finalChunk.delta && onDelta) onDelta(finalChunk.delta, finalChunk);
            yield finalChunk;
          },
        };
      },
    },
    table(alias: string): NoloTableClient {
      return {
        describe: (options) => transport.invoke(alias, "describe", {}, { ...options, resourceKind: "table" }),
        query: async (params = {}, options) => {
          const res = (await transport.invoke(alias, "query", params as Record<string, unknown>, {
            ...options,
            resourceKind: "table",
          })) as NoloTableQueryResult;
          const hasMore = Boolean(res && (!res.complete || res.nextCursor));
          if (res && (hasMore || res.scanTruncated === true) && typeof console !== "undefined" && typeof console.warn === "function") {
            console.warn(
              `[NoloAppSdk] table("${alias}").query() returned ${Array.isArray(res.items) ? res.items.length : 0} rows with more data remaining (complete=${Boolean(res.complete)}, scanTruncated=${Boolean(res.scanTruncated)}). Increase \`limit\` or use table("${alias}").queryAll().`,
            );
          }
          return res;
        },
        queryAll: async (params = {}, options) => {
          const rawMaxPages = options?.maxPages;
          const maxPages =
            typeof rawMaxPages === "number" && Number.isFinite(rawMaxPages)
              ? Math.max(1, Math.min(20, Math.floor(rawMaxPages)))
              : 10;
          const rawLimit = params.limit;
          const pageSize =
            typeof rawLimit === "number" && Number.isFinite(rawLimit)
              ? Math.max(1, Math.min(200, Math.floor(rawLimit)))
              : 200;
          const allItems: NoloTableRowItem[] = [];
          let totalScanned = 0;
          let cursor: string | undefined = undefined;
          let last: NoloTableQueryResult | null = null;
          let cursorStalled = false;
          for (let page = 0; page < maxPages; page++) {
            const res = (await transport.invoke(
              alias,
              "query",
              { ...params, limit: pageSize, ...(cursor ? { cursor } : {}) } as Record<string, unknown>,
              { ...options, resourceKind: "table" },
            )) as NoloTableQueryResult;
            last = res;
            if (Array.isArray(res?.items)) allItems.push(...res.items);
            if (typeof res?.scanned === "number" && Number.isFinite(res.scanned)) {
              totalScanned += res.scanned;
            }
            if (res?.complete !== false || !res?.nextCursor) break;
            if (res.nextCursor === cursor) {
              cursorStalled = true;
              break;
            }
            cursor = res.nextCursor;
          }
          const base: NoloTableQueryResult = last ?? {
            items: [],
            returned: 0,
            scanned: 0,
            scanTruncated: false,
            complete: true,
            totalIsExact: true,
            queryStrategy: "scan",
          };
          return {
            ...base,
            items: allItems,
            returned: allItems.length,
            scanned: totalScanned,
            complete: Boolean(
              !cursorStalled &&
                base.complete &&
                !(base.nextCursor && allItems.length >= maxPages * pageSize),
            ),
          };
        },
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
        upload: async (input, options) => {
          const payload = await normalizeSpaceUploadPayload(input, options);
          return transport.invoke<NoloSpaceUploadResult>(alias, "upload", payload, {
            signal: options?.signal,
            timeoutMs: options?.timeoutMs,
            resourceKind: "space",
          });
        },
      };
    },
    agent(alias: string): NoloAgentClient {
      return {
        run: (params, options) =>
          transport.invoke(alias, "run", params as unknown as Record<string, unknown>, {
            ...options,
            resourceKind: "agent",
          }),
        stream: (params, options) => {
          if (!transport.invokeStream) {
            throw new NoloSdkError(
              "UNSUPPORTED_OPERATION",
              "Current transport does not support agent.stream()",
            );
          }
          return transport.invokeStream(alias, "stream", params as unknown as Record<string, unknown>, {
            ...options,
            resourceKind: "agent",
          });
        },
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

function resolveTimeoutMs(rawTimeoutMs: number | undefined, fallbackMs: number): number {
  return typeof rawTimeoutMs === "number" && Number.isFinite(rawTimeoutMs) && rawTimeoutMs > 0
    ? rawTimeoutMs
    : fallbackMs;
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
      if (options?.signal?.aborted) {
        throw new NoloSdkError("ABORTED", "Runtime request aborted");
      }
      const kind = options?.resourceKind ?? "table";
      const isSpaceUpload = kind === "space" && operation === "upload";
      let multipartBody: FormData | undefined;
      if (isSpaceUpload) {
        multipartBody = buildSpaceUploadFormData(payload);
      } else if (utf8ByteLength(payload) > APP_RUNTIME_MAX_PAYLOAD_BYTES) {
        throw new NoloSdkError("PAYLOAD_TOO_LARGE", "Runtime request payload exceeds 64KB limit", 413);
      }
      const authHeaders = config.getAuthHeaders ? await config.getAuthHeaders() : {};
      const url = `${baseUrl}/api/apps/${encodeURIComponent(config.appId)}/runtime/${encodeURIComponent(kind)}/${encodeURIComponent(alias)}/${encodeURIComponent(operation)}`;
      const controller = new AbortController();
      const defaultTimeoutMs = isSpaceUpload
        ? Math.max(APP_RUNTIME_DEFAULT_TIMEOUT_MS, 60_000)
        : APP_RUNTIME_DEFAULT_TIMEOUT_MS;
      const timeoutMs = resolveTimeoutMs(options?.timeoutMs, defaultTimeoutMs);
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      const onExternalAbort = () => controller.abort();
      if (options?.signal?.aborted) {
        if (timer !== undefined) clearTimeout(timer);
        throw new NoloSdkError("ABORTED", "Runtime request aborted");
      }
      options?.signal?.addEventListener("abort", onExternalAbort, { once: true });

      try {
        const res = await fetchImpl(url, {
          method: "POST",
          headers: {
            ...(isSpaceUpload ? {} : { "Content-Type": "application/json" }),
            ...(config.deploymentId ? { "X-Nolo-Deployment-Id": config.deploymentId } : {}),
            ...authHeaders,
          },
          body: isSpaceUpload ? multipartBody : JSON.stringify(payload ?? {}),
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
          let parsedMeta: NoloAttachmentDescribeResult | null = null;
          if (metaHeader) {
            try {
              const candidate = JSON.parse(decodeURIComponent(metaHeader));
              if (candidate && typeof candidate === "object") {
                parsedMeta = candidate as NoloAttachmentDescribeResult;
              }
            } catch {
              // Malformed metadata header: fall back to response headers + byte length
            }
          }
          const metadata = parsedMeta ?? {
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
        if (timedOut) {
          throw new NoloSdkError("TIMEOUT", `Runtime request timed out after ${timeoutMs}ms`);
        }
        if ((err as Error)?.name === "AbortError" || controller.signal.aborted) {
          throw new NoloSdkError("ABORTED", "Runtime request aborted");
        }
        throw new NoloSdkError("NETWORK_ERROR", (err as Error)?.message ?? "Runtime request failed");
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        options?.signal?.removeEventListener("abort", onExternalAbort);
      }
    },
    invokeStream(
      alias: string,
      operation: AppSdkOperation,
      payload: Record<string, unknown>,
      options?: NoloSdkCallOptions & { resourceKind?: AppRuntimeResourceKind },
    ): AsyncIterable<NoloAiStreamChunk> {
      return {
        async *[Symbol.asyncIterator]() {
          if (options?.signal?.aborted) {
            throw new NoloSdkError("ABORTED", "Runtime stream aborted");
          }
          if (utf8ByteLength(payload) > APP_RUNTIME_MAX_PAYLOAD_BYTES) {
            throw new NoloSdkError("PAYLOAD_TOO_LARGE", "Runtime request payload exceeds 64KB limit", 413);
          }
          const kind = options?.resourceKind ?? "ai";
          const authHeaders = config.getAuthHeaders ? await config.getAuthHeaders() : {};
          const url = `${baseUrl}/api/apps/${encodeURIComponent(config.appId)}/runtime/${encodeURIComponent(kind)}/${encodeURIComponent(alias)}/${encodeURIComponent(operation)}`;
          const controller = new AbortController();
          const timeoutMs = resolveTimeoutMs(
            options?.timeoutMs,
            Math.max(APP_RUNTIME_DEFAULT_TIMEOUT_MS, 60_000),
          );
          let timedOut = false;
          let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
            timedOut = true;
            controller.abort();
          }, timeoutMs);
          const resetTimer = () => {
            if (timer !== undefined) clearTimeout(timer);
            timer = setTimeout(() => {
              timedOut = true;
              controller.abort();
            }, timeoutMs);
          };
          const onExternalAbort = () => controller.abort();
          if (options?.signal?.aborted) {
            if (timer !== undefined) clearTimeout(timer);
            throw new NoloSdkError("ABORTED", "Runtime stream aborted");
          }
          options?.signal?.addEventListener("abort", onExternalAbort, { once: true });

          let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
          let streamCompleted = false;
          try {
            const res = await fetchImpl(url, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Accept: "text/event-stream",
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
                    : `Runtime stream failed (${res.status})`,
                res.status,
              );
            }
            if (!res.body) {
              const body = (await res.json().catch(() => null)) as Record<string, any> | null;
              const data = (body?.data ?? body ?? {}) as NoloAiCompleteResult;
              streamCompleted = true;
              yield { delta: data.text ?? "", usage: data.usage, finishReason: data.finishReason, done: true };
              return;
            }
            const parseSseLine = (line: string): NoloAiStreamChunk | null => {
              if (!line.startsWith("data:")) return null;
              const raw = line.slice(5).trim();
              if (!raw || raw === "[DONE]") return null;
              try {
                const parsed = JSON.parse(raw) as Record<string, any>;
                const delta = typeof parsed.delta === "string" ? parsed.delta : "";
                const reasoningDelta =
                  typeof parsed.reasoningDelta === "string" ? parsed.reasoningDelta : undefined;
                if (delta || reasoningDelta || parsed.usage || parsed.finishReason) {
                  return {
                    delta,
                    ...(reasoningDelta ? { reasoningDelta } : {}),
                    ...(parsed.usage ? { usage: parsed.usage } : {}),
                    ...(parsed.finishReason ? { finishReason: parsed.finishReason } : {}),
                  };
                }
              } catch {
                // Ignore malformed SSE comment/keepalive frame
              }
              return null;
            };
            reader = res.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";
            while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              resetTimer();
              buffer += decoder.decode(value, { stream: true });
              let nl: number;
              while ((nl = buffer.indexOf("\n")) !== -1) {
                const line = buffer.slice(0, nl).trim();
                buffer = buffer.slice(nl + 1);
                const chunk = parseSseLine(line);
                if (chunk) yield chunk;
              }
            }
            buffer += decoder.decode();
            const trailing = buffer.trim();
            if (trailing) {
              const chunk = parseSseLine(trailing);
              if (chunk) yield chunk;
            }
            streamCompleted = true;
          } catch (err) {
            if (err instanceof NoloSdkError) throw err;
            if (timedOut) {
              throw new NoloSdkError("TIMEOUT", `Runtime stream timed out after ${timeoutMs}ms`);
            }
            if ((err as Error)?.name === "AbortError" || controller.signal.aborted) {
              throw new NoloSdkError("ABORTED", "Runtime stream aborted");
            }
            throw new NoloSdkError("NETWORK_ERROR", (err as Error)?.message ?? "Runtime stream failed");
          } finally {
            if (timer !== undefined) clearTimeout(timer);
            options?.signal?.removeEventListener("abort", onExternalAbort);
            if (!streamCompleted) {
              controller.abort();
              if (reader) {
                await reader.cancel().catch(() => {});
              }
            }
            if (reader) {
              try {
                reader.releaseLock();
              } catch {
                // Reader already released
              }
            }
          }
        },
      };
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
    {
      resolve: (val: any) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
      onChunk?: (chunk: NoloAiStreamChunk) => void;
      resetTimer?: () => void;
    }
  >();

  port.onmessage = (event: MessageEvent) => {
    if (closed) return;
    const chunkParsed = safeParseAppRuntimeStreamChunk(event.data);
    if (chunkParsed.success) {
      const cmsg = chunkParsed.output;
      const entry = pending.get(cmsg.requestId);
      if (entry?.onChunk) {
        entry.resetTimer?.();
        entry.onChunk({
          delta: cmsg.delta ?? "",
          ...(cmsg.reasoningDelta ? { reasoningDelta: cmsg.reasoningDelta } : {}),
          ...(cmsg.usage ? { usage: cmsg.usage } : {}),
          ...(cmsg.finishReason ? { finishReason: cmsg.finishReason } : {}),
        });
      }
      return;
    }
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
      const isSpaceUpload = options?.resourceKind === "space" && operation === "upload";
      let transferList: Transferable[] | undefined;
      let outboundPayload = payload;
      if (isSpaceUpload) {
        try {
          const validated = validateSpaceUploadTransportPayload(payload);
          const ownedBytes = validated.bytes.slice(0);
          outboundPayload = { ...payload, bytes: ownedBytes };
          transferList = [ownedBytes];
        } catch (err) {
          return Promise.reject(err);
        }
      } else if (utf8ByteLength(payload) > APP_RUNTIME_MAX_PAYLOAD_BYTES) {
        return Promise.reject(
          new NoloSdkError("PAYLOAD_TOO_LARGE", "Runtime request payload exceeds 64KB limit", 413),
        );
      }

      const requestId = `req_${++seq}_${Date.now()}`;
      const defaultTimeoutMs = isSpaceUpload
        ? Math.max(APP_RUNTIME_DEFAULT_TIMEOUT_MS, 60_000)
        : APP_RUNTIME_DEFAULT_TIMEOUT_MS;
      const timeoutMs = resolveTimeoutMs(options?.timeoutMs, defaultTimeoutMs);

      return new Promise<T>((resolve, reject) => {
        const onAbort = () => {
          if (!pending.has(requestId)) return;
          pending.delete(requestId);
          clearTimeout(timer);
          reject(new NoloSdkError("ABORTED", "Runtime request aborted"));
        };

        const timer = setTimeout(() => {
          if (!pending.has(requestId)) return;
          pending.delete(requestId);
          options?.signal?.removeEventListener("abort", onAbort);
          reject(new NoloSdkError("TIMEOUT", `Runtime request timed out after ${timeoutMs}ms`));
        }, timeoutMs);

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

        try {
          const envelope = {
            version: APP_RUNTIME_PROTOCOL_VERSION,
            type: "nolo:runtime:request",
            requestId,
            resourceKind: options?.resourceKind ?? "table",
            alias,
            operation,
            payload: outboundPayload,
          };
          if (transferList && transferList.length > 0) {
            port.postMessage(envelope, transferList);
          } else {
            port.postMessage(envelope);
          }
        } catch (err) {
          pending.delete(requestId);
          clearTimeout(timer);
          options?.signal?.removeEventListener("abort", onAbort);
          reject(
            new NoloSdkError(
              "POST_MESSAGE_FAILED",
              err instanceof Error ? err.message : "Failed to send runtime request",
            ),
          );
        }
      });
    },
    invokeStream(
      alias: string,
      operation: AppSdkOperation,
      payload: Record<string, unknown>,
      options?: NoloSdkCallOptions & { resourceKind?: AppRuntimeResourceKind },
    ): AsyncIterable<NoloAiStreamChunk> {
      return {
        async *[Symbol.asyncIterator]() {
          if (closed) {
            throw new NoloSdkError("CHANNEL_CLOSED", "App runtime channel is closed");
          }
          if (options?.signal?.aborted) {
            throw new NoloSdkError("ABORTED", "Request aborted");
          }
          if (utf8ByteLength(payload) > APP_RUNTIME_MAX_PAYLOAD_BYTES) {
            throw new NoloSdkError("PAYLOAD_TOO_LARGE", "Runtime request payload exceeds 64KB limit", 413);
          }

          const requestId = `req_${++seq}_${Date.now()}`;
          const timeoutMs = resolveTimeoutMs(
            options?.timeoutMs,
            Math.max(APP_RUNTIME_DEFAULT_TIMEOUT_MS, 60_000),
          );
          const queue: NoloAiStreamChunk[] = [];
          let finished = false;
          let streamErr: Error | null = null;
          let wake: (() => void) | null = null;
          const notify = () => {
            const fn = wake;
            wake = null;
            fn?.();
          };

          const onAbort = () => {
            if (!pending.has(requestId)) return;
            pending.delete(requestId);
            clearTimeout(entry.timer);
            streamErr = new NoloSdkError("ABORTED", "Runtime stream aborted");
            finished = true;
            notify();
          };

          const scheduleTimeout = () =>
            setTimeout(() => {
              if (!pending.has(requestId)) return;
              pending.delete(requestId);
              options?.signal?.removeEventListener("abort", onAbort);
              streamErr = new NoloSdkError("TIMEOUT", `Runtime stream timed out after ${timeoutMs}ms`);
              finished = true;
              notify();
            }, timeoutMs);

          const entry: {
            resolve: (val: any) => void;
            reject: (err: Error) => void;
            timer: ReturnType<typeof setTimeout>;
            onChunk: (chunk: NoloAiStreamChunk) => void;
            resetTimer: () => void;
          } = {
            resolve: () => {
              options?.signal?.removeEventListener("abort", onAbort);
              finished = true;
              notify();
            },
            reject: (err) => {
              options?.signal?.removeEventListener("abort", onAbort);
              streamErr = err;
              finished = true;
              notify();
            },
            timer: scheduleTimeout(),
            onChunk: (chunk) => {
              queue.push(chunk);
              notify();
            },
            resetTimer: () => {
              clearTimeout(entry.timer);
              entry.timer = scheduleTimeout();
            },
          };

          options?.signal?.addEventListener("abort", onAbort, { once: true });
          pending.set(requestId, entry);

          try {
            try {
              port.postMessage({
                version: APP_RUNTIME_PROTOCOL_VERSION,
                type: "nolo:runtime:request",
                requestId,
                resourceKind: options?.resourceKind ?? "ai",
                alias,
                operation,
                payload,
              });
            } catch (err) {
              throw new NoloSdkError(
                "POST_MESSAGE_FAILED",
                err instanceof Error ? err.message : "Failed to send runtime stream request",
              );
            }

            while (true) {
              while (queue.length > 0) {
                yield queue.shift()!;
              }
              if (streamErr) throw streamErr;
              if (finished) return;
              await new Promise<void>((r) => {
                wake = r;
              });
            }
          } finally {
            options?.signal?.removeEventListener("abort", onAbort);
            if (pending.has(requestId)) {
              clearTimeout(entry.timer);
              pending.delete(requestId);
            }
          }
        },
      };
    },
    close() {
      if (closed) return;
      closed = true;
      for (const [, entry] of pending) {
        clearTimeout(entry.timer);
        entry.reject(new NoloSdkError("CHANNEL_CLOSED", "App runtime channel closed"));
      }
      pending.clear();
      port.onmessage = null;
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
      if (options?.signal?.aborted) {
        throw new NoloSdkError("ABORTED", "Runtime request aborted");
      }
      return (await handler(alias, operation, payload, options?.resourceKind ?? "table")) as T;
    },
  };
}
