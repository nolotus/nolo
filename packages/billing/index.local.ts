import type { TokenUsageChargeResult } from "./types";

export type { TokenUsageChargeResult };

export const chargeTokenUsageWithLedger = async (opts: {
  userId: string;
  tokenKey: string;
  tokenRecord: unknown;
  store?: unknown;
  runtime?: unknown;
  reason?: string;
  txId?: string;
  ledgerIdempotencyKey?: string;
  legacyIdempotencyKeys?: string[];
  allowBuyerNegative?: boolean;
  nowMs?: number;
}): Promise<TokenUsageChargeResult> => {
  const normalizedTokenKey =
    typeof opts.tokenKey === "string" ? opts.tokenKey.trim() : "";
  const explicitTxId =
    typeof opts.txId === "string" && opts.txId.trim() ? opts.txId.trim() : undefined;
  const txId = explicitTxId ?? `token-${normalizedTokenKey}`;

  if (!normalizedTokenKey) {
    return {
      success: false,
      status: "ledger_rejected",
      userId: typeof opts.userId === "string" ? opts.userId : "",
      tokenKey: typeof opts.tokenKey === "string" ? opts.tokenKey : "",
      txId,
      error: "Invalid tokenKey",
    };
  }
  const record =
    opts.tokenRecord && typeof opts.tokenRecord === "object"
      ? (opts.tokenRecord as { cost?: unknown; userId?: unknown })
      : null;

  if (
    !record ||
    typeof record.cost !== "number" ||
    !Number.isFinite(record.cost) ||
    record.cost <= 0
  ) {
    return {
      success: false,
      status: "invalid_amount",
      userId: opts.userId,
      tokenKey: opts.tokenKey,
      txId,
      error: "Invalid token usage amount",
    };
  }

  if (typeof opts.userId !== "string" || !opts.userId.trim()) {
    return {
      success: false,
      status: "user_not_found",
      userId: typeof opts.userId === "string" ? opts.userId : "",
      tokenKey: opts.tokenKey,
      txId,
      error: "Invalid billed user",
    };
  }

  if (
    record.userId !== undefined &&
    record.userId !== null &&
    record.userId !== "" &&
    record.userId !== opts.userId
  ) {
    return {
      success: false,
      status: "user_mismatch",
      userId: opts.userId,
      tokenKey: opts.tokenKey,
      txId,
      error: "Token usage user does not match billed user",
    };
  }

  return {
    success: true,
    status: "charged",
    userId: opts.userId,
    tokenKey: opts.tokenKey,
    txId,
    amountCredits: 0,
  };
};
