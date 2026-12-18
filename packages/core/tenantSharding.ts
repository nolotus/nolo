import path from "node:path";

export type EnvLike = Record<string, string | undefined>;

export const DEFAULT_SHARD_COUNT = 1;
export const DEFAULT_SHARD_INDEX = 0;
export const DEFAULT_SHARD_BASE_PORT = 38200;
export const MAX_SHARD_COUNT = 1024;

export interface ShardTopologyConfig {
  /** 总分片数；1 表示兼容现网单进程模式 */
  shardCount: number;
  /** 当前进程负责的分片编号（0 <= shardIndex < shardCount） */
  shardIndex: number;
  /** 分片进程起始监听端口（shard k 监听 basePort + k） */
  basePort: number;
  /** 分片数据根目录（设置后解析为 <dataRoot>/shard-<k>/leveldb） */
  dataRoot: string | null;
  /** 是否启用了多核分片（shardCount > 1） */
  enabled: boolean;
}

export type ShardRouteScope = "tenant" | "global";

export type ShardRouteReason =
  | "single-shard"
  | "tenant-path-param"
  | "tenant-authenticated-user"
  | "global-admin"
  | "global-shared-space"
  | "global-oauth-auth"
  | "global-public-or-ssr"
  | "global-control-plane"
  | "fallback-missing-tenant";

export interface ShardRouteRequest {
  pathname: string;
  method: string;
  userId?: string | null;
}

export interface ShardRouteDecision {
  shardIndex: number;
  scope: ShardRouteScope;
  reason: ShardRouteReason;
  tenantUserId: string | null;
}

const FNV1A_32_OFFSET_BASIS = 0x811c9dc5;
const FNV1A_32_PRIME = 0x01000193;
const utf8Encoder = new TextEncoder();

/**
 * 确定性 FNV-1a 32-bit 哈希（基于 UTF-8 字节），保证跨进程、跨重启、跨平台一致。
 */
export function fnv1a32(input: string): number {
  const bytes = utf8Encoder.encode(input);
  let hash = FNV1A_32_OFFSET_BASIS;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i]!;
    hash = Math.imul(hash, FNV1A_32_PRIME) >>> 0;
  }
  return hash >>> 0;
}

/**
 * 确定性租户分片函数：将 userId 稳定映射到 [0, shardCount - 1]。
 * 当 shardCount <= 1 时恒返回 0（100% 向下兼容现网单进程）。
 */
export function resolveTenantShardIndex(userId: string, shardCount: number): number {
  if (!Number.isInteger(shardCount) || shardCount <= 1) {
    return 0;
  }
  const normalized = userId.trim();
  if (!normalized) {
    return 0;
  }
  return fnv1a32(normalized) % shardCount;
}

function parseStrictInt(raw: string | undefined, fallback: number, envName: string): number {
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    throw new Error(`Invalid ${envName}="${raw}": expected an integer.`);
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`Invalid ${envName}="${raw}": integer out of safe range.`);
  }
  return parsed;
}

/**
 * 解析并严格校验分片拓扑配置（fail-closed）。
 *
 * 环境变量：
 * - NOLO_SHARD_COUNT     (默认 1，范围 1..1024)
 * - NOLO_SHARD_INDEX     (默认 0，范围 0..shardCount-1)
 * - NOLO_SHARD_BASE_PORT (默认 38200，且 basePort + shardCount - 1 <= 65535)
 * - NOLO_SHARD_DATA_ROOT (可选，分片数据根目录)
 */
export function resolveShardTopologyConfig(
  env: EnvLike = process.env
): ShardTopologyConfig {
  const shardCount = parseStrictInt(
    env.NOLO_SHARD_COUNT,
    DEFAULT_SHARD_COUNT,
    "NOLO_SHARD_COUNT"
  );
  if (shardCount < 1 || shardCount > MAX_SHARD_COUNT) {
    throw new Error(
      `Invalid NOLO_SHARD_COUNT=${shardCount}: must be between 1 and ${MAX_SHARD_COUNT}.`
    );
  }

  const shardIndex = parseStrictInt(
    env.NOLO_SHARD_INDEX,
    DEFAULT_SHARD_INDEX,
    "NOLO_SHARD_INDEX"
  );
  if (shardIndex < 0 || shardIndex >= shardCount) {
    throw new Error(
      `Invalid NOLO_SHARD_INDEX=${shardIndex}: must satisfy 0 <= shardIndex < NOLO_SHARD_COUNT (${shardCount}).`
    );
  }

  const basePort = parseStrictInt(
    env.NOLO_SHARD_BASE_PORT,
    DEFAULT_SHARD_BASE_PORT,
    "NOLO_SHARD_BASE_PORT"
  );
  if (basePort < 1 || basePort > 65535 || basePort + shardCount - 1 > 65535) {
    throw new Error(
      `Invalid NOLO_SHARD_BASE_PORT=${basePort} for NOLO_SHARD_COUNT=${shardCount}: port range must stay within 1..65535.`
    );
  }

  const rawDataRoot = env.NOLO_SHARD_DATA_ROOT?.trim();
  const dataRoot = rawDataRoot ? rawDataRoot : null;

  return {
    shardCount,
    shardIndex,
    basePort,
    dataRoot,
    enabled: shardCount > 1,
  };
}

export function resolveShardUpstreamPort(
  shardIndex: number,
  basePort: number = DEFAULT_SHARD_BASE_PORT
): number {
  if (!Number.isInteger(shardIndex) || shardIndex < 0) {
    throw new Error(`Invalid shardIndex=${shardIndex}: expected non-negative integer.`);
  }
  const port = basePort + shardIndex;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid shard upstream port=${port}.`);
  }
  return port;
}

const VALID_HOSTNAME_RE =
  /^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)(?:\.(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?))*$/;
const VALID_IPV4_RE =
  /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const VALID_BRACKETED_IPV6_RE = /^\[[0-9a-fA-F:]+\]$/;

/**
 * 严格校验上游分片主机名（防 URL 注入与 SSRF）：
 * 仅允许合法 hostname / IPv4 / 方括号 IPv6，拒绝任何控制字符、空白或 `@ / \ ? #`。
 */
export function validateShardUpstreamHost(host: string): string {
  if (!host || /[\s@/?#\\]/.test(host)) {
    throw new Error(`Invalid shard upstream host="${host}": contains forbidden characters.`);
  }
  if (
    !VALID_IPV4_RE.test(host) &&
    !VALID_BRACKETED_IPV6_RE.test(host) &&
    !VALID_HOSTNAME_RE.test(host)
  ) {
    throw new Error(
      `Invalid shard upstream host="${host}": expected hostname, IPv4, or bracketed IPv6.`
    );
  }
  return host;
}

export function resolveShardUpstreamOrigin(
  shardIndex: number,
  basePort: number = DEFAULT_SHARD_BASE_PORT,
  host: string = "127.0.0.1"
): string {
  const validHost = validateShardUpstreamHost(host);
  const port = resolveShardUpstreamPort(shardIndex, basePort);
  const parsed = new URL(`http://${validHost}:${port}`);
  if (
    parsed.protocol !== "http:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.pathname !== "/" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    parsed.port !== String(port)
  ) {
    throw new Error(`Invalid shard upstream origin constructed for host="${host}" port=${port}.`);
  }
  return parsed.origin;
}

/**
 * 解析分片独立 DB 目录：
 * - 始终校验 shardIndex 为非负整数；
 * - 当 shardCount === 1（!topology.enabled）时，100% 原样返回 baseDbPath（零侵入、零迁移）；
 * - 当 shardCount > 1 且配置了 NOLO_SHARD_DATA_ROOT 时，返回 <dataRoot>/shard-<k>/leveldb；
 * - 当 shardCount > 1 且未配置 NOLO_SHARD_DATA_ROOT 时，返回 <baseDbPath>/shard-<k>。
 */
export function resolveShardDbPath(
  baseDbPath: string,
  topology: Pick<ShardTopologyConfig, "enabled" | "shardIndex" | "dataRoot">
): string {
  if (!Number.isInteger(topology.shardIndex) || topology.shardIndex < 0) {
    throw new Error(
      `Invalid shardIndex=${topology.shardIndex}: expected non-negative integer.`
    );
  }
  if (!topology.enabled) {
    return baseDbPath;
  }
  if (topology.dataRoot) {
    return path.join(topology.dataRoot, `shard-${topology.shardIndex}`, "leveldb");
  }
  return path.join(baseDbPath, `shard-${topology.shardIndex}`);
}

/**
 * 与 packages/core/authRoutes.ts 对齐的 OAuth/认证全局静态路由段（全部小写）。
 */
const USERS_GLOBAL_AUTH_SEGMENTS = new Set([
  "github",
  "google",
  "login",
  "signup",
  "providers",
  "auth-providers",
  "cli-login",
  "mobile-pair",
  "oauth",
  "session-revoke",
]);

/**
 * 与 packages/core/authRoutes.ts 对齐的非 `:userId` 全局控制面静态路由段（全部小写）。
 */
const USERS_GLOBAL_NON_TENANT_SEGMENTS = new Set([
  "list",
  "space-invite",
  "send-email",
  "email-preferences",
  "email-unsubscribe",
  "email-report",
  "email-retry",
  "email-replay-failures",
  "email-config",
  "email-runtime-config",
  "recharge-history",
  "usage-report",
  "failure-report",
  "growth-report",
  "growth-digests",
  "user-growth",
  "admin-usage-report",
  "admin-failure-report",
  "provider-billing-health",
  "provider-billing-drilldown",
  "provider-credentials",
  "billing-anomalies",
]);

function safeDecodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment).trim();
  } catch {
    return segment.trim();
  }
}

function getNormalizedUsersFirstSegment(pathname: string): {
  decoded: string;
  lower: string;
} | null {
  if (!pathname.startsWith("/api/v1/users/")) {
    return null;
  }
  const raw = pathname.slice("/api/v1/users/".length).split("/")[0] ?? "";
  const decoded = safeDecodeSegment(raw);
  if (!decoded) return null;
  return { decoded, lower: decoded.toLowerCase() };
}

function normalizePathname(rawPathname: string): string {
  if (!rawPathname) return "/";
  const qIndex = rawPathname.indexOf("?");
  const cleaned = qIndex >= 0 ? rawPathname.slice(0, qIndex) : rawPathname;
  return cleaned.startsWith("/") ? cleaned : `/${cleaned}`;
}

function isGlobalAdminPath(pathname: string): boolean {
  return (
    pathname === "/health" ||
    pathname === "/ready" ||
    pathname === "/api/status" ||
    pathname.startsWith("/api/admin/") ||
    pathname === "/api/admin" ||
    pathname.startsWith("/api/v1/admin/") ||
    pathname === "/api/v1/admin"
  );
}

function isGlobalSharedSpacePath(pathname: string): boolean {
  return (
    pathname === "/api/v1/spaces" ||
    pathname.startsWith("/api/v1/spaces/") ||
    pathname.startsWith("/api/v1/db/space/")
  );
}

function isGlobalOAuthPath(pathname: string): boolean {
  if (
    pathname.startsWith("/api/oauth/") ||
    pathname === "/api/oauth" ||
    pathname.startsWith("/api/v1/oauth/") ||
    pathname === "/api/v1/oauth"
  ) {
    return true;
  }
  const usersSeg = getNormalizedUsersFirstSegment(pathname);
  if (usersSeg && USERS_GLOBAL_AUTH_SEGMENTS.has(usersSeg.lower)) {
    return true;
  }
  return false;
}

function isGlobalPublicOrSsrPath(pathname: string): boolean {
  if (
    pathname.startsWith("/public/") ||
    pathname === "/public" ||
    pathname.startsWith("/.well-known/") ||
    pathname === "/robots.txt" ||
    pathname === "/sitemap.xml" ||
    pathname === "/llms.txt" ||
    pathname === "/install-nolo.sh" ||
    pathname === "/install-nolo.ps1" ||
    pathname === "/game" ||
    pathname === "/explore" ||
    pathname.startsWith("/explore/") ||
    pathname.startsWith("/apps/") ||
    pathname.startsWith("/__nolo/assets/") ||
    pathname.startsWith("/api/v1/share/") ||
    pathname === "/api/v1/share" ||
    pathname.startsWith("/api/v1/db/file/public/") ||
    pathname.startsWith("/api/v1/db/file/public-content/") ||
    pathname.startsWith("/api/public/") ||
    pathname.startsWith("/api/v1/public/") ||
    pathname === "/api/e"
  ) {
    return true;
  }
  // 非 /api/* 且非 /rpc/* 的页面路径归前端 SSR / 公开资源
  if (!pathname.startsWith("/api/") && !pathname.startsWith("/rpc/")) {
    return true;
  }
  return false;
}

function isUsersMePath(pathname: string): boolean {
  const usersSeg = getNormalizedUsersFirstSegment(pathname);
  return usersSeg !== null && usersSeg.lower === "me";
}

function extractPathTenantUserId(pathname: string): string | null {
  if (pathname.startsWith("/api/v1/db/query/")) {
    const seg = pathname.slice("/api/v1/db/query/".length).split("/")[0] ?? "";
    const decoded = safeDecodeSegment(seg);
    return decoded || null;
  }
  const usersSeg = getNormalizedUsersFirstSegment(pathname);
  if (usersSeg) {
    if (
      usersSeg.lower === "me" ||
      USERS_GLOBAL_AUTH_SEGMENTS.has(usersSeg.lower) ||
      USERS_GLOBAL_NON_TENANT_SEGMENTS.has(usersSeg.lower)
    ) {
      return null;
    }
    return usersSeg.decoded;
  }
  return null;
}

function isTenantAuthenticatedPath(pathname: string): boolean {
  if (isUsersMePath(pathname)) {
    return true;
  }
  return (
    pathname === "/api/connector/ws" ||
    pathname.startsWith("/api/agent/") ||
    pathname === "/api/agent" ||
    pathname.startsWith("/api/v1/agent/") ||
    pathname === "/api/v1/agent" ||
    pathname === "/api/v1/chat" ||
    pathname.startsWith("/api/v1/chat/") ||
    pathname === "/api/cli/chat" ||
    pathname === "/api/cli/scan" ||
    pathname.startsWith("/api/events/") ||
    pathname === "/api/notifications" ||
    pathname === "/api/notifications/batch" ||
    pathname.startsWith("/api/v1/db/") ||
    pathname === "/api/v1/transactions" ||
    pathname.startsWith("/api/v1/memory/") ||
    pathname === "/api/v1/memory" ||
    pathname.startsWith("/api/dialog/") ||
    pathname.startsWith("/api/v1/dialog/") ||
    pathname.startsWith("/api/v1/sqlite/") ||
    pathname.startsWith("/api/table/") ||
    pathname.startsWith("/api/page/") ||
    pathname.startsWith("/api/v1/user-settings/") ||
    pathname.startsWith("/api/v1/user-shortcuts/") ||
    pathname.startsWith("/api/v1/sync/") ||
    pathname.startsWith("/api/v1/wal/") ||
    pathname.startsWith("/api/v1/device-sessions/")
  );
}

/**
 * 路由分片决策纯函数：
 * - 单分片（shardCount <= 1）：恒返回 shardIndex = 0（零迁移、100% 向下兼容）。
 * - 全局/跨租户路径（空间、OAuth、Explore、公开静态/SSR、管理路由）：固定路由到 shard 0。
 * - 单租户路径（URL 带 :userId 或已鉴权 userId 的 /api/v1/users/me/*、chat、agent、db、ws、sse）：
 *   路由到 resolveTenantShardIndex(userId, shardCount)。
 * - 需要 userId 但未携带时：fail-safe 回退到 shard 0（reason = "fallback-missing-tenant"）。
 */
export function resolveRequestShardTarget(
  request: ShardRouteRequest,
  shardCount: number
): ShardRouteDecision {
  if (!Number.isInteger(shardCount) || shardCount <= 1) {
    return {
      shardIndex: 0,
      scope: "global",
      reason: "single-shard",
      tenantUserId: null,
    };
  }

  const pathname = normalizePathname(request.pathname);

  if (isGlobalAdminPath(pathname)) {
    return {
      shardIndex: 0,
      scope: "global",
      reason: "global-admin",
      tenantUserId: null,
    };
  }

  if (isGlobalSharedSpacePath(pathname)) {
    return {
      shardIndex: 0,
      scope: "global",
      reason: "global-shared-space",
      tenantUserId: null,
    };
  }

  if (isGlobalOAuthPath(pathname)) {
    return {
      shardIndex: 0,
      scope: "global",
      reason: "global-oauth-auth",
      tenantUserId: null,
    };
  }

  if (isGlobalPublicOrSsrPath(pathname)) {
    return {
      shardIndex: 0,
      scope: "global",
      reason: "global-public-or-ssr",
      tenantUserId: null,
    };
  }

  const pathTenantUserId = extractPathTenantUserId(pathname);
  if (pathTenantUserId) {
    return {
      shardIndex: resolveTenantShardIndex(pathTenantUserId, shardCount),
      scope: "tenant",
      reason: "tenant-path-param",
      tenantUserId: pathTenantUserId,
    };
  }

  if (isTenantAuthenticatedPath(pathname)) {
    const authUserId = request.userId?.trim() || "";
    if (authUserId) {
      return {
        shardIndex: resolveTenantShardIndex(authUserId, shardCount),
        scope: "tenant",
        reason: "tenant-authenticated-user",
        tenantUserId: authUserId,
      };
    }
    return {
      shardIndex: 0,
      scope: "global",
      reason: "fallback-missing-tenant",
      tenantUserId: null,
    };
  }

  return {
    shardIndex: 0,
    scope: "global",
    reason: "global-control-plane",
    tenantUserId: null,
  };
}
