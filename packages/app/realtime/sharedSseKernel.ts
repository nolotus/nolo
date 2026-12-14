// packages/app/realtime/sharedSseKernel.ts
// Zero-dependency browser/RN realtime SSE kernel built on native AbortSignal.
//
// Injectable narrow runtime boundaries (production = Web APIs, tests = deterministic mocks):
//   SseClock      — sleep(ms, signal)
//   SseTransport  — fetch(url, headers, signal)
//   SseLock       — navigator.locks election (or direct pass-through)
//   SseBroadcast  — BroadcastChannel fan-out (or direct no-op)
//   SseWakeSignal — window "online" + document "visibilitychange" -> "visible"

import { resolveRetryAfterMs } from "app/utils/retryAfter";

export type SseEvent = Record<string, unknown>;

export type SubscribeSharedSseArgs = {
  key: string;
  url: string;
  headers?: Record<string, string>;
  onEvent: (event: SseEvent) => void;
  onTerminalStatus?: (status: number) => void;
};

export type SharedSseMessage =
  | { type: "event"; event: SseEvent }
  | { type: "terminal-status"; status: number };

export const SHARED_SSE_PREFIX = "nolo-shared-sse";
export const RETRY_INITIAL_MS = 1000;
export const RETRY_MAX_MS = 30000;
export const FOLLOWER_RETRY_MS = 1000;
/** Minimum open duration (without receiving an event) required to consider an SSE connection healthy and reset reconnect backoff. */
export const HEALTHY_CONNECTION_MS = 5000;
export const MAX_SSE_LINE_BUFFER_CHARS = 4 * 1024 * 1024;

// ── Runtime boundaries ──────────────────────────────────────────────────────

export interface SseClock {
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly now?: () => number;
}

export interface SseTransport {
  readonly fetch: (
    url: string,
    headers: Record<string, string>,
    signal: AbortSignal,
  ) => Promise<Response>;
}

export type SseLockResult<A> =
  | { readonly acquired: true; readonly value: A }
  | { readonly acquired: false };

export interface SseLock {
  readonly withLock: <A>(
    name: string,
    signal: AbortSignal,
    use: () => Promise<A>,
  ) => Promise<SseLockResult<A>>;
}

export interface SseBroadcastChannel {
  readonly post: (message: SharedSseMessage) => void;
  readonly close: () => void;
}

export interface SseBroadcast {
  readonly create: (
    name: string,
    onMessage: (message: SharedSseMessage) => void,
  ) => SseBroadcastChannel;
}

export interface SseWakeSignal {
  readonly awaitNextWake: (signal: AbortSignal) => Promise<void>;
}

export interface SharedSseRuntime {
  readonly clock: SseClock;
  readonly transport: SseTransport;
  readonly lock: SseLock;
  readonly broadcast: SseBroadcast;
  readonly wakeSignal?: SseWakeSignal;
}

// ── Pure SSE Stream Parser ──────────────────────────────────────────────────

export type SharedSseParseResult = {
  events: SseEvent[];
  lastEventId: string | null;
};

export type SharedSseStreamParser = {
  push: (chunk: string) => SharedSseParseResult;
  flush: () => SharedSseParseResult;
};

export function createSharedSseStreamParser(
  maxLineBufferChars: number = MAX_SSE_LINE_BUFFER_CHARS,
): SharedSseStreamParser {
  let lineBuffer = "";
  let pendingEventId: string | null = null;
  let pendingEventName: string | null = null;
  let dataLines: string[] = [];
  let droppingOverlongLine = false;

  const dispatchFrame = (events: SseEvent[]): string | null => {
    if (dataLines.length === 0) {
      pendingEventName = null;
      if (pendingEventId !== null) {
        const committed = pendingEventId;
        pendingEventId = null;
        return committed;
      }
      return null;
    }

    const payload = dataLines.join("\n").trim();
    dataLines = [];
    const framePendingId = pendingEventId;
    const frameEventName = pendingEventName;
    pendingEventId = null;
    pendingEventName = null;

    if (!payload) {
      return framePendingId;
    }

    try {
      const parsed = JSON.parse(payload);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const resolvedType =
          typeof parsed.type === "string" && parsed.type
            ? parsed.type
            : frameEventName;
        if (resolvedType) {
          const event: SseEvent =
            typeof parsed.type === "string" && parsed.type
              ? parsed
              : { ...parsed, type: resolvedType };
          events.push(event);
          return typeof event._eventId === "string"
            ? event._eventId
            : framePendingId;
        }
      }
    } catch {
      // Malformed JSON frame: drop without advancing cursor.
    }
    return null;
  };

  const processLine = (
    rawLine: string,
    events: SseEvent[],
    currentLastId: string | null,
  ): string | null => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const trimmed = line.trim();
    if (trimmed === "") {
      const committed = dispatchFrame(events);
      return committed ?? currentLastId;
    }
    if (trimmed.startsWith(":")) {
      return currentLastId;
    }
    if (trimmed.startsWith("id:")) {
      const id = trimmed.slice(3).trim();
      if (id) pendingEventId = id;
      return currentLastId;
    }
    if (trimmed.startsWith("event:")) {
      const name = trimmed.slice(6).trim();
      if (name) pendingEventName = name;
      return currentLastId;
    }
    if (trimmed.startsWith("data:")) {
      const colonIdx = line.indexOf("data:") + 5;
      const rawValue = line.slice(colonIdx);
      const value = rawValue.startsWith(" ") ? rawValue.slice(1) : rawValue;
      dataLines.push(value);
      return currentLastId;
    }
    return currentLastId;
  };

  return {
    push(chunk: string): SharedSseParseResult {
      const events: SseEvent[] = [];
      let lastEventId: string | null = null;
      if (!chunk) return { events, lastEventId };

      let input = chunk;
      if (droppingOverlongLine) {
        const nl = input.indexOf("\n");
        if (nl === -1) return { events, lastEventId };
        droppingOverlongLine = false;
        input = input.slice(nl + 1);
        if (!input) return { events, lastEventId };
      }

      lineBuffer += input;
      let start = 0;
      while (true) {
        const nl = lineBuffer.indexOf("\n", start);
        if (nl === -1) break;
        const line = lineBuffer.slice(start, nl);
        start = nl + 1;
        if (line.length > maxLineBufferChars) {
          pendingEventId = null;
          pendingEventName = null;
          dataLines = [];
          continue;
        }
        lastEventId = processLine(line, events, lastEventId);
      }

      lineBuffer = lineBuffer.slice(start);
      if (lineBuffer.length > maxLineBufferChars) {
        lineBuffer = "";
        pendingEventId = null;
        pendingEventName = null;
        dataLines = [];
        droppingOverlongLine = true;
      }

      return { events, lastEventId };
    },
    flush(): SharedSseParseResult {
      lineBuffer = "";
      pendingEventId = null;
      pendingEventName = null;
      dataLines = [];
      droppingOverlongLine = false;
      return { events: [], lastEventId: null };
    },
  };
}

export function parseSseChunk(chunk: string): {
  events: SseEvent[];
  lastEventId: string | null;
} {
  const events: SseEvent[] = [];
  let lastEventId: string | null = null;
  for (const line of chunk.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("id:")) {
      const id = trimmed.slice(3).trim();
      if (id) lastEventId = id;
      continue;
    }
    if (!trimmed.startsWith("data:")) continue;
    const json = trimmed.slice(5).trim();
    if (!json) continue;
    try {
      const event = JSON.parse(json);
      if (event && typeof event.type === "string") {
        if (typeof event._eventId === "string") {
          lastEventId = event._eventId;
        }
        events.push(event);
      }
    } catch {
      // Ignore heartbeats and malformed partial lines.
    }
  }
  return { events, lastEventId };
}

// ── Core Kernel (AbortSignal-driven) ────────────────────────────────────────

type ReadOnceResult =
  | { readonly ok: true; readonly outcome: "terminal" | "stream-ended"; readonly healthy: boolean }
  | { readonly ok: false; readonly cause: { status?: number; headers?: Headers }; readonly healthy: boolean };

async function readSseOnce(
  args: SubscribeSharedSseArgs,
  publish: (message: SharedSseMessage) => void,
  cursor: { value: string | null },
  transport: SseTransport,
  now: () => number,
  signal: AbortSignal,
): Promise<ReadOnceResult> {
  if (signal.aborted) {
    return { ok: true, outcome: "stream-ended", healthy: false };
  }

  let response: Response;
  try {
    response = await transport.fetch(
      args.url,
      {
        Accept: "text/event-stream",
        ...(cursor.value ? { "Last-Event-ID": cursor.value } : {}),
        ...(args.headers ?? {}),
      },
      signal,
    );
  } catch (error) {
    return { ok: false, cause: (error as { status?: number; headers?: Headers }) ?? {}, healthy: false };
  }

  if (signal.aborted) {
    void response.body?.cancel().catch(() => {});
    return { ok: true, outcome: "stream-ended", healthy: false };
  }

  if (!response.ok || !response.body) {
    void response.body?.cancel().catch(() => {});
    if (response.status === 401 || response.status === 403) {
      args.onTerminalStatus?.(response.status);
      publish({ type: "terminal-status", status: response.status });
      return { ok: true, outcome: "terminal", healthy: false };
    }
    return {
      ok: false,
      cause: { status: response.status, headers: response.headers },
      healthy: false,
    };
  }

  const connectedAtMs = now();
  let receivedFrame = false;
  const isHealthy = () =>
    receivedFrame || now() - connectedAtMs >= HEALTHY_CONNECTION_MS;

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parser = createSharedSseStreamParser();

  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", onAbort, { once: true });

  const emitParsed = (parsed: SharedSseParseResult) => {
    if (signal.aborted) return;
    if (parsed.lastEventId) {
      receivedFrame = true;
      cursor.value = parsed.lastEventId;
    }
    for (const event of parsed.events) {
      if (signal.aborted) return;
      receivedFrame = true;
      args.onEvent(event);
      publish({ type: "event", event });
    }
  };

  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (signal.aborted) {
        return { ok: true, outcome: "stream-ended", healthy: isHealthy() };
      }
      if (done) {
        const tail = decoder.decode();
        if (tail) emitParsed(parser.push(tail));
        emitParsed(parser.flush());
        return { ok: true, outcome: "stream-ended", healthy: isHealthy() };
      }
      const chunk = decoder.decode(value, { stream: true });
      if (chunk) emitParsed(parser.push(chunk));
    }
    return { ok: true, outcome: "stream-ended", healthy: isHealthy() };
  } catch (error) {
    if (signal.aborted) {
      return { ok: true, outcome: "stream-ended", healthy: isHealthy() };
    }
    return { ok: false, cause: (error as { status?: number; headers?: Headers }) ?? {}, healthy: isHealthy() };
  } finally {
    signal.removeEventListener("abort", onAbort);
    try {
      reader.releaseLock();
    } catch {
      // Already released or closed.
    }
  }
}

async function sleepOrWake(
  ms: number,
  clock: SseClock,
  wakeSignal: SseWakeSignal | undefined,
  signal: AbortSignal,
): Promise<"timeout" | "woken" | "aborted"> {
  if (signal.aborted) return "aborted";
  if (!wakeSignal) {
    await clock.sleep(ms, signal);
    return signal.aborted ? "aborted" : "timeout";
  }

  const raceController = new AbortController();
  const onParentAbort = () => raceController.abort();
  signal.addEventListener("abort", onParentAbort, { once: true });

  try {
    const outcome = await Promise.race<"timeout" | "woken">([
      clock.sleep(ms, raceController.signal).then(() => "timeout" as const),
      wakeSignal.awaitNextWake(raceController.signal).then(() => "woken" as const),
    ]);
    return signal.aborted ? "aborted" : outcome;
  } finally {
    signal.removeEventListener("abort", onParentAbort);
    raceController.abort();
  }
}

export async function runSharedSseReadLoop(
  args: SubscribeSharedSseArgs,
  publish: (message: SharedSseMessage) => void,
  cursor: { value: string | null },
  runtime: Pick<SharedSseRuntime, "clock" | "transport" | "wakeSignal">,
  signal: AbortSignal,
): Promise<"terminal" | "aborted"> {
  let retryDelay = RETRY_INITIAL_MS;
  // Prefer monotonic clock when available so wall-clock jumps do not misclassify long connections.
  // Note: SSE comment-only heartbeats (`: ping`) do not count as frames and rely on HEALTHY_CONNECTION_MS.
  const now =
    runtime.clock.now ??
    (typeof performance !== "undefined" && typeof performance.now === "function"
      ? () => performance.now()
      : Date.now);

  while (!signal.aborted) {
    const outcome = await readSseOnce(args, publish, cursor, runtime.transport, now, signal);
    if (signal.aborted) return "aborted";

    if (outcome.ok) {
      if (outcome.outcome === "terminal") return "terminal";
      if (outcome.healthy) retryDelay = RETRY_INITIAL_MS;
      const delayMs = retryDelay;
      const sleepOutcome = await sleepOrWake(delayMs, runtime.clock, runtime.wakeSignal, signal);
      if (sleepOutcome === "aborted") return "aborted";
      retryDelay =
        sleepOutcome === "woken"
          ? RETRY_INITIAL_MS
          : Math.min(delayMs * 2, RETRY_MAX_MS);
      continue;
    }

    if (outcome.cause.status === 401 || outcome.cause.status === 403) {
      args.onTerminalStatus?.(outcome.cause.status);
      publish({ type: "terminal-status", status: outcome.cause.status });
      return "terminal";
    }
    if (outcome.healthy) retryDelay = RETRY_INITIAL_MS;
    const retryAfterMs = resolveRetryAfterMs(outcome.cause.headers ?? null, retryDelay);
    const sleepOutcome = await sleepOrWake(retryAfterMs, runtime.clock, runtime.wakeSignal, signal);
    if (sleepOutcome === "aborted") return "aborted";
    retryDelay =
      sleepOutcome === "woken"
        ? RETRY_INITIAL_MS
        : Math.min(retryAfterMs * 2, RETRY_MAX_MS);
  }

  return "aborted";
}

export function subscribeSharedSseKernel(
  args: SubscribeSharedSseArgs,
  runtime: SharedSseRuntime,
): { readonly dispose: () => void; readonly done: Promise<void> } {
  const controller = new AbortController();
  const { signal } = controller;
  const channelName = `${SHARED_SSE_PREFIX}:${args.key}`;
  const lockName = `${SHARED_SSE_PREFIX}:lock:${args.key}`;
  const cursor: { value: string | null } = { value: null };

  let disposed = false;
  const channel = runtime.broadcast.create(channelName, (message) => {
    if (disposed || signal.aborted) return;
    if (message.type === "event") {
      const eventId = message.event._eventId;
      if (typeof eventId === "string") {
        cursor.value = eventId;
      }
      args.onEvent(message.event);
      return;
    }
    if (message.type === "terminal-status") {
      args.onTerminalStatus?.(message.status);
    }
  });

  const publish = (message: SharedSseMessage) => {
    if (!disposed && !signal.aborted) {
      channel.post(message);
    }
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    controller.abort();
    channel.close();
  };

  const done = (async () => {
    try {
      while (!signal.aborted) {
        const result = await runtime.lock.withLock(lockName, signal, () =>
          runSharedSseReadLoop(args, publish, cursor, runtime, signal),
        );
        if (signal.aborted) return;
        if (result.acquired) {
          // Leader exited only on terminal status or abort.
          return;
        }
        await runtime.clock.sleep(FOLLOWER_RETRY_MS, signal);
      }
    } finally {
      disposed = true;
      channel.close();
    }
  })();

  return { dispose, done };
}

// ── Live Runtime Implementations ────────────────────────────────────────────

export const liveSseClock: SseClock = {
  sleep(ms, signal) {
    if (signal.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  },
};

export const liveSseTransport: SseTransport = {
  fetch(url, headers, signal) {
    return fetch(url, { method: "GET", headers, signal });
  },
};

export const liveSseLock: SseLock = {
  async withLock<A>(
    name: string,
    signal: AbortSignal,
    use: () => Promise<A>,
  ): Promise<SseLockResult<A>> {
    if (signal.aborted) return { acquired: false };
    const locks = (navigator as any).locks;
    try {
      return await locks.request(
        name,
        { mode: "exclusive", ifAvailable: true },
        async (lock: unknown): Promise<SseLockResult<A>> => {
          if (!lock || signal.aborted) return { acquired: false };
          const value = await use();
          return { acquired: true, value };
        },
      );
    } catch {
      return { acquired: false };
    }
  },
};

export const directSseLock: SseLock = {
  async withLock<A>(
    _name: string,
    signal: AbortSignal,
    use: () => Promise<A>,
  ): Promise<SseLockResult<A>> {
    if (signal.aborted) return { acquired: false };
    const value = await use();
    return { acquired: true, value };
  },
};

export const liveSseBroadcast: SseBroadcast = {
  create(name, onMessage) {
    const channel = new BroadcastChannel(name);
    channel.onmessage = (message: MessageEvent<SharedSseMessage>) => {
      const data = message.data;
      if (!data || typeof data !== "object") return;
      onMessage(data as SharedSseMessage);
    };
    return {
      post(message) {
        try {
          channel.postMessage(message);
        } catch {
          // Best-effort fan-out; leader already delivered locally.
        }
      },
      close() {
        try {
          channel.close();
        } catch {
          // Already closed.
        }
      },
    };
  },
};

export const directSseBroadcast: SseBroadcast = {
  create() {
    return {
      post() {},
      close() {},
    };
  },
};

export const liveSseWakeSignal: SseWakeSignal = {
  awaitNextWake(signal) {
    if (signal.aborted) return Promise.resolve();
    const win =
      typeof window !== "undefined" &&
      typeof window.addEventListener === "function" &&
      typeof window.removeEventListener === "function"
        ? window
        : undefined;
    const doc =
      typeof document !== "undefined" &&
      typeof document.addEventListener === "function" &&
      typeof document.removeEventListener === "function"
        ? document
        : undefined;

    if (!win && !doc) {
      // Never resolves until aborted so Promise.race yields to clock.sleep.
      return new Promise<void>((resolve) => {
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
    }

    return new Promise<void>((resolve) => {
      let settled = false;
      const cleanup = () => {
        if (win) win.removeEventListener("online", onOnline);
        if (doc) doc.removeEventListener("visibilitychange", onVisibilityChange);
        signal.removeEventListener("abort", onAbort);
      };
      const finish = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const onOnline = () => finish();
      const onVisibilityChange = () => {
        if (doc?.visibilityState === "visible") finish();
      };
      const onAbort = () => finish();

      if (win) win.addEventListener("online", onOnline);
      if (doc) doc.addEventListener("visibilitychange", onVisibilityChange);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  },
};
