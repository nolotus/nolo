/**
 * Shared cross-platform Attachment / File contract.
 *
 * Pure TypeScript + Valibot: zero React, DOM, Node, or platform-origin
 * dependencies. Reuses the existing File/Image metadata model (no parallel
 * Attachment database), enforces binary-only transfer (no Base64 JSON for
 * files), isolates active-content MIME types (HTML/SVG/XML/JS), sanitizes
 * filenames, and validates file size limits.
 */
import * as v from "valibot";

const NonEmptyString = v.pipe(v.string(), v.trim(), v.minLength(1));

export const ATTACHMENT_MAX_BYTES = 50 * 1024 * 1024; // 50 MiB
export const ATTACHMENT_FILENAME_MAX_LENGTH = 180;

/**
 * Active-content MIME types that MUST NEVER be rendered inline on the platform
 * origin. Mirrors and extends `packages/database/server/routes/fileRead.ts`.
 */
export const ACTIVE_CONTENT_MIME_TYPES: ReadonlySet<string> = new Set([
  "text/html",
  "application/xhtml+xml",
  "image/svg+xml",
  "text/xml",
  "application/xml",
  "text/javascript",
  "application/javascript",
  "application/ecmascript",
  "text/ecmascript",
  "application/x-javascript",
  "text/xsl",
  "application/xslt+xml",
  "multipart/related",
]);

const ACTIVE_CONTENT_EXTENSIONS: ReadonlySet<string> = new Set([
  ".html",
  ".htm",
  ".xhtml",
  ".shtml",
  ".svg",
  ".svgz",
  ".xml",
  ".xsl",
  ".xslt",
  ".js",
  ".mjs",
  ".cjs",
]);

export const normalizeAttachmentMimeType = (
  mimeType: string | null | undefined,
): string => {
  if (typeof mimeType !== "string") return "application/octet-stream";
  const base = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  return base.length > 0 ? base : "application/octet-stream";
};

export const isActiveContentMimeType = (
  mimeType: string | null | undefined,
): boolean => ACTIVE_CONTENT_MIME_TYPES.has(normalizeAttachmentMimeType(mimeType));

export const hasActiveContentExtension = (
  filename: string | null | undefined,
): boolean => {
  if (typeof filename !== "string") return false;
  const segments = filename
    .split(/[\\/]+/)
    .filter(
      (s) =>
        s.replace(/[\x00-\x1f\x7f\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "").trim().length >
        0,
    );
  const lastSegment = segments.length > 0 ? segments[segments.length - 1]! : "";
  const normalized = lastSegment
    .replace(/[\x00-\x1f\x7f\u200E\u200F\u202A-\u202E\u2066-\u2069.\s]+$/g, "")
    .toLowerCase();
  const dotIndex = normalized.lastIndexOf(".");
  if (dotIndex < 0) return false;
  return ACTIVE_CONTENT_EXTENSIONS.has(normalized.slice(dotIndex));
};

export interface AttachmentContentSecurityPolicy {
  declaredMimeType: string;
  effectiveContentType: string;
  activeContentIsolated: boolean;
  contentDisposition: "inline" | "attachment";
  xContentTypeOptions: "nosniff";
  cacheControl: string;
  contentSecurityPolicy?: string;
}

/**
 * Computes fail-closed delivery headers for an attachment.
 * HTML, SVG, XML, and JavaScript payloads are ALWAYS downgraded to
 * `application/octet-stream` with `Content-Disposition: attachment`,
 * `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: sandbox; default-src 'none'`.
 */
export const resolveAttachmentContentSecurity = (
  mimeType: string | null | undefined,
  filename?: string | null,
): AttachmentContentSecurityPolicy => {
  const declaredMimeType = normalizeAttachmentMimeType(mimeType);
  const activeContentIsolated =
    isActiveContentMimeType(declaredMimeType) ||
    hasActiveContentExtension(filename);

  if (activeContentIsolated) {
    return {
      declaredMimeType,
      effectiveContentType: "application/octet-stream",
      activeContentIsolated: true,
      contentDisposition: "attachment",
      xContentTypeOptions: "nosniff",
      cacheControl: "private, no-store",
      contentSecurityPolicy: "sandbox; default-src 'none'",
    };
  }

  return {
    declaredMimeType,
    effectiveContentType: declaredMimeType,
    activeContentIsolated: false,
    contentDisposition: "attachment",
    xContentTypeOptions: "nosniff",
    cacheControl: "private, no-store",
  };
};

// Strips ASCII control characters, BiDi overrides, path separators, and header-breaking chars.
const UNSAFE_FILENAME_CHARS_RE =
  /[\x00-\x1f\x7f<>:"/\\|?*\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

/**
 * Sanitizes an untrusted filename into a safe single-segment basename suitable
 * for storage display and RFC 6266 `Content-Disposition` headers.
 */
export const sanitizeAttachmentFilename = (
  rawName: string | null | undefined,
  fallback = "attachment",
): string => {
  if (typeof rawName !== "string") return fallback;
  // Take only the last path segment if separators are present.
  const segments = rawName.split(/[\\/]+/).filter(Boolean);
  const lastSegment = segments.length > 0 ? segments[segments.length - 1] : "";

  let cleaned = lastSegment
    .replace(UNSAFE_FILENAME_CHARS_RE, "_")
    .replace(/\.{2,}/g, ".")
    .replace(/\s+/g, " ")
    .trim();

  // Strip leading dots/spaces to prevent hidden files or "." / ".."
  cleaned = cleaned.replace(/^[.\s]+/, "").replace(/[.\s]+$/, "");

  if (!cleaned || cleaned === "." || cleaned === "..") {
    return fallback;
  }

  if (cleaned.length > ATTACHMENT_FILENAME_MAX_LENGTH) {
    const dotIndex = cleaned.lastIndexOf(".");
    if (dotIndex > 0 && cleaned.length - dotIndex <= 16) {
      const ext = cleaned.slice(dotIndex);
      const stem = cleaned
        .slice(0, ATTACHMENT_FILENAME_MAX_LENGTH - ext.length)
        .replace(/[.\s]+$/, "");
      cleaned = `${stem || fallback}${ext}`;
    } else {
      cleaned = cleaned.slice(0, ATTACHMENT_FILENAME_MAX_LENGTH);
    }
  }

  return cleaned;
};

/**
 * Builds an RFC 6266 safe `Content-Disposition` header value using a sanitized
 * ASCII fallback and UTF-8 percent-encoded `filename*`.
 */
export const buildSafeContentDisposition = (
  disposition: "inline" | "attachment",
  rawFilename: string | null | undefined,
): string => {
  const safeName = sanitizeAttachmentFilename(rawFilename);
  const asciiFallback = safeName
    .replace(/[^\x20-\x7e]/g, "_")
    .replace(/["\\;]/g, "_")
    .trim() || "attachment";
  const encodedUtf8 = encodeURIComponent(safeName).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
};

export type AttachmentSizeValidationResult =
  | { ok: true; size: number; maxBytes: number }
  | {
      ok: false;
      code: "INVALID_SIZE" | "ATTACHMENT_TOO_LARGE";
      message: string;
      maxBytes: number;
    };

export const validateAttachmentSize = (
  size: number,
  maxBytes = ATTACHMENT_MAX_BYTES,
): AttachmentSizeValidationResult => {
  const finiteMax = Number.isFinite(maxBytes) ? maxBytes : ATTACHMENT_MAX_BYTES;
  const effectiveMax = Math.min(
    Math.max(1, Math.floor(finiteMax)),
    ATTACHMENT_MAX_BYTES,
  );
  if (!Number.isSafeInteger(size) || size < 0) {
    return {
      ok: false,
      code: "INVALID_SIZE",
      message: "Attachment size must be a non-negative safe integer.",
      maxBytes: effectiveMax,
    };
  }
  if (size > effectiveMax) {
    return {
      ok: false,
      code: "ATTACHMENT_TOO_LARGE",
      message: `Attachment size ${size} bytes exceeds limit of ${effectiveMax} bytes.`,
      maxBytes: effectiveMax,
    };
  }
  return { ok: true, size, maxBytes: effectiveMax };
};

// ── Valibot Schemas ─────────────────────────────────────────────────────────

export const AttachmentFileIdSchema = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1),
  v.check(
    (value) => !/[\\/\0]/.test(value),
    "Attachment fileId must not contain path separators or NUL bytes.",
  ),
);

/**
 * Permitted binary transfer mechanisms. Base64-in-JSON is intentionally
 * excluded to avoid 33% payload inflation and main-thread memory spikes.
 */
export const AttachmentTransferModeSchema = v.picklist([
  "blob",
  "arrayBuffer",
  "readableStream",
  "httpStream",
]);

export const AttachmentOwnerTypeSchema = v.picklist(["user", "space"]);

export const AttachmentMetadataSchema = v.object({
  id: NonEmptyString,
  fileKey: NonEmptyString,
  originalName: v.string(),
  safeFilename: NonEmptyString,
  mimeType: NonEmptyString,
  effectiveContentType: NonEmptyString,
  size: v.pipe(v.number(), v.integer(), v.minValue(0)),
  sha256: v.optional(NonEmptyString),
  fileCategory: v.optional(v.string()),
  ownerType: AttachmentOwnerTypeSchema,
  ownerId: NonEmptyString,
  spaceId: v.optional(v.nullable(v.string())),
  createdAt: v.optional(v.string()),
  activeContentIsolated: v.boolean(),
  contentDisposition: v.picklist(["inline", "attachment"]),
});
export type AttachmentMetadata = v.InferOutput<typeof AttachmentMetadataSchema>;

export const AttachmentDescribeInputSchema = v.object({
  fileId: AttachmentFileIdSchema,
  spaceId: v.optional(v.nullable(v.string())),
  maxBytes: v.optional(
    v.pipe(
      v.number(),
      v.integer(),
      v.minValue(1),
      v.maxValue(ATTACHMENT_MAX_BYTES),
    ),
  ),
});
export type AttachmentDescribeInput = v.InferInput<
  typeof AttachmentDescribeInputSchema
>;

export const AttachmentReadInputSchema = v.object({
  fileId: AttachmentFileIdSchema,
  spaceId: v.optional(v.nullable(v.string())),
  maxBytes: v.optional(
    v.pipe(
      v.number(),
      v.integer(),
      v.minValue(1),
      v.maxValue(ATTACHMENT_MAX_BYTES),
    ),
  ),
  transferMode: v.optional(AttachmentTransferModeSchema, "readableStream"),
});
export type AttachmentReadInput = v.InferInput<typeof AttachmentReadInputSchema>;
