/**
 * Zero-cost local privacy redaction for auxiliary LLM calls (dialog title,
 * dialog summary / compaction).
 *
 * Strips credentials, secret query params, common PII (email, CN mobile,
 * CN resident ID, bank cards, IPv4) and local OS usernames before text is
 * sent to third-party low-cost models. Pure regex, synchronous, zero extra
 * tokens or network calls.
 */

const PEM_PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

// Bearer / Authorization headers
const BEARER_TOKEN_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi;

// Well-known provider API key / token prefixes
const KNOWN_SECRET_PREFIX_RE =
  /\b(?:sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|cfut_[A-Za-z0-9_-]{12,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|xai-[A-Za-z0-9_-]{16,}|lith_sk_[A-Za-z0-9_-]{16,})\b/g;

// Sensitive URL query parameters
const SENSITIVE_QUERY_PARAM_RE =
  /([?&](?:token|access_token|refresh_token|id_token|api_?key|apikey|key|secret|password|passwd|pwd|auth|session|sig|signature|cookie)=)([^&\s#"'<>]+)/gi;

// Inline key=value / "password": "..." style secrets
const INLINE_SECRET_KV_RE =
  /(\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret[_-]?key|password|passwd|authorization)\s*[:=]\s*["']?)([^\s"',;}\]]{8,})/gi;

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
  if (!text) return "";

  let out = text
    .replace(PEM_PRIVATE_KEY_RE, "[REDACTED_PRIVATE_KEY]")
    .replace(BEARER_TOKEN_RE, "$1[REDACTED]")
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

  if (typeof maxChars === "number" && maxChars > 0 && out.length > maxChars) {
    out = `${out.slice(0, maxChars)}...`;
  }

  return out;
}
