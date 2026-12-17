// GPT Pro / Ultra 旗舰模型纯函数：模型判定 + 客户端拦截逻辑。
// 下沉到 core，使公开集消费方无需依赖 auth 包。
import { asTrimmedLowercaseString } from "core/trimmedLowercaseString";

export const ADVANCED_FEATURE_MIN_BALANCE = 19;
export const GPT_PRO_REQUIRED_RECHARGE_AMOUNT = 199;
/** 平台垫付旗舰模型发起请求的最低余额底线（防止 0.01 积分发起长上下文请求打穿余额）。 */
export const PREMIUM_MODEL_MIN_BALANCE = 1;

export type PremiumModelFamily =
  | "claude-opus"
  | "claude-fable"
  | "gpt-pro"
  | "gpt-sol"
  | "gpt-astra"
  | "kimi-k3";

/**
 * 平台付费通道白名单：仅对平台垫付/托管的 provider 实施 Ultra 会员门槛。
 * 用户自有凭证/BYOK 通道（如 anthropic / google 等）不由此门槛限制。
 */
export const SUPPORTED_TIER_PROVIDERS: ReadonlySet<string> = new Set([
  "nolo",
  "openai",
  "deepinfra",
]);

// Claude 高阶家族（Opus / Fable）：必须为完整段，支持合法命名空间 anthropic/
const CLAUDE_PREMIUM_RE =
  /^(?:anthropic\/)?claude-(opus|fable)(?:-\d+(?:[.-]\d+)*(?:-[a-z0-9]+)*)?$/i;

// GPT Pro 家族：必须为包含 -pro 的独立段（如 gpt-5.5-pro, gpt-5.6-sol-pro, gpt-5.5-pro-32k），支持 openai/
const GPT_PRO_RE =
  /^(?:openai\/)?gpt-[a-z0-9.-]+-pro(?:-[a-z0-9]+(?:[.-][a-z0-9]+)*)?$/i;

// GPT Sol 家族：必须为独立段（如 gpt-5.6-sol, gpt-6.1-sol），支持 openai/
const GPT_SOL_RE =
  /^(?:openai\/)?gpt-\d+(?:\.\d+)*-sol(?:-[a-z0-9]+(?:[.-][a-z0-9]+)*)?$/i;

// GPT Astra 家族：必须为独立段（如 gpt-6-astra），支持 openai/。
// 与 Claude Fable 5.1 同价（80/400 积分每 1M），统一纳入 Ultra 旗舰档位以保持计费口径一致。
const GPT_ASTRA_RE =
  /^(?:openai\/)?gpt-\d+(?:\.\d+)*-astra(?:-[a-z0-9]+(?:[.-][a-z0-9]+)*)?$/i;

// Kimi K3 家族：精确匹配，支持上游 moonshotai/ 前缀
const KIMI_K3_MODELS: ReadonlySet<string> = new Set([
  "kimi-k3",
  "moonshotai/kimi-k3",
  // 2026-11-18：K3 由 K3.1 Pro 接替（目录换成 kimi-k3.1-pro），旗舰档门槛保持一致 —
  // 不因换代把旗舰档位约束漏掉。
  "kimi-k3.1-pro",
  "moonshotai/kimi-k3.1-pro",
  // 旧 K2.6 经 PLATFORM_MODEL_ALIASES 执行同一 K3.1 Pro 上游与计费：档位判定按
  // 请求 id 直查，不带这一条就会出现「换个旧 id 绕过 premium 门槛」。
  "kimi-k2.6",
  "moonshotai/kimi-k2.6",
]);

/**
 * 统一高阶模型身份判定：不依赖 provider 分支，精确识别模型家族。
 */
export function classifyPremiumModel(
  model: unknown,
): PremiumModelFamily | undefined {
  const normalizedModel = asTrimmedLowercaseString(model);
  if (!normalizedModel) return undefined;

  const claudeMatch = CLAUDE_PREMIUM_RE.exec(normalizedModel);
  if (claudeMatch) {
    return claudeMatch[1].toLowerCase() === "opus"
      ? "claude-opus"
      : "claude-fable";
  }

  if (GPT_PRO_RE.test(normalizedModel)) {
    return "gpt-pro";
  }

  if (GPT_SOL_RE.test(normalizedModel)) {
    return "gpt-sol";
  }

  if (GPT_ASTRA_RE.test(normalizedModel)) {
    return "gpt-astra";
  }

  if (KIMI_K3_MODELS.has(normalizedModel)) {
    return "kimi-k3";
  }

  return undefined;
}

export function isGptProModel(provider: unknown, model: unknown): boolean {
  const normalizedProvider = asTrimmedLowercaseString(provider);
  if (!SUPPORTED_TIER_PROVIDERS.has(normalizedProvider)) {
    return false;
  }
  return classifyPremiumModel(model) !== undefined;
}

export const GPT_PRO_BLOCKED_MESSAGE =
  "Claude Opus / GPT Pro / Kimi K3.1 Pro 等旗舰模型需要先开通 Nolo Ultra 会员。";

/** Ultra 旗舰档位门槛 402 响应里的稳定 reason（服务端与客户端共用一处常量）。 */
export const GPT_PRO_TIER_REQUIRED_REASON = "gpt_pro_tier_required";
/** 档位闸门本身不可用（资格查询失败）时的 details.reason。 */
export const GPT_PRO_TIER_CHECK_UNAVAILABLE_REASON = "tier_check_unavailable";

export interface GptProTierRequiredFields {
  reason: string;
  message: string;
  requiredTier: "ultra";
  requiredRechargeAmount: number;
  details?: { reason: string };
}

/**
 * 旗舰档位 402 响应体字段的**唯一**拼装处（agentRun、chatCallPlan 与 chatProxy 共用，禁止各自拼）。
 */
export function buildGptProTierRequiredFields(
  tierCheckUnavailable = false,
): GptProTierRequiredFields {
  return {
    reason: GPT_PRO_TIER_REQUIRED_REASON,
    message: GPT_PRO_BLOCKED_MESSAGE,
    requiredTier: "ultra",
    requiredRechargeAmount: GPT_PRO_REQUIRED_RECHARGE_AMOUNT,
    ...(tierCheckUnavailable
      ? { details: { reason: GPT_PRO_TIER_CHECK_UNAVAILABLE_REASON } }
      : {}),
  };
}

function isFutureTimestamp(value: unknown, nowMs: number): boolean {
  return typeof value === "number" && Number.isFinite(value) && value > nowMs;
}

/**
 * 纯决策：入参是**已算好的**布尔（是否高阶、是否平台垫付）+ 用户 Ultra/高阶档位状态。
 * 「谁出钱」由 ai/agent/platformPaidCall 的 isPlatformPaidAgentCall 判定后传入；本函数
 * 不再嗅探 agent 记录里的 isOwned / isOAuth / billingSource 形状字段——自声明字段不构成
 * 通道归属证明（见 platformPaidCall.ts）。
 */
export function shouldBlockForGptPro(input: {
  premium: boolean;
  platformPaid: boolean;
  gptProStatus?: string | null;
  gptProExpiresAt?: number | null;
  ultraExpiresAt?: number | null;
  subscriptionTier?: string | null;
  subscriptionStatus?: string | null;
  subscriptionExpiresAt?: number | null;
  isAdmin?: boolean;
  nowMs?: number;
}): { blocked: false } | { blocked: true; message: string } {
  if (input?.premium !== true || input?.platformPaid !== true) {
    return { blocked: false };
  }
  if (input.isAdmin === true) {
    return { blocked: false };
  }
  const nowMs = input.nowMs ?? Date.now();
  if (isFutureTimestamp(input.ultraExpiresAt, nowMs)) {
    return { blocked: false };
  }
  const subTier = asTrimmedLowercaseString(input.subscriptionTier);
  const subStatus = asTrimmedLowercaseString(input.subscriptionStatus);
  if (subTier === "ultra" || subTier === "max") {
    if (isFutureTimestamp(input.subscriptionExpiresAt, nowMs)) {
      if (!subStatus || subStatus === "active") {
        return { blocked: false };
      }
    } else if (
      (input.subscriptionExpiresAt === undefined || input.subscriptionExpiresAt === null) &&
      subStatus === "active"
    ) {
      return { blocked: false };
    }
  }
  if (asTrimmedLowercaseString(input.gptProStatus) === "active") {
    if (
      input.gptProExpiresAt === undefined ||
      input.gptProExpiresAt === null ||
      isFutureTimestamp(input.gptProExpiresAt, nowMs)
    ) {
      return { blocked: false };
    }
  }
  return { blocked: true, message: GPT_PRO_BLOCKED_MESSAGE };
}

/**
 * 旗舰模型最低余额底线检查：平台垫付的旗舰模型要求余额 >= minBalance（默认 1 积分），
 * 防止极低余额（如 0.01）发起高消耗请求打穿账户余额。
 */
export function checkPremiumModelBalanceFloor(
  balance: number,
  minBalance: number = PREMIUM_MODEL_MIN_BALANCE,
): {
  allowed: boolean;
  error?: {
    message: string;
    code: string;
    status: number;
    details: { requiredBalance: number; currentBalance: number };
  };
} {
  if (!Number.isFinite(balance) || !Number.isFinite(minBalance) || balance < minBalance) {
    return {
      allowed: false,
      error: {
        message: `旗舰模型需要至少 ${minBalance} 积分余额才能发起请求（当前 ${balance}）。`,
        code: "INSUFFICIENT_BALANCE",
        status: 402,
        details: {
          requiredBalance: minBalance,
          currentBalance: balance,
        },
      },
    };
  }
  return { allowed: true };
}
