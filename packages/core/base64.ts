const STD_CHARS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const URL_CHARS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

const DECODE_TABLE = new Int16Array(128).fill(-1);
for (let i = 0; i < 64; i++) {
  DECODE_TABLE[STD_CHARS.charCodeAt(i)] = i;
  DECODE_TABLE[URL_CHARS.charCodeAt(i)] = i;
}

let cachedEncoder: TextEncoder | null = null;
let cachedDecoder: TextDecoder | null = null;

function getEncoder(): TextEncoder {
  if (!cachedEncoder) cachedEncoder = new TextEncoder();
  return cachedEncoder;
}

function getDecoder(): TextDecoder {
  if (!cachedDecoder) cachedDecoder = new TextDecoder();
  return cachedDecoder;
}

export function bytesToBase64(bytes: Uint8Array, urlsafe = false): string {
  const alphabet = urlsafe ? URL_CHARS : STD_CHARS;
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const hasB = i + 1 < bytes.length;
    const hasC = i + 2 < bytes.length;
    const b = hasB ? bytes[i + 1]! : 0;
    const c = hasC ? bytes[i + 2]! : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += alphabet[(triple >> 18) & 63];
    out += alphabet[(triple >> 12) & 63];
    if (hasB) {
      out += alphabet[(triple >> 6) & 63];
    } else if (!urlsafe) {
      out += "=";
    }
    if (hasC) {
      out += alphabet[triple & 63];
    } else if (!urlsafe) {
      out += "=";
    }
  }
  return out;
}

export function base64ToBytes(input: string): Uint8Array {
  // Strip whitespace and '=' padding; accept both standard (+/) and URL-safe (-_) alphabets.
  const cleaned = input.replace(/[\s=]+/g, "");
  if (cleaned.length === 0) return new Uint8Array(0);
  if (cleaned.length % 4 === 1) {
    throw new Error("Invalid base64 length");
  }

  const outLen = Math.floor((cleaned.length * 3) / 4);
  const out = new Uint8Array(outLen);
  let outIdx = 0;

  for (let i = 0; i < cleaned.length; i += 4) {
    const c0 = cleaned.charCodeAt(i);
    const c1 = cleaned.charCodeAt(i + 1);
    const v0 = c0 < 128 ? DECODE_TABLE[c0]! : -1;
    const v1 = c1 < 128 ? DECODE_TABLE[c1]! : -1;
    if (v0 < 0 || v1 < 0) throw new Error("Invalid base64 character");

    const has2 = i + 2 < cleaned.length;
    const has3 = i + 3 < cleaned.length;
    const c2 = has2 ? cleaned.charCodeAt(i + 2) : 0;
    const c3 = has3 ? cleaned.charCodeAt(i + 3) : 0;
    const v2 = has2 ? (c2 < 128 ? DECODE_TABLE[c2]! : -1) : 0;
    const v3 = has3 ? (c3 < 128 ? DECODE_TABLE[c3]! : -1) : 0;
    if (v2 < 0 || v3 < 0) throw new Error("Invalid base64 character");

    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[outIdx++] = (triple >> 16) & 255;
    if (has2 && outIdx < outLen) out[outIdx++] = (triple >> 8) & 255;
    if (has3 && outIdx < outLen) out[outIdx++] = triple & 255;
  }

  return out;
}

export function encodeBase64(text: string, urlsafe = false): string {
  return bytesToBase64(getEncoder().encode(text), urlsafe);
}

export function decodeBase64(b64: string): string {
  return getDecoder().decode(base64ToBytes(b64));
}

/** Drop-in compatible namespace matching the subset of js-base64 used across core/auth. */
export const Base64 = {
  encode: encodeBase64,
  decode: decodeBase64,
  fromUint8Array: bytesToBase64,
  toUint8Array: base64ToBytes,
} as const;
