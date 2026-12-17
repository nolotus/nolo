/**
 * Memory vNext → Skill 的**单向轻量参数注入**（B3 Phase 3C / 3.3）。
 *
 * 正交边界（硬约束，改这里之前先读 docs/plans/2026-12-12-unified-skill-package-b3.md）：
 * - 只读：从 Memory 读取**有界偏好参数**，绝不写 Memory。
 * - 只注入参数：不注入指令正文、不拼进 system prompt 前缀、不改 `SKILL.md`、
 *   不改 `bundleHash`。注入点只有 `loadSkill` 返回载荷里的 `memoryParams` 字段，
 *   调用方是否使用由它自己决定（模型侧看到的是结构化键值，不是可执行指令）。
 * - 绝不提供 `Skill → Memory` 通道：本模块没有写入函数，也不接受待写内容。
 * - 过滤真源复用：一次性派单/授权指令 facet 复用
 *   `ai/memory/vnext/nativeCapture` 的 `isOneOffInstructionFacet`，
 *   `work-context` 复用 `ai/memory/vnext/workContext` 的 `isWorkContextState`，
 *   上下文级跳过复用 `packages/server/handlers/agentRun/memoryCapturePolicy.ts`
 *   的 `shouldSkipAutoMemoryCapture`（由服务端调用方先判定后传入）。
 *
 * 纯函数、无 IO、无时间戳、无随机量：同样的输入必须产出逐字节相同的输出，
 * 否则会破坏 KV Context-Cache 前缀与快照可比性。
 */
import { isOneOffInstructionFacet } from "ai/memory/vnext/nativeCapture";
import { isWorkContextState } from "ai/memory/vnext/workContext";
import type { MemoryStateVNext } from "ai/memory/vnext/types";

/**
 * 允许注入的参数键白名单。
 *
 * 只有这里列出的键会出现在 `loadSkill` 载荷里——模型无法通过写记忆制造新键，
 * 从而无法把任意字段塞进技能上下文（键名本身就是注入面）。
 */
export const MEMORY_SKILL_PARAM_KEYS = [
  "language",
  "outputFormat",
  "stylePreset",
  "tone",
] as const;

export type MemorySkillParamKey = (typeof MEMORY_SKILL_PARAM_KEYS)[number];

/** 单值长度上限：偏好参数是短标签，不是段落。超长一律截断后再判。 */
export const MEMORY_SKILL_PARAM_VALUE_MAX_CHARS = 40;
/** 键数上限（白名单本身只有 4 个键，这里是防御性上限）。 */
export const MEMORY_SKILL_PARAM_MAX_KEYS = 6;

const PARAM_KEY_SET = new Set<string>(MEMORY_SKILL_PARAM_KEYS);

/** 被视为「稳定个人偏好」的 facet；其余（工作上下文/一次性指令/主题事实）一律不取。 */
const PREFERENCE_FACETS = new Set(["preference", "style", "response_style_preference"]);

/**
 * 固定词表：把自然语言偏好投影成确定的短标签。
 *
 * 为什么不用模型：注入必须可复现、可审计、零延迟；一次 LLM 调用就会让
 * `loadSkill` 的输出不确定，等于放弃缓存前缀与可比较性。
 */
const LANGUAGE_LEXICON: ReadonlyArray<readonly [RegExp, string]> = [
  [/中文回答|用中文|讲中文|\bchinese\b|汉语/i, "zh-CN"],
  [/英文回答|用英文|讲英文|\benglish\b/i, "en"],
  [/日本語|日语|日文|\bjapanese\b/i, "ja"],
  [/한국어|韩语|韩文|\bkorean\b/i, "ko"],
];

const STYLE_LEXICON: ReadonlyArray<readonly [RegExp, string]> = [
  [/简洁|简短|精简|\bconcise\b|\bbrief\b/i, "concise"],
  [/详细|详尽|\bdetailed\b|\bverbose\b/i, "detailed"],
  [/正式|\bformal\b/i, "formal"],
  [/口语|随意|\bcasual\b/i, "casual"],
];

const OUTPUT_FORMAT_LEXICON: ReadonlyArray<readonly [RegExp, string]> = [
  [/表格|\btable\b/i, "table"],
  [/要点|列表|\bbullet/i, "bullets"],
  [/代码块|\bcode block\b/i, "code-block"],
];

const TONE_LEXICON: ReadonlyArray<readonly [RegExp, string]> = [
  [/幽默|\bhumor/i, "humorous"],
  [/严肃|\bserious\b/i, "serious"],
  [/友好|\bfriendly\b/i, "friendly"],
];

const LEXICONS: ReadonlyArray<readonly [MemorySkillParamKey, ReadonlyArray<readonly [RegExp, string]>]> = [
  ["language", LANGUAGE_LEXICON],
  ["stylePreset", STYLE_LEXICON],
  ["outputFormat", OUTPUT_FORMAT_LEXICON],
  ["tone", TONE_LEXICON],
];

export interface MemorySkillParamSource {
  key: string;
  memoryId: string;
}

export interface MemorySkillParams {
  /** 已按参数名稳定字典序排列；无匹配时为空对象（字段仍存在，供缓存比对）。 */
  params: Record<string, string>;
  /** 与 `params` 同序的来源审计（哪条记忆贡献了这个参数）。 */
  sources: MemorySkillParamSource[];
}

export const emptyMemorySkillParams = (): MemorySkillParams => ({ params: {}, sources: [] });

export interface ExtractMemorySkillParamsInput {
  /** 已由调用方按 owner 收窄的 Memory vNext State 列表。 */
  states: ReadonlyArray<MemoryStateVNext>;
  /** 可选的 principalId（形如 `user:<encoded>`）；给出时丢弃不匹配的 State。 */
  principalId?: string | null;
  /**
   * Skill 显式声明的参数槽位。给出时与之求交（仍受全局白名单约束）——
   * 技能声明的槽位不能扩大注入面，只能收窄。
   */
  declaredParamKeys?: ReadonlyArray<string> | null;
}

const compareStrings = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** 单行化 + 控制字符剥离 + 长度截断；多行载荷被压成一行而不是原样注入。 */
const sanitizeParamValue = (raw: string): string =>
  Array.from(raw.replace(/[\r\n\t]+/g, " "))
    .filter((char) => char >= " " && char !== "\u007f")
    .join("")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, MEMORY_SKILL_PARAM_VALUE_MAX_CHARS);

const allowedKeys = (declared: ReadonlyArray<string> | null | undefined): Set<string> => {
  if (!declared || declared.length === 0) return PARAM_KEY_SET;
  const narrowed = new Set<string>();
  for (const key of declared) {
    const trimmed = typeof key === "string" ? key.trim() : "";
    if (PARAM_KEY_SET.has(trimmed)) narrowed.add(trimmed);
  }
  return narrowed;
};

/** 结构化来源：State.value 自带 `{ <key|param|name>: …, value: … }` 时优先采信。 */
const readStructuredParam = (
  value: unknown,
  allowed: ReadonlySet<string>,
): { key: string; value: string } | null => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const rawKey = [record.param, record.key, record.name].find(
    (candidate): candidate is string => typeof candidate === "string" && candidate.trim().length > 0,
  );
  if (!rawKey) return null;
  const key = rawKey.trim();
  if (!allowed.has(key)) return null;
  const rawValue = record.value;
  if (typeof rawValue !== "string" && typeof rawValue !== "number" && typeof rawValue !== "boolean") {
    return null;
  }
  // 结构化值一旦含换行就视为注入载荷，直接丢弃（不截断成半句）。
  if (typeof rawValue === "string" && /[\r\n]/.test(rawValue)) return null;
  const sanitized = sanitizeParamValue(String(rawValue));
  return sanitized ? { key, value: sanitized } : null;
};

const readLexiconParams = (
  text: string,
  allowed: ReadonlySet<string>,
): Array<{ key: string; value: string }> => {
  const hits: Array<{ key: string; value: string }> = [];
  for (const [key, lexicon] of LEXICONS) {
    if (!allowed.has(key)) continue;
    const hit = lexicon.find(([pattern]) => pattern.test(text));
    if (!hit) continue;
    const value = sanitizeParamValue(hit[1]);
    if (value) hits.push({ key, value });
  }
  return hits;
};

const isEligibleState = (
  state: MemoryStateVNext,
  principalId: string | null | undefined,
): boolean => {
  if (!state || typeof state !== "object") return false;
  // 历史/被取代的 State 不再是「当前偏好」。
  if (typeof state.retiredAt === "string" && state.retiredAt.length > 0) return false;
  const facet = typeof state.facet === "string" ? state.facet.trim().toLowerCase() : "";
  if (!PREFERENCE_FACETS.has(facet)) return false;
  // 同源防污染：一次性派单/授权指令永不产生参数。
  if (isOneOffInstructionFacet(facet)) return false;
  if (isWorkContextState(state)) return false;
  if (principalId && typeof state.ownerId === "string" && state.ownerId && state.ownerId !== principalId) {
    return false;
  }
  return true;
};

const updatedAtOf = (state: MemoryStateVNext): number => {
  const parsed = typeof state.updatedAt === "string" ? Date.parse(state.updatedAt) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
};

/**
 * 从当前用户稳定偏好记忆里提取有界参数。
 *
 * 确定性保证：
 * - 候选排序 = `updatedAt` 降序（同时间戳按 `id` 字典序升序），首个命中即胜出；
 * - 输出键按参数名字典序升序排列；
 * - 不读时钟、不生成 id、不依赖 Map 迭代顺序以外的任何隐含顺序。
 */
export const extractMemorySkillParams = (
  input: ExtractMemorySkillParamsInput,
): MemorySkillParams => {
  const allowed = allowedKeys(input.declaredParamKeys);
  if (allowed.size === 0) return emptyMemorySkillParams();

  const candidates = [...(input.states ?? [])]
    .filter((state) => isEligibleState(state, input.principalId))
    .sort((a, b) => updatedAtOf(b) - updatedAtOf(a) || compareStrings(a.id, b.id));

  // 首见即胜出：候选已按「最新优先」排序，后面的同键命中视为被更新表达覆盖。
  const picked = new Map<string, { value: string; memoryId: string }>();
  for (const state of candidates) {
    if (picked.size >= MEMORY_SKILL_PARAM_MAX_KEYS) break;
    const structured = readStructuredParam(state.value, allowed);
    const bindings = structured
      ? [structured]
      : readLexiconParams(typeof state.text === "string" ? state.text : "", allowed);
    for (const binding of bindings) {
      if (picked.has(binding.key)) continue;
      picked.set(binding.key, { value: binding.value, memoryId: state.id });
      if (picked.size >= MEMORY_SKILL_PARAM_MAX_KEYS) break;
    }
  }

  if (picked.size === 0) return emptyMemorySkillParams();

  const keys = [...picked.keys()].sort(compareStrings);
  const params: Record<string, string> = {};
  for (const key of keys) params[key] = picked.get(key)!.value;
  return {
    params,
    sources: keys.map((key) => ({ key, memoryId: picked.get(key)!.memoryId })),
  };
};
