// packages/ai-web/agent/useModelReasoningCapability.ts
import { useEffect, useRef, useState } from "react";
import {
  queryModelReasoningCapability,
  resolveModelReasoningCapabilityWithCache,
  resolveThinkingControl,
  THINKING_MECHANISM_PROVIDERS,
  type ModelReasoningCapability,
} from "ai/agent/modelReasoningCapability";
import {
  getAvailableReasoningEfforts,
  REASONING_EFFORT_OPTIONS,
  type ReasoningEffort,
} from "ai/agent/createAgentSchema";
import { hasReasoningEffortSuffix } from "ai/agent/defaultReasoningEffort";

export type UseModelReasoningCapabilityArgs = {
  provider?: string | null;
  model?: string | null;
};

export type UseModelReasoningCapabilityResult = {
  loading: boolean;
  info: ModelReasoningCapability | null;
};

const QUERY_DEBOUNCE_MS = 350;

/**
 * 按 (provider, model) 解析真实推理强度能力。
 * 其他 provider 为本地同步解析（override 表 → provider 映射），立即返回。
 */
export function useModelReasoningCapability(
  args: UseModelReasoningCapabilityArgs,
): UseModelReasoningCapabilityResult {
  const { provider, model } = args;
  const p = (provider ?? "").toLowerCase();
  const trimmedModel = (model ?? "").trim();
  const isOpenRouter = p === "openrouter";

  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<{ provider: string; model: string; info: ModelReasoningCapability } | null>(null);
  const generationRef = useRef(0);

  useEffect(() => {
    if (!p || !trimmedModel) {
      setLoading(false);
      setResult(null);
      return;
    }

    const currentGen = ++generationRef.current;
    setLoading(true);

    const timer = setTimeout(
      () => {
        void (async () => {
          try {
            const res = await queryModelReasoningCapability(p, trimmedModel);
            if (currentGen === generationRef.current) {
              setResult({ provider: p, model: trimmedModel, info: res });
              setLoading(false);
            }
          } catch {
            if (currentGen === generationRef.current) {
              setResult(null);
              setLoading(false);
            }
          }
        })();
      },
      isOpenRouter ? QUERY_DEBOUNCE_MS : 0,
    );

    return () => {
      clearTimeout(timer);
    };
  }, [p, trimmedModel, isOpenRouter]);

  const info = result?.provider === p && result.model === trimmedModel
    ? result.info
    : trimmedModel && p ? resolveModelReasoningCapabilityWithCache(p, trimmedModel) : null;
  return { loading, info };
}

/** Use live capabilities only for the matching model, never a previous selection. */
export function useThinkingControl(args: { provider?: string | null; model?: string | null; customProviderUrl?: string | null }) {
  const { info } = useModelReasoningCapability(args);
  return resolveThinkingControl({ ...args, capability: info });
}

/** 推理强度下拉的统一解析结果（创建面板三处 + 高级设置共用） */
export type ReasoningEffortResolution =
  | { kind: "unsupported-model" } // 模型级真值：该模型不支持推理强度
  | { kind: "no-levels" } // 支持推理但无独立档位可调
  | { kind: "provider-unavailable" } // provider 走 Thinking 机制 / 不提供该设置
  | { kind: "options"; efforts: ReasoningEffort[] };

/**
 * 由 (loading, info, provider) 决定下拉该渲染什么。
 */
export function resolveReasoningEffortOptions(
  info: ModelReasoningCapability | null,
  loading: boolean,
  provider: string | null | undefined,
): ReasoningEffortResolution {
  if (!loading && info?.found) {
    if (!info.supportsReasoning) return { kind: "unsupported-model" };
    if (info.efforts.length === 0) return { kind: "no-levels" };
    return { kind: "options", efforts: info.efforts };
  }
  const efforts = getAvailableReasoningEfforts(provider);
  return efforts.length === 0
    ? { kind: "provider-unavailable" }
    : { kind: "options", efforts };
}

/** provider 级不可用时的说明文案（三处面板共用） */
export function getReasoningEffortProviderHint(
  provider: string | null | undefined,
): string {
  const p = (provider ?? "").toLowerCase();
  if (THINKING_MECHANISM_PROVIDERS.has(p) || p === "qwen") {
    return "此服务商使用 Thinking 机制，无需设置推理强度";
  }
  if (p === "cursor") {
    return "Cursor 推理强度由模型名称后缀决定（如 -high）";
  }
  return "此服务商不支持推理强度设置";
}

/**
 * 档位自动校准：模型级真值返回后，当前值不在真实支持列表时吸附到默认/首档。
 * 创建面板自定义来源与订阅来源共用。
 */
export function useReasoningEffortCalibration(
  info: ModelReasoningCapability | null,
  value: ReasoningEffort,
  setValue: (v: ReasoningEffort) => void,
): void {
  useEffect(() => {
    if (!info?.found || !info.supportsReasoning || info.efforts.length === 0) {
      return;
    }
    if (!info.efforts.includes(value)) {
      setValue(info.defaultEffort ?? info.efforts[0]!);
    }
  }, [info, value, setValue]);
}

export type CliModelOption = {
  value: string;
  label: string;
};

const CLI_REASONING_EFFORT_DEFAULTS: Partial<
  Record<string, readonly ReasoningEffort[]>
> = {
  agy: ["low", "medium", "high", "xhigh"],
  claude: ["low", "medium", "high", "max"],
  copilot: ["low", "medium", "high", "max"],
  qoder: ["low", "medium", "high"],
  opencode: ["low", "medium", "high"],
  grok: ["low", "medium", "high"],
  gemini: ["low", "medium", "high"],
};

const VALID_REASONING_EFFORT_SET = new Set<string>(REASONING_EFFORT_OPTIONS);

export type CliReasoningCapabilityResolution = {
  supported: boolean;
  levels: ReasoningEffort[];
  encodedInModel: boolean;
};

/**
 * Merge static base CLI model options with dynamically discovered ACP models,
 * always keeping the default empty option and preserving any existing saved model value.
 */
export function mergeCliModelOptions(
  baseModels: readonly CliModelOption[],
  discoveredModels?: readonly CliModelOption[] | null,
  currentModel?: string | null,
): CliModelOption[] {
  const trimmedCurrent = (currentModel ?? "").trim();
  const hasDiscovered = Boolean(discoveredModels && discoveredModels.length > 0);
  if (baseModels.length === 0 && !hasDiscovered && !trimmedCurrent) {
    return [];
  }

  const defaultOption =
    baseModels.find((opt) => opt.value === "") ?? { value: "", label: "默认" };
  const merged: CliModelOption[] = [defaultOption];
  const seen = new Set<string>([""]);

  for (const opt of baseModels) {
    if (!opt.value || seen.has(opt.value)) continue;
    seen.add(opt.value);
    merged.push(opt);
  }

  for (const opt of discoveredModels ?? []) {
    const value = opt.value?.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    merged.push({ value, label: opt.label?.trim() || value });
  }

  if (trimmedCurrent && !seen.has(trimmedCurrent)) {
    merged.push({ value: trimmedCurrent, label: trimmedCurrent });
  }

  return merged;
}

/**
 * Resolve available reasoning effort levels for a CLI provider, preferring live-discovered
 * ACP `thoughtLevels` and hiding/disabling the picker when `agy` selects a tier-suffixed model.
 */
export function resolveCliReasoningCapability(args: {
  provider?: string | null;
  model?: string | null;
  discoveredThoughtLevels?: readonly string[] | null;
  currentEffort?: string | null;
}): CliReasoningCapabilityResolution {
  const p = (args.provider ?? "").trim().toLowerCase();
  const defaults = CLI_REASONING_EFFORT_DEFAULTS[p];
  if (!defaults) {
    return { supported: false, levels: [], encodedInModel: false };
  }

  const discoveredValid: ReasoningEffort[] = [];
  const seen = new Set<string>();
  for (const raw of args.discoveredThoughtLevels ?? []) {
    const normalized = raw.trim().toLowerCase();
    if (!VALID_REASONING_EFFORT_SET.has(normalized) || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    discoveredValid.push(normalized as ReasoningEffort);
  }

  const levels: ReasoningEffort[] =
    discoveredValid.length > 0 ? discoveredValid : [...defaults];
  const current = (args.currentEffort ?? "").trim().toLowerCase();
  if (
    current &&
    VALID_REASONING_EFFORT_SET.has(current) &&
    !levels.includes(current as ReasoningEffort)
  ) {
    levels.push(current as ReasoningEffort);
  }

  return {
    supported: true,
    levels,
    encodedInModel: p === "agy" && hasReasoningEffortSuffix(args.model),
  };
}
