import { spawnSync as nodeSpawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { isPidGone, type RunRecord } from "../agentRunControl";
import type { TuiState } from "./sessionTypes";
import { leaveAltScreen } from "./tuiRawInput";

/** Restart is an idle-only process replacement, never a task migration. */
export function getRestartBlocker(state: TuiState, checks: {
  supported: boolean; activeProcesses: boolean; activeRuns: boolean;
}): string | undefined {
  if (!checks.supported) return "当前宿主不支持原地重启。";
  if (checks.activeProcesses || checks.activeRuns) return "后台任务仍在运行或状态未确认，不能重启；请等待任务结束。";
  if (state.attachedImages.length || state.attachedDocs.length || state.attachedSkills.length ||
      state.pendingCwdNotice || state.pendingTranscripts?.length || state.pendingChildRunNotices?.length || state.pendingProcessNotices?.length) {
    return "有未发送附件或待处理通知，不能重启；请先处理。";
  }
  return undefined;
}

export function buildRestartEnv(env: NodeJS.ProcessEnv, state: TuiState): NodeJS.ProcessEnv {
  return {
    ...env,
    // Override the startup snapshot, including an empty value after revocation.
    // Omitting the key would let the next process inherit stale grants.
    NOLO_PERMISSION_GRANTS: (["local", "remote"] as const)
      .filter(bucket => state.permissionGrants?.[bucket] === true).join(","),
    NOLO_CWD: state.cwd,
    NOLO_AGENT: state.agentKey,
    NOLO_AGENT_NAME: state.agentName,
    NOLO_SERVER: state.serverUrl,
    NOLO_RUNTIME_MODE: state.runtimeMode,
    NOLO_DIALOG_ID: state.dialogId ?? "",
    NOLO_DIALOG_KEY: state.dialogKey ?? "",
    NOLO_DIALOG: state.dialogLabel,
    NOLO_TUI_RESTART: "1",
  };
}

/** Orphaned is terminal; old dead running records must not permanently lock restart.
 * Read-only: restart never settles records or signals a worker (signal 0 only).
 */
export function hasRestartBlockingRuns(records: RunRecord[], pidGone = isPidGone): boolean {
  return records.some(run => run.status === "running" &&
    (typeof run.pid !== "number" || run.pid <= 0 || !pidGone(run.pid)));
}

export function buildRestartArgv(args: {
  executable: string; compiled: boolean; entrypoint: string; execArgv: string[];
}): string[] {
  // TUI entry flags describe the original launch, not the current session. In
  // particular --local/--server must not override the restored runtime mode.
  return args.compiled ? [args.executable, "tui"]
    : [args.executable, ...args.execArgv, args.entrypoint, "tui"];
}

export type ReplaceTuiProcessDeps = {
  platform?: NodeJS.Platform;
  execve?: (file: string, args: string[], env: NodeJS.ProcessEnv) => void;
  spawnSync?: (
    file: string,
    args: string[],
    options: { stdio: "inherit"; env: NodeJS.ProcessEnv; windowsHide: boolean },
  ) => { status: number | null; signal: NodeJS.Signals | null; error?: Error };
  exit?: (code: number) => never;
  releaseTerminal?: () => void;
};

export function isRestartSupported(
  platform: NodeJS.Platform = process.platform,
  hasExecve: boolean = typeof process.execve === "function",
): boolean {
  return platform === "win32" || hasExecve;
}

function isExecveUnavailableError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM"
  );
}

function defaultReleaseTerminal(): void {
  try {
    leaveAltScreen(process.stdout);
  } catch {
    /* best-effort terminal handoff */
  }
  if (process.stdin.isTTY) {
    try {
      process.stdin.setRawMode?.(false);
    } catch {
      /* best-effort raw mode reset */
    }
  }
  try {
    process.stdin.pause();
  } catch {
    /* best-effort stdin pause */
  }
}

function wrapRestartError(env: NodeJS.ProcessEnv, error: unknown): Error {
  return new Error(
    `原地重启失败；未启动新进程。对话 ${env.NOLO_DIALOG_ID || "(new)"}；cwd ${env.NOLO_CWD}；${String(error)}`,
    { cause: error },
  );
}

export function replaceTuiProcess(
  executable: string,
  argv: string[],
  env: NodeJS.ProcessEnv,
  execveOrDeps?:
    | ((file: string, args: string[], env: NodeJS.ProcessEnv) => void)
    | ReplaceTuiProcessDeps,
): void {
  const explicitExecve = typeof execveOrDeps === "function" ? execveOrDeps : execveOrDeps?.execve;
  const deps: ReplaceTuiProcessDeps =
    typeof execveOrDeps === "function" ? { execve: execveOrDeps } : (execveOrDeps ?? {});
  const platform = deps.platform ?? process.platform;
  const execveFn = explicitExecve ?? process.execve;
  const spawnSyncFn = deps.spawnSync ?? nodeSpawnSync;
  const exitFn = deps.exit ?? ((code: number) => process.exit(code));
  const releaseTerminal = deps.releaseTerminal ?? defaultReleaseTerminal;

  const runSpawnFallback = () => {
    releaseTerminal();
    const spawnArgs = argv.slice(1);
    const result = spawnSyncFn(executable, spawnArgs, {
      stdio: "inherit",
      env,
      windowsHide: false,
    });
    if (result.error) {
      throw wrapRestartError(env, result.error);
    }
    exitFn(result.status ?? 0);
  };

  // On Windows, process.execve is unavailable (Bun/Node throw
  // ERR_FEATURE_UNAVAILABLE_ON_PLATFORM). Hand off the terminal cleanly and
  // spawn the replacement process synchronously unless the caller explicitly
  // injected an execve implementation.
  if (!explicitExecve && (platform === "win32" || typeof execveFn !== "function")) {
    runSpawnFallback();
    return;
  }

  try {
    execveFn!(executable, argv, env);
  } catch (error) {
    if (isExecveUnavailableError(error)) {
      runSpawnFallback();
      return;
    }
    throw wrapRestartError(env, error);
  }
}

/** Capture only an invocation path proven to name this binary at startup.
 * Preserve that path (not its realpath) so an installer can swap its symlink.
 */
export function captureRestartExecutable(executable: string, invocation: string,
  lookup: (name: string) => string | null = name => Bun.which(name),
  realpath: (path: string) => string = realpathSync,
): string {
  const candidate = isAbsolute(invocation) ? invocation
    : (invocation.includes("/") || invocation.includes("\\")) ? resolve(invocation) : lookup(invocation);
  try {
    if (candidate && realpath(candidate) === realpath(executable)) return candidate;
  } catch { /* Unverifiable invocation: retain the known executable. */ }
  return executable;
}
