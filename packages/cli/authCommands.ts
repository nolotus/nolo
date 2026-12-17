import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { hasCliFlag, readCliOptionOptional } from "./cliParseArgs";
import { createDeviceAuthorizationProtocol, deviceAuthorizationOrigin } from 'core/deviceAuthorization';
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { defaultOpenBrowser } from "agent-runtime/openBrowser";

import {
  buildCliRuntimeEnv,
  clearProfileAuthToken,
  getCurrentProfile,
  getDefaultProfileConfigPath,
  getProfileTokens,
  loadProfileConfig,
  saveDefaultProfile,
} from "./client/profileConfig";
import { parseAuthTokenUserId } from "core/authToken";
import { normalizeServerOrigin } from "core/serverOrigin";
import { resolveAuthTokenFromEnv } from "./cliEnvHelpers";
import { DEFAULT_NOLO_SERVER_URL } from "./defaultServer";
import type { CliFetchImpl } from "./cliFetch";
import { performLocalMemoryRekey } from "./client/memoryRekey";
import { getDefaultCliLocalRuntimeDb } from "./localRuntimeDb";
import { resolveMachineId } from "../connector/machineInfo";

export const LOGIN_HELP_TEXT = `Log in to Nolo and save a local profile.

Usage:
  nolo login [--server, --server-url <url>] [--no-browser] [--token <jwt>] [--manual]

Options:
  --server <url>   Nolo server URL (default: ${DEFAULT_NOLO_SERVER_URL})
  --no-browser     Print the authorization URL instead of opening a browser
  --token <jwt>    Save a token directly without browser authorization
  --manual         Prompt to paste a token interactively

By default, opens the Nolo website and polls until authorization completes.
In SSH sessions, use --no-browser and open the printed URL on a machine with a browser
where you are already logged into Nolo.

Note: nolo login only authorizes your Nolo platform account. To let your agents
call third-party models using your own subscriptions, you also need:
  nolo auth antigravity   # Google Antigravity (Gemini 3, Claude, GPT-OSS)
  nolo auth claude        # Claude Pro/Max
  nolo auth chatgpt       # ChatGPT Plus / OpenAI Codex
  nolo auth xai           # xAI Grok (SuperGrok)
  nolo auth cloudflare    # Cloudflare OAuth (email routing, etc.)
See "nolo auth <provider> --help" for details.
`;

export const LOGOUT_HELP_TEXT = `Log out of Nolo by clearing the saved auth token.

Usage:
  nolo logout

Keeps other profile settings such as server URL and default agent preferences.
Does not unset AUTH_TOKEN or other auth-related environment variables.
`;

export const WHOAMI_HELP_TEXT = `Show the current login state.

Usage:
  nolo whoami [--json]
`;

function wantsHelp(args: string[]) {
  return hasCliFlag(args, "--help") || hasCliFlag(args, "-h");
}

function formatDuration(ms: number) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSec / 60);
  const seconds = totalSec % 60;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

function formatTokenPreview(token: string) {
  const trimmed = token.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 4) return "***";
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}...`;
  return `${trimmed.slice(0, 8)}...`;
}

function isValidEnvAuthTokenFormat(token: string): boolean {
  const trimmed = token.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("nolo_mk_") && trimmed.length > "nolo_mk_".length) {
    return true;
  }
  const parts = trimmed.split(".");
  if (parts.length < 2 || parts.some((part) => !part)) {
    return false;
  }
  return Boolean(parseAuthTokenUserId(trimmed, { allowSub: true }));
}

function parseLoginServerUrl(args: string[]): { ok: true; serverUrl: string } | { ok: false; error: string } {
  const hasServerFlag = hasCliFlag(args, "--server") || hasCliFlag(args, "--server-url");
  const raw = readCliOptionOptional(args, "--server") ?? readCliOptionOptional(args, "--server-url");
  if (!hasServerFlag) {
    return { ok: true, serverUrl: normalizeServerOrigin(DEFAULT_NOLO_SERVER_URL) };
  }
  const normalized = normalizeServerOrigin(raw);
  if (!normalized) {
    return { ok: false, error: "Invalid --server URL: value is required." };
  }
  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { ok: false, error: `Invalid --server URL (must use http or https): ${raw}` };
    }
    return { ok: true, serverUrl: normalized };
  } catch {
    return { ok: false, error: `Invalid --server URL: ${raw}` };
  }
}

export type LoopbackAuthCallbackHandle = {
  port: number;
  state: string;
  codeChallenge: string;
  handshake: Promise<void>;
  close: () => void;
};

function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export async function handleLoopbackAuthRequest(
  req: Request,
  options: {
    expectedOrigin: string;
    state: string;
    codeVerifier: string;
    onHandshake: () => void;
    isConsumed?: () => boolean;
  },
): Promise<Response> {
  const { expectedOrigin, state, codeVerifier, onHandshake, isConsumed } = options;
  const corsHeaders = (origin: string, allowPrivateNetwork: boolean) => ({
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    ...(allowPrivateNetwork
      ? { "Access-Control-Allow-Private-Network": "true" }
      : {}),
    Vary: "Origin",
  });

  const url = new URL(req.url);
  const origin = req.headers.get("origin");
  if (origin !== expectedOrigin) {
    return new Response("Forbidden", { status: 403 });
  }
  const allowPrivateNetwork =
    req.headers.get("access-control-request-private-network") === "true";
  if (req.method === "OPTIONS" && url.pathname === "/callback") {
    return new Response(null, {
      status: 204,
      headers: corsHeaders(origin, allowPrivateNetwork),
    });
  }
  if (req.method !== "POST" || url.pathname !== "/callback") {
    return new Response("Not Found", {
      status: 404,
      headers: corsHeaders(origin, false),
    });
  }
  try {
    const raw = await req.text();
    if (Buffer.byteLength(raw, "utf8") > 4096) {
      return new Response("Payload Too Large", {
        status: 413,
        headers: corsHeaders(origin, false),
      });
    }
    const body = JSON.parse(raw) as Record<string, unknown>;
    const receivedState = typeof body?.state === "string" ? body.state : "";
    if (!receivedState || !safeEqualStrings(receivedState, state)) {
      return Response.json(
        { ok: false, error: "invalid_state" },
        { status: 400, headers: corsHeaders(origin, false) },
      );
    }
    if (isConsumed?.()) {
      return Response.json(
        { ok: false, error: "already_used" },
        { status: 409, headers: corsHeaders(origin, false) },
      );
    }
    onHandshake();
    return Response.json(
      { ok: true, codeVerifier },
      { status: 200, headers: corsHeaders(origin, false) },
    );
  } catch {
    return Response.json(
      { ok: false, error: "invalid_json" },
      { status: 400, headers: corsHeaders(origin, false) },
    );
  }
}

/**
 * Starts an ephemeral 127.0.0.1 HTTP server for PKCE-bound zero-click browser
 * authorization. Never receives the user's raw JWT: only validates Origin +
 * per-login state and returns the PKCE `codeVerifier` once so the browser can
 * prove local possession to `/api/v1/users/cli-login/authorize`.
 * Returns null if loopback binding is unavailable (e.g. restricted sandbox).
 */
export function startLoopbackAuthCallback(options: {
  expectedOrigin: string;
}): LoopbackAuthCallbackHandle | null {
  let expectedOrigin: string;
  try {
    expectedOrigin = deviceAuthorizationOrigin(options.expectedOrigin);
  } catch {
    return null;
  }
  const state = randomBytes(32).toString("base64url");
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256")
    .update(codeVerifier)
    .digest("base64url");
  let resolveHandshake!: () => void;
  let handshaked = false;
  const handshake = new Promise<void>((resolve) => {
    resolveHandshake = resolve;
  });

  try {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        return handleLoopbackAuthRequest(req, {
          expectedOrigin,
          state,
          codeVerifier,
          isConsumed: () => handshaked,
          onHandshake: () => {
            if (!handshaked) {
              handshaked = true;
              resolveHandshake();
            }
          },
        });
      },
    });
    const port = server.port;
    if (typeof port !== "number" || port < 1024 || port > 65535) {
      server.stop(true);
      return null;
    }
    return {
      port,
      state,
      codeChallenge,
      handshake,
      close: () => {
        try {
          server.stop(true);
        } catch {
          // ignore
        }
      },
    };
  } catch {
    return null;
  }
}

type LoginCommandDeps = {
  configPath?: string;
  fetchImpl?: CliFetchImpl;
  openBrowser?: (url: string) => Promise<boolean> | boolean;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  question?: (prompt: string) => Promise<string>;
  output?: Pick<Console, "log">;
  error?: Pick<Console, "error">;
  startLoopbackCallback?: (options: {
    expectedOrigin: string;
  }) => LoopbackAuthCallbackHandle | null;
};

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export { defaultOpenBrowser, saveTokenLogin };

async function saveTokenLogin(args: {
  configPath: string;
  serverUrl: string;
  authToken: string;
  output: Pick<Console, "log">;
  error: Pick<Console, "error">;
  fetchImpl?: CliFetchImpl;
}) {
  const trimmedToken = args.authToken.trim();
  if (!trimmedToken) {
    args.error.error("No auth token provided.");
    return 1;
  }

  saveDefaultProfile(args.configPath, {
    serverUrl: args.serverUrl,
    authToken: trimmedToken,
  });
  args.output.log(`Saved profile default -> ${args.serverUrl}`);

  // Rekey: migrate local anonymous memories to the cloud account. Best-effort —
  // failures are logged and never block login. Runs after the profile is saved
  // so the user is already logged in even if this throws.
  try {
    const localDb = await getDefaultCliLocalRuntimeDb();
    const machineId = resolveMachineId();
    const result = await performLocalMemoryRekey({
      localDb,
      authToken: trimmedToken,
      serverUrl: args.serverUrl,
      machineId,
      ...(args.fetchImpl ? { fetchImpl: args.fetchImpl as unknown as typeof fetch } : {}),
    });
    if (result.conflicts) {
      args.output.log(`[nolo] Kept ${result.conflicts} explicit memory item(s) locally because they conflict with account memories.`);
    }
    if (result.migrated > 0 || result.merged > 0) {
      args.output.log(
        `[nolo] Migrated ${result.migrated} local memor${result.migrated === 1 ? "y" : "ies"} to your account` +
          (result.merged > 0 ? ` (${result.merged} merged with existing)` : "") +
          "."
      );
    }
  } catch (error) {
    args.error.error(
      `[nolo] Local memory migration skipped: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  return 0;
}

async function runWebLogin(args: {
  configPath: string;
  serverUrl: string;
  fetchImpl: CliFetchImpl;
  openBrowser: (url: string) => Promise<boolean> | boolean;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  output: Pick<Console, "log">;
  error: Pick<Console, "error">;
  noBrowser: boolean;
  startLoopbackCallback?: (options: {
    expectedOrigin: string;
  }) => LoopbackAuthCallbackHandle | null;
}) {
  let loopback: LoopbackAuthCallbackHandle | null = null;
  try {
    if (!args.noBrowser) {
      const startLoopback = args.startLoopbackCallback ?? startLoopbackAuthCallback;
      loopback = startLoopback({ expectedOrigin: args.serverUrl });
    }

    let wakeWait: (() => void) | null = null;
    let handshakeWoken = false;
    if (loopback) {
      void loopback.handshake.then(() => {
        if (!handshakeWoken) {
          handshakeWoken = true;
          wakeWait?.();
        }
      });
    }

    const cancellableSleep = (ms: number): Promise<void> => {
      if (args.sleep !== defaultSleep) {
        return args.sleep(ms);
      }
      return new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          if (wakeWait === onWake) wakeWait = null;
          resolve();
        }, ms);
        const onWake = () => {
          clearTimeout(timer);
          if (wakeWait === onWake) wakeWait = null;
          resolve();
        };
        wakeWait = onWake;
      });
    };

    const protocol = createDeviceAuthorizationProtocol({
      origin: args.serverUrl,
      fetch: args.fetchImpl,
      now: args.now,
      sleep: cancellableSleep,
    });
    const start = await protocol.start(
      "nolo-cli",
      loopback ? { codeChallenge: loopback.codeChallenge } : undefined,
    );

    const sep = start.verificationUriComplete.includes("?") ? "&" : "?";
    const browserUrl = loopback
      ? `${start.verificationUriComplete}${sep}port=${loopback.port}&state=${encodeURIComponent(loopback.state)}`
      : start.verificationUriComplete;

    args.output.log("Open this URL to authorize nolo-cli:");
    args.output.log(start.verificationUriComplete);
    args.output.log(`Code: ${start.userCode}`);

    if (!args.noBrowser) {
      const opened = await protocol.run(() => Promise.resolve(args.openBrowser(browserUrl)), 15000);
      if (!opened) {
        args.output.log("Could not open a browser automatically. Paste the URL above.");
      }
    }

    const deadline = protocol.deadline;
    const timeoutMs = deadline - args.now();
    const statusLogIntervalMs = 15_000;
    let lastStatusLogAt = 0;

    args.output.log(
      `[nolo] Waiting for browser authorization (${formatDuration(timeoutMs)} remaining)...`
    );

    while (args.now() <= deadline) {
      const poll = await protocol.poll(start.deviceCode);

      if (poll.status === 'pending') {
        const currentTime = args.now();
        if (
          lastStatusLogAt > 0 &&
          currentTime - lastStatusLogAt >= statusLogIntervalMs
        ) {
          const remainingMs = Math.max(0, deadline - currentTime);
          args.output.log(
            `[nolo] Still waiting... (${formatDuration(remainingMs)} remaining)`
          );
          lastStatusLogAt = currentTime;
        } else if (lastStatusLogAt === 0) {
          lastStatusLogAt = currentTime;
        }
        await protocol.wait(start.interval);
        continue;
      }

      if (poll.status === 'approved') {
        const approvedServer = poll.serverUrl;
        protocol.check();
        return saveTokenLogin({
          configPath: args.configPath,
          serverUrl: approvedServer,
          authToken: poll.token,
          output: args.output,
          error: args.error,
          fetchImpl: args.fetchImpl,
        });
      }
    }

    args.error.error("Web login timed out. Run `nolo login` again or use --token.");
    return 1;
  } catch (error) {
    args.error.error(error instanceof Error && error.message === 'expired'
      ? 'Web login timed out. Run `nolo login` again or use --token.'
      : `Web login failed: ${error instanceof Error ? error.message : 'authorization_failed'}. Use --token to paste a token manually.`);
    return 1;
  } finally {
    loopback?.close();
  }
}

export async function runLoginCommand(args: string[], deps: LoginCommandDeps = {}) {
  const outputTarget = deps.output ?? console;
  const errorTarget = deps.error ?? console;
  if (wantsHelp(args)) {
    outputTarget.log(LOGIN_HELP_TEXT);
    return 0;
  }

  const parsedServer = parseLoginServerUrl(args);
  if (!parsedServer.ok) {
    errorTarget.error(parsedServer.error);
    return 1;
  }
  const serverUrl = parsedServer.serverUrl;
  const configPath = deps.configPath ?? getDefaultProfileConfigPath();
  const hasTokenFlag = hasCliFlag(args, "--token");
  const tokenArg = readCliOptionOptional(args, "--token");
  const noBrowser = hasCliFlag(args, "--no-browser");

  if (hasTokenFlag) {
    return saveTokenLogin({
      configPath,
      serverUrl,
      authToken: tokenArg ?? "",
      output: outputTarget,
      error: errorTarget,
      fetchImpl: deps.fetchImpl,
    });
  }

  if (hasCliFlag(args, "--manual")) {
    const rl = deps.question ? null : createInterface({ input, output });
    const question = deps.question ?? ((prompt: string) => rl!.question(prompt));
    try {
      const authToken = await question("paste auth token: ");
      return saveTokenLogin({
        configPath,
        serverUrl,
        authToken,
        output: outputTarget,
        error: errorTarget,
        fetchImpl: deps.fetchImpl,
      });
    } finally {
      rl?.close();
    }
  }

  return runWebLogin({
    configPath,
    serverUrl,
    fetchImpl: deps.fetchImpl ?? fetch,
    openBrowser: deps.openBrowser ?? defaultOpenBrowser,
    sleep: deps.sleep ?? defaultSleep,
    now: deps.now ?? Date.now,
    output: outputTarget,
    error: errorTarget,
    noBrowser,
    startLoopbackCallback: deps.startLoopbackCallback,
  });
}

export function runWhoamiCommand(
  deps: {
    configPath?: string;
    env?: NodeJS.ProcessEnv;
    output?: Pick<Console, "log">;
    args?: string[];
  } = {}
) {
  const output = deps.output ?? console;
  const args = deps.args ?? [];
  if (wantsHelp(args)) {
    output.log(WHOAMI_HELP_TEXT);
    return 0;
  }

  const env = deps.env ?? process.env;
  const config = loadProfileConfig(deps.configPath);
  const profile = getCurrentProfile(config);
  const profileToken = getProfileTokens(config)[0]?.trim() ?? "";
  const envToken = resolveAuthTokenFromEnv(env, ["NOLO_AUTH_TOKEN"]).trim();

  const jsonMode = hasCliFlag(args, "--json");

  const runtimeEnv = buildCliRuntimeEnv(env, config);
  const explicitServer = normalizeServerOrigin(
    env.NOLO_SERVER?.trim() || env.NOLO_SERVER_URL?.trim() || env.BASE_URL?.trim() || ""
  );
  const profileServer = profile?.serverUrl?.trim() || null;
  const effectiveServer =
    explicitServer || runtimeEnv.NOLO_SERVER?.trim() || resolveServerUrlFallback(profile);
  const serverSource = explicitServer ? "env" : profileServer ? "profile" : "default";

  if (!profileToken && !envToken) {
    if (jsonMode) {
      output.log(
        JSON.stringify(
          { loggedIn: false, profile: null, effectiveServer, serverSource },
          null,
          2,
        ),
      );
      return 1;
    }
    output.log("Not logged in. Run: nolo login");
    output.log(
      'Or skip login entirely: nolo run "<task>" (local Codex) | nolo auth <provider> (your own subscription)'
    );
    return 1;
  }

  if (!profileToken && envToken) {
    const envTokenValid = isValidEnvAuthTokenFormat(envToken);
    if (jsonMode) {
      if (!envTokenValid) {
        output.log(
          JSON.stringify(
            {
              loggedIn: false,
              profile: null,
              profileServer,
              effectiveServer,
              serverSource,
              tokenSource: "environment",
              tokenValid: false,
              tokenPreview: formatTokenPreview(envToken),
              error: "Environment auth token is malformed or missing user identity.",
            },
            null,
            2,
          ),
        );
        return 1;
      }
      output.log(
        JSON.stringify(
          {
            loggedIn: true,
            profile: null,
            profileServer,
            effectiveServer,
            serverSource,
            tokenSource: "environment",
            tokenValid: true,
            tokenPreview: formatTokenPreview(envToken),
          },
          null,
          2,
        ),
      );
      return 0;
    }
    output.log("profile: not logged in (no saved token)");
    if (profileServer) {
      output.log(`profile server: ${profileServer}`);
    }
    output.log(`effective server: ${effectiveServer}`);
    output.log(`server source: ${serverSource}`);
    if (!envTokenValid) {
      output.log(
        `env token: ${formatTokenPreview(envToken)} (source: environment, invalid: malformed or missing user identity)`,
      );
      return 1;
    }
    output.log(`env token: ${formatTokenPreview(envToken)} (source: environment)`);
    return 0;
  }

  const envOverridesProfile = Boolean(envToken && envToken !== profileToken);
  const effectiveToken = envOverridesProfile
    ? envToken
    : runtimeEnv.AUTH_TOKEN?.trim() || profileToken;
  const tokenSource = envOverridesProfile ? "environment" : "profile";

  if (envOverridesProfile && !isValidEnvAuthTokenFormat(envToken)) {
    if (jsonMode) {
      output.log(
        JSON.stringify(
          {
            loggedIn: false,
            profile: config?.currentProfile ?? null,
            profileServer,
            effectiveServer,
            serverSource,
            tokenSource: "environment",
            tokenValid: false,
            tokenPreview: formatTokenPreview(effectiveToken),
            error: "Environment auth token is malformed or missing user identity.",
          },
          null,
          2,
        ),
      );
      return 1;
    }
    output.log(`profile: ${config?.currentProfile ?? "default"}`);
    if (profileServer) {
      output.log(`profile server: ${profileServer}`);
    }
    output.log(`effective server: ${effectiveServer}`);
    output.log(`server source: ${serverSource}`);
    output.log(
      `token: ${formatTokenPreview(effectiveToken)} (source: environment, invalid: malformed or missing user identity)`,
    );
    output.log(
      `profile token: ${formatTokenPreview(profileToken)} (source: profile, overridden by environment)`,
    );
    return 1;
  }

  if (jsonMode) {
    output.log(JSON.stringify({
      loggedIn: true,
      profile: config?.currentProfile ?? null,
      profileServer,
      effectiveServer,
      serverSource,
      tokenSource,
      tokenPreview: formatTokenPreview(effectiveToken),
    }, null, 2));
    return 0;
  }

  output.log(`profile: ${config?.currentProfile ?? "default"}`);
  if (profileServer) {
    output.log(`profile server: ${profileServer}`);
  }
  output.log(`effective server: ${effectiveServer}`);
  output.log(`server source: ${serverSource}`);
  output.log(`token: ${formatTokenPreview(effectiveToken)} (source: ${tokenSource})`);
  if (envOverridesProfile) {
    output.log(`profile token: ${formatTokenPreview(profileToken)} (source: profile, overridden by environment)`);
  }
  return 0;
}

function resolveServerUrlFallback(profile: { serverUrl?: string } | null) {
  return profile?.serverUrl ?? DEFAULT_NOLO_SERVER_URL;
}

export function runLogoutCommand(
  deps: {
    configPath?: string;
    env?: NodeJS.ProcessEnv;
    output?: Pick<Console, "log">;
    args?: string[];
  } = {}
) {
  const output = deps.output ?? console;
  if (wantsHelp(deps.args ?? [])) {
    output.log(LOGOUT_HELP_TEXT);
    return 0;
  }

  const env = deps.env ?? process.env;
  const configPath = deps.configPath ?? getDefaultProfileConfigPath();
  if (!clearProfileAuthToken(configPath)) {
    output.log("Not logged in.");
    return 0;
  }
  output.log("Logged out.");
  if (resolveAuthTokenFromEnv(env)) {
    output.log(
      "Note: AUTH_TOKEN in the environment is unchanged and may still authenticate commands."
    );
  }
  return 0;
}
