/**
 * `nolo skill` 的本机文件层（B3 Phase 2A）。
 *
 * 职责边界（刻意保持纯 + 可注入，便于单测不碰真实 `~/.nolo`）：
 * - skills root 与 `.trust-lock.json` 的位置解析（**信任锁位置以
 *   `agent-runtime/skillTrustLock.node.ts` 为唯一真源**，这里只取它的目录）；
 * - 扫描本地已物化目录 → 与云端同构的 `bundleHash`；
 * - 原子物化（先写临时目录，再 rename）+ 拉取基线记录；
 * - 路径安全：`..` / 绝对路径 / 反斜杠 / NUL / 符号链接一律拒绝。
 *
 * 复用而非重写：`validateSkillRelativePath` / `computeSkillBundleHash` /
 * `detectHasExecutableAssets` / `SKILL_*` 上限全部来自
 * `ai/skills/skillPackageManifest.ts`，与云端 manifest 算法同源；只有"怎么写到磁盘"
 * 是本机的事（Phase 1 的 `materializeSkillAssets` 写的是托管沙箱固定的
 * `<workspace>/work/skills/<slug>/`，不带 `--skills-root` 语义，映射不到本机布局）。
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import {
  SKILL_FILE_MAX_BYTES,
  SKILL_PACKAGE_ENTRY_PATH,
  SKILL_PACKAGE_MAX_BYTES,
  SKILL_PACKAGE_MAX_FILES,
  computeSkillBundleHash,
  detectHasExecutableAssets,
  validateSkillRelativePath,
  validateSkillSlug,
} from "ai/skills/skillPackageManifest";
import {
  TRUST_LOCK_FILE_NAME,
  resolveTrustLockPath,
} from "agent-runtime/skillTrustLock.node";

/** 显式指定 skills root 的环境变量（`--dir` / `--skills-root` 之外的惯用回退）。 */
export const SKILLS_ROOT_ENV = "NOLO_SKILLS_ROOT";
/** 拉取基线目录：`<skillsRoot>/.pull-baseline/<slug>.json`（在包目录之外，不进 hash）。 */
export const PULL_BASELINE_DIR = ".pull-baseline";
const MAX_SCAN_DEPTH = 8;

/**
 * 解析本机 skills root。
 *
 * 优先级：显式参数 > `NOLO_SKILLS_ROOT` > `NOLO_HOME/skills` > `~/.nolo/skills`。
 * 后三级直接由 `resolveTrustLockPath` 推导——信任锁与技能目录必须永远同根，
 * 否则 `pull` 物化的包与 `trust` 写的锁会各看各的（等于永远 untrusted）。
 */
export function resolveSkillsRoot(args: {
  dir?: string;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
} = {}): string {
  const explicit = args.dir?.trim();
  if (explicit) return explicit;
  const env = args.env ?? process.env;
  const fromEnv = env[SKILLS_ROOT_ENV]?.trim();
  if (fromEnv) return fromEnv;
  return dirname(
    resolveTrustLockPath({
      ...(args.homeDir ? { homeDir: args.homeDir } : {}),
      env,
    }),
  );
}

/** `<skillsRoot>/.trust-lock.json`（与 `resolveTrustLockPath` 默认值同根）。 */
export function resolveSkillsTrustLockPath(skillsRoot: string): string {
  return join(skillsRoot, TRUST_LOCK_FILE_NAME);
}

export type LocalSkillFile = { path: string; sha256: string; size: number };

export type LocalSkillScan =
  | {
      ok: true;
      files: LocalSkillFile[];
      bundleHash: string;
      hasExecutableAssets: boolean;
      hasEntry: boolean;
    }
  | { ok: false; reason: LocalSkillScanFailure; detail: string };

export type LocalSkillScanFailure =
  | "missing_dir"
  | "not_a_directory"
  | "symlink_root"
  | "invalid_path"
  | "path_escape"
  | "symlink_entry"
  | "too_many_files"
  | "too_deep"
  | "file_too_large"
  | "package_too_large"
  | "unreadable"
  /** 包内出现 `.trust-lock.json`：本机授信记录永远不得随包上传（C4）。 */
  | "trust_lock_in_package";

/**
 * 扫描一个已物化的技能目录，返回与云端同构的 `bundleHash`。
 *
 * 为什么不用 `computeLocalSkillBundle`：那个函数只为「要不要重新授信」服务——
 * 纯文本技能直接返回空 hash。`list` / `doctor` / `push` 需要**所有**包的 hash，
 * 所以这里统一按 `computeSkillBundleHash`（path+sha256+size 规范化排序）算，
 * 与 manifest 的 `bundleHash` 完全同源。
 *
 * 符号链接：目录内任一 symlink 条目即整体判失败（不跳过）。跳过会让"看起来 hash
 * 没变"的包实际内容从别处被换掉，与本规格 C3 要防的正是这件事。
 */
export function scanLocalSkillDir(skillDir: string): LocalSkillScan {
  let rootStat;
  try {
    rootStat = lstatSync(skillDir);
  } catch {
    return { ok: false, reason: "missing_dir", detail: skillDir };
  }
  if (rootStat.isSymbolicLink()) return { ok: false, reason: "symlink_root", detail: skillDir };
  if (!rootStat.isDirectory()) return { ok: false, reason: "not_a_directory", detail: skillDir };

  const files: LocalSkillFile[] = [];
  let total = 0;

  const walk = (rel: string, abs: string, depth: number): LocalSkillScan | null => {
    if (depth > MAX_SCAN_DEPTH) return { ok: false, reason: "too_deep", detail: rel || "." };
    let names: string[];
    try {
      names = readdirSync(abs).sort();
    } catch {
      return { ok: false, reason: "unreadable", detail: rel || "." };
    }
    for (const name of names) {
      const absPath = join(abs, name);
      const relPath = rel ? `${rel}/${name}` : name;
      if (!validateSkillRelativePath(relPath)) {
        return { ok: false, reason: "invalid_path", detail: relPath };
      }
      let stat;
      try {
        stat = lstatSync(absPath);
      } catch {
        return { ok: false, reason: "unreadable", detail: relPath };
      }
      if (stat.isSymbolicLink()) return { ok: false, reason: "symlink_entry", detail: relPath };
      if (stat.isDirectory()) {
        const nested = walk(relPath, absPath, depth + 1);
        if (nested) return nested;
        continue;
      }
      if (!stat.isFile()) return { ok: false, reason: "invalid_path", detail: relPath };
      if (files.length >= SKILL_PACKAGE_MAX_FILES) {
        return { ok: false, reason: "too_many_files", detail: relPath };
      }
      let buf: Buffer;
      try {
        buf = readFileSync(absPath);
      } catch {
        return { ok: false, reason: "unreadable", detail: relPath };
      }
      if (buf.length > SKILL_FILE_MAX_BYTES) {
        return { ok: false, reason: "file_too_large", detail: relPath };
      }
      total += buf.length;
      if (total > SKILL_PACKAGE_MAX_BYTES) {
        return { ok: false, reason: "package_too_large", detail: relPath };
      }
      files.push({ path: relPath, sha256: createHash("sha256").update(buf).digest("hex"), size: buf.length });
    }
    return null;
  };

  const failure = walk("", skillDir, 0);
  if (failure) return failure;

  return {
    ok: true,
    files,
    bundleHash: computeSkillBundleHash(files),
    hasExecutableAssets: detectHasExecutableAssets(files),
    hasEntry: files.some((file) => file.path === SKILL_PACKAGE_ENTRY_PATH),
  };
}

export type UploadableSkillFile = { path: string; encoding: "utf8" | "base64"; content: string };

const isLikelyBinary = (buf: Buffer): boolean => buf.includes(0);

/** 读取目录内容为上传形态（文本走 utf8，含 NUL 的走 base64）。 */
export function readSkillDirForUpload(skillDir: string): {
  ok: true;
  files: UploadableSkillFile[];
} | { ok: false; reason: LocalSkillScanFailure; detail: string } {
  const scan = scanLocalSkillDir(skillDir);
  if (!scan.ok) return scan;
  // C4 发布脱敏：`.trust-lock.json` 只属于本机，混进包目录时直接拒绝上传
  // （静默剔除会让「上传的包」与「本地目录」hash 不一致，反而更难解释）。
  const trustLock = scan.files.find(
    (file) => file.path === TRUST_LOCK_FILE_NAME || file.path.endsWith(`/${TRUST_LOCK_FILE_NAME}`),
  );
  if (trustLock) {
    return { ok: false, reason: "trust_lock_in_package", detail: trustLock.path };
  }
  const files: UploadableSkillFile[] = [];
  for (const file of scan.files) {
    const buf = readFileSync(join(skillDir, ...file.path.split("/")));
    files.push(
      isLikelyBinary(buf)
        ? { path: file.path, encoding: "base64", content: buf.toString("base64") }
        : { path: file.path, encoding: "utf8", content: buf.toString("utf8") },
    );
  }
  return { ok: true, files };
}

export type MaterializeSkillResult =
  | { ok: true; dir: string; idempotent: boolean; previousDir?: string }
  | {
      ok: false;
      reason:
        | "invalid_slug"
        | "invalid_path"
        | "hash_mismatch"
        | "symlink_ancestor"
        | "write_failed"
        | "bundle_hash_mismatch";
      detail: string;
    };

const decodeStored = (file: { content: string; encoding: "utf8" | "base64" }): Buffer =>
  file.encoding === "base64"
    ? Buffer.from(file.content, "base64")
    : Buffer.from(file.content, "utf8");

/** 逐段确认已存在的路径组件都不是符号链接（防「父目录被软链到别处」的越界写）。 */
const hasSymlinkAncestor = (root: string, relativeSegments: string[]): string | null => {
  let current = root;
  for (const segment of relativeSegments) {
    current = join(current, segment);
    if (!existsSync(current)) return null;
    const stat = lstatSync(current);
    if (stat.isSymbolicLink()) return current;
  }
  return null;
};

/**
 * 原子物化：先写到 `<skillsRoot>/.tmp-<slug>-<pid>-<ts>/`，全部文件落盘后再 rename
 * 到 `<skillsRoot>/<slug>/`。中途失败不会留下半包（rename 在同一文件系统内原子）。
 *
 * 已存在同 slug 且 hash 相同的目录 → 幂等返回（不重写）。hash 不同 → 旧目录 rename 到
 * `<skillsRoot>/.prev-<slug>-<ts>/`（**不删除**，交由用户确认后自行清理），再把新目录顶上。
 */
export function materializeSkillPackageToDir(args: {
  skillsRoot: string;
  slug: string;
  bundleHash: string;
  files: Array<{ path: string; sha256: string; encoding: "utf8" | "base64"; content: string }>;
  now?: () => number;
}): MaterializeSkillResult {
  if (!validateSkillSlug(args.slug)) {
    return { ok: false, reason: "invalid_slug", detail: String(args.slug) };
  }
  if (args.files.length > SKILL_PACKAGE_MAX_FILES) {
    return { ok: false, reason: "bundle_hash_mismatch", detail: `too many files (${args.files.length})` };
  }
  const now = args.now ?? Date.now;
  const bytes: Array<{ path: string; content: Buffer; sha256: string }> = [];
  const seenPaths = new Set<string>();
  let total = 0;
  for (const file of args.files) {
    if (
      !validateSkillRelativePath(file.path) ||
      file.path === TRUST_LOCK_FILE_NAME ||
      file.path.endsWith(`/${TRUST_LOCK_FILE_NAME}`) ||
      seenPaths.has(file.path)
    ) {
      return { ok: false, reason: "invalid_path", detail: file.path };
    }
    seenPaths.add(file.path);
    const content = decodeStored(file);
    if (content.length > SKILL_FILE_MAX_BYTES) {
      return { ok: false, reason: "bundle_hash_mismatch", detail: `file too large: ${file.path}` };
    }
    total += content.length;
    if (total > SKILL_PACKAGE_MAX_BYTES) {
      return { ok: false, reason: "bundle_hash_mismatch", detail: "package too large" };
    }
    const sha256 = createHash("sha256").update(content).digest("hex");
    if (sha256 !== file.sha256) {
      return { ok: false, reason: "hash_mismatch", detail: file.path };
    }
    bytes.push({ path: file.path, content, sha256 });
  }
  const recomputed = computeSkillBundleHash(
    bytes.map((file) => ({ path: file.path, sha256: file.sha256, size: file.content.length })),
  );
  if (recomputed !== args.bundleHash) {
    return { ok: false, reason: "bundle_hash_mismatch", detail: args.bundleHash };
  }

  if (existsSync(args.skillsRoot) && lstatSync(args.skillsRoot).isSymbolicLink()) {
    return { ok: false, reason: "symlink_ancestor", detail: args.skillsRoot };
  }
  const target = join(args.skillsRoot, args.slug);
  const ancestor = hasSymlinkAncestor(args.skillsRoot, [args.slug]);
  if (ancestor) return { ok: false, reason: "symlink_ancestor", detail: ancestor };

  const existing = scanLocalSkillDir(target);
  if (existing.ok && existing.bundleHash === args.bundleHash) {
    return { ok: true, dir: target, idempotent: true };
  }

  const stamp = `${now()}`;
  const tmpDir = join(args.skillsRoot, `.tmp-${args.slug}-${process.pid}-${stamp}`);
  try {
    mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
    for (const file of bytes) {
      const segments = file.path.split("/");
      const name = segments.pop() as string;
      const parent = join(tmpDir, ...segments);
      mkdirSync(parent, { recursive: true, mode: 0o700 });
      const tmpAncestor = hasSymlinkAncestor(args.skillsRoot, [`.tmp-${args.slug}-${process.pid}-${stamp}`, ...segments]);
      if (tmpAncestor) {
        rmSync(tmpDir, { recursive: true, force: true });
        return { ok: false, reason: "symlink_ancestor", detail: tmpAncestor };
      }
      writeFileSync(join(parent, name), file.content, { mode: 0o600 });
    }
  } catch (error) {
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // 清理失败不掩盖原始错误。
    }
    return { ok: false, reason: "write_failed", detail: error instanceof Error ? error.name : "unknown" };
  }

  let previousDir: string | undefined;
  try {
    if (existsSync(target)) {
      previousDir = join(args.skillsRoot, `.prev-${args.slug}-${stamp}`);
      renameSync(target, previousDir);
    }
    renameSync(tmpDir, target);
  } catch (error) {
    if (previousDir && existsSync(previousDir) && !existsSync(target)) {
      try {
        renameSync(previousDir, target);
      } catch {
        // Best-effort rollback of previous skill directory.
      }
    }
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // 同上。
    }
    return { ok: false, reason: "write_failed", detail: error instanceof Error ? error.name : "unknown" };
  }
  return { ok: true, dir: target, idempotent: false, ...(previousDir ? { previousDir } : {}) };
}

export type PullBaseline = {
  slug: string;
  bundleHash: string;
  pulledAt: number;
  hasExecutableAssets: boolean;
  manifest?: unknown;
};

export function pullBaselinePath(skillsRoot: string, slug: string): string {
  if (!validateSkillSlug(slug)) {
    throw new Error(`invalid skill slug: ${String(slug)}`);
  }
  return join(skillsRoot, PULL_BASELINE_DIR, `${slug}.json`);
}

export function readPullBaseline(skillsRoot: string, slug: string): PullBaseline | null {
  if (!validateSkillSlug(slug)) return null;
  try {
    const raw = JSON.parse(readFileSync(pullBaselinePath(skillsRoot, slug), "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const { bundleHash, slug: recordedSlug } = raw as Record<string, unknown>;
    if (typeof bundleHash !== "string" || typeof recordedSlug !== "string") return null;
    return raw as PullBaseline;
  } catch {
    return null;
  }
}

export function writePullBaseline(skillsRoot: string, baseline: PullBaseline): string {
  const path = pullBaselinePath(skillsRoot, baseline.slug);
  if (existsSync(skillsRoot) && lstatSync(skillsRoot).isSymbolicLink()) {
    throw new Error(`refusing to write baseline under symlink root: ${skillsRoot}`);
  }
  const symlinkAncestor = hasSymlinkAncestor(skillsRoot, [PULL_BASELINE_DIR, `${baseline.slug}.json`]);
  if (symlinkAncestor) {
    throw new Error(`refusing to write baseline through symlink: ${symlinkAncestor}`);
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmpPath = `${path}.${process.pid}.${baseline.pulledAt}.tmp`;
  try {
    writeFileSync(tmpPath, `${JSON.stringify(baseline, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmpPath, path);
  } catch (error) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // Best-effort cleanup of temp baseline file.
    }
    throw error;
  }
  return path;
}

/** 列出 `<skillsRoot>` 下已物化的技能目录（跳过隐藏目录与临时/备份目录）。 */
export function listLocalSkillSlugs(skillsRoot: string): string[] {
  if (!existsSync(skillsRoot)) return [];
  let names: string[];
  try {
    names = readdirSync(skillsRoot).sort();
  } catch {
    return [];
  }
  const slugs: string[] = [];
  for (const name of names) {
    if (name.startsWith(".")) continue;
    const abs = join(skillsRoot, name);
    try {
      const stat = lstatSync(abs);
      if (stat.isDirectory() && !stat.isSymbolicLink()) slugs.push(name);
    } catch {
      continue;
    }
  }
  return slugs;
}

/** 目录是否在 root 之内（`--dir` 越界检查用，先 resolve 消除 `..` 穿越）。 */
export function isInsideRoot(root: string, candidate: string): boolean {
  const resolvedRoot = resolve(root);
  const resolvedCandidate = resolve(candidate);
  const prefix = resolvedRoot.endsWith(sep) ? resolvedRoot : `${resolvedRoot}${sep}`;
  return resolvedCandidate === resolvedRoot || resolvedCandidate.startsWith(prefix);
}
