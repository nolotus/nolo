/**
 * Shared Valibot API procedure contracts for Cross-Platform Chat & Memory Portability
 * (import batches from ChatGPT/Claude/Nolo archives + paginated export).
 */
import * as v from "valibot";
import { defineApiContract } from "desktop-runtime/apiContract";

export const CHAT_PORTABILITY_API_PATHS = Object.freeze({
  import: "/api/portability/import",
  imports: "/api/portability/imports",
  importBatch: "/api/portability/imports/:batchId",
  export: "/api/portability/export",
} as const);

export const PORTABILITY_MAX_CHUNK_CONVERSATIONS = 50;
export const PORTABILITY_MAX_MESSAGES_PER_CONVERSATION = 5_000;
export const PORTABILITY_EXPORT_DEFAULT_LIMIT = 50;
export const PORTABILITY_EXPORT_MAX_LIMIT = 100;
/** Max valid ULID 48-bit epoch timestamp (ms): 2^48 - 1 (year 10889). */
export const PORTABILITY_MAX_EPOCH_MS = 281_474_976_710_655;

const NonEmptyString = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(512));
const SafeIdString = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1),
  v.maxLength(256),
);
const BoundedEpochMs = v.pipe(
  v.number(),
  v.finite(),
  v.minValue(0),
  v.maxValue(PORTABILITY_MAX_EPOCH_MS),
);

export const PortabilitySourceSchema = v.picklist(["chatgpt", "claude", "deepseek", "grok", "gemini", "nolo"]);
export type PortabilitySource = v.InferOutput<typeof PortabilitySourceSchema>;

export const PortabilityBatchStatusSchema = v.picklist([
  "running",
  "completed",
  "partial",
  "failed",
]);
export type PortabilityBatchStatus = v.InferOutput<typeof PortabilityBatchStatusSchema>;

export const PortableAttachmentNoteSchema = v.object({
  kind: v.picklist(["image", "file", "audio", "unknown"]),
  name: v.optional(v.pipe(v.string(), v.maxLength(512))),
  mimeType: v.optional(v.pipe(v.string(), v.maxLength(128))),
  assetPointer: v.optional(v.pipe(v.string(), v.maxLength(512))),
});

export const PortableMessageInputSchema = v.object({
  externalId: v.optional(v.pipe(v.string(), v.maxLength(256))),
  role: v.picklist(["user", "assistant", "system", "tool"]),
  content: v.pipe(v.string(), v.maxLength(2_000_000)),
  reasoningContent: v.optional(v.pipe(v.string(), v.maxLength(500_000))),
  createdAt: v.optional(BoundedEpochMs),
  model: v.optional(v.pipe(v.string(), v.maxLength(128))),
  attachments: v.optional(v.pipe(v.array(PortableAttachmentNoteSchema), v.maxLength(64))),
  toolCalls: v.optional(v.pipe(v.array(v.unknown()), v.maxLength(64))),
  toolCallId: v.optional(v.pipe(v.string(), v.maxLength(256))),
  toolName: v.optional(v.pipe(v.string(), v.maxLength(128))),
});

export const PortableConversationInputSchema = v.object({
  externalId: SafeIdString,
  source: PortabilitySourceSchema,
  title: v.pipe(v.string(), v.maxLength(512)),
  createdAt: BoundedEpochMs,
  updatedAt: BoundedEpochMs,
  messages: v.pipe(
    v.array(PortableMessageInputSchema),
    v.minLength(1),
    v.maxLength(PORTABILITY_MAX_MESSAGES_PER_CONVERSATION),
  ),
  tags: v.optional(v.pipe(v.array(v.pipe(v.string(), v.maxLength(128))), v.maxLength(32))),
  spaceId: v.optional(v.pipe(v.string(), v.maxLength(128))),
  summary: v.optional(v.pipe(v.string(), v.maxLength(32_000))),
});

export const ImportStartInputSchema = v.object({
  action: v.literal("start"),
  source: PortabilitySourceSchema,
  filename: v.optional(v.pipe(v.string(), v.maxLength(256))),
  expectedConversations: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(0))),
});

export const ImportChunkInputSchema = v.object({
  action: v.literal("chunk"),
  batchId: SafeIdString,
  conversations: v.pipe(
    v.array(PortableConversationInputSchema),
    v.minLength(1),
    v.maxLength(PORTABILITY_MAX_CHUNK_CONVERSATIONS),
  ),
});

export const ImportFinishInputSchema = v.object({
  action: v.literal("finish"),
  batchId: SafeIdString,
  status: v.optional(v.picklist(["completed", "partial", "failed"])),
});

export const ChatPortabilityImportInputSchema = v.variant("action", [
  ImportStartInputSchema,
  ImportChunkInputSchema,
  ImportFinishInputSchema,
]);
export type ChatPortabilityImportInput = v.InferOutput<
  typeof ChatPortabilityImportInputSchema
>;

export const ImportBatchSummarySchema = v.object({
  batchId: v.string(),
  source: PortabilitySourceSchema,
  filename: v.optional(v.string()),
  status: PortabilityBatchStatusSchema,
  dialogCount: v.number(),
  updatedDialogCount: v.number(),
  messageCount: v.number(),
  createdAt: v.string(),
  updatedAt: v.string(),
});
export type ImportBatchSummary = v.InferOutput<typeof ImportBatchSummarySchema>;

export const ChatPortabilityImportOutputSchema = v.union([
  v.object({
    batch: ImportBatchSummarySchema,
  }),
  v.object({
    batchId: v.string(),
    importedCount: v.number(),
    updatedCount: v.number(),
    messageCount: v.number(),
    totalDialogCount: v.number(),
  }),
]);

export const ChatPortabilityExportInputSchema = v.object({
  format: v.picklist(["chatgpt", "nolo"]),
  dialogIds: v.optional(v.pipe(v.array(NonEmptyString), v.maxLength(500))),
  cursor: v.optional(v.pipe(v.string(), v.maxLength(512))),
  limit: v.optional(
    v.pipe(
      v.number(),
      v.safeInteger(),
      v.minValue(1),
      v.maxValue(PORTABILITY_EXPORT_MAX_LIMIT),
    ),
  ),
});
export type ChatPortabilityExportInput = v.InferOutput<
  typeof ChatPortabilityExportInputSchema
>;

export const ChatPortabilityExportOutputSchema = v.object({
  format: v.picklist(["chatgpt", "nolo"]),
  conversations: v.array(PortableConversationInputSchema),
  nextCursor: v.optional(v.string()),
  hasMore: v.boolean(),
});

export const chatPortabilityImportContract = defineApiContract({
  method: "POST",
  path: CHAT_PORTABILITY_API_PATHS.import,
  auth: "required",
  input: ChatPortabilityImportInputSchema,
  output: ChatPortabilityImportOutputSchema,
});

export const chatPortabilityListImportsContract = defineApiContract({
  method: "GET",
  path: CHAT_PORTABILITY_API_PATHS.imports,
  auth: "required",
  input: v.optional(v.unknown()),
  output: v.object({
    batches: v.array(ImportBatchSummarySchema),
  }),
});

export const chatPortabilityDeleteImportContract = defineApiContract({
  method: "DELETE",
  path: CHAT_PORTABILITY_API_PATHS.importBatch,
  auth: "required",
  input: v.optional(v.unknown()),
  output: v.object({
    batchId: v.string(),
    deletedDialogs: v.number(),
    deletedMessages: v.number(),
  }),
});

export const chatPortabilityExportContract = defineApiContract({
  method: "POST",
  path: CHAT_PORTABILITY_API_PATHS.export,
  auth: "required",
  input: ChatPortabilityExportInputSchema,
  output: ChatPortabilityExportOutputSchema,
});
