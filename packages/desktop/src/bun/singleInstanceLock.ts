import { randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, linkSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer, type AddressInfo, type Server } from "node:net";
import { dirname, join } from "node:path";

import { isRecord } from "core/isRecord";

/**
 * Exit code when a second desktop launch detects a live peer instance.
 *
 * Policy: exit **0** (success / intentional no-op), not 1.
 * Launchers and OS "open" handlers should not treat a duplicate launch as a crash.
 * The second instance signals the live first instance to focus its window and exits.
 */
export const DESKTOP_SECOND_INSTANCE_EXIT_CODE = 0 as const;

export type DesktopInstanceLockReason =
  | "acquired"
  | "live-instance"
  | "acquire-race";

export type DesktopInstanceLock = {
  acquired: boolean;
  lockPath: string;
  /** Pid recorded in an existing lock when we did not acquire. */
  existingPid?: number;
  /** Port recorded in an existing lock (for user-facing hints only). */
  existingPort?: number;
  /** Loopback focus IPC port recorded by the existing instance. */
  existingFocusPort?: number;
  /** Per-instance focus IPC token recorded by the existing instance. */
  existingFocusToken?: string;
  reason: DesktopInstanceLockReason;
  release: () => void;
};

type LockRecord = {
  pid?: number;
  port?: number;
  focusPort?: number;
  focusToken?: string;
  startedAt?: string;
};

type LockOptions = {
  channelDir: string;
  port?: number;
  focusPort?: number;
  focusToken?: string;
  pid?: number;
  now?: () => Date;
  /** Injectable for tests. Default uses `process.kill(pid, 0)`. */
  pidAlive?: (pid: number) => boolean;
  /** How many create attempts (including after stale-lock removal). Default 3. */
  maxAttempts?: number;
};

const noop = () => {};
const DEFAULT_FOCUS_REQUEST_TIMEOUT_MS = 800;
const MIN_FOCUS_REQUEST_TIMEOUT_MS = 50;
const MAX_TIMEOUT_MS = 2_147_483_647;

function normalizeFocusTimeoutMs(timeoutMs: number | undefined): number {
  if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return DEFAULT_FOCUS_REQUEST_TIMEOUT_MS;
  }
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_FOCUS_REQUEST_TIMEOUT_MS, Math.trunc(timeoutMs)));
}

export function generateDesktopFocusToken(): string {
  return randomBytes(16).toString("hex");
}

function defaultPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    // Signal 0: existence check only; does not kill.
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists under another UID or privilege context.
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

function readLockRecord(lockPath: string): LockRecord | null {
  try {
    const raw = readFileSync(lockPath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) {
      return null;
    }
    return parsed as LockRecord;
  } catch {
    // Missing file, corrupt JSON, or unreadable → treat as stale.
    return null;
  }
}

function normalizePort(value: unknown): number | undefined {
  const port = Number(value);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return undefined;
  return port;
}

function normalizeToken(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 128 ? trimmed : undefined;
}

function liveHolderFromLock(
  lockPath: string,
  pidAlive: (pid: number) => boolean,
): {
  existingPid: number;
  existingPort?: number;
  existingFocusPort?: number;
  existingFocusToken?: string;
} | null {
  const existing = readLockRecord(lockPath);
  const existingPid = Number(existing?.pid);
  if (!Number.isInteger(existingPid) || existingPid <= 0) return null;
  if (!pidAlive(existingPid)) return null;
  // Default policy: pid alive ⇒ instance is running, even if port is not
  // connectable yet (startup race) or temporarily unreachable. Do not steal.
  return {
    existingPid,
    existingPort: normalizePort(existing?.port),
    existingFocusPort: normalizePort(existing?.focusPort),
    existingFocusToken: normalizeToken(existing?.focusToken),
  };
}

/**
 * Per-channel desktop single-instance lock (`desktop-instance.lock.json`).
 *
 * - Creates the lock file atomically with `O_EXCL` (`wx`, mode 0o600).
 * - If the file exists and records a live pid → refuse (do not start a second server).
 * - If the file exists but pid is dead / corrupt / missing → remove and retry.
 * - Call `release()` on normal exit so the next launch can acquire cleanly.
 */
export function acquireDesktopInstanceLock({
  channelDir,
  port,
  focusPort,
  focusToken,
  pid = process.pid,
  now = () => new Date(),
  pidAlive = defaultPidAlive,
  maxAttempts = 3,
}: LockOptions): DesktopInstanceLock {
  const lockPath = join(channelDir, "desktop-instance.lock.json");
  mkdirSync(dirname(lockPath), { recursive: true });

  const attempts = Math.max(1, maxAttempts);

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const payload: LockRecord = {
      pid,
      port,
      ...(focusPort !== undefined ? { focusPort } : {}),
      ...(focusToken ? { focusToken } : {}),
      startedAt: now().toISOString(),
    };
    const serialized = JSON.stringify(payload);
    const tempPath = join(
      channelDir,
      `.desktop-instance.lock.${pid}.${randomBytes(6).toString("hex")}.tmp`,
    );
    try {
      // Write full JSON to a private temp file first, then atomically hard-link to
      // lockPath so a concurrent launcher can never observe a 0-byte O_EXCL file
      // and misclassify a live holder as corrupt/stale.
      writeFileSync(tempPath, serialized, { mode: 0o600 });
      try {
        linkSync(tempPath, lockPath);
      } catch (linkError: any) {
        if (linkError?.code === "EEXIST") throw linkError;
        if (
          linkError?.code === "EXDEV" ||
          linkError?.code === "EPERM" ||
          linkError?.code === "ENOTSUP" ||
          linkError?.code === "EOPNOTSUPP"
        ) {
          const fd = openSync(lockPath, "wx", 0o600);
          try {
            writeFileSync(fd, serialized);
          } finally {
            closeSync(fd);
          }
        } else {
          throw linkError;
        }
      } finally {
        try {
          rmSync(tempPath, { force: true });
        } catch {
          // Best-effort temp cleanup.
        }
      }

      let released = false;
      return {
        acquired: true,
        lockPath,
        reason: "acquired",
        release: () => {
          if (released) return;
          released = true;
          try {
            rmSync(lockPath, { force: true });
          } catch {
            // Best-effort; next launch will treat a dead pid as stale.
          }
        },
      };
    } catch (error: any) {
      try {
        rmSync(tempPath, { force: true });
      } catch {
        // Best-effort temp cleanup.
      }
      if (error?.code !== "EEXIST") throw error;

      const live = liveHolderFromLock(lockPath, pidAlive);
      if (live) {
        return {
          acquired: false,
          lockPath,
          existingPid: live.existingPid,
          existingPort: live.existingPort,
          existingFocusPort: live.existingFocusPort,
          existingFocusToken: live.existingFocusToken,
          reason: "live-instance",
          release: noop,
        };
      }

      // Stale, corrupt, or empty lock — remove and retry atomic create.
      try {
        rmSync(lockPath, { force: true });
      } catch {
        // Another process may have already removed it.
      }
    }
  }

  // Lost a create race after exhausting retries. Re-check for a live holder.
  const live = liveHolderFromLock(lockPath, pidAlive);
  if (live) {
    return {
      acquired: false,
      lockPath,
      existingPid: live.existingPid,
      existingPort: live.existingPort,
      existingFocusPort: live.existingFocusPort,
      existingFocusToken: live.existingFocusToken,
      reason: "live-instance",
      release: noop,
    };
  }

  return {
    acquired: false,
    lockPath,
    reason: "acquire-race",
    release: noop,
  };
}

export type DesktopFocusServer = {
  port: number;
  close: () => void;
};

export function constantTimeTokenEquals(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Lightweight loopback TCP listener so a second launch can wake/focus the
 * already-running desktop window across all platforms (including Windows where
 * the embedded HTTP server runs in a child process).
 */
export async function startDesktopFocusServer({
  token,
  onFocus,
}: {
  token: string;
  onFocus: () => void;
}): Promise<DesktopFocusServer> {
  const expectedToken = token.trim();
  if (!expectedToken) {
    throw new Error("Desktop focus server requires a non-empty token");
  }

  const server: Server = createServer((socket) => {
    let buffer = "";
    let handled = false;
    socket.setTimeout(1000);
    socket.on("timeout", () => socket.destroy());
    socket.on("error", () => socket.destroy());
    socket.on("data", (chunk) => {
      if (handled) return;
      buffer += chunk.toString("utf8");
      if (buffer.length > 256) {
        handled = true;
        socket.end("ERR\n");
        socket.destroy();
        return;
      }
      const newlineIndex = buffer.indexOf("\n");
      if (newlineIndex === -1) return;
      handled = true;
      const received = buffer.slice(0, newlineIndex).trim();
      if (received.length > 0 && constantTimeTokenEquals(expectedToken, received)) {
        try {
          onFocus();
        } catch {
          // Never crash the primary instance on focus callback errors.
        }
        socket.end("OK\n");
      } else {
        socket.end("ERR\n");
      }
    });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", rejectListen);
      resolveListen();
    });
  });
  server.unref();

  const address = server.address() as AddressInfo | null;
  if (!address || typeof address.port !== "number") {
    server.close();
    throw new Error("Failed to resolve desktop focus server port");
  }

  let closed = false;
  return {
    port: address.port,
    close: () => {
      if (closed) return;
      closed = true;
      try {
        server.close();
      } catch {
        // Best-effort cleanup.
      }
    },
  };
}

/**
 * Signal an already-running Nolo Desktop instance to restore and focus its
 * main window. Returns true only when the live peer confirms with "OK".
 */
export async function requestDesktopInstanceFocus({
  port,
  token,
  timeoutMs = DEFAULT_FOCUS_REQUEST_TIMEOUT_MS,
}: {
  port?: number;
  token?: string;
  timeoutMs?: number;
}): Promise<boolean> {
  if (!normalizePort(port) || !normalizeToken(token)) return false;
  const effectiveTimeoutMs = normalizeFocusTimeoutMs(timeoutMs);

  return new Promise<boolean>((resolveResult) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolveResult(ok);
    };

    const socket = createConnection({ host: "127.0.0.1", port: port! }, () => {
      socket.write(`${token}\n`);
    });

    const timer = setTimeout(() => finish(false), effectiveTimeoutMs);
    let response = "";
    socket.on("data", (chunk) => {
      response += chunk.toString("utf8");
      if (response.includes("\n")) {
        finish(response.trim() === "OK");
      }
    });
    socket.on("error", () => finish(false));
    socket.on("close", () => finish(response.trim() === "OK"));
  });
}
