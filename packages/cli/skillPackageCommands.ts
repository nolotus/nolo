/**
 * `nolo skill list|pull|push|trust|untrust|doctor`（B3 Phase 2A）。
 *
 * 设计要点：
 * - **复用既有底座**：manifest / `bundleHash` / 路径校验 / 上限来自
 *   `ai/skills/skillPackageManifest.ts`；信任锁读写来自
 *   `agent-runtime/skillTrustLock.node.ts`；远端契约来自
 *   `shared/contracts/skillPackageApi.ts`；HTTP 走 `cliCallProcedure`。
 * - **可注入**：所有 IO（远端端口 / 文件系统根 / 时间 / stdout）都可注入，
 *   单测不碰真实 `~/.nolo`、不发真实网络请求。
 * - **安全默认**：`pull` 绝不写 `.trust-lock.json`（含脚本时只提示用户审阅后手动
 *   `trust`）；`push` 在云端 hash 与本地基线不一致时拒绝上传（除非显式 `--force`）。
 * - `skill create-doc` / `skill-doc *` 完全不受影响：这里只新增子命令。
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as v from "valibot";
import {
  SKILL_DESCRIPTION_MAX_CHARS,
  SKILL_PACKAGE_ENTRY_PATH,
  SkillPackageValidationError,
  buildSkillPackageManifest,
  computeSkillBundleHash,
  validateSkillSlug,
  type SkillPackageManifest,
} from "ai/skills/skillPackageManifest";
import { parseExternalSkillMarkdown } from "ai/skills/skillDocProtocol";
import { findPotentialSecrets } from "core/secretScan";
import {
  TRUST_LOCK_FILE_NAME,
  checkSkillTrust,
  readTrustLock,
  recordTrustedSkill,
  revokeTrustedSkill,
} from "agent-runtime/skillTrustLock.node";
import {
  skillPackageGetContract,
  skillPackageListContract,
  skillPackagePutContract,
} from "shared/contracts/skillPackageApi";
import { CliApiError, buildCliClientVersionHeaders, resolveCliContext } from "./cliApiClient";
import {
  PULL_BASELINE_DIR,
  isInsideRoot,
  listLocalSkillSlugs,
  materializeSkillPackageToDir,
  readPullBaseline,
  readSkillDirForUpload,
  resolveSkillsRoot,
  resolveSkillsTrustLockPath,
  scanLocalSkillDir,
  writePullBaseline,
  type LocalSkillScanFailure,
} from "./skillPackageLocal";

// ── 远端端口（可替换，便于单测） ────────────────────────────────────────────

export type SkillPackageRemoteSummary = {
  slug: string;
  name: string;
  description: string;
  version: string;
  bundleHash: string;
  hasExecutableAssets: boolean;
  fileCount: number;
  updatedAt?: number;
};

export type SkillPackageRemotePackage = {
  manifest: SkillPackageManifest;
  files: Array<{
    path: string;
    sha256: string;
    size: number;
    kind: string;
    encoding: "utf8" | "base64";
    content: string;
  }>;
};

/** `push` 的冲突信号：远端 hash 与本地基线不一致（B3「不自动合并」）。 */
export class SkillPackageConflictError extends Error {
  readonly remoteBundleHash: string | null;
  constructor(message: string, remoteBundleHash: string | null = null) {
    super(message);
    this.name = "SkillPackageConflictError";
    this.remoteBundleHash = remoteBundleHash;
  }
}

export interface SkillPackageRemotePort {
  list(): Promise<SkillPackageRemoteSummary[]>;
  get(slug: string): Promise<SkillPackageRemotePackage | null>;
  put(args: {
    package: {
      slug: string;
      name?: string;
      description: string;
      version?: string;
      recommendedTools?: string[];
      expectedBundleHash: string;
      files: Array<{ path: string; encoding: "utf8" | "base64"; content: string }>;
    };
    expectedBaseBundleHash: string | null;
    force: boolean;
  }): Promise<SkillPackageRemoteSummary>;
}

async function postRawSkillContract<TInput, TOutput>(
  contract: { path: string; output: v.GenericSchema<unknown, TOutput> },
  input: TInput,
  args: { serverUrl: string; authToken: string; fetchImpl?: typeof fetch },
): Promise<TOutput> {
  const fetchFn = args.fetchImpl ?? fetch;
  const url = `${args.serverUrl.replace(/\/$/, "")}${contract.path}`;
  let response: Response;
  try {
    response = await fetchFn(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${args.authToken}`,
        ...buildCliClientVersionHeaders(),
      },
      body: JSON.stringify(input),
    });
  } catch (error) {
    throw new CliApiError(
      error instanceof Error ? error.message : String(error),
      "NETWORK_ERROR",
      0,
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new CliApiError(
      `Non-JSON response (HTTP ${response.status})`,
      "INVALID_RESPONSE",
      response.status,
    );
  }

  if (!response.ok) {
    const rec =
      payload && typeof payload === "object" && !Array.isArray(payload)
        ? (payload as Record<string, unknown>)
        : {};
    const errorObj =
      rec.error && typeof rec.error === "object" && !Array.isArray(rec.error)
        ? (rec.error as Record<string, unknown>)
        : null;
    const detailsObj =
      errorObj?.details && typeof errorObj.details === "object" && !Array.isArray(errorObj.details)
        ? (errorObj.details as Record<string, unknown>)
        : null;
    const rawCode = errorObj?.code ?? rec.error;
    const code =
      typeof rawCode === "string" && rawCode.trim()
        ? rawCode.trim()
        : `HTTP_${response.status}`;
    const rawMessage = errorObj?.message ?? rec.message;
    const message =
      typeof rawMessage === "string" && rawMessage.trim()
        ? rawMessage.trim()
        : code;
    if (response.status === 409 && code === "conflict") {
      const rawRemoteHash = detailsObj?.remoteBundleHash ?? rec.remoteBundleHash;
      const remoteHash =
        typeof rawRemoteHash === "string" && rawRemoteHash.trim()
          ? rawRemoteHash.trim()
          : null;
      throw new SkillPackageConflictError(message, remoteHash);
    }
    throw new CliApiError(message, code, response.status);
  }

  const parsed = v.safeParse(contract.output, payload);
  if (!parsed.success) {
    throw new CliApiError(
      "Server response failed skill package contract validation",
      "invalid_output",
      response.status,
    );
  }
  return parsed.output;
}

export function createHttpSkillPackageRemote(args: {
  serverUrl: string;
  authToken: string;
  fetchImpl?: typeof fetch;
}): SkillPackageRemotePort {
  const call = { serverUrl: args.serverUrl, authToken: args.authToken, ...(args.fetchImpl ? { fetchImpl: args.fetchImpl } : {}) };
  return {
    async list() {
      const result = await postRawSkillContract(skillPackageListContract, {}, call);
      return result.packages;
    },
    async get(slug: string) {
      const result = await postRawSkillContract(skillPackageGetContract, { slug }, call);
      return result.package as SkillPackageRemotePackage | null;
    },
    async put(payload) {
      const result = await postRawSkillContract(skillPackagePutContract, payload, call);
      return result.package;
    },
  };
}

// ── 命令依赖与通用工具 ──────────────────────────────────────────────────────

export type SkillCommandSink = { write: (text: string) => void };

export type SkillCommandDeps = {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  output?: SkillCommandSink;
  errorOutput?: SkillCommandSink;
  /** 注入远端端口（测试）；缺省按 `--server-url` / `--token` 造 HTTP 端口。 */
  remote?: SkillPackageRemotePort;
  fetchImpl?: typeof fetch;
  now?: () => number;
  platform?: string;
  /** 注入技能根目录（等价 `--dir` / `--skills-root`）。 */
  skillsRoot?: string;
};

const stdoutOf = (deps: SkillCommandDeps): SkillCommandSink => deps.output ?? process.stdout;
const stderrOf = (deps: SkillCommandDeps): SkillCommandSink => deps.errorOutput ?? process.stderr;
const nowOf = (deps: SkillCommandDeps): (() => number) => deps.now ?? Date.now;

type ParsedArgs = {
  positionals: string[];
  flags: Map<string, string | true>;
};

const parseArgs = (args: string[]): ParsedArgs => {
  const positionals: string[] = [];
  const flags = new Map<string, string | true>();
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index] as string;
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const eq = token.indexOf("=");
    if (eq > 2) {
      flags.set(token.slice(2, eq), token.slice(eq + 1));
      continue;
    }
    const name = token.slice(2);
    const next = args[index + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags.set(name, next);
      index += 1;
      continue;
    }
    flags.set(name, true);
  }
  return { positionals, flags };
};

const flagString = (flags: Map<string, string | true>, ...names: string[]): string | undefined => {
  for (const name of names) {
    const value = flags.get(name);
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
};

const hasFlag = (flags: Map<string, string | true>, ...names: string[]): boolean =>
  names.some((name) => flags.has(name));

const writeLine = (sink: SkillCommandSink, line: string): void => {
  sink.write(`${line}\n`);
};

const fail = (deps: SkillCommandDeps, message: string): number => {
  writeLine(stderrOf(deps), `[nolo] ${message}`);
  return 1;
};

const emitJson = (deps: SkillCommandDeps, payload: unknown): void => {
  writeLine(stdoutOf(deps), JSON.stringify(payload, null, 2));
};

const shortHash = (hash: string): string => (hash ? hash.slice(0, 12) : "-");

const describeScanFailure = (reason: LocalSkillScanFailure): string => {
  switch (reason) {
    case "missing_dir":
      return "目录不存在";
    case "not_a_directory":
      return "不是目录";
    case "symlink_root":
      return "目录本身是符号链接";
    case "invalid_path":
      return "包含非法路径";
    case "path_escape":
      return "路径越界";
    case "symlink_entry":
      return "包含符号链接";
    case "too_many_files":
      return "文件数超过上限";
    case "too_deep":
      return "目录层级过深";
    case "file_too_large":
      return "单文件超限";
    case "package_too_large":
      return "包体超限";
    case "trust_lock_in_package":
      return "包内含 .trust-lock.json（不得上传）";
    case "unreadable":
      return "文件不可读";
    default:
      return String(reason);
  }
};

export type LocalTrustStatus = "trusted" | "stale-hash" | "untrusted" | "not-required" | "invalid";

export function resolveLocalTrustStatus(args: {
  scan: ReturnType<typeof scanLocalSkillDir>;
  lock: Record<string, { bundleHash?: unknown }> | null;
  slug: string;
}): LocalTrustStatus {
  if (!args.scan.ok) return "invalid";
  if (!args.scan.hasExecutableAssets) return "not-required";
  const entry = args.lock && Object.hasOwn(args.lock, args.slug) ? args.lock[args.slug] : undefined;
  if (!entry || typeof entry.bundleHash !== "string") return "untrusted";
  return entry.bundleHash === args.scan.bundleHash ? "trusted" : "stale-hash";
}

const resolveSkillsRootFor = (
  deps: SkillCommandDeps,
  flags: Map<string, string | true>,
): string =>
  deps.skillsRoot ??
  flagString(flags, "skills-root", "dir-root") ??
  resolveSkillsRoot({
    ...(flagString(flags, "skills-root") ? { dir: flagString(flags, "skills-root") } : {}),
    env: deps.env ?? process.env,
    ...(deps.homeDir ? { homeDir: deps.homeDir } : {}),
  });

const resolveRemoteFor = (
  args: string[],
  deps: SkillCommandDeps,
): { remote: SkillPackageRemotePort } | { error: string } => {
  if (deps.remote) return { remote: deps.remote };
  let context;
  try {
    context = resolveCliContext(args, deps.env ?? process.env);
  } catch (error) {
    return {
      error: `${error instanceof Error ? error.message : String(error)}（先运行 \`nolo login\` 或传 --token）`,
    };
  }
  return {
    remote: createHttpSkillPackageRemote({
      serverUrl: context.serverUrl,
      authToken: context.authToken,
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    }),
  };
};

const helpRequested = (flags: Map<string, string | true>): boolean =>
  hasFlag(flags, "help", "h");

// ── list ────────────────────────────────────────────────────────────────────

export const SKILL_LIST_HELP = `用法: nolo skill list [--json] [--local-only|--remote-only] [--skills-root <dir>]

列出云端技能包与本机已物化目录的合并状态：
  id / 名称 / 来源(local|remote|both) / bundleHash / 是否含脚本 / 本机授信状态
授信状态：trusted | stale-hash | untrusted | not-required(纯文本) | invalid(目录异常)`;

type SkillListRow = {
  id: string;
  name: string;
  source: "local" | "remote" | "both";
  bundleHash: string;
  bundleHashShort: string;
  hasScripts: boolean;
  trust: LocalTrustStatus;
  localBundleHash?: string;
  remoteBundleHash?: string;
  detail?: string;
};

export async function runSkillListCommand(
  args: string[],
  deps: SkillCommandDeps = {},
): Promise<number> {
  const { positionals, flags } = parseArgs(args);
  if (helpRequested(flags)) {
    writeLine(stdoutOf(deps), SKILL_LIST_HELP);
    return 0;
  }
  const unknown = positionals[0];
  if (unknown) return fail(deps, `未知参数: ${unknown}`);
  const localOnly = hasFlag(flags, "local-only");
  const remoteOnly = hasFlag(flags, "remote-only");
  if (localOnly && remoteOnly) return fail(deps, "--local-only 与 --remote-only 不能同时使用");

  const skillsRoot = resolveSkillsRootFor(deps, flags);
  const lockPath = resolveSkillsTrustLockPath(skillsRoot);
  const lock = readTrustLock({ path: lockPath });

  const rows = new Map<string, SkillListRow>();

  if (!remoteOnly) {
    for (const slug of listLocalSkillSlugs(skillsRoot)) {
      const dir = join(skillsRoot, slug);
      const scan = scanLocalSkillDir(dir);
      const trust = resolveLocalTrustStatus({ scan, lock, slug });
      rows.set(slug, {
        id: slug,
        name: slug,
        source: "local",
        bundleHash: scan.ok ? scan.bundleHash : "",
        bundleHashShort: scan.ok ? shortHash(scan.bundleHash) : "-",
        hasScripts: scan.ok ? scan.hasExecutableAssets : false,
        trust,
        ...(scan.ok ? { localBundleHash: scan.bundleHash } : { detail: describeScanFailure(scan.reason) }),
      });
    }
  }

  if (!localOnly) {
    const remoteResolved = resolveRemoteFor(args, deps);
    if ("error" in remoteResolved) return fail(deps, remoteResolved.error);
    let remoteList: SkillPackageRemoteSummary[];
    try {
      remoteList = await remoteResolved.remote.list();
    } catch (error) {
      return fail(deps, `拉取云端技能包列表失败: ${error instanceof Error ? error.message : String(error)}`);
    }
    for (const summary of remoteList) {
      const existing = rows.get(summary.slug);
      if (existing) {
        rows.set(summary.slug, {
          ...existing,
          name: summary.name || existing.name,
          source: "both",
          bundleHash: summary.bundleHash,
          bundleHashShort: shortHash(summary.bundleHash),
          hasScripts: existing.hasScripts || summary.hasExecutableAssets,
          remoteBundleHash: summary.bundleHash,
        });
        continue;
      }
      rows.set(summary.slug, {
        id: summary.slug,
        name: summary.name || summary.slug,
        source: "remote",
        bundleHash: summary.bundleHash,
        bundleHashShort: shortHash(summary.bundleHash),
        hasScripts: summary.hasExecutableAssets,
        trust: "untrusted",
        remoteBundleHash: summary.bundleHash,
      });
    }
  }

  const sorted = [...rows.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  if (hasFlag(flags, "json")) {
    emitJson(deps, {
      skillsRoot,
      trustLockPath: lockPath,
      skills: sorted.map((row) => ({
        id: row.id,
        name: row.name,
        source: row.source,
        bundleHash: row.bundleHash || null,
        bundleHashShort: row.bundleHashShort,
        hasScripts: row.hasScripts,
        trust: row.trust,
        localBundleHash: row.localBundleHash ?? null,
        remoteBundleHash: row.remoteBundleHash ?? null,
        ...(row.detail ? { detail: row.detail } : {}),
      })),
    });
    return 0;
  }

  const out = stdoutOf(deps);
  writeLine(out, `skills root: ${skillsRoot}`);
  if (sorted.length === 0) {
    writeLine(out, "（没有本地或云端技能包）");
    return 0;
  }
  const header = ["ID", "名称", "来源", "HASH", "脚本", "授信"];
  writeLine(out, header.join("\t"));
  for (const row of sorted) {
    writeLine(
      out,
      [
        row.id,
        row.name,
        row.source,
        row.bundleHashShort,
        row.hasScripts ? "yes" : "no",
        row.trust,
      ].join("\t"),
    );
  }

  // B3 Phase 2C 提示：把「云端有更新」的包单独列出来，两条处置路径完全不同，
  // 混在一张表里用户看不出区别：
  // - 含脚本：永不自动更新（强制锁 hash），必须本机 pull 后显式 trust；
  // - 纯文本：下一次 run 启动前会自动刷新（本地有未推送改动时会跳过）。
  const pending = sorted.flatMap((row) => {
    const { localBundleHash, remoteBundleHash } = row;
    if (typeof localBundleHash !== "string" || typeof remoteBundleHash !== "string") return [];
    if (localBundleHash === remoteBundleHash) return [];
    return [{ id: row.id, hasScripts: row.hasScripts, localBundleHash, remoteBundleHash }];
  });
  if (pending.length > 0) {
    writeLine(out, "");
    for (const row of pending) {
      const drift = `${shortHash(row.localBundleHash)} → ${shortHash(row.remoteBundleHash)}`;
      if (row.hasScripts) {
        writeLine(
          out,
          `⚠ ${row.id} 云端有更新（${drift}）但包含脚本：不会自动更新。审阅后执行 nolo skill pull ${row.id} 与 nolo skill trust ${row.id}`,
        );
      } else {
        writeLine(
          out,
          `↻ ${row.id} 云端有更新（${drift}），纯文本无脚本：下一次 run 启动前会自动刷新（本地有未推送修改时跳过）`,
        );
      }
    }
  }
  return 0;
}

// ── pull ────────────────────────────────────────────────────────────────────

export const SKILL_PULL_HELP = `用法: nolo skill pull <id> [--json] [--skills-root <dir>]

从云端拉取技能包 → 校验 bundleHash / 文件 sha256 → 原子物化到 <skillsRoot>/<id>/。
含脚本的包**不会**自动写入 ${TRUST_LOCK_FILE_NAME}：请审阅脚本后运行 \`nolo skill trust <id>\`。`;

export async function runSkillPullCommand(
  args: string[],
  deps: SkillCommandDeps = {},
): Promise<number> {
  const { positionals, flags } = parseArgs(args);
  if (helpRequested(flags)) {
    writeLine(stdoutOf(deps), SKILL_PULL_HELP);
    return 0;
  }
  const slug = positionals[0]?.trim();
  if (!slug) return fail(deps, "用法: nolo skill pull <id>");
  if (positionals.length > 1) return fail(deps, `未知参数: ${positionals[1]}`);
  if (!validateSkillSlug(slug)) return fail(deps, `非法技能 ID: ${slug}`);

  const skillsRoot = resolveSkillsRootFor(deps, flags);
  const remoteResolved = resolveRemoteFor(args, deps);
  if ("error" in remoteResolved) return fail(deps, remoteResolved.error);

  let pkg: SkillPackageRemotePackage | null;
  try {
    pkg = await remoteResolved.remote.get(slug);
  } catch (error) {
    return fail(deps, `拉取技能包失败: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!pkg) return fail(deps, `云端没有技能包: ${slug}`);

  const recomputed = computeSkillBundleHash(
    pkg.manifest.files.map((file) => ({ path: file.path, sha256: file.sha256, size: file.size })),
  );
  if (recomputed !== pkg.manifest.bundleHash) {
    return fail(
      deps,
      `manifest 校验失败: bundleHash 不一致（声明 ${pkg.manifest.bundleHash}，重算 ${recomputed}）`,
    );
  }

  const result = materializeSkillPackageToDir({
    skillsRoot,
    slug,
    bundleHash: pkg.manifest.bundleHash,
    files: pkg.files.map((file) => ({
      path: file.path,
      sha256: file.sha256,
      encoding: file.encoding,
      content: file.content,
    })),
    now: nowOf(deps),
  });
  if (!result.ok) {
    return fail(deps, `物化失败(${result.reason}): ${result.detail}`);
  }

  writePullBaseline(skillsRoot, {
    slug,
    bundleHash: pkg.manifest.bundleHash,
    pulledAt: nowOf(deps)(),
    hasExecutableAssets: pkg.manifest.hasExecutableAssets,
    manifest: pkg.manifest,
  });

  const trustRequired = pkg.manifest.hasExecutableAssets;
  const trustStatus = trustRequired
    ? checkSkillTrust({
        skillId: slug,
        hasExecutableAssets: true,
        bundleHash: pkg.manifest.bundleHash,
        lock: { path: resolveSkillsTrustLockPath(skillsRoot) },
      })
    : null;

  if (hasFlag(flags, "json")) {
    emitJson(deps, {
      id: slug,
      dir: result.dir,
      bundleHash: pkg.manifest.bundleHash,
      fileCount: pkg.files.length,
      idempotent: result.idempotent,
      previousDir: result.previousDir ?? null,
      trustRequired,
      trusted: trustStatus ? trustStatus.ok : true,
      trustHint: trustRequired ? `nolo skill trust ${slug}` : null,
    });
    return 0;
  }

  const out = stdoutOf(deps);
  writeLine(out, `已拉取 ${slug} → ${result.dir}`);
  writeLine(out, `bundleHash: ${pkg.manifest.bundleHash}`);
  writeLine(out, `文件: ${pkg.files.length} 个${result.idempotent ? "（已是最新，未重写）" : ""}`);
  if (result.previousDir) {
    writeLine(out, `旧版本已保留在: ${result.previousDir}（确认无误后可自行删除）`);
  }
  if (trustRequired) {
    writeLine(
      out,
      `⚠ 该技能包包含脚本/可执行文件，尚未授信。请审阅 <${result.dir}> 下的脚本，`,
    );
    writeLine(out, `  然后运行 \`nolo skill trust ${slug}\` 记录当前 bundleHash。`);
  }
  return 0;
}

// ── push ────────────────────────────────────────────────────────────────────

export const SKILL_PUSH_HELP = `用法: nolo skill push <id> [--dir <path>] [--force] [--json]

读取本地技能目录（必须含 ${SKILL_PACKAGE_ENTRY_PATH}），计算 Manifest 与 bundleHash 后上传。
云端已有包且 bundleHash 与本地基线（\`${PULL_BASELINE_DIR}/\` 记录）不一致时拒绝上传，
请先 \`nolo skill pull <id>\` 核对；确认要覆盖才传 --force。`;

/** 从 `SKILL.md` 的 frontmatter / 首段推导 description（≤200 字符，超出截断）。 */
export function deriveSkillDescription(markdown: string): { description: string; name?: string; version?: string; recommendedTools: string[] } {
  const parsed = parseExternalSkillMarkdown(markdown);
  const fromFrontmatter = parsed.description?.trim();
  const fallback = parsed.body
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .find((block) => block.length > 0 && !block.startsWith("#") && !block.startsWith("```"));
  const raw = fromFrontmatter || (fallback ?? "").replace(/^>\s?/gm, "").trim();
  const clipped = Array.from(raw).slice(0, SKILL_DESCRIPTION_MAX_CHARS).join("");
  return {
    description: clipped,
    ...(parsed.name ? { name: parsed.name } : {}),
    ...(parsed.metadata?.version ? { version: parsed.metadata.version } : {}),
    recommendedTools: parsed.allowedTools,
  };
}

export async function runSkillPushCommand(
  args: string[],
  deps: SkillCommandDeps = {},
): Promise<number> {
  const { positionals, flags } = parseArgs(args);
  if (helpRequested(flags)) {
    writeLine(stdoutOf(deps), SKILL_PUSH_HELP);
    return 0;
  }
  const slug = positionals[0]?.trim();
  if (!slug) return fail(deps, "用法: nolo skill push <id> [--dir <path>] [--force]");
  if (positionals.length > 1) return fail(deps, `未知参数: ${positionals[1]}`);
  if (!validateSkillSlug(slug)) return fail(deps, `非法技能 ID: ${slug}`);

  const skillsRoot = resolveSkillsRootFor(deps, flags);
  const explicitDir = flagString(flags, "dir");
  const sourceDir = explicitDir ?? join(skillsRoot, slug);
  if (explicitDir && !isInsideRoot(skillsRoot, explicitDir) && !existsSync(explicitDir)) {
    return fail(deps, `--dir 不存在: ${explicitDir}`);
  }

  const upload = readSkillDirForUpload(sourceDir);
  if (!upload.ok) {
    return fail(deps, `本地目录不可用(${upload.reason}): ${upload.detail}`);
  }
  const entry = upload.files.find((file) => file.path === SKILL_PACKAGE_ENTRY_PATH);
  if (!entry) return fail(deps, `${sourceDir} 缺少 ${SKILL_PACKAGE_ENTRY_PATH}`);

  // C4 发布脱敏：任何文本文件命中密钥字面量即阻断上传（`preview` 已脱敏，
  // 只回规则名与长度，绝不回明文候选值）。
  const secretFindings: string[] = [];
  for (const file of upload.files) {
    if (file.encoding !== "utf8") continue;
    for (const finding of findPotentialSecrets(file.content, { filePath: file.path })) {
      secretFindings.push(`${file.path}:${finding.line} ${finding.label} ${finding.preview}`);
    }
  }
  if (secretFindings.length > 0) {
    return fail(
      deps,
      `拒绝上传：包内命中疑似密钥（发布脱敏，不会把凭证推到云端）\n  ${secretFindings.join("\n  ")}`,
    );
  }
  const markdown = entry.encoding === "base64" ? "" : entry.content;
  const derived = deriveSkillDescription(markdown);
  if (!derived.description) {
    return fail(deps, `${SKILL_PACKAGE_ENTRY_PATH} 缺少 description（frontmatter 或首段）`);
  }

  let built;
  try {
    built = buildSkillPackageManifest({
      slug,
      ...(derived.name ? { name: derived.name } : {}),
      description: derived.description,
      ...(derived.version ? { version: derived.version } : {}),
      ...(derived.recommendedTools.length ? { recommendedTools: derived.recommendedTools } : {}),
      files: upload.files.map((file) => ({
        path: file.path,
        content: file.encoding === "base64" ? Buffer.from(file.content, "base64") : file.content,
      })),
    });
  } catch (error) {
    if (error instanceof SkillPackageValidationError) {
      return fail(deps, `技能包校验失败(${error.code}): ${error.message}`);
    }
    throw error;
  }

  const baseline = readPullBaseline(skillsRoot, slug);
  const remoteResolved = resolveRemoteFor(args, deps);
  if ("error" in remoteResolved) return fail(deps, remoteResolved.error);
  const force = hasFlag(flags, "force");

  let summary: SkillPackageRemoteSummary;
  try {
    summary = await remoteResolved.remote.put({
      package: {
        slug,
        ...(derived.name ? { name: derived.name } : {}),
        description: derived.description,
        ...(derived.version ? { version: derived.version } : {}),
        ...(derived.recommendedTools.length ? { recommendedTools: derived.recommendedTools } : {}),
        expectedBundleHash: built.manifest.bundleHash,
        files: upload.files.map((file) => ({
          path: file.path,
          encoding: file.encoding,
          content: file.content,
        })),
      },
      expectedBaseBundleHash: baseline?.bundleHash ?? null,
      force,
    });
  } catch (error) {
    if (error instanceof SkillPackageConflictError) {
      return fail(
        deps,
        `云端 ${slug} 已存在且 bundleHash 与本地基线不一致，已拒绝上传（不自动覆盖）。` +
          `请先运行 \`nolo skill pull ${slug}\` 核对差异，确认覆盖再传 --force。`,
      );
    }
    return fail(deps, `上传失败: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (hasFlag(flags, "json")) {
    emitJson(deps, {
      id: slug,
      dir: sourceDir,
      bundleHash: built.manifest.bundleHash,
      fileCount: built.manifest.files.length,
      hasExecutableAssets: built.manifest.hasExecutableAssets,
      forced: force,
      remote: summary,
      baselineBundleHash: baseline?.bundleHash ?? null,
    });
    return 0;
  }

  const out = stdoutOf(deps);
  writeLine(out, `已上传 ${slug}（${built.manifest.files.length} 个文件）`);
  writeLine(out, `bundleHash: ${built.manifest.bundleHash}`);
  if (built.manifest.hasExecutableAssets) {
    writeLine(out, "注意：云端不会记录任何信任状态，脚本仍需在各机器上单独 `nolo skill trust`。");
  }
  return 0;
}

// ── trust / untrust ─────────────────────────────────────────────────────────

export const SKILL_TRUST_HELP = `用法: nolo skill trust <id> [--json]

校验本机已物化包（存在 + 重算 bundleHash 成功）后，把当前 bundleHash 写入
<skillsRoot>/${TRUST_LOCK_FILE_NAME}（仅本机，不同步云端）。`;

export async function runSkillTrustCommand(
  args: string[],
  deps: SkillCommandDeps = {},
): Promise<number> {
  const { positionals, flags } = parseArgs(args);
  if (helpRequested(flags)) {
    writeLine(stdoutOf(deps), SKILL_TRUST_HELP);
    return 0;
  }
  const slug = positionals[0]?.trim();
  if (!slug) return fail(deps, "用法: nolo skill trust <id>");
  if (positionals.length > 1) return fail(deps, `未知参数: ${positionals[1]}`);
  if (!validateSkillSlug(slug)) return fail(deps, `非法技能 ID: ${slug}`);

  const skillsRoot = resolveSkillsRootFor(deps, flags);
  const scan = scanLocalSkillDir(join(skillsRoot, slug));
  if (!scan.ok) {
    return fail(deps, `本机没有可授信的技能包 ${slug}（${describeScanFailure(scan.reason)}: ${scan.detail}）`);
  }
  if (!scan.hasEntry) {
    return fail(deps, `技能包 ${slug} 缺少 ${SKILL_PACKAGE_ENTRY_PATH}，拒绝授信`);
  }
  const lockPath = resolveSkillsTrustLockPath(skillsRoot);
  let recorded;
  try {
    recorded = recordTrustedSkill({
      skillId: slug,
      bundleHash: scan.bundleHash,
      trustedBy: deps.env?.USER ?? "local",
      source: "cli:trust",
      now: nowOf(deps),
      lock: { path: lockPath },
    });
  } catch (error) {
    return fail(deps, `写入信任锁失败: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (hasFlag(flags, "json")) {
    emitJson(deps, {
      id: slug,
      bundleHash: recorded.bundleHash,
      trustedAt: recorded.trustedAt,
      trustLockPath: recorded.path,
      hasExecutableAssets: scan.hasExecutableAssets,
    });
    return 0;
  }
  const out = stdoutOf(deps);
  writeLine(out, `已授信 ${slug}`);
  writeLine(out, `bundleHash: ${recorded.bundleHash}`);
  writeLine(out, `信任锁: ${recorded.path}`);
  if (!scan.hasExecutableAssets) {
    writeLine(out, "提示：该包是纯文本技能，不需要授信也能使用（记录已写入但判定为 not-required）。");
  }
  return 0;
}

export const SKILL_UNTRUST_HELP = `用法: nolo skill untrust <id> [--json]

从 <skillsRoot>/${TRUST_LOCK_FILE_NAME} 移除该技能的授信记录（不同步云端）。`;

export async function runSkillUntrustCommand(
  args: string[],
  deps: SkillCommandDeps = {},
): Promise<number> {
  const { positionals, flags } = parseArgs(args);
  if (helpRequested(flags)) {
    writeLine(stdoutOf(deps), SKILL_UNTRUST_HELP);
    return 0;
  }
  const slug = positionals[0]?.trim();
  if (!slug) return fail(deps, "用法: nolo skill untrust <id>");
  if (positionals.length > 1) return fail(deps, `未知参数: ${positionals[1]}`);
  if (!validateSkillSlug(slug)) return fail(deps, `非法技能 ID: ${slug}`);

  const skillsRoot = resolveSkillsRootFor(deps, flags);
  const lockPath = resolveSkillsTrustLockPath(skillsRoot);
  let removed: boolean;
  try {
    removed = revokeTrustedSkill({ skillId: slug, lock: { path: lockPath } });
  } catch (error) {
    return fail(deps, `撤销授信失败: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (hasFlag(flags, "json")) {
    emitJson(deps, { id: slug, removed, trustLockPath: lockPath });
    return 0;
  }
  writeLine(
    stdoutOf(deps),
    removed ? `已撤销 ${slug} 的本机授信` : `${slug} 本来就没有本机授信记录（当前不可执行）`,
  );
  return 0;
}

// ── doctor ──────────────────────────────────────────────────────────────────

export const SKILL_DOCTOR_HELP = `用法: nolo skill doctor [<id>] [--json] [--skills-root <dir>]

检查本机已物化技能包与信任锁：
  - ${SKILL_PACKAGE_ENTRY_PATH} 是否存在、是否有符号链接/非法路径；
  - 重算 bundleHash 与拉取基线对比（hash-drift）；
  - 信任锁失效（stale-hash）与孤儿条目（孤儿=本机没有对应包）；
  - 云端 manifest 声明的 compatibility.os 是否匹配当前平台。
有 error 级问题时退出码为 1。`;

export type SkillDoctorIssue = {
  slug: string | null;
  code:
    | "missing-entry"
    | "invalid-package"
    | "hash-drift"
    | "orphan-trust-lock"
    | "stale-hash"
    | "untrusted-scripts"
    | "os-incompatible"
    | "missing-baseline";
  severity: "error" | "warning" | "info";
  detail: string;
};

export async function runSkillDoctorCommand(
  args: string[],
  deps: SkillCommandDeps = {},
): Promise<number> {
  const { positionals, flags } = parseArgs(args);
  if (helpRequested(flags)) {
    writeLine(stdoutOf(deps), SKILL_DOCTOR_HELP);
    return 0;
  }
  const onlySlug = positionals[0]?.trim();
  if (positionals.length > 1) return fail(deps, `未知参数: ${positionals[1]}`);
  if (onlySlug && !validateSkillSlug(onlySlug)) return fail(deps, `非法技能 ID: ${onlySlug}`);

  const skillsRoot = resolveSkillsRootFor(deps, flags);
  const lockPath = resolveSkillsTrustLockPath(skillsRoot);
  const lock = readTrustLock({ path: lockPath });
  const platform = deps.platform ?? process.platform;
  const issues: SkillDoctorIssue[] = [];

  const slugs = listLocalSkillSlugs(skillsRoot);
  const targets = onlySlug ? (slugs.includes(onlySlug) ? [onlySlug] : []) : slugs;
  if (onlySlug && targets.length === 0) {
    issues.push({
      slug: onlySlug,
      code: "invalid-package",
      severity: "error",
      detail: `本机没有已物化的技能包 ${onlySlug}`,
    });
  }

  for (const slug of targets) {
    const scan = scanLocalSkillDir(join(skillsRoot, slug));
    if (!scan.ok) {
      issues.push({
        slug,
        code: "invalid-package",
        severity: "error",
        detail: `${describeScanFailure(scan.reason)}: ${scan.detail}`,
      });
      continue;
    }
    if (!scan.hasEntry) {
      issues.push({
        slug,
        code: "missing-entry",
        severity: "error",
        detail: `缺少 ${SKILL_PACKAGE_ENTRY_PATH}`,
      });
    }

    const baseline = readPullBaseline(skillsRoot, slug);
    if (!baseline) {
      issues.push({
        slug,
        code: "missing-baseline",
        severity: "info",
        detail: `没有拉取基线（${PULL_BASELINE_DIR}/${slug}.json），无法判定 hash 漂移`,
      });
    } else if (baseline.bundleHash !== scan.bundleHash) {
      issues.push({
        slug,
        code: "hash-drift",
        severity: "error",
        detail: `本地内容与拉取基线不一致（基线 ${shortHash(baseline.bundleHash)}，当前 ${shortHash(scan.bundleHash)}）`,
      });
    }

    const manifest = baseline?.manifest as SkillPackageManifest | undefined;
    const compatOs = manifest?.compatibility?.os;
    if (Array.isArray(compatOs) && compatOs.length > 0 && !compatOs.includes(platform as any)) {
      issues.push({
        slug,
        code: "os-incompatible",
        severity: "warning",
        detail: `manifest.compatibility.os = [${compatOs.join(", ")}]，当前平台 ${platform}（可读但脚本可能不可用）`,
      });
    }

    const trust = resolveLocalTrustStatus({ scan, lock, slug });
    if (trust === "stale-hash") {
      issues.push({
        slug,
        code: "stale-hash",
        severity: "error",
        detail: `${TRUST_LOCK_FILE_NAME} 记录的 hash 已过期，脚本不可执行；确认后重新 \`nolo skill trust ${slug}\``,
      });
    } else if (trust === "untrusted") {
      issues.push({
        slug,
        code: "untrusted-scripts",
        severity: "warning",
        detail: `含脚本但未授信（executable:false）；审阅后运行 \`nolo skill trust ${slug}\``,
      });
    }
  }

  if (lock) {
    for (const key of Object.keys(lock).sort()) {
      if (onlySlug && key !== onlySlug) continue;
      if (slugs.includes(key)) continue;
      issues.push({
        slug: key,
        code: "orphan-trust-lock",
        severity: "warning",
        detail: `信任锁有条目但本机没有对应技能包（可在确认后 \`nolo skill untrust ${key}\`）`,
      });
    }
  }

  const failed = issues.some((issue) => issue.severity === "error");

  if (hasFlag(flags, "json")) {
    emitJson(deps, {
      ok: !failed,
      skillsRoot,
      trustLockPath: lockPath,
      platform,
      checked: targets,
      issues,
    });
    return failed ? 1 : 0;
  }

  const out = stdoutOf(deps);
  writeLine(out, `skills root: ${skillsRoot}`);
  writeLine(out, `信任锁: ${lockPath}`);
  writeLine(out, `平台: ${platform}`);
  writeLine(out, `已检查: ${targets.length} 个技能包`);
  if (issues.length === 0) {
    writeLine(out, "✓ 未发现问题");
    return 0;
  }
  for (const issue of issues) {
    writeLine(out, `${issue.severity === "error" ? "✗" : issue.severity === "warning" ? "!" : "i"} [${issue.code}] ${issue.slug ?? "-"}: ${issue.detail}`);
  }
  return failed ? 1 : 0;
}
