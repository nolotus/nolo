import { sha512 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { ml_dsa65, ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";
import { Base64 } from "./base64";

export type PqcKeyAlgorithm = "mldsa65" | "mldsa87";
export type AuthKeyAlgorithm = "ed25519" | PqcKeyAlgorithm;

const ML_DSA_SCHEMES = {
  mldsa65: { impl: ml_dsa65, publicKeyBytes: 1952 },
  mldsa87: { impl: ml_dsa87, publicKeyBytes: 2592 },
} as const;

export const DEFAULT_PQC_KEY_ALG: PqcKeyAlgorithm = "mldsa65";

export function isPqcKeyAlgorithm(value: unknown): value is PqcKeyAlgorithm {
  return value === "mldsa65" || value === "mldsa87";
}

function resolveMlDsaScheme(alg: unknown) {
  if (!isPqcKeyAlgorithm(alg)) {
    throw new Error(`Unsupported PQC key algorithm: ${String(alg)}`);
  }
  return ML_DSA_SCHEMES[alg];
}

export function validatePqcPublicKey(
  publicKeyBase64: string,
  alg: PqcKeyAlgorithm
): boolean {
  if (!isPqcKeyAlgorithm(alg)) {
    return false;
  }
  if (typeof publicKeyBase64 !== "string" || !publicKeyBase64.trim()) {
    return false;
  }
  try {
    const bytes = Base64.toUint8Array(publicKeyBase64);
    return bytes.length === ML_DSA_SCHEMES[alg].publicKeyBytes;
  } catch {
    return false;
  }
}

export function generateKeyPairFromSeedV2(
  seedData: string,
  alg: PqcKeyAlgorithm = DEFAULT_PQC_KEY_ALG
): { alg: PqcKeyAlgorithm; publicKey: string; secretKey: string } {
  const scheme = resolveMlDsaScheme(alg);
  const domainInput = utf8ToBytes(`nolo-pqc-v2:${alg}:${seedData}`);
  const seed32 = sha512(domainInput).slice(0, 32);
  const { publicKey, secretKey } = scheme.impl.keygen(seed32);
  return {
    alg,
    publicKey: Base64.fromUint8Array(publicKey, true),
    secretKey: Base64.fromUint8Array(secretKey, true),
  };
}

export function signPqcDetached(
  message: string,
  secretKeyBase64: string,
  alg: PqcKeyAlgorithm = DEFAULT_PQC_KEY_ALG
): string {
  const scheme = resolveMlDsaScheme(alg);
  const msgBytes = utf8ToBytes(message);
  const secretKey = Base64.toUint8Array(secretKeyBase64);
  const sig = scheme.impl.sign(msgBytes, secretKey);
  return Base64.fromUint8Array(sig, true);
}

export function verifyPqcDetached(
  message: string,
  signatureBase64: string,
  publicKeyBase64: string,
  alg: PqcKeyAlgorithm
): boolean {
  if (!isPqcKeyAlgorithm(alg)) {
    return false;
  }
  try {
    const msgBytes = utf8ToBytes(message);
    const sig = Base64.toUint8Array(signatureBase64);
    const pub = Base64.toUint8Array(publicKeyBase64);
    if (pub.length !== ML_DSA_SCHEMES[alg].publicKeyBytes) return false;
    return ML_DSA_SCHEMES[alg].impl.verify(sig, msgBytes, pub);
  } catch {
    return false;
  }
}
