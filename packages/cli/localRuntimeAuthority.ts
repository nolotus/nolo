import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { SecureContextOptions } from "node:tls";

import { toErrorMessage } from "core/errorMessage";
import {
  CliAuthorityBrokerUnavailableError,
  createCliAuthorityBrokerClient,
  createCliAuthorityBrokerSocketInvoker,
  createCliAuthorityDialogTurnClient,
  isCliAuthorityBrokerTimeoutError,
  isCliAuthorityBrokerUnavailableError,
} from "../database-engine/cliAuthorityBrokerClient";
import type { CliAuthorityBrokerClientOptions } from "../database-engine/cliAuthorityBrokerClient";
import { CLI_AUTHORITY_BROKER_PROTOCOL_VERSION } from "../database-engine/cliAuthorityBrokerTypes";
import type { DialogTurnAuthority } from "shared/contracts/dialogTurnAuthority";
import {
  attachLocalDialogTurnAuthority,
  propagateLocalDialogTurnAuthority,
  resolveLocalDialogTurnAuthority,
} from "./client/localDialogTurnAuthority";
import { startCliAuthorityBrokerProcess } from "./cliAuthorityBrokerProcess";
import { getLogger } from "./diagnostics";
import { loadCliAuthorityBrokerTls } from "./cliAuthorityBrokerTls";
import type { CliAuthorityBrokerServerOptions } from "../database-engine/cliAuthorityBrokerServer";
import {
  resolveCliAuthorityBrokerEndpoint,
  resolveCliAuthorityBrokerHealthPath,
  resolveCliAuthorityBrokerMetadataPath,
} from "../database-engine/cliAuthorityStoreDriver";
import { isLevelLockError } from "../database/levelLockError";
import { resolveCliLocalRuntimeDbPath } from "./localRuntimeDb";
import type {
  AuthorityBatchOperation,
  AuthorityIteratorOptions,
  AuthorityStore,
} from "../database-engine/authorityStoreTypes";
import { createLegacyServerDb } from "../database-engine/legacyServerDb";

type EnvLike = Record<string, string | undefined>;

type ResolveCliLocalRuntimeAuthorityOptions = {
  env?: EnvLike;
  homeDir?: string;
};

function ensureDbParentDir(dbPath: string) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
}

function findCliAuthorityCorruption(error: unknown): unknown {
  const seen = new Set<unknown>();
  let current = error;
  while (current && !seen.has(current)) {
    seen.add(current);
    if ((current as { code?: unknown }).code === "LEVEL_CORRUPTION" || /Corruption:|missing files/i.test(toErrorMessage(current))) return current;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

function throwCliAuthorityStartupError(error: unknown): never {
  const corruption = findCliAuthorityCorruption(error);
  if (corruption) {
    throw new Error(`Local authority database corruption: ${toErrorMessage(corruption)}`, { cause: error });
  }
  throw error;
}

/** Level lock (shared pure seam) plus CLI broker bind/start contention shapes. */
function isCliAuthorityLockError(error: unknown) {
  if (findCliAuthorityCorruption(error)) return false;
  const seen = new Set<unknown>();
  let current = error;
  while (current && !seen.has(current)) {
    seen.add(current);
    if (isLevelLockError(current)) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return /EADDRINUSE|Failed to listen/i.test(toErrorMessage(error));
}

async function sleep(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

const DEFAULT_ATTACH_BACKOFF_MS = [100, 200, 400, 800] as const;
const DEFAULT_ATTACH_RETRY_BUDGET_MS = 9_000;

function findOwnerPid(error: unknown): number | undefined {
  const seen = new Set<unknown>();
  let current = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const pid = (current as { ownerPid?: unknown }).ownerPid;
    if (typeof pid === "number" && Number.isInteger(pid) && pid > 0) {
      return pid;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

function isTransientBrokerOpenError(error: unknown): boolean {
  return (
    isCliAuthorityBrokerUnavailableError(error) ||
    isCliAuthorityBrokerTimeoutError(error)
  );
}

type CliAuthorityBrokerConnectDeps = {
  createClient: (options: CliAuthorityBrokerClientOptions) => AuthorityStore;
  startBroker: (options: Omit<CliAuthorityBrokerServerOptions, "createStore">) => Promise<unknown>;
  sleep: (ms: number) => Promise<void>;
  verifyBroker?: (args: { endpoint: string; metadataPath: string; dbPath: string }, liveLocation?: string) => void;
  /**
   * Gracefully stops a verified outdated broker process (same endpoint + matching
   * `__authority-broker(-supervise)` command line) so the CLI can seamlessly
   * start a protocol-compatible replacement without forcing manual `kill -TERM`.
   */
  restartOutdatedBroker?: (args: { endpoint: string; metadataPath: string; dbPath: string }) => Promise<boolean>;
  /**
   * PERF: 快速路径开关——先尝试直接 open 连到已有 broker，跳过 startBroker
   * 的 LevelDB open + lock 检测。生产默认 true；测试 mock 的 open 不做真实
   * socket 连接，传 false 跳过快速路径走原有 startBroker 流程。
   */
  useFastPath?: boolean;
  /** Total retry/backoff budget (ms) when lock or endpoint contention indicates a live owner. */
  attachRetryBudgetMs?: number;
  /** Backoff steps (ms); final step repeats until budget is exhausted. */
  attachBackoffMs?: readonly number[];
};

const defaultCliAuthorityBrokerConnectDeps: CliAuthorityBrokerConnectDeps = {
  createClient: (options) => createCliAuthorityBrokerClient(options),
  startBroker: startCliAuthorityBrokerProcess,
  sleep,
  useFastPath: true,
};

function normalizePathForCompare(filePath: string): string {
  return process.platform === "win32" ? filePath.toLowerCase() : filePath;
}

function resolvePathSafe(targetPath: string): string {
  const abs = path.resolve(targetPath);
  try {
    return fs.realpathSync(abs);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const parent = path.dirname(abs);
    if (parent !== abs && fs.existsSync(parent)) {
      return path.join(fs.realpathSync(parent), path.basename(abs));
    }
    return abs;
  }
}

const LEGACY_AUTHORITY_DB_BASENAMES = new Set(["leveldb", "leveldb.sqlite"]);

export function isLegacyLevelDbSibling(liveLocation: string, expectedDbPath: string): boolean {
  try {
    const liveDir = path.dirname(path.resolve(liveLocation));
    const expectedDir = path.dirname(path.resolve(expectedDbPath));
    const resolvedLiveDir = fs.existsSync(liveDir) ? fs.realpathSync(liveDir) : liveDir;
    const resolvedExpectedDir = fs.existsSync(expectedDir) ? fs.realpathSync(expectedDir) : expectedDir;
    const sameParent =
      normalizePathForCompare(resolvedLiveDir) === normalizePathForCompare(resolvedExpectedDir);
    return (
      sameParent &&
      LEGACY_AUTHORITY_DB_BASENAMES.has(normalizePathForCompare(path.basename(liveLocation))) &&
      normalizePathForCompare(path.basename(expectedDbPath)) === "authority.sqlite"
    );
  } catch {
    return false;
  }
}

export function verifyBrokerDatabase(args: { endpoint: string; metadataPath: string; dbPath: string }, liveLocation?: string) {
  const expected = resolvePathSafe(args.dbPath);
  if (typeof liveLocation === "string" && isLegacyLevelDbSibling(liveLocation, expected)) {
    throw Object.assign(
      new Error(`Authority broker at ${args.endpoint} is still serving legacy database at ${liveLocation}; upgrading to ${args.dbPath}`),
      { code: "BROKER_PROTOCOL_OUTDATED" },
    );
  }
  let resolvedLive: string | undefined;
  if (typeof liveLocation === "string") {
    try {
      resolvedLive = resolvePathSafe(liveLocation);
    } catch {
      resolvedLive = undefined;
    }
  }
  if (
    resolvedLive === undefined ||
    normalizePathForCompare(resolvedLive) !== normalizePathForCompare(expected)
  ) {
    throw new Error(`Authority broker at ${args.endpoint} does not match the requested database ${args.dbPath}`);
  }
}

export type BrokerUpgradeMetadata = {
  pid: number;
  supervisorPid?: number;
  protocolVersion: unknown;
  location?: string;
};

function readBrokerUpgradeMetadata(args: { endpoint: string; metadataPath: string }): BrokerUpgradeMetadata | undefined {
  try {
    const metadata = JSON.parse(fs.readFileSync(args.metadataPath, "utf8"));
    if (metadata.endpoint !== args.endpoint || !isBrokerPid(metadata.pid)) return undefined;
    return {
      pid: metadata.pid,
      supervisorPid: isBrokerPid(metadata.supervisorPid) ? metadata.supervisorPid : undefined,
      protocolVersion: metadata.protocolVersion === undefined ? 1 : metadata.protocolVersion,
      location: typeof metadata.location === "string" ? metadata.location : undefined,
    };
  } catch {
    return undefined;
  }
}

function isBrokerPid(pid: unknown): pid is number {
  return typeof pid === "number" && Number.isInteger(pid) && pid > 0 && pid <= 0x7fffffff;
}

function brokerPidHasExited(pid: number): boolean {
  try {
    process.kill(pid, 0); // Liveness probe only; never signal an existing broker to stop.
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

function findLegacyBrokerOwner(args: { endpoint: string; metadataPath: string; dbPath: string }): number | undefined {
  try {
    const metadata = JSON.parse(fs.readFileSync(args.metadataPath, "utf8"));
    if (
      metadata.transportSecurity !== undefined ||
      metadata.supervisorPid !== undefined ||
      metadata.endpoint !== args.endpoint ||
      !Number.isInteger(metadata.pid) ||
      metadata.pid <= 0 ||
      typeof metadata.location !== "string"
    ) {
      return undefined;
    }
    const candidateDbPaths = [args.dbPath];
    if (isLegacyLevelDbSibling(metadata.location, args.dbPath)) {
      for (const legacyBasename of LEGACY_AUTHORITY_DB_BASENAMES) {
        const legacySiblingPath = path.join(path.dirname(args.dbPath), legacyBasename);
        if (normalizePathForCompare(legacySiblingPath) !== normalizePathForCompare(args.dbPath)) {
          candidateDbPaths.push(legacySiblingPath);
        }
      }
    }
    const resolvedMetaLocation = resolvePathSafe(metadata.location);
    for (const candidateDbPath of candidateDbPaths) {
      try {
        const owner = JSON.parse(fs.readFileSync(`${candidateDbPath}.owner`, "utf8"));
        if (
          owner.pid === metadata.pid &&
          normalizePathForCompare(resolvedMetaLocation) ===
            normalizePathForCompare(resolvePathSafe(candidateDbPath))
        ) {
          process.kill(metadata.pid, 0);
          return metadata.pid;
        }
      } catch {
        // Try next candidate owner file.
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function isOutdatedBrokerProtocolError(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === "object" &&
    (error as { code?: unknown }).code === "BROKER_PROTOCOL_OUTDATED"
  );
}

function readProcessCommandLine(pid: number): string | undefined {
  if (process.platform === "win32") {
    try {
      const sysRoot = process.env.SystemRoot || process.env.WINDIR || "C:\\Windows";
      const psExe = path.join(sysRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      const output = execFileSync(
        psExe,
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `[Console]::OutputEncoding = [Text.Encoding]::UTF8; (Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue).CommandLine`,
        ],
        {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          timeout: 5_000,
          windowsHide: true,
        },
      ).trim();
      return output || undefined;
    } catch {
      return undefined;
    }
  }
  try {
    const output = execFileSync("ps", ["-ww", "-p", String(pid), "-o", "args="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2_000,
    }).trim();
    return output || undefined;
  } catch {
    return undefined;
  }
}

export function isVerifiedBrokerOwnerCommandLine(
  cmdLine: string | undefined,
  expected: { endpoint: string; commandToken: "__authority-broker-supervise" | "__authority-broker" },
): boolean {
  if (!cmdLine) return false;
  const tokens = cmdLine
    .trim()
    .split(/\s+/)
    .map((token) => token.replace(/^["']|["']$/g, ""));
  const idx = tokens.indexOf(expected.commandToken);
  return idx > 0 && tokens[idx + 1] === expected.endpoint;
}

const DEFAULT_OUTDATED_BROKER_EXIT_TIMEOUT_MS = 7_000;
const DEFAULT_OUTDATED_BROKER_POLL_MS = 100;

export async function stopVerifiedOutdatedBrokerProcess(
  args: { endpoint: string; metadataPath: string; dbPath: string },
  options?: {
    readMetadata?: () => BrokerUpgradeMetadata | undefined;
    readCommandLine?: (pid: number) => string | undefined;
    signalProcess?: (pid: number, signal: NodeJS.Signals) => void;
    hasExited?: (pid: number) => boolean;
    sleepFn?: (ms: number) => Promise<void>;
    timeoutMs?: number;
    pollMs?: number;
  },
): Promise<boolean> {
  const readMetadata = options?.readMetadata ?? (() => readBrokerUpgradeMetadata(args));
  const readCommandLine = options?.readCommandLine ?? readProcessCommandLine;
  const signalProcess = options?.signalProcess ?? ((pid, signal) => { process.kill(pid, signal); });
  const hasExited = options?.hasExited ?? brokerPidHasExited;
  const sleepFn = options?.sleepFn ?? sleep;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_OUTDATED_BROKER_EXIT_TIMEOUT_MS;
  const pollMs = options?.pollMs ?? DEFAULT_OUTDATED_BROKER_POLL_MS;

  const metadata = readMetadata();
  const isOutdatedProtocol =
    metadata !== undefined &&
    typeof metadata.protocolVersion === "number" &&
    Number.isInteger(metadata.protocolVersion) &&
    metadata.protocolVersion >= 1 &&
    metadata.protocolVersion < CLI_AUTHORITY_BROKER_PROTOCOL_VERSION;
  const isLegacyLocation =
    metadata?.location !== undefined &&
    isLegacyLevelDbSibling(metadata.location, args.dbPath);
  if (
    !metadata ||
    !isBrokerPid(metadata.pid) ||
    (!isOutdatedProtocol && !isLegacyLocation)
  ) {
    return false;
  }

  const ownerPid = metadata.supervisorPid ?? metadata.pid;
  if (!isBrokerPid(ownerPid) || ownerPid === process.pid || metadata.pid === process.pid) {
    return false;
  }

  const commandToken = metadata.supervisorPid
    ? "__authority-broker-supervise"
    : "__authority-broker";
  const cmdLine = readCommandLine(ownerPid);
  if (!isVerifiedBrokerOwnerCommandLine(cmdLine, { endpoint: args.endpoint, commandToken })) {
    return false;
  }

  const upgradeReason = isOutdatedProtocol
    ? `protocol ${metadata.protocolVersion} < ${CLI_AUTHORITY_BROKER_PROTOCOL_VERSION}`
    : `legacy database location ${metadata.location}`;
  getLogger("cli.authorityBroker").info(
    `Stopping outdated CLI Authority Broker (${upgradeReason}, PID ${ownerPid}) at ${args.endpoint} for seamless upgrade`,
  );

  try {
    signalProcess(ownerPid, "SIGTERM");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ESRCH") {
      return false;
    }
  }

  let signaledOrphanWorker = false;
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const ownerGone = hasExited(ownerPid);
    const workerGone = ownerPid === metadata.pid ? ownerGone : hasExited(metadata.pid);
    if (ownerGone && workerGone) {
      return true;
    }
    if (
      process.platform === "win32" &&
      ownerGone &&
      !workerGone &&
      !signaledOrphanWorker &&
      ownerPid !== metadata.pid
    ) {
      signaledOrphanWorker = true;
      const workerCmdLine = readCommandLine(metadata.pid);
      if (
        isVerifiedBrokerOwnerCommandLine(workerCmdLine, {
          endpoint: args.endpoint,
          commandToken: "__authority-broker",
        })
      ) {
        try {
          signalProcess(metadata.pid, "SIGTERM");
        } catch {
          // Worker may already have exited.
        }
      }
    }
    if (Date.now() >= deadline) {
      return false;
    }
    await sleepFn(pollMs);
  }
}

export async function connectCliAuthorityBroker(args: {
  endpoint: string;
  metadataPath: string;
  healthPath: string;
  dbPath: string;
  tls?: SecureContextOptions;
  deps?: Partial<CliAuthorityBrokerConnectDeps>;
}) {
  const deps: CliAuthorityBrokerConnectDeps = {
    ...defaultCliAuthorityBrokerConnectDeps,
    ...args.deps,
  };
  const restartOutdatedBroker =
    deps.restartOutdatedBroker ??
    ((target) => stopVerifiedOutdatedBrokerProcess(target, { sleepFn: deps.sleep }));

  type ConnectedBrokerClient = {
    client: AuthorityStore;
    closeInvoker: () => void;
  };

  async function connectClient(allowOutdatedRestart: boolean): Promise<ConnectedBrokerClient> {
    const invoke = createCliAuthorityBrokerSocketInvoker({ endpoint: args.endpoint, tls: args.tls });
    const readBrokerProcess = () => readBrokerUpgradeMetadata(args);
    const clientOptions = { endpoint: args.endpoint, invoke, readBrokerProcess };
    const client = deps.createClient({
      ...clientOptions,
      requireDialogTurn: true,
      ...(deps.verifyBroker ? { verifyLocation: (location?: string) => deps.verifyBroker!(args, location) } : {}),
    });
    attachLocalDialogTurnAuthority(client, createCliAuthorityDialogTurnClient(clientOptions));

    const backoffSchedule = deps.attachBackoffMs?.length
      ? deps.attachBackoffMs
      : DEFAULT_ATTACH_BACKOFF_MS;
    const retryBudgetMs = deps.attachRetryBudgetMs ?? DEFAULT_ATTACH_RETRY_BUDGET_MS;
    let waitedMs = 0;
    let backoffStep = 0;
    let lastAttachError: unknown;

    const waitBackoff = async () => {
      if (waitedMs >= retryBudgetMs) return false;
      const delay = backoffSchedule[Math.min(backoffStep, backoffSchedule.length - 1)]!;
      if (waitedMs > 0 && waitedMs + delay > retryBudgetMs) return false;
      backoffStep += 1;
      const startedAt = Date.now();
      await deps.sleep(delay);
      waitedMs += Math.max(delay, Date.now() - startedAt);
      return true;
    };

    async function attachToExistingBroker(attempts: number) {
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        if (!(await waitBackoff())) return false;
        const probeStartedAt = Date.now();
        try {
          await client.open();
          return true;
        } catch (error) {
          waitedMs += Date.now() - probeStartedAt;
          if (!isTransientBrokerOpenError(error)) throw error;
          lastAttachError = error;
        }
      }
      return false;
    }

    // PERF: 快速路径——先尝试直接 open 连到已有 broker。如果 broker 已
    // 存在（TUI/daemon/之前的 agent run 启动的），open 会立即成功，跳过
    // startBroker 的 LevelDB open + lock 检测（实测撞锁路径 ~800ms，
    // 直接 open ~10ms）。若 broker 不存在或因宿主事件循环瞬时繁忙超时，
    // 落入下方的 startBroker + 锁检测/有界退避附着恢复流程。
    const runConnectFlow = async (): Promise<AuthorityStore> => {
      if (deps.useFastPath) {
        try {
          await client.open();
          return client;
        } catch (error) {
          if (!isTransientBrokerOpenError(error)) throw error;
          lastAttachError = error;
        }
      }

      const metadata = readBrokerProcess();
      if (metadata && typeof metadata.protocolVersion === "number" && Number.isInteger(metadata.protocolVersion) && metadata.protocolVersion >= 1 &&
          metadata.protocolVersion < CLI_AUTHORITY_BROKER_PROTOCOL_VERSION && brokerPidHasExited(metadata.pid) &&
          (metadata.supervisorPid === undefined || brokerPidHasExited(metadata.supervisorPid))) {
        getLogger("cli.authorityBroker").warn(
          `Stale CLI Authority Broker metadata at ${args.metadataPath} for ${args.endpoint} (protocol ${metadata.protocolVersion}, worker PID ${metadata.pid}). The recorded broker is no longer running; attempting normal startup with protocol ${CLI_AUTHORITY_BROKER_PROTOCOL_VERSION} on the same database.`,
        );
      }

      try {
        await deps.startBroker({
          endpoint: args.endpoint,
          metadataPath: args.metadataPath,
          healthPath: args.healthPath,
          dbPath: args.dbPath,
        });
        await client.open();
        return client;
      } catch (error) {
        if (!isCliAuthorityLockError(error)) throwCliAuthorityStartupError(error);

        if (await attachToExistingBroker(5)) {
          return client;
        }

        let lastError: unknown = error;
        while (await waitBackoff()) {
          try {
            await deps.startBroker({
              endpoint: args.endpoint,
              metadataPath: args.metadataPath,
              healthPath: args.healthPath,
              dbPath: args.dbPath,
            });
            await client.open();
            return client;
          } catch (retryError) {
            lastError = retryError;
            if (isCliAuthorityLockError(retryError)) {
              if (await attachToExistingBroker(2)) {
                return client;
              }
              continue;
            }
            if (isTransientBrokerOpenError(retryError)) {
              lastAttachError = retryError;
              continue;
            }
            throwCliAuthorityStartupError(retryError);
          }
        }
        const lastMessage = toErrorMessage(lastError);
        const attachCause = lastAttachError instanceof Error ? lastAttachError.cause : undefined;
        const attachMessage = lastAttachError
          ? [toErrorMessage(lastAttachError), ...(attachCause ? [toErrorMessage(attachCause)] : [])].join(" / ")
          : "";
        const portInUse = (
          lastError !== null && typeof lastError === "object" &&
          "code" in lastError && lastError.code === "EADDRINUSE"
        ) || /EADDRINUSE/i.test(lastMessage);
        const ownerPid = findOwnerPid(lastError);
        const legacyOwner = args.tls ? findLegacyBrokerOwner(args) : undefined;
        if (legacyOwner !== undefined) {
          throw new Error(`CLI authority broker upgrade requires exit of the previous Nolo process (PID ${legacyOwner}). Close its Nolo window or let it finish, then retry. The new broker will reopen the same database.`, {
            cause: lastError,
          });
        }
        let detail = "";
        if (portInUse) {
          detail = `: EADDRINUSE (${lastMessage}). The broker endpoint is already in use; check the process using it or set NOLO_CLI_AUTHORITY_BROKER_PORT to a free port for all local CLI processes`;
        } else {
          const parts = [
            ownerPid !== undefined ? `ownerPid=${ownerPid}` : undefined,
            lastMessage || undefined,
            attachMessage && attachMessage !== lastMessage ? `attach=${attachMessage}` : undefined,
          ].filter(Boolean);
          if (parts.length > 0) {
            detail = `: ${parts.join("; ")}`;
          }
        }
        throw new Error(`CLI authority broker could not attach or take ownership for ${args.endpoint}${detail}`, {
          cause: lastError,
        });
      }
    };

    try {
      const connected = await runConnectFlow();
      return { client: connected, closeInvoker: () => invoke.close?.() };
    } catch (error) {
      if (allowOutdatedRestart && isOutdatedBrokerProtocolError(error)) {
        invoke.close?.();
        if (await restartOutdatedBroker(args)) {
          return await connectClient(false);
        }
      }
      invoke.close?.();
      throw error;
    }
  }

  let active = await connectClient(true);
  let reconnecting: Promise<AuthorityStore> | null = null;
  let closed = false;

  async function reconnect(failedClient: AuthorityStore) {
    if (closed) {
      throw new CliAuthorityBrokerUnavailableError(
        args.endpoint,
        new Error(`CLI authority broker client at ${args.endpoint} is closed`),
      );
    }
    if (active.client !== failedClient) return active.client;
    reconnecting ??= connectClient(true)
      .then(async (next) => {
        if (closed) {
          try {
            await next.client.close();
          } catch {}
          next.closeInvoker();
          throw new CliAuthorityBrokerUnavailableError(
            args.endpoint,
            new Error(`CLI authority broker client at ${args.endpoint} is closed`),
          );
        }
        const previous = active;
        active = next;
        previous.closeInvoker();
        return next.client;
      })
      .finally(() => {
        reconnecting = null;
      });
    return reconnecting;
  }

  async function runWithSelfHealing<T>(
    operation: (activeClient: AuthorityStore) => Promise<T>
  ): Promise<T> {
    const attemptClient = active.client;
    try {
      return await operation(attemptClient);
    } catch (error) {
      if (closed || !isCliAuthorityBrokerUnavailableError(error)) throw error;
      const recoveredClient = await reconnect(attemptClient);
      return operation(recoveredClient);
    }
  }

  const wrappedStore: AuthorityStore = {
    get capabilities() {
      return active.client.capabilities;
    },
    get location() {
      return active.client.location;
    },
    get status() {
      return active.client.status;
    },
    open: () => runWithSelfHealing((activeClient) => activeClient.open()),
    async close() {
      closed = true;
      if (reconnecting) {
        await reconnecting.catch(() => {});
      }
      const current = active;
      try {
        await current.client.close();
      } finally {
        current.closeInvoker();
      }
    },
    get: (key: string) =>
      runWithSelfHealing((activeClient) => activeClient.get(key)),
    batchGet: (keys: string[]) =>
      runWithSelfHealing((activeClient) => {
        if (typeof activeClient.batchGet === "function") {
          return activeClient.batchGet(keys);
        }
        return Promise.all(
          keys.map(async (key) => {
            try {
              const value = await activeClient.get(key);
              return value === undefined
                ? { ok: false as const, error: { code: "NOT_FOUND", message: "Key not found" } }
                : { ok: true as const, value };
            } catch (error) {
              if (isCliAuthorityBrokerUnavailableError(error)) {
                throw error;
              }
              return {
                ok: false as const,
                error: {
                  code: typeof (error as { code?: unknown })?.code === "string"
                    ? (error as { code: string }).code
                    : "BROKER_INTERNAL_ERROR",
                  message: toErrorMessage(error),
                },
              };
            }
          }),
        );
      }),
    conditionalPut: (key: string, expectedRevision: number | null, value: unknown) =>
      runWithSelfHealing((activeClient) => {
        if (!activeClient.conditionalPut) {
          throw new Error("CLI authority broker does not support conditionalPut");
        }
        return activeClient.conditionalPut(key, expectedRevision, value);
      }),
    conditionalDelete: (key: string, expectedRevision: number) =>
      runWithSelfHealing((activeClient) => {
        if (!activeClient.conditionalDelete) {
          throw new Error("CLI authority broker does not support conditionalDelete");
        }
        return activeClient.conditionalDelete(key, expectedRevision);
      }),
    put: (key: string, value: unknown) =>
      runWithSelfHealing((activeClient) => activeClient.put(key, value)),
    del: (key: string) =>
      runWithSelfHealing((activeClient) => activeClient.del(key)),
    batchWrite: (ops: AuthorityBatchOperation[]) =>
      runWithSelfHealing((activeClient) => activeClient.batchWrite(ops)),
    createBatch() {
      const ops: AuthorityBatchOperation[] = [];
      return {
        put(key: string, value: unknown) {
          ops.push({ type: "put", key, value });
        },
        del(key: string) {
          ops.push({ type: "del", key });
        },
        write: () =>
          runWithSelfHealing((activeClient) => activeClient.batchWrite(ops)),
      };
    },
    iterator(options: AuthorityIteratorOptions = {}) {
      return (async function* iterate() {
        let activeOptions = options;
        let lastYieldedKey: string | undefined;
        let skipResumeKey = false;
        let recovered = false;
        let yieldedCount = 0;
        const hasFiniteLimit =
          typeof options.limit === "number" && Number.isSafeInteger(options.limit) && options.limit >= 0;

        while (true) {
          const attemptClient = active.client;
          try {
            for await (const entry of attemptClient.iterator(activeOptions)) {
              if (skipResumeKey && entry[0] === lastYieldedKey) {
                skipResumeKey = false;
                continue;
              }
              skipResumeKey = false;
              lastYieldedKey = entry[0];
              yieldedCount += 1;
              yield entry;
              if (hasFiniteLimit && yieldedCount >= options.limit!) {
                return;
              }
            }
            return;
          } catch (error) {
            if (
              recovered ||
              !isCliAuthorityBrokerUnavailableError(error)
            ) {
              throw error;
            }
            recovered = true;
            await reconnect(attemptClient);
            const remainingLimit = hasFiniteLimit ? Math.max(0, options.limit! - yieldedCount) : undefined;
            if (remainingLimit === 0) {
              return;
            }
            if (lastYieldedKey === undefined) {
              activeOptions = remainingLimit !== undefined ? { ...options, limit: remainingLimit } : options;
              continue;
            }
            if (options.reverse) {
              const { lte: _dropLte, ...rest } = options;
              activeOptions = {
                ...rest,
                lt: lastYieldedKey,
                ...(remainingLimit !== undefined ? { limit: remainingLimit } : {}),
              };
              continue;
            }
            activeOptions = {
              ...options,
              gte: lastYieldedKey,
              // Account for the inclusive resume key that will be skipped on the first yielded entry.
              ...(remainingLimit !== undefined ? { limit: remainingLimit + 1 } : {}),
            };
            skipResumeKey = true;
          }
        }
      })();
    },
  } satisfies AuthorityStore;

  const dialogTurnAuthority: DialogTurnAuthority = {
    getDialogTurnState: (input) =>
      runWithSelfHealing((activeClient) =>
        resolveLocalDialogTurnAuthority(activeClient).getDialogTurnState(input)),
    beginDialogTurn: (input) =>
      runWithSelfHealing((activeClient) =>
        resolveLocalDialogTurnAuthority(activeClient).beginDialogTurn(input)),
    heartbeatDialogTurn: (input) =>
      runWithSelfHealing((activeClient) =>
        resolveLocalDialogTurnAuthority(activeClient).heartbeatDialogTurn(input)),
    endDialogTurn: (input) =>
      runWithSelfHealing((activeClient) =>
        resolveLocalDialogTurnAuthority(activeClient).endDialogTurn(input)),
    commitDialogTurn: (input) =>
      runWithSelfHealing((activeClient) =>
        resolveLocalDialogTurnAuthority(activeClient).commitDialogTurn(input)),
    patchDialogMetadata: (input) =>
      runWithSelfHealing((activeClient) =>
        resolveLocalDialogTurnAuthority(activeClient).patchDialogMetadata(input)),
  };

  return attachLocalDialogTurnAuthority(wrappedStore, dialogTurnAuthority);
}

export async function getDefaultCliLocalRuntimeAuthority(
  options: ResolveCliLocalRuntimeAuthorityOptions = {}
) {
  // NOLO_HOME says *where this machine keeps its local state*; it is not part
  // of the per-call config a caller curates (auth, model, language). Callers
  // that hand down a partial env — the TUI workspace passes its own env object,
  // and tests routinely pass `{}` — must not silently relocate the database and
  // broker to a different home than the rest of the CLI uses. An explicit
  // NOLO_HOME in the caller's env still wins.
  const ambientNoloHome = process.env.NOLO_HOME?.trim();
  const ambientBrokerPort = process.env.NOLO_CLI_AUTHORITY_BROKER_PORT?.trim();
  const callerHome = options.env?.NOLO_HOME?.trim();
  const homeOverridden = Boolean(callerHome && callerHome !== ambientNoloHome);
  const env = {
    ...(ambientNoloHome ? { NOLO_HOME: ambientNoloHome } : {}),
    ...(ambientBrokerPort && !homeOverridden
      ? { NOLO_CLI_AUTHORITY_BROKER_PORT: ambientBrokerPort }
      : {}),
    ...(options.env ?? process.env),
  };
  const dbPath = resolveCliLocalRuntimeDbPath({
    env,
    homeDir: options.homeDir,
  });
  ensureDbParentDir(dbPath);
  const endpoint = resolveCliAuthorityBrokerEndpoint({
    transport: "tcp",
    env,
    homeDir: options.homeDir,
  });
  const metadataPath = resolveCliAuthorityBrokerMetadataPath({
    transport: "tcp",
    env,
    homeDir: options.homeDir,
  });
  const healthPath = resolveCliAuthorityBrokerHealthPath({
    transport: "tcp",
    env,
    homeDir: options.homeDir,
  });
  return connectCliAuthorityBroker({
    endpoint,
    metadataPath,
    healthPath,
    dbPath,
    tls: await loadCliAuthorityBrokerTls(metadataPath),
    deps: { verifyBroker: verifyBrokerDatabase },
  });
}

export async function getDefaultCliLocalRuntimeDb(
  options: ResolveCliLocalRuntimeAuthorityOptions = {}
) {
  const authorityStore = await getDefaultCliLocalRuntimeAuthority(options);
  const legacyDb = createLegacyServerDb(authorityStore);
  if (typeof authorityStore.conditionalPut === "function") {
    (legacyDb as typeof legacyDb & { conditionalPut?: AuthorityStore["conditionalPut"] }).conditionalPut =
      authorityStore.conditionalPut.bind(authorityStore);
  }
  return propagateLocalDialogTurnAuthority(authorityStore, legacyDb);
}


/** Narrow lifecycle entry for local MCP consumers: generated, never-reused IDs;
 * Compare-and-swap only. Never mix raw authority writes into this namespace.
 */
export function createCliLocalMcpConnectionRevisionWriter(
  authority: AuthorityStore,
  authenticatedUserId: string,
) {
  if (!authenticatedUserId) throw new Error("Local MCP connection owner is required");
  const prefix = `mcp-private:v1:${encodeURIComponent(authenticatedUserId)}:connection:`;
  const conditionalPut = authority.conditionalPut?.bind(authority);
  if (!conditionalPut) throw new Error("CLI authority broker does not support conditionalPut");
  const validId = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
  return {
    async remove(id: string, expectedRevision: number) {
      if (!validId(id) || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw new Error("Invalid local MCP connection identity or revision");
      if (!authority.conditionalDelete) throw new Error("CLI authority broker does not support conditionalDelete");
      return authority.conditionalDelete(prefix + id, expectedRevision);
    },
    async create(value: Record<string, unknown>) {
      const id = randomUUID();
      const result = await conditionalPut(prefix + id, null, { ...value, revision: 1 });
      // A collision is never retried with the same ID or treated as successful creation.
      return { id, ...result };
    },
    async update(id: string, expectedRevision: number, value: Record<string, unknown>) {
      if (!validId(id) ||
          !Number.isSafeInteger(expectedRevision) || expectedRevision < 1 || expectedRevision >= Number.MAX_SAFE_INTEGER) {
        throw new Error("Invalid local MCP connection identity or revision");
      }
      return conditionalPut(prefix + id, expectedRevision, { ...value, revision: expectedRevision + 1 });
    },
  };
}

/** Local-only authority namespace. All writes require broker CAS; IDs are never reused. */
export function createCliLocalAutomationRevisionWriter(authority: AuthorityStore, authenticatedUserId: string) {
  if (!authenticatedUserId) throw new Error("Local automation owner is required");
  const prefix = `local-automation:v1:${encodeURIComponent(authenticatedUserId)}:`;
  const conditionalPut = authority.conditionalPut?.bind(authority);
  const conditionalDelete = authority.conditionalDelete?.bind(authority);
  if (!conditionalPut || !conditionalDelete) throw new Error("CLI authority broker does not support automation CAS");
  const key = (id: string) => {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) {
      throw new Error("Invalid local automation ID");
    }
    return prefix + id;
  };
  const revision = (expected: number) => {
    if (!Number.isSafeInteger(expected) || expected < 1 || expected >= Number.MAX_SAFE_INTEGER) {
      throw new Error("Invalid local automation revision");
    }
    return expected;
  };
  return {
    prefix,
    key,
    async create<T extends object>(value: T) {
      const id = randomUUID();
      const row = { ...value, id, revision: 1 };
      return { row, result: await conditionalPut(key(id), null, row) };
    },
    update(id: string, expected: number, value: object) {
      return conditionalPut(key(id), revision(expected), { ...value, id, revision: expected + 1 });
    },
    remove(id: string, expected: number) {
      return conditionalDelete(key(id), revision(expected));
    },
  };
}
