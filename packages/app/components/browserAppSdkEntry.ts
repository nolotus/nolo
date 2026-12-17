import {
  APP_RUNTIME_PROTOCOL_VERSION,
  type AppRuntimeResourceKind,
  type AppSdkOperation,
} from "shared/contracts/appRuntimeProtocol";
import {
  createMessagePortAppRuntimeTransport,
  createNoloAppSdk,
  NoloSdkError,
  type NoloAppRuntimeMeta,
  type NoloAppRuntimeTransport,
  type NoloAppSdk,
  type NoloSdkCallOptions,
} from "shared/contracts/noloAppSdk";

/**
 * Single-truth Browser entry for `GET /api/apps/sdk/nolo-app-sdk.js`.
 * Bundled via `Bun.build` from `shared/contracts/noloAppSdk.ts` so the browser
 * runtime SDK never drifts from the shared protocol or TypeScript SDK.
 */
declare global {
  interface Window {
    NoloAppSdk?: {
      connect(timeoutMs?: number): Promise<NoloAppSdk>;
    };
  }
}

type SwappableTransportHandle = {
  transport: NoloAppRuntimeTransport;
  getRuntimeMeta(): NoloAppRuntimeMeta | null;
  replacePort(nextPort: MessagePort, nextMeta?: NoloAppRuntimeMeta | null): boolean;
};

let bufferedPort: MessagePort | null = null;
let bufferedMeta: NoloAppRuntimeMeta | null = null;
let activeClient: NoloAppSdk | null = null;
let activeTransport: SwappableTransportHandle | null = null;

function parseHandshakeRuntimeMeta(msg: Record<string, unknown>): NoloAppRuntimeMeta | null {
  const raw = msg.runtimeMeta;
  if (raw && typeof raw === "object") {
    const rec = raw as Record<string, unknown>;
    const rawAppId = typeof rec.appId === "string" ? rec.appId.trim() : "";
    if (rawAppId) {
      return {
        appId: rawAppId,
        ...(typeof rec.deploymentId === "string" ? { deploymentId: rec.deploymentId } : {}),
        isPreview: Boolean(rec.isPreview),
        ...(typeof rec.previewToken === "string" ? { previewToken: rec.previewToken } : {}),
        ...(typeof rec.apiBasePath === "string" ? { apiBasePath: rec.apiBasePath } : {}),
      };
    }
  }
  if (typeof msg.appId === "string" && msg.appId.trim()) {
    return { appId: msg.appId.trim(), isPreview: false };
  }
  return null;
}
let pendingClientPromise: Promise<NoloAppSdk> | null = null;
let waiters: Array<{ resolve: (client: NoloAppSdk) => void; reject: (err: unknown) => void }> = [];

function createSwappableTransport(
  initialPort: MessagePort,
  initialMeta: NoloAppRuntimeMeta | null,
): SwappableTransportHandle {
  let current = createMessagePortAppRuntimeTransport(initialPort);
  let currentMeta: NoloAppRuntimeMeta | null = initialMeta;
  let closedByUser = false;
  return {
    transport: {
      invoke<T>(
        alias: string,
        operation: AppSdkOperation,
        payload: Record<string, unknown>,
        options?: NoloSdkCallOptions & { resourceKind?: AppRuntimeResourceKind },
      ): Promise<T> {
        if (closedByUser) {
          return Promise.reject(new NoloSdkError("CHANNEL_CLOSED", "App runtime channel is closed"));
        }
        return current.invoke<T>(alias, operation, payload, options);
      },
      invokeStream(alias, operation, payload, options) {
        if (closedByUser || !current.invokeStream) {
          return {
            async *[Symbol.asyncIterator]() {
              throw new NoloSdkError("CHANNEL_CLOSED", "App runtime channel is closed");
            },
          };
        }
        return current.invokeStream(alias, operation, payload, options);
      },
      close() {
        closedByUser = true;
        current.close?.();
      },
    },
    getRuntimeMeta() {
      return currentMeta;
    },
    replacePort(nextPort: MessagePort, nextMeta?: NoloAppRuntimeMeta | null) {
      if (closedByUser) return false;
      const previous = current;
      current = createMessagePortAppRuntimeTransport(nextPort);
      if (nextMeta !== undefined) {
        currentMeta = nextMeta;
      }
      previous.close?.();
      return true;
    },
  };
}

function activatePort(port: MessagePort, runtimeMeta: NoloAppRuntimeMeta | null): NoloAppSdk {
  const swappable = createSwappableTransport(port, runtimeMeta);
  const inner = createNoloAppSdk({
    transport: swappable.transport,
    getRuntimeMeta: () => swappable.getRuntimeMeta(),
  });
  const managed: NoloAppSdk = {
    get runtime() {
      return inner.runtime;
    },
    auth: inner.auth,
    ai: inner.ai,
    assets: inner.assets,
    secrets: inner.secrets,
    egress: inner.egress,
    table: inner.table,
    page: inner.page,
    attachment: inner.attachment,
    space: inner.space,
    agent: inner.agent,
    close() {
      if (activeClient === managed) {
        activeClient = null;
        activeTransport = null;
      }
      bufferedPort = null;
      bufferedMeta = null;
      inner.close();
    },
  };
  activeTransport = swappable;
  activeClient = managed;
  return managed;
}

function notifyHostSdkReady(): void {
  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage(
        {
          version: APP_RUNTIME_PROTOCOL_VERSION,
          type: "nolo:runtime:sdk-ready",
        },
        "*",
      );
    }
  } catch {
    // Ignore when executed in a standalone top-level window.
  }
}

window.addEventListener("message", (event: MessageEvent) => {
  if (!window.parent || window.parent === window || event.source !== window.parent) {
    return;
  }
  const msg = event.data;
  if (
    !msg ||
    typeof msg !== "object" ||
    (msg as Record<string, unknown>).version !== APP_RUNTIME_PROTOCOL_VERSION ||
    (msg as Record<string, unknown>).type !== "nolo:runtime:handshake"
  ) {
    return;
  }
  const port = event.ports?.[0];
  if (!port) return;
  const meta = parseHandshakeRuntimeMeta(msg as Record<string, unknown>);
  if (activeTransport && activeTransport.replacePort(port, meta)) {
    return;
  }
  if (waiters.length > 0) {
    const client = activatePort(port, meta);
    const currentWaiters = waiters;
    waiters = [];
    for (const w of currentWaiters) {
      w.resolve(client);
    }
  } else {
    if (bufferedPort && bufferedPort !== port) {
      try {
        bufferedPort.close();
      } catch {
        // Ignore already-closed buffered port.
      }
    }
    bufferedPort = port;
    bufferedMeta = meta;
  }
});

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 10_000;
const MAX_TIMER_DELAY_MS = 2_147_483_647;

function normalizeHandshakeTimeoutMs(timeoutMs: number | undefined): number {
  if (typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs >= 0) {
    return Math.min(MAX_TIMER_DELAY_MS, Math.floor(timeoutMs));
  }
  return DEFAULT_HANDSHAKE_TIMEOUT_MS;
}

window.NoloAppSdk = {
  connect(timeoutMs = DEFAULT_HANDSHAKE_TIMEOUT_MS): Promise<NoloAppSdk> {
    if (activeClient) {
      return Promise.resolve(activeClient);
    }
    if (bufferedPort) {
      const port = bufferedPort;
      const meta = bufferedMeta;
      bufferedPort = null;
      bufferedMeta = null;
      return Promise.resolve(activatePort(port, meta));
    }
    if (pendingClientPromise) {
      return pendingClientPromise;
    }
    pendingClientPromise = new Promise<NoloAppSdk>((resolve, reject) => {
      // Request handshake immediately when document is already loaded (e.g. dynamic script)
      // and periodically retry while waiting in case the host bridge script loads slightly later.
      if (document.readyState === "complete") {
        notifyHostSdkReady();
      }
      const readyRetryInterval = setInterval(() => {
        if (waiters.length > 0) {
          notifyHostSdkReady();
        }
      }, 200);

      const effectiveTimeoutMs = normalizeHandshakeTimeoutMs(timeoutMs);
      const timer = setTimeout(() => {
        clearInterval(readyRetryInterval);
        pendingClientPromise = null;
        const idx = waiters.indexOf(entry);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(new NoloSdkError("HANDSHAKE_TIMEOUT", "Did not receive host MessageChannel handshake"));
      }, effectiveTimeoutMs);

      const entry = {
        resolve(client: NoloAppSdk) {
          clearInterval(readyRetryInterval);
          clearTimeout(timer);
          pendingClientPromise = null;
          resolve(client);
        },
        reject(err: unknown) {
          clearInterval(readyRetryInterval);
          clearTimeout(timer);
          pendingClientPromise = null;
          reject(err);
        },
      };

      waiters.push(entry);
    });
    return pendingClientPromise;
  },
};

// Optional runtime diagnostics forwarder (active ONLY during screenshot verification with __diag_id)
(function installIframeDiagnosticsForwarder() {
  try {
    if (typeof window === "undefined" || !window.parent || window.parent === window) return;
    if (!new URLSearchParams(window.location.search).has("__diag_id")) return;
    const send = (kind: "console_error" | "page_error" | "failed_request", message: string) => {
      try {
        window.parent.postMessage({ version: 1, type: "nolo:runtime:diagnostic", kind, message: String(message).slice(0, 300) }, "*");
      } catch {
        // Ignore postMessage errors if parent is unreachable.
      }
    };
    window.addEventListener("error", (ev) => {
      send("page_error", ev.message || (ev.error instanceof Error ? ev.error.message : "App script error"));
    });
    window.addEventListener("unhandledrejection", (ev) => {
      const r = ev.reason;
      send("page_error", r instanceof Error ? r.message : String(r ?? "Unhandled promise rejection"));
    });
    const origErr = console.error.bind(console);
    console.error = (...args: unknown[]) => {
      try {
        send("console_error", args.map((a) => (a instanceof Error ? a.message : typeof a === "string" ? a : JSON.stringify(a))).join(" "));
      } catch {
        send("console_error", String(args[0] ?? "console.error"));
      }
      origErr(...args);
    };
  } catch {
    // Ignore in non-browser environments.
  }
})();
