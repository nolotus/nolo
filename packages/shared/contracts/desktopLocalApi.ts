/**
 * Shared Valibot API procedure contracts for Desktop Local Preview and
 * Browse Context routes (`NOLO_DESKTOP=1` loopback-only endpoints).
 */
import * as v from "valibot";
import { defineApiContract } from "desktop-runtime/apiContract";

export const DESKTOP_LOCAL_API_PATHS = Object.freeze({
  browseContext: "/api/desktop/browse-context",
  localPreviewStart: "/api/local-preview/start",
  localPreviewStatus: "/api/local-preview/status",
  localPreviewStop: "/api/local-preview/stop",
} as const);

const NonEmptyString = v.pipe(v.string(), v.minLength(1));
const LooseRecord = v.record(v.string(), v.unknown());

export const DesktopBrowseContextInputSchema = v.object({
  message: v.optional(v.string()),
});

export const LocalPreviewStartInputSchema = v.object({
  previewId: NonEmptyString,
  root: v.optional(v.string()),
});

export const LocalPreviewIdInputSchema = v.object({
  previewId: NonEmptyString,
});

export const desktopBrowseContextContract = defineApiContract({
  method: "POST",
  path: DESKTOP_LOCAL_API_PATHS.browseContext,
  auth: "none",
  input: DesktopBrowseContextInputSchema,
  output: LooseRecord,
});

export const localPreviewStartContract = defineApiContract({
  method: "POST",
  path: DESKTOP_LOCAL_API_PATHS.localPreviewStart,
  auth: "none",
  input: LocalPreviewStartInputSchema,
  output: LooseRecord,
});

export const localPreviewStatusContract = defineApiContract({
  method: "POST",
  path: DESKTOP_LOCAL_API_PATHS.localPreviewStatus,
  auth: "none",
  input: LocalPreviewIdInputSchema,
  output: LooseRecord,
});

export const localPreviewStopContract = defineApiContract({
  method: "POST",
  path: DESKTOP_LOCAL_API_PATHS.localPreviewStop,
  auth: "none",
  input: LocalPreviewIdInputSchema,
  output: v.object({ stopped: v.boolean() }),
});

export const DESKTOP_LOCAL_API_CONTRACTS = Object.freeze([
  desktopBrowseContextContract,
  localPreviewStartContract,
  localPreviewStatusContract,
  localPreviewStopContract,
] as const);
