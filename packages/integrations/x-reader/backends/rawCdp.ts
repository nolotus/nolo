import { toErrorMessage } from "core/errorMessage";
import {
  assertSafeExternalBrowserUrl,
  cancelResponseBody,
  clampPositiveInt,
  readBoundedResponseText,
} from "../../httpUtils";
import {
  createXReadFailure,
  type XPost,
} from "../types";
import { parseVisibleXPostText } from "../visibleTextParser";
import {
  createSinglePostLocalBrowserReader,
  type LocalBrowserReader,
} from "./localBrowser";

const DEFAULT_CDP_TIMEOUT_MS = 15_000;
const MAX_CDP_VERSION_RESPONSE_BYTES = 256 * 1024;
const CDP_CLOSE_TIMEOUT_MS = 2_000;

type CdpResponse = {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message?: string };
};

export type RawCdpXReaderOptions = {
  endpoint: string;
  timeoutMs?: number;
};

export async function getBrowserWebSocketUrl(
  endpoint: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = DEFAULT_CDP_TIMEOUT_MS,
): Promise<string> {
  const safeTimeoutMs = clampPositiveInt(timeoutMs, DEFAULT_CDP_TIMEOUT_MS, 100, 120_000);
  const response = await fetchImpl(`${endpoint.replace(/\/$/, "")}/json/version`, {
    signal: AbortSignal.timeout(safeTimeoutMs),
  });
  if (!response.ok) {
    cancelResponseBody(response);
    throw new Error(`CDP version endpoint returned ${response.status}`);
  }

  const rawText = await readBoundedResponseText(
    response,
    MAX_CDP_VERSION_RESPONSE_BYTES,
  );
  let data: { webSocketDebuggerUrl?: unknown } | null;
  try {
    data = JSON.parse(rawText) as { webSocketDebuggerUrl?: unknown } | null;
  } catch {
    throw new Error("CDP version endpoint returned invalid JSON");
  }
  if (
    !data ||
    typeof data.webSocketDebuggerUrl !== "string" ||
    !data.webSocketDebuggerUrl.trim()
  ) {
    throw new Error("CDP version endpoint did not include webSocketDebuggerUrl");
  }

  return data.webSocketDebuggerUrl;
}

async function connectRawCdp(wsUrl: string, timeoutMs: number): Promise<WebSocket> {
  return await new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        ws.close();
      } catch {
        // Ignore close failures on timed-out socket.
      }
      reject(new Error(`CDP WebSocket open timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    ws.onopen = () => {
      if (settled) {
        try {
          ws.close();
        } catch {
          // Ignore late-open close errors.
        }
        return;
      }
      settled = true;
      clearTimeout(timeout);
      resolve(ws);
    };
    ws.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      try {
        ws.close();
      } catch {
        // Ignore close errors on failed socket.
      }
      reject(new Error("CDP WebSocket failed to open"));
    };
  });
}

export async function readVisibleTextOverRawCdp(args: {
  endpoint: string;
  url: string;
  timeoutMs?: number;
}): Promise<string> {
  const safeUrl = assertSafeExternalBrowserUrl(args.url);
  const timeoutMs = clampPositiveInt(args.timeoutMs, DEFAULT_CDP_TIMEOUT_MS, 100, 120_000);
  const ws = await connectRawCdp(
    await getBrowserWebSocketUrl(args.endpoint, fetch, timeoutMs),
    timeoutMs,
  );
  let nextId = 1;
  const pending = new Map<
    number,
    { resolve(value: CdpResponse): void; reject(error: Error): void }
  >();

  const rejectAllPending = (reason: Error) => {
    for (const [id, waiter] of pending) {
      pending.delete(id);
      waiter.reject(reason);
    }
  };

  ws.onmessage = (event) => {
    let message: CdpResponse;
    try {
      message = JSON.parse(String(event.data)) as CdpResponse;
    } catch {
      return;
    }
    if (typeof message.id !== "number") {
      return;
    }

    const waiter = pending.get(message.id);
    if (!waiter) {
      return;
    }
    pending.delete(message.id);

    if (message.error) {
      waiter.reject(new Error(message.error.message ?? "CDP command failed"));
    } else {
      waiter.resolve(message);
    }
  };

  ws.onclose = () => {
    rejectAllPending(new Error("CDP WebSocket closed unexpectedly"));
  };
  ws.onerror = () => {
    rejectAllPending(new Error("CDP WebSocket encountered an error"));
  };

  function send(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
    commandTimeoutMs: number = timeoutMs,
  ): Promise<CdpResponse> {
    const id = nextId++;
    ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} timed out after ${commandTimeoutMs}ms`));
      }, commandTimeoutMs);

      pending.set(id, {
        resolve(value) {
          clearTimeout(timeout);
          resolve(value);
        },
        reject(error) {
          clearTimeout(timeout);
          reject(error);
        },
      });
    });
  }

  let createdTargetId: string | null = null;
  try {
    const target = await send("Target.createTarget", { url: "about:blank" });
    const targetId = String(target.result?.targetId ?? "");
    createdTargetId = targetId || null;
    const attached = await send("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    const sessionId = String(attached.result?.sessionId ?? "");

    await send("Page.enable", {}, sessionId);
    await send("Runtime.enable", {}, sessionId);
    await send("Page.navigate", { url: safeUrl }, sessionId);

    const deadline = Date.now() + timeoutMs;
    let lastText = "";
    let stableReads = 0;
    const targetHandle = /x\.com\/([^/]+)\/status\//.exec(args.url)?.[1];
    while (Date.now() <= deadline) {
      const evaluated = await send(
        "Runtime.evaluate",
        {
          expression: "document.body ? document.body.innerText : ''",
          returnByValue: true,
        },
        sessionId,
      );
      const result = evaluated.result?.result as { value?: unknown } | undefined;
      const text = typeof result?.value === "string" ? result.value : "";
      if (
        text.includes(`@${targetHandle}`) &&
        text.length === lastText.length &&
        text.length > 0
      ) {
        stableReads += 1;
      } else {
        stableReads = 0;
      }
      lastText = text;
      if ((!targetHandle && lastText) || stableReads >= 2) {
        return lastText;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }

    return lastText;
  } finally {
    if (createdTargetId && ws.readyState === WebSocket.OPEN) {
      try {
        await send(
          "Target.closeTarget",
          { targetId: createdTargetId },
          undefined,
          Math.min(timeoutMs, CDP_CLOSE_TIMEOUT_MS),
        );
      } catch {
        // Ignore synchronous ws.send() or async close failures so cleanup never masks primary errors.
      }
    }
    rejectAllPending(new Error("CDP session closed"));
    try {
      ws.close();
    } catch {
      // Ignore close failures on already-closed sockets.
    }
  }
}

export function createRawCdpXReader(
  options: RawCdpXReaderOptions,
): LocalBrowserReader {
  const timeoutMs = clampPositiveInt(options.timeoutMs, DEFAULT_CDP_TIMEOUT_MS, 100, 120_000);

  return createSinglePostLocalBrowserReader(async (url: string) => {
    const fetchedAt = new Date().toISOString();
    try {
      const visibleText = await readVisibleTextOverRawCdp({
        endpoint: options.endpoint,
        url,
        timeoutMs,
      });
      return parseVisibleXPostText(visibleText, { url, fetchedAt });
    } catch (error) {
      return createXReadFailure({
        code: "network_error",
        message: toErrorMessage(error),
        nextStep:
          "Start Chrome with --remote-debugging-port or check the raw CDP endpoint.",
        backend: "desktop_local_browser",
        fetchedAt,
      });
    }
  });
}
