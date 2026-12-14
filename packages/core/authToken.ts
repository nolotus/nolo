import { detachedSign, verifyDetachedSignature } from "core/crypto";
import { Base64 } from "./base64";
import {
  DEFAULT_PQC_KEY_ALG,
  isPqcKeyAlgorithm,
  signPqcDetached,
  verifyPqcDetached,
  type AuthKeyAlgorithm,
  type PqcKeyAlgorithm,
} from "./pqcAuth";

/**
 * Token 格式：
 * - v1（legacy Ed25519）：`base64(JSON(payload)).ed25519签名`
 * - v2（后量子 ML-DSA）：`v2.<alg>.base64url(JSON(payload)).base64url(mldsa签名)`
 *   其中 `<alg>` 为 `mldsa65`（FIPS 204 Level 3）或 `mldsa87`（CNSA 2.0 Level 5），
 *   签名覆盖 `v2.<alg>.<encodedPayload>` 以防止算法降级攻击。
 * 完整密钥轮换与多通道恢复架构见 `docs/architecture/pqc-identity-and-recovery.md`。
 */

export interface UserVerificationKeys {
  publicKey?: string | null;
  pqcPublicKey?: string | null;
  keyAlg?: AuthKeyAlgorithm | string | null;
  legacyPublicKeyDisabled?: boolean;
}

export function hasActiveUserSigningKey(
  user: UserVerificationKeys | null | undefined
): boolean {
  if (!user) return false;
  if (typeof user.pqcPublicKey === "string" && user.pqcPublicKey.length > 0) {
    return true;
  }
  return (
    !user.legacyPublicKeyDisabled &&
    typeof user.publicKey === "string" &&
    user.publicKey.length > 0
  );
}

export const buildPersistentAuthTokenPayload = <T extends Record<string, unknown>>(
  payload: T,
  nowSec = Math.floor(Date.now() / 1000)
) => ({
  ...payload,
  iat: nowSec,
  nbf: nowSec,
});

export const signToken = (payload: any, secretKey: string) => {
  const encodedPayload = Base64.encode(JSON.stringify(payload));
  const signature = detachedSign(encodedPayload, secretKey);
  return `${encodedPayload}.${signature}`;
};

export const signTokenV2 = (
  payload: any,
  secretKey: string,
  alg: PqcKeyAlgorithm = DEFAULT_PQC_KEY_ALG
) => {
  const encodedPayload = Base64.encode(JSON.stringify(payload), true);
  const signingInput = `v2.${alg}.${encodedPayload}`;
  const signature = signPqcDetached(signingInput, secretKey, alg);
  return `${signingInput}.${signature}`;
};

export interface VerifyTokenOptions {
  /**
   * Expected token purpose.
   * Defaults to "session" when omitted, which accepts standard session tokens
   * (tokens without purpose, or with purpose === "session"), and rejects non-session purpose tokens.
   * When set to a dedicated purpose (e.g. "revoke_sessions"), requires payload.purpose === expectedPurpose.
   */
  expectedPurpose?: string;
}

function normalizeKeyMaterial(
  keyMaterial: string | UserVerificationKeys
): UserVerificationKeys {
  if (typeof keyMaterial === "string") {
    return { publicKey: keyMaterial };
  }
  return keyMaterial;
}

export const verifyToken = (
  token: string,
  keyMaterial: string | UserVerificationKeys,
  options?: VerifyTokenOptions
) => {
  const keys = normalizeKeyMaterial(keyMaterial);
  let encodedPayload: string;

  if (token.startsWith("v2.")) {
    const parts = token.split(".");
    if (parts.length !== 4) {
      throw new Error("Invalid v2 token format");
    }
    const [, alg, payloadPart, signature] = parts;
    if (!isPqcKeyAlgorithm(alg)) {
      throw new Error("Unsupported token algorithm");
    }
    if (!keys.pqcPublicKey) {
      throw new Error("User has no PQC public key");
    }
    if (keys.keyAlg && isPqcKeyAlgorithm(keys.keyAlg) && keys.keyAlg !== alg) {
      throw new Error("Token algorithm mismatch");
    }
    const signingInput = `v2.${alg}.${payloadPart}`;
    if (!verifyPqcDetached(signingInput, signature, keys.pqcPublicKey, alg)) {
      throw new Error("Invalid signature");
    }
    encodedPayload = payloadPart;
  } else {
    if (keys.legacyPublicKeyDisabled) {
      throw new Error("Legacy Ed25519 key has been retired");
    }
    if (!keys.publicKey) {
      throw new Error("Invalid signature");
    }
    const parts = token.split(".");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw new Error("Invalid signature");
    }
    const [payloadPart, signature] = parts;
    if (!verifyDetachedSignature(payloadPart, signature, keys.publicKey)) {
      throw new Error("Invalid signature");
    }
    encodedPayload = payloadPart;
  }

  const payload = JSON.parse(Base64.decode(encodedPayload));

  // exp 统一为 Unix 秒（number），直接与当前时间比较（0 / 非有限数同样视为过期）
  if (typeof payload.exp === "number") {
    if (!Number.isFinite(payload.exp) || Math.floor(Date.now() / 1000) > payload.exp) {
      throw new Error("Token has expired");
    }
  }

  const expectedPurpose = options?.expectedPurpose ?? "session";
  if (expectedPurpose === "session") {
    if (payload.purpose && payload.purpose !== "session") {
      throw new Error("Invalid token purpose");
    }
  } else {
    if (payload.purpose !== expectedPurpose) {
      throw new Error("Invalid token purpose");
    }
  }

  return payload;
};

/**
 * 不验证签名，只解析 payload。
 * 用于从 token 中快速读取 userId 等字段（如初始化 auth 状态）。
 * 注意：结果未经验签，不可用于权限判断。
 */
export const parseToken = (token: string) => {
  try {
    if (token.startsWith("v2.")) {
      const parts = token.split(".");
      if (parts.length === 4 && parts[2]) {
        return JSON.parse(Base64.decode(parts[2]));
      }
      return null;
    }
    const [payloadBase64] = token.split(".");
    return JSON.parse(Base64.decode(payloadBase64));
  } catch {
    return null;
  }
};

/**
 * Decode unverified JSON object payload candidates from either a 4-part PQC v2 token
 * (`v2.<alg>.payload.signature`), a 3-part JWT (`header.payload.signature`), or a
 * 2-part Nolo compact token (`payload.signature`), supporting both standard Base64
 * and URL-safe Base64URL.
 * Do NOT use for security/permission decisions without signature verification.
 */
export function parseAuthTokenPayloads(token: string): Array<Record<string, unknown>> {
  const trimmed = token.trim();
  if (!trimmed) return [];
  const rawParts = trimmed.split(".");
  let candidates: string[];
  if (rawParts.length === 4 && rawParts[0] === "v2") {
    candidates = [rawParts[2]];
  } else if (rawParts.length >= 3) {
    candidates = [rawParts[1], rawParts[0]];
  } else {
    candidates = [rawParts[0]];
  }
  const out: Array<Record<string, unknown>> = [];
  for (const part of candidates) {
    if (!part) continue;
    try {
      const parsed = JSON.parse(Base64.decode(part));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        out.push(parsed as Record<string, unknown>);
      }
    } catch {
      // Try next candidate shape.
    }
  }
  return out;
}

/**
 * Extract unverified `userId` (or optional `sub` fallback for standard JWTs)
 * from a v2 PQC token, 3-part JWT, or 2-part Nolo compact token. Returns `""` when absent.
 */
export function parseAuthTokenUserId(
  token: string,
  options?: { allowSub?: boolean }
): string {
  for (const payload of parseAuthTokenPayloads(token)) {
    const candidate =
      payload.userId ?? (options?.allowSub ? payload.sub : undefined);
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
  }
  return "";
}

export const AUTH_TOKEN_DEVICE_ID_RE = /^[a-zA-Z0-9._-]{4,96}$/;

/**
 * Extracts a validated `deviceId` claim from a verified auth token payload.
 * Returns `null` when absent or malformed (preserving backward compatibility
 * for legacy unbound tokens).
 */
export function extractSignedTokenDeviceId(payload: unknown): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const raw = (payload as Record<string, unknown>).deviceId;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return AUTH_TOKEN_DEVICE_ID_RE.test(trimmed) ? trimmed : null;
}

/**
 * Attaches a validated `deviceId` claim to an auth token payload before signing
 * so device revocation is cryptographically bound to the token itself.
 */
export function bindDeviceIdToTokenPayload<T extends Record<string, unknown>>(
  payload: T,
  deviceId: string | null | undefined,
): T & { deviceId?: string } {
  if (typeof deviceId !== "string") return payload;
  const trimmed = deviceId.trim();
  if (!AUTH_TOKEN_DEVICE_ID_RE.test(trimmed)) return payload;
  return { ...payload, deviceId: trimmed };
}
