import * as v from "valibot";
import { ResourceKindSchema, type ResourceKind } from "./resourceRef";

export const SSR_INITIAL_PATH_HYDRATION = "initialPath";
export const NOLO_REACT_UI_RUNTIMES = ["react", "preact-compat"] as const;
export type NoloReactUiRuntime = (typeof NOLO_REACT_UI_RUNTIMES)[number];

export const APP_MANIFEST_FILENAME = "nolo.app.json";
export const APP_MANIFEST_MAX_BYTES = 64 * 1024;
export const APP_MANIFEST_MAX_RESOURCES = 32;
export const APP_MANIFEST_MAX_SSR_PREFETCH = 8;
const APP_MANIFEST_DESCRIPTION_MAX_LENGTH = 512;
const APP_MANIFEST_ALIAS_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;

const FORBIDDEN_ALIASES = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Canonical allowlist of valid operations per ResourceKind.
 * Manifest declarations and binding grants must only use operations
 * valid for the declared resource kind.
 */
export const RESOURCE_KIND_OPERATIONS = {
  table: ["read", "query", "write", "delete", "schema_read"],
  table_row: ["read", "write", "delete"],
  page: ["read", "write"],
  file: ["read", "write", "delete"],
  image: ["read", "write", "delete"],
  attachment: ["read", "write", "delete"],
  app: ["read", "invoke"],
  agent: ["read", "invoke"],
  dialog: ["read", "append"],
  automation: ["read", "trigger"],
  /** Space collection: defaults to read-only (`read`, `query`), with explicit opt-in `write` for file uploads. */
  space: ["read", "query", "write"],
} as const satisfies Record<ResourceKind, readonly string[]>;

export function isValidOperationForKind(kind: ResourceKind, operation: string): boolean {
  if (typeof kind !== "string" || !Object.hasOwn(RESOURCE_KIND_OPERATIONS, kind)) {
    return false;
  }
  const allowed = RESOURCE_KIND_OPERATIONS[kind] as readonly string[];
  return allowed.includes(operation);
}

export function isValidManifestAlias(alias: string): boolean {
  if (!APP_MANIFEST_ALIAS_PATTERN.test(alias)) return false;
  if (FORBIDDEN_ALIASES.has(alias)) return false;
  return true;
}

export const ManifestAliasSchema = v.pipe(
  v.string(),
  v.minLength(1),
  v.maxLength(64),
  v.check(isValidManifestAlias, "Alias must match /^[a-z][a-z0-9_-]{0,63}$/ and not be a reserved property name"),
);

const OperationNameSchema = v.pipe(
  v.string(),
  v.minLength(1),
  v.maxLength(64),
);

export const RESOURCE_BINDING_MODES = ["fixed", "user"] as const;
export type ResourceBindingMode = (typeof RESOURCE_BINDING_MODES)[number];

export const TEMPLATE_COLUMN_TYPES = [
  "text",
  "number",
  "boolean",
  "date",
  "datetime",
  "select",
  "multi_select",
  "url",
  "json",
] as const;

const APP_MANIFEST_TEMPLATE_MAX_COLUMNS = 32;
const APP_MANIFEST_TEMPLATE_MAX_SEED_ROWS = 20;
const APP_MANIFEST_TEMPLATE_MAX_SEED_BYTES = 16 * 1024;

export const ResourceTemplateColumnSchema = v.strictObject({
  name: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
  type: v.picklist(TEMPLATE_COLUMN_TYPES),
  required: v.optional(v.boolean()),
  options: v.optional(v.pipe(v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(64))), v.maxLength(32))),
  description: v.optional(v.pipe(v.string(), v.maxLength(256))),
});

/**
 * Pure declarative resource template for zero-config user-owned resource creation (Phase 6A).
 * Strictly data-only (never executable code) and bounded in columns, seed rows, and byte size.
 */
export const ResourceTemplateSchema = v.pipe(
  v.strictObject({
    version: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(1000)),
    title: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
    description: v.optional(v.pipe(v.string(), v.maxLength(APP_MANIFEST_DESCRIPTION_MAX_LENGTH))),
    columns: v.optional(
      v.pipe(
        v.array(ResourceTemplateColumnSchema),
        v.minLength(1),
        v.maxLength(APP_MANIFEST_TEMPLATE_MAX_COLUMNS),
        v.check(
          (cols) => new Set(cols.map((c) => c.name.toLowerCase())).size === cols.length,
          "template column names must be unique",
        ),
      ),
    ),
    seedRows: v.optional(
      v.pipe(
        v.array(v.record(v.string(), v.unknown())),
        v.maxLength(APP_MANIFEST_TEMPLATE_MAX_SEED_ROWS),
        v.check(
          (rows) => {
            try {
              const serialized = JSON.stringify(rows);
              return (
                typeof serialized === "string" &&
                new TextEncoder().encode(serialized).byteLength <= APP_MANIFEST_TEMPLATE_MAX_SEED_BYTES
              );
            } catch {
              return false;
            }
          },
          `template seedRows must be JSON-serializable and cannot exceed ${APP_MANIFEST_TEMPLATE_MAX_SEED_BYTES} bytes`,
        ),
      ),
    ),
  }),
);

export type ResourceTemplate = v.InferOutput<typeof ResourceTemplateSchema>;

export const ResourceManifestEntrySchema = v.pipe(
  v.strictObject({
    kind: ResourceKindSchema,
    /**
     * Phase 6A binding mode:
     * - "fixed" (default when omitted): Publisher binds a specific shared or owner resource.
     * - "user": Current logged-in user binds their own resource (or auto-provisions from `template`).
     */
    bindingMode: v.optional(v.picklist(RESOURCE_BINDING_MODES)),
    operations: v.pipe(
      v.array(OperationNameSchema),
      v.minLength(1, "operations must contain at least one operation"),
      v.maxLength(16, "operations cannot exceed 16 entries"),
      v.check(
        (ops) => new Set(ops).size === ops.length,
        "operations must not contain duplicates",
      ),
    ),
    required: v.optional(v.boolean()),
    description: v.optional(
      v.pipe(
        v.string(),
        v.maxLength(APP_MANIFEST_DESCRIPTION_MAX_LENGTH),
      ),
    ),
    /** Optional declarative template for `bindingMode: "user"` zero-config auto-initialization. */
    template: v.optional(ResourceTemplateSchema),
    /** Optional plain-language disclosure if data may be sent to an external service. */
    externalDataNotice: v.optional(v.pipe(v.string(), v.maxLength(256))),
    /** Allow unauthenticated read-only (`read`/`query`/`schema_read`) access on public/link-visible Apps. */
    publicRead: v.optional(v.boolean()),
  }),
  v.check(
    (entry) => entry.operations.every((op) => isValidOperationForKind(entry.kind, op)),
    "All operations must be valid for the declared resource kind",
  ),
  v.check(
    (entry) => !entry.template || entry.bindingMode === "user",
    "template is only valid when bindingMode is 'user'",
  ),
  v.check(
    (entry) => !entry.publicRead || (entry.bindingMode !== "user" && (entry.kind === "table" || entry.kind === "space")),
    "publicRead is only valid for fixed table or space bindings",
  ),
);

export type ResourceManifestEntry = v.InferOutput<typeof ResourceManifestEntrySchema>;

const NoloAppRouteLocaleSchema = v.strictObject({
  title: v.optional(v.pipe(v.string(), v.maxLength(256))),
  description: v.optional(v.pipe(v.string(), v.maxLength(512))),
  image: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(512))),
});

const SafeAppRoutePathSchema = v.pipe(
  v.string(),
  v.minLength(1),
  v.maxLength(256),
  v.startsWith("/"),
  v.check(
    (p) => !p.startsWith("//") && !/[\\\x00-\x1f\x7f]/.test(p),
    "Route path must be a safe same-origin path without protocol-relative prefix or control characters",
  ),
);

const NoloAppRouteSchema = v.strictObject({
  path: SafeAppRoutePathSchema,
  title: v.optional(v.pipe(v.string(), v.maxLength(256))),
  description: v.optional(v.pipe(v.string(), v.maxLength(512))),
  image: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(512))),
  canonicalPath: v.optional(SafeAppRoutePathSchema),
  locales: v.optional(
    v.pipe(
      v.record(v.pipe(v.string(), v.minLength(2), v.maxLength(32)), NoloAppRouteLocaleSchema),
      v.check((locs) => Object.keys(locs).length <= 16, "route locales cannot exceed 16 entries"),
    ),
  ),
});

export const NoloAppSeoSchema = v.strictObject({
  lang: v.optional(v.pipe(v.string(), v.minLength(2), v.maxLength(32))),
  siteName: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(128))),
  image: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(512))),
  imageAlt: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(256))),
  twitterCard: v.optional(v.picklist(["summary", "summary_large_image"])),
  twitterSite: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(64))),
  favicon: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(512))),
});

const APP_MANIFEST_MAX_ANALYTICS_EVENTS = 16;
const ANALYTICS_EVENT_NAME_PATTERN = /^[a-z][a-z0-9_.-]{0,31}$/;

export const AppAnalyticsManifestSchema = v.union([
  v.boolean(),
  v.strictObject({
    enabled: v.boolean(),
    events: v.optional(
      v.pipe(
        v.array(
          v.pipe(
            v.string(),
            v.regex(
              ANALYTICS_EVENT_NAME_PATTERN,
              "analytics event names must match /^[a-z][a-z0-9_.-]{0,31}$/",
            ),
          ),
        ),
        v.maxLength(APP_MANIFEST_MAX_ANALYTICS_EVENTS),
        v.check(
          (events) => new Set(events).size === events.length,
          "analytics events must not contain duplicates",
        ),
      ),
    ),
  }),
]);

export function resolveManifestAnalyticsConfig(manifest?: Pick<AppResourceManifest, "analytics"> | null): {
  enabled: boolean;
  events: readonly string[];
} {
  const raw = manifest?.analytics;
  if (raw === true) return { enabled: true, events: [] };
  if (raw && typeof raw === "object" && raw.enabled) {
    return { enabled: true, events: raw.events ?? [] };
  }
  return { enabled: false, events: [] };
}

/**
 * Strict schema for `nolo.app.json`.
 * Rejects unknown fields at both root and resource-entry levels while remaining
 * compatible with existing `nolo-react` app manifest fields (`name`, `framework`,
 * `renderMode`, `routes`).
 */
const APP_BRAND_HEX_COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/;

/**
 * Controlled branding whitelist for Trusted App Host login & gate cards.
 * Only strict `#RRGGBB` accent color and a bounded plain-text tagline are permitted;
 * Nolo identity badges and login redirect origins remain platform-locked.
 */
export const AppBrandingManifestSchema = v.strictObject({
  accentColor: v.optional(
    v.pipe(
      v.string(),
      v.regex(APP_BRAND_HEX_COLOR_PATTERN, "accentColor must be a 6-digit hex color like #2879CD"),
    ),
  ),
  loginTagline: v.optional(
    v.pipe(
      v.string(),
      v.trim(),
      v.minLength(1),
      v.maxLength(120),
    ),
  ),
});

export type AppBrandingManifest = v.InferOutput<typeof AppBrandingManifestSchema>;

export function sanitizeAppBranding(input?: {
  accentColor?: string;
  loginTagline?: string;
} | null): AppBrandingManifest | undefined {
  if (!input || typeof input !== "object") return undefined;
  const accentColor =
    typeof input.accentColor === "string" && APP_BRAND_HEX_COLOR_PATTERN.test(input.accentColor.trim())
      ? input.accentColor.trim()
      : undefined;
  const rawTagline = typeof input.loginTagline === "string"
    ? input.loginTagline.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 120)
    : "";
  const loginTagline = rawTagline || undefined;
  if (!accentColor && !loginTagline) return undefined;
  return {
    ...(accentColor ? { accentColor } : {}),
    ...(loginTagline ? { loginTagline } : {}),
  };
}

export const AppResourceManifestSchema = v.strictObject({
  version: v.literal(1),
  name: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(256))),
  framework: v.optional(v.picklist(["worker", "react-spa", "nolo-react"])),
  renderMode: v.optional(v.picklist(["ssr", "csr"])),
  uiRuntime: v.optional(v.picklist(NOLO_REACT_UI_RUNTIMES)),
  routes: v.optional(v.pipe(v.array(NoloAppRouteSchema), v.maxLength(64))),
  seo: v.optional(NoloAppSeoSchema),
  ssrHydration: v.optional(v.literal(SSR_INITIAL_PATH_HYDRATION)),
  analytics: v.optional(AppAnalyticsManifestSchema),
  branding: v.optional(AppBrandingManifestSchema),
  assetProxy: v.optional(
    v.strictObject({
      allowedHosts: v.pipe(
        v.array(v.pipe(v.string(), v.trim(), v.minLength(3), v.maxLength(253))),
        v.minLength(1),
        v.maxLength(8),
      ),
      maxBytes: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1024), v.maxValue(15 * 1024 * 1024))),
    }),
  ),
  /**
   * Public read-only resource aliases (declared in `resources`) to prefetch during request-level SSR
   * and inject as `initialData`. Authorization is enforced server-side at render time.
   */
  ssrPrefetch: v.optional(v.pipe(v.array(ManifestAliasSchema), v.maxLength(APP_MANIFEST_MAX_SSR_PREFETCH))),
  /**
   * Explicit opt-in allowing bound custom domains to 302-redirect browser navigations to the
   * platform Trusted App Host (`nolo.chat/apps/:appId/`) when the app uses `NoloAppSdk`.
   * Defaults to false (fail-closed at deploy/domain-bind time so custom domains are never silently hijacked).
   */
  customDomainRedirectToTrustedHost: v.optional(v.boolean()),
  resources: v.pipe(
    v.record(ManifestAliasSchema, ResourceManifestEntrySchema),
    v.check(
      (resources) => Object.keys(resources).length <= APP_MANIFEST_MAX_RESOURCES,
      `resources cannot exceed ${APP_MANIFEST_MAX_RESOURCES} aliases`,
    ),
  ),
});

export type AppResourceManifest = v.InferOutput<typeof AppResourceManifestSchema>;

export interface ManifestValidationIssue {
  path: string;
  message: string;
}

export type ParseAppResourceManifestResult =
  | { ok: true; manifest: AppResourceManifest }
  | { ok: false; code: "MANIFEST_TOO_LARGE" | "MANIFEST_INVALID_JSON" | "MANIFEST_INVALID_SCHEMA"; message: string; issues: ManifestValidationIssue[] };

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

export function parseAppResourceManifestJson(rawJson: string): ParseAppResourceManifestResult {
  if (typeof rawJson !== "string") {
    return {
      ok: false,
      code: "MANIFEST_INVALID_JSON",
      message: "Manifest content must be a UTF-8 string",
      issues: [{ path: "", message: "Manifest content must be a UTF-8 string" }],
    };
  }
  if (utf8ByteLength(rawJson) > APP_MANIFEST_MAX_BYTES) {
    return {
      ok: false,
      code: "MANIFEST_TOO_LARGE",
      message: `Manifest exceeds maximum size of ${APP_MANIFEST_MAX_BYTES} bytes`,
      issues: [{ path: "", message: `Manifest exceeds ${APP_MANIFEST_MAX_BYTES} bytes` }],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      ok: false,
      code: "MANIFEST_INVALID_JSON",
      message: `${APP_MANIFEST_FILENAME} is not valid JSON`,
      issues: [{ path: "", message: "Invalid JSON syntax" }],
    };
  }

  return validateAppResourceManifestObject(parsed);
}

/** `ssrPrefetch` aliases must be unique and declared in `resources`. */
function validateSsrPrefetchAliases(manifest: {
  ssrPrefetch?: readonly string[];
  resources: Record<string, unknown>;
}): ManifestValidationIssue[] {
  const issues: ManifestValidationIssue[] = [];
  const seen = new Set<string>();
  (manifest.ssrPrefetch ?? []).forEach((alias, index) => {
    if (seen.has(alias)) {
      issues.push({ path: `ssrPrefetch.${index}`, message: `ssrPrefetch alias "${alias}" is duplicated` });
    }
    seen.add(alias);
    if (!Object.prototype.hasOwnProperty.call(manifest.resources, alias)) {
      issues.push({ path: `ssrPrefetch.${index}`, message: `ssrPrefetch alias "${alias}" is not declared in resources` });
    }
  });
  return issues;
}

export function validateAppResourceManifestObject(input: unknown): ParseAppResourceManifestResult {
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const rawResources = (input as Record<string, unknown>).resources;
    if (rawResources && typeof rawResources === "object" && !Array.isArray(rawResources)) {
      for (const key of Object.getOwnPropertyNames(rawResources)) {
        if (FORBIDDEN_ALIASES.has(key)) {
          return {
            ok: false,
            code: "MANIFEST_INVALID_SCHEMA",
            message: `Forbidden resource alias "${key}"`,
            issues: [{ path: `resources.${key}`, message: `Forbidden resource alias "${key}"` }],
          };
        }
      }
    }
  }
  const result = v.safeParse(AppResourceManifestSchema, input);
  if (result.success) {
    const prefetchIssues = validateSsrPrefetchAliases(result.output);
    if (prefetchIssues.length > 0) {
      return {
        ok: false,
        code: "MANIFEST_INVALID_SCHEMA",
        message: prefetchIssues[0]!.message,
        issues: prefetchIssues,
      };
    }
    return { ok: true, manifest: result.output };
  }
  const issues: ManifestValidationIssue[] = result.issues.slice(0, 20).map((issue) => ({
    path: issue.path?.map((segment) => String(segment.key)).join(".") ?? "",
    message: issue.message,
  }));
  return {
    ok: false,
    code: "MANIFEST_INVALID_SCHEMA",
    message: issues[0]?.message ?? "Invalid app resource manifest",
    issues,
  };
}

/**
 * Intersect manifest-requested operations with binding-granted operations,
 * preserving canonical order from `manifestOps` and deduplicating.
 */
export function intersectResourceOperations(
  manifestOps: readonly string[],
  grantedOps: readonly string[],
): string[] {
  const grantedSet = new Set(grantedOps);
  const seen = new Set<string>();
  const effective: string[] = [];
  for (const op of manifestOps) {
    if (grantedSet.has(op) && !seen.has(op)) {
      seen.add(op);
      effective.push(op);
    }
  }
  return effective;
}

export function getEntryBindingMode(entry: Pick<ResourceManifestEntry, "bindingMode">): ResourceBindingMode {
  return entry.bindingMode ?? "fixed";
}
