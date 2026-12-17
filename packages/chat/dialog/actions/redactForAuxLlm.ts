/**
 * Zero-cost local privacy redaction for auxiliary LLM calls (dialog title,
 * dialog summary / compaction).
 *
 * Strips credentials, secret query/fragment params, common PII (email, CN mobile,
 * CN resident ID, bank cards, IPv4) and local OS usernames before text is
 * sent to third-party low-cost models. Pure regex + linear PEM scan, synchronous,
 * zero extra tokens or network calls.
 */

const PEM_PRIVATE_KEY_PROBE = "PRIVATE KEY";
// Bounded [A-Z0-9 ]{0,40} cannot match '-', so every scan step is strictly O(1)
// with zero backtracking across the input string.
const PEM_MARKER_RE = /-----(BEGIN|END) ([A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?)-----/g;

/**
 * Linear-time O(N) PEM private key redaction.
 *
 * Uses a single forward pass with a typed nesting stack so:
 * - Fake footers (`-----END FAKE-----`) and mismatched key-type footers
 *   (`-----END FAKE PRIVATE KEY-----`) cannot terminate an open private key block.
 * - Nested `-----BEGIN ... PRIVATE KEY-----` headers are tracked until the
 *   outermost block closes.
 * - Unclosed PEM headers fail closed and redact to the end of the string.
 * - Amortized work is strictly O(N) (each pushed marker is popped at most once).
 */
function redactPemPrivateKeys(input: string): string {
  if (!input.includes(PEM_PRIVATE_KEY_PROBE)) return input;

  PEM_MARKER_RE.lastIndex = 0;
  let out = "";
  let cursor = 0;
  const openStack: string[] = [];
  const openCounts = new Map<string, number>();

  for (let match = PEM_MARKER_RE.exec(input); match !== null; match = PEM_MARKER_RE.exec(input)) {
    const kind = match[1];
    const keyType = match[2];
    const matchStart = match.index;
    const matchEnd = matchStart + match[0].length;

    if (kind === "BEGIN") {
      if (openStack.length === 0) {
        out += input.slice(cursor, matchStart);
      }
      openStack.push(keyType);
      openCounts.set(keyType, (openCounts.get(keyType) ?? 0) + 1);
      continue;
    }

    // kind === "END": only close if a matching BEGIN keyType is currently open.
    const matchingCount = openCounts.get(keyType) ?? 0;
    if (matchingCount === 0) {
      continue;
    }

    while (openStack.length > 0) {
      const top = openStack.pop()!;
      const nextCount = (openCounts.get(top) ?? 1) - 1;
      if (nextCount <= 0) {
        openCounts.delete(top);
      } else {
        openCounts.set(top, nextCount);
      }
      if (top === keyType) {
        break;
      }
    }

    if (openStack.length === 0) {
      out += "[REDACTED_PRIVATE_KEY]";
      cursor = matchEnd;
    }
  }

  if (openStack.length > 0) {
    out += "[REDACTED_PRIVATE_KEY]";
  } else {
    out += input.slice(cursor);
  }

  return out;
}

// Bearer / Basic Authorization headers
const AUTH_SCHEME_TOKEN_RE = /\b((?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]{8,}/gi;

// Standalone JWTs (header.payload.signature)
const JWT_RE = /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g;

// URL userinfo credentials (e.g. https://user:pass@host, postgres://admin:pwd@localhost:5432/db)
const URL_USERINFO_RE =
  /\b((?:https?|wss?|ftp|postgres(?:ql)?|mysql|redis|mongodb(?:\+srv)?):\/\/[^:/\s"'<>]+:)([^@/\s"'<>]+)@/gi;

// Well-known provider API key / token prefixes
const KNOWN_SECRET_PREFIX_RE =
  /\b(?:sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|cfut_[A-Za-z0-9_-]{12,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|xai-[A-Za-z0-9_-]{16,}|lith_sk_[A-Za-z0-9_-]{16,})\b/g;

// Sensitive URL query and OAuth fragment parameters
const SENSITIVE_QUERY_PARAM_RE =
  /([?&#](?:token|access_token|refresh_token|id_token|api_?key|apikey|key|secret|password|passwd|pwd|auth|session|sig|signature|cookie)=)([^&\s#"'<>]+)/gi;

// Inline key=value / JSON "password": "..." / YAML password: "..." style secrets
const INLINE_SECRET_KV_RE =
  /(\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|session[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|password|passwd|authorization)["']?\s*[:=]\s*["']?)([^\s"',;}\]]{8,})/gi;

// Email addresses
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

// Mainland China 11-digit mobile numbers (boundary-guarded against longer numbers/IDs)
const CN_PHONE_RE = /(?<![A-Za-z0-9_])(?:\+?86[-\s]?)?1[3-9]\d{9}(?![A-Za-z0-9_])/g;

// Mainland China 18-char resident ID (valid birth year 19xx/20xx + month + day)
const CN_ID_CARD_RE =
  /(?<![A-Za-z0-9_])[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![A-Za-z0-9_])/g;

// 16-19 digit bank/payment card numbers (contiguous digits only, boundary-guarded)
const BANK_CARD_RE = /(?<![A-Za-z0-9_])\d{16,19}(?![A-Za-z0-9_])/g;

// IPv4 addresses (skip version-like prefixes such as v1.2.3.4)
const IPV4_RE =
  /(?<![A-Za-z0-9_.])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?![A-Za-z0-9_.])/g;

// Local home directory paths exposing OS username
const UNIX_HOME_PATH_RE = /\/(?:Users|home)\/[^/\s"'`<>]+\//g;
const WIN_HOME_PATH_RE = /[A-Za-z]:\\Users\\[^\\\s"'`<>]+\\/g;

/**
 * Redact secrets, PII, and local usernames from text before sending it to
 * auxiliary title/summary LLMs. Optionally truncates to `maxChars`.
 */
export function redactTextForAuxLlm(text: string, maxChars?: number): string {
  if (typeof text !== "string" || !text) return "";

  let out = redactPemPrivateKeys(text)
    .replace(AUTH_SCHEME_TOKEN_RE, "$1[REDACTED]")
    .replace(JWT_RE, "[REDACTED_JWT]")
    .replace(URL_USERINFO_RE, "$1[REDACTED]@")
    .replace(KNOWN_SECRET_PREFIX_RE, "[REDACTED_KEY]")
    .replace(SENSITIVE_QUERY_PARAM_RE, "$1[REDACTED]")
    .replace(INLINE_SECRET_KV_RE, "$1[REDACTED]")
    .replace(EMAIL_RE, "[EMAIL]")
    .replace(CN_ID_CARD_RE, "[ID_NUMBER]")
    .replace(BANK_CARD_RE, "[CARD_NUMBER]")
    .replace(CN_PHONE_RE, "[PHONE]")
    .replace(IPV4_RE, "[IP]")
    .replace(UNIX_HOME_PATH_RE, "~/")
    .replace(WIN_HOME_PATH_RE, "C:\\Users\\[USER]\\");

  if (typeof maxChars === "number" && Number.isFinite(maxChars) && maxChars > 0 && out.length > maxChars) {
    out = `${out.slice(0, maxChars)}...`;
  }

  return out;
}
