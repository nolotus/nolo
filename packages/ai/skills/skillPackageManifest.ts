/**
 * 统一 Skill Package Manifest 契约与确定性校验器（B3 Phase 1 / PR 1A）。
 *
 * 纯函数、无 IO。存储见 `packages/server/skillPackage/skillPackageStore.ts`。
 * 硬约束（docs/plans/2026-12-12-unified-skill-package-b3.md）：
 * - C1 体积上限：description ≤200 字符、单文件 ≤2MB、单包 ≤4MB、文件数 ≤64。
 * - C3 `toolNames` / `recommendedTools` 只是声明期望，**不授予**任何工具。
 * - C3 路径穿越 / 绝对路径 / 反斜杠 / 空段 / NUL 一律拒绝。
 */
import { createHash } from "crypto";

export type SkillScope = "project" | "personal" | "space" | "builtin" | "explore";

export interface SkillCompatibility {
  os?: Array<"linux" | "darwin" | "win32">;
  hosts?: string[];
  requires?: { bin?: string[] };
}

export type SkillPackageFileKind = "doc" | "script" | "reference" | "asset";

export interface SkillPackageFileEntry {
  path: string;
  sha256: string;
  size: number;
  kind: SkillPackageFileKind;
}

export interface SkillPackageStoredFile extends SkillPackageFileEntry {
  encoding: "utf8" | "base64";
  content: string;
}

export interface SkillPackageManifest {
  schemaVersion: "1";
  slug: string;
  name: string;
  /** 第一级披露文本，≤200 字符。 */
  description: string;
  version: string;
  triggerMode?: "required" | "recommended" | "explicit";
  /** 仅声明期望，永远不授予工具（C3）。 */
  recommendedTools?: string[];
  requiredSkills?: string[];
  recommendedSkills?: string[];
  compatibility?: SkillCompatibility;
  files: SkillPackageFileEntry[];
  bundleHash: string;
  hasExecutableAssets: boolean;
  source?: { url?: string; etag?: string };
}

/** 主记录（可变指针）。内容在不可变快照 `skill:rev:{bundleHash}`。 */
export interface SkillPackageRecord {
  type: "skill-package";
  scope: Extract<SkillScope, "personal" | "space">;
  /** personal: userId；space: spaceId（已规范化，无 `space-` 前缀）。 */
  ownerId: string;
  slug: string;
  dbKey: string;
  bundleHash: string;
  manifest: SkillPackageManifest;
  createdAt: number;
  updatedAt: number;
  createdBy: string;
  updatedBy: string;
}

export const SKILL_PACKAGE_ENTRY_PATH = "SKILL.md";
export const SKILL_DESCRIPTION_MAX_CHARS = 200;
export const SKILL_FILE_MAX_BYTES = 2 * 1024 * 1024;
export const SKILL_PACKAGE_MAX_BYTES = 4 * 1024 * 1024;
export const SKILL_PACKAGE_MAX_FILES = 64;

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const EXECUTABLE_EXTENSIONS = [
  ".sh", ".bash", ".zsh", ".fish", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
  ".py", ".rb", ".pl", ".php", ".lua", ".ps1", ".bat", ".cmd", ".exe", ".bin",
  ".so", ".dll", ".dylib", ".jar", ".wasm",
];

export class SkillPackageValidationError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "SkillPackageValidationError";
    this.code = code;
  }
}

export const validateSkillSlug = (slug: unknown): slug is string =>
  typeof slug === "string" && SLUG_RE.test(slug);

export const validateSkillRelativePath = (path: unknown): path is string => {
  if (typeof path !== "string" || path.length === 0) return false;
  if (/[\u0000-\u001f\u007f]/.test(path) || path.includes("\\")) return false;
  if (path.startsWith("/") || /^[a-zA-Z]:/.test(path)) return false;
  const segments = path.split("/");
  return segments.every((s) => s !== "" && s !== "." && s !== "..");
};

export const detectHasExecutableAssets = (
  files: ReadonlyArray<{ path: string }>,
): boolean =>
  files.some((file) => {
    const lower = file.path.toLowerCase();
    if (lower.startsWith("scripts/")) return true;
    return EXECUTABLE_EXTENSIONS.some((ext) => lower.endsWith(ext));
  });

const compareStrings = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** 顺序无关：按 path 字典序规范化后对 (path, sha256, size) 取 SHA-256。 */
export const computeSkillBundleHash = (
  files: ReadonlyArray<{ path: string; sha256: string; size: number }>,
): string => {
  const canonical = [...files]
    .sort((a, b) => compareStrings(a.path, b.path))
    .map((f) => [f.path, f.sha256, f.size]);
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
};

const classifyFileKind = (path: string): SkillPackageFileKind => {
  const lower = path.toLowerCase();
  if (path === SKILL_PACKAGE_ENTRY_PATH) return "doc";
  if (detectHasExecutableAssets([{ path }])) return "script";
  if (lower.startsWith("references/") || lower.endsWith(".md") || lower.endsWith(".txt")) {
    return "reference";
  }
  return "asset";
};

export interface SkillPackageInputFile {
  path: string;
  content: string | Uint8Array;
}

export interface BuildSkillPackageManifestInput {
  slug: string;
  name?: string;
  description: string;
  version?: string;
  triggerMode?: SkillPackageManifest["triggerMode"];
  recommendedTools?: string[];
  requiredSkills?: string[];
  recommendedSkills?: string[];
  compatibility?: SkillCompatibility;
  source?: SkillPackageManifest["source"];
  files: SkillPackageInputFile[];
}

export interface BuiltSkillPackage {
  manifest: SkillPackageManifest;
  files: SkillPackageStoredFile[];
}

const fail = (code: string, message: string): never => {
  throw new SkillPackageValidationError(code, message);
};

export const buildSkillPackageManifest = (
  input: BuildSkillPackageManifestInput,
): BuiltSkillPackage => {
  if (!validateSkillSlug(input.slug)) fail("invalid_slug", `invalid skill slug: ${String(input.slug)}`);
  const description = typeof input.description === "string" ? input.description.trim() : "";
  if (!description) fail("description_required", "description is required");
  if (Array.from(description).length > SKILL_DESCRIPTION_MAX_CHARS) {
    fail("description_too_long", `description exceeds ${SKILL_DESCRIPTION_MAX_CHARS} characters`);
  }
  if (!Array.isArray(input.files) || input.files.length === 0) {
    fail("files_required", "at least one file is required");
  }
  if (input.files.length > SKILL_PACKAGE_MAX_FILES) {
    fail("too_many_files", `package exceeds ${SKILL_PACKAGE_MAX_FILES} files`);
  }

  const seen = new Set<string>();
  const stored: SkillPackageStoredFile[] = [];
  let total = 0;
  for (const file of input.files) {
    if (!validateSkillRelativePath(file.path)) {
      fail("invalid_path", `invalid skill file path: ${JSON.stringify(file.path)}`);
    }
    if (seen.has(file.path)) fail("duplicate_path", `duplicate skill file path: ${file.path}`);
    seen.add(file.path);

    const isText = typeof file.content === "string";
    if (!isText && !(file.content instanceof Uint8Array)) {
      fail("invalid_content", `invalid skill file content: ${file.path}`);
    }
    const bytes = isText
      ? Buffer.from(file.content as string, "utf8")
      : Buffer.from(file.content as Uint8Array);
    if (bytes.length > SKILL_FILE_MAX_BYTES) {
      fail("file_too_large", `file exceeds ${SKILL_FILE_MAX_BYTES} bytes: ${file.path}`);
    }
    total += bytes.length;
    if (total > SKILL_PACKAGE_MAX_BYTES) {
      fail("package_too_large", `package exceeds ${SKILL_PACKAGE_MAX_BYTES} bytes`);
    }
    stored.push({
      path: file.path,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      size: bytes.length,
      kind: classifyFileKind(file.path),
      encoding: isText ? "utf8" : "base64",
      content: isText ? (file.content as string) : bytes.toString("base64"),
    });
  }
  if (!seen.has(SKILL_PACKAGE_ENTRY_PATH)) {
    fail("entry_required", `${SKILL_PACKAGE_ENTRY_PATH} entry is required`);
  }

  stored.sort((a, b) => compareStrings(a.path, b.path));
  const entries: SkillPackageFileEntry[] = stored.map(({ path, sha256, size, kind }) => ({
    path, sha256, size, kind,
  }));
  const manifest: SkillPackageManifest = {
    schemaVersion: "1",
    slug: input.slug,
    name: input.name?.trim() || input.slug,
    description,
    version: input.version?.trim() || "1.0.0",
    ...(input.triggerMode ? { triggerMode: input.triggerMode } : {}),
    ...(input.recommendedTools?.length ? { recommendedTools: [...input.recommendedTools] } : {}),
    ...(input.requiredSkills?.length ? { requiredSkills: [...input.requiredSkills] } : {}),
    ...(input.recommendedSkills?.length ? { recommendedSkills: [...input.recommendedSkills] } : {}),
    ...(input.compatibility ? { compatibility: input.compatibility } : {}),
    files: entries,
    bundleHash: computeSkillBundleHash(entries),
    hasExecutableAssets: detectHasExecutableAssets(entries),
    ...(input.source ? { source: input.source } : {}),
  };
  return { manifest, files: stored };
};
