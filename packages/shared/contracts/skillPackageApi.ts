/**
 * Shared Valibot API procedure contracts for 一等 Skill Package（B3 Phase 2A）。
 *
 * 为什么需要这三条契约：Phase 1 只落地了存储 / 物化 / 信任锁，没有对外 HTTP 面
 * （`/api/agent/skill-layer` 只回 `SKILL.md` 正文 + 文件元信息，不含脚本内容）。
 * `nolo skill list|pull|push` 需要"列出 / 取全文 / 写入"，因此在这里声明唯一的
 * 路径真源与线格式，CLI 与服务端共用同一份，避免两端各写一套字段名。
 *
 * 安全要点（C3）：
 * - 上传包里的 `expectedBundleHash` 只是**客户端声明**；服务端一律用
 *   `buildSkillPackageManifest` 从文件内容重算 manifest 与 `bundleHash`，
 *   不一致即拒绝（不允许客户端指定 hash 绕过内容校验）。
 * - `toolNames` / `recommendedTools` 只是声明，不授予任何工具。
 * - 这里不传任何信任信息：`.trust-lock.json` 只属于本机，永不进入云端契约。
 */
import * as v from "valibot";
import { defineApiContract } from "./apiContract";

export const SKILL_PACKAGE_API_PATHS = Object.freeze({
  list: "/api/agent/skill-packages/list",
  get: "/api/agent/skill-packages/get",
  put: "/api/agent/skill-packages/put",
  /**
   * B3 Phase 3C / 3.4：从稳定偏好/流程记忆提炼**只读**纯文本 Skill 草稿建议。
   * 该端点 0 存储写入，人工确认后仍走 `put`。
   */
  draft: "/api/agent/skill-packages/draft",
} as const);

/** 与 `ai/skills/skillPackageManifest.ts` 的 `SLUG_RE` 同源。 */
export const SkillPackageSlugSchema = v.pipe(
  v.string(),
  v.regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "slug must match /^[a-z0-9][a-z0-9-]{0,63}$/"),
);

export const SkillPackageBundleHashSchema = v.pipe(
  v.string(),
  v.regex(/^[0-9a-f]{64}$/, "bundleHash must be 64 lowercase hex chars"),
);

export const SkillPackageFileKindSchema = v.picklist([
  "doc",
  "script",
  "reference",
  "asset",
]);

export const SkillPackageTriggerModeSchema = v.picklist([
  "required",
  "recommended",
  "explicit",
]);

const optionalStringArray = v.optional(v.array(v.string()));

export const SkillCompatibilitySchema = v.object({
  os: v.optional(v.array(v.picklist(["linux", "darwin", "win32"]))),
  hosts: optionalStringArray,
  requires: v.optional(v.object({ bin: optionalStringArray })),
});

export const SkillPackageFileEntrySchema = v.object({
  path: v.string(),
  sha256: v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/)),
  size: v.pipe(v.number(), v.minValue(0)),
  kind: SkillPackageFileKindSchema,
});

export const SkillPackageStoredFileSchema = v.object({
  path: v.string(),
  sha256: v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/)),
  size: v.pipe(v.number(), v.minValue(0)),
  kind: SkillPackageFileKindSchema,
  encoding: v.picklist(["utf8", "base64"]),
  content: v.string(),
});

export const SkillPackageManifestSchema = v.object({
  schemaVersion: v.literal("1"),
  slug: SkillPackageSlugSchema,
  name: v.string(),
  description: v.string(),
  version: v.string(),
  triggerMode: v.optional(SkillPackageTriggerModeSchema),
  recommendedTools: optionalStringArray,
  requiredSkills: optionalStringArray,
  recommendedSkills: optionalStringArray,
  compatibility: v.optional(SkillCompatibilitySchema),
  files: v.array(SkillPackageFileEntrySchema),
  bundleHash: SkillPackageBundleHashSchema,
  hasExecutableAssets: v.boolean(),
  source: v.optional(
    v.object({ url: v.optional(v.string()), etag: v.optional(v.string()) }),
  ),
});

/** list / put 的轻量投影（不含文件内容，帮助与 JSON 输出都用它）。 */
export const SkillPackageSummarySchema = v.object({
  slug: SkillPackageSlugSchema,
  name: v.string(),
  description: v.string(),
  version: v.string(),
  bundleHash: SkillPackageBundleHashSchema,
  hasExecutableAssets: v.boolean(),
  fileCount: v.pipe(v.number(), v.minValue(0)),
  updatedAt: v.optional(v.number()),
});

/** 上传文件：`encoding` 缺省按 utf8 处理（与 `buildSkillPackageManifest` 同义）。 */
export const SkillPackageUploadFileSchema = v.object({
  path: v.string(),
  encoding: v.optional(v.picklist(["utf8", "base64"])),
  content: v.string(),
});

export const SkillPackagePutInputSchema = v.object({
  package: v.object({
    slug: SkillPackageSlugSchema,
    name: v.optional(v.string()),
    description: v.string(),
    version: v.optional(v.string()),
    triggerMode: v.optional(SkillPackageTriggerModeSchema),
    recommendedTools: optionalStringArray,
    requiredSkills: optionalStringArray,
    recommendedSkills: optionalStringArray,
    compatibility: v.optional(SkillCompatibilitySchema),
    /** 客户端自算的 hash；服务端重算后必须一致，否则 400。 */
    expectedBundleHash: SkillPackageBundleHashSchema,
    files: v.pipe(v.array(SkillPackageUploadFileSchema), v.minLength(1)),
  }),
  /** 本地基线（pull 时记录的云端 hash）；null 表示无基线。 */
  expectedBaseBundleHash: v.nullable(SkillPackageBundleHashSchema),
  force: v.optional(v.boolean()),
});

export const skillPackageListContract = defineApiContract({
  method: "POST",
  path: SKILL_PACKAGE_API_PATHS.list,
  auth: "required",
  input: v.object({}),
  output: v.object({ packages: v.array(SkillPackageSummarySchema) }),
});

export const skillPackageGetContract = defineApiContract({
  method: "POST",
  path: SKILL_PACKAGE_API_PATHS.get,
  auth: "required",
  input: v.object({ slug: SkillPackageSlugSchema }),
  output: v.object({
    package: v.nullable(
      v.object({
        manifest: SkillPackageManifestSchema,
        files: v.array(SkillPackageStoredFileSchema),
      }),
    ),
  }),
});

export const skillPackagePutContract = defineApiContract({
  method: "POST",
  path: SKILL_PACKAGE_API_PATHS.put,
  auth: "required",
  input: SkillPackagePutInputSchema,
  output: v.object({ package: SkillPackageSummarySchema }),
});

export type SkillPackageSummaryWire = v.InferOutput<typeof SkillPackageSummarySchema>;
export type SkillPackagePutWireInput = v.InferInput<typeof SkillPackagePutInputSchema>;
export type SkillPackageGetWireOutput = v.InferOutput<typeof skillPackageGetContract.output>;

/**
 * Memory → Skill 草稿建议（B3 Phase 3C / 3.4）。
 *
 * 线格式刻意把「建议」与「写入」分开：响应里只有纯文本文件与预计算 hash，
 * `requiresHumanConfirmation` 恒 true，`confirmation.expectedBaseBundleHash`
 * 恒 null（无基线 → 同名包已存在即 conflict，绝不静默覆盖）。
 */
export const SkillPackageDraftSchema = v.object({
  slug: SkillPackageSlugSchema,
  name: v.string(),
  description: v.string(),
  version: v.string(),
  files: v.pipe(v.array(SkillPackageUploadFileSchema), v.minLength(1)),
  bundleHash: SkillPackageBundleHashSchema,
  /** 草稿只可能是纯文本；含脚本会在生成阶段就被拒绝。 */
  hasExecutableAssets: v.literal(false),
  sourceMemoryIds: v.pipe(v.array(v.string()), v.minLength(1)),
  requiresHumanConfirmation: v.literal(true),
  confirmation: v.object({
    tool: v.literal("upsert_skill"),
    httpMethod: v.literal("POST"),
    httpPath: v.literal(SKILL_PACKAGE_API_PATHS.put),
    expectedBaseBundleHash: v.null(),
    requiresHumanConfirmation: v.literal(true),
  }),
  sourceLines: v.array(v.object({ memoryId: v.string(), line: v.string() })),
});

export const skillPackageDraftContract = defineApiContract({
  method: "POST",
  path: SKILL_PACKAGE_API_PATHS.draft,
  auth: "required",
  /** 调用方只能声明自己的触发上下文（防污染自证）；无其它入参。 */
  input: v.object({
    triggerType: v.optional(v.string()),
    executionMode: v.optional(v.string()),
    turnExecutionMode: v.optional(v.string()),
    minSources: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(50))),
  }),
  output: v.object({
    status: v.picklist(["draft", "refused"]),
    draft: v.optional(SkillPackageDraftSchema),
    reason: v.optional(v.string()),
    detail: v.optional(v.string()),
  }),
});

export type SkillPackageDraftWire = v.InferOutput<typeof SkillPackageDraftSchema>;
