import type { MachineHeartbeat } from "connector/protocol";
import { isTrustedDesktopSameOriginRequest } from "../desktopRequestTrust";
import { detectMachineInfo } from "connector/machineInfo";
import { toErrorMessage } from "core/errorMessage";
import { normalizeServerOrigin } from "core/serverOrigin";
import { asTrimmedString } from "core/trimmedString";
/**
 * Injection seam for the local machine connector runner (`runMachineConnectCommand`).
 * Registered by the desktop host (`packages/desktop/src/bun/index.ts`) at boot so
 * `desktop-runtime` stays decoupled from the `packages/cli` leaf app.
 */
export type DesktopLocalConnectorRunner = (
  args: string[],
  deps: {
    env?: Record<string, string | undefined>;
    signal?: AbortSignal;
    output?: { write(chunk: string): unknown };
  },
) => Promise<number>;

let registeredDesktopLocalConnectorRunner: DesktopLocalConnectorRunner | null = null;

export function registerDesktopLocalConnectorRunner(
  runner: DesktopLocalConnectorRunner | null,
): void {
  registeredDesktopLocalConnectorRunner = runner;
}

type StartDeps = {
  runConnect?: DesktopLocalConnectorRunner;
  machineInfo?: () => Pick<MachineHeartbeat, "machineId">;
};

let lastStartedKey = "";
let lastStartedMachineId = "";
let activeConnectorAbort: AbortController | null = null;
let activeConnectorPromise: Promise<number> | null = null;

function buildStartKey(serverUrl: string, authToken: string): string {
  const normalizedOrigin = normalizeServerOrigin(serverUrl);
  const trimmedToken = asTrimmedString(authToken);
  if (!normalizedOrigin || !trimmedToken) return "";
  return `${normalizedOrigin}:${trimmedToken.slice(-16)}`;
}

export function registerActiveDesktopLocalConnector(params: {
  serverUrl: string;
  authToken: string;
  abortController: AbortController;
  connectorPromise: Promise<number>;
  machineId?: string;
}): void {
  const startKey = buildStartKey(params.serverUrl, params.authToken);
  if (!startKey) return;
  if (activeConnectorAbort && activeConnectorAbort !== params.abortController) {
    activeConnectorAbort.abort("desktop-local-connector-replaced");
  }
  activeConnectorAbort = params.abortController;
  activeConnectorPromise = params.connectorPromise;
  lastStartedKey = startKey;
  lastStartedMachineId = asTrimmedString(params.machineId);
  void params.connectorPromise.finally(() => {
    if (activeConnectorPromise === params.connectorPromise) {
      activeConnectorPromise = null;
      activeConnectorAbort = null;
      lastStartedKey = "";
      lastStartedMachineId = "";
    }
  });
}

function isLocalDesktopRuntime() {
  return process.env.NOLO_DESKTOP === "1";
}

export async function handleDesktopLocalConnectorStart(
  req: Request,
  deps: StartDeps = {}
) {
  if (!isLocalDesktopRuntime()) {
    return new Response(JSON.stringify({ error: "Desktop runtime only" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: {} });
  }
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (!isTrustedDesktopSameOriginRequest(req)) {
    return new Response(
      JSON.stringify({ error: "Forbidden: trusted desktop same-origin required" }),
      {
        status: 403,
        headers: { "Content-Type": "application/json" },
      },
    );
  }

  const body = await req.json().catch(() => ({})) as {
    serverUrl?: unknown;
    authToken?: unknown;
  };
  const serverUrl = normalizeServerOrigin(body.serverUrl);
  const authToken = asTrimmedString(body.authToken);
  if (!serverUrl || !authToken) {
    return new Response(JSON.stringify({ error: "serverUrl and authToken are required" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const resolveMachineId = () => {
    try {
      return (deps.machineInfo ?? (() => detectMachineInfo({ probeLaunchable: false })))().machineId.trim();
    } catch {
      return "";
    }
  };

  const startKey = buildStartKey(serverUrl, authToken);
  if (startKey === lastStartedKey) {
    if (!lastStartedMachineId) {
      lastStartedMachineId = resolveMachineId();
    }
    return new Response(JSON.stringify({
      ok: true,
      started: false,
      reason: "already-started",
      ...(lastStartedMachineId ? { machineId: lastStartedMachineId } : {}),
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  const runConnect = deps.runConnect ?? registeredDesktopLocalConnectorRunner;
  if (!runConnect) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "Desktop local connector runner is not registered",
      }),
      {
        status: 503,
        headers: { "Content-Type": "application/json" },
      },
    );
  }
  const chunks: string[] = [];
  const machineId = resolveMachineId();
  activeConnectorAbort?.abort("desktop-local-connector-replaced");
  const abortController = new AbortController();
  activeConnectorAbort = abortController;
  const connectorPromise = runConnect(["--ws"], {
    env: {
      ...process.env,
      NOLO_SERVER: serverUrl,
      AUTH_TOKEN: authToken,
    },
    signal: abortController.signal,
    output: {
      write(chunk) {
        chunks.push(chunk);
      },
    },
  }).then((exitCode) => {
    if (activeConnectorPromise === connectorPromise) {
      activeConnectorPromise = null;
      activeConnectorAbort = null;
      lastStartedKey = "";
      lastStartedMachineId = "";
    }
    if (exitCode !== 0) {
      console.warn(
        `[desktop local connector] exited with code ${exitCode}: ${chunks.join("").trim()}`
      );
    }
    return exitCode;
  }).catch((error) => {
    if (activeConnectorPromise === connectorPromise) {
      activeConnectorPromise = null;
      activeConnectorAbort = null;
      lastStartedKey = "";
      lastStartedMachineId = "";
    }
    console.warn(
      `[desktop local connector] failed: ${toErrorMessage(error)}`
    );
    return 1;
  });

  activeConnectorPromise = connectorPromise;

  const startupResult = await Promise.race([
    connectorPromise.then((exitCode) => ({ settled: true as const, exitCode })),
    new Promise<{ settled: false }>((resolve) =>
      setTimeout(() => resolve({ settled: false }), 250)
    ),
  ]);

  if (startupResult.settled) {
    return new Response(JSON.stringify({
      ok: false,
      error: chunks.join("").trim() || `Connector exited before staying online with code ${startupResult.exitCode}`,
    }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  lastStartedKey = startKey;
  lastStartedMachineId = machineId;
  return new Response(JSON.stringify({
    ok: true,
    started: true,
    ...(machineId ? { machineId } : {}),
  }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

export function __resetDesktopLocalConnectorStartForTest() {
  activeConnectorAbort?.abort("test-reset");
  activeConnectorAbort = null;
  activeConnectorPromise = null;
  lastStartedKey = "";
  lastStartedMachineId = "";
}
