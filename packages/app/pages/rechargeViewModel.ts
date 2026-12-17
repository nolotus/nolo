export type RechargeTabMode = "pro" | "credits";

export type MembershipTier = "pro" | "ultra";
export type MembershipBillingCycle = "monthly" | "yearly";

export type ProPassSku =
  | "pro_monthly"
  | "pro_yearly"
  | "ultra_monthly"
  | "ultra_yearly";

export const CNY_ALIPAY_METHOD_ID = "waffo-cny-alipay" as const;
export const CNY_WECHAT_METHOD_ID = "waffo-cny-wechat" as const;
export const USD_CARD_METHOD_ID = "waffo" as const;

export type ProPaymentMethodId =
  | typeof CNY_ALIPAY_METHOD_ID
  | typeof CNY_WECHAT_METHOD_ID
  | typeof USD_CARD_METHOD_ID;

export interface ProPassPlanClient {
  sku: ProPassSku;
  tier?: MembershipTier;
  days: number;
  priceUsd: string;
  priceCny: string;
  bonusCredits: number;
}

export interface ProPaymentChannelFlags {
  cnyAlipayEnabled: boolean;
  cnyWechatEnabled: boolean;
  usdCardEnabled: boolean;
}

export interface ProCheckoutSpec {
  sku: ProPassSku;
  channel: "cny_alipay" | "cny_wechat" | "usd_card";
  paymentMethod: "alipay" | "wechat" | "card";
  currency: "CNY" | "USD";
}

export function isProPassSku(value: unknown): value is ProPassSku {
  return (
    value === "pro_monthly" ||
    value === "pro_yearly" ||
    value === "ultra_monthly" ||
    value === "ultra_yearly"
  );
}

export function isUltraPassSku(sku: ProPassSku): boolean {
  return sku === "ultra_monthly" || sku === "ultra_yearly";
}

export function resolveMembershipTier(sku: ProPassSku): MembershipTier {
  return isUltraPassSku(sku) ? "ultra" : "pro";
}

export function resolveMembershipCycle(sku: ProPassSku): MembershipBillingCycle {
  return sku === "pro_yearly" || sku === "ultra_yearly" ? "yearly" : "monthly";
}

export function resolveMembershipSku(
  tier: MembershipTier,
  cycle: MembershipBillingCycle
): ProPassSku {
  if (tier === "ultra") {
    return cycle === "yearly" ? "ultra_yearly" : "ultra_monthly";
  }
  return cycle === "yearly" ? "pro_yearly" : "pro_monthly";
}

export function isProPaymentMethodId(value: unknown): value is ProPaymentMethodId {
  return (
    value === CNY_ALIPAY_METHOD_ID ||
    value === CNY_WECHAT_METHOD_ID ||
    value === USD_CARD_METHOD_ID
  );
}

/**
 * Resolve the initial top-level tab from URL query params.
 * `?sku=pro_monthly` / `?sku=pro_yearly` / `?sku=ultra_monthly` / `?sku=ultra_yearly`
 * opens the membership tab directly; all other entries default to AI credits recharge.
 */
export function resolveInitialRechargeTab(search: string): RechargeTabMode {
  if (!search) return "credits";
  const sku = new URLSearchParams(search).get("sku");
  return isProPassSku(sku) ? "pro" : "credits";
}

export function resolveInitialProSku(search: string): ProPassSku {
  if (!search) return "pro_monthly";
  const sku = new URLSearchParams(search).get("sku");
  return isProPassSku(sku) ? sku : "pro_monthly";
}

/**
 * Enabled online payment methods supported by Membership Pass checkout, in display priority order.
 * Crypto and manual QR transfer are intentionally excluded because Membership Pass only uses Waffo channels.
 */
export function resolveEnabledProPaymentMethodIds(
  flags: ProPaymentChannelFlags
): ProPaymentMethodId[] {
  const methods: ProPaymentMethodId[] = [];
  if (flags.cnyAlipayEnabled) methods.push(CNY_ALIPAY_METHOD_ID);
  if (flags.cnyWechatEnabled) methods.push(CNY_WECHAT_METHOD_ID);
  if (flags.usdCardEnabled) methods.push(USD_CARD_METHOD_ID);
  return methods;
}

export function resolveProCheckoutSpec(
  sku: ProPassSku,
  methodId: ProPaymentMethodId
): ProCheckoutSpec {
  if (methodId === CNY_WECHAT_METHOD_ID) {
    return {
      sku,
      channel: "cny_wechat",
      paymentMethod: "wechat",
      currency: "CNY",
    };
  }
  if (methodId === CNY_ALIPAY_METHOD_ID) {
    return {
      sku,
      channel: "cny_alipay",
      paymentMethod: "alipay",
      currency: "CNY",
    };
  }
  return {
    sku,
    channel: "usd_card",
    paymentMethod: "card",
    currency: "USD",
  };
}

/**
 * Format Membership Pass plan price in the currency of the selected payment method.
 */
export function formatProPlanPrice(
  plan: ProPassPlanClient,
  currency: "CNY" | "USD"
): string {
  return currency === "CNY" ? `¥${plan.priceCny}` : `$${plan.priceUsd}`;
}

/**
 * Compute integer percentage savings for yearly vs 12× monthly in the active currency.
 * Returns null if prices are invalid or yearly is not cheaper.
 */
export function computeProYearlySavingsPercent(
  monthly: ProPassPlanClient,
  yearly: ProPassPlanClient,
  currency: "CNY" | "USD"
): number | null {
  const m = Number(currency === "CNY" ? monthly.priceCny : monthly.priceUsd);
  const y = Number(currency === "CNY" ? yearly.priceCny : yearly.priceUsd);
  if (!Number.isFinite(m) || !Number.isFinite(y) || m <= 0 || y <= 0) {
    return null;
  }
  const annualAtMonthly = m * 12;
  if (y >= annualAtMonthly) return null;
  const pct = Math.round(((annualAtMonthly - y) / annualAtMonthly) * 100);
  return pct > 0 ? pct : null;
}
