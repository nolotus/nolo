import type { ReasoningEffort } from "./createAgentSchema";
import { REASONING_EFFORT_OPTIONS } from "./createAgentSchema";
import { REASONING_EFFORT_SUFFIXES } from "./candidateSpeedContext";
import { resolveModelReasoningCapability } from "./modelReasoningCapability";

// API quality, cost and latency comparisons, 2026-11-15: https://artificialanalysis.ai/models
// These are deliberately explicit IDs: model-name effort suffixes are not parameters.
const defaults: Record<string, "medium" | "high"> = {
  "gpt-6.3-astra": "high",
  "gpt-6.2-sol": "medium", "gpt-6.2-astra": "high",
  "gpt-6.1-sol": "medium", "gpt-6.1-terra": "medium",
  "gpt-6-luna": "medium", "gpt-6-astra": "high",
  "claude-opus-5-5": "medium", "claude-sonnet-5-5": "high",
  "deepseek-flash": "high", "deepseek-v4-flash": "high", "deepseek-v4.1-flash": "high",
};
const deepseekChannels = new Set(["opendesign", "ollama-cloud", "lithosai"]);
const providers = new Set(["nolo", "openai", "openrouter", "anthropic", "deepseek", "commandcode", "opencode-go", "stepfun"]);

export function resolveDefaultReasoningEffort<T extends ReasoningEffort>(input: {
  provider?: string | null; model?: string | null; fallback: T;
}): T | "medium" | "high" {
  const provider = (input.provider ?? "").toLowerCase();
  const model = (input.model ?? "").toLowerCase().split("/").pop() ?? "";
  const isDeepseekFlash = ["deepseek-flash", "deepseek-v4-flash", "deepseek-v4.1-flash"].includes(model);
  const effort = providers.has(provider) || (deepseekChannels.has(provider) && isDeepseekFlash) ? defaults[model] : undefined;
  if (!effort) return input.fallback;
  // Native and hosted Claude adapters send output_config.effort.
  if (provider === "nolo" && model.startsWith("claude-") && input.model?.startsWith("anthropic/")) return effort;
  // Native Claude adaptive thinking sends output_config.effort.
  if (provider === "anthropic" && model.startsWith("claude-")) return effort;
  return resolveModelReasoningCapability(provider, input.model).efforts.includes(effort)
    ? effort : input.fallback;
}

/**
 * 只采信**已确认**的推理能力：模型级 override、provider 级映射（`provider-map`、
 * 未登记 provider 用的乐观默认（low/medium/high），拿它加 `--reasoning-effort`
 * 就是「给不支持推理档的通道硬塞参数」。所以 fallback 与空谱系一律不采信。
 */
function confirmedReasoningEfforts(
  provider: string | null | undefined,
  model: string | null | undefined,
): ReasoningEffort[] | undefined {
  const capability = resolveModelReasoningCapability(provider, model);
  if (capability.source === "provider-fallback") return undefined;
  if (capability.efforts.length === 0) return undefined;
  return capability.efforts;
}

/** 派发难度 → 目标推理档（优先项在前，逐项按模型能力钳制）。 */export type DispatchReasoningDifficulty = "easy" | "normal" | "complex" | "extreme";

const DISPATCH_EFFORT_PREFERENCES: Record<
  DispatchReasoningDifficulty,
  readonly ReasoningEffort[]
> = {
  easy: ["low", "minimal", "medium"],
  normal: ["medium", "low", "high"],
  complex: ["high", "medium"],
  extreme: ["xhigh", "max", "high"],
};

const DISPATCH_DIFFICULTIES = new Set<string>(["easy", "normal", "complex", "extreme"]);

function normalizeDifficulty(
  difficulty: DispatchReasoningDifficulty | string | null | undefined,
): DispatchReasoningDifficulty {
  const normalized = (difficulty ?? "").trim().toLowerCase();
  // 未知/缺失难度按 normal 处理：这是「不改变用户既有观感」的中位档，
  // 不会把简单任务硬拉高推理成本，也不会把复杂任务降档。
  return DISPATCH_DIFFICULTIES.has(normalized)
    ? (normalized as DispatchReasoningDifficulty)
    : "normal";
}

function asValidAgentEffort(
  raw: string | null | undefined,
): ReasoningEffort | undefined {
  const normalized = (raw ?? "").trim().toLowerCase();
  return (REASONING_EFFORT_OPTIONS as readonly string[]).includes(normalized)
    ? (normalized as ReasoningEffort)
    : undefined;
}

/**
 * 模型名是否自带推理档后缀（`-low` / `-medium` / `-high` / `-xhigh` / `-minimal`）。
 * 后缀是模型身份的一部分，不是可覆盖参数：这类模型已经由名字固定档位，
 * 再追加一个 `reasoning_effort` 只会制造两处互相矛盾的真值。
 */
export function hasReasoningEffortSuffix(model: string | null | undefined): boolean {
  const normalized = (model ?? "").trim().toLowerCase().split("/").pop() ?? "";
  return REASONING_EFFORT_SUFFIXES.some((suffix) => normalized.endsWith(`-${suffix}`));
}

/**
 * 本次派发的推理档（单一真值：显式指定、agent 固定档、难度联动三者的优先级都在这）。
 *
 * 判定顺序（命中即返回）：
 * 1. 模型名自带档位后缀 → `undefined`（永不追加参数，优先级高于显式值）；
 * 2. 显式 `explicitReasoningEffort` 在已确认谱系内 → 用它（覆盖 agent 固定档）；
 * 3. agent 配置里已有有效 `reasoning_effort`（显式固定）→ `undefined`，不越权覆盖；
 * 4. 按 `difficulty` 的偏好档在已确认谱系内取第一个命中。
 * 其余情况一律返回 `undefined`（= 不追加 `--reasoning-effort`，沿用 agent 记录里的
 * 既有生效值）：
 * - provider/model 未确认，或该 provider 只有 provider-fallback 的乐观默认谱系；
 * - 模型不走 reasoning_effort（`efforts` 为空，如 Anthropic/Google thinking 机制）。
 */
/** 本次 run 档位的来源：显式传参（startAgentRun 的 reasoningEffort）或难度联动推断。 */
export type ReasoningEffortOverrideOrigin = "explicit" | "difficulty";

/**
 * 本次派发的档位是否来自**显式传参**。
 *
 * `resolveDispatchReasoningEffort` 已保证显式值优先：有效且落在已确认谱系内就直接返回
 * 它，而非法/越界时**不回落**到难度档（直接 `undefined`）。所以「返回值 === 归一化后的
 * 显式值」就等价于「这一档来自显式传参」，不需要第二套优先级判断。
 *
 * 这个来源位必须随 argv 传给子进程：子进程只看得到值，看不出它是谁决定的，
 * 而「是否允许覆盖 agent 记录里的固定档」正取决于来源。
 */
export function didResolveFromExplicitEffort(input: {
  resolved: ReasoningEffort | undefined;
  explicitReasoningEffort?: string | null;
}): boolean {
  const explicit = asValidAgentEffort(input.explicitReasoningEffort);
  return Boolean(explicit && input.resolved === explicit);
}

export function resolveDispatchReasoningEffort(input: {
  difficulty?: DispatchReasoningDifficulty | string;
  provider?: string | null;
  model?: string | null;
  agentReasoningEffort?: string | null;
  /**
   * 派发方显式指定的档位（startAgentRun 的 `reasoningEffort` 参数）。
   * 优先级最高：显式意图 > agent 记录里的固定档位 > 难度自动联动。
   * 但「模型名自带档位后缀」与「provider 未登记/谱系不含该档」两条闸门对它同样生效
   * （见下方逐条判定），所以它不能越过 fail-closed 去给不支持该档的通道塞参数。
   */
  explicitReasoningEffort?: string | null;
}): ReasoningEffort | undefined {
  // 模型名自带档位后缀 → 永远不传（对显式值的优先级也一样）：
  // 这类模型已由名字固定档位，再追加一个 effort 就是两处互相矛盾的真值；
  // agy 更会因此硬报错（invalid model selection），见 createAgentSchema 的 agy 注释。
  if (hasReasoningEffortSuffix(input.model)) return undefined;
  // 未能确认 provider 或 model 时，`resolveModelReasoningCapability` 给出的只是
  // provider-fallback 的乐观默认谱系（low/medium/high），不是**已确认能力**。
  // 拿它去加参数正是「给不支持 reasoning_effort 的模型硬塞参数」的成因，所以
  // 这里 fail-closed：确认不了就不采信。
  if (!(input.provider ?? "").trim() || !(input.model ?? "").trim()) return undefined;
  const efforts = confirmedReasoningEfforts(input.provider, input.model);
  if (!efforts) return undefined;
  // 1) 显式档位：只在已确认谱系内兑现；谱系不含该值时不臆造「最近档」。
  //    档位映射不发生在这一层：CLI argv 侧由 cliExecutor.mapAgyEffort 兑现
  //    （agy 没有 ultra → 落 max），API 请求体侧由 reasoningModels.clampReasoningEffort
  //    按已确认能力表钳到最近受支持档。两处各自兑现自己那条传输，见
  //    createAgentSchema 的 agy 注释。
  const explicit = asValidAgentEffort(input.explicitReasoningEffort);
  if (explicit) return efforts.includes(explicit) ? explicit : undefined;
  // 2) agent 记录里已有有效 `reasoning_effort`（显式固定）→ 尊重，不越权覆盖。
  if (asValidAgentEffort(input.agentReasoningEffort)) return undefined;
  // 3) 按难度自动联动。
  const preferences = DISPATCH_EFFORT_PREFERENCES[normalizeDifficulty(input.difficulty)];
  return preferences.find((effort) => efforts.includes(effort));
}

/**
 * 子进程侧双保险：本次 run 收到的 `--reasoning-effort` 是否应该真的覆盖已加载配置。
 *
 * 派发方只在「记录没有显式档位 + 模型支持该档位」时才追加该参数，但派发与子进程
 * 启动之间配置可能已变（用户改了档位、换了模型）。所以真正生效前再核对一次：
 * - 记录里已有有效 `reasoning_effort`（用户显式固定）→ **只有 `origin === "explicit"`
 *   才覆盖**；难度联动值（`origin` 缺省 = "difficulty"）仍然不越权覆盖用户固定档；
 * - 模型名自带档位后缀 → 不覆盖（两种来源一样）；
 * - provider / model 未知 → 不覆盖（确认不了能力就不动）；
 * - 该 provider+model 的能力未经确认（未登记 provider 的 fallback 谱系）或不含该档位
 *   → 不覆盖（不盲目硬覆盖）。
 *
 * `origin` 由派发侧带下来（argv 的 `--reasoning-effort-explicit` 标记 → 运行时选项），
 * 因为「这一档来自显式传参还是难度推断」无法从值本身看出来。
 *
 * 返回 `undefined` 表示「本次不覆盖」，调用方应原样使用记录里的值。
 */
export function resolveEffectiveReasoningEffortOverride(input: {
  override?: ReasoningEffort | null;
  provider?: string | null;
  model?: string | null;
  recordReasoningEffort?: string | null;
  /** 档位来源；缺省按 "difficulty"（旧语义）处理。 */
  origin?: ReasoningEffortOverrideOrigin;
}): ReasoningEffort | undefined {
  const override = asValidAgentEffort(input.override);
  if (!override) return undefined;
  if (input.origin !== "explicit" && asValidAgentEffort(input.recordReasoningEffort)) return undefined;
  if (hasReasoningEffortSuffix(input.model)) return undefined;
  if (!(input.provider ?? "").trim() || !(input.model ?? "").trim()) return undefined;
  const efforts = confirmedReasoningEfforts(input.provider, input.model);
  return efforts?.includes(override) ? override : undefined;
}

/**
 * 内存里给本次 run 的配置覆盖推理档（不落盘、不改传入对象）。
 *
 * rawRecord 一并覆盖：部分下游从 rawRecord 重新读档位，只改顶层会让它们看到旧值。
 * 没有覆盖值（`undefined`）时原样返回，调用方可据此判断「本次没有覆盖」。
 */
export function withReasoningEffortOverride<
  T extends { reasoning_effort?: string; rawRecord?: Record<string, unknown> },
>(config: T, effort: ReasoningEffort | null | undefined): T {
  if (!effort) return config;
  return {
    ...config,
    reasoning_effort: effort,
    ...(config.rawRecord
      ? { rawRecord: { ...config.rawRecord, reasoning_effort: effort } }
      : {}),
  };
}
