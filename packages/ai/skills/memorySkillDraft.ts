/**
 * Memory vNext → 「纯文本 Skill 草稿建议」（B3 Phase 3C / 3.4）。
 *
 * 三条硬约束（改之前先读 docs/plans/2026-12-12-unified-skill-package-b3.md）：
 * 1. **只建议，不落盘**：本模块是纯函数，0 存储写入、0 信任锁写入、0 网络。
 * 2. **纯文本**：产物只有 `SKILL.md`（markdown）。任何脚本路径 / 可执行扩展名
 *    一律 fail-closed 拒绝（`hasExecutableAssets` 恒 false），不生成
 *    `.trust-lock.json`，不生成 `kind: "script"` 文件。
 * 3. **必须人工确认**：产物带 `requiresHumanConfirmation: true` 与显式确认指引
 *    （`upsert_skill` / `POST /api/agent/skill-packages/put`，且
 *    `expectedBaseBundleHash: null` —— 同名包已存在时 fail-closed 报 conflict，
 *    绝不静默覆盖）。写盘只可能发生在调用方显式提交那一刻。
 *
 * 同源防污染：一次性派单/授权指令用 `isOneOffInstructionFacet`（与
 * `nativeCapture` 同一真源）、工作上下文用 `isWorkContextState`、历史/退役用
 * `retiredAt`、后台/自动化上下文用调用方传入的
 * `packages/server/handlers/agentRun/memoryCapturePolicy.ts`
 * (`shouldSkipAutoMemoryCapture`) 判定结果。任一命中即剔除，绝不进入草稿。
 */
import {
  buildSkillPackageManifest,
  detectHasExecutableAssets,
  validateSkillRelativePath,
  validateSkillSlug,
  type SkillPackageStoredFile,
} from "ai/skills/skillPackageManifest";
import { createHash } from "node:crypto";
import { SKILL_PACKAGE_API_PATHS } from "shared/contracts/skillPackageApi";
import { isOneOffInstructionFacet } from "ai/memory/vnext/nativeCapture";
import { isWorkContextState } from "ai/memory/vnext/workContext";
import type { MemoryStateVNext } from "ai/memory/vnext/types";

/** 参与提炼的 facet：稳定偏好类 + 可复用流程类。 */
const DRAFT_SOURCE_FACETS = new Set([
  "preference",
  "style",
  "response_style_preference",
  "explicit-memory",
  "procedural",
  "procedure",
]);

/** 至少多少条合格记忆才值得提一份技能草稿（1 条偏好不足以成为流程）。 */
export const MEMORY_SKILL_DRAFT_MIN_SOURCES = 2;
/** 最多吸收多少条记忆（避免草稿无限膨胀）。 */
export const MEMORY_SKILL_DRAFT_MAX_SOURCES = 12;
/** 每条偏好行长度上限（单行，防多行指令块注入）。 */
export const MEMORY_SKILL_DRAFT_LINE_MAX_CHARS = 120;
/** 草稿正文总长度上限。 */
export const MEMORY_SKILL_DRAFT_BODY_MAX_CHARS = 4000;

const DRAFT_FILE_PATH = "SKILL.md";

export interface MemorySkillDraftFile {
  path: string;
  content: string;
}

/**
 * 人工确认指引。字段刻意保持「数据」而不是「指令」：调用方（人或 UI）读它决定
 * 是否提交，模型无法靠它获得写权限。
 */
export interface MemorySkillDraftConfirmation {
  tool: "upsert_skill";
  httpMethod: "POST";
  /** 人工确认落盘口（与 CLI/Web 共用同一路径真源）。 */
  httpPath: string;
  /** 无本地基线：同名包已存在即 conflict，绝不静默覆盖。 */
  expectedBaseBundleHash: null;
  requiresHumanConfirmation: true;
}

export interface MemorySkillDraft {
  slug: string;
  name: string;
  description: string;
  version: string;
  files: MemorySkillDraftFile[];
  /** 由 `buildSkillPackageManifest` 预校验后计算的确定性 hash。 */
  bundleHash: string;
  /** 恒为 false：草稿只含纯文本，含脚本会在生成阶段就被拒绝。 */
  hasExecutableAssets: false;
  /** 来源记忆 id（升序，去重）。 */
  sourceMemoryIds: string[];
  requiresHumanConfirmation: true;
  confirmation: MemorySkillDraftConfirmation;
  /** 逐条来源投影，供人工审阅时核对「这条偏好来自哪里」。 */
  sourceLines: Array<{ memoryId: string; line: string }>;
}

export type MemorySkillDraftRefusalReason =
  | "capture_context_not_allowed"
  | "insufficient_evidence"
  | "unsafe_asset";

export type MemorySkillDraftResult =
  | { status: "draft"; draft: MemorySkillDraft }
  | { status: "refused"; reason: MemorySkillDraftRefusalReason; detail?: string };

export interface BuildMemorySkillDraftInput {
  states: ReadonlyArray<MemoryStateVNext>;
  /** 可选 principalId（`user:<encoded>`）；给出时丢弃 owner 不匹配的 State。 */
  principalId?: string | null;
  /**
   * 上下文防污染判定（调用方用 `shouldSkipAutoMemoryCapture` 计算）。
   * `true` 表示这是后台/自动化/派单上下文 —— 直接拒绝出草稿。
   * 缺省视为允许：纯函数保持无 IO，不替调用方猜宿主上下文。
   */
  captureContextBlocked?: boolean;
  minSources?: number;
  maxSources?: number;
}

const compareStrings = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const updatedAtOf = (state: MemoryStateVNext): number => {
  const parsed = typeof state.updatedAt === "string" ? Date.parse(state.updatedAt) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
};

/** 单行化：多行文本被压成一行，绝不把段落/指令块搬进草稿。 */
const toSingleLine = (raw: string): string =>
  Array.from(raw.replace(/[\r\n\t]+/g, " "))
    .filter((char) => char >= " " && char !== "\u007f")
    .join("")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, MEMORY_SKILL_DRAFT_LINE_MAX_CHARS)
    .trim();

const isEligibleSource = (
  state: MemoryStateVNext,
  principalId: string | null | undefined,
): boolean => {
  if (!state || typeof state !== "object") return false;
  if (typeof state.retiredAt === "string" && state.retiredAt.length > 0) return false;
  const facet = typeof state.facet === "string" ? state.facet.trim().toLowerCase() : "";
  if (isWorkContextState(state)) return false;
  if (isOneOffInstructionFacet(facet)) return false;
  if (!DRAFT_SOURCE_FACETS.has(facet)) return false;
  if (principalId && typeof state.ownerId === "string" && state.ownerId && state.ownerId !== principalId) {
    return false;
  }
  return typeof state.text === "string" && state.text.trim().length > 0;
};

/** 拒绝任何脚本/可执行路径：草稿永远不可能携带可执行资产。 */
const unsafeAssetPath = (path: string): boolean =>
  !validateSkillRelativePath(path) ||
  path.toLowerCase().startsWith("scripts/") ||
  detectHasExecutableAssets([{ path }]);

const draftSlugFor = (memoryIds: ReadonlyArray<string>): string => {
  const digest = createHash("sha256")
    .update(JSON.stringify([...memoryIds]))
    .digest("hex")
    .slice(0, 10);
  return `memory-skill-${digest}`;
};

const renderSkillMarkdown = (input: {
  name: string;
  description: string;
  lines: ReadonlyArray<string>;
}): string =>
  [
    "---",
    `name: ${input.name}`,
    `description: ${input.description}`,
    "---",
    "",
    `# ${input.name}`,
    "",
    "> 本文件由 Nolo Memory 提炼为**纯文本草稿**，未经人工确认不会写入存储。",
    "",
    "## 稳定偏好与流程",
    "",
    ...input.lines.map((line) => `- ${line}`),
    "",
  ].join("\n");

const descriptionFor = (count: number): string =>
  `由 ${count} 条稳定偏好/流程记忆提炼的只读 Skill 草稿；需人工确认后写入。`;

/**
 * 把稳定偏好/流程记忆合成为一份纯文本 Skill 草稿建议。
 *
 * 纯函数：不读时钟、不写库、不生成随机值。同样的输入 → 逐字节相同的草稿与
 * `bundleHash`（slug 由来源 id 集合哈希决定）。
 */
export const buildMemorySkillDraft = (
  input: BuildMemorySkillDraftInput,
): MemorySkillDraftResult => {
  if (input.captureContextBlocked === true) {
    return { status: "refused", reason: "capture_context_not_allowed" };
  }
  const minSources = Math.max(1, input.minSources ?? MEMORY_SKILL_DRAFT_MIN_SOURCES);
  const maxSources = Math.max(minSources, input.maxSources ?? MEMORY_SKILL_DRAFT_MAX_SOURCES);

  const candidates = [...(input.states ?? [])]
    .filter((state) => isEligibleSource(state, input.principalId))
    .sort(
      (a, b) =>
        updatedAtOf(b) - updatedAtOf(a) || compareStrings(String(a.id), String(b.id)),
    )
    .slice(0, maxSources);

  const seenLines = new Set<string>();
  const picked: Array<{ memoryId: string; line: string }> = [];
  let bodyChars = 0;
  for (const state of candidates) {
    const line = toSingleLine(state.text);
    if (!line) continue;
    const normalized = line.toLowerCase();
    if (seenLines.has(normalized)) continue;
    if (bodyChars + line.length > MEMORY_SKILL_DRAFT_BODY_MAX_CHARS) break;
    seenLines.add(normalized);
    bodyChars += line.length;
    picked.push({ memoryId: state.id, line });
  }

  if (picked.length < minSources) {
    return {
      status: "refused",
      reason: "insufficient_evidence",
      detail: `${picked.length}/${minSources}`,
    };
  }

  const sourceMemoryIds = [...new Set(picked.map((entry) => entry.memoryId))].sort(compareStrings);
  const slug = draftSlugFor(sourceMemoryIds);
  if (!validateSkillSlug(slug)) {
    return { status: "refused", reason: "unsafe_asset", detail: "invalid_slug" };
  }

  const description = descriptionFor(picked.length);
  const name = slug;
  const files: MemorySkillDraftFile[] = [
    {
      path: DRAFT_FILE_PATH,
      content: renderSkillMarkdown({
        name,
        description,
        lines: picked.map((entry) => entry.line),
      }),
    },
  ];

  // fail-closed：路径不合法或含可执行资产时拒绝生成，而不是"先造出来再校验"。
  for (const file of files) {
    if (unsafeAssetPath(file.path)) {
      return { status: "refused", reason: "unsafe_asset", detail: file.path };
    }
  }

  let built: ReturnType<typeof buildSkillPackageManifest>;
  try {
    built = buildSkillPackageManifest({ slug, name, description, files });
  } catch (error) {
    // 校验失败（超长/非法描述等）属于「提不出可用草稿」，不是可写入的候选。
    return {
      status: "refused",
      reason: "unsafe_asset",
      detail: error instanceof Error ? error.message : String(error),
    };
  }
  const entry = built.files.find((file: SkillPackageStoredFile) => file.path === DRAFT_FILE_PATH);
  if (!entry || entry.encoding !== "utf8" || built.manifest.hasExecutableAssets) {
    return { status: "refused", reason: "unsafe_asset", detail: "manifest_not_text_only" };
  }

  return {
    status: "draft",
    draft: {
      slug,
      name,
      description,
      version: built.manifest.version,
      files,
      bundleHash: built.manifest.bundleHash,
      hasExecutableAssets: false,
      sourceMemoryIds,
      requiresHumanConfirmation: true,
      confirmation: {
        tool: "upsert_skill",
        httpMethod: "POST",
        httpPath: SKILL_PACKAGE_API_PATHS.put,
        expectedBaseBundleHash: null,
        requiresHumanConfirmation: true,
      },
      sourceLines: picked,
    },
  };
};
