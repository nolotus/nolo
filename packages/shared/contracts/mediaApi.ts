/**
 * Shared Valibot API procedure contracts for Media processing routes
 * (unified image generation, OCR, markdown rendering, STT/transcription,
 * and media jobs).
 *
 * Consolidates the 3 former image generation routes
 * (`/api/gemini-image-preview`, `/api/openai-image`, `/api/chatgpt-web-image`)
 * into a single provider-dispatched contract (`POST /api/media/image`).
 */
import * as v from "valibot";
import { defineApiContract } from "desktop-runtime/apiContract";

export const MEDIA_API_PATHS = Object.freeze({
  image: "/api/media/image",
  renderMarkdown: "/api/render-markdown",
  googleDocumentOcr: "/api/google-document-ocr",
  olmOcr: "/api/olm-ocr",
  stt: "/api/stt",
  transcribeVideo: "/api/transcribe-video",
  transcribeMedia: "/api/transcribe-media",
  mediaJobs: "/api/media-jobs",
  mediaJobDetail: "/api/media-jobs/:jobId",
  mediaJobAction: "/api/media-jobs/:jobId/:action",
} as const);

const NonEmptyString = v.pipe(v.string(), v.minLength(1));
const LooseRecord = v.record(v.string(), v.unknown());
const OptionalRecord = v.optional(LooseRecord);

const ImageInputAssetSchema = v.object({
  data: NonEmptyString,
  mimeType: v.optional(v.string()),
});

export const MediaImageProviderSchema = v.picklist([
  "gemini",
  "openai",
  "chatgpt-web",
]);
export type MediaImageProvider = v.InferOutput<typeof MediaImageProviderSchema>;

export const GeminiImageInputSchema = v.object({
  provider: v.literal("gemini"),
  prompt: NonEmptyString,
  images: v.optional(v.array(ImageInputAssetSchema)),
  aspectRatio: v.optional(v.string()),
  imageSize: v.optional(v.string()),
  model: v.optional(v.string()),
  dialogId: v.optional(v.string()),
});

export const OpenAIImageInputSchema = v.object({
  provider: v.literal("openai"),
  prompt: NonEmptyString,
  operation: v.optional(v.picklist(["generate", "edit"])),
  images: v.optional(v.array(ImageInputAssetSchema)),
  mask: v.optional(ImageInputAssetSchema),
  size: v.optional(v.picklist(["1024x1024", "1024x1536", "1536x1024", "auto"])),
  quality: v.optional(v.picklist(["low", "medium", "high", "auto"])),
  background: v.optional(v.picklist(["transparent", "opaque", "auto"])),
  outputFormat: v.optional(v.picklist(["png", "jpeg", "webp"])),
  outputCompression: v.optional(v.number()),
  moderation: v.optional(v.picklist(["low", "auto"])),
  n: v.optional(v.number()),
  model: v.optional(v.string()),
  dialogId: v.optional(v.string()),
});

export const ChatgptWebImageInputSchema = v.object({
  provider: v.literal("chatgpt-web"),
  prompt: NonEmptyString,
  dialogId: v.optional(v.string()),
  agentKey: v.optional(v.string()),
});

export const MediaImageInputSchema = v.variant("provider", [
  GeminiImageInputSchema,
  OpenAIImageInputSchema,
  ChatgptWebImageInputSchema,
]);
export type MediaImageInput = v.InferOutput<typeof MediaImageInputSchema>;

export const RenderMarkdownInputSchema = v.object({
  markdown: v.string(),
  theme: v.optional(v.string()),
});

export const TranscribeVideoInputSchema = v.object({
  url: NonEmptyString,
  language: v.optional(v.string()),
  dialogId: v.optional(v.string()),
  p: v.optional(v.union([v.number(), v.array(v.number())])),
});

export const mediaImageContract = defineApiContract({
  method: "POST",
  path: MEDIA_API_PATHS.image,
  auth: "required",
  input: MediaImageInputSchema,
  output: LooseRecord,
});

export const renderMarkdownContract = defineApiContract({
  method: "POST",
  path: MEDIA_API_PATHS.renderMarkdown,
  auth: "required",
  input: RenderMarkdownInputSchema,
  output: v.unknown(),
});

export const googleDocumentOcrContract = defineApiContract({
  method: "POST",
  path: MEDIA_API_PATHS.googleDocumentOcr,
  auth: "required",
  input: v.unknown(),
  output: LooseRecord,
});

export const olmOcrContract = defineApiContract({
  method: "POST",
  path: MEDIA_API_PATHS.olmOcr,
  auth: "required",
  input: v.unknown(),
  output: LooseRecord,
});

export const sttContract = defineApiContract({
  method: "POST",
  path: MEDIA_API_PATHS.stt,
  auth: "required",
  input: v.unknown(),
  output: LooseRecord,
});

export const transcribeVideoContract = defineApiContract({
  method: "POST",
  path: MEDIA_API_PATHS.transcribeVideo,
  auth: "required",
  input: TranscribeVideoInputSchema,
  output: LooseRecord,
});

export const transcribeMediaContract = defineApiContract({
  method: "POST",
  path: MEDIA_API_PATHS.transcribeMedia,
  auth: "required",
  input: v.unknown(),
  output: LooseRecord,
});

export const mediaJobsCreateContract = defineApiContract({
  method: "POST",
  path: MEDIA_API_PATHS.mediaJobs,
  auth: "required",
  input: LooseRecord,
  output: LooseRecord,
});

export const mediaJobDetailContract = defineApiContract({
  method: "GET",
  path: MEDIA_API_PATHS.mediaJobDetail,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const mediaJobActionGetContract = defineApiContract({
  method: "GET",
  path: MEDIA_API_PATHS.mediaJobAction,
  auth: "required",
  input: OptionalRecord,
  output: v.unknown(),
});

export const mediaJobActionPostContract = defineApiContract({
  method: "POST",
  path: MEDIA_API_PATHS.mediaJobAction,
  auth: "required",
  input: v.unknown(),
  output: LooseRecord,
});

export const mediaJobActionPutContract = defineApiContract({
  method: "PUT",
  path: MEDIA_API_PATHS.mediaJobAction,
  auth: "required",
  input: v.unknown(),
  output: LooseRecord,
});

export const MEDIA_API_CONTRACTS = Object.freeze([
  mediaImageContract,
  renderMarkdownContract,
  googleDocumentOcrContract,
  olmOcrContract,
  sttContract,
  transcribeVideoContract,
  transcribeMediaContract,
  mediaJobsCreateContract,
  mediaJobDetailContract,
  mediaJobActionGetContract,
  mediaJobActionPostContract,
  mediaJobActionPutContract,
] as const);
