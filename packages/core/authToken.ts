import { detachedSign, verifyDetachedSignature } from "core/crypto";
import { Base64 } from "./base64";

/**
 * Token 格式：`base64(JSON(payload)).ed25519签名`
 *
 * 设计说明：
 * - 密钥派生是确定性的：用户名 + 哈希(密码) + locale → secretKey/publicKey
 * - token 由客户端本地签发，服务端用存储的 publicKey 验签，没有中心化密钥
 * - 忘记密码 = 无法恢复（类似助记词钱包），注册时应明确告知用户
 *
 * payload 约定：
 * - userId, username 必填
 * - exp: Unix 秒（number），仅旧 token 使用；新的登录 token 默认不设置过期时间
 */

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

export interface VerifyTokenOptions {
  /**
   * Expected token purpose.
   * Defaults to "session" when omitted, which accepts standard session tokens
   * (tokens without purpose, or with purpose === "session"), and rejects non-session purpose tokens.
   * When set to a dedicated purpose (e.g. "revoke_sessions"), requires payload.purpose === expectedPurpose.
   */
  expectedPurpose?: string;
}

export const verifyToken = (
  token: string,
  publicKey: string,
  options?: VerifyTokenOptions
) => {
  const [encodedPayload, signature] = token.split(".");

  if (!verifyDetachedSignature(encodedPayload, signature, publicKey)) {
    throw new Error("Invalid signature");
  }

  const payload = JSON.parse(Base64.decode(encodedPayload));

  // exp 统一为 Unix 秒（number），直接与当前时间比较
  if (payload.exp && typeof payload.exp === "number") {
    if (Math.floor(Date.now() / 1000) > payload.exp) {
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
    const [payloadBase64] = token.split(".");
    return JSON.parse(Base64.decode(payloadBase64));
  } catch {
    return null;
  }
};

/**
 * Decode unverified JSON object payload candidates from either a 3-part JWT
 * (`header.payload.signature`) or a 2-part Nolo compact token (`payload.signature`),
 * supporting both standard Base64 and URL-safe Base64URL.
 * Do NOT use for security/permission decisions without signature verification.
 */
export function parseAuthTokenPayloads(token: string): Array<Record<string, unknown>> {
  const trimmed = token.trim();
  if (!trimmed) return [];
  const rawParts = trimmed.split(".");
  const candidates = rawParts.length >= 3 ? [rawParts[1], rawParts[0]] : [rawParts[0]];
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
 * from a 3-part JWT or 2-part Nolo compact token. Returns `""` when absent.
 */
export function parseAuthTokenUserId(
  token: string,
  options?: { allowSub?: boolean },
): string {
  for (const payload of parseAuthTokenPayloads(token)) {
    if (typeof payload.userId === "string" && payload.userId.trim()) {
      return payload.userId.trim();
    }
    if (options?.allowSub && typeof payload.sub === "string" && payload.sub.trim()) {
      return payload.sub.trim();
    }
  }
  return "";
}
