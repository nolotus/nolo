/**
 * 本地信任锁（C3 / B3 Phase 1C）：`~/.nolo/skills/.trust-lock.json`。
 *
 * 仅本机、不同步、不发布。格式：
 *   { "<skillId>": { "bundleHash": "<64 hex>", "trustedAt": <ms|iso>, "trustedBy": "<who>" } }
 *
 * 规则：含脚本/可执行文件（`hasExecutableAssets === true`）的 Skill 在绑机/本地执行环境被消费时，
 * 必须命中与当前包一致的 `bundleHash`；缺失 / 不一致 / 锁文件损坏一律拒绝（fail-closed）。
 * 纯文本 Skill 不受影响。
 *
 * 测试与隔离：路径解析优先级 `explicit path` > `NOLO_SKILLS_TRUST_LOCK` > `NOLO_HOME/skills/.trust-lock.json`
 * > `<homeDir>/.nolo/skills/.trust-lock.json`；测试必须传显式路径或 env，不得触碰真实 `~/.nolo`。
 */
import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  computeSkillBundleHash,
  detectHasExecutableAssets,
} from "../ai/skills/skillPackageManifest";

export const TRUST_LOCK_FILE_NAME = ".trust-lock.json";
const HASH_RE = /^[0-9a-f]{64}$/;

export type TrustLockOptions = {
  /** 显式锁文件路径（最高优先级，测试首选）。 */
  path?: string;
  env?: Record<string, string | undefined>;
  homeDir?: string;
};

export type TrustLockEntry = {
  bundleHash: string;
  trustedAt?: unknown;
  trustedBy?: unknown;
  /** 授信来源（审计线索，不参与判定）。 */
  source?: unknown;
};

export function resolveTrustLockPath(options: TrustLockOptions = {}): string {
  if (options.path) return options.path;
  const env = options.env ?? process.env;
  const explicit = env.NOLO_SKILLS_TRUST_LOCK?.trim();
  if (explicit) return explicit;
  const noloHome = env.NOLO_HOME?.trim();
  if (noloHome) return join(noloHome, "skills", TRUST_LOCK_FILE_NAME);
  return join(options.homeDir ?? homedir(), ".nolo", "skills", TRUST_LOCK_FILE_NAME);
}

export function readTrustLock(options: TrustLockOptions = {}): Record<string, TrustLockEntry> | null {
  try {
    const raw = JSON.parse(readFileSync(resolveTrustLockPath(options), "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    return raw as Record<string, TrustLockEntry>;
  } catch {
    return null;
  }
}

export type SkillTrustDecision =
  | { ok: true; reason: "text_only" | "trusted" }
  | { ok: false; reason: "lock_missing_entry" | "hash_mismatch" | "missing_bundle_hash"; skillId: string };

export function checkSkillTrust(args: {
  skillId: string;
  hasExecutableAssets: boolean;
  bundleHash?: string | undefined;
  lock?: TrustLockOptions;
}): SkillTrustDecision {
  if (args.hasExecutableAssets !== true) return { ok: true, reason: "text_only" };
  const { skillId } = args;
  if (!args.bundleHash || !HASH_RE.test(args.bundleHash)) {
    return { ok: false, reason: "missing_bundle_hash", skillId };
  }
  const lock = readTrustLock(args.lock);
  const entry = lock && Object.hasOwn(lock, skillId) ? lock[skillId] : undefined;
  if (!entry || typeof entry.bundleHash !== "string") {
    return { ok: false, reason: "lock_missing_entry", skillId };
  }
  if (entry.bundleHash !== args.bundleHash) return { ok: false, reason: "hash_mismatch", skillId };
  return { ok: true, reason: "trusted" };
}

export function trustDeniedMessage(skillLabel: string, decision: Extract<SkillTrustDecision, { ok: false }>): string {
  return `[Trust notice] Skill "${skillLabel}" contains scripts/executables that are NOT trusted on this machine (${decision.reason}). Its instructions are shown, but treat bundled scripts as executable:false — do not run them until the current bundleHash is recorded in ${TRUST_LOCK_FILE_NAME}.`;
}

// --- 写侧原语：授信（record）/ 撤销（revoke） ----------------------------------
//
// 为什么必须原子写：锁文件是 fail-closed 的信任真值。若原地 `writeFileSync` 中途崩溃/断电，
// 留下半截 JSON 会让 `readTrustLock` 返回 null → 所有含脚本 Skill 变 untrusted（安全方向正确，
// 但用户体验是「随机失效」）。因此统一「同目录临时文件 → rename」：rename 在同一文件系统内原子，
// 读者要么看到旧版本、要么看到新版本，不会看到半截。

const MAX_SKILL_ID_LENGTH = 300;

/** 锁文件里 skillId 的合法形态：非空、受限长度、不含控制字符。 */
function assertSkillId(skillId: unknown): string {
  const trimmed = typeof skillId === "string" ? skillId.trim() : "";
  if (!trimmed || trimmed.length > MAX_SKILL_ID_LENGTH) {
    throw new Error(`invalid skillId for trust lock (expected 1..${MAX_SKILL_ID_LENGTH} chars)`);
  }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new Error("invalid skillId for trust lock (control characters)");
  }
  return trimmed;
}

function assertBundleHash(bundleHash: unknown): string {
  if (typeof bundleHash !== "string" || !HASH_RE.test(bundleHash)) {
    throw new Error("invalid bundleHash for trust lock (expected 64 lowercase hex chars)");
  }
  return bundleHash;
}

/**
 * 原子替换锁文件（`0o600`，父目录按需创建）。写成功返回实际落盘路径。
 *
 * 权限：信任锁是「本机授权」，不能让同机其他用户改写 → 文件必须 `0o600`。
 * 通过 `writeFileSync(..., { mode: 0o600 })` 创建 → `rename` 保留该 mode；若目标已存在
 * 且权限更宽，rename 后依然是新的 0600 文件（不是就地 chmod）。
 */
export function writeTrustLock(
  entries: Record<string, TrustLockEntry>,
  options: TrustLockOptions = {},
): string {
  const path = resolveTrustLockPath(options);
  mkdirSync(dirname(path), { recursive: true });
  const tmpPath = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmpPath, `${JSON.stringify(entries, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmpPath, path);
  } catch (error) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // 清理失败不掩盖原始错误。
    }
    throw error;
  }
  return path;
}

export type RecordTrustedSkillResult = {
  skillId: string;
  bundleHash: string;
  trustedAt: number;
  path: string;
};

/**
 * 把「本机信任这个 bundleHash」写进锁文件（覆盖同 skillId 的旧记录）。
 *
 * 只允许写 64 hex 的 `bundleHash`：写入空/半截 hash 会让 `checkSkillTrust` 永远判
 * `missing_bundle_hash`，等于静默失效，不如直接报错。
 * 锁文件损坏（非法 JSON）时按空集处理——授信是显式用户动作，不应被坏文件永久阻断；
 * 但只新增这一条记录，不会顺便信任任何其他 skill。
 */
export function recordTrustedSkill(args: {
  skillId: string;
  bundleHash: string;
  /** 谁授信的（用户标识 / 通道名）。 */
  trustedBy?: string;
  /** 授信来源（如 "cli:user-approve"）；与 trustedBy 一样仅作审计线索，不参与判定。 */
  source?: string;
  /** 注入时间源（测试用）；缺省 `Date.now()`。 */
  now?: () => number;
  lock?: TrustLockOptions;
}): RecordTrustedSkillResult {
  const skillId = assertSkillId(args.skillId);
  const bundleHash = assertBundleHash(args.bundleHash);
  const trustedAt = (args.now ?? Date.now)();
  const current = readTrustLock(args.lock) ?? {};
  const trustedBy = typeof args.trustedBy === "string" && args.trustedBy.trim() ? args.trustedBy.trim() : "local";
  const source = typeof args.source === "string" && args.source.trim() ? args.source.trim() : undefined;
  current[skillId] = {
    bundleHash,
    trustedAt,
    trustedBy,
    ...(source ? { source } : {}),
  } as TrustLockEntry;
  const path = writeTrustLock(current, args.lock);
  return { skillId, bundleHash, trustedAt, path };
}

/**
 * 撤销某个 skillId 的授信（fail-closed 的「立即失信任」路径）。
 *
 * 返回 true 表示确实删掉了一条记录；false 表示本来就没有（锁不存在 / 文件损坏 / 无该条目）——
 * 两种情况都满足「撤销后不可执行」，所以调用方不需要区分。
 */
export function revokeTrustedSkill(args: {
  skillId: string;
  lock?: TrustLockOptions;
}): boolean {
  const skillId = assertSkillId(args.skillId);
  const current = readTrustLock(args.lock);
  if (!current || !Object.hasOwn(current, skillId)) return false;
  delete current[skillId];
  writeTrustLock(current, args.lock);
  return true;
}


const MAX_LOCAL_FILES = 512;
const MAX_LOCAL_DEPTH = 8;

/**
 * 对本地 Skill 目录计算与云端一致的 `bundleHash` / `hasExecutableAssets`（跳过符号链接）。
 *
 * - 先只扫路径名判定 `hasExecutableAssets`；纯文本技能不读文件、不哈希（`bundleHash` 为空串）。
 * - 超出文件数 / 深度上限时 `complete:false`，并按"含可执行资产且无有效 hash"处理（fail-closed，
 *   调用方会降级为 untrusted），绝不静默用子集算 hash。
 */
export function computeLocalSkillBundle(skillDir: string): {
  bundleHash: string;
  hasExecutableAssets: boolean;
  complete: boolean;
} {
  const paths: Array<{ path: string; abs: string }> = [];
  let complete = true;
  const walk = (rel: string, abs: string, depth: number) => {
    if (depth > MAX_LOCAL_DEPTH) {
      complete = false;
      return;
    }
    for (const entry of readdirSync(abs).sort()) {
      const absPath = join(abs, entry);
      const relPath = rel ? `${rel}/${entry}` : entry;
      const stat = lstatSync(absPath);
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) walk(relPath, absPath, depth + 1);
      else if (stat.isFile()) {
        if (paths.length >= MAX_LOCAL_FILES) {
          complete = false;
          return;
        }
        paths.push({ path: relPath, abs: absPath });
      }
    }
  };
  walk("", skillDir, 0);
  if (!complete) return { bundleHash: "", hasExecutableAssets: true, complete: false };
  const hasExecutableAssets = detectHasExecutableAssets(paths);
  if (!hasExecutableAssets) return { bundleHash: "", hasExecutableAssets: false, complete: true };
  const files = paths.map(({ path, abs }) => {
    const buf = readFileSync(abs);
    return { path, sha256: createHash("sha256").update(buf).digest("hex"), size: buf.length };
  });
  return { bundleHash: computeSkillBundleHash(files), hasExecutableAssets: true, complete: true };
}
