import { pbkdf2 } from "@noble/hashes/pbkdf2.js";
import { sha512 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { SALT, AUTH_VERSION } from "core/config";
import { bytesToBase64 } from "./base64";

// Legacy CryptoJS.PBKDF2 used keySize = 256 / AUTH_VERSION[1].keylen (32-bit words),
// which equals (256 / keylen) * 4 bytes (32 bytes for keylen=32).
const DK_LEN = (256 / AUTH_VERSION[1].keylen) * 4;
let cachedSaltBytes: Uint8Array | null = null;

function getSaltBytes(): Uint8Array {
  if (!cachedSaltBytes) {
    cachedSaltBytes = utf8ToBytes(SALT);
  }
  return cachedSaltBytes;
}

export const hashPasswordV1 = async (password: string): Promise<string> => {
  const derived = pbkdf2(sha512, utf8ToBytes(password), getSaltBytes(), {
    c: AUTH_VERSION[1].iterations,
    dkLen: DK_LEN,
  });
  return bytesToBase64(derived);
};
