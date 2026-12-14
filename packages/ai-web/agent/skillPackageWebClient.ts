/**
 * 网页端一等技能包客户端 + 纯函数合并/校验层（B3 Phase 2B）。
 *
 * 职责边界：
 * - 唯一路径真源是 `shared/contracts/skillPackageApi` 的 `SKILL_PACKAGE_API_PATHS`，
 *   本文件不重复声明 URL；
 * - 纯逻辑（列表合并、徽标、草稿校验、bundleHash 计算、put 载荷）与 IO（fetch）分离，
 *   前者可在无网络环境单测；
 * - 未登录 / 接口不可用时**优雅降级**：返回结构化 failure，调用方保持旧版技能列表可用，
 *   只给温和提示，不抛异常、不假称成功。
 *
 * 安全红线（B3）：
 * - 这里**没有**任何「信任/启用脚本」写操作，也不读写 `.trust-lock.json`；
 *   含脚本包在网页端只读，只提供可在本机命令行执行的命令文本；
 * - `scripts/*` 或带可执行后缀的文件一律不进纯文本草稿（服务端
 *   `detectHasExecutableAssets` 会把它判成含脚本包，网页端必须同样拒绝，不能靠服务端兜底）；
 * - 只做纯文本预览，渲染 <-pre><code>，绝不注入 HTML。
 */
import { SKILL_PACKAGE_API_PATHS } from "shared/contracts/skillPackageApi";

// ---------------------------------------------------------------------------
// 与服务端同源的硬约束
// ---------------------------------------------------------------------------
// 值必须与 `ai/skills/skillPackageManifest.ts` 保持一致；该模块依赖 node:crypto，
// 不能直接进浏览器包，因此这里镜像一份，并由 skillPackageWebClient.test.ts
// 反向 import 服务端常量做交叉断言，防止悄悄分叉。

/** 技能包入口文件（必须存在且为文档）。 */
export const WEB_SKILL_ENTRY_PATH = "SKILL.md";
export const WEB_DESCRIPTION_MAX_CHARS = 200;
export const WEB_FILE_MAX_BYTES = 2 * 1024 * 1024;
export const WEB_PACKAGE_MAX_BYTES = 4 * 1024 * 1024;
export const WEB_MAX_FILES = 64;
export const WEB_MAX_UPLOAD_BODY_BYTES = 8 * 1024 * 1024;

/** 与服务端 `SLUG_RE` 同源。 */
export const WEB_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** 与服务端 `EXECUTABLE_EXTENSIONS` 同源。 */
export const WEB_EXECUTABLE_EXTENSIONS: readonly string[] = [
  ".sh", ".bash", ".zsh", ".fish", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
  ".py", ".rb", ".pl", ".php", ".lua", ".ps1", ".bat", ".cmd", ".exe", ".bin",
  ".so", ".dll", ".dylib", ".jar", ".wasm",
];

/** 该路径是否会被判定为「可执行资产」（脚本目录或可执行后缀）。 */
export function isExecutableSkillPath(path: string): boolean {
  const lower = typeof path === "string" ? path.toLowerCase() : "";
  if (!lower) return false;
  if (lower.startsWith("scripts/")) return true;
  return WEB_EXECUTABLE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/** 与服务端 `validateSkillSlug` 同义。 */
export function isValidSkillSlug(slug: unknown): slug is string {
  return typeof slug === "string" && WEB_SLUG_RE.test(slug);
}

/** 与服务端 `validateSkillRelativePath` 同义（拒绝穿越 / 绝对路径 / 反斜杠 / 空段 / NUL）。 */
export function isValidSkillRelativePath(path: unknown): path is string {
  if (typeof path !== "string" || path.length === 0) return false;
  if (path.includes("\0") || path.includes("\\")) return false;
  if (path.startsWith("/") || /^[a-zA-Z]:/.test(path)) return false;
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

// ---------------------------------------------------------------------------
// 线格式（与服务端 summary / manifest 对齐）
// ---------------------------------------------------------------------------

export type SkillPackageFileKind = "doc" | "script" | "reference" | "asset";

/** list / put 返回的轻量投影。 */
export type SkillPackageSummary = {
  slug: string;
  name: string;
  description: string;
  version: string;
  bundleHash: string;
  /** 线格式字段名；`true` 表示含脚本/可执行资产，网页端必须只读。 */
  hasExecutableAssets: boolean;
  fileCount: number;
  updatedAt?: number;
};

export type SkillPackageFileView = {
  path: string;
  sha256: string;
  size: number;
  kind: SkillPackageFileKind;
  encoding: "utf8" | "base64";
  content: string;
};

export type SkillPackageManifestView = {
  schemaVersion: "1";
  slug: string;
  name: string;
  description: string;
  version: string;
  bundleHash: string;
  hasExecutableAssets: boolean;
  updatedAt?: number;
  files: Array<{ path: string; sha256: string; size: number; kind: SkillPackageFileKind }>;
};

export type SkillPackageDetail = {
  manifest: SkillPackageManifestView;
  files: SkillPackageFileView[];
};

export type SkillPackagePutFile = {
  path: string;
  encoding?: "utf8" | "base64";
  content: string;
};

export type SkillPackagePutPayload = {
  package: {
    slug: string;
    name?: string;
    description: string;
    version?: string;
    /** 客户端自算；服务端重算后不一致会 400，因此必须与文件内容严格对应。 */
    expectedBundleHash: string;
    files: SkillPackagePutFile[];
  };
  /** 云端基线 hash；`null` = 本地无基线（新建）。 */
  expectedBaseBundleHash: string | null;
  force?: boolean;
};

// ---------------------------------------------------------------------------
// IO 结果类型
// ---------------------------------------------------------------------------

export type SkillPackageFailureKind =
  /** 未登录 / token 失效：调用方应提示登录后使用。 */
  | "unauthenticated"
  /** 接口不可用（未部署、网络失败、非 JSON）：静默降级，不打扰用户。 */
  | "unavailable"
  /** 乐观并发冲突（409）：云端已有更新，必须让用户刷新核对。 */
  | "conflict"
  /** 服务端明确拒绝（400 校验失败等）。 */
  | "invalid"
  | "error";

export type SkillPackageFailure = {
  kind: SkillPackageFailureKind;
  /** 温和中文提示，可直接展示。 */
  message: string;
  /** 服务端错误码（如 `hash_mismatch` / `invalid_path`），便于定位。 */
  code?: string;
  /** 冲突时的云端最新 bundleHash。 */
  remoteBundleHash?: string;
  /** 冲突时请求携带的基线 hash。 */
  expectedBaseBundleHash?: string | null;
};

export type SkillPackageResult<T> =
  | { ok: true; value: T }
  | { ok: false; failure: SkillPackageFailure };

export type SkillPackageClientContext = {
  /** 服务端 origin（同源时传空字符串走相对路径）。 */
  serverOrigin: string;
  /** Bearer token；缺失即视为未登录（不发起请求）。 */
  token?: string | null;
  fetchImpl?: typeof fetch;
};

const DEFAULT_MESSAGES: Record<SkillPackageFailureKind, string> = {
  unauthenticated: "未登录账号：云端技能包需要登录后才能浏览或保存。",
  unavailable: "云端技能包接口暂不可用，已保留本机既有技能目录。",
  conflict: "云端已有更新，请刷新核对后再保存（不会覆盖他人改动）。",
  invalid: "提交内容未通过服务端校验，请检查后重试。",
  error: "技能包请求失败，请稍后重试。",
};

const failureOf = (
  kind: SkillPackageFailureKind,
  extra?: Omit<SkillPackageFailure, "kind" | "message"> & { message?: string },
): SkillPackageFailure => ({
  kind,
  message: extra?.message?.trim() || DEFAULT_MESSAGES[kind],
  ...(extra?.code ? { code: extra.code } : {}),
  ...(extra?.remoteBundleHash ? { remoteBundleHash: extra.remoteBundleHash } : {}),
  ...(extra && "expectedBaseBundleHash" in extra
    ? { expectedBaseBundleHash: extra.expectedBaseBundleHash ?? null }
    : {}),
});

/** `serverOrigin` 末尾斜杠归一，空串 → 相对路径（同源浏览器）。 */
export function buildSkillPackageUrl(serverOrigin: string, path: string): string {
  const origin =
    typeof serverOrigin === "string" ? serverOrigin.trim().replace(/\/+$/, "") : "";
  return `${origin}${path}`;
}

function authHeaders(token?: string | null): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const trimmed = typeof token === "string" ? token.trim() : "";
  if (trimmed) headers.Authorization = `Bearer ${trimmed}`;
  return headers;
}

type WireErrorBody = {
  error?: { code?: unknown; message?: unknown; details?: unknown } | string;
};

const readErrorBody = async (res: Response): Promise<WireErrorBody | null> => {
  try {
    return (await res.json()) as WireErrorBody;
  } catch {
    return null;
  }
};

const errorCodeOf = (body: WireErrorBody | null): string | undefined => {
  const raw = body?.error;
  if (raw && typeof raw === "object" && typeof raw.code === "string") return raw.code;
  if (typeof raw === "string") return raw;
  return undefined;
};

const errorDetailsOf = (body: WireErrorBody | null): Record<string, unknown> | null => {
  const raw = body?.error;
  if (!raw || typeof raw !== "object") return null;
  const details = (raw as { details?: unknown }).details;
  return details && typeof details === "object" ? (details as Record<string, unknown>) : null;
};

const classifyHttpFailure = (status: number, body: WireErrorBody | null): SkillPackageFailure => {
  const code = errorCodeOf(body);
  if (status === 401 || status === 403) return failureOf("unauthenticated", { code });
  if (status === 409) {
    const details = errorDetailsOf(body);
    const remote =
      details && typeof details.remoteBundleHash === "string" ? details.remoteBundleHash : undefined;
    const base =
      details && "expectedBaseBundleHash" in details
        ? (details.expectedBaseBundleHash as string | null)
        : undefined;
    return failureOf("conflict", {
      code: code ?? "conflict",
      ...(remote ? { remoteBundleHash: remote } : {}),
      ...(base !== undefined ? { expectedBaseBundleHash: base } : {}),
    });
  }
  if (status === 404) return failureOf("unavailable", { code });
  if (status === 502 || status === 503 || status === 504) return failureOf("unavailable", { code });
  if (status >= 400 && status < 500) return failureOf("invalid", { code });
  return failureOf("error", { code });
};

const requestJson = async <T>(
  ctx: SkillPackageClientContext,
  path: string,
  body: unknown,
): Promise<SkillPackageResult<T>> => {
  const token = typeof ctx.token === "string" ? ctx.token.trim() : "";
  if (!token) return { ok: false, failure: failureOf("unauthenticated") };

  const doFetch = ctx.fetchImpl ?? (typeof fetch === "function" ? fetch : undefined);
  if (!doFetch) return { ok: false, failure: failureOf("unavailable") };

  let res: Response;
  try {
    res = await doFetch(buildSkillPackageUrl(ctx.serverOrigin, path), {
      method: "POST",
      credentials: "include",
      headers: authHeaders(token),
      body: JSON.stringify(body),
    });
  } catch {
    // 网络错误 / CORS / 接口未部署：静默降级，不动旧版技能列表
    return { ok: false, failure: failureOf("unavailable") };
  }

  if (!res.ok) return { ok: false, failure: classifyHttpFailure(res.status, await readErrorBody(res)) };

  try {
    return { ok: true, value: (await res.json()) as T };
  } catch {
    return { ok: false, failure: failureOf("unavailable") };
  }
};

// ---------------------------------------------------------------------------
// 规范化
// ---------------------------------------------------------------------------

const asString = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;

/** 逐字段校验 summary；形状不对的条目直接丢弃（不让脏数据污染列表）。 */
export function normalizeSkillPackageSummary(raw: unknown): SkillPackageSummary | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const slug = asString(record.slug).trim();
  if (!isValidSkillSlug(slug)) return null;
  const bundleHash = asString(record.bundleHash).trim();
  if (!/^[0-9a-f]{64}$/.test(bundleHash)) return null;
  const fileCountRaw = record.fileCount;
  const fileCount =
    typeof fileCountRaw === "number" && Number.isFinite(fileCountRaw) && fileCountRaw >= 0
      ? Math.floor(fileCountRaw)
      : 0;
  return {
    slug,
    name: asString(record.name).trim() || slug,
    description: asString(record.description),
    version: asString(record.version).trim() || "1.0.0",
    bundleHash,
    hasExecutableAssets: record.hasExecutableAssets === true,
    fileCount,
    ...(typeof record.updatedAt === "number" ? { updatedAt: record.updatedAt } : {}),
  };
}

const normalizeFileKind = (value: unknown): SkillPackageFileKind =>
  value === "doc" || value === "script" || value === "reference" || value === "asset"
    ? value
    : "asset";

/** 逐字段校验 get 返回的详情；manifest/files 任一畸形即整体视为不可用。 */
export function normalizeSkillPackageDetail(raw: unknown): SkillPackageDetail | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const manifestRaw = record.manifest;
  if (!manifestRaw || typeof manifestRaw !== "object") return null;
  const manifest = manifestRaw as Record<string, unknown>;
  const slug = asString(manifest.slug).trim();
  const bundleHash = asString(manifest.bundleHash).trim();
  if (!isValidSkillSlug(slug) || !/^[0-9a-f]{64}$/.test(bundleHash)) return null;

  const filesRaw = Array.isArray(record.files) ? record.files : [];
  const files: SkillPackageFileView[] = [];
  for (const entry of filesRaw) {
    if (!entry || typeof entry !== "object") continue;
    const file = entry as Record<string, unknown>;
    const path = asString(file.path);
    if (!isValidSkillRelativePath(path)) continue;
    files.push({
      path,
      sha256: asString(file.sha256),
      size: typeof file.size === "number" && file.size >= 0 ? file.size : 0,
      kind: normalizeFileKind(file.kind),
      encoding: file.encoding === "base64" ? "base64" : "utf8",
      content: asString(file.content),
    });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const manifestFilesRaw = Array.isArray(manifest.files) ? manifest.files : [];
  const manifestFiles = manifestFilesRaw
    .map((entry) => {
      if (!entry || typeof entry !== "object") return null;
      const file = entry as Record<string, unknown>;
      const path = asString(file.path);
      if (!isValidSkillRelativePath(path)) return null;
      return {
        path,
        sha256: asString(file.sha256),
        size: typeof file.size === "number" && file.size >= 0 ? file.size : 0,
        kind: normalizeFileKind(file.kind),
      };
    })
    .filter((entry): entry is { path: string; sha256: string; size: number; kind: SkillPackageFileKind } => entry !== null);

  return {
    manifest: {
      schemaVersion: "1",
      slug,
      name: asString(manifest.name).trim() || slug,
      description: asString(manifest.description),
      version: asString(manifest.version).trim() || "1.0.0",
      bundleHash,
      hasExecutableAssets: manifest.hasExecutableAssets === true,
      ...(typeof manifest.updatedAt === "number" ? { updatedAt: manifest.updatedAt } : {}),
      files: manifestFiles,
    },
    files,
  };
}

// ---------------------------------------------------------------------------
// 三个端点
// ---------------------------------------------------------------------------

export async function listSkillPackages(
  ctx: SkillPackageClientContext,
): Promise<SkillPackageResult<SkillPackageSummary[]>> {
  const result = await requestJson<{ packages?: unknown }>(ctx, SKILL_PACKAGE_API_PATHS.list, {});
  if (!result.ok) return result;
  const rawList = Array.isArray(result.value?.packages) ? result.value.packages : [];
  const packages = rawList
    .map(normalizeSkillPackageSummary)
    .filter((item): item is SkillPackageSummary => item !== null);
  return { ok: true, value: sortSkillPackages(packages) };
}

export async function getSkillPackage(
  ctx: SkillPackageClientContext,
  slug: string,
): Promise<SkillPackageResult<SkillPackageDetail | null>> {
  if (!isValidSkillSlug(slug)) {
    return { ok: false, failure: failureOf("invalid", { message: "技能包标识不合法。" }) };
  }
  const result = await requestJson<{ package?: unknown }>(ctx, SKILL_PACKAGE_API_PATHS.get, { slug });
  if (!result.ok) return result;
  const rawPackage = result.value?.package;
  if (rawPackage === null || rawPackage === undefined) return { ok: true, value: null };
  const detail = normalizeSkillPackageDetail(rawPackage);
  if (!detail) return { ok: false, failure: failureOf("unavailable") };
  return { ok: true, value: detail };
}

export async function putSkillPackage(
  ctx: SkillPackageClientContext,
  payload: SkillPackagePutPayload,
): Promise<SkillPackageResult<SkillPackageSummary>> {
  const result = await requestJson<{ package?: unknown }>(
    ctx,
    SKILL_PACKAGE_API_PATHS.put,
    payload,
  );
  if (!result.ok) return result;
  const summary = normalizeSkillPackageSummary(result.value?.package);
  if (!summary) return { ok: false, failure: failureOf("unavailable") };
  return { ok: true, value: summary };
}

// ---------------------------------------------------------------------------
// 列表合并 / 展示层纯函数
// ---------------------------------------------------------------------------

/** 更新时间倒序，其次 slug 升序（稳定可测）。 */
export function sortSkillPackages(
  packages: readonly SkillPackageSummary[],
): SkillPackageSummary[] {
  return [...packages].sort((a, b) => {
    const au = a.updatedAt ?? 0;
    const bu = b.updatedAt ?? 0;
    if (au !== bu) return bu - au;
    return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
  });
}

/**
 * 更新时间展示：固定 UTC、定宽格式，避免 SSR 与客户端 locale 不同导致 hydration 不一致。
 */
export function formatUpdatedAt(updatedAt: number | undefined | null): string {
  if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt) || updatedAt <= 0) return "";
  const iso = new Date(updatedAt).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

/** 短 hash 展示（默认 12 位，够区分又不抢版面）。 */
export function shortBundleHash(hash: string, length = 12): string {
  const raw = typeof hash === "string" ? hash.trim() : "";
  if (!raw) return "";
  return raw.slice(0, Math.max(4, Math.min(length, raw.length)));
}

/** 含脚本包在网页端只读——这里给出展示用的状态标签。 */
export function describeScriptState(pkg: {
  hasExecutableAssets: boolean;
}): { tone: "text" | "script"; label: string; hint: string } {
  return pkg.hasExecutableAssets
    ? {
        tone: "script",
        label: "含脚本 · 需本机授信",
        hint: "脚本只在本机 `nolo skill trust` 后可执行；网页端只读预览，不提供信任开关。",
      }
    : {
        tone: "text",
        label: "纯文本",
        hint: "全部为文档与参考文本，可直接在网页端编辑保存。",
      };
}

/** 本机命令文本（供复制）；网页端永不执行。 */
export function skillPackageCommands(slug: string): {
  pull: string;
  trust: string;
  push: string;
  pullAndTrust: string;
} {
  const safe = isValidSkillSlug(slug) ? slug : "<slug>";
  return {
    pull: `nolo skill pull ${safe}`,
    trust: `nolo skill trust ${safe}`,
    push: `nolo skill push ${safe}`,
    pullAndTrust: `nolo skill pull ${safe} && nolo skill trust ${safe}`,
  };
}

/** 纯文本包 = 不含任何可执行资产（服务端 `hasExecutableAssets === false`）。 */
export function isPureTextPackage(pkg: { hasExecutableAssets: boolean }): boolean {
  return pkg.hasExecutableAssets !== true;
}

/** 搜索匹配（slug / 名称 / 描述 / 版本），空白 query 恒真。 */
export function matchesSkillPackageQuery(
  pkg: Pick<SkillPackageSummary, "slug" | "name" | "description" | "version">,
  query: string,
): boolean {
  const needle = typeof query === "string" ? query.trim().toLowerCase() : "";
  if (!needle) return true;
  const haystack = [pkg.slug, pkg.name, pkg.description, pkg.version]
    .filter((value): value is string => typeof value === "string")
    .join("\n")
    .toLowerCase();
  return haystack.includes(needle);
}

/**
 * 技能包列表的展示投影：
 * - 与内置目录**并列**展示（不是替代），由调用方各自渲染自己的分区；
 * - 搜索时按 query 过滤，空 query 显示全部；
 * - 每行带标签数据（徽标文本全部在这里算好，组件只负责摆放）。
 */
export type SkillPackageListItem = {
  summary: SkillPackageSummary;
  shortHash: string;
  scriptLabel: string;
  scriptTone: "text" | "script";
  fileCountLabel: string;
  /** 网页端可否编辑（只有纯文本包可以）。 */
  editable: boolean;
};

export function buildSkillPackageListItems(
  packages: readonly SkillPackageSummary[],
  query = "",
): SkillPackageListItem[] {
  return sortSkillPackages(packages)
    .filter((pkg) => matchesSkillPackageQuery(pkg, query))
    .map((summary) => {
      const script = describeScriptState(summary);
      const editable = isPureTextPackage(summary);
      return {
        summary,
        shortHash: shortBundleHash(summary.bundleHash),
        scriptLabel: script.label,
        scriptTone: script.tone,
        fileCountLabel: `${summary.fileCount} 个文件`,
        editable,
      };
    });
}

/** 合并视图状态：未登录 / 不可用时的降级提示文案（null = 无提示）。 */
export function describePackageListState(
  state: "idle" | "loading" | "ready" | "unauthenticated" | "unavailable" | "error",
  count: number,
): string | null {
  switch (state) {
    case "unauthenticated":
      return "登录后可浏览并管理云端技能包；本机内置技能不受影响。";
    case "unavailable":
      return "云端技能包接口暂不可用，已保留本机内置技能目录。";
    case "error":
      return "云端技能包列表加载失败，可稍后重试；本机内置技能不受影响。";
    case "ready":
      return count === 0 ? "还没有云端技能包，可从下方新建一个纯文本技能包。" : null;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// 纯文本草稿校验 + put 载荷
// ---------------------------------------------------------------------------

export type SkillPackageDraftFile = { path: string; content: string };

export type SkillPackageDraft = {
  slug: string;
  name: string;
  description: string;
  version: string;
  files: SkillPackageDraftFile[];
};

export type SkillPackageDraftValidation = {
  /** 逐项错误文案（字段名 → 提示）。 */
  errors: Record<string, string>;
  ok: boolean;
  /** 规整后的草稿（仅 ok 时有意义）。 */
  normalized: SkillPackageDraft;
};

const utf8Length = (value: string): number => {
  // TextEncoder 在浏览器与 Bun 都可用；不依赖 Buffer。
  return new TextEncoder().encode(value).length;
};

/**
 * 网页端纯文本草稿校验（与 `buildSkillPackageManifest` 的硬约束对齐）。
 * 额外红线：含脚本路径一律拒绝——网页端不编辑、不新建含脚本的技能包。
 */
export function validateSkillPackageDraft(draft: SkillPackageDraft): SkillPackageDraftValidation {
  const errors: Record<string, string> = {};
  const slug = typeof draft?.slug === "string" ? draft.slug.trim() : "";
  const name = typeof draft?.name === "string" ? draft.name.trim() : "";
  const description = typeof draft?.description === "string" ? draft.description.trim() : "";
  const version = typeof draft?.version === "string" ? draft.version.trim() : "";
  const rawFiles = Array.isArray(draft?.files) ? draft.files : [];

  if (!isValidSkillSlug(slug)) {
    errors.slug = "技能包标识需为小写字母/数字/连字符，2–64 位且以字母或数字开头。";
  }
  if (!description) errors.description = "请填写技能包描述（会作为第一级披露文本）。";
  else if (Array.from(description).length > WEB_DESCRIPTION_MAX_CHARS) {
    errors.description = `描述不能超过 ${WEB_DESCRIPTION_MAX_CHARS} 个字符。`;
  }

  const files: SkillPackageDraftFile[] = [];
  const seen = new Set<string>();
  let totalBytes = 0;
  for (const file of rawFiles) {
    const path = typeof file?.path === "string" ? file.path.trim() : "";
    const content = typeof file?.content === "string" ? file.content : "";
    if (!path) {
      errors[`file:${files.length}`] = "文件路径不能为空。";
      continue;
    }
    if (!isValidSkillRelativePath(path)) {
      errors[`file:${path}`] = `文件路径不合法：${path}`;
      continue;
    }
    if (isExecutableSkillPath(path)) {
      errors[`file:${path}`] =
        "网页端不能编辑脚本或可执行文件（scripts/*、*.sh、*.ts 等）；请在 本机 `nolo skill push` 修改。";
      continue;
    }
    if (seen.has(path)) {
      errors[`file:${path}`] = `文件路径重复：${path}`;
      continue;
    }
    const bytes = utf8Length(content);
    if (bytes > WEB_FILE_MAX_BYTES) {
      errors[`file:${path}`] = `单文件超过 ${WEB_FILE_MAX_BYTES} 字节：${path}`;
      continue;
    }
    seen.add(path);
    totalBytes += bytes;
    files.push({ path, content });
  }

  if (files.length === 0) errors.files = "至少需要一个文件。";
  else if (files.length > WEB_MAX_FILES) errors.files = `文件数不能超过 ${WEB_MAX_FILES}。`;
  if (totalBytes > WEB_PACKAGE_MAX_BYTES) {
    errors.files = `技能包总体积不能超过 ${WEB_PACKAGE_MAX_BYTES} 字节。`;
  }
  if (files.length > 0 && !seen.has(WEB_SKILL_ENTRY_PATH)) {
    errors.files = `必须包含入口文件 ${WEB_SKILL_ENTRY_PATH}。`;
  }

  return {
    ok: Object.keys(errors).length === 0,
    errors,
    normalized: {
      slug,
      name: name || slug,
      description,
      version: version || "1.0.0",
      files: files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
    },
  };
}

/** 该包是否允许在网页端保存（含脚本包拒绝，服务端也不是它的编辑入口）。 */
export function canEditPackageOnWeb(pkg: { hasExecutableAssets: boolean }): boolean {
  return isPureTextPackage(pkg);
}

export type Sha256Hex = (bytes: Uint8Array) => Promise<string> | string;

/** WebCrypto 实现（浏览器 / Bun / Node 20+ 都有 `crypto.subtle`）。 */
export const webCryptoSha256Hex: Sha256Hex = async (bytes) => {
  // 显式取 ArrayBuffer 片段：Uint8Array<ArrayBufferLike> 不满足 BufferSource 的
  // ArrayBufferView<ArrayBuffer> 约束，且不能假定整个 buffer 都属于本次输入。
  const view = new Uint8Array(bytes);
  const buffer = view.buffer.slice(
    view.byteOffset,
    view.byteOffset + view.byteLength,
  ) as ArrayBuffer;
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
};

/**
 * bundleHash 计算，算法与服务端 `computeSkillBundleHash` 完全一致：
 * 按 path 字典序取 (path, sha256, size) 三元组，`JSON.stringify` 后 SHA-256。
 * 顺序无关，因此这里不依赖输入顺序。
 */
export async function computeWebBundleHash(
  files: ReadonlyArray<{ path: string; sha256: string; size: number }>,
  sha256Hex: Sha256Hex = webCryptoSha256Hex,
): Promise<string> {
  const canonical = [...files]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((file) => [file.path, file.sha256, file.size]);
  return sha256Hex(new TextEncoder().encode(JSON.stringify(canonical)));
}

/** 由草稿算出的每个文件 sha256/size（put 载荷与本地计算共用同一份）。 */
export async function describeDraftFiles(
  files: readonly SkillPackageDraftFile[],
  sha256Hex: Sha256Hex = webCryptoSha256Hex,
): Promise<Array<{ path: string; sha256: string; size: number }>> {
  const described: Array<{ path: string; sha256: string; size: number }> = [];
  for (const file of files) {
    const bytes = new TextEncoder().encode(file.content);
    described.push({ path: file.path, sha256: await sha256Hex(bytes), size: bytes.length });
  }
  return described;
}

export type BuildPutPayloadResult =
  | { ok: true; payload: SkillPackagePutPayload; bundleHash: string }
  | { ok: false; errors: Record<string, string> };

/**
 * 生成 put 载荷：
 * - `expectedBundleHash` 由内容本地重算（服务端会再算一次，必须一致）；
 * - `expectedBaseBundleHash` 传调用方当前看到的云端 hash（新建传 null），
 *   服务端据此做乐观并发校验 → 冲突时 409，**永不静默覆盖**；
 * - 永远不设置 `force`。
 */
export async function buildSkillPackagePutPayload(args: {
  draft: SkillPackageDraft;
  /** 当前列表/详情里的云端 bundleHash；新建传 null。 */
  baseBundleHash: string | null;
  sha256Hex?: Sha256Hex;
}): Promise<BuildPutPayloadResult> {
  const validation = validateSkillPackageDraft(args.draft);
  if (!validation.ok) return { ok: false, errors: validation.errors };

  const described = await describeDraftFiles(validation.normalized.files, args.sha256Hex);
  const bundleHash = await computeWebBundleHash(described, args.sha256Hex);
  const base = typeof args.baseBundleHash === "string" && /^[0-9a-f]{64}$/.test(args.baseBundleHash)
    ? args.baseBundleHash
    : null;

  return {
    ok: true,
    bundleHash,
    payload: {
      package: {
        slug: validation.normalized.slug,
        name: validation.normalized.name,
        description: validation.normalized.description,
        version: validation.normalized.version,
        expectedBundleHash: bundleHash,
        files: validation.normalized.files.map((file) => ({
          path: file.path,
          encoding: "utf8" as const,
          content: file.content,
        })),
      },
      expectedBaseBundleHash: base,
    },
  };
}

/** 新建草稿的默认值（入口文件预置一段可编辑骨架）。 */
export function createEmptySkillPackageDraft(): SkillPackageDraft {
  return {
    slug: "",
    name: "",
    description: "",
    version: "1.0.0",
    files: [
      {
        path: WEB_SKILL_ENTRY_PATH,
        content: "# 新技能\n\n## 何时使用\n\n描述触发场景。\n\n## 步骤\n\n1. ...\n",
      },
    ],
  };
}

/** 从已加载详情构造编辑草稿（只保留纯文本文件，脚本文件不进入编辑器）。 */
export function draftFromDetail(detail: SkillPackageDetail): SkillPackageDraft {
  const files = detail.files
    .filter((file) => file.encoding === "utf8" && !isExecutableSkillPath(file.path))
    .map((file) => ({ path: file.path, content: file.content }));
  return {
    slug: detail.manifest.slug,
    name: detail.manifest.name,
    description: detail.manifest.description,
    version: detail.manifest.version,
    files: files.length > 0 ? files : [{ path: WEB_SKILL_ENTRY_PATH, content: "" }],
  };
}

/** 详情里可安全只读预览的文件（bin 资产不渲染内容，只显示元信息）。 */
export function isPreviewableFile(file: SkillPackageFileView): boolean {
  return file.encoding === "utf8";
}
