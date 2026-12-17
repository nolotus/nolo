import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { getHostRuntimeExecutable } from "./agentRunProtocol";
import { isCompiledBinary, resolveCliEntrypointPath } from "./cliEnvHelpers";
import { getLogger } from "./diagnostics";
import { loadCliAuthorityBrokerTls } from "./cliAuthorityBrokerTls";
import type { CliAuthorityBrokerServerOptions } from "../database-engine/cliAuthorityBrokerServer";
import { createCliAuthorityBrokerSocketInvoker } from "../database-engine/cliAuthorityBrokerClient";

type BrokerProcessOptions = Pick<CliAuthorityBrokerServerOptions, "endpoint" | "dbPath" | "metadataPath" | "healthPath">;
// Set by the test preload, never inferred from a user's NOLO_HOME path.
const testOwnedBroker = () => process.env.NOLO_TEST_AUTHORITY_BROKER_LIFETIME === "1";

function stopOnParentExit(stop: () => void): void {
  // An unread pipe retains EOF even if the parent exits during startup.
  process.stdin.once("end", stop);
  process.stdin.once("error", stop);
  process.stdin.resume();
}

type StartupFailure = { message: string; code?: string; ownerPid?: number; cause?: StartupFailure };

function describeFailure(error: unknown, depth = 0): StartupFailure {
  if (!(error instanceof Error)) return { message: String(error) };
  const { message, code, ownerPid, cause } = error as Error & { code?: unknown; ownerPid?: unknown };
  return {
    message,
    ...(typeof code === "string" ? { code } : {}),
    ...(typeof ownerPid === "number" ? { ownerPid } : {}),
    ...(cause !== undefined && depth < 4 ? { cause: describeFailure(cause, depth + 1) } : {}),
  };
}

export async function startCliAuthorityBrokerProcess(options: BrokerProcessOptions): Promise<void> {
  const child = await launchBroker(options, true);
  child.unref();
}

async function launchBroker(options: BrokerProcessOptions, detached: boolean): Promise<ChildProcess> {
  const { endpoint, dbPath, metadataPath, healthPath } = options;
  if (!dbPath || !metadataPath || !healthPath) throw new Error("Missing authority broker paths");
  const entrypoint = isCompiledBinary() ? [] : [resolveCliEntrypointPath(import.meta.url)];
  const { PATH, HOME, USERPROFILE, LOCALAPPDATA, SystemRoot, TMPDIR, TEMP, TMP, NOLO_SERVER_AUTHORITY_DRIVER } = process.env;
  const testOwned = testOwnedBroker();
  const child = spawn(getHostRuntimeExecutable(), [
    ...entrypoint, detached ? "__authority-broker-supervise" : "__authority-broker",
    endpoint, resolve(dbPath), resolve(metadataPath), resolve(healthPath),
    ...(detached ? [] : [String(process.pid)]),
  ], {
    detached,
    windowsHide: true,
    // Only tests hold a lifetime pipe. Production deliberately outlives its launcher.
    stdio: [testOwned ? "pipe" : "ignore", "pipe", "ignore"],
    env: {
      PATH, HOME, USERPROFILE, LOCALAPPDATA, SystemRoot, TMPDIR, TEMP, TMP,
      NOLO_HOME: dirname(dirname(resolve(dbPath))),
      ...(NOLO_SERVER_AUTHORITY_DRIVER ? { NOLO_SERVER_AUTHORITY_DRIVER } : {}),
      ...(testOwned ? { NOLO_TEST_AUTHORITY_BROKER_LIFETIME: "1" } : {}),
    },
  });
  // A crashed child can close its read end before a graceful shutdown request.
  child.stdin?.on("error", () => {});
  const output = child.stdout!;
  try {
    await new Promise<void>((resolve, reject) => {
      let response = "";
      const timer = setTimeout(() => reject(new Error(`Authority broker startup timed out at ${endpoint}`)), 30_000);
      const done = (error?: Error) => {
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      child.once("error", done);
      child.once("exit", (_code, signal) => {
        if (signal) done(new Error(`Authority broker exited during startup (${signal})`));
        // A normal exit can arrive before stdout has delivered a structured error.
      });
      output.once("error", done);
      output.once("end", () => done(new Error("Authority broker exited before reporting readiness")));
      output.setEncoding("utf8");
      output.on("data", (chunk: string) => {
        response += chunk;
        if (response.length > 64 * 1024) return done(new Error("Oversized authority broker startup response"));
        const newline = response.indexOf("\n");
        if (newline < 0) return;
        try {
          const result = JSON.parse(response.slice(0, newline)) as { ok: boolean; error?: StartupFailure };
          if (result.ok === true) done();
          else if (result.error) done(Object.assign(new Error(result.error.message), result.error));
          else done(new Error("Invalid authority broker startup response"));
        } catch {
          done(new Error("Invalid authority broker startup response"));
        }
      });
    });
    return child;
  } catch (error) {
    child.stdin?.end();
    child.unref();
    throw error;
  } finally {
    output.destroy();
  }
}

const MAX_CONSECUTIVE_RESTART_LAUNCH_FAILURES = 5;
const RESTART_LAUNCH_BASE_DELAY_MS = 500;
const RESTART_LAUNCH_MAX_DELAY_MS = 5_000;

export type SuperviseBrokerHooks = {
  launchBroker?: (options: BrokerProcessOptions, detached: boolean) => Promise<ChildProcess>;
  loadTls?: typeof loadCliAuthorityBrokerTls;
  createInvoker?: typeof createCliAuthorityBrokerSocketInvoker;
  signal?: AbortSignal;
  probeIntervalMs?: number;
  restartDelayMs?: number;
  restartBackoffBaseMs?: number;
  restartBackoffMaxMs?: number;
  maxRestartLaunchFailures?: number;
  writeStdout?: (chunk: string) => void;
};

export async function superviseCliAuthorityBrokerProcess(
  args: string[],
  hooks?: SuperviseBrokerHooks,
): Promise<void> {
  const [endpoint, dbPath, metadataPath, healthPath] = args;
  const options = { endpoint: endpoint ?? "", dbPath, metadataPath, healthPath };
  const logger = getLogger("cli.authorityBroker");
  const stop = new AbortController();
  const requestStop = () => stop.abort();
  const externalSignal = hooks?.signal;
  if (externalSignal?.aborted) {
    stop.abort();
  } else {
    externalSignal?.addEventListener("abort", requestStop, { once: true });
  }
  const attachProcessSignals = !hooks;
  if (attachProcessSignals) {
    process.once("SIGTERM", requestStop);
    process.once("SIGINT", requestStop);
    if (testOwnedBroker()) stopOnParentExit(requestStop);
    process.stdout.on("error", () => {});
  }
  const launch = hooks?.launchBroker ?? launchBroker;
  const loadTls = hooks?.loadTls ?? loadCliAuthorityBrokerTls;
  const createInvoker = hooks?.createInvoker ?? createCliAuthorityBrokerSocketInvoker;
  const writeStdout = hooks?.writeStdout ?? ((chunk: string) => { process.stdout.write(chunk); });
  const probeIntervalMs = hooks?.probeIntervalMs ?? 5_000;
  const restartDelayMs = hooks?.restartDelayMs ?? 1_000;
  const restartBackoffBaseMs = hooks?.restartBackoffBaseMs ?? RESTART_LAUNCH_BASE_DELAY_MS;
  const restartBackoffMaxMs = hooks?.restartBackoffMaxMs ?? RESTART_LAUNCH_MAX_DELAY_MS;
  const maxRestartLaunchFailures = hooks?.maxRestartLaunchFailures ?? MAX_CONSECUTIVE_RESTART_LAUNCH_FAILURES;
  let ready = false;
  let consecutiveLaunchFailures = 0;
  try {
    if (!metadataPath) throw new Error("Missing authority broker metadata path");
    const tls = await loadTls(metadataPath);
    while (!stop.signal.aborted) {
      let child: ChildProcess;
      try {
        child = await launch(options, false);
        consecutiveLaunchFailures = 0;
      } catch (launchError) {
        if (!ready || stop.signal.aborted) throw launchError;
        consecutiveLaunchFailures += 1;
        if (consecutiveLaunchFailures >= maxRestartLaunchFailures) {
          logger.error("Authority broker worker restart exceeded retry budget", launchError, {
            endpoint,
            consecutiveLaunchFailures,
            maxRestartLaunchFailures,
          });
          throw launchError;
        }
        const backoffMs = Math.min(
          restartBackoffMaxMs,
          restartBackoffBaseMs * (2 ** (consecutiveLaunchFailures - 1)),
        );
        logger.warn("Authority broker worker restart failed; retrying after backoff", launchError, {
          endpoint,
          consecutiveLaunchFailures,
          maxRestartLaunchFailures,
          backoffMs,
        });
        await delay(backoffMs, undefined, { signal: stop.signal }).catch(() => {});
        continue;
      }
      logger.info("Authority broker worker ready", { endpoint, workerPid: child.pid, supervisorPid: process.pid });
      if (!ready) {
        writeStdout('{"ok":true}\n');
        ready = true;
      }
      const workerExit = new AbortController();
      const exited = child.exitCode !== null || child.signalCode !== null
        ? Promise.resolve(workerExit.abort())
        : new Promise<void>((resolve) => child.once("exit", () => {
          workerExit.abort();
          resolve();
        }));
      const workerRunning = AbortSignal.any([workerExit.signal, stop.signal]);
      const invoke = createInvoker({ endpoint: options.endpoint, timeoutMs: 2_000, tls });
      let failures = 0;
      while (!workerRunning.aborted && failures < 3) {
        await delay(probeIntervalMs, undefined, { signal: workerRunning }).catch(() => {});
        if (workerRunning.aborted) break;
        try {
          const health = await invoke({ type: "status" });
          failures = health.ok && health.result.type === "status" ? 0 : failures + 1;
        } catch (error) {
          failures += 1;
          logger.warn("Authority broker storage probe failed", error, { endpoint, workerPid: child.pid, failures });
        }
      }
      invoke.close?.();
      if (child.exitCode === null && child.signalCode === null) {
        if (!stop.signal.aborted) logger.warn("Restarting unresponsive authority broker worker", { endpoint, workerPid: child.pid });
        if (child.stdin) child.stdin.end();
        else child.kill("SIGTERM");
        const killed = await Promise.race([exited.then(() => true), delay(5_000, false, { ref: false })]);
        if (!killed) {
          child.kill("SIGKILL");
          await exited;
        }
      }
      // Only this supervisor's own worker is ever signalled. Wait for it to
      // exit before the next worker attempts to acquire database ownership.
      if (!stop.signal.aborted) await delay(restartDelayMs, undefined, { signal: stop.signal }).catch(() => {});
    }
  } catch (error) {
    process.exitCode = 1;
    const failure = JSON.stringify({ ok: false, error: describeFailure(error) });
    if (!ready) writeStdout(`${failure}\n`);
    logger.error("Authority broker supervisor stopped", error, { endpoint, ready });
  } finally {
    externalSignal?.removeEventListener("abort", requestStop);
    if (attachProcessSignals) {
      process.off("SIGTERM", requestStop);
      process.off("SIGINT", requestStop);
      if (testOwnedBroker()) process.stdin.destroy();
    }
  }
}

/** Foreground worker. It can also run under an OS service supervisor. */
export async function runCliAuthorityBrokerProcess(
  args: string[],
  options?: { waitForClose?: boolean },
): Promise<void> {
  const [endpoint, dbPath, metadataPath, healthPath, supervisor] = args;
  process.stdout.on("error", () => {}); // The initiating client may have exited.
  try {
    if ((args.length !== 4 && args.length !== 5) || ![dbPath, metadataPath, healthPath].every(isAbsolute)) {
      throw new Error("Expected authority broker endpoint and absolute database, metadata and health paths");
    }
    if (!/^tcp:\/\/127\.0\.0\.1:[0-9]+$/.test(endpoint!)) {
      throw new Error("Authority broker must listen on IPv4 loopback");
    }
    const [
      { getOrCreateCliAuthorityBrokerServer },
      { createSqliteAuthorityStore },
      { migrateLegacyLevelDbToSqliteIfNeeded },
    ] = await Promise.all([
      import("../database-engine/cliAuthorityBrokerServer"),
      import("../database-engine/sqliteAuthorityStore"),
      import("../database-engine/levelDbToSqliteMigrator"),
    ]);
    let requestClose: (() => void) | undefined;
    const broker = await getOrCreateCliAuthorityBrokerServer({
      endpoint: endpoint!, dbPath: dbPath!, metadataPath, healthPath, keepProcessAlive: true,
      tls: await loadCliAuthorityBrokerTls(metadataPath!),
      ...(supervisor === String(process.ppid) ? { supervisorPid: process.ppid } : {}),
      onShutdown: () => requestClose?.(),
      createStore: async () => {
        const hadExistingSqlite = existsSync(dbPath!);
        try {
          const migration = await migrateLegacyLevelDbToSqliteIfNeeded({ sqliteDbPath: dbPath! });
          if (migration.migrated) {
            getLogger("cli.authorityBroker").info("Migrated legacy LevelDB to SQLite", {
              dbPath,
              entryCount: migration.entryCount,
            });
          } else if (migration.repacked) {
            getLogger("cli.authorityBroker").info("Repacked legacy ROWID SQLite to WITHOUT ROWID + NLZ1", {
              dbPath,
              entryCount: migration.entryCount,
            });
          }
        } catch (error) {
          if ((error as { code?: unknown })?.code === "LEVEL_LOCKED") {
            throw error;
          }
          if (hadExistingSqlite || existsSync(dbPath!)) {
            getLogger("cli.authorityBroker").warn(
              "Legacy SQLite repack failed; skipping repack and opening existing SQLite database in place",
              error,
              { dbPath },
            );
          } else {
            getLogger("cli.authorityBroker").warn(
              "Legacy LevelDB migration failed; preserving data/leveldb untouched and opening fresh SQLite database",
              error,
              { dbPath },
            );
          }
        }
        return createSqliteAuthorityStore(dbPath!);
      },
    });
    let resolveClosed: (() => void) | undefined;
    const closed = options?.waitForClose
      ? new Promise<void>((resolve) => {
          resolveClosed = resolve;
        })
      : null;
    let closing = false;
    const close = () => {
      if (closing) return;
      closing = true;
      if (testOwnedBroker()) process.stdin.destroy();
      void broker.close()
        .then(() => {
          resolveClosed?.();
        })
        .catch((error) => {
          getLogger("cli.authorityBroker").error("Authority broker worker shutdown failed", error);
          process.exit(1);
        });
    };
    requestClose = close;
    process.once("SIGTERM", close);
    process.once("SIGINT", close);
    if (testOwnedBroker()) stopOnParentExit(close);
    process.stdout.write('{"ok":true}\n');
    if (closed) {
      await closed;
    }
  } catch (error) {
    process.exitCode = 1;
    process.stdout.write(`${JSON.stringify({ ok: false, error: describeFailure(error) })}\n`);
  }
}
