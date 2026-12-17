/**
 * 纯文本 Skill 自动刷新（B3 Phase 2C）。
 *
 * 规格出处：`docs/plans/2026-12-12-unified-skill-package-b3.md`
 * 「短板最小补丁：纯文本 Skill 自动刷新」＋ 硬约束 C3 / C8。
 *
 * 唯一允许的自动化方向是**单向云 → 本地镜像**，且严格限定在**一次 run 开始之前**
 * 的准备阶段；一旦 run 启动并定格 `bundleHash` / checkpoint pin（C8），本轮 run 内
 * 绝不热切换。
 *
 * 五道安全护栏（对应单测逐条锁死）：
 *
 * 1. **只刷新纯文本、无脚本包**。本地当前版本含脚本、或云端新版含脚本（云端"新增了
 *    脚本"也算）→ 一律 `update-available-script-locked`，只产出提示，绝不落盘。
 * 2. **含脚本包强制锁 hash**：永不自动更新，**永不写 `.trust-lock.json`**（信任只能
 *    由用户在即将到来的本机 `nolo skill trust` 里显式给出）。
 * 3. **不覆盖本地未推送修改**：本地目录 hash 与 `.pull-baseline/` 基线不一致即视为
 *    用户改过（dirty）→ `skipped-local-dirty`，一个字节都不动。没有基线的目录同理
 *    （`skipped-no-baseline`）——无法证明"未被本地修改"就不动。
 * 4. **优雅降级**：网络/鉴权失败、云端已删该包、超时一律降级为跳过，本函数**不抛
 *    异常**，调用方永远可以继续启动 run。
 * 5. **写盘只走既有原子物化**：`materializeSkillPackageToDir` 会二次校验相对路径、
 *    逐文件 sha256 与整体 `bundleHash`，先写临时目录再 rename；本模块不自己写文件。
 *
 * 复用而非重写：远端口 `SkillPackageRemotePort`、物化、基线、扫描全部来自 Phase 2A
 * 的 `skillPackageLocal.ts` / `skillPackageCommands.ts`；manifest 算法与云端同源。
 */
import { join } from "node:path";
import {
  computeSkillBundleHash,
  detectHasExecutableAssets,
  type SkillPackageManifest,
} from "ai/skills/skillPackageManifest";
import { CliApiError, resolveCliContext } from "./cliApiClient";
import {
  createHttpSkillPackageRemote,
  type SkillPackageRemotePackage,
  type SkillPackageRemotePort,
  type SkillPackageRemoteSummary,
} from "./skillPackageCommands";
import {
  listLocalSkillSlugs,
  materializeSkillPackageToDir,
  readPullBaseline,
  resolveSkillsRoot,
  scanLocalSkillDir,
  writePullBaseline,
} from "./skillPackageLocal";

/** run 启动前自动刷新的默认总预算：宁可跳过也不能拖慢 run 启动。 */
export const DEFAULT_SKILL_AUTO_REFRESH_TIMEOUT_MS = 3_000;

/** 关停开关：`NOLO_SKILL_AUTO_REFRESH=off|0|false` 时 run 启动前不做任何隐式刷新。 */
export const SKILL_AUTO_REFRESH_DISABLE_ENV = "NOLO_SKILL_AUTO_REFRESH";

const isAutoRefreshDisabled = (env: NodeJS.ProcessEnv): boolean => {
  const raw = env[SKILL_AUTO_REFRESH_DISABLE_ENV];
  if (typeof raw !== "string") return false;
  const value = raw.trim().toLowerCase();
  return (
    value === "off" || value === "0" || value === "false" || value === "no"
  );
};

/**
 * 是否处于单测进程。宿主传进来的 env 可能是裁剪过的（不含 NODE_ENV），所以要同时看
 * 进程级环境——否则某条宿主路径会在单测里安静地发出真实 HTTP 请求。
 */
const isTestProcess = (env: NodeJS.ProcessEnv): boolean =>
  (env.NODE_ENV ?? process.env.NODE_ENV) === "test";

export type SkillAutoRefreshStatus =
  /** 本地与云端 hash 一致，什么都没做。 */
  | "up-to-date"
  /** 纯文本、无脚本、本地未脏 → 已原子更新到云端新版。 */
  | "refreshed"
  /** 本地或云端任一侧含脚本：强制锁 hash，只提示有更新。 */
  | "update-available-script-locked"
  /** 本地有相对基线的未推送修改：拒绝覆盖。 */
  | "skipped-local-dirty"
  /** 没有 `.pull-baseline/` 基线记录：无法判定是否本地改过，保守跳过。 */
  | "skipped-no-baseline"
  /** 云端已无该包 / 网络或鉴权失败：降级跳过。 */
  | "skipped-offline"
  /** 其它失败（manifest 校验失败、物化失败等）：降级跳过。 */
  | "skipped-error";

export type SkillAutoRefreshOutcome = {
  slug: string;
  status: SkillAutoRefreshStatus;
  localBundleHash: string | null;
  remoteBundleHash: string | null;
  baselineBundleHash: string | null;
  /** 本地或云端任一侧含脚本/可执行资源（决定"能不能自动更新"）。 */
  hasExecutableAssets: boolean;
  detail?: string;
};

export type SkillAutoRefreshSkipReason =
  /** 已在本次 run 内定格（C8）：本轮一律不刷新。 */
  | "already-pinned"
  /** 本机没有已物化的技能包。 */
  | "no-local-skills"
  /** 未登录 / 拿不到凭据：静默跳过。 */
  | "not-authenticated"
  /** 超出时间预算：跳过，不阻塞 run。 */
  | "timeout"
  /** 云端列表不可用（网络或服务端错误）。 */
  | "remote-unavailable"
  /** 显式关停（`NOLO_SKILL_AUTO_REFRESH=off`）或单测环境，不做任何隐式网络请求。 */
  | "disabled";

export type SkillAutoRefreshReport = {
  skillsRoot: string;
  skipped: SkillAutoRefreshSkipReason | null;
  outcomes: SkillAutoRefreshOutcome[];
  /** 已经格式化好的用户可见提示行（空数组 = 无需打扰用户）。 */
  notices: string[];
};

const shortHash = (hash: string | null | undefined): string =>
  hash && hash.length > 0 ? hash.slice(0, 12) : "-";

const toErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * 把远端失败分成"离线/未授权"与"其它错误"两类。
 *
 * 401/403 与网络层失败（fetch failed、超时）都算 `skipped-offline`：对用户来说这两
 * 种情形的正确行为一样——不打扰、不阻塞 run。
 */
export function classifyAutoRefreshFailure(
  error: unknown,
): "skipped-offline" | "skipped-error" {
  if (error instanceof CliApiError) {
    const status = (error as { status?: unknown }).status;
    if (
      status === 401 ||
      status === 403 ||
      error.code === "unauthorized" ||
      error.code === "forbidden"
    ) {
      return "skipped-offline";
    }
    return "skipped-error";
  }
  const name = error instanceof Error ? error.name : "";
  const message = toErrorMessage(error).toLowerCase();
  if (
    name === "AbortError" ||
    name === "TimeoutError" ||
    /fetch failed|network|econnrefused|enotfound|etimedout|offline|unauthorized|401|403/.test(
      message,
    )
  ) {
    return "skipped-offline";
  }
  return "skipped-error";
}

const scriptLockedNotice = (args: {
  slug: string;
  localHash: string | null;
  remoteHash: string | null;
}): string =>
  [
    `⚠ 技能包 ${args.slug} 云端有更新（${shortHash(args.localHash)} → ${shortHash(args.remoteHash)}），`,
    `  但包含脚本/可执行资源，已按安全策略锁定 bundleHash，不会自动更新。`,
    `  请在本机审阅后手动执行：nolo skill pull ${args.slug} 然后 nolo skill trust ${args.slug}`,
  ].join("\n");

/** 把单个结果渲染成用户可见提示；不需要打扰用户的状态返回空数组。 */
export function describeSkillAutoRefreshOutcome(
  outcome: SkillAutoRefreshOutcome,
): string[] {
  switch (outcome.status) {
    case "up-to-date":
      return [];
    case "refreshed":
      return [
        `✓ 技能包 ${outcome.slug} 已自动更新：${shortHash(outcome.localBundleHash)} → ${shortHash(
          outcome.remoteBundleHash,
        )}（纯文本、无脚本）`,
      ];
    case "update-available-script-locked":
      return [
        scriptLockedNotice({
          slug: outcome.slug,
          localHash: outcome.localBundleHash,
          remoteHash: outcome.remoteBundleHash,
        }),
      ];
    case "skipped-local-dirty":
      return [
        `⚠ 技能包 ${outcome.slug} 本地有未推送修改（本地 ${shortHash(
          outcome.localBundleHash,
        )} ≠ 拉取基线 ${shortHash(outcome.baselineBundleHash)}），已跳过自动刷新以免覆盖你的改动。`,
        `  确认要放弃本地改动时，先自行备份目录，再执行：nolo skill pull ${outcome.slug}`,
      ];
    case "skipped-no-baseline":
      return [
        `ℹ 技能包 ${outcome.slug} 没有拉取基线（.pull-baseline/${outcome.slug}.json），`,
        `  无法判定本地是否被改过，已跳过自动刷新（不会覆盖本地内容）。`,
      ];
    case "skipped-offline":
      return [
        `ℹ 技能包 ${outcome.slug} 跳过自动刷新：${outcome.detail ?? "云端不可用"}`,
      ];
    case "skipped-error":
      return [
        `ℹ 技能包 ${outcome.slug} 跳过自动刷新：${outcome.detail ?? "未知错误"}`,
      ];
    default:
      return [];
  }
}

const toOutcome = (
  args: Omit<SkillAutoRefreshOutcome, "status"> & {
    status: SkillAutoRefreshStatus;
  },
): SkillAutoRefreshOutcome => {
  const outcome: SkillAutoRefreshOutcome = {
    slug: args.slug,
    status: args.status,
    localBundleHash: args.localBundleHash,
    remoteBundleHash: args.remoteBundleHash,
    baselineBundleHash: args.baselineBundleHash,
    hasExecutableAssets: args.hasExecutableAssets,
  };
  if (args.detail !== undefined) outcome.detail = args.detail;
  return outcome;
};

/**
 * 一次 run 开始前的本地技能包刷新（核心纯逻辑，IO 全部经参数注入）。
 *
 * 只处理"本机已物化"的包：云端有、本地没有的包**不会**被自动安装（安装是显式
 * `nolo skill pull` 的职责）。
 */
export async function refreshLocalSkillPackages(args: {
  skillsRoot: string;
  remote: SkillPackageRemotePort;
  /** 本次 run 的启动时刻（写基线用）；缺省 `Date.now`。 */
  now?: () => number;
  /** 只刷新这些 slug（测试/受限场景）；缺省扫描 `skillsRoot`。 */
  slugs?: readonly string[];
  /** 本次 run 已定格 `bundleHash` 快照（C8）：为 true 时一律不刷新。 */
  alreadyPinnedInRun?: boolean;
}): Promise<SkillAutoRefreshReport> {
  const now = args.now ?? Date.now;
  const empty = (
    skipped: SkillAutoRefreshSkipReason | null,
    outcomes: SkillAutoRefreshOutcome[] = [],
  ) => ({
    skillsRoot: args.skillsRoot,
    skipped,
    outcomes,
    notices: outcomes.flatMap(describeSkillAutoRefreshOutcome),
  });

  if (args.alreadyPinnedInRun === true) {
    // C8：run 已经启动并定格了 bundleHash，本轮 run 内绝不热切换。
    return empty("already-pinned");
  }

  const slugs = [...(args.slugs ?? listLocalSkillSlugs(args.skillsRoot))];
  if (slugs.length === 0) return empty("no-local-skills");

  let remoteList: SkillPackageRemoteSummary[];
  try {
    remoteList = await args.remote.list();
  } catch (error) {
    // 网络/鉴权失败：优雅降级，不抛异常、不阻塞 run。
    const status = classifyAutoRefreshFailure(error);
    const outcomes = slugs.map((slug) =>
      toOutcome({
        slug,
        status,
        localBundleHash: null,
        remoteBundleHash: null,
        baselineBundleHash: null,
        hasExecutableAssets: false,
        detail:
          status === "skipped-offline"
            ? "云端不可用（网络或未登录）"
            : toErrorMessage(error),
      }),
    );
    return empty("remote-unavailable", outcomes);
  }

  const remoteBySlug = new Map<string, SkillPackageRemoteSummary>();
  for (const summary of remoteList) remoteBySlug.set(summary.slug, summary);

  const outcomes: SkillAutoRefreshOutcome[] = [];
  for (const slug of slugs) {
    outcomes.push(
      await refreshOneSkill({
        skillsRoot: args.skillsRoot,
        slug,
        remote: args.remote,
        remoteSummary: remoteBySlug.get(slug) ?? null,
        now,
      }),
    );
  }
  return empty(null, outcomes);
}

const refreshOneSkill = async (args: {
  skillsRoot: string;
  slug: string;
  remote: SkillPackageRemotePort;
  remoteSummary: SkillPackageRemoteSummary | null;
  now: () => number;
}): Promise<SkillAutoRefreshOutcome> => {
  const { skillsRoot, slug } = args;
  const scan = scanLocalSkillDir(join(skillsRoot, slug));
  if (!scan.ok) {
    return toOutcome({
      slug,
      status: "skipped-error",
      localBundleHash: null,
      remoteBundleHash: args.remoteSummary?.bundleHash ?? null,
      baselineBundleHash: null,
      hasExecutableAssets: false,
      detail: `本地技能目录无法安全扫描(${scan.reason}): ${scan.detail}`,
    });
  }

  const baseline = readPullBaseline(skillsRoot, slug);
  const localHash = scan.bundleHash;
  const baselineHash = baseline?.bundleHash ?? null;
  const remoteSummary = args.remoteSummary;

  if (!remoteSummary) {
    return toOutcome({
      slug,
      status: "skipped-offline",
      localBundleHash: localHash,
      remoteBundleHash: null,
      baselineBundleHash: baselineHash,
      hasExecutableAssets: scan.hasExecutableAssets,
      detail: "云端已没有该技能包（可能被删除或不再可见）",
    });
  }

  if (remoteSummary.bundleHash === localHash) {
    return toOutcome({
      slug,
      status: "up-to-date",
      localBundleHash: localHash,
      remoteBundleHash: remoteSummary.bundleHash,
      baselineBundleHash: baselineHash,
      hasExecutableAssets: scan.hasExecutableAssets,
    });
  }

  // 护栏 1/2：任一侧含脚本 → 强制锁 hash，只提示，不落盘、不写信任锁。
  if (scan.hasExecutableAssets || remoteSummary.hasExecutableAssets) {
    return toOutcome({
      slug,
      status: "update-available-script-locked",
      localBundleHash: localHash,
      remoteBundleHash: remoteSummary.bundleHash,
      baselineBundleHash: baselineHash,
      hasExecutableAssets: true,
      detail: scan.hasExecutableAssets
        ? "本地当前版本含脚本/可执行资源"
        : "云端新版含脚本/可执行资源",
    });
  }

  // 护栏 3：本地相对基线被改过 → 绝不静默覆盖。
  if (!baseline) {
    return toOutcome({
      slug,
      status: "skipped-no-baseline",
      localBundleHash: localHash,
      remoteBundleHash: remoteSummary.bundleHash,
      baselineBundleHash: null,
      hasExecutableAssets: false,
      detail: "缺少 .pull-baseline 记录",
    });
  }
  if (baseline.bundleHash !== localHash) {
    return toOutcome({
      slug,
      status: "skipped-local-dirty",
      localBundleHash: localHash,
      remoteBundleHash: remoteSummary.bundleHash,
      baselineBundleHash: baseline.bundleHash,
      hasExecutableAssets: false,
      detail: "本地内容与拉取基线不一致",
    });
  }

  let pkg: SkillPackageRemotePackage | null;
  try {
    pkg = await args.remote.get(slug);
  } catch (error) {
    const status = classifyAutoRefreshFailure(error);
    return toOutcome({
      slug,
      status,
      localBundleHash: localHash,
      remoteBundleHash: remoteSummary.bundleHash,
      baselineBundleHash: baseline.bundleHash,
      hasExecutableAssets: false,
      detail:
        status === "skipped-offline"
          ? "云端不可用（网络或未登录）"
          : toErrorMessage(error),
    });
  }
  if (!pkg) {
    return toOutcome({
      slug,
      status: "skipped-offline",
      localBundleHash: localHash,
      remoteBundleHash: remoteSummary.bundleHash,
      baselineBundleHash: baseline.bundleHash,
      hasExecutableAssets: false,
      detail: "云端已没有该技能包",
    });
  }

  const manifest: SkillPackageManifest = pkg.manifest;
  const declaredHash = manifest.bundleHash;
  const recomputed = computeSkillBundleHash(
    manifest.files.map((file) => ({
      path: file.path,
      sha256: file.sha256,
      size: file.size,
    })),
  );
  if (
    recomputed !== declaredHash ||
    declaredHash !== remoteSummary.bundleHash
  ) {
    return toOutcome({
      slug,
      status: "skipped-error",
      localBundleHash: localHash,
      remoteBundleHash: remoteSummary.bundleHash,
      baselineBundleHash: baseline.bundleHash,
      hasExecutableAssets: false,
      detail: "云端 manifest 的 bundleHash 自校验失败",
    });
  }

  // 防"静默升级成可执行包"：不复用列表摘要的布尔位，按 manifest 文件清单重算。
  if (
    manifest.hasExecutableAssets === true ||
    detectHasExecutableAssets(manifest.files)
  ) {
    return toOutcome({
      slug,
      status: "update-available-script-locked",
      localBundleHash: localHash,
      remoteBundleHash: declaredHash,
      baselineBundleHash: baseline.bundleHash,
      hasExecutableAssets: true,
      detail: "云端新版含脚本/可执行资源",
    });
  }

  const materialized = materializeSkillPackageToDir({
    skillsRoot,
    slug,
    bundleHash: declaredHash,
    files: pkg.files.map((file) => ({
      path: file.path,
      sha256: file.sha256,
      encoding: file.encoding,
      content: file.content,
    })),
    now: args.now,
  });
  if (!materialized.ok) {
    return toOutcome({
      slug,
      status: "skipped-error",
      localBundleHash: localHash,
      remoteBundleHash: declaredHash,
      baselineBundleHash: baseline.bundleHash,
      hasExecutableAssets: false,
      detail: `物化失败(${materialized.reason}): ${materialized.detail}`,
    });
  }

  // 基线随行更新；`.trust-lock.json` 一律不碰（信任只由用户显式 give）。
  writePullBaseline(skillsRoot, {
    slug,
    bundleHash: declaredHash,
    pulledAt: args.now(),
    hasExecutableAssets: false,
    manifest,
  });

  return toOutcome({
    slug,
    status: "refreshed",
    localBundleHash: localHash,
    remoteBundleHash: declaredHash,
    baselineBundleHash: baseline.bundleHash,
    hasExecutableAssets: false,
  });
};

/**
 * run 启动前的安全包装：解析根目录与远端口、加超时、吞掉所有异常。
 *
 * 调用方约定：这是 run 的**准备阶段**钩子，必须在 run 启动（定格 bundleHash /
 * checkpoint pin）之前、且每轮 run 只调用一次；返回的 `notices` 由调用方原样打给
 * 用户，不得静默丢弃 `update-available-script-locked`。
 */
export async function runSkillAutoRefreshBeforeRun(
  args: {
    /** CLI argv（用于 `--server-url` / `--token` 解析），缺省 `[]`。 */
    args?: readonly string[];
    env?: NodeJS.ProcessEnv;
    homeDir?: string;
    /** 覆盖 skills root；缺省与 `nolo skill pull/trust` 完全同根。 */
    skillsRoot?: string;
    remote?: SkillPackageRemotePort;
    fetchImpl?: typeof fetch;
    now?: () => number;
    timeoutMs?: number;
    /** 本次 run 已定格 bundleHash（C8）：为 true 时直接返回冻结报告。 */
    alreadyPinnedInRun?: boolean;
    slugs?: readonly string[];
  } = {},
): Promise<SkillAutoRefreshReport> {
  const env = args.env ?? process.env;
  let skillsRoot: string;
  try {
    skillsRoot =
      args.skillsRoot ??
      resolveSkillsRoot({
        env,
        ...(args.homeDir ? { homeDir: args.homeDir } : {}),
      });
  } catch {
    return {
      skillsRoot: "",
      skipped: "no-local-skills",
      outcomes: [],
      notices: [],
    };
  }

  const base = (
    skipped: SkillAutoRefreshSkipReason,
  ): SkillAutoRefreshReport => ({
    skillsRoot,
    skipped,
    outcomes: [],
    notices: [],
  });

  if (args.alreadyPinnedInRun === true) return base("already-pinned");

  // 隐式 HTTP 请求只在两种情况下被禁止：单测环境（`bun test` 会设 NODE_ENV=test）与
  // 用户显式关停（`NOLO_SKILL_AUTO_REFRESH=off`）。显式注入 `remote` 的调用（含本模块
  // 单测、宿主预置端口）完全不受影响——否则一个隐式请求就会污染既有用例并拖慢全量。
  if (
    args.remote === undefined &&
    (isTestProcess(env) ||
      isAutoRefreshDisabled(env) ||
      isAutoRefreshDisabled(process.env))
  ) {
    return base("disabled");
  }

  let remote = args.remote;
  if (!remote) {
    try {
      const context = resolveCliContext(
        [...(args.args ?? [])],
        env as NodeJS.ProcessEnv,
      );
      remote = createHttpSkillPackageRemote({
        serverUrl: context.serverUrl,
        authToken: context.authToken,
        ...(args.fetchImpl ? { fetchImpl: args.fetchImpl } : {}),
      });
    } catch {
      // 未登录：静默跳过，不影响 run。
      return base("not-authenticated");
    }
  }

  const timeoutMs =
    typeof args.timeoutMs === "number" && args.timeoutMs > 0
      ? args.timeoutMs
      : DEFAULT_SKILL_AUTO_REFRESH_TIMEOUT_MS;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<SkillAutoRefreshReport>((resolve) => {
    timer = setTimeout(() => resolve(base("timeout")), timeoutMs);
    // 不要让定时器拖住进程退出（CLI 前台 run 结束即退）。
    (timer as { unref?: () => void }).unref?.();
  });

  try {
    return await Promise.race([
      refreshLocalSkillPackages({
        skillsRoot,
        remote,
        ...(args.now ? { now: args.now } : {}),
        ...(args.slugs ? { slugs: args.slugs } : {}),
      }),
      timeout,
    ]);
  } catch {
    // 兜底：自动刷新永不让 run 启动失败。
    return base("remote-unavailable");
  } finally {
    if (timer) clearTimeout(timer);
  }
}
