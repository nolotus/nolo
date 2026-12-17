import * as v from "valibot";

/**
 * Unified cross-platform ResourceRef contract.
 * Pure TypeScript + Valibot (zero React / DOM / Node dependencies).
 */
export const RESOURCE_KINDS = [
  "app",
  "table",
  "table_row",
  "page",
  "file",
  "image",
  "attachment",
  "agent",
  "dialog",
  "automation",
  "space",
] as const;

export type ResourceKind = (typeof RESOURCE_KINDS)[number];

/**
 * Resource kinds currently supported for v1 App Resource Binding.
 * Other kinds are valid ResourceRefs and manifest declarations, but
 * explicitly marked unsupported for runtime binding in v1.
 * `space` is a read-only (read/query) document collection binding, optionally
 * scoped to a single category via `ResourceRef.categoryId`.
 */
export const BINDABLE_RESOURCE_KINDS_V1 = ["table", "page", "attachment", "agent", "space"] as const;
export type BindableResourceKindV1 = (typeof BINDABLE_RESOURCE_KINDS_V1)[number];

export function isBindableResourceKindV1(kind: ResourceKind): kind is BindableResourceKindV1 {
  return (BINDABLE_RESOURCE_KINDS_V1 as readonly string[]).includes(kind);
}

/**
 * Strict resource ID validation:
 * - 1..128 chars
 * - Starts with alphanumeric
 * - Only alphanumeric, dot, underscore, hyphen (no colons, slashes, spaces, control chars, or `..`)
 */
export const RESOURCE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function isSafeResourceId(value: string): boolean {
  if (!RESOURCE_ID_PATTERN.test(value)) return false;
  if (value.includes("..")) return false;
  return true;
}

const ResourceIdSchema = v.pipe(
  v.string(),
  v.minLength(1),
  v.maxLength(128),
  v.check(isSafeResourceId, "Invalid resource ID format"),
);

const AUTHORITY_EPOCH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

const AuthorityEpochSchema = v.pipe(
  v.string(),
  v.minLength(1),
  v.maxLength(128),
  v.regex(AUTHORITY_EPOCH_PATTERN, "Invalid authorityEpoch format"),
);

const BLOCKED_AUTHORITY_HOSTNAMES = new Set([
  "0.0.0.0",
  "[::]",
  "::",
  "metadata.google.internal",
  "metadata.goog",
  "metadata.internal",
  "instance-data",
]);

function isLocalhostHostname(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname === "::1";
}

function isBlockedSsrfHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.+$/, "");
  if (!lower) return true;
  if (BLOCKED_AUTHORITY_HOSTNAMES.has(lower)) return true;

  // Reject 0.0.0.0/8 ("this host"), link-local / cloud metadata IPv4 (169.254.0.0/16), and CGNAT/Alibaba metadata (100.64.0.0/10)
  if (/^0\./.test(lower)) return true;
  if (/^169\.254\./.test(lower)) return true;
  const cgnat = /^100\.(\d{1,3})\./.exec(lower);
  if (cgnat) {
    const second = Number(cgnat[1]);
    if (second >= 64 && second <= 127) return true;
  }

  // Reject IPv6 link-local (fe80::/10), unique-local (fc00::/7), and IPv4-mapped metadata addresses
  const stripped = lower.startsWith("[") && lower.endsWith("]") ? lower.slice(1, -1) : lower;
  if (/^fe[89ab][0-9a-f]:/i.test(stripped)) return true;
  if (/^f[cd][0-9a-f]{2}:/i.test(stripped)) return true;
  if (stripped.startsWith("::ffff:")) {
    const mapped = stripped.slice("::ffff:".length);
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(mapped);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1]!, 16);
      const lo = parseInt(hexMatch[2]!, 16);
      const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      if (isBlockedSsrfHost(ipv4)) return true;
    } else if (isBlockedSsrfHost(mapped)) {
      return true;
    }
  }

  // Reject pure integer / hex / octal obfuscated IPv4 hostnames (e.g., 2130706433, 0x7f000001, 0177.0.0.1)
  if (/^\d+$/.test(lower) || /^0x[0-9a-f]+$/i.test(lower)) return true;
  if (/^0\d+\./.test(lower)) return true;

  return false;
}

/**
 * Validates that an authorityServer URL is a clean, trusted-scheme origin:
 * - Strictly `https:` for remote hosts; `http:` allowed only for localhost/loopback dev origins.
 * - Rejects credentials, paths (other than empty/root), query strings, hashes, and SSRF/metadata hosts.
 */
export function isValidAuthorityServerUrl(raw: string): boolean {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 256) return false;
  if (/[\s\0]/.test(raw)) return false;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.pathname !== "/" || parsed.search || parsed.hash) return false;
  // Disallow trailing slash or non-canonical form that differs from origin
  if (raw !== parsed.origin) return false;
  if (isBlockedSsrfHost(parsed.hostname)) return false;
  if (parsed.protocol === "http:" && !isLocalhostHostname(parsed.hostname)) return false;
  return true;
}

export const AuthorityServerSchema = v.pipe(
  v.string(),
  v.minLength(1),
  v.maxLength(256),
  v.check(isValidAuthorityServerUrl, "authorityServer must be a valid origin URL (https:// or localhost http://)"),
);

export const ResourceKindSchema = v.picklist(RESOURCE_KINDS);

const ResourceRefBaseSchema = v.strictObject({
  kind: ResourceKindSchema,
  id: ResourceIdSchema,
  tenantId: v.optional(ResourceIdSchema),
  tableId: v.optional(ResourceIdSchema),
  parentId: v.optional(ResourceIdSchema),
  spaceId: v.optional(ResourceIdSchema),
  /** Only valid for `kind: "space"`: restrict the collection to a single category. */
  categoryId: v.optional(ResourceIdSchema),
  authorityServer: v.optional(AuthorityServerSchema),
  authorityEpoch: v.optional(AuthorityEpochSchema),
});

export const ResourceRefSchema = v.pipe(
  ResourceRefBaseSchema,
  v.check((ref) => {
    if (ref.kind === "table_row") {
      const parent = ref.tableId ?? ref.parentId;
      if (!parent) return false;
      if (ref.tableId && ref.parentId && ref.tableId !== ref.parentId) return false;
    } else if (ref.tableId !== undefined) {
      return false;
    }
    return true;
  }, "table_row requires tableId (or parentId) and matching tableId/parentId if both are provided; tableId is only valid for table_row"),
  v.check(
    (ref) => ref.categoryId === undefined || ref.kind === "space",
    "categoryId is only valid for kind \"space\"",
  ),
);

export type ResourceRef = v.InferOutput<typeof ResourceRefSchema>;

export function getResourceParentTableId(ref: Pick<ResourceRef, "kind" | "tableId" | "parentId">): string | undefined {
  if (ref.kind !== "table_row") return undefined;
  return ref.tableId ?? ref.parentId;
}

export function normalizeResourceRef(ref: ResourceRef): ResourceRef {
  const normalized: ResourceRef = {
    kind: ref.kind,
    id: ref.id,
  };
  if (ref.kind === "table_row") {
    const tableId = ref.tableId ?? ref.parentId;
    if (tableId) normalized.tableId = tableId;
  } else if (ref.parentId !== undefined) {
    normalized.parentId = ref.parentId;
  }
  if (ref.tenantId !== undefined) normalized.tenantId = ref.tenantId;
  if (ref.spaceId !== undefined) normalized.spaceId = ref.spaceId;
  if (ref.categoryId !== undefined) normalized.categoryId = ref.categoryId;
  if (ref.authorityServer !== undefined) normalized.authorityServer = ref.authorityServer;
  if (ref.authorityEpoch !== undefined) normalized.authorityEpoch = ref.authorityEpoch;
  return normalized;
}

export function parseResourceRef(input: unknown): ResourceRef {
  return normalizeResourceRef(v.parse(ResourceRefSchema, input));
}

export function safeParseResourceRef(input: unknown) {
  return v.safeParse(ResourceRefSchema, input);
}
