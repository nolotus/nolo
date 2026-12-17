const DEFAULT_MAX_ERROR_LENGTH = 500;
const QUERY_SECRET_PATTERN =
  /([?&](?:api_?key|key|token|secret|access_token)=)([^&\s]+)/gi;
const BEARER_SECRET_PATTERN = /(Bearer\s+)([^\s,;]+)/gi;

export function cancelResponseBody(response: Response): void {
  try {
    void response.body?.cancel()?.catch(() => {});
  } catch {
    // Ignore body cancellation errors on already-locked or closed streams.
  }
}

export async function readBoundedResponseText(
  response: Response,
  maxBytes: number,
): Promise<string> {
  if (typeof maxBytes !== "number" || !Number.isFinite(maxBytes) || maxBytes <= 0) {
    cancelResponseBody(response);
    throw new RangeError(`Invalid maxBytes limit: ${String(maxBytes)}`);
  }
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredBytes = Number(contentLengthHeader);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      cancelResponseBody(response);
      throw new Error(`Response body exceeds maximum size of ${maxBytes} bytes`);
    }
  }

  const body = response.body;
  if (!body || typeof body.getReader !== "function") {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error(`Response body exceeds maximum size of ${maxBytes} bytes`);
    }
    return text;
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`Response body exceeds maximum size of ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export function clampPositiveInt(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return Math.max(min, Math.min(max, Math.trunc(parsed)));
}

export function sanitizeErrorMessage(
  message: string,
  secrets: Array<string | undefined | null> = [],
  maxLength: number = DEFAULT_MAX_ERROR_LENGTH,
): string {
  const safeMaxLength =
    typeof maxLength === "number" && Number.isFinite(maxLength) && maxLength >= 0
      ? Math.trunc(maxLength)
      : DEFAULT_MAX_ERROR_LENGTH;
  let sanitized = message
    .replace(QUERY_SECRET_PATTERN, "$1[REDACTED]")
    .replace(BEARER_SECRET_PATTERN, "$1[REDACTED]");

  for (const secret of secrets) {
    if (secret && secret.length > 0) {
      sanitized = sanitized.split(secret).join("[REDACTED]");
    }
  }

  if (sanitized.length > safeMaxLength) {
    return `${sanitized.slice(0, safeMaxLength)}...[truncated]`;
  }
  return sanitized;
}

function isPrivateIpv4Octets(a: number, b: number): boolean {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function parseIpv4Part(part: string): number | null {
  if (!part) return null;
  if (part.startsWith("0x")) {
    const digits = part.slice(2);
    if (!digits || !/^[0-9a-f]+$/.test(digits)) return null;
    const val = Number.parseInt(digits, 16);
    return Number.isSafeInteger(val) ? val : null;
  }
  if (part.length > 1 && part.startsWith("0")) {
    if (!/^[0-7]+$/.test(part)) return null;
    const val = Number.parseInt(part, 8);
    return Number.isSafeInteger(val) ? val : null;
  }
  if (!/^[0-9]+$/.test(part)) return null;
  const val = Number.parseInt(part, 10);
  return Number.isSafeInteger(val) ? val : null;
}

/**
 * WHATWG-compatible IPv4 literal parser supporting 1–4 parts in decimal,
 * `0x` hexadecimal, or `0`-prefixed octal notation so direct callers of
 * `isPrivateOrLoopbackHostname` cannot be bypassed by non-canonical forms.
 */
function parseIpv4Octets(host: string): [number, number, number, number] | null {
  const parts = host.split(".");
  if (parts.length < 1 || parts.length > 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    const parsed = parseIpv4Part(part);
    if (parsed === null || parsed < 0) return null;
    nums.push(parsed);
  }
  const lastIdx = nums.length - 1;
  for (let i = 0; i < lastIdx; i++) {
    if (nums[i]! > 255) return null;
  }
  const lastMax = 256 ** (4 - lastIdx);
  if (nums[lastIdx]! >= lastMax) return null;
  let ip = nums[lastIdx]!;
  for (let i = 0; i < lastIdx; i++) {
    ip += nums[i]! * 256 ** (3 - i);
  }
  return [(ip >>> 24) & 0xff, (ip >>> 16) & 0xff, (ip >>> 8) & 0xff, ip & 0xff];
}

function parseIpv6Groups(raw: string): number[] | null {
  if (!raw.includes(":")) return null;
  let normalized = raw;
  const embeddedIpv4 = /:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(normalized);
  if (embeddedIpv4) {
    const a = Number(embeddedIpv4[1]);
    const b = Number(embeddedIpv4[2]);
    const c = Number(embeddedIpv4[3]);
    const d = Number(embeddedIpv4[4]);
    if (a > 255 || b > 255 || c > 255 || d > 255) return null;
    const hi = ((a << 8) | b).toString(16);
    const lo = ((c << 8) | d).toString(16);
    normalized = normalized.slice(0, embeddedIpv4.index + 1) + `${hi}:${lo}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && missing < 1) return null;

  const parts = [...left, ...Array<string>(missing).fill("0"), ...right];
  if (parts.length !== 8) return null;

  const groups: number[] = [];
  for (const part of parts) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    groups.push(Number.parseInt(part, 16));
  }
  return groups;
}

export function isPrivateOrLoopbackHostname(hostname: string): boolean {
  const bare = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  const host = (bare.split("%")[0] ?? "").trim();
  if (!host) return true;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "metadata" ||
    host === "metadata.google.internal" ||
    host === "metadata.goog" ||
    host.endsWith(".metadata.goog") ||
    host === "instance-data" ||
    host.endsWith(".instance-data") ||
    host === "internal" ||
    host.endsWith(".internal") ||
    host === "local" ||
    host.endsWith(".local") ||
    host === "0.0.0.0" ||
    host === "::" ||
    host === "::1"
  ) {
    return true;
  }
  // IPv4 literal checks (canonical dotted-quad + decimal/hex/octal/shorthand forms)
  const ipv4 = parseIpv4Octets(host);
  if (ipv4 && isPrivateIpv4Octets(ipv4[0], ipv4[1])) {
    return true;
  }
  // IPv6 literal checks (unspecified, loopback, ULA fc00::/7, link-local fe80::/10,
  // IPv4-mapped ::ffff:0:0/96, IPv4-translated ::ffff:0:0:0/96, deprecated IPv4-compatible ::/96,
  // and NAT64 64:ff9b::/96 targeting private IPv4).
  const v6 = parseIpv6Groups(host);
  if (v6) {
    const [g0, g1, g2, g3, g4, g5, g6, g7] = v6;
    const prefixZero5 = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
    // Unspecified (::) and loopback (::1)
    if (prefixZero5 && g5 === 0 && g6 === 0 && (g7 === 0 || g7 === 1)) return true;
    // Unique-local (fc00::/7) and link-local (fe80::/10)
    if ((g0 & 0xfe00) === 0xfc00 || (g0 & 0xffc0) === 0xfe80) return true;
    // IPv4-mapped (::ffff:0:0/96) and IPv4-translated (::ffff:0:0:0/96)
    if (prefixZero5 && g5 === 0xffff) return true;
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) return true;
    // IPv4-compatible (::/96, e.g., ::169.254.169.254 / ::a9fe:a9fe / ::7f00:1)
    if (prefixZero5 && g5 === 0 && isPrivateIpv4Octets(g6 >> 8, g6 & 0xff)) return true;
    // NAT64 well-known prefix (64:ff9b::/96) embedding a private/metadata IPv4 address
    if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
      if (isPrivateIpv4Octets(g6 >> 8, g6 & 0xff)) return true;
    }
    // 6to4 prefix (2002::/16) embedding a private/loopback/metadata IPv4 address
    if (g0 === 0x2002 && isPrivateIpv4Octets(g1 >> 8, g1 & 0xff)) {
      return true;
    }
  }
  return false;
}

/**
 * Validates an external URL before passing it to an automated browser/CDP navigation.
 * Blocks non-HTTP(S) schemes (file:, chrome:, javascript:, data:), embedded credentials,
 * and loopback/private/metadata SSRF targets.
 */
export function assertSafeExternalBrowserUrl(rawUrl: string): string {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid external URL: ${String(rawUrl)}`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Blocked unsupported URL scheme: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("Blocked URL with embedded credentials");
  }
  if (isPrivateOrLoopbackHostname(parsed.hostname)) {
    throw new Error(`Blocked private or loopback host: ${parsed.hostname}`);
  }
  return parsed.href;
}
