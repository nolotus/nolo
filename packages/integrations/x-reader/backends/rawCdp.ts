import { toErrorMessage } from "core/errorMessage";
import { cancelResponseBody } from "../../httpUtils";
import {
  createXReadFailure,
  type XPost,
  type XReadResult,
  type XThread,
} from "../types";
import { parseVisibleXPostText } from "../visibleTextParser";
import type { LocalBrowserReader } from "./localBrowser";

const DEFAULT_CDP_TIMEOUT_MS = 15_000;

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
  const response = await fetchImpl(`${endpoint.replace(/\/$/, "")}/json/version`, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    cancelResponseBody(response);
    throw new Error(`CDP version endpoint returned ${response.status}`);
  }

  const data = (await response.json()) as { webSocketDebuggerUrl?: string };
  if (!data.webSocketDebuggerUrl) {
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
  const timeoutMs = args.timeoutMs ?? DEFAULT_CDP_TIMEOUT_MS;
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
  ): Promise<CdpResponse> {
    const id = nextId++;
    ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);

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

  try {
    const target = await send("Target.createTarget", { url: "about:blank" });
    const targetId = String(target.result?.targetId ?? "");
    const attached = await send("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    const sessionId = String(attached.result?.sessionId ?? "");

    await send("Page.enable", {}, sessionId);
    await send("Runtime.enable", {}, sessionId);
    await send("Page.navigate", { url: args.url }, sessionId);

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
    rejectAllPending(new Error("CDP session closed"));
    ws.close();
  }
}

export function createRawCdpXReader(
  options: RawCdpXReaderOptions,
): LocalBrowserReader {
  const timeoutMs = options.timeoutMs ?? DEFAULT_CDP_TIMEOUT_MS;

  return {
    async readVisiblePost(url: string): Promise<XReadResult<XPost>> {
      const fetchedAt = new Date().toISOString();
      try {
        const visibleText = await readVisibleTextOverRawCdp({
          endpoint: options.endpoint,
          url,
          timeoutMs,
        });
        return parseVisibleXPostText(visibleText, {
          url,
          fetchedAt,
        });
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
    },
    async readVisibleThread(url: string): Promise<XReadResult<XThread>> {
      const postResult = await this.readVisiblePost(url);
      if (!postResult.ok) {
        return postResult;
      }

      return {
        ok: true,
        backend: "desktop_local_browser",
        fetchedAt: postResult.fetchedAt,
        data: {
          root: postResult.data,
          posts: [postResult.data],
          completeness: "single_post",
          missingReason: "unsupported_content",
        },
      };
    },
  };
}
