/**
 * Shared Valibot API procedure contracts for Cloudflare proxy routes
 * (`/api/cf-browser/render`, `/api/cloudflare-crawl*`, `/api/cf-speech-to-text`).
 *
 * Consolidates the 4 former Browser Rendering routes (`/api/cf-screenshot`,
 * `/api/cf-markdown`, `/api/cf-pdf`, `/api/cf-json`) into a single
 * mode-dispatched contract (`POST /api/cf-browser/render`).
 */
import * as v from "valibot";
import { defineApiContract } from "desktop-runtime/apiContract";

export const CLOUDFLARE_API_PATHS = Object.freeze({
  browserRender: "/api/cf-browser/render",
  crawlStart: "/api/cloudflare-crawl",
  crawlStatus: "/api/cloudflare-crawl/:jobId",
  speechToText: "/api/cf-speech-to-text",
} as const);

export const CfBrowserRenderModeSchema = v.picklist([
  "screenshot",
  "markdown",
  "pdf",
  "json",
]);
export type CfBrowserRenderMode = v.InferOutput<typeof CfBrowserRenderModeSchema>;

const NonEmptyString = v.pipe(v.string(), v.minLength(1));

export const CfBrowserRenderInputSchema = v.object({
  mode: CfBrowserRenderModeSchema,
  url: v.optional(v.string()),
  html: v.optional(v.string()),
  fullPage: v.optional(v.boolean()),
  viewport: v.optional(v.record(v.string(), v.unknown())),
  gotoOptions: v.optional(v.record(v.string(), v.unknown())),
  rejectRequestPattern: v.optional(v.array(v.string())),
  pdfOptions: v.optional(v.record(v.string(), v.unknown())),
  prompt: v.optional(v.string()),
  response_format: v.optional(v.unknown()),
  dialogId: v.optional(v.string()),
});

export const CfBrowserRenderOutputSchema = v.object({
  dataUrl: v.optional(v.string()),
  mimeType: v.optional(v.string()),
  filename: v.optional(v.string()),
  markdown: v.optional(v.string()),
  result: v.optional(v.unknown()),
  success: v.optional(v.boolean()),
  browserMsUsed: v.optional(v.number()),
  source: v.string(),
});

export const CloudflareCrawlFormatSchema = v.picklist([
  "markdown",
  "html",
  "text",
  "screenshot",
  "links",
]);

export const CloudflareCrawlStartInputSchema = v.object({
  url: NonEmptyString,
  limit: v.optional(v.number()),
  depth: v.optional(v.number()),
  formats: v.optional(v.array(CloudflareCrawlFormatSchema)),
  render: v.optional(v.boolean()),
  source: v.optional(v.string()),
  wait: v.optional(v.boolean()),
  maxAge: v.optional(v.number()),
  modifiedSince: v.optional(v.union([v.string(), v.number()])),
  options: v.optional(v.record(v.string(), v.unknown())),
});

export const CloudflareCrawlStatusInputSchema = v.object({
  jobId: NonEmptyString,
  limit: v.optional(v.number()),
  cursor: v.optional(v.string()),
  status: v.optional(v.string()),
});

export const cfBrowserRenderContract = defineApiContract({
  method: "POST",
  path: CLOUDFLARE_API_PATHS.browserRender,
  auth: "required",
  input: CfBrowserRenderInputSchema,
  output: CfBrowserRenderOutputSchema,
});

export const cloudflareCrawlStartContract = defineApiContract({
  method: "POST",
  path: CLOUDFLARE_API_PATHS.crawlStart,
  auth: "required",
  input: CloudflareCrawlStartInputSchema,
  output: v.record(v.string(), v.unknown()),
});

export const cloudflareCrawlStatusContract = defineApiContract({
  method: "GET",
  path: CLOUDFLARE_API_PATHS.crawlStatus,
  auth: "required",
  input: CloudflareCrawlStatusInputSchema,
  output: v.record(v.string(), v.unknown()),
});

export const cfSpeechToTextContract = defineApiContract({
  method: "POST",
  path: CLOUDFLARE_API_PATHS.speechToText,
  auth: "required",
  input: v.unknown(),
  output: v.record(v.string(), v.unknown()),
});

export const CLOUDFLARE_API_CONTRACTS = Object.freeze([
  cfBrowserRenderContract,
  cloudflareCrawlStartContract,
  cloudflareCrawlStatusContract,
  cfSpeechToTextContract,
] as const);

export type CfBrowserRenderInput = v.InferOutput<typeof CfBrowserRenderInputSchema>;
export type CfBrowserRenderOutput = v.InferOutput<typeof CfBrowserRenderOutputSchema>;
