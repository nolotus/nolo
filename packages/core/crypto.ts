import nacl from "tweetnacl";
import { Base64 } from "./base64";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

// RFC 8410 Ed25519 SubjectPublicKeyInfo (SPKI) DER prefix (12 bytes) + 32-byte raw public key.
const ED25519_SPKI_PREFIX = new Uint8Array([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
]);
const ED25519_PUBLIC_KEY_BYTES = 32;
const ED25519_SIGNATURE_BYTES = 64;
const MAX_CACHED_PUBLIC_KEYS = 1024;

interface NativeEd25519Crypto {
  createPublicKey(input: {
    key: Uint8Array;
    format: "der";
    type: "spki";
  }): unknown;
  verify(
    algorithm: null,
    data: Uint8Array,
    key: unknown,
    signature: Uint8Array
  ): boolean;
}

let cachedNativeCrypto: NativeEd25519Crypto | null | undefined;
const publicKeyObjectCache = new Map<string, unknown>();

/**
 * Lazily resolves Node/Bun's built-in crypto module via `process.getBuiltinModule`
 * without any static `import "node:crypto"` or `require("node:crypto")` so browser
 * bundles stay 100% free of Node built-in references and transparently fall back
 * to tweetnacl.
 */
function getNativeEd25519Crypto(): NativeEd25519Crypto | null {
  if (cachedNativeCrypto !== undefined) return cachedNativeCrypto;
  try {
    const getBuiltin = (
      typeof process !== "undefined"
        ? (process as unknown as { getBuiltinModule?: (id: string) => unknown })
            .getBuiltinModule
        : undefined
    );
    if (typeof getBuiltin === "function") {
      const mod = getBuiltin("node:crypto") as Partial<NativeEd25519Crypto> | undefined;
      if (
        mod &&
        typeof mod.createPublicKey === "function" &&
        typeof mod.verify === "function"
      ) {
        cachedNativeCrypto = mod as NativeEd25519Crypto;
        return cachedNativeCrypto;
      }
    }
  } catch {
    // Fall back to tweetnacl on runtimes without native node:crypto.
  }
  cachedNativeCrypto = null;
  return null;
}

function getOrCreateEd25519PublicKeyObject(
  nativeCrypto: NativeEd25519Crypto,
  publicKeyBase64: string
): unknown | null {
  const cached = publicKeyObjectCache.get(publicKeyBase64);
  if (cached !== undefined) {
    // Refresh LRU order.
    publicKeyObjectCache.delete(publicKeyBase64);
    publicKeyObjectCache.set(publicKeyBase64, cached);
    return cached;
  }

  const rawKey = Base64.toUint8Array(publicKeyBase64);
  if (rawKey.length !== ED25519_PUBLIC_KEY_BYTES) {
    return null;
  }

  const spkiDer = new Uint8Array(
    ED25519_SPKI_PREFIX.length + ED25519_PUBLIC_KEY_BYTES
  );
  spkiDer.set(ED25519_SPKI_PREFIX, 0);
  spkiDer.set(rawKey, ED25519_SPKI_PREFIX.length);

  const keyObject = nativeCrypto.createPublicKey({
    key: spkiDer,
    format: "der",
    type: "spki",
  });

  if (publicKeyObjectCache.size >= MAX_CACHED_PUBLIC_KEYS) {
    const oldest = publicKeyObjectCache.keys().next().value;
    if (oldest !== undefined) publicKeyObjectCache.delete(oldest);
  }
  publicKeyObjectCache.set(publicKeyBase64, keyObject);
  return keyObject;
}

export const signMessage = (
  message: string,
  secretKeyBase64: string
): string => {
  const messageUint8 = textEncoder.encode(message);
  const signedMessage = nacl.sign(
    messageUint8,
    Base64.toUint8Array(secretKeyBase64)
  );
  return Base64.fromUint8Array(signedMessage);
};

export const verifySignedMessage = (
  signedMessageBase64: string,
  publicKeyBase64: string
): string => {
  const nativeCrypto = getNativeEd25519Crypto();
  if (nativeCrypto) {
    const signedBytes = Base64.toUint8Array(signedMessageBase64);
    if (signedBytes.length < ED25519_SIGNATURE_BYTES) {
      throw new Error("Decoding failed");
    }
    const keyObject = getOrCreateEd25519PublicKeyObject(
      nativeCrypto,
      publicKeyBase64
    );
    if (!keyObject) {
      throw new Error("Decoding failed");
    }
    const signature = signedBytes.subarray(0, ED25519_SIGNATURE_BYTES);
    const payload = signedBytes.subarray(ED25519_SIGNATURE_BYTES);
    if (!nativeCrypto.verify(null, payload, keyObject, signature)) {
      throw new Error("Decoding failed");
    }
    return textDecoder.decode(payload);
  }

  const message = nacl.sign.open(
    Base64.toUint8Array(signedMessageBase64),
    Base64.toUint8Array(publicKeyBase64)
  );

  if (!message) throw new Error("Decoding failed");
  return textDecoder.decode(message);
};

export const detachedSign = (message: string, secretKeyBase64: string) => {
  const signature = nacl.sign.detached(
    textEncoder.encode(message),
    Base64.toUint8Array(secretKeyBase64)
  );
  return Base64.fromUint8Array(signature, true);
};

export const verifyDetachedSignature = (
  message: string,
  signatureBase64: string,
  publicKeyBase64: string
): boolean => {
  try {
    const messageBytes = textEncoder.encode(message);
    const signatureBytes = Base64.toUint8Array(signatureBase64);
    if (signatureBytes.length !== ED25519_SIGNATURE_BYTES) {
      return false;
    }

    const nativeCrypto = getNativeEd25519Crypto();
    if (nativeCrypto) {
      const keyObject = getOrCreateEd25519PublicKeyObject(
        nativeCrypto,
        publicKeyBase64
      );
      if (!keyObject) return false;
      return nativeCrypto.verify(null, messageBytes, keyObject, signatureBytes);
    }

    return nacl.sign.detached.verify(
      messageBytes,
      signatureBytes,
      Base64.toUint8Array(publicKeyBase64)
    );
  } catch {
    return false;
  }
};
