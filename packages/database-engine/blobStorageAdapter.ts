import path from "node:path";
import { realpathSync } from "node:fs";
import { link, mkdir, open, rm, stat as fsStat } from "node:fs/promises";
import { S3Client } from "bun";
import { guardExternalSideEffect } from "core/shadowModeGuard";

export type BlobStorageDriver = "local-fs" | "s3" | "r2";

export const DEFAULT_LOCAL_PROFILE_ID = "local-default";
export const DEFAULT_LOCAL_STORAGE_DOMAIN = "local-default";
export const DEFAULT_S3_OBJECT_PREFIX = "nolo-blobs/";

export const BLOB_SHA256_HEX = /^[a-f0-9]{64}$/;

export interface BlobByteRange {
  /** Inclusive start byte offset (>= 0). */
  start: number;
  /** Optional exclusive end byte offset (> start). */
  endExclusive?: number;
}

export interface BlobPutOptions {
  contentType?: string;
  ifMatchEtag?: string;
  ifNoneMatch?: string;
}

export interface BlobPutResult {
  key: string;
  size: number;
  etag?: string;
}

export type BlobConditionalPutResult = { status: "exists" } | { status: "created"; etag?: string; objectVersionId?: string };

/** A single strong HTTP entity tag, never a wildcard, list, or weak validator. */
export function isStrongBlobEtag(value: string | null | undefined): value is string {
  return typeof value === "string" && /^"[\x21\x23-\x7e]+"$/.test(value);
}

export interface BlobStatResult {
  size: number;
  lastModified?: Date;
  etag?: string;
  contentType?: string;
}

/** S3's literal `null` denotes a non-unique, unversioned object. */
export function isUniqueBlobVersionId(value: string | null | undefined): value is string {
  return typeof value === "string" && value.length > 0 && value !== "null" && /^[\x21-\x7e]+$/.test(value);
}

export interface BlobDeleteResult {
  deleted: boolean;
  alreadyMissing: boolean;
}

export interface BlobStorageCapabilities {
  /** True only when readStream returns a genuine stream (never wrapping a full Buffer). */
  streamingRead: boolean;
  /** True when partial byte-range reads are natively supported. */
  rangeRead: boolean;
}

/** Secret-free profile metadata safe for logs, diagnostics, and status APIs. */
export interface BlobStorageProfileSummary {
  profileId: string;
  driver: BlobStorageDriver;
  endpoint?: string;
  bucket?: string;
  region?: string;
  objectPrefix?: string;
  credentialRef?: string;
  baseDir?: string;
  capabilities: BlobStorageCapabilities;
}

export interface BlobStorageAdapter {
  readonly driver: BlobStorageDriver;
  readonly profileId: string;
  readonly capabilities: BlobStorageCapabilities;
  physicalLocationId(): string;
  putIfAbsent?(key: string, data: Uint8Array | Buffer, options?: BlobPutOptions): Promise<BlobConditionalPutResult>;
  putIfAbsentFromFile?(key: string, filePath: string, options?: BlobPutOptions): Promise<BlobConditionalPutResult>;
  buildObjectKey(sha256: string, storageDomain?: string): string;
  isManagedKey(key: string): boolean;
  put(key: string, data: Uint8Array | Buffer, options?: BlobPutOptions): Promise<BlobPutResult>;
  read(key: string, range?: BlobByteRange): Promise<Buffer>;
  readWithMeta?(key: string): Promise<{ data: Buffer; etag?: string }>;
  readStream?(key: string, range?: BlobByteRange): ReadableStream<Uint8Array>;
  stat(key: string): Promise<BlobStatResult | null>;
  delete(key: string): Promise<BlobDeleteResult>;
  /** Only implement for a backend that atomically deletes the named immutable version. */
  deleteVersion?(key: string, objectVersionId: string): Promise<"deleted" | "missing">;
  deleteIfMatch?(key: string, etag: string): Promise<"deleted" | "missing" | "mismatch" | "unsupported">;
  describe(): BlobStorageProfileSummary;
}

export class BlobNotFoundError extends Error {
  readonly code = "BLOB_NOT_FOUND";
  constructor(message: string) {
    super(message);
    this.name = "BlobNotFoundError";
  }
}

export class BlobNamespaceError extends Error {
  readonly code = "BLOB_NAMESPACE_VIOLATION";
  constructor(message: string) {
    super(message);
    this.name = "BlobNamespaceError";
  }
}

export class BlobEndpointError extends Error {
  readonly code = "BLOB_ENDPOINT_INVALID";
  constructor(message: string) {
    super(message);
    this.name = "BlobEndpointError";
  }
}

export function isBlobNotFoundError(err: unknown): boolean {
  if (err instanceof BlobNotFoundError) return true;
  if (!err || typeof err !== "object") return false;
  const e = err as Record<string, unknown>;
  const code = typeof e.code === "string" ? e.code : "";
  if (
    code === "BLOB_NOT_FOUND" ||
    code === "ENOENT" ||
    code === "NoSuchKey" ||
    code === "NotFound" ||
    code === "ERR_S3_MISSING_KEY" ||
    code === "404"
  ) {
    return true;
  }
  const status = typeof e.status === "number" ? e.status : typeof e.statusCode === "number" ? e.statusCode : undefined;
  return status === 404;
}

function assertValidRange(range: BlobByteRange): { start: number; endExclusive?: number } {
  if (!Number.isInteger(range.start) || range.start < 0) {
    throw new Error(`Invalid byte range start: ${range.start}`);
  }
  if (range.endExclusive !== undefined) {
    if (!Number.isInteger(range.endExclusive) || range.endExclusive < range.start) {
      throw new Error(`Invalid byte range endExclusive: ${range.endExclusive}`);
    }
  }
  return range;
}

function assertHexSha256(sha256: string): void {
  if (typeof sha256 !== "string" || !BLOB_SHA256_HEX.test(sha256)) {
    throw new Error("Invalid sha256");
  }
}

function hashShortHex(value: string): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(value);
  return hasher.digest("hex").slice(0, 16);
}

/**
 * Deterministically maps an arbitrary storageDomain string into a single
 * path-safe S3/FS segment without slashes or traversal characters.
 */
export function encodeStorageDomainSegment(storageDomain: string): string {
  const trimmed = storageDomain.trim();
  if (!trimmed) {
    throw new BlobNamespaceError("storageDomain cannot be empty");
  }
  if (/^[a-zA-Z0-9._-]{1,64}$/.test(trimmed) && trimmed !== "." && trimmed !== "..") {
    return trimmed;
  }
  const safePrefix = trimmed
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32) || "domain";
  return `${safePrefix}-${hashShortHex(trimmed)}`;
}

/**
 * Normalizes and validates Nolo's managed S3 objectPrefix.
 * Refuses empty/root prefixes so Nolo can never operate on or sweep an entire bucket.
 */
export function normalizeManagedPrefix(prefix?: string): string {
  const raw = (prefix ?? DEFAULT_S3_OBJECT_PREFIX).trim();
  if (!raw) {
    throw new BlobNamespaceError("S3 objectPrefix must be a non-empty managed namespace");
  }
  if (raw.includes("\\") || raw.includes("?") || raw.includes("#") || /[\u0000-\u001f\u007f]/.test(raw)) {
    throw new BlobNamespaceError(`Invalid characters in S3 objectPrefix: ${raw}`);
  }
  const stripped = raw.replace(/^\/+/, "").replace(/\/+$/, "");
  if (!stripped) {
    throw new BlobNamespaceError("S3 objectPrefix cannot resolve to bucket root");
  }
  const segments = stripped.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") {
      throw new BlobNamespaceError(`Unsafe segment in S3 objectPrefix: ${raw}`);
    }
  }
  return `${segments.join("/")}/`;
}

/**
 * Enforces that an object key lies strictly within Nolo's managed objectPrefix.
 * Rejects bucket-root keys, prefix-directory keys, path traversal, and external keys.
 */
export function assertManagedObjectKey(objectPrefix: string, key: string): string {
  if (typeof key !== "string" || !key) {
    throw new BlobNamespaceError("Object key must be a non-empty string");
  }
  if (
    key.startsWith("/") ||
    key.endsWith("/") ||
    key.includes("\\") ||
    key.includes("?") ||
    key.includes("#") ||
    /[\u0000-\u001f\u007f]/.test(key)
  ) {
    throw new BlobNamespaceError(`Unsafe S3 object key: ${key}`);
  }
  if (!key.startsWith(objectPrefix) || key.length <= objectPrefix.length) {
    throw new BlobNamespaceError(
      `Object key "${key}" is outside Nolo managed prefix "${objectPrefix}"`
    );
  }
  const relative = key.slice(objectPrefix.length);
  const segments = relative.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") {
      throw new BlobNamespaceError(`Unsafe path segment in S3 object key: ${key}`);
    }
  }
  return key;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);
const METADATA_HOSTS = new Set([
  "169.254.169.254",
  "100.100.100.200",
  "metadata.google.internal",
  "metadata.goog",
  "metadata",
]);

function stripIpv6Brackets(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

function parseIpv4Octets(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums;
}

function isIpv4Loopback(octets: number[]): boolean {
  return octets[0] === 127;
}

function isIpv4AlwaysBlocked(octets: number[]): boolean {
  // 0.0.0.0/8 (unspecified), 169.254.0.0/16 (link-local / cloud metadata)
  if (octets[0] === 0) return true;
  if (octets[0] === 169 && octets[1] === 254) return true;
  // 100.100.100.200 (Alibaba Cloud metadata)
  if (octets[0] === 100 && octets[1] === 100 && octets[2] === 100 && octets[3] === 200) return true;
  return false;
}

function isIpv4PrivateOrInternal(octets: number[]): boolean {
  if (octets[0] === 10) return true;
  if (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) return true;
  if (octets[0] === 192 && octets[1] === 168) return true;
  if (octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127) return true;
  return false;
}

function extractMappedIpv4(lowerHost: string): string | null {
  const m = lowerHost.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (m) return m[1];
  const hexMatch = lowerHost.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hexMatch) {
    const hi = parseInt(hexMatch[1], 16);
    const lo = parseInt(hexMatch[2], 16);
    return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
  }
  return null;
}

function isLoopbackHostname(rawHostname: string): boolean {
  const host = stripIpv6Brackets(rawHostname).toLowerCase();
  if (LOOPBACK_HOSTS.has(host)) return true;
  const v4 = parseIpv4Octets(host) ?? (extractMappedIpv4(host) ? parseIpv4Octets(extractMappedIpv4(host)!) : null);
  return v4 ? isIpv4Loopback(v4) : false;
}

/**
 * Validates endpoint URL syntax and policy; does not resolve/pin DNS or enforce egress.
 * - Requires HTTPS by default.
 * - Always blocks cloud metadata IPs, link-local, unspecified, and private IPv6 ULA ranges.
 * - Allows HTTP loopback (`127.0.0.1`, `localhost`, `[::1]`) ONLY when `allowLoopback: true`.
 */
export function validateS3EndpointUrl(
  endpoint: string,
  options?: { allowLoopback?: boolean; approvedEndpoints?: readonly string[] }
): URL {
  const trimmed = (endpoint ?? "").trim();
  if (!trimmed) {
    throw new BlobEndpointError("S3 endpoint URL is required");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new BlobEndpointError(`Invalid S3 endpoint URL: ${trimmed}`);
  }

  if (parsed.username || parsed.password) {
    throw new BlobEndpointError("S3 endpoint URL must not embed credentials");
  }
  if (parsed.search || parsed.hash) {
    throw new BlobEndpointError("S3 endpoint URL must not include query parameters or fragments");
  }

  const allowLoopback = options?.allowLoopback === true;
  const host = stripIpv6Brackets(parsed.hostname).toLowerCase();
  if (!host) {
    throw new BlobEndpointError("S3 endpoint URL must include a hostname");
  }

  const loopback = isLoopbackHostname(parsed.hostname);
  if (parsed.protocol === "http:") {
    if (!(allowLoopback && loopback)) {
      throw new BlobEndpointError("S3 endpoint URL must use https: (http: is only allowed for explicit loopback testing)");
    }
  } else if (parsed.protocol !== "https:") {
    throw new BlobEndpointError(`Unsupported S3 endpoint protocol: ${parsed.protocol}`);
  }

  if (METADATA_HOSTS.has(host) || host.endsWith(".internal")) {
    throw new BlobEndpointError(`Blocked metadata/internal S3 endpoint host: ${host}`);
  }

  if (host === "::" || host === "0:0:0:0:0:0:0:0" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) {
    throw new BlobEndpointError(`Blocked non-public IPv6 S3 endpoint host: ${host}`);
  }

  const mappedV4 = extractMappedIpv4(host);
  const v4 = parseIpv4Octets(mappedV4 ?? host);
  if (v4) {
    if (isIpv4AlwaysBlocked(v4)) {
      throw new BlobEndpointError(`Blocked link-local/metadata S3 endpoint IP: ${host}`);
    }
    if (isIpv4Loopback(v4)) {
      if (!allowLoopback) {
        throw new BlobEndpointError(`Loopback S3 endpoint is disabled: ${host}`);
      }
    } else if (isIpv4PrivateOrInternal(v4)) {
      throw new BlobEndpointError(`Private/internal IP S3 endpoint is blocked: ${host}`);
    }
  } else if (loopback && !allowLoopback) {
    throw new BlobEndpointError(`Loopback S3 endpoint is disabled: ${host}`);
  }

  // This is a URL policy, not DNS pinning or an egress firewall. Production
  // must also enforce trusted DNS and deny private/metadata network egress.
  if (options?.approvedEndpoints && !options.approvedEndpoints.some((approved) =>
    endpointIdentity(validateS3EndpointUrl(approved, { allowLoopback })) === endpointIdentity(parsed)
  )) {
    throw new BlobEndpointError("S3 endpoint is not in approvedEndpoints");
  }
  return parsed;
}

const endpointIdentity = (url: URL): string => url.origin + url.pathname.replace(/\/+$/, "");
const locationId = (...parts: string[]): string =>
  new Bun.CryptoHasher("sha256").update(JSON.stringify(parts)).digest("hex");

/**
 * Resolves symlinks along a local directory path, even when leaf segments do not exist yet,
 * so symlinked release directories pointing at the same shared data directory yield the same
 * canonical physical path.
 */
export function canonicalizeLocalDir(dirPath: string): string {
  const resolved = path.resolve(dirPath);
  const trailingSegments: string[] = [];
  let cursor = resolved;
  while (true) {
    try {
      const real = realpathSync(cursor);
      return trailingSegments.length > 0
        ? path.join(real, ...trailingSegments.reverse())
        : real;
    } catch {
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        return resolved;
      }
      trailingSegments.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

export function computeLocalFsPhysicalLocationId(baseDir: string): string {
  return locationId("local-fs", canonicalizeLocalDir(baseDir));
}

export function computeLegacyLexicalLocalFsPhysicalLocationId(baseDir: string): string {
  return locationId("local-fs", path.resolve(baseDir));
}

export interface LocalFsBlobAdapterConfig {
  profileId?: string;
  /** Fixed base directory or resolver (defaults to `<cwd>/data/uploads`). */
  baseDir?: string | (() => string);
}

export class LocalFsBlobAdapter implements BlobStorageAdapter {
  readonly driver: BlobStorageDriver = "local-fs";
  readonly profileId: string;
  readonly capabilities: BlobStorageCapabilities = {
    streamingRead: true,
    rangeRead: true,
  };
  private readonly resolveBaseDir: () => string;

  constructor(config: LocalFsBlobAdapterConfig = {}) {
    this.profileId = (config.profileId ?? DEFAULT_LOCAL_PROFILE_ID).trim() || DEFAULT_LOCAL_PROFILE_ID;
    const base = config.baseDir;
    this.resolveBaseDir =
      typeof base === "function"
        ? base
        : typeof base === "string" && base.trim()
          ? () => base
          : () => path.join(process.cwd(), "data", "uploads");
  }

  getBaseDir(): string {
    return this.resolveBaseDir();
  }

  buildObjectKey(sha256: string, storageDomain?: string): string {
    assertHexSha256(sha256);
    if (!storageDomain || storageDomain === DEFAULT_LOCAL_STORAGE_DOMAIN) {
      return sha256;
    }
    const seg = encodeStorageDomainSegment(storageDomain);
    return `domains/${seg}/${sha256}`;
  }

  isManagedKey(key: string): boolean {
    try {
      this.resolvePath(key);
      return true;
    } catch {
      return false;
    }
  }

  resolvePath(key: string): string {
    if (
      typeof key !== "string" ||
      !key ||
      key.startsWith("/") ||
      key.endsWith("/") ||
      key.includes("\\") ||
      /[\u0000-\u001f\u007f]/.test(key)
    ) {
      throw new BlobNamespaceError(`Invalid local blob key: ${key}`);
    }
    const segments = key.split("/");
    for (const seg of segments) {
      if (!seg || seg === "." || seg === "..") {
        throw new BlobNamespaceError(`Unsafe path segment in local blob key: ${key}`);
      }
    }
    const baseDir = path.resolve(this.resolveBaseDir());
    const resolved = path.resolve(baseDir, ...segments);
    if (!resolved.startsWith(baseDir + path.sep)) {
      throw new BlobNamespaceError(`Local blob key escapes base directory: ${key}`);
    }
    return resolved;
  }

  physicalLocationId(): string {
    return computeLocalFsPhysicalLocationId(this.getBaseDir());
  }

  async putIfAbsent(key: string, data: Uint8Array | Buffer): Promise<BlobConditionalPutResult> {
    const target = this.resolvePath(key);
    await mkdir(path.dirname(target), { recursive: true });
    const temporary = `${target}.${crypto.randomUUID()}.tmp`;
    const handle = await open(temporary, "wx", 0o600);
    try {
      try {
        await handle.writeFile(data);
        await handle.sync();
      } finally {
        await handle.close();
      }
      try {
        await link(temporary, target);
        return { status: "created" };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return { status: "exists" };
        throw error;
      }
    } finally {
      await rm(temporary, { force: true });
    }
  }

  async put(key: string, data: Uint8Array | Buffer, _options?: BlobPutOptions): Promise<BlobPutResult> {
    const filePath = this.resolvePath(key);
    await mkdir(path.dirname(filePath), { recursive: true });
    await Bun.write(filePath, data);
    return { key, size: data.byteLength };
  }

  async read(key: string, range?: BlobByteRange): Promise<Buffer> {
    const filePath = this.resolvePath(key);
    const file = Bun.file(filePath);
    if (range) {
      const { start, endExclusive } = assertValidRange(range);
      const ab = await file.slice(start, endExclusive).arrayBuffer();
      return Buffer.from(ab);
    }
    const ab = await file.arrayBuffer();
    return Buffer.from(ab);
  }

  readStream(key: string, range?: BlobByteRange): ReadableStream<Uint8Array> {
    const filePath = this.resolvePath(key);
    const file = Bun.file(filePath);
    if (range) {
      const { start, endExclusive } = assertValidRange(range);
      return file.slice(start, endExclusive).stream();
    }
    return file.stream();
  }

  async stat(key: string): Promise<BlobStatResult | null> {
    const filePath = this.resolvePath(key);
    try {
      const stats = await fsStat(filePath);
      if (!stats.isFile()) throw new Error("Local blob is not a regular file");
      return { size: stats.size, lastModified: stats.mtime };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async delete(key: string): Promise<BlobDeleteResult> {
    const filePath = this.resolvePath(key);
    const existed = await Bun.file(filePath).exists();
    await rm(filePath, { force: true });
    return { deleted: existed, alreadyMissing: !existed };
  }

  describe(): BlobStorageProfileSummary {
    return {
      profileId: this.profileId,
      driver: this.driver,
      baseDir: this.resolveBaseDir(),
      capabilities: { ...this.capabilities },
    };
  }
}

export interface S3Credentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

export interface S3CompatibleBlobAdapterConfig {
  profileId: string;
  driver?: "s3" | "r2";
  endpoint: string;
  bucket: string;
  region?: string;
  objectPrefix?: string;
  /** Trusted server env reference name (e.g. "NOLO_BLOB_R2_PRIMARY"); never a raw secret. */
  credentialRef?: string;
  /** In-memory credentials resolved from trusted env/secret manager; never serialized. */
  credentials?: S3Credentials;
  virtualHostedStyle?: boolean;
  /** Explicitly opt-in for local loopback S3 test servers (http://127.0.0.1 / localhost). */
  allowLoopbackEndpoint?: boolean;
  approvedEndpoints?: readonly string[];
  /** Explicit opt-in: backend must enforce PutObject If-None-Match: *. */
  conditionalCreate?: boolean;
  /** Explicit opt-in: backend must enforce DeleteObject If-Match. */
  conditionalDelete?: boolean;
  /** Custom env map used when resolving credentialRef (defaults to process.env). */
  env?: Record<string, string | undefined>;
}

const VALID_CREDENTIAL_REF = /^[A-Z0-9_]{2,64}$/;
const VALID_BUCKET_NAME = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

/**
 * Resolves S3/R2 credentials strictly from trusted environment variables.
 * Never reads credentials from database records, tables, pages, or agent context.
 */
export function resolveS3CredentialsFromEnv(
  credentialRef?: string,
  env: Record<string, string | undefined> = process.env
): S3Credentials {
  if (credentialRef) {
    const normalizedRef = credentialRef.trim();
    if (!VALID_CREDENTIAL_REF.test(normalizedRef)) {
      throw new Error(`Invalid credentialRef format: ${credentialRef}`);
    }
    const accessKeyId = env[`${normalizedRef}_ACCESS_KEY_ID`]?.trim();
    const secretAccessKey = env[`${normalizedRef}_SECRET_ACCESS_KEY`]?.trim();
    const sessionToken = env[`${normalizedRef}_SESSION_TOKEN`]?.trim() || undefined;
    if (!accessKeyId || !secretAccessKey) {
      throw new Error(
        `Missing S3 credentials in environment for credentialRef "${normalizedRef}" (expected ${normalizedRef}_ACCESS_KEY_ID and ${normalizedRef}_SECRET_ACCESS_KEY)`
      );
    }
    return { accessKeyId, secretAccessKey, sessionToken };
  }

  const accessKeyId = (env.NOLO_BLOB_S3_ACCESS_KEY_ID ?? env.S3_ACCESS_KEY_ID)?.trim();
  const secretAccessKey = (env.NOLO_BLOB_S3_SECRET_ACCESS_KEY ?? env.S3_SECRET_ACCESS_KEY)?.trim();
  const sessionToken = (env.NOLO_BLOB_S3_SESSION_TOKEN ?? env.S3_SESSION_TOKEN)?.trim() || undefined;
  if (!accessKeyId || !secretAccessKey) {
    throw new Error(
      "Missing S3 credentials in environment (expected NOLO_BLOB_S3_ACCESS_KEY_ID and NOLO_BLOB_S3_SECRET_ACCESS_KEY)"
    );
  }
  return { accessKeyId, secretAccessKey, sessionToken };
}

export class S3CompatibleBlobAdapter implements BlobStorageAdapter {
  readonly driver: "s3" | "r2";
  readonly profileId: string;
  readonly endpoint: string;
  readonly bucket: string;
  readonly region: string;
  readonly objectPrefix: string;
  readonly credentialRef?: string;
  readonly capabilities: BlobStorageCapabilities = {
    streamingRead: true,
    rangeRead: true,
  };

  readonly #client: S3Client;
  readonly #locationId: string;
  readonly #conditionalCreate: boolean;
  readonly #conditionalDelete: boolean;

  constructor(config: S3CompatibleBlobAdapterConfig) {
    const profileId = config.profileId?.trim();
    if (!profileId || profileId === DEFAULT_LOCAL_PROFILE_ID) {
      throw new Error(`Invalid S3 storage profileId: "${config.profileId}"`);
    }
    const bucket = config.bucket?.trim();
    if (!bucket || !VALID_BUCKET_NAME.test(bucket)) {
      throw new Error(`Invalid S3 bucket name: "${config.bucket}"`);
    }

    const validatedUrl = validateS3EndpointUrl(config.endpoint, {
      allowLoopback: config.allowLoopbackEndpoint === true,
      approvedEndpoints: config.approvedEndpoints ?? ((config.env ?? process.env).NODE_ENV === "production" ? [] : undefined),
    });
    const objectPrefix = normalizeManagedPrefix(config.objectPrefix);
    const driver: "s3" | "r2" = config.driver === "r2" ? "r2" : "s3";
    const region = config.region?.trim() || (driver === "r2" ? "auto" : "us-east-1");
    const credentials =
      config.credentials ?? resolveS3CredentialsFromEnv(config.credentialRef, config.env);

    if (!credentials.accessKeyId?.trim() || !credentials.secretAccessKey?.trim()) {
      throw new Error(`Incomplete S3 credentials for profile "${profileId}"`);
    }

    this.profileId = profileId;
    this.driver = driver;
    this.endpoint = endpointIdentity(validatedUrl);
    this.bucket = bucket;
    this.region = region;
    this.objectPrefix = objectPrefix;
    this.credentialRef = config.credentialRef?.trim() || undefined;

    this.#locationId = locationId("s3-compatible", this.endpoint, bucket, objectPrefix,
      config.virtualHostedStyle === true ? "virtual" : "path");
    this.#conditionalCreate = config.conditionalCreate === true;
    this.#conditionalDelete = config.conditionalDelete === true;

    this.#client = new S3Client({
      endpoint: this.endpoint,
      bucket: this.bucket,
      region: this.region,
      accessKeyId: credentials.accessKeyId,
      secretAccessKey: credentials.secretAccessKey,
      sessionToken: credentials.sessionToken,
      virtualHostedStyle: config.virtualHostedStyle === true,
    });
  }

  buildObjectKey(sha256: string, storageDomain?: string): string {
    assertHexSha256(sha256);
    if (storageDomain && storageDomain.trim()) {
      const domainSeg = encodeStorageDomainSegment(storageDomain);
      return assertManagedObjectKey(this.objectPrefix, `${this.objectPrefix}${domainSeg}/${sha256}`);
    }
    return assertManagedObjectKey(this.objectPrefix, `${this.objectPrefix}${sha256}`);
  }

  isManagedKey(key: string): boolean {
    try {
      assertManagedObjectKey(this.objectPrefix, key);
      return true;
    } catch {
      return false;
    }
  }

  physicalLocationId(): string {
    return this.#locationId;
  }

  async putIfAbsent(key: string, data: Uint8Array | Buffer, options?: BlobPutOptions): Promise<BlobConditionalPutResult> {
    if (!this.#conditionalCreate) throw new Error("Storage profile has not enabled conditional creation");
    const managedKey = assertManagedObjectKey(this.objectPrefix, key);
    if (
      guardExternalSideEffect({
        channel: "object-storage-write",
        target: `${this.bucket}/${managedKey}`,
        summary: `S3 putIfAbsent (${data.byteLength} bytes, profile=${this.profileId})`,
      }).blocked
    ) {
      return { status: "created" };
    }
    // Bun's S3File.write does not expose conditional headers. Use its signed
    // PUT URL, without following redirects or retrying with an unconditional PUT.
    const url = this.#client.presign(managedKey, { method: "PUT", expiresIn: 60 });
    const response = await fetch(url, {
      method: "PUT",
      redirect: "error",
      headers: { "If-None-Match": "*", ...(options?.contentType ? { "Content-Type": options.contentType } : {}) },
      body: new Uint8Array(data),
    }).catch(() => { throw new Error("Conditional S3 PUT request failed"); });
    await response.body?.cancel();
    if (response.status === 412) return { status: "exists" };
    if (!response.ok) throw new Error(`Conditional S3 PUT failed (HTTP ${response.status})`);
    const etag = response.headers.get("etag");
    const version = response.headers.get("x-amz-version-id");
    return {
      status: "created",
      etag: isStrongBlobEtag(etag) ? etag : undefined,
      objectVersionId: isUniqueBlobVersionId(version) ? version : undefined,
    };
  }

  async putIfAbsentFromFile(
    key: string,
    filePath: string,
    options?: BlobPutOptions,
  ): Promise<BlobConditionalPutResult> {
    if (!this.#conditionalCreate) throw new Error("Storage profile has not enabled conditional creation");
    const managedKey = assertManagedObjectKey(this.objectPrefix, key);
    const fileStat = await fsStat(filePath);
    if (
      guardExternalSideEffect({
        channel: "object-storage-write",
        target: `${this.bucket}/${managedKey}`,
        summary: `S3 putIfAbsentFromFile (${fileStat.size} bytes, profile=${this.profileId})`,
      }).blocked
    ) {
      return { status: "created" };
    }

    const url = this.#client.presign(managedKey, { method: "PUT", expiresIn: 1800 });
    if (/[\r\n\0]/.test(url)) {
      throw new Error("Invalid presigned S3 URL");
    }
    const escapeCurlConfigValue = (value: string): string =>
      value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

    const configLines = [
      `url = "${escapeCurlConfigValue(url)}"`,
      `header = "If-None-Match: *"`,
    ];
    if (options?.contentType) {
      if (/[\r\n\0]/.test(options.contentType)) {
        throw new Error("Invalid Content-Type header value");
      }
      configLines.push(`header = "Content-Type: ${escapeCurlConfigValue(options.contentType)}"`);
    }
    const curlConfig = `${configLines.join("\n")}\n`;

    const marker = "__NOLO_HTTP_STATUS__:";
    const proc = Bun.spawn(
      [
        "curl",
        "--silent",
        "--show-error",
        "--max-redirs",
        "0",
        "-X",
        "PUT",
        "--upload-file",
        filePath,
        "-D",
        "-",
        "-o",
        "/dev/null",
        "-w",
        `\n${marker}%{http_code}`,
        "-K",
        "-",
      ],
      {
        stdin: new Response(curlConfig),
        stdout: "pipe",
        stderr: "pipe",
      },
    );

    const [stdoutText, _stderrText, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);

    const markerIdx = stdoutText.lastIndexOf(marker);
    const statusRaw = markerIdx >= 0 ? stdoutText.slice(markerIdx + marker.length).trim() : "";
    const statusCode = Number.parseInt(statusRaw, 10);
    if (exitCode !== 0 || !Number.isFinite(statusCode) || statusCode <= 0) {
      throw new Error(`Conditional S3 streaming PUT request failed (curl exit ${exitCode})`);
    }
    if (statusCode === 412) return { status: "exists" };
    if (statusCode < 200 || statusCode >= 300) {
      throw new Error(`Conditional S3 streaming PUT failed (HTTP ${statusCode})`);
    }

    const headersText = markerIdx >= 0 ? stdoutText.slice(0, markerIdx) : "";
    let etag: string | undefined;
    let version: string | undefined;
    for (const line of headersText.split(/\r?\n/)) {
      const colonIdx = line.indexOf(":");
      if (colonIdx <= 0) continue;
      const name = line.slice(0, colonIdx).trim().toLowerCase();
      const val = line.slice(colonIdx + 1).trim();
      if (name === "etag") etag = val;
      if (name === "x-amz-version-id") version = val;
    }

    return {
      status: "created",
      etag: isStrongBlobEtag(etag) ? etag : undefined,
      objectVersionId: isUniqueBlobVersionId(version) ? version : undefined,
    };
  }

  async put(key: string, data: Uint8Array | Buffer, options?: BlobPutOptions): Promise<BlobPutResult> {
    const managedKey = assertManagedObjectKey(this.objectPrefix, key);
    if (
      guardExternalSideEffect({
        channel: "object-storage-write",
        target: `${this.bucket}/${managedKey}`,
        summary: `S3 put (${data.byteLength} bytes, profile=${this.profileId})`,
      }).blocked
    ) {
      return { key: managedKey, size: data.byteLength };
    }
    if (options?.ifMatchEtag || options?.ifNoneMatch) {
      if (options.ifMatchEtag && options.ifNoneMatch) {
        throw new Error("ifMatchEtag and ifNoneMatch are mutually exclusive");
      }
      if (options.ifMatchEtag && !isStrongBlobEtag(options.ifMatchEtag)) {
        throw new Error("Conditional S3 PUT requires a valid strong ETag for ifMatchEtag");
      }
      const url = this.#client.presign(managedKey, { method: "PUT", expiresIn: 60 });
      const headers: Record<string, string> = {};
      if (options.contentType) headers["Content-Type"] = options.contentType;
      if (options.ifMatchEtag) headers["If-Match"] = options.ifMatchEtag;
      if (options.ifNoneMatch) headers["If-None-Match"] = options.ifNoneMatch;
      const response = await fetch(url, {
        method: "PUT",
        redirect: "error",
        headers,
        body: new Uint8Array(data),
      }).catch(() => {
        throw new Error(`Conditional S3 PUT request failed (${this.profileId}): ${managedKey}`);
      });
      await response.body?.cancel();
      if (response.status === 412) {
        throw Object.assign(new Error(`Conditional S3 PUT precondition failed (${this.profileId}): ${managedKey}`), {
          status: 412,
          code: "PreconditionFailed",
        });
      }
      if (!response.ok) {
        throw new Error(`Conditional S3 PUT failed (HTTP ${response.status}) for ${managedKey}`);
      }
      return {
        key: managedKey,
        size: data.byteLength,
      };
    }
    const file = this.#client.file(managedKey);
    await file.write(data, options?.contentType ? { type: options.contentType } : undefined);
    return {
      key: managedKey,
      size: data.byteLength,
    };
  }

  async readWithMeta(key: string): Promise<{ data: Buffer; etag?: string }> {
    const managedKey = assertManagedObjectKey(this.objectPrefix, key);
    const url = this.#client.presign(managedKey, { method: "GET", expiresIn: 60 });
    const response = await fetch(url, {
      method: "GET",
      redirect: "error",
    }).catch(() => {
      throw new Error(`S3 GET request failed (${this.profileId}): ${managedKey}`);
    });
    if (response.status === 404) {
      await response.body?.cancel();
      throw new BlobNotFoundError(`S3 blob missing (${this.profileId}): ${managedKey}`);
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`S3 GET failed (HTTP ${response.status}) for ${managedKey}`);
    }
    const etag = response.headers.get("etag") ?? undefined;
    const ab = await response.arrayBuffer();
    return {
      data: Buffer.from(ab),
      etag: isStrongBlobEtag(etag) ? etag : undefined,
    };
  }

  async read(key: string, range?: BlobByteRange): Promise<Buffer> {
    const managedKey = assertManagedObjectKey(this.objectPrefix, key);
    const baseFile = this.#client.file(managedKey);
    const target = range
      ? (() => {
          const { start, endExclusive } = assertValidRange(range);
          return baseFile.slice(start, endExclusive);
        })()
      : baseFile;
    try {
      const ab = await target.arrayBuffer();
      return Buffer.from(ab);
    } catch (err) {
      if (isBlobNotFoundError(err)) {
        throw new BlobNotFoundError(`S3 blob missing (${this.profileId}): ${managedKey}`);
      }
      throw err;
    }
  }

  readStream(key: string, range?: BlobByteRange): ReadableStream<Uint8Array> {
    const managedKey = assertManagedObjectKey(this.objectPrefix, key);
    const baseFile = this.#client.file(managedKey);
    if (range) {
      const { start, endExclusive } = assertValidRange(range);
      return baseFile.slice(start, endExclusive).stream();
    }
    return baseFile.stream();
  }

  async stat(key: string): Promise<BlobStatResult | null> {
    const managedKey = assertManagedObjectKey(this.objectPrefix, key);
    try {
      const stats = await this.#client.file(managedKey).stat();
      return {
        size: stats.size,
        lastModified: stats.lastModified,
        etag: stats.etag || undefined,
        contentType: stats.type || undefined,
      };
    } catch (err) {
      if (isBlobNotFoundError(err)) {
        return null;
      }
      throw err;
    }
  }

  async deleteIfMatch(key: string, etag: string): Promise<"deleted" | "missing" | "mismatch" | "unsupported"> {
    if (!this.#conditionalDelete || !isStrongBlobEtag(etag)) {
      return "unsupported";
    }
    const managedKey = assertManagedObjectKey(this.objectPrefix, key);
    if (
      guardExternalSideEffect({
        channel: "object-storage-write",
        target: `${this.bucket}/${managedKey}`,
        summary: `S3 deleteIfMatch (profile=${this.profileId})`,
      }).blocked
    ) {
      return "deleted";
    }
    const url = this.#client.presign(managedKey, { method: "DELETE", expiresIn: 60 });
    const response = await fetch(url, {
      method: "DELETE",
      redirect: "error",
      headers: { "If-Match": etag },
    }).catch(() => { throw new Error("Conditional S3 DELETE request failed"); });
    await response.body?.cancel();
    if (response.status === 412) return "mismatch";
    if (response.status === 404) return "missing";
    if (!response.ok) throw new Error(`Conditional S3 DELETE failed (HTTP ${response.status})`);
    return "deleted";
  }

  async delete(key: string): Promise<BlobDeleteResult> {
    const managedKey = assertManagedObjectKey(this.objectPrefix, key);
    if (
      guardExternalSideEffect({
        channel: "object-storage-write",
        target: `${this.bucket}/${managedKey}`,
        summary: `S3 delete (profile=${this.profileId})`,
      }).blocked
    ) {
      return { deleted: true, alreadyMissing: false };
    }
    try {
      await this.#client.file(managedKey).delete();
      return { deleted: true, alreadyMissing: false };
    } catch (err) {
      if (isBlobNotFoundError(err)) {
        return { deleted: false, alreadyMissing: true };
      }
      throw err;
    }
  }

  describe(): BlobStorageProfileSummary {
    return {
      profileId: this.profileId,
      driver: this.driver,
      endpoint: this.endpoint,
      bucket: this.bucket,
      region: this.region,
      objectPrefix: this.objectPrefix,
      credentialRef: this.credentialRef,
      capabilities: { ...this.capabilities },
    };
  }

  toJSON(): BlobStorageProfileSummary {
    return this.describe();
  }
}

export class BlobStorageRegistry {
  private readonly adapters = new Map<string, BlobStorageAdapter>();
  private readonly localAdapter: LocalFsBlobAdapter;
  private defaultProfileId: string;

  constructor(localAdapter?: LocalFsBlobAdapter) {
    this.localAdapter = localAdapter ?? new LocalFsBlobAdapter();
    this.adapters.set(this.localAdapter.profileId, this.localAdapter);
    this.defaultProfileId = this.localAdapter.profileId;
  }

  getLocalAdapter(): LocalFsBlobAdapter {
    return this.localAdapter;
  }

  register(adapter: BlobStorageAdapter, options?: { setDefault?: boolean }): void {
    const registered = this.adapters.get(adapter.profileId);
    if (registered && registered !== adapter) {
      throw new Error(`Blob storage profile "${adapter.profileId}" is already registered`);
    }
    this.adapters.set(adapter.profileId, adapter);
    if (options?.setDefault) {
      this.defaultProfileId = adapter.profileId;
    }
  }

  unregister(profileId: string): boolean {
    if (profileId === this.localAdapter.profileId) {
      throw new Error(`Cannot unregister built-in local adapter "${profileId}"`);
    }
    const removed = this.adapters.delete(profileId);
    if (removed && this.defaultProfileId === profileId) {
      this.defaultProfileId = this.localAdapter.profileId;
    }
    return removed;
  }

  setDefaultProfile(profileId: string): void {
    if (!this.adapters.has(profileId)) {
      throw new Error(`Unknown blob storage profile: "${profileId}"`);
    }
    this.defaultProfileId = profileId;
  }

  getDefaultProfileId(): string {
    return this.defaultProfileId;
  }

  getDefaultAdapter(): BlobStorageAdapter {
    const adapter = this.adapters.get(this.defaultProfileId);
    if (!adapter) {
      throw new Error(`Default blob storage profile "${this.defaultProfileId}" is not registered`);
    }
    return adapter;
  }

  getAdapter(profileId?: string): BlobStorageAdapter {
    if (!profileId) {
      return this.localAdapter;
    }
    const adapter = this.adapters.get(profileId);
    if (!adapter) {
      throw new Error(`Unknown blob storage profile: "${profileId}"`);
    }
    return adapter;
  }

  hasProfile(profileId: string): boolean {
    return this.adapters.has(profileId);
  }

  listProfiles(): BlobStorageProfileSummary[] {
    return Array.from(this.adapters.values(), (a) => a.describe());
  }

  resetToLocalDefault(): void {
    for (const key of Array.from(this.adapters.keys())) {
      if (key !== this.localAdapter.profileId) {
        this.adapters.delete(key);
      }
    }
    this.defaultProfileId = this.localAdapter.profileId;
  }
}

/**
 * Bootstraps a BlobStorageRegistry from trusted server environment variables.
 * Zero-config default: registers only LocalFsBlobAdapter as default.
 * When `NOLO_BLOB_DRIVER` is "s3" or "r2", registers the configured S3-compatible profile
 * and sets it as the default write provider while keeping LocalFsBlobAdapter for legacy reads.
 */
export function createBlobStorageRegistryFromEnv(
  env: Record<string, string | undefined> = process.env,
  localAdapter?: LocalFsBlobAdapter
): BlobStorageRegistry {
  const registry = new BlobStorageRegistry(localAdapter);
  const rawDriver = (env.NOLO_BLOB_DRIVER ?? "local-fs").trim().toLowerCase();
  if (!rawDriver || rawDriver === "local" || rawDriver === "local-fs") {
    return registry;
  }
  if (rawDriver !== "s3" && rawDriver !== "r2") {
    throw new Error(`Unsupported NOLO_BLOB_DRIVER: "${rawDriver}" (expected local-fs, s3, or r2)`);
  }

  const profileId = (env.NOLO_BLOB_PROFILE_ID ?? `${rawDriver}-default`).trim();
  const endpoint = (env.NOLO_BLOB_S3_ENDPOINT ?? "").trim();
  const bucket = (env.NOLO_BLOB_S3_BUCKET ?? "").trim();
  const region = env.NOLO_BLOB_S3_REGION?.trim() || undefined;
  const objectPrefix = env.NOLO_BLOB_S3_PREFIX?.trim() || DEFAULT_S3_OBJECT_PREFIX;
  const credentialRef = env.NOLO_BLOB_S3_CREDENTIAL_REF?.trim() || undefined;
  const virtualHostedStyle = env.NOLO_BLOB_S3_VIRTUAL_HOSTED === "true";

  const adapter = new S3CompatibleBlobAdapter({
    profileId,
    driver: rawDriver,
    endpoint,
    bucket,
    region,
    objectPrefix,
    credentialRef,
    virtualHostedStyle,
    approvedEndpoints: env.NOLO_BLOB_S3_APPROVED_ENDPOINTS?.split(",").map((value) => value.trim()).filter(Boolean),
    conditionalCreate: env.NOLO_BLOB_S3_CONDITIONAL_CREATE === "true",
    conditionalDelete: env.NOLO_BLOB_S3_CONDITIONAL_DELETE === "true",
    env,
  });
  registry.register(adapter, { setDefault: true });
  return registry;
}
