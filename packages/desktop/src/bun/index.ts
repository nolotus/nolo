import "agent-runtime/agentRunHostBootstrap";
import { homedir } from "node:os";
import { existsSync, readFileSync } from "node:fs";
import type { Readable, Writable } from "node:stream";
import { resolve, join, dirname } from "node:path";
import { createServer } from "node:net";
import { spawn, type ChildProcess } from "node:child_process";
import {
  armHardExitWatchdog,
  armParentDeathWatch,
  resolveQuitWatchdogExitPlan,
  stopServerChildTree,
  type ServerChildStopOutcome,
} from "./serverChildLifecycle";
import {
  classifyServerChildExit,
  controlServerChildProcess,
  DESKTOP_HOST_IPC_TOKEN_ENV,
  DESKTOP_HOST_IPC_URL_ENV,
  probeServerChildUpdateReady,
  queryServerChildProcesses,
  startDesktopHostIpcServer,
  type DesktopHostIpcServerHandle,
} from "./desktopHostIpc";
import { fileURLToPath } from "node:url";
import { dlopen } from "bun:ffi";
import { isRecord } from "core/isRecord";
import { isLoopbackHostname } from "core/localOrigins";
import { parseDesktopStartupFlags } from "core/desktop/desktopAutostartTypes";
import {
  buildDesktopUpdateShutdownStatusEntry,
  writeDesktopUpdateShutdownStatus,
} from "core/desktop/desktopUpdateShutdownStatus";
import { syncInitialCefLayout } from "./desktopInitialCefLayout";
import {
  resolveInitialWindowFrame,
  savePersistedWindowState,
} from "./desktopWindowState";
import {
  resolveDesktopChannelDir,
  resolveDesktopDataRoot,
  resolveDesktopPublicDir,
  findMonorepoRoot,
} from "./runtimePaths";
import { ensureLinuxDesktopEntry } from "./linuxDesktopEntry";
import { reviewDesktopBrowserAction } from "./desktopAccountActionGuard";
import { createNoloBrowserController } from "./noloBrowserWindow";
import {
  NOLO_DESKTOP_BROWSER_DEFAULT_PORT,
  startNoloBrowserRpcServer,
  type NoloBrowserRpcServerHandle,
} from "./noloBrowserRpc";
import {
  acquireDesktopInstanceLock,
  DESKTOP_SECOND_INSTANCE_EXIT_CODE,
  generateDesktopFocusToken,
  requestDesktopInstanceFocus,
  startDesktopFocusServer,
  type DesktopFocusServer,
} from "./singleInstanceLock";
import {
  primeElectrobunInstallMetadata,
  resolveDesktopChannel,
} from "./electrobunInstallMetadata";
import { resolveDesktopWindowTitle } from "./desktopWindowTitle";
import { migrateLegacyDesktopChannelData } from "./desktopDataDirMigration";
import { bootstrapDesktopAuthorityStorage } from "./desktopSqliteBootstrap";
import { createRotatingDesktopLogWriter } from "./desktopFileLogger";
import { resolveDesktopMenuMode } from "./desktopMenuMode";
import {
  resolveDesktopWindowCommandDecision,
  type DesktopWindowCommandAction,
} from "./desktopWindowCommandRouter";
import {
  resolveDesktopTrayIconPath,
  setupDesktopTrayAndShortcuts,
  type DesktopTrayAndShortcutsHandle,
} from "./desktopTrayAndShortcuts";
import {
  setupDesktopNotificationsAndDock,
  type DesktopNotificationsAndDockHandle,
} from "./desktopNotificationsAndDock";

const desktopEntrypointArgs = process.argv.slice(2);
const desktopStartupFlags = parseDesktopStartupFlags(desktopEntrypointArgs);
const EXTERNAL_READER_CHILD_REQUEST_ENV = "NOLO_EXTERNAL_READER_CHILD_REQUEST";

const DESKTOP_CLI_COMMAND_ROOTS = new Set([
  "agent",
  "auth",
  "dialog",
  "doc",
  "doctor",
  "skill-doc",
  "space",
  "table",
  "whoami",
]);

if (DESKTOP_CLI_COMMAND_ROOTS.has(desktopEntrypointArgs[0] ?? "")) {
  const [
    { createCliRuntimeContext, resolveCommand, runResolvedCommand },
    { buildCliRuntimeEnv, loadProfileConfig },
  ] = await Promise.all([
    import("../../../../packages/cli/commandRegistry"),
    import("agent-runtime/profileConfig"),
  ]);
  const command = resolveCommand(desktopEntrypointArgs);
  if (!command) {
    console.error(`Unknown desktop CLI command: ${desktopEntrypointArgs.join(" ")}`);
    process.exit(1);
  }
  const runtimeEnv = buildCliRuntimeEnv(process.env, loadProfileConfig());
  const runtimeContext = createCliRuntimeContext({
    env: runtimeEnv,
    scriptDir: join(dirname(fileURLToPath(import.meta.url)), "../../../../scripts"),
    entrypointPath: fileURLToPath(import.meta.url),
    packageInfo: {
      name: "nolo-desktop",
      version: process.env.NOLO_DESKTOP_VERSION || "0.0.0",
    },
  });
  const exitCode = await runResolvedCommand(command, desktopEntrypointArgs, runtimeContext, {
    runScript: async (script, forwardedArgs, env) => {
      const scriptPath = join(runtimeContext.scriptDir, script);
      const proc = Bun.spawn({
        cmd: [process.execPath, scriptPath, ...forwardedArgs],
        stdin: "ignore",
        stdout: "inherit",
        stderr: "inherit",
        env,
      });
      return proc.exited;
    },
  });
  process.exit(exitCode);
}

if (desktopEntrypointArgs[0] === "connect") {
  const { runMachineConnectCommand } = await import("../../../../packages/cli/machineCommands");
  const exitCode = await runMachineConnectCommand(desktopEntrypointArgs.slice(1));
  process.exit(exitCode);
}

if (
  desktopEntrypointArgs[0] === "__authority-broker" ||
  desktopEntrypointArgs[0] === "__authority-broker-supervise"
) {
  try {
    const brokerModule = await import("../../../../packages/cli/cliAuthorityBrokerProcess");
    if (desktopEntrypointArgs[0] === "__authority-broker") {
      await brokerModule.runCliAuthorityBrokerProcess(desktopEntrypointArgs.slice(1), {
        waitForClose: true,
      });
    } else {
      await brokerModule.superviseCliAuthorityBrokerProcess(desktopEntrypointArgs.slice(1));
    }
    process.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  } catch (error) {
    console.error(`[desktop] internal ${desktopEntrypointArgs[0]} failed`, error);
    process.exit(70);
  }
}

if (desktopEntrypointArgs[0]?.startsWith("__")) {
  console.error(`[desktop] unknown internal command: ${desktopEntrypointArgs[0]}`);
  process.exit(1);
}

// Phase 3 note:
// Desktop still boots the shared Bun server entry as a transition strategy.
// Long term this should narrow into a smaller desktop runtime entry that keeps:
// - page/static entry
// - desktop updater bridge
// - local file / native tool bridges
// while leaving remote business authority outside the embedded runtime.

const SERVER_PORT_BASE = Number(process.env.NOLO_DESKTOP_SERVER_PORT ?? 3233);
const EXECUTABLE_DIR = dirname(process.execPath);
const PACKAGED_RESOURCES_DIR = resolve(EXECUTABLE_DIR, "../Resources");

/** Point local agent codeSearch/globFiles at packaged ripgrep (pre-build ensures vendor binary). */
const resolveAndApplyBundledRipgrepEnv = () => {
  if (process.env.NOLO_BUNDLED_RG?.trim()) return;
  const binaryName = process.platform === "win32" ? "rg.exe" : "rg";
  const candidates = [
    join(PACKAGED_RESOURCES_DIR, "app", "bin", binaryName),
    join(PACKAGED_RESOURCES_DIR, "bin", binaryName),
    // Electrobun may nest under Contents/Resources differently in some channels.
    join(EXECUTABLE_DIR, "bin", binaryName),
    join(EXECUTABLE_DIR, "../bin", binaryName),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      process.env.NOLO_BUNDLED_RG = candidate;
      console.log(`[desktop] bundled ripgrep: ${candidate}`);
      return;
    }
  }
};
resolveAndApplyBundledRipgrepEnv();

const formatConsoleArg = (arg: unknown) => {
  if (typeof arg === "string") return arg;
  if (arg instanceof Error) return arg.stack ?? `${arg.name}: ${arg.message}`;
  try {
    return JSON.stringify(arg);
  } catch {
    return String(arg);
  }
};

const resolveDesktopDiagnosticLogPath = () =>
  process.env.NOLO_DESKTOP_LOG_PATH?.trim() ||
  join(resolveDesktopDataRoot(), "chat.nolo.desktop", "desktop.log");

const installDesktopFileLogger = () => {
  if (process.env.NOLO_DESKTOP_FILE_LOG === "0") return;

  try {
    const logPath = resolveDesktopDiagnosticLogPath();
    const appendLogLine = createRotatingDesktopLogWriter({ logPath });
    const writeLine = (level: string, args: unknown[]) => {
      appendLogLine(
        `${new Date().toISOString()} ${level} ${args.map(formatConsoleArg).join(" ")}\n`,
      );
    };
    const originalLog = console.log.bind(console);
    const originalWarn = console.warn.bind(console);
    const originalError = console.error.bind(console);

    console.log = (...args: unknown[]) => {
      writeLine("INFO", args);
      originalLog(...args);
    };
    console.warn = (...args: unknown[]) => {
      writeLine("WARN", args);
      originalWarn(...args);
    };
    console.error = (...args: unknown[]) => {
      writeLine("ERROR", args);
      originalError(...args);
    };

    console.log(`[desktop] diagnostic file log ${logPath}`);
  } catch (error) {
    console.error("[desktop] failed to install file logger", error);
  }
};

const formatDiagnosticError = (error: unknown) => {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      stack: error.stack,
    };
  }
  return {
    name: typeof error,
    message: String(error),
  };
};

/** Phase error shape for desktopDiag: name/message only (no stack, no secrets). */
const formatPhaseError = (error: unknown) => {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
    };
  }
  return {
    name: typeof error,
    message: String(error),
  };
};

const DESKTOP_DIAG_SENSITIVE_KEY =
  /token|cookie|password|secret|authorization|api[_-]?key|session|credential/i;

const sanitizeDesktopDiagValue = (key: string, value: unknown): unknown => {
  if (DESKTOP_DIAG_SENSITIVE_KEY.test(key)) return undefined;
  if (value instanceof Error) return formatPhaseError(value);
  if (typeof value === "string" && /^https?:\/\//i.test(value)) {
    try {
      return new URL(value).origin;
    } catch {
      return value;
    }
  }
  if (isRecord(value)) {
    const nested: Record<string, unknown> = {};
    for (const [nestedKey, nestedValue] of Object.entries(value as Record<string, unknown>)) {
      if (DESKTOP_DIAG_SENSITIVE_KEY.test(nestedKey)) continue;
      if (
        typeof nestedValue === "string" ||
        typeof nestedValue === "number" ||
        typeof nestedValue === "boolean" ||
        nestedValue == null
      ) {
        if (typeof nestedValue === "string" && /^https?:\/\//i.test(nestedValue)) {
          try {
            nested[nestedKey] = new URL(nestedValue).origin;
          } catch {
            nested[nestedKey] = nestedValue;
          }
        } else {
          nested[nestedKey] = nestedValue;
        }
      } else if (nestedValue instanceof Error) {
        nested[nestedKey] = formatPhaseError(nestedValue);
      } else {
        nested[nestedKey] = String(nestedValue);
      }
    }
    return nested;
  }
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    value == null
  ) {
    return value;
  }
  return String(value);
};

const sanitizeDesktopDiagExtra = (
  extra?: Record<string, unknown>,
): Record<string, unknown> | undefined => {
  if (!extra) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(extra)) {
    if (key === "level") continue;
    const sanitized = sanitizeDesktopDiagValue(key, value);
    if (sanitized !== undefined) out[key] = sanitized;
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

/** Boot-relative clock for structured phase logs (`ms=`). */
let desktopBootStartedAt = Date.now();
/** Last phase entered; attached to fatal handlers for failure localization. */
let desktopCurrentPhase = "boot:start";
/**
 * Flips to true once the desktop runtime has finished booting and is serving.
 * Deliberately a plain boolean, NOT derived from desktopCurrentPhase: the
 * uncaughtException/unhandledRejection handlers call desktopDiag("boot:error")
 * BEFORE deciding fate, and desktopDiag overwrites desktopCurrentPhase — so a
 * phase-string comparison inside those handlers would always see "boot:error"
 * and never fire (dead guard). This flag is only ever set to true, never
 * mutated by desktopDiag.
 */
let isDesktopBootReady = false;

type DesktopDiagLevel = "info" | "warn" | "error";

/**
 * Structured desktop startup diagnostic.
 * Format (console → file logger): `[desktop:phase] phase=<name> ms=<bootElapsed> <message> {optional json}`
 * Always best-effort; never throws. Prefer this over ad-hoc console lines for stage boundaries.
 */
const desktopDiag = (
  phase: string,
  message: string,
  extra?: Record<string, unknown> & { level?: DesktopDiagLevel },
) => {
  try {
    desktopCurrentPhase = phase;
    const level: DesktopDiagLevel =
      extra?.level === "error" || extra?.level === "warn" || extra?.level === "info"
        ? extra.level
        : "info";
    const ms = Date.now() - desktopBootStartedAt;
    const safeExtra = sanitizeDesktopDiagExtra(extra);
    const parts = [`[desktop:phase] phase=${phase}`, `ms=${ms}`, message];
    if (safeExtra) {
      try {
        parts.push(JSON.stringify(safeExtra));
      } catch {
        // ignore JSON failures
      }
    }
    const line = parts.join(" ");
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else console.log(line);
  } catch {
    // Keep diagnostics best-effort; never break startup because logging failed.
  }
};

const registerDesktopFatalDiagnostics = () => {
  process.on("uncaughtException", (error) => {
    // Snapshot BEFORE desktopDiag overwrites desktopCurrentPhase.
    const phaseAtFailure = desktopCurrentPhase;
    // Post-boot: a stray background error (e.g. a TypeError inside Bun's
    // internal postgres query resolution during a failed sync) must not kill
    // the whole desktop client — the window and its LevelDB state are fine,
    // and quitting on a background sync error just reads as "the client
    // crashed" to the user. Boot-time failures stay fatal (unknown startup
    // state is unsafe to serve).
    if (isDesktopBootReady) {
      desktopDiag("runtime:error", "uncaughtException after boot; continuing", {
        level: "warn",
        phaseAtFailure,
        error: formatPhaseError(error),
      });
      console.error(
        "[desktop non-fatal] uncaughtException after boot",
        formatDiagnosticError(error),
      );
      return;
    }
    desktopDiag("boot:error", "uncaughtException", {
      level: "error",
      phaseAtFailure,
      error: formatPhaseError(error),
    });
    console.error("[desktop fatal] uncaughtException", formatDiagnosticError(error));
    process.exit(1);
  });

  process.on("unhandledRejection", (reason) => {
    // Snapshot BEFORE desktopDiag overwrites desktopCurrentPhase.
    const phaseAtFailure = desktopCurrentPhase;
    // Same post-boot policy as uncaughtException: background async failures
    // (tool subprocess errors, remote-sync fetch failures) must not tear down
    // the desktop window. The tool/spawn allowlist below remains as extra
    // armor for the pre-boot window.
    if (isDesktopBootReady) {
      desktopDiag("runtime:error", "unhandledRejection after boot; continuing", {
        level: "warn",
        phaseAtFailure,
        error: formatPhaseError(reason),
      });
      console.error(
        "[desktop non-fatal] unhandledRejection after boot",
        formatDiagnosticError(reason),
      );
      return;
    }
    desktopDiag("boot:error", "unhandledRejection", {
      level: "error",
      phaseAtFailure,
      error: formatPhaseError(reason),
    });
    console.error("[desktop fatal] unhandledRejection", formatDiagnosticError(reason));
    // Tool/subprocess failures (e.g. missing `rg` on packaged PATH) must not
    // tear down the whole desktop window. Only hard-exit on uncaughtException.
    const message =
      reason instanceof Error
        ? reason.message
        : typeof reason === "string"
          ? reason
          : "";
    if (
      message.includes("Executable not found") ||
      message.includes("ENOENT") ||
      message.includes("spawn")
    ) {
      console.error(
        "[desktop] non-fatal unhandledRejection from tool/spawn — app continues",
      );
      return;
    }
    process.exit(1);
  });

  process.on("exit", (code) => {
    if (
      process.env.NOLO_X_READER_CHILD_REQUEST ||
      process.env.NOLO_XHS_READER_CHILD_REQUEST ||
      process.env[EXTERNAL_READER_CHILD_REQUEST_ENV]
    ) {
      return;
    }
    console.log(`[desktop] process exit code=${code}`);
  });
};

// Only the parent process owns desktop.log rotation; serverChild's stdout/stderr
// is already captured and written by the parent, avoiding duplicate lines and
// Windows EPERM/EBUSY rotation collisions.
if (process.env.NOLO_DESKTOP_SERVER_CHILD !== "1") {
  installDesktopFileLogger();
}
registerDesktopFatalDiagnostics();

if (process.env.NOLO_X_READER_CHILD_REQUEST) {
  const { readXPostWithBridge } = await import(
    "../../../../packages/integrations/x-reader/bridge/readXPostWithBridge"
  );
  const request = JSON.parse(
    Buffer.from(process.env.NOLO_X_READER_CHILD_REQUEST, "base64").toString("utf8"),
  );
  const result = await readXPostWithBridge(request.url, {
    keepOpen: request.keepOpen,
    profileDir: request.profileDir,
    headless: request.headless,
  });
  console.log(JSON.stringify(result));
  process.exit(result.ok ? 0 : 2);
}

if (process.env.NOLO_XHS_READER_CHILD_REQUEST) {
  const { readXhsProfileWithBridge, sanitizeXhsBridgeOptions } = await import(
    "../../../../packages/integrations/xhs-reader/bridge/readXhsProfileWithBridge"
  );
  const request = JSON.parse(
    Buffer.from(process.env.NOLO_XHS_READER_CHILD_REQUEST, "base64").toString("utf8"),
  );
  const result = await readXhsProfileWithBridge(
    sanitizeXhsBridgeOptions({
      url: request.url,
      maxScrollPages: request.maxScrollPages,
      includeComments: request.includeComments,
      maxCommentPagesPerNote: request.maxCommentPagesPerNote,
      minLikesForDetail: request.minLikesForDetail,
      minCommentsForCollect: request.minCommentsForCollect,
      extendedCollectionConsent: request.extendedCollectionConsent,
      headless: request.headless,
      timeoutMs: request.timeoutMs,
      collectionMode: request.collectionMode,
      assistedAction: request.assistedAction,
      maxAssistedSteps: request.maxAssistedSteps,
    }),
  );
  console.log(JSON.stringify(result));
  process.exit(result.ok ? 0 : 2);
}

// Future external reader providers should use EXTERNAL_READER_CHILD_REQUEST_ENV
// once there is more than one concrete provider bridge to dispatch.

import { DESKTOP_ENTRYPOINT_ENV_VAR } from "../../../../packages/agent-runtime/desktopRuntimeEntrypoint";

// Set the desktop entrypoint for tool executors that need to spawn CLI subcommands.
// This must be set before any server/runtime code runs.
process.env[DESKTOP_ENTRYPOINT_ENV_VAR] = join(import.meta.dir, "index.js");

// Resolve desktop process cwd before any server/runtime code runs.
// Priority: NOLO_DESKTOP_CWD env > user home dir (version.json present)
// > dev-mode monorepo root (walk-up) > leave cwd as electrobun default.
// In dev, version.json is absent so without this branch cwd stays at
// `.app/Contents/MacOS` — ugly to display and semantically wrong as the agent
// runtime workspace. Walking up to the monorepo root gives a short, correct
// cwd that is injected into `window.__NOLO_DESKTOP_CWD__` for the webview.
// Packaged builds used to chdir to EXECUTABLE_DIR, which made every execShell
// inherit the install dir (`...\Nolo Desktop\bin\` on Windows) and broke all
// relative paths; the user's home dir is the safer default workspace root.
// Electrobun resolves its FFI dylibs from `dirname(process.argv0)` and
// `process.cwd()`; the dev launcher spawns `./bun` (relative argv0), so once
// the chdir below runs, both dlopen candidates resolve against the NEW cwd
// and FFI init fails with "Electrobun FFI is unavailable". Absolutize argv0
// up-front so dylib resolution stays correct no matter where we chdir.
process.argv0 = resolve(process.argv0);

const desktopCwdOverride = process.env.NOLO_DESKTOP_CWD?.trim();
if (desktopCwdOverride) {
    process.chdir(desktopCwdOverride);
} else if (existsSync(join(PACKAGED_RESOURCES_DIR, "version.json"))) {
    process.chdir(homedir());
} else {
    const monorepoRoot = findMonorepoRoot([
        process.cwd(),
        EXECUTABLE_DIR,
        PACKAGED_RESOURCES_DIR,
    ]);
    if (monorepoRoot) {
        process.chdir(monorepoRoot);
    }
}

/**
 * 桌面启动时的 native host 自动安装（幂等）。这是 Firefox 用户免 CLI 的唯一入口：端点默认只装
 * Chrome，设置里的开关已随 DesktopRuntime 移除，此前只有 CLI/脚本能装 Firefox。
 * 失败不致命——只记日志，不能让桌面端起不来；根探测由 runtime 负责（打包后 import.meta.url
 * 指向 bundle 目录，不能拿来当 connector 根）。
 */
async function installNativeHostAtStartup(): Promise<void> {
  try {
    const { ensureNativeHostForDetectedBrowsers } = await import("desktop-runtime/entry");
    const ensured = ensureNativeHostForDetectedBrowsers({ env: process.env });
    const ready = ensured.installs.map((install) => install.browser).join(", ") || "none detected";
    if (ensured.skipped) {
      console.log(`[desktop] native host auto-install skipped: ${ensured.reason}`);
    } else if (ensured.errors.length > 0) {
      console.warn(
        `[desktop] native host ready for ${ready}; failed for ${ensured.errors
          .map((failure) => `${failure.browser} (${failure.message})`)
          .join(", ")}`,
      );
    } else {
      console.log(`[desktop] native host ready for: ${ready}`);
    }
  } catch (error) {
    console.warn("[desktop] native host auto-install failed", error);
  }
}

if (process.env.NOLO_DESKTOP_SERVER_CHILD === "1") {
  let childLocalConnector: { stop?: (reason?: string) => void } | undefined;
  // 父进程死亡（含被 TerminateProcess）时控制管道 EOF——立即自我了断，
  // 否则孤儿化的 server 子进程会一直占着安装目录镜像锁，更新 helper 干等。
  armParentDeathWatch(() => {
    console.log("[desktop server] parent process gone; exiting");
    childLocalConnector?.stop?.("parent-gone");
    process.exit(0);
  });
  // Windows 打包版 server 运行在子进程中，cwd 同样已切到 $HOME；必须在
  // bootstrapServer() 前预热 electrobun 安装元数据，否则 /api/desktop-updater
  // 读 Updater.localInfo.channel() 会因 ENOENT 永久返回 "Unsupported update channel"。
  try {
    const { Updater: childUpdater } = await import("electrobun/bun");
    const childPrime = await primeElectrobunInstallMetadata({
      executableDir: EXECUTABLE_DIR,
      packagedResourcesDir: PACKAGED_RESOURCES_DIR,
      updater: childUpdater,
    });
    if (childPrime.primed) {
      console.log(
        `[desktop server] primed electrobun install metadata channel=${childPrime.channel}`,
      );
    }
  } catch (error) {
    console.warn("[desktop server] failed to prime electrobun install metadata", error);
  }
  const { bootstrapServer } = await import("desktop-runtime/entry");
  const { registerDesktopLocalConnectorRunner } = await import(
    "../../../desktop-runtime/handlers/desktopLocalConnectorHandler"
  );
  registerDesktopLocalConnectorRunner(async (args, deps) => {
    const { runMachineConnectCommand } = await import("../../../cli/machineCommands");
    return runMachineConnectCommand(args, deps);
  });
  await bootstrapServer();
  await installNativeHostAtStartup();
  if (process.env.NOLO_DESKTOP_HEADLESS !== "1") {
    const { startDesktopLocalConnector } = await import("./localConnector");
    childLocalConnector = await startDesktopLocalConnector({
      channel: process.env.NOLO_DESKTOP_CHANNEL,
    });
  }
  await new Promise(() => {});
}

if (process.platform === "win32") {
  try {
    const shcore = dlopen("shcore.dll", {
      SetProcessDpiAwareness: {
        args: ["i32"],
        returns: "i32",
      },
    });
    const PROCESS_PER_MONITOR_DPI_AWARE = 2;
    const result = shcore.symbols.SetProcessDpiAwareness(PROCESS_PER_MONITOR_DPI_AWARE);
    console.log(`[desktop] SetProcessDpiAwareness result ${result}`);
  } catch (error) {
    console.error("[desktop] failed to set process DPI awareness", error);
  }
}

const electrobunApi = await import("electrobun/bun");
const {
  default: Electrobun,
  ApplicationMenu,
  BrowserWindow,
  PATHS,
  Screen,
  Updater,
} = electrobunApi;

// 必须在首次 `Updater.localInfo.channel()` 之前预热安装元数据（打包版 cwd 是
// $HOME，electrobun 读不到 `../Resources/version.json`；细节见
// electrobunInstallMetadata.ts）。
const installMetadataPrime = await primeElectrobunInstallMetadata({
  executableDir: EXECUTABLE_DIR,
  packagedResourcesDir: PACKAGED_RESOURCES_DIR,
  updater: Updater,
});
if (installMetadataPrime.primed) {
  console.log(
    `[desktop] primed electrobun install metadata channel=${installMetadataPrime.channel}`,
  );
}

type DesktopBrowserWindow = {
  webview: {
    executeJavascript: (js: string) => void;
    on: (
      name: "dom-ready" | "did-navigate" | "did-navigate-in-page" | "host-message",
      handler: (event: unknown) => void,
    ) => void;
  };
  close: () => void;
  show: () => void;
  minimize: () => void;
  unminimize: () => void;
  maximize: () => void;
  unmaximize: () => void;
  isMaximized: () => boolean;
  getFrame: () => { x: number; y: number; width: number; height: number };
  setFrame: (x: number, y: number, width: number, height: number) => void;
  setAlwaysOnTop: (alwaysOnTop: boolean) => void;
  isAlwaysOnTop: () => boolean;
  setVisibleOnAllWorkspaces: (visibleOnAllWorkspaces: boolean) => void;
  isVisibleOnAllWorkspaces: () => boolean;
};

type DesktopMenuEvent = {
  data?: {
    action?: string;
  };
};

let openDesktopBrowser: (url?: string) => void = () => {};

// Bridge used by server-side handlers (e.g. /api/desktop/preview/open) that
// need to trigger a native desktop capability. The desktop host assigns this
// after mainWindow exists; server handlers call it with a host-message payload.
const dispatchDesktopBrowserAction = (
  payload: unknown,
): { ok: true } | { ok: false; reason: string } => {
  // Receiver-side trust boundary: re-validate independently of the sender
  // against the shared account URL policy (never trust the caller).
  const review = reviewDesktopBrowserAction(payload);
  if (review.kind === "open-url") {
    openDesktopBrowser(review.url);
    return { ok: true };
  }
  if (review.kind === "open-default-browser") {
    openDesktopBrowser();
    return { ok: true };
  }
  return {
    ok: false,
    reason: review.kind === "reject" ? review.reason : "not a desktop browser action",
  };
};

function installDesktopApiRequestBridge(mainWindow: { webview: { executeJavascript: (js: string) => unknown } }) {
  (globalThis as any).__noloDesktopApiRequest = async (payload: {
    type?: string;
    action?: string;
    url?: string;
  }) => {
    if (payload?.type === "nolo-preview-open") {
      const url = typeof payload.url === "string" ? payload.url : "";
      if (!url) throw new Error("nolo-preview-open requires url");
      const escaped = JSON.stringify(url);
      // Call the webview's global appInspectorStore setter; the web entry
      // exposes this as a global for the desktop bridge to reach.
      mainWindow.webview.executeJavascript(
        `globalThis.__noloSetDesktopPreview?.(true, ${escaped});`,
      );
      return;
    }
    if (payload?.type === "nolo-desktop-browser-action") {
      const dispatched = dispatchDesktopBrowserAction(payload);
      if (dispatched.ok) return;
      throw new Error(`nolo-desktop-browser-action rejected: ${dispatched.reason}`);
    }
    throw new Error(`unsupported desktopApiRequest type: ${payload?.type ?? "<none>"}`);
  };
}

const DESKTOP_NAVIGATION_ACTIONS = {
  back: "desktop:navigate-back",
  forward: "desktop:navigate-forward",
  reload: "desktop:reload",
  zoomIn: "desktop:zoom-in",
  zoomOut: "desktop:zoom-out",
  zoomReset: "desktop:zoom-reset",
  toggleAlwaysOnTop: "desktop:toggle-always-on-top",
  toggleVisibleOnAllWorkspaces: "desktop:toggle-visible-on-all-workspaces",
  openLogFolder: "desktop:open-log-folder",
} as const;

const DESKTOP_NAVIGATION_ACCELERATORS = {
  back: process.platform === "darwin" ? "CommandOrControl+[" : "Alt+Left",
  forward: process.platform === "darwin" ? "CommandOrControl+]" : "Alt+Right",
  reload: "CommandOrControl+R",
} as const;

const navigateDesktopHistory = (
  mainWindow: DesktopBrowserWindow,
  direction: "back" | "forward" | "reload",
) => {
  const scriptByDirection = {
    back: "globalThis.history?.back?.();",
    forward: "globalThis.history?.forward?.();",
    reload: "globalThis.location?.reload?.();",
  } satisfies Record<typeof direction, string>;

  mainWindow.webview.executeJavascript(scriptByDirection[direction]);
};

const adjustDesktopPageZoom = (
  mainWindow: DesktopBrowserWindow,
  mode: "in" | "out" | "reset",
) => {
  const script =
    mode === "reset"
      ? `(() => { document.documentElement.style.zoom = "1"; })();`
      : `(() => {
          const cur = Number.parseFloat(document.documentElement.style.zoom || "1") || 1;
          const next = Math.min(2, Math.max(0.6, Math.round((cur + (${mode === "in" ? "0.1" : "-0.1"})) * 10) / 10));
          document.documentElement.style.zoom = String(next);
        })();`;
  mainWindow.webview.executeJavascript(script);
};

const openDesktopLogFolder = () => {
  const logPath = resolveDesktopDiagnosticLogPath();
  const utils = (electrobunApi as unknown as {
    Utils?: {
      showItemInFolder?: (path: string) => unknown;
      openPath?: (path: string) => unknown;
    };
  }).Utils;
  try {
    if (existsSync(logPath) && typeof utils?.showItemInFolder === "function") {
      utils.showItemInFolder(logPath);
      return;
    }
    if (typeof utils?.openPath === "function") {
      utils.openPath(dirname(logPath));
    }
  } catch (error) {
    console.warn("[desktop] failed to open log folder", error);
  }
};

// 渲染层（webview）→ 宿主的窗口命令。准入判定在
// desktopWindowCommandRouter（纯函数 + 单测锁定），这里只把结果落到窗口上。
const applyDesktopWindowCommand = (
  mainWindow: DesktopBrowserWindow,
  action: DesktopWindowCommandAction,
) => {
  if (action === "navigate-back") {
    navigateDesktopHistory(mainWindow, "back");
    return;
  }
  if (action === "navigate-forward") {
    navigateDesktopHistory(mainWindow, "forward");
    return;
  }
  if (action === "reload") {
    navigateDesktopHistory(mainWindow, "reload");
    return;
  }
  if (action === "zoom-in") {
    adjustDesktopPageZoom(mainWindow, "in");
    return;
  }
  if (action === "zoom-out") {
    adjustDesktopPageZoom(mainWindow, "out");
    return;
  }
  adjustDesktopPageZoom(mainWindow, "reset");
};

// Linux（CEF）没有原生应用菜单，且**我们这一层**不调用 setApplicationMenu：
// 那个调用会让 CEF 打印一条 "Application menus are not supported on Linux"，
// 整组菜单项也不会出现在界面上。这些命令改由托盘项 (desktopTrayAndShortcuts) +
// 窗口内快捷键 (web/desktopWindowCommands) 承担。
//
// 如实口径（2026-12 实测，别写成"启动噪音已消除"）：能消掉的只有上面那 1 条。
// 原生每创建一个窗口仍会打印 **2 条**同样的消息（在 `creating BrowserWindow`
// 之后立刻出现），来自 Electrobun 原生 wrapper 在 Linux 上的行为，属上游限制：
// 单窗口启动 2 条，再开一个 Nolo Browser 窗口变 4 条。合并前（不加本守卫）
// 单窗口是 3 条。
//
// 平台 → 模式判定在 desktopMenuMode（纯函数 + 单测锁定守卫本身）。
const setupDesktopNavigationMenu = (mainWindow: DesktopBrowserWindow) => {
  const menuMode = resolveDesktopMenuMode(process.platform);
  if (menuMode === "suppressed") {
    return;
  }
  if (menuMode === "clear-only") {
    ApplicationMenu.setApplicationMenu([]);
    return;
  }

  ApplicationMenu.setApplicationMenu([
    {
      label: "File",
      submenu: [{ role: "quit" }],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "divider" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { type: "divider" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        {
          label: "Back",
          action: "desktop:navigate-back",
          accelerator: DESKTOP_NAVIGATION_ACCELERATORS.back,
        },
        {
          label: "Forward",
          action: "desktop:navigate-forward",
          accelerator: DESKTOP_NAVIGATION_ACCELERATORS.forward,
        },
        {
          label: "Reload",
          action: "desktop:reload",
          accelerator: DESKTOP_NAVIGATION_ACCELERATORS.reload,
        },
        {
          label: "Toggle Always on Top",
          action: DESKTOP_NAVIGATION_ACTIONS.toggleAlwaysOnTop,
          accelerator: "CommandOrControl+Shift+P",
        },
        { type: "divider" },
        {
          label: "Zoom In",
          action: DESKTOP_NAVIGATION_ACTIONS.zoomIn,
          accelerator: "CommandOrControl+=",
        },
        {
          label: "Zoom Out",
          action: DESKTOP_NAVIGATION_ACTIONS.zoomOut,
          accelerator: "CommandOrControl+-",
        },
        {
          label: "Actual Size",
          action: DESKTOP_NAVIGATION_ACTIONS.zoomReset,
          accelerator: "CommandOrControl+0",
        },
        { type: "divider" },
        {
          label: "Toggle Show on All Workspaces",
          action: DESKTOP_NAVIGATION_ACTIONS.toggleVisibleOnAllWorkspaces,
          accelerator: "CommandOrControl+Shift+O",
        },
        {
          label: "Open Log Folder",
          action: DESKTOP_NAVIGATION_ACTIONS.openLogFolder,
        },
      ],
    },
  ]);

  ApplicationMenu.on("application-menu-clicked", (event) => {
    const action = (event as DesktopMenuEvent).data?.action;
    if (action === DESKTOP_NAVIGATION_ACTIONS.back) {
      navigateDesktopHistory(mainWindow, "back");
      return;
    }
    if (action === DESKTOP_NAVIGATION_ACTIONS.forward) {
      navigateDesktopHistory(mainWindow, "forward");
      return;
    }
    if (action === DESKTOP_NAVIGATION_ACTIONS.reload) {
      navigateDesktopHistory(mainWindow, "reload");
      return;
    }
    if (action === DESKTOP_NAVIGATION_ACTIONS.toggleAlwaysOnTop) {
      mainWindow.setAlwaysOnTop(!mainWindow.isAlwaysOnTop());
      return;
    }
    if (action === DESKTOP_NAVIGATION_ACTIONS.zoomIn) {
      adjustDesktopPageZoom(mainWindow, "in");
      return;
    }
    if (action === DESKTOP_NAVIGATION_ACTIONS.zoomOut) {
      adjustDesktopPageZoom(mainWindow, "out");
      return;
    }
    if (action === DESKTOP_NAVIGATION_ACTIONS.zoomReset) {
      adjustDesktopPageZoom(mainWindow, "reset");
      return;
    }
    if (action === DESKTOP_NAVIGATION_ACTIONS.toggleVisibleOnAllWorkspaces) {
      mainWindow.setVisibleOnAllWorkspaces(!mainWindow.isVisibleOnAllWorkspaces());
      return;
    }
    if (action === DESKTOP_NAVIGATION_ACTIONS.openLogFolder) {
      openDesktopLogFolder();
    }
  });
};

// Desktop webview → Bun host bridge.
// Carries untrusted webview messages that need host privileges: opening
// allowlisted external URLs, killing agent child processes, and forwarding
// console/diagnostics. Window chrome (minimize/maximize/close/borders) is
// owned by the native titlebar on every platform, so there is deliberately
// no window-action handling here.
// webview 是不可信输入源：右栏进程对账请求必须有硬上限，否则高频大数组会把
// 宿主的注册表遍历 + pid 探活放大成 CPU/系统调用压力。
const MAX_PROCESS_QUERY_TASK_IDS = 50;
const MAX_PROCESS_QUERY_TASK_ID_CHARS = 200;
const MAX_PROCESS_QUERY_RAW_ENTRIES = 200;

const attachDesktopHostMessageBridge = (
  mainWindow: DesktopBrowserWindow,
) => {
  mainWindow.webview.on("host-message", async (event) => {
    const detail = (event as { data?: { detail?: unknown } }).data?.detail;
    if (!detail || typeof detail !== "object") {
      console.log("[host-message] rejected: no detail object");
      return;
    }

    const __msgType = (detail as any).type ?? "<unknown>";
    const __isRoutineHeartbeat = __msgType === "nolo-desktop-process-query";
    if (!__isRoutineHeartbeat) {
      const __msgAction = (detail as any).action ?? "";
      const __msgSize = (() => {
        try {
          return JSON.stringify(detail).length;
        } catch {
          return -1;
        }
      })();
      const __stamp = `[host-message] type=${__msgType} action=${__msgAction} size=${__msgSize} ts=${Date.now()}`;
      console.log(__stamp);
      // Keep last non-heartbeat message in a global so a post-crash inspector can recover it.
      (globalThis as any).__noloLastHostMessage = __stamp;
    }

    if ((detail as any).type === "nolo-desktop-browser-action") {
      const dispatched = dispatchDesktopBrowserAction(detail);
      if (!dispatched.ok) {
        console.warn(
          `[host-message] nolo-desktop-browser-action rejected: ${dispatched.reason}`,
        );
      }
      return;
    }

    if ((detail as any).type === "nolo-desktop-window-command") {
      const decision = resolveDesktopWindowCommandDecision(detail);
      if (decision.kind === "apply") {
        applyDesktopWindowCommand(mainWindow, decision.action);
      } else {
        console.warn(
          `[host-message] nolo-desktop-window-command dropped: ${decision.reason}`,
        );
      }
      return;
    }

    if ((detail as any).type === "nolo-desktop-console") {
      const { level, args } = detail as any;
      console.log(
        `[webview ${level}]`,
        ...(Array.isArray(args) ? args : [args]),
      );
      return;
    }

    if ((detail as any).type === "nolo-desktop-console-batch") {
      const messages = (detail as any).messages;
      if (Array.isArray(messages)) {
        for (const m of messages) {
          if (m && typeof m.level === "string") {
            console.log(
              `[webview ${m.level}]`,
              ...(Array.isArray(m.args) ? m.args : [m.args]),
            );
          }
        }
      }
      return;
    }

    if ((detail as any).type === "nolo-desktop-diagnostic") {
      const { event, payload } = detail as any;
      console.log(`[webview diagnostic] ${event}`, payload ?? {});
      return;
    }

    if (desktopNotificationsAndDock?.handleHostMessage(detail as Record<string, unknown>)) {
      return;
    }

    if ((detail as any).type === "nolo-desktop-process-query") {
      // 右栏「运行中进程」面板的存活对账：消息元数据里的 status:"running"
      // 会跨会话残留（进程早已退出），注册表里的记录也可能是持久化恢复出来的
      // 旧任务，所以这里既查注册表又用 signal 0 探活 pid，只有真正还活着才算。
      // webview 无法反向调用宿主，所以按 executeJavascript 回灌快照（与
      // __noloSetDesktopPreview 同一模式）。只回传 taskId。
      const requested = (detail as any).taskIds;
      // requestId 原样回传：响应不带它会和上一轮查询的答案混在一起，前端就可能
      // 用旧集合的结果把仍然存活的进程过滤掉（见 web 侧批次账本）。
      const requestId =
        typeof (detail as any).requestId === "number" &&
        Number.isFinite((detail as any).requestId)
          ? (detail as any).requestId
          : null;
      // 上限是硬要求：webview 是不可信输入源。先对原始数组做有界截断，再做
      // 过滤/去重——否则不可信的大数组仍会造成全量扫描与中间集合分配。
      const rawRequested = Array.isArray(requested)
        ? requested.slice(0, MAX_PROCESS_QUERY_RAW_ENTRIES)
        : [];
      const taskIds = Array.from(
        new Set(
          rawRequested.filter(
            (id: unknown): id is string =>
              typeof id === "string" &&
              id.length > 0 &&
              id.length <= MAX_PROCESS_QUERY_TASK_ID_CHARS
          )
        )
      ).slice(0, MAX_PROCESS_QUERY_TASK_IDS);
      const wanted = new Set(taskIds);
      const isPidAlive = (pid: number) => {
        if (!Number.isInteger(pid) || pid <= 0) return false;
        try {
          process.kill(pid, 0);
          return true;
        } catch (err) {
          // 只有 ESRCH 能证明「确实不存在」。EPERM（别人的进程）以及其它
          // 偶发错误都按「未知」处理：宁可保留一条待确认的条目，也不要把
          // 真实运行的进程隐藏掉。
          return (err as { code?: string })?.code !== "ESRCH";
        }
      };
      try {
        let alive: string[];
        if (serverChild && desktopHostIpcToken) {
          alive = await queryServerChildProcesses({
            serverUrl,
            token: desktopHostIpcToken,
            taskIds,
          });
        } else {
          const { getProcessRegistry } = await import(
            "../../../../packages/agent-runtime/processRegistry"
          );
          alive = getProcessRegistry()
            .listBackground()
            .filter(
              (proc) =>
                proc.status === "running" &&
                wanted.has(proc.taskId) &&
                isPidAlive(proc.pid)
            )
            .map((proc) => proc.taskId);
        }
        mainWindow.webview.executeJavascript(
          `globalThis.__noloSetDesktopProcesses?.(${
            requestId === null ? "null" : requestId
          }, ${JSON.stringify(alive)}, ${JSON.stringify(taskIds)});`,
        );
      } catch (err) {
        console.error("[nolo-desktop-process-query] failed:", err);
      }
      return;
    }

    if ((detail as any).type === "nolo-desktop-process-control") {
      const { action, pid } = detail as any;
      try {
        if (serverChild && desktopHostIpcToken) {
          if (action === "stop-process" || action === "stop-all") {
            await controlServerChildProcess({
              serverUrl,
              token: desktopHostIpcToken,
              action,
              pid,
            });
          }
        } else {
          const { getProcessRegistry } = await import(
            "../../../../packages/agent-runtime/processRegistry"
          );
          const registry = getProcessRegistry();
          if (action === "stop-process" && typeof pid === "number") {
            registry.kill(pid);
          } else if (action === "stop-all") {
            // Mirrors /stop all: user-initiated bulk stop targets background
            // tasks only. Transient foreground envelopes stay owned by their
            // foreground runner; the process-exit fallback (plain stopAll())
            // still kills everything.
            registry.stopAll(undefined, {
              includePersist: true,
              backgroundOnly: true,
            });
          }
        }
      } catch (err) {
        console.error("[nolo-desktop-process-control] failed:", err);
      }
      return;
    }
  });
};

const findOpenPort = async (startPort: number, attempts = 20): Promise<number> => {
  for (let offset = 0; offset < attempts; offset += 1) {
    const port = startPort + offset;
    const available = await new Promise<boolean>((resolvePort) => {
      const tester = createServer();
      tester.once("error", () => resolvePort(false));
      tester.once("listening", () => {
        tester.close(() => resolvePort(true));
      });
      tester.listen(port, "127.0.0.1");
    });

    if (available) return port;
  }

  throw new Error(`No available desktop server port found starting from ${startPort}`);
};

const waitForServer = async (
  url: string,
  retries = 500,
  intervalMs = 40,
  signal?: AbortSignal,
) => {
  for (let attempt = 0; attempt < retries; attempt += 1) {
    if (signal?.aborted) {
      throw new Error(
        `Embedded Nolo server exited before becoming ready at ${url}: ${String(signal.reason ?? "exited")}`,
      );
    }
    try {
      const response = await fetch(url, { method: "HEAD" });
      if (response.ok) return;
    } catch {
      // wait for next attempt
    }
    if (signal?.aborted) {
      throw new Error(
        `Embedded Nolo server exited before becoming ready at ${url}: ${String(signal.reason ?? "exited")}`,
      );
    }
    await Bun.sleep(intervalMs);
  }

  throw new Error(`Timed out waiting for embedded Nolo server at ${url}`);
};

const channel = await resolveDesktopChannel({
  packagedResourcesDir: PACKAGED_RESOURCES_DIR,
  updater: Updater,
  primedChannel: installMetadataPrime.primed ? installMetadataPrime.channel : undefined,
});
process.env.NOLO_DESKTOP_CHANNEL = channel;
const isDev = channel === "dev";
const desktopWindowTitle = resolveDesktopWindowTitle({
  packagedResourcesDir: PACKAGED_RESOURCES_DIR,
  isDev,
  developmentVersion: process.env.NOLO_DESKTOP_APP_VERSION?.trim() || "0.0.0-dev",
});
if (!isDev) ensureLinuxDesktopEntry({ resourcesDir: PACKAGED_RESOURCES_DIR });
const isHeadlessProbe = process.env.NOLO_DESKTOP_HEADLESS === "1";
const isSmokeProbe = process.env.NOLO_DESKTOP_SMOKE_PROBE === "1";
const smokeProbeAckFile = process.env.NOLO_DESKTOP_SMOKE_PROBE_ACK_FILE?.trim() || undefined;
const smokeProbeExitDelayMs = Math.max(
  0,
  Number(process.env.NOLO_DESKTOP_SMOKE_PROBE_EXIT_DELAY_MS ?? 1500),
);
const installedPublicDir = join(PACKAGED_RESOURCES_DIR, "app", "public");
const packagedPublicDir = join(PATHS.VIEWS_FOLDER, "..", "public");
// Dev channel serves monorepo public/ (live esDev/esBuild) so UI changes do not
// require rsync into the .app bundle. Production keeps Resources/app/public.
// Override: NOLO_PUBLIC_DIR, or NOLO_DESKTOP_USE_PACKAGED_PUBLIC=1 to force bundle assets.
const { publicDir: bundledPublicDir, source: publicDirSource } =
  resolveDesktopPublicDir({
    isDev,
    installedPublicDir,
    packagedPublicDir,
    env: process.env,
    searchFrom: [
      process.cwd(),
      EXECUTABLE_DIR,
      PACKAGED_RESOURCES_DIR,
      packagedPublicDir,
      installedPublicDir,
    ],
  });
const desktopChannelDir = resolveDesktopChannelDir(channel);
// 既有安装的数据仍在无 channel 基目录，需一次性迁移到 `<base>/<channel>`；dev
// 通道数据本就在 `<base>/dev`，不迁移（细节见 desktopDataDirMigration.ts）。
if (!isDev) {
  const legacyDataMigration = migrateLegacyDesktopChannelData({
    legacyDir: resolveDesktopChannelDir(""),
    channelDir: desktopChannelDir,
  });
  if (legacyDataMigration.moved.length > 0) {
    console.log(
      `[desktop] migrated legacy desktop data into ${desktopChannelDir}: ${legacyDataMigration.moved.join(", ")}`,
    );
  }
}
desktopDiag("boot:start", "desktop runtime boot starting", {
  channel,
  isDev,
  pid: process.pid,
});
desktopDiag("cwd:resolved", "working directory and channel data dir resolved", {
  channelDir: desktopChannelDir,
});
const serverPort = await findOpenPort(SERVER_PORT_BASE);
let focusMainWindow: (() => void) | undefined;
let desktopFocusServer: DesktopFocusServer | undefined;
const desktopFocusToken = generateDesktopFocusToken();
try {
  desktopFocusServer = await startDesktopFocusServer({
    token: desktopFocusToken,
    onFocus: () => focusMainWindow?.(),
  });
} catch (error) {
  console.warn("[desktop] failed to start single-instance focus server", error);
}
const desktopInstanceLock = acquireDesktopInstanceLock({
  channelDir: desktopChannelDir,
  port: serverPort,
  focusPort: desktopFocusServer?.port,
  focusToken: desktopFocusServer ? desktopFocusToken : undefined,
});
if (!desktopInstanceLock.acquired) {
  desktopFocusServer?.close();
  // Signal the live primary instance over its loopback focus IPC channel so a
  // second launch restores and activates the existing window instead of silently
  // appearing unresponsive.
  //
  // Exit code policy: DESKTOP_SECOND_INSTANCE_EXIT_CODE (0) — intentional no-op,
  // not a crash. See singleInstanceLock.ts.
  const focusedExisting = await requestDesktopInstanceFocus({
    port: desktopInstanceLock.existingFocusPort,
    token: desktopInstanceLock.existingFocusToken,
  });
  const pidLabel = desktopInstanceLock.existingPid ?? "unknown";
  const portLabel =
    desktopInstanceLock.existingPort != null
      ? String(desktopInstanceLock.existingPort)
      : "unknown";
  desktopDiag("instance-lock", "blocked by existing instance", {
    level: focusedExisting ? "info" : "error",
    existingPid: desktopInstanceLock.existingPid,
    existingPort: desktopInstanceLock.existingPort,
    focusedExisting,
    reason: desktopInstanceLock.reason,
    lockPath: desktopInstanceLock.lockPath,
    exitCode: DESKTOP_SECOND_INSTANCE_EXIT_CODE,
  });
  console.error(
    `[desktop:instance-lock] phase=instance-lock another Nolo Desktop instance is already running ` +
      `pid=${pidLabel} port=${portLabel} focused=${focusedExisting} reason=${desktopInstanceLock.reason} ` +
      `lock=${desktopInstanceLock.lockPath}; exiting duplicate launch with code ${DESKTOP_SECOND_INSTANCE_EXIT_CODE}`
  );
  process.exit(DESKTOP_SECOND_INSTANCE_EXIT_CODE);
}
// Release lock on any process exit. release() is idempotent with shutdownDesktop.
process.on("exit", () => desktopInstanceLock.release());
desktopDiag("instance-lock", "single-instance lock acquired", {
  pid: process.pid,
  port: serverPort,
  lockPath: desktopInstanceLock.lockPath,
});
console.log(
  `[desktop:instance-lock] phase=instance-lock acquired pid=${process.pid} port=${serverPort} lock=${desktopInstanceLock.lockPath}`
);
const serverUrl = `http://127.0.0.1:${serverPort}`;
console.log(`[desktop] using embedded server port ${serverPort}`);
console.log(`[desktop] using desktop data dir ${desktopChannelDir}`);
console.log(
  `[desktop] using public dir ${bundledPublicDir} (source=${publicDirSource})`
);
try {
  const latestAssetsPath = join(bundledPublicDir, "latest-assets.json");
  if (existsSync(latestAssetsPath)) {
    const latestAssets = JSON.parse(readFileSync(latestAssetsPath, "utf8")) as {
      buildTime?: string;
      js?: string;
      css?: string;
    };
    console.log(
      `[desktop] public assets buildTime=${latestAssets.buildTime ?? "unknown"} ` +
        `js=${latestAssets.js ?? "unknown"} css=${latestAssets.css ?? "unknown"}`
    );
  } else {
    console.warn(
      `[desktop] public assets missing latest-assets.json under ${bundledPublicDir}`
    );
  }
} catch (error) {
  console.warn("[desktop] failed to read public latest-assets.json", error);
}

process.env.NODE_ENV = isDev ? "development" : "production";
if (!isDev) {
  process.env.NOLO_FORCE_PRODUCTION = "1";
}
process.env.HTTP_PORT = String(serverPort);
process.env.NOLO_PUBLIC_DIR = bundledPublicDir;
process.env.NOLO_SERVER_AUTOSTART = "0";
process.env.NOLO_SERVER_REGISTER_PROCESS_HANDLERS = "0";
process.env.PLATFORM_SERVER_HOST = "127.0.0.1";
process.env.NOLO_DESKTOP = "1";
// server 子进程（Windows 打包）与 in-process server 共用：updater 快照据此
// 读取/清除持久化的「更新退出交接失败」状态（core/desktop/desktopUpdateShutdownStatus）。
process.env.NOLO_DESKTOP_CHANNEL_DIR = desktopChannelDir;
process.env.NOLO_DESKTOP_CHANNEL = channel;
process.env.NOLO_DESKTOP_PACKAGED_RESOURCES_DIR = PACKAGED_RESOURCES_DIR;
process.env.NOLO_DESKTOP_IS_DEV = isDev ? "1" : "0";
let desktopAuthorityStorage: Awaited<ReturnType<typeof bootstrapDesktopAuthorityStorage>>;
try {
  desktopAuthorityStorage = await bootstrapDesktopAuthorityStorage({
    desktopChannelDir,
    env: process.env,
  });
} catch (storageBootErr) {
  desktopFocusServer?.close();
  desktopInstanceLock.release();
  throw storageBootErr;
}
process.env.NOLO_SERVER_AUTHORITY_DRIVER = desktopAuthorityStorage.driver;
process.env.NOLO_SERVER_DB_PATH = desktopAuthorityStorage.dbPath;

let serverChild: ChildProcess | undefined;
// 类型按 spawn 的实际形状声明：`stdio[3]` 在类型上是 Readable | Writable，
// 而 `NodeJS.WritableStream` 接口没有 `destroy()`，用它声明会在退出清理那行
// 逼出 cast。这里两边都用 `node:stream` 的类类型，赋值与 destroy 都成立。
let serverChildControlPipe: Readable | Writable | undefined;
let desktopHostIpcServer: DesktopHostIpcServerHandle | undefined;
let desktopHostIpcToken: string | undefined;
let serverChildApplyingUpdate = false;
let shutdownEmbeddedServer: ((reason?: string) => Promise<void>) | undefined;
let noloBrowserRpcServer: NoloBrowserRpcServerHandle | undefined;

// Boot the built-in browser controller + local RPC server BEFORE spawning the
// Windows serverChild or bootstrapping the in-process server so every runtime
// process inherits NOLO_DESKTOP_BROWSER_* deterministically.
const noloBrowserController = createNoloBrowserController({
  BrowserWindow: BrowserWindow as any,
  electrobunApi,
  desktopChannelDir,
  packagedResourcesDir: PACKAGED_RESOURCES_DIR,
  onDiag: desktopDiag,
});
openDesktopBrowser = noloBrowserController.openDesktopBrowser;

{
  const desktopBrowserRpcToken =
    process.env.NOLO_DESKTOP_BROWSER_CONNECTOR_TOKEN || generateDesktopFocusToken();
  const configuredPort = Number(process.env.NOLO_DESKTOP_BROWSER_CONNECTOR_PORT);
  const preferredPort =
    Number.isFinite(configuredPort) && configuredPort >= 0
      ? configuredPort
      : NOLO_DESKTOP_BROWSER_DEFAULT_PORT;
  try {
    noloBrowserRpcServer = await startNoloBrowserRpcServer({
      rpc: noloBrowserController.rpcClient,
      port: preferredPort,
      token: desktopBrowserRpcToken,
    }).catch(() =>
      startNoloBrowserRpcServer({
        rpc: noloBrowserController.rpcClient,
        port: 0,
        token: desktopBrowserRpcToken,
      }),
    );
    process.env.NOLO_DESKTOP_BROWSER_CONNECTOR_URL = noloBrowserRpcServer.url;
    process.env.NOLO_DESKTOP_BROWSER_CONNECTOR_TOKEN = desktopBrowserRpcToken;
    process.env.NOLO_DESKTOP_BROWSER_DEFAULT = "1";
    console.log(`[desktop] built-in browser RPC listening on ${noloBrowserRpcServer.url}`);
  } catch (error) {
    console.warn("[desktop] failed to start built-in browser RPC server", error);
  }
}

let shutdownDesktopPromise: Promise<void> | null = null;
let shutdownDesktopAndExitRef:
  | ((reason: string, options?: { exitCode?: number }) => void)
  | null = null;

if (process.platform === "win32" && !isDev) {
  desktopHostIpcToken = generateDesktopFocusToken();
  desktopHostIpcServer = await startDesktopHostIpcServer({
    token: desktopHostIpcToken,
    onRequest: async (payload) => {
      if (payload.type === "nolo-desktop-updater-apply-state") {
        serverChildApplyingUpdate = Boolean(payload.applying);
        return { ok: true };
      }
      const desktopApiRequest = (globalThis as any).__noloDesktopApiRequest as
        | ((reqPayload: unknown) => Promise<unknown>)
        | undefined;
      if (typeof desktopApiRequest !== "function") {
        return {
          ok: false,
          status: 503,
          error: "Desktop host API bridge is not connected.",
        };
      }
      await desktopApiRequest(payload);
      return { ok: true };
    },
  });
  serverChild = spawn(process.execPath, [process.env.NOLO_DESKTOP_APP_ENTRY], {
    env: {
      ...process.env,
      NOLO_DESKTOP_SERVER_CHILD: "1",
      [DESKTOP_HOST_IPC_URL_ENV]: desktopHostIpcServer.url,
      [DESKTOP_HOST_IPC_TOKEN_ENV]: desktopHostIpcToken,
    },
    // fd 3 是控制管道：父进程只要活着就持有写端，一旦死亡（含被
    // TerminateProcess）OS 关闭写端，子进程读到 EOF 自我了断。
    stdio: ["ignore", "pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  // 父侧持有即可，永不写入；保持引用防止被 GC 提前关闭误触发自毁。
  serverChildControlPipe = serverChild.stdio[3] ?? undefined;
  serverChild.stdout?.on("data", (chunk) => {
    console.log(`[desktop server] ${chunk.toString("utf8").trimEnd()}`);
  });
  serverChild.stderr?.on("data", (chunk) => {
    console.error(`[desktop server] ${chunk.toString("utf8").trimEnd()}`);
  });
  const serverChildAbort = new AbortController();
  serverChild.once("exit", (code, signal) => {
    serverChildAbort.abort(`code=${code} signal=${signal}`);
    const exitDecision = classifyServerChildExit({
      code,
      signal,
      applyingUpdate: serverChildApplyingUpdate,
    });
    if (exitDecision.kind === "update-apply") {
      console.log(
        `[desktop] embedded server child exited cleanly for update apply code=${code} signal=${signal}`,
      );
    } else {
      console.error(`[desktop] embedded server child exited code=${code} signal=${signal}`);
    }
    // If the embedded server exits post-boot (outside an intentional shutdown),
    // treat clean exit code 0 during an active update apply as intentional
    // handoff; otherwise exit non-zero instead of leaving the BrowserWindow
    // or headless probe stuck on a dead port.
    if (isDesktopBootReady && !shutdownDesktopPromise) {
      if (exitDecision.kind === "update-apply") {
        desktopDiag("server:update-apply-exit", "embedded server child exited to apply update", {
          level: "info",
          code,
          signal,
        });
      } else {
        desktopDiag("server:crashed", "embedded server child exited unexpectedly", {
          level: "error",
          code,
          signal,
        });
      }
      if (shutdownDesktopAndExitRef) {
        shutdownDesktopAndExitRef(exitDecision.reason, { exitCode: exitDecision.exitCode });
      } else {
        void desktopHostIpcServer?.close().catch(() => {});
        desktopFocusServer?.close();
        desktopInstanceLock.release();
        process.exit(exitDecision.exitCode);
      }
    }
  });
  try {
    await waitForServer(serverUrl, 500, 40, serverChildAbort.signal);
  } catch (bootErr) {
    desktopFocusServer?.close();
    desktopInstanceLock.release();
    throw bootErr;
  }
} else {
  const { bootstrapServer, shutdownServer } = await import("desktop-runtime/entry");
  const { registerDesktopLocalConnectorRunner } = await import(
    "../../../desktop-runtime/handlers/desktopLocalConnectorHandler"
  );
  registerDesktopLocalConnectorRunner(async (args, deps) => {
    const { runMachineConnectCommand } = await import("../../../cli/machineCommands");
    return runMachineConnectCommand(args, deps);
  });
  await bootstrapServer();
  // Non-blocking: browser profile scanning & manifest writes must not delay BrowserWindow creation.
  void installNativeHostAtStartup();
  shutdownEmbeddedServer = shutdownServer;
}
desktopDiag("server:listening", "embedded server ready", { serverUrl });

if (isHeadlessProbe) {
  console.log("[desktop] headless probe mode enabled; BrowserWindow startup skipped");
  isDesktopBootReady = true;
  desktopDiag("boot:ready", "headless probe ready; BrowserWindow skipped");
  await new Promise(() => {});
}

let desktopLocalConnector: { stop?: (reason?: string) => void } = {};
let desktopLocalConnectorStarted = false;
let desktopUpdateInitialTimer: ReturnType<typeof setTimeout> | undefined;
let desktopUpdatePeriodicTimer: ReturnType<typeof setInterval> | undefined;
let desktopTrayAndShortcuts: DesktopTrayAndShortcutsHandle | undefined;
let desktopNotificationsAndDock: DesktopNotificationsAndDockHandle | undefined;
let lastServerChildStop: ServerChildStopOutcome | null = null;

// Keep shutdown idempotent so normal window close, app quit, and smoke probes
// all reuse the same cleanup path instead of racing bespoke process teardown.
const shutdownDesktop = (reason: string) => {
  if (!shutdownDesktopPromise) {
    shutdownDesktopPromise = (async () => {
      console.log(`[desktop:instance-lock] phase=instance-lock shutdown reason=${reason}`);
      desktopFocusServer?.close();
      await desktopHostIpcServer?.close().catch(() => {});
      desktopHostIpcServer = undefined;
      await noloBrowserRpcServer?.close().catch(() => {});
      noloBrowserRpcServer = undefined;
      if (desktopUpdateInitialTimer) {
        clearTimeout(desktopUpdateInitialTimer);
        desktopUpdateInitialTimer = undefined;
      }
      if (desktopUpdatePeriodicTimer) {
        clearInterval(desktopUpdatePeriodicTimer);
        desktopUpdatePeriodicTimer = undefined;
      }
      desktopNotificationsAndDock?.dispose();
      desktopTrayAndShortcuts?.dispose();
      desktopLocalConnector.stop?.(reason);
      // Windows 上 server 是独立子进程：树杀带走它和 agent run 等孙进程，
      // 否则孤儿进程占着安装目录镜像锁，更新 helper 无法换文件。
      // 有界等待 + 退出证据：交接前必须有确定的终止结论，不再 fire-and-forget。
      lastServerChildStop = await stopServerChildTree(serverChild);
      serverChildControlPipe?.destroy();
      serverChildControlPipe = undefined;
      await shutdownEmbeddedServer?.(reason);
      desktopInstanceLock.release();
    })();
  }
  return shutdownDesktopPromise;
};

// Ensure lock release on terminal signals (in addition to process "exit" and
// Electrobun before-quit / window close). Handlers run once; release is idempotent.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    const exitCode = signal === "SIGINT" ? 130 : 143;
    const cancelWatchdog = armHardExitWatchdog(() => {
      console.error(`[desktop] signal ${signal} shutdown watchdog fired; forcing exit`);
      process.exit(exitCode);
    });
    void shutdownDesktop(`signal-${signal}`).finally(() => {
      cancelWatchdog();
      process.exit(exitCode);
    });
  });
}

const initialFrame = resolveInitialWindowFrame({
  channelDir: desktopChannelDir,
  screen: Screen,
});
// Linux uses native window decoration and borders; Windows/macOS retain injected shell chrome.

// Generic probe hook: optional initial path for Desktop E2E (production-off; unset in normal use).
// Example: NOLO_DESKTOP_E2E_INITIAL_PATH=/create/local-agent
const e2eInitialPathRaw = process.env.NOLO_DESKTOP_E2E_INITIAL_PATH?.trim() || "/";
const e2eInitialPath = e2eInitialPathRaw.startsWith("/")
  ? e2eInitialPathRaw
  : `/${e2eInitialPathRaw}`;
// Native titlebar on every platform: the window manager owns window controls,
// borders and resize. The web TopBar only adds history controls.
const desktopShellQuery = `noloDesktop=1&noloDesktopTitlebar=native`;
const initialWindowUrl = `${serverUrl}${e2eInitialPath}${
  e2eInitialPath.includes("?") ? "&" : "?"
}${desktopShellQuery}`;

const windowPhaseStartedAt = Date.now();
desktopDiag("window:create", "creating BrowserWindow", {
  origin: serverUrl,
});
console.log("[desktop] creating BrowserWindow");
if (e2eInitialPath !== "/") {
  console.log(`[desktop e2e] initial path ${e2eInitialPath}`);
}
const mainWindow = (() => {
  try {
    const created = new BrowserWindow({
      title: desktopWindowTitle,
      url: initialWindowUrl,
      frame: initialFrame,
      // Native decoration everywhere: no injected shell, and the compositor
      // owns resize borders (a frameless window has no GTK resize handle).
      titleBarStyle: "default",
    });
    console.log("[desktop] BrowserWindow created");
    desktopDiag("window:create", "BrowserWindow created", {
      origin: serverUrl,
      durationMs: Date.now() - windowPhaseStartedAt,
    });
    return created;
  } catch (error) {
    desktopDiag("window:create", "BrowserWindow creation failed", {
      level: "error",
      origin: serverUrl,
      durationMs: Date.now() - windowPhaseStartedAt,
      error: formatPhaseError(error),
    });
    throw error;
  }
})();
// The native launch configuration is the authority for the exact Block A
// target. Do not derive this grant from the renderer's server preferences.
const configuredVoiceOrigin = process.env.NOLO_LIVE_WEBRTC_ORIGIN;
if (configuredVoiceOrigin) {
  const target = URL.parse(configuredVoiceOrigin);
  if (target && target.origin === configuredVoiceOrigin &&
      ["http:", "https:"].includes(target.protocol) && isLoopbackHostname(target.hostname)) {
    const publishPairing = `if (location.origin === ${JSON.stringify(serverUrl)} && !Object.hasOwn(window, "__NOLO_LIVE_VOICE_PAIRING__")) {
      Object.defineProperty(window, "__NOLO_LIVE_VOICE_PAIRING__", {
        value: Object.freeze([${JSON.stringify(target.origin)}]),
      });
    }`;
    mainWindow.webview.on("dom-ready", () => mainWindow.webview.executeJavascript(publishPairing));
  }
}
// Our Linux build uses CEF. The SDK can report "native" even when the
// packaged launcher is running CEF, so do not gate on webview.renderer.
const adjustFrameForSave = process.platform === "linux"
  ? syncInitialCefLayout(mainWindow, (callback) => {
    // BrowserWindow.on uses this per-window event but has no matching off API.
    const event = `resize-${mainWindow.id}`;
    Electrobun.events.on(event, callback);
    return () => { Electrobun.events.off(event, callback); };
  })
  : undefined;
if (isSmokeProbe) {
  console.log("[desktop] smoke probe mode enabled");
}
if (desktopStartupFlags.startMinimized && !isSmokeProbe && !isHeadlessProbe) {
  try {
    (mainWindow as any).minimize?.();
    desktopDiag("window:autostart-minimized", "minimized mainWindow on autostart");
  } catch (error) {
    console.warn("[desktop] failed to minimize main window on autostart", error);
  }
}
focusMainWindow = () => {
  try {
    if (typeof (mainWindow as any).isMinimized === "function" && (mainWindow as any).isMinimized()) {
      (mainWindow as any).unminimize?.();
    }
    mainWindow.show();
    (mainWindow as any).activate?.();
  } catch (error) {
    console.warn("[desktop] failed to focus existing main window", error);
  }
};
if (process.platform === "darwin" && !isSmokeProbe && !isHeadlessProbe) {
  Electrobun.events.on("reopen", () => {
    focusMainWindow?.();
  });
}
if (!isSmokeProbe && !isHeadlessProbe) {
  let initialDomReady = false;
  let initialReloadAttempted = false;
  mainWindow.webview.on("dom-ready", () => {
    initialDomReady = true;
    clearTimeout(readinessWatchdog);
  });
  const readinessWatchdog = setTimeout(() => {
    if (initialDomReady || initialReloadAttempted || shutdownDesktopPromise) return;
    initialReloadAttempted = true;
    console.warn("[desktop] mainWindow dom-ready timed out after 15s; retrying initial URL");
    desktopDiag("window:watchdog", "retrying initialWindowUrl after dom-ready timeout", {
      level: "warn",
      origin: serverUrl,
    });
    try {
      mainWindow.webview.loadURL(initialWindowUrl);
    } catch (error) {
      console.warn("[desktop] mainWindow watchdog reload failed", error);
    }
  }, 15_000);
  readinessWatchdog.unref?.();
}
setupDesktopNavigationMenu(mainWindow as any);
attachDesktopHostMessageBridge(mainWindow as any);
installDesktopApiRequestBridge(mainWindow as any);
if (!serverChild && !desktopLocalConnectorStarted) {
  desktopLocalConnectorStarted = true;
  // Non-blocking: start local connector after BrowserWindow creation so cold boot
  // reaches first paint without waiting for connector initialization.
  void (async () => {
    try {
      const { startDesktopLocalConnector } = await import("./localConnector");
      const handle = await startDesktopLocalConnector({ channel });
      if (shutdownDesktopPromise) {
        handle.stop?.("shutdown-during-connector-start");
        return;
      }
      desktopLocalConnector = handle;
    } catch (error) {
      console.warn("[desktop] failed to start desktop local connector", error);
    }
  })();
}
desktopTrayAndShortcuts = setupDesktopTrayAndShortcuts({
  electrobunApi: electrobunApi as any,
  disabled: isSmokeProbe || isHeadlessProbe,
  env: process.env,
  iconPath: resolveDesktopTrayIconPath({
    packagedResourcesDir: PACKAGED_RESOURCES_DIR,
    executableDir: EXECUTABLE_DIR,
    sourceDir: import.meta.dir,
  }),
  onShowMainWindow: () => {
    try {
      if (typeof (mainWindow as any).isMinimized === "function" && (mainWindow as any).isMinimized()) {
        (mainWindow as any).unminimize?.();
      }
      mainWindow.show();
      (mainWindow as any).activate?.();
    } catch (error) {
      console.warn("[desktop] failed to restore main window from tray/shortcut", error);
    }
  },
  onOpenBrowser: () => {
    void openDesktopBrowser();
  },
  // Linux/Windows 没有原生应用菜单，托盘是这两项的唯一可达入口。
  onOpenLogFolder: () => {
    openDesktopLogFolder();
  },
  onToggleAlwaysOnTop: () => {
    try {
      mainWindow.setAlwaysOnTop(!mainWindow.isAlwaysOnTop());
    } catch (error) {
      console.warn("[desktop] failed to toggle always-on-top from tray", error);
    }
  },
  onQuit: () => {
    saveMainWindowState();
    shutdownDesktopAndExit("desktop-tray-quit");
  },
});
desktopNotificationsAndDock = setupDesktopNotificationsAndDock({
  electrobunApi: electrobunApi as any,
  disabled: isSmokeProbe || isHeadlessProbe,
  onFocusMainWindow: () => focusMainWindow?.(),
  onOpenBrowser: () => {
    void openDesktopBrowser();
  },
});

if (isSmokeProbe) {
  // Stable-release smoke only needs to prove a real BrowserWindow can boot the
  // installed app once. Let the runtime exit itself after dom-ready instead of
  // forcing the external PowerShell harness to kill a GUI process tree.
  let smokeProbeFinished = false;
  const finishSmokeProbe = (outcome: "dom-ready" | "timeout" | "ack-timeout", exitCode: number) => {
    if (smokeProbeFinished) return;
    smokeProbeFinished = true;
    void (async () => {
      console.log(`[desktop] smoke probe completed: ${outcome}`);
      await shutdownDesktop(`desktop-smoke-probe-${outcome}`);
      try {
        mainWindow.close();
      } catch {}
      setTimeout(() => process.exit(exitCode), 250);
    })();
  };

  const smokeProbeTimeoutMs = Math.max(
    1000,
    Number(process.env.NOLO_DESKTOP_SMOKE_PROBE_TIMEOUT_MS ?? 20000),
  );
  const probeTimeoutTimer = setTimeout(() => finishSmokeProbe("timeout", 2), smokeProbeTimeoutMs);

  mainWindow.webview.on("dom-ready", () => {
    console.log("[desktop] smoke probe ready: dom-ready");
    console.log("[desktop] smoke probe dom-ready");

    if (smokeProbeAckFile) {
      console.log(`[desktop] smoke probe waiting for ack file: ${smokeProbeAckFile}`);
      void (async () => {
        const start = Date.now();
        const maxWaitMs = smokeProbeTimeoutMs;
        while (Date.now() - start < maxWaitMs) {
          if (existsSync(smokeProbeAckFile)) {
            clearTimeout(probeTimeoutTimer);
            console.log("[desktop] smoke probe ack received; initiating clean shutdown");
            if (smokeProbeExitDelayMs > 0) {
              await Bun.sleep(smokeProbeExitDelayMs);
            }
            finishSmokeProbe("dom-ready", 0);
            return;
          }
          await Bun.sleep(200);
        }
        console.error(`[desktop] smoke probe timed out waiting for ack file after ${maxWaitMs}ms`);
        finishSmokeProbe("ack-timeout", 2);
      })();
    } else {
      void (async () => {
        if (smokeProbeExitDelayMs > 0) {
          await Bun.sleep(smokeProbeExitDelayMs);
        }
        finishSmokeProbe("dom-ready", 0);
      })();
    }
  });
}

const desktopE2eScriptPath = process.env.NOLO_DESKTOP_E2E_SCRIPT_PATH?.trim();
if (desktopE2eScriptPath) {
  // Brief delay so entry.tsx can install the desktop console/host bridge before probe JS runs.
  const e2eInjectDelayMs = Math.max(
    0,
    Number(process.env.NOLO_DESKTOP_E2E_INJECT_DELAY_MS ?? 400),
  );
  mainWindow.webview.on("dom-ready", () => {
    setTimeout(() => {
      try {
        const script = readFileSync(desktopE2eScriptPath, "utf8");
        console.log(`[desktop e2e] executing script ${desktopE2eScriptPath}`);
        mainWindow.webview.executeJavascript(
          `globalThis.__NOLO_DESKTOP_E2E__ = true;\n${script}`
        );
      } catch (error) {
        console.error("[desktop e2e] failed to execute script", formatDiagnosticError(error));
      }
    }, e2eInjectDelayMs);
  });
}

const DEFAULT_DESKTOP_UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

const triggerBackgroundUpdateCheck = async (trigger: "initial" | "periodic") => {
  if (shutdownDesktopPromise) return;
  try {
    const response = await fetch(`${serverUrl}/api/desktop-updater`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: serverUrl,
      },
      body: JSON.stringify({ action: "check" }),
    });
    if (!response.ok && response.status !== 409) {
      console.warn(`[desktop] ${trigger} update check returned HTTP ${response.status}`);
    }
  } catch (error) {
    console.error(`[desktop] ${trigger} update check failed`, error);
  }
};

const scheduleDesktopUpdateChecks = () => {
  if (isDev || isSmokeProbe || isHeadlessProbe) return;
  // 检查可以自动进行；下载与安装始终由用户在设置页或工具栏显式触发。
  // 统一经由 /api/desktop-updater 走 desktopUpdaterCoordinator 串行锁：
  // 1) 不会与用户手动点击检查/下载竞态或清空 statusHistory；
  // 2) Windows 上 serverChild 内的 coordinator 也能直接拿到最新检查状态。
  const delayRaw = Number(process.env.NOLO_DESKTOP_UPDATE_CHECK_DELAY_MS ?? 12000);
  const delayMs = Number.isFinite(delayRaw) ? Math.max(0, delayRaw) : 12000;
  desktopUpdateInitialTimer = setTimeout(() => {
    desktopUpdateInitialTimer = undefined;
    void triggerBackgroundUpdateCheck("initial");
  }, delayMs);
  desktopUpdateInitialTimer.unref?.();

  const intervalRaw = Number(
    process.env.NOLO_DESKTOP_UPDATE_CHECK_INTERVAL_MS ?? DEFAULT_DESKTOP_UPDATE_CHECK_INTERVAL_MS,
  );
  if (Number.isFinite(intervalRaw) && intervalRaw > 0) {
    const intervalMs = Math.max(60_000, intervalRaw);
    desktopUpdatePeriodicTimer = setInterval(() => {
      void triggerBackgroundUpdateCheck("periodic");
    }, intervalMs);
    desktopUpdatePeriodicTimer.unref?.();
  }
};

scheduleDesktopUpdateChecks();

isDesktopBootReady = true;
desktopDiag("boot:ready", "desktop boot ready", {
  origin: serverUrl,
  smoke: isSmokeProbe,
});

// quit/close 必须确定性退出：清理若被残留句柄拖住（或 electrobun 在主进程
// 被终止前没等 async handler 跑完），看门狗强制 process.exit，保证 Windows
// 更新 helper 看到进程死亡、文件锁释放。
//
// 更新交接失败（旧子树未在预算内确认终止）时：仓库内没有可验证的
// close/before-quit 取消 API，无法真正中止原生退出，因此不伪装成功——
// 持久化用户可见的失败状态（下次启动设置页 statusHistory 显示）、
// launcher.log 显式报错、非零退出码。不宣称根治黑窗；Hutch 引擎窗口需真机验证。
const resolvePendingUpdateReady = async (): Promise<boolean | null> => {
  // 三态：true=有待应用更新；false=确认没有；null=探测出错/不可用（unknown）。
  // unknown 绝不能折叠成 false——否则失败交接会被当成「无 pending update」
  // 静默 exit(0)，更新无声丢弃。
  if (serverChild) {
    return probeServerChildUpdateReady({
      serverUrl,
      applyingUpdate: serverChildApplyingUpdate,
    });
  }
  try {
    const info = await Updater.updateInfo?.();
    if (info == null) return null;
    return Boolean(info.updateReady);
  } catch (error) {
    console.warn("[desktop] failed to read pending update info during quit", error);
    return null;
  }
};

const recordUpdateHandoffFailure = (stop: ServerChildStopOutcome) => {
  try {
    writeDesktopUpdateShutdownStatus(
      desktopChannelDir,
      buildDesktopUpdateShutdownStatusEntry({
        reason: stop.reason,
        detail: "detail" in stop ? stop.detail : undefined,
      }),
    );
  } catch (error) {
    console.error("[desktop] failed to persist update shutdown status", error);
  }
};

let shutdownExitStarted = false;
const shutdownDesktopAndExit = (reason: string, options?: { exitCode?: number }) => {
  if (shutdownExitStarted) return;
  shutdownExitStarted = true;
  const fallbackExitCode = options?.exitCode ?? 0;
  // 看门狗兜底与正常退出路径执行同一套交接证据规则：pending update 的旧子树
  // 终止证据未确认时绝不 exit(0)（更新会被无声丢弃），而是持久化用户可见的
  // 失败状态并带非零退出码。确认窗口内的 updateInfo 探测有界，不会二次挂死。
  const cancelWatchdog = armHardExitWatchdog(() => {
    void (async () => {
      const plan = await resolveQuitWatchdogExitPlan({
        stop: lastServerChildStop,
        resolveUpdateReady: resolvePendingUpdateReady,
      });
      if (!plan.handoffConfirmed) {
        console.error(
          `[desktop] shutdown watchdog fired (${reason}); server child stop ` +
            `evidence ${lastServerChildStop ? "not ok" : "missing"} ` +
            `(updateReady=${plan.updateReady === null ? "unknown" : plan.updateReady})`,
        );
      }
      if (plan.persistHandoffFailure) {
        desktopDiag(
          "quit:watchdog-handoff-failed",
          "watchdog fired with unconfirmed update quit handoff",
          {
            level: "error",
            reason,
            updateReady: plan.updateReady,
          },
        );
        console.error(
          `[desktop] update quit-handoff unconfirmed at watchdog deadline: ` +
            `recording user-visible status and exiting non-zero so the update is not silently dropped`,
        );
        recordUpdateHandoffFailure(
          lastServerChildStop ?? {
            ok: false,
            reason: "timeout",
            detail: "watchdog fired before server child stop evidence was recorded",
          },
        );
      }
      process.exit(plan.exitCode);
    })().catch((error) => {
      console.error("[desktop] shutdown watchdog exit decision failed", error);
      process.exit(lastServerChildStop?.ok ? 0 : 1);
    });
  });
  void (async () => {
    await shutdownDesktop(reason);
    cancelWatchdog();
    const stop = lastServerChildStop;
    if (stop && !stop.ok) {
      const updateReady = await resolvePendingUpdateReady();
      // unknown(null) 与 true 同样视为交接未确认：只有显式确认无更新
      // （false）才允许 exit(0)；否则持久化用户可见失败状态并非零退出。
      if (updateReady !== false) {
        desktopDiag("quit:update-handoff-failed", "update quit handoff aborted", {
          level: "error",
          reason: stop.reason,
          detail: "detail" in stop ? stop.detail : undefined,
          updateReady,
        });
        console.error(
          `[desktop] update quit-handoff failed: old server child tree did not terminate ` +
            `(${stop.reason}${"detail" in stop && stop.detail ? `: ${stop.detail}` : ""}; ` +
            `updateReady=${updateReady === null ? "unknown" : "true"}); ` +
            `recording user-visible status and exiting non-zero so the update is not silently dropped`,
        );
        recordUpdateHandoffFailure(stop);
        process.exit(1);
        return;
      }
      console.error(
        `[desktop] server child tree stop failed without a pending update ` +
          `(${stop.reason}${"detail" in stop && stop.detail ? `: ${stop.detail}` : ""})`,
      );
    }
    process.exit(fallbackExitCode);
  })();
};
shutdownDesktopAndExitRef = shutdownDesktopAndExit;

const saveMainWindowState = () => {
  try {
    const frame = mainWindow.getFrame();
    savePersistedWindowState(desktopChannelDir, adjustFrameForSave?.(frame) ?? frame);
  } catch (error) {
    console.warn("[desktop] failed to save window state", error);
  }
};

mainWindow.on("close", () => {
  saveMainWindowState();
  shutdownDesktopAndExit("desktop-window-close");
});

Electrobun.events.on("before-quit", () => {
  saveMainWindowState();
  shutdownDesktopAndExit("desktop-before-quit");
});
