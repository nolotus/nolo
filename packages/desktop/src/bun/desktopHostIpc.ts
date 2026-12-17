import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { toErrorMessage } from "core/errorMessage";
import { isRecord } from "core/isRecord";
import { constantTimeTokenEquals } from "./singleInstanceLock";

export const DESKTOP_HOST_IPC_URL_ENV = "NOLO_DESKTOP_HOST_IPC_URL";
export const DESKTOP_HOST_IPC_TOKEN_ENV = "NOLO_DESKTOP_HOST_IPC_TOKEN";
export const DESKTOP_HOST_IPC_TOKEN_HEADER = "x-nolo-desktop-host-token";
const DESKTOP_HOST_IPC_PATH = "/api/host-ipc";

const MAX_HOST_IPC_BODY_BYTES = 64 * 1024;
const DEFAULT_SERVER_CHILD_PROBE_TIMEOUT_MS = 1_000;
const DEFAULT_SERVER_CHILD_PROCESS_TIMEOUT_MS = 2_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

function normalizePositiveTimeoutMs(
  timeoutMs: number | undefined,
  fallbackMs: number,
): number {
  if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return fallbackMs;
  }
  return Math.min(MAX_TIMEOUT_MS, Math.max(1, Math.trunc(timeoutMs)));
}

export type DesktopHostIpcRequestPayload = {
  type?: string;
  action?: string;
  url?: string;
  applying?: boolean;
};

export type DesktopHostIpcHandlerResult =
  | { ok: true; status?: number }
  | { ok: false; status: number; error: string };

export type DesktopHostIpcServerHandle = {
  url: string;
  port: number;
  close: () => Promise<void>;
};

export type ServerChildExitDecision =
  | { kind: "update-apply"; reason: "server-child-update-apply"; exitCode: 0 }
  | { kind: "crashed"; reason: "server-child-crashed"; exitCode: 1 };

type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

function writeJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

async function readBoundedBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false; status: 413 }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    req.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        settled = true;
        req.resume();
        resolve({ ok: false, status: 413 });
        return;
      }
      chunks.push(buf);
    });

    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve({ ok: true, text: Buffer.concat(chunks).toString("utf8") });
    });

    const onDisconnect = () => {
      if (settled) return;
      settled = true;
      reject(new Error("Client disconnected before request body completed"));
    };

    req.on("aborted", onDisconnect);
    req.on("close", () => {
      if (!req.complete) onDisconnect();
    });

    req.on("error", (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

/**
 * Starts a small authenticated loopback HTTP server in the desktop parent
 * process so the Windows `serverChild` can invoke parent-only capabilities
 * (such as `nolo-preview-open` and updater apply-state handoff) without
 * exposing them to untrusted local processes.
 */
export async function startDesktopHostIpcServer(options: {
  token: string;
  onRequest: (
    payload: DesktopHostIpcRequestPayload,
  ) => Promise<DesktopHostIpcHandlerResult | void> | DesktopHostIpcHandlerResult | void;
}): Promise<DesktopHostIpcServerHandle> {
  const expectedToken = options.token.trim();
  if (!expectedToken) {
    throw new Error("Desktop host IPC server requires a non-empty token");
  }

  const server: Server = createServer(async (req, res) => {
    try {
      const pathname = (req.url ?? "").split("?")[0];
      if (pathname !== DESKTOP_HOST_IPC_PATH) {
        writeJson(res, 404, { error: "Not found" });
        return;
      }
      if (req.method !== "POST") {
        writeJson(res, 405, { error: "Method not allowed" });
        return;
      }

      const rawHeader = req.headers[DESKTOP_HOST_IPC_TOKEN_HEADER];
      const receivedToken =
        typeof rawHeader === "string" ? rawHeader.trim() : "";
      if (!receivedToken || !constantTimeTokenEquals(expectedToken, receivedToken)) {
        writeJson(res, 403, { error: "Forbidden: invalid desktop host IPC token" });
        return;
      }

      const bodyResult = await readBoundedBody(req, MAX_HOST_IPC_BODY_BYTES);
      if (!bodyResult.ok) {
        writeJson(res, 413, { error: "Payload too large" });
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(bodyResult.text);
      } catch {
        writeJson(res, 400, { error: "Invalid JSON body" });
        return;
      }
      if (!isRecord(parsed)) {
        writeJson(res, 400, { error: "JSON object payload required" });
        return;
      }

      const handled = await options.onRequest(parsed as DesktopHostIpcRequestPayload);
      if (handled && handled.ok === false) {
        writeJson(res, handled.status, { ok: false, error: handled.error });
        return;
      }
      writeJson(res, handled?.status ?? 200, { ok: true });
    } catch (error) {
      if (res.headersSent || res.writableEnded || res.destroyed) return;
      writeJson(res, 500, { ok: false, error: toErrorMessage(error) });
    }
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
    throw new Error("Failed to resolve desktop host IPC server port");
  }

  let closed = false;
  return {
    port: address.port,
    url: `http://127.0.0.1:${address.port}${DESKTOP_HOST_IPC_PATH}`,
    close: async () => {
      if (closed) return;
      closed = true;
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
        server.closeAllConnections?.();
      });
    },
  };
}

/**
 * Classifies an unexpected-from-shutdown-perspective `serverChild` exit:
 * - Clean exit (`code === 0`, `signal === null`) while `Updater.applyUpdate()`
 *   is active in `serverChild` is an intentional update handoff, not a crash.
 * - Any non-zero exit, signal exit, or clean exit outside an active update
 *   apply remains classified as `server-child-crashed`.
 */
export function classifyServerChildExit(input: {
  code: number | null;
  signal: NodeJS.Signals | null;
  applyingUpdate: boolean;
}): ServerChildExitDecision {
  if (input.applyingUpdate && input.code === 0 && input.signal === null) {
    return {
      kind: "update-apply",
      reason: "server-child-update-apply",
      exitCode: 0,
    };
  }
  return {
    kind: "crashed",
    reason: "server-child-crashed",
    exitCode: 1,
  };
}

/**
 * Queries `serverChild`'s `/api/desktop-updater` snapshot to determine whether
 * a downloaded update is ready to apply. Preserves the 3-state contract:
 * `true` = pending update ready/applying, `false` = confirmed no pending update,
 * `null` = probe failed/unavailable (never collapsed to `false`).
 */
export async function probeServerChildUpdateReady(input: {
  serverUrl: string;
  applyingUpdate?: boolean;
  fetchFn?: FetchLike;
  timeoutMs?: number;
}): Promise<boolean | null> {
  if (input.applyingUpdate) return true;

  const fetchFn = input.fetchFn ?? fetch;
  const timeoutMs = normalizePositiveTimeoutMs(
    input.timeoutMs,
    DEFAULT_SERVER_CHILD_PROBE_TIMEOUT_MS,
  );
  try {
    const response = await fetchFn(`${input.serverUrl}/api/desktop-updater`, {
      method: "GET",
      headers: {
        origin: input.serverUrl,
      },
      ...(typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? { signal: AbortSignal.timeout(timeoutMs) }
        : {}),
    });
    if (!response.ok) return null;
    const snapshot = (await response.json()) as {
      activeOperation?: unknown;
      updateInfo?: { updateReady?: unknown } | null;
    };
    if (snapshot?.activeOperation === "apply") return true;
    if (!isRecord(snapshot?.updateInfo)) return null;
    return Boolean(snapshot.updateInfo.updateReady);
  } catch {
    return null;
  }
}

/**
 * Proxies `nolo-desktop-process-query` from the desktop parent process to
 * `serverChild`'s authenticated `/api/desktop/processes/query` endpoint.
 */
export async function queryServerChildProcesses(input: {
  serverUrl: string;
  token: string;
  taskIds: string[];
  fetchFn?: FetchLike;
  timeoutMs?: number;
}): Promise<string[]> {
  const fetchFn = input.fetchFn ?? fetch;
  const timeoutMs = normalizePositiveTimeoutMs(
    input.timeoutMs,
    DEFAULT_SERVER_CHILD_PROCESS_TIMEOUT_MS,
  );
  const response = await fetchFn(`${input.serverUrl}/api/desktop/processes/query`, {
    method: "POST",
    headers: {
      "content-type": "application/json; charset=utf-8",
      origin: input.serverUrl,
      [DESKTOP_HOST_IPC_TOKEN_HEADER]: input.token,
    },
    body: JSON.stringify({ taskIds: input.taskIds }),
    ...(typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
      ? { signal: AbortSignal.timeout(timeoutMs) }
      : {}),
  });
  if (!response.ok) {
    throw new Error(`serverChild process query failed with HTTP ${response.status}`);
  }
  const data = (await response.json()) as { alive?: unknown };
  if (!Array.isArray(data?.alive)) return [];
  return data.alive.filter((id): id is string => typeof id === "string");
}

/**
 * Proxies `nolo-desktop-process-control` from the desktop parent process to
 * `serverChild`'s authenticated `/api/desktop/processes/control` endpoint.
 */
export async function controlServerChildProcess(input: {
  serverUrl: string;
  token: string;
  action: string;
  pid?: unknown;
  fetchFn?: FetchLike;
  timeoutMs?: number;
}): Promise<void> {
  const fetchFn = input.fetchFn ?? fetch;
  const timeoutMs = normalizePositiveTimeoutMs(
    input.timeoutMs,
    DEFAULT_SERVER_CHILD_PROCESS_TIMEOUT_MS,
  );
  const response = await fetchFn(`${input.serverUrl}/api/desktop/processes/control`, {
    method: "POST",
    headers: {
      "content-type": "application/json; charset=utf-8",
      origin: input.serverUrl,
      [DESKTOP_HOST_IPC_TOKEN_HEADER]: input.token,
    },
    body: JSON.stringify({
      action: input.action,
      ...(input.pid !== undefined ? { pid: input.pid } : {}),
    }),
    ...(typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
      ? { signal: AbortSignal.timeout(timeoutMs) }
      : {}),
  });
  if (!response.ok) {
    throw new Error(`serverChild process control failed with HTTP ${response.status}`);
  }
}
