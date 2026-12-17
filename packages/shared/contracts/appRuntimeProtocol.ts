import * as v from "valibot";
import { isValidManifestAlias } from "./appResourceManifest";

/**
 * Minimal cross-platform wire protocol for Nolo App Runtime Gateway
 * and Trusted Host ↔ Sandboxed App MessageChannel bridge (Phase 2B + 3B).
 *
 * Pure TypeScript + Valibot (zero React / DOM / Node dependencies).
 */
export const APP_RUNTIME_PROTOCOL_VERSION = 1 as const;
export const APP_RUNTIME_MAX_PAYLOAD_BYTES = 64 * 1024;
export const APP_RUNTIME_MAX_UPLOAD_BYTES = 128 * 1024 * 1024;
export const APP_RUNTIME_MAX_CONCURRENT_REQUESTS = 8;
export const APP_RUNTIME_DEFAULT_TIMEOUT_MS = 15_000;

export const APP_RUNTIME_RESOURCE_KINDS = [
  "table",
  "page",
  "attachment",
  "agent",
  "space",
  "auth",
  "ai",
  "secret",
  "egress",
] as const;
export type AppRuntimeResourceKind = (typeof APP_RUNTIME_RESOURCE_KINDS)[number];

export const APP_TABLE_SDK_OPERATIONS = [
  "describe",
  "query",
  "get",
  "insert",
  "update",
  "upsert",
] as const;
export type AppTableSdkOperation = (typeof APP_TABLE_SDK_OPERATIONS)[number];

export const APP_PAGE_SDK_OPERATIONS = ["read", "append"] as const;
export type AppPageSdkOperation = (typeof APP_PAGE_SDK_OPERATIONS)[number];

export const APP_ATTACHMENT_SDK_OPERATIONS = ["describe", "read"] as const;
export type AppAttachmentSdkOperation = (typeof APP_ATTACHMENT_SDK_OPERATIONS)[number];

export const APP_SPACE_SDK_OPERATIONS = ["query", "get", "upload"] as const;
export type AppSpaceSdkOperation = (typeof APP_SPACE_SDK_OPERATIONS)[number];

export const APP_AGENT_SDK_OPERATIONS = ["run", "get", "cancel", "stream"] as const;
export type AppAgentSdkOperation = (typeof APP_AGENT_SDK_OPERATIONS)[number];

export const APP_AUTH_SDK_OPERATIONS = ["getUser"] as const;
export type AppAuthSdkOperation = (typeof APP_AUTH_SDK_OPERATIONS)[number];

export const APP_AI_SDK_OPERATIONS = ["complete", "stream"] as const;
export type AppAiSdkOperation = (typeof APP_AI_SDK_OPERATIONS)[number];

export const APP_SECRET_SDK_OPERATIONS = ["status", "set", "delete"] as const;
export type AppSecretSdkOperation = (typeof APP_SECRET_SDK_OPERATIONS)[number];

export const APP_EGRESS_SDK_OPERATIONS = ["fetch"] as const;
export type AppEgressSdkOperation = (typeof APP_EGRESS_SDK_OPERATIONS)[number];

export type AppSdkOperation =
  | AppTableSdkOperation
  | AppPageSdkOperation
  | AppAttachmentSdkOperation
  | AppSpaceSdkOperation
  | AppAgentSdkOperation
  | AppAuthSdkOperation
  | AppAiSdkOperation
  | AppSecretSdkOperation
  | AppEgressSdkOperation;

export const APP_TABLE_SDK_TO_MANIFEST_OP: Readonly<Record<AppTableSdkOperation, string>> = {
  describe: "schema_read",
  query: "query",
  get: "read",
  insert: "write",
  update: "write",
  upsert: "write",
};

export const APP_PAGE_SDK_TO_MANIFEST_OP: Readonly<Record<AppPageSdkOperation, string>> = {
  read: "read",
  append: "write",
};

export const APP_ATTACHMENT_SDK_TO_MANIFEST_OP: Readonly<Record<AppAttachmentSdkOperation, string>> = {
  describe: "read",
  read: "read",
};

export const APP_SPACE_SDK_TO_MANIFEST_OP: Readonly<Record<AppSpaceSdkOperation, string>> = {
  query: "query",
  get: "read",
  upload: "write",
};

const ALL_SDK_OPERATIONS = [
  ...APP_TABLE_SDK_OPERATIONS,
  ...APP_PAGE_SDK_OPERATIONS,
  ...APP_ATTACHMENT_SDK_OPERATIONS,
  ...APP_SPACE_SDK_OPERATIONS,
  ...APP_AGENT_SDK_OPERATIONS,
  ...APP_AUTH_SDK_OPERATIONS,
  ...APP_AI_SDK_OPERATIONS,
  ...APP_SECRET_SDK_OPERATIONS,
  ...APP_EGRESS_SDK_OPERATIONS,
] as const;

export const AppRuntimeRequestEnvelopeSchema = v.strictObject({
  version: v.literal(APP_RUNTIME_PROTOCOL_VERSION),
  type: v.literal("nolo:runtime:request"),
  requestId: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
  resourceKind: v.optional(v.picklist(APP_RUNTIME_RESOURCE_KINDS)),
  alias: v.pipe(v.string(), v.check(isValidManifestAlias, "Invalid resource alias")),
  operation: v.picklist(ALL_SDK_OPERATIONS),
  payload: v.optional(v.record(v.string(), v.unknown())),
});

export type AppRuntimeRequestEnvelope = v.InferOutput<typeof AppRuntimeRequestEnvelopeSchema>;

export const AppRuntimeErrorPayloadSchema = v.strictObject({
  code: v.string(),
  message: v.string(),
  status: v.optional(v.number()),
  details: v.optional(v.record(v.string(), v.unknown())),
});

export type AppRuntimeErrorPayload = v.InferOutput<typeof AppRuntimeErrorPayloadSchema>;

export const AppRuntimeResponseEnvelopeSchema = v.strictObject({
  version: v.literal(APP_RUNTIME_PROTOCOL_VERSION),
  type: v.literal("nolo:runtime:response"),
  requestId: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
  ok: v.boolean(),
  data: v.optional(v.unknown()),
  error: v.optional(AppRuntimeErrorPayloadSchema),
});

export type AppRuntimeResponseEnvelope = v.InferOutput<typeof AppRuntimeResponseEnvelopeSchema>;

export function safeParseAppRuntimeRequest(input: unknown) {
  return v.safeParse(AppRuntimeRequestEnvelopeSchema, input);
}

export function safeParseAppRuntimeResponse(input: unknown) {
  return v.safeParse(AppRuntimeResponseEnvelopeSchema, input);
}

export const AppRuntimeStreamChunkEnvelopeSchema = v.strictObject({
  version: v.literal(APP_RUNTIME_PROTOCOL_VERSION),
  type: v.literal("nolo:runtime:stream-chunk"),
  requestId: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
  delta: v.optional(v.string()),
  reasoningDelta: v.optional(v.string()),
  usage: v.optional(
    v.strictObject({
      inputTokens: v.optional(v.number()),
      outputTokens: v.optional(v.number()),
    }),
  ),
  finishReason: v.optional(v.string()),
});

export type AppRuntimeStreamChunkEnvelope = v.InferOutput<typeof AppRuntimeStreamChunkEnvelopeSchema>;

export function safeParseAppRuntimeStreamChunk(input: unknown) {
  return v.safeParse(AppRuntimeStreamChunkEnvelopeSchema, input);
}


const sharedTextEncoder = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;

export function utf8ByteLength(value: unknown): number {
  const serialized = JSON.stringify(value ?? null) ?? "null";
  if (sharedTextEncoder) {
    return sharedTextEncoder.encode(serialized).byteLength;
  }
  return serialized.length;
}
