import { getHostRuntimeExecutable, initializeHostRuntimeIdentity, isAgentRuntimeHostCommand } from "./agentRunProtocol";
import { runCliCommandWithSyncDrain } from "./client/cliExitSync";
import { exitCliAfterOutputDrain } from "./client/cliOutputDrain";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { initializeDiagnostics, detectMode } from "./diagnostics";
import { isCompiledBinary } from "./cliEnvHelpers";

// —— 阶段 0 / Slice 1：诊断先行 ——
// 在任何应用模块顶层代码可能缓存 console 引用之前，完成模式判定 + console bridge。
// 诊断初始化绝不抛（内部已降级），但要保证同步完成后再动 import 应用本体。
const cliArgs = process.argv.slice(2);
if (isAgentRuntimeHostCommand(cliArgs, Boolean(process.stdin.isTTY))) initializeHostRuntimeIdentity();
const diagnostics = initializeDiagnostics(detectMode(cliArgs, process.env), process.env);
const logger = diagnostics.logger;

// 内部 authority-broker 子进程早分流：跳过 i18n / updater / version notice 等 CLI UI 模块，
// 避免常驻 supervisor 与 worker 进程白白加载整棵 CLI 顶层依赖树。
function handleCliFatalError(error: unknown): never {
  // fatal path：终端恢复在后续 slice 处理；此处直接写 stderr 原始流
  // （bridge 已拦 console，诊断文件/ring 也已通过 logger.fatal 落盘）。
  try {
    logger.fatal("unhandled error in CLI main", error);
  } catch { /* */ }
  try {
    const msg = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    process.stderr.write(`${msg}\n`);
  } catch {
    try { process.stderr.write("fatal: unhandled error\n"); } catch { /* */ }
  }
  process.exit(70);
}

const isInternalBrokerProcess =
  cliArgs[0] === "__authority-broker" || cliArgs[0] === "__authority-broker-supervise";

if (isInternalBrokerProcess) {
  try {
    const mod = await import("./cliAuthorityBrokerProcess");
    if (cliArgs[0] === "__authority-broker") {
      await mod.runCliAuthorityBrokerProcess(cliArgs.slice(1));
    } else {
      await mod.superviseCliAuthorityBrokerProcess(cliArgs.slice(1));
    }
  } catch (error) {
    handleCliFatalError(error);
  }
} else {
  await runStandardCliEntrypoint();
}

async function runStandardCliEntrypoint(): Promise<void> {
const [
  { readPackageInfo },
  { getWindowsUpdateStatus },
  { formatVersionChangeNotice, takeVersionChangeNotice },
  { initCliLocale, t },
] = await Promise.all([
  import("./updateCommands"),
  import("./windowsSelfUpdate"),
  import("./versionChangeNotice"),
  import("./i18n"),
]);

if (process.platform === "win32") {
  // `nolo update status` is a lightweight diagnostic that must answer even
  // while an update is blocking normal startup. Resolve it before the startup
  // guard and without importing any application/DB modules.
  if (cliArgs[0] === "update" && cliArgs[1] === "status") {
    const report = getWindowsUpdateStatus(process.env, {
      currentVersion: readPackageInfo().version,
    });
    process.stdout.write(`${report.text}\n`);
    process.exit(0);
  }

  // `nolo -v` / `nolo --version` are the primary way to verify an update's
  // result. They must answer even while an update blocks normal startup, so
  // resolve them before the guard with the same output the dispatcher prints.
  if (cliArgs.length === 1 && (cliArgs[0] === "-v" || cliArgs[0] === "--version")) {
    const info = readPackageInfo();
    process.stdout.write(`${info.name} ${info.version}\n`);
    process.exit(0);
  }

  // 2026-10-27 减法：删除启动门禁。
  // 更新失败不再阻塞 `nolo` 启动——旧版本目录保持可用，更新只在下次启动生效。
  // 依据：安装走独立版本目录（managedRoot/<version>-<updateId>）+ 切换入口，
  // 不原地覆盖正在使用的版本，因此"等所有 nolo 进程退出"这个前提本身不成立。
}

// 子命令与 TUI 共享早期 locale 初始化，使 CLI 子命令路径也能按环境变量 (NOLO_LANG / LANG / LC_ALL) 获得正确文案。
// 兜底传 "en"：这些输出在 i18n 之前一直是硬编码英文，zh 兜底会让 LANG=C.UTF-8（Docker/CI 默认）或无 LANG 的用户
// 从英文变中文，属于回归。TUI 侧沿用 initCliLocale 的 zh 默认，行为不变。
initCliLocale(process.env, "en");

const CLI_DIR = isCompiledBinary()
  ? dirname(getHostRuntimeExecutable())
  : dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(CLI_DIR, "..", "..");
const SCRIPT_DIR = join(ROOT_DIR, "scripts");
const packageInfo = readPackageInfo();

// 版本变化提示：只保存一个版本号，不参与启动门禁。
// 仅在交互终端、且不是版本查询 / 机器输出 / update 这类脚本用途时打扰一次。
const isScriptLikeArgs =
  cliArgs[0] === "update" ||
  cliArgs[0] === "-v" ||
  cliArgs[0] === "--version" ||
  cliArgs.includes("--json");
if (process.stdout.isTTY && !isScriptLikeArgs) {
  const change = takeVersionChangeNotice(packageInfo.version);
  if (change) {
    process.stderr.write(
      `${formatVersionChangeNotice(change)}\n`,
    );
  }
}

const args = cliArgs;

async function runScript(script: string, forwardedArgs: string[], env: NodeJS.ProcessEnv) {
  const { spawnProcess } = await import("./processSpawn");
  const scriptPath = join(SCRIPT_DIR, script);
  const proc = spawnProcess({
    cmd: [process.execPath, scriptPath, ...forwardedArgs],
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    env,
  });
  return proc.exited;
}

/** TUI pulls agentRun → localRuntimeAdapter graph; only load when launching interactive shell. */
async function launchTuiWorkspace(args: { scriptDir: string; env: NodeJS.ProcessEnv }) {
  const [
    { startTuiWorkspace },
    { createTuiSummaryLlmCaller },
    { setCliAutoCompactionSummaryFallback },
  ] = await Promise.all([
    import("./tui/readlineWorkspace"),
    import("./client/tuiSummaryLlmCaller"),
    import("./client/localRuntimeAdapter"),
  ]);
  // 自动压缩：已登录且余额为正先走平台默认 Flash；否则用当前 text-only provider。
  // 仅明确用户平台余额不足允许 current 一次；上游失败/超时/空摘要不切换。
  // 不覆盖共享自动 60s 总预算；与手动 /compact 的 120s 实例独立。
  setCliAutoCompactionSummaryFallback(
    createTuiSummaryLlmCaller(args.env, { platformPrimary: true }),
  );
  const compiled = isCompiledBinary();
  let restartState: Parameters<(typeof import("./tui/tuiRestart"))["buildRestartEnv"]>[1] | undefined;
  await startTuiWorkspace({
    ...args,
    requestRestart: state => { restartState = state; },
    // Manual /compact owns the same routed policy, including current text-only fallback.
  });
  if (restartState) {
    const { buildRestartEnv, buildRestartArgv, captureRestartExecutable, replaceTuiProcess } = await import("./tui/tuiRestart");
    const restartEnv = buildRestartEnv(args.env, restartState);
    const executable = compiled
      ? captureRestartExecutable(process.execPath, process.argv0)
      : process.execPath;
    const argv = buildRestartArgv({
      executable,
      compiled,
      execArgv: process.execArgv,
      entrypoint: compiled ? executable : fileURLToPath(import.meta.url),
    });
    // Cleanup has restored the terminal; a failed replacement must never
    // spawn another process or replay input.
    replaceTuiProcess(executable, argv, restartEnv);
  }
}

async function main(): Promise<void> {
  // 应用本体动态 import：bridge 装好后才执行应用模块顶层代码。
  const {
    createCliRuntimeContext, findUnmatchedCommandArgIndex, isCommandGroup, looksLikeDaemonShortcut,
    renderHelpText, resolveCommand, runResolvedCommand,
  } = await import("./commandRegistry");
  const { buildCliRuntimeEnv, loadProfileConfig } = await import("./client/profileConfig");
  const { resolveTuiLaunchMode } = await import("./runtimeModeArgs");

  const runtimeEnv = {
    ...buildCliRuntimeEnv(process.env, loadProfileConfig()),
    NOLO_CLI_VERSION: packageInfo.version,
  };

  const runtimeContext = createCliRuntimeContext({
    env: runtimeEnv,
    scriptDir: SCRIPT_DIR,
    entrypointPath: isCompiledBinary() ? getHostRuntimeExecutable() : fileURLToPath(import.meta.url),
    packageInfo,
  });

  if (args.length === 0) {
    if (process.stdin.isTTY) {
      await launchTuiWorkspace({ scriptDir: SCRIPT_DIR, env: runtimeEnv });
    } else {
      // 帮助文本是**用户请求的数据**而非诊断——直接写 stdout，
      // 不经过诊断管线（bridge 已拦 console.log）。
      process.stdout.write(`${renderHelpText()}\n`);
    }
    process.exit(0);
  }

  const tuiLaunchMode = resolveTuiLaunchMode(args);
  if (tuiLaunchMode.shouldStartTui) {
    await launchTuiWorkspace({
      scriptDir: SCRIPT_DIR,
      env: { ...runtimeEnv, ...tuiLaunchMode.envPatch },
    });
    process.exit(0);
  }

  const commandArgs = looksLikeDaemonShortcut(args) ? ["daemon", ...args] : args;
  const command = resolveCommand(commandArgs);
  if (!command) {
    const [group = ""] = args;
    const unmatchedIndex = findUnmatchedCommandArgIndex(args);
    const unmatched = args[unmatchedIndex];
    // Only echo the command path through the mismatch or the option name, not its values.
    const error = unmatched?.startsWith("-")
      ? t("cliUnknownOption", unmatched.split("=", 1)[0] ?? unmatched)
      : t("cliUnknownCommand", args.slice(0, unmatchedIndex + 1).join(" "));
    const hint = t("cliCommandHelpHint", isCommandGroup(group) ? `${group} --help` : "--help");
    process.stderr.write(`${error}\n${hint}\n`);
    return exitCliAfterOutputDrain(1);
  }

  await runCliCommandWithSyncDrain(
    () => runResolvedCommand(command, commandArgs, runtimeContext, { runScript }),
    { exit: exitCliAfterOutputDrain, output: process.stderr },
  );
  throw new Error("CLI exit unexpectedly returned");
}

main().catch(handleCliFatalError);
}
