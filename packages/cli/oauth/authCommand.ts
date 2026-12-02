import {
  generateCloudflareEmailRoutingToken,
  runCloudflareOAuthLogin,
} from "./flows/cloudflare";
import { runXaiOAuthDeviceCode, runXaiOAuthLogin } from "./flows/xai";
import { runCursorOAuthLogin } from "./flows/cursor";
import { runDevinOAuthLogin } from "./flows/devin";

import { toErrorMessage } from "core/errorMessage";
import type { CliRuntimeContext } from "../cliCommandTypes";
import { defaultOpenBrowser } from "../authCommands";
import type { OAuthFlowDeps, OAuthProvider, OAuthRefreshFn } from "./types";
import type {
  OAuthCredential,
  OAuthTokenStore,
} from "../../agent-runtime/oauthTokenStore";
import type { CredentialMigrationOptions } from "../../agent-runtime/credentialLocationMigration";
import { createOAuthTokenStore } from "./token-store";
import { parseUserIdFromAuthToken } from "../cliEnvHelpers";
import {
  runOpenAiCodexBrowserPkce,
  runOpenAiCodexDeviceCode,
} from "./flows/openai-codex";
import {
  loadProfileConfig,
  buildEnvFromProfile,
  getProfileOAuthSync,
  saveProfileOAuthSync,
} from "../client/profileConfig";
import { parseFlagWithOptionalValue, upsertEnvVariable } from "./envFile";
import { resolveFreshAccessToken } from "../../agent-runtime/oauthTokenStore";

import {
  resolveServerSyncConfig,
  type ServerSyncConfig,
} from "./serverSyncConfig";
import { t } from "../tui/i18n";

// 保持既有导入方（含测试）不破：这两个符号原来就由本模块导出。
export { resolveServerSyncConfig };
export type { ServerSyncConfig };

export type AuthProviderCommandDeps = OAuthFlowDeps & {
  noBrowserByDefault?: boolean;
  /**
   * Optional store; production defaults to createOAuthTokenStore() with legacy
   * credential migration enabled explicitly (same composition as the local
   * runtime adapter). Tests usually inject an in-memory store (fail-closed).
   */
  tokenStore?: OAuthTokenStore;
  /**
   * Migration options forwarded to the default production token store.
   * Tests inject { mode: "test", legacyHomeDir } to keep legacy paths off the
   * real home directory. Omitting it keeps the production default
   * ({ enableLegacyMigration: true }); tests never rely on ambient env.
   */
  credentialMigration?: CredentialMigrationOptions;
  /**
   * Optional override for --sync-to-server resolution.
   * Tests inject this instead of mock.module("../client/profileConfig"),
   * which poisons Bun's shared module registry across files.
   */
  resolveServerSyncConfig?: () => ServerSyncConfig | null;
  /**
   * Optional hooks for reading and writing OAuth sync preferences.
   * Injected for testing to avoid touching profile config on disk.
   */
  getOAuthSyncPreference?: (provider: OAuthProvider) => boolean | undefined;
  setOAuthSyncPreference?: (provider: OAuthProvider, sync: boolean) => void;
  /**
   * Optional hook for prompting user whether to sync credentials.
   * Resolves to true (sync) or false (don't sync).
   */
  promptOAuthSync?: (question: string) => Promise<boolean>;
  /**
   * Optional hook or value to determine whether standard input/output is a TTY.
   */
  isTTY?: boolean | (() => boolean);
};

const SYNC_HELP_LINE = `  --sync-to-server     After local save, push the credential to your nolo server and remember this choice.
  --no-sync-to-server  Skip server sync and remember this choice (keeps credentials local only).
  --sync-only          Push $NOLO_HOME/credentials/<provider>.json (or ~/.nolo/credentials when NOLO_HOME is unset) to the server without re-login.`;

const CHATGPT_HELP_TEXT = `Authorize nolo-cli to call the OpenAI Codex / ChatGPT Plus API on your behalf.

This authorizes model API access only. It does NOT log you into the Nolo platform.
To manage agents, docs, spaces, and other Nolo resources, run "nolo login" first.

Usage:
  nolo auth chatgpt [--browser] [--no-browser] [--sync-to-server] [--help]

Options:
  --browser         Use the local browser PKCE flow instead of the device-code flow.
  --no-browser      Print the authorization URL only (device-code flow).
${SYNC_HELP_LINE}
  --help, -h        Show this help and exit.

The default flow is device-code, which works headless: open the printed URL on any
machine with a browser where you are already logged into ChatGPT. After approval, the
access and refresh tokens are stored in $NOLO_HOME/credentials/chatgpt.json (or ~/.nolo/credentials/chatgpt.json when NOLO_HOME is unset).

Agents can reference the stored token by setting apiKeyRef: "chatgpt" with
apiSource: "custom" and provider: "openai".
`;

const XAI_HELP_TEXT = `Authorize nolo-cli to call the xAI Grok API via your SuperGrok subscription.

This authorizes model API access only. It does NOT log you into the Nolo platform.
To manage agents, docs, spaces, and other Nolo resources, run "nolo login" first.

Usage:
  nolo auth xai [--browser] [--device-code] [--no-browser] [--sync-to-server] [--help]

Default (interactive desktop): OIDC PKCE loopback on 127.0.0.1:56121.
Headless / SSH / Docker: use --device-code or --no-browser (RFC 8628 device
authorization; no localhost callback). After approval, tokens are stored in
$NOLO_HOME/credentials/xai.json (or ~/.nolo/credentials/xai.json when NOLO_HOME is unset).

The OAuth client_id is the same fixed value used by NousResearch/hermes-agent
(MIT), oh-my-pi, and OpenClaw; xAI does not publish a public client registration flow.

Options:
  --browser         Use the browser PKCE loopback flow (default for xAI).
  --device-code     Use RFC 8628 device authorization (headless-friendly).
  --no-browser      Same as --device-code for xAI (no loopback listener).
${SYNC_HELP_LINE}
  --help, -h        Show this help and exit.

Agents can reference the stored token by setting apiKeyRef: "xai" with
apiSource: "custom" and provider: "xai".
`;

const CURSOR_HELP_TEXT = `Authorize nolo-cli to call Cursor models via your Cursor Pro subscription.

This authorizes model API access only. It does NOT log you into the Nolo
platform. To manage agents, docs, spaces, and other Nolo resources, run
"nolo login" first.

Usage: nolo auth cursor [--no-browser] [--sync-to-server] [--help]

The flow opens https://cursor.com/loginDeepControl in your browser and polls
https://api2.cursor.sh/auth/poll until you approve. There is no loopback
callback — this is a poll-based device flow, so it works in headless / SSH /
Docker environments too.

After approval, tokens are stored in $NOLO_HOME/credentials/cursor.json (or ~/.nolo/credentials/cursor.json when NOLO_HOME is unset).
Agents can reference the stored token with apiKeyRef: "cursor".

Options:
  --no-browser      Print the authorization URL without opening a browser.
${SYNC_HELP_LINE}
  --help, -h        Show this help and exit.
`;

const DEVIN_HELP_TEXT = `Authorize nolo-cli to call Devin models (including free SWE-2) via your Devin Pro subscription.

This authorizes model API access only. It does NOT log you into the Nolo
platform. To manage agents, docs, spaces, and other Nolo resources, run
"nolo login" first.

Usage: nolo auth devin [--no-browser] [--sync-to-server] [--help]

The flow automatically checks for existing local Devin CLI credentials
(~/.local/share/devin/credentials.toml). If not found, it opens the Devin
login page in your browser and prompts for the session token or redirect URL.

After approval, tokens are stored in $NOLO_HOME/credentials/devin.json (or ~/.nolo/credentials/devin.json when NOLO_HOME is unset).
Agents can reference the stored token with apiKeyRef: "devin".

Options:
  --no-browser      Print the authorization URL without opening a browser.
${SYNC_HELP_LINE}
  --help, -h        Show this help and exit.
`;

const CLOUDFLARE_HELP_TEXT = `Authorize nolo-cli to manage Cloudflare resources on your behalf.

This authorizes Cloudflare API access only. It does NOT log you into the Nolo platform.
To manage agents, docs, spaces, and other Nolo resources, run "nolo login" first.

Usage:
  nolo auth cloudflare [--client-id <id>] [--scope <scopes>] [--generate-token] [--zone-name <domain>] [--token-name <label>] [--browser] [--no-browser] [--sync-to-server] [--help]

Opens a browser to https://dash.cloudflare.com (OAuth 2.0 PKCE loopback on
127.0.0.1:56122). After approval, the OAuth access token is stored locally in
$NOLO_HOME/credentials/cloudflare.json (or ~/.nolo/credentials/cloudflare.json when NOLO_HOME is unset).

To use this flow you must first create a Cloudflare OAuth client in the
Cloudflare Dashboard (Manage Account > OAuth clients) and obtain a client_id.
You can also create the client via the Cloudflare API:
  POST /accounts/{account_id}/oauth_clients

Set the client ID via the environment variable:
  CLOUDFLARE_OAUTH_CLIENT_ID

Override requested scopes via:
  CLOUDFLARE_OAUTH_SCOPE

Default scopes: account:read zone:read zone:edit user:read user:edit

With --generate-token, the command will also use the OAuth access token to
programmatically create a long-lived Cloudflare API token scoped to the
specified zone with the Email Routing Edit permission.

Options:
  --client-id <id>     Use this OAuth client ID for this run.
  --scope <scopes>     Space-separated scopes (overrides env var for this run).
  --generate-token     Also create a Zone:Email Routing:Edit API token.
  --zone-name <domain> Zone domain for token generation (default: nolo.chat).
  --token-name <label> Name for the generated API token.
  --write-to-env [path] Append or update CLOUDFLARE_EMAIL_ROUTING_API_TOKEN in the env file (default: .env).
  --browser            Use the browser PKCE flow (default for cloudflare).
  --no-browser         Print the authorization URL only.
${SYNC_HELP_LINE}
  --help, -h           Show this help and exit.
`;

const HELP_BY_PROVIDER: Record<OAuthProvider, string> = {
  chatgpt: CHATGPT_HELP_TEXT,
  xai: XAI_HELP_TEXT,
  cloudflare: CLOUDFLARE_HELP_TEXT,
  cursor: CURSOR_HELP_TEXT,
  devin: DEVIN_HELP_TEXT,
};

function isOAuthProvider(value: string): value is OAuthProvider {
  return (
    value === "chatgpt" ||
    value === "xai" ||
    value === "cloudflare" ||
    value === "cursor" ||
    value === "devin"
  );
}

// ── Server sync ───────────────────────────────────────────────────────────────

/**
 * 同步成功后把本地那份改成「服务端托管」：
 * - 删掉本地 refreshToken —— 服务端是唯一刷新者。本地再刷新会把服务端那条
 *   上游授权作废（2026-10-01 用户确认：一处刷新另一处就失效）。
 * - 记下 origin/userId 标记，之后本地过期时只向这台服务器取 access token。
 * 只改本地文件，不重新上传；失败时保留原状（宁可本地还能用，也不要写坏）。
 */
function markCredentialServerManaged(
  provider: OAuthProvider,
  credential: OAuthCredential,
  syncConfig: ServerSyncConfig,
  deps: AuthProviderCommandDeps,
): boolean {
  const output = deps.output ?? console;
  const userId = parseUserIdFromAuthToken(syncConfig.authToken) || "local-user";
  try {
    const { refreshToken: _dropped, ...rest } = credential;
    const tokenStore = deps.tokenStore
      ?? createOAuthTokenStore(
        undefined,
        deps.credentialMigration ?? { enableLegacyMigration: true },
      );
    tokenStore.write(provider, {
      ...rest,
      obtainedAt: credential.obtainedAt ?? Date.now(),
      serverManaged: {
        origin: syncConfig.serverOrigin,
        userId,
        syncedAt: Date.now(),
      },
    });
    output.log(
      t("auth.localRefreshTokenDropped", provider, syncConfig.serverOrigin),
    );
    return true;
  } catch (err) {
    output.log(
      t("auth.localStateUpdateFailed", toErrorMessage(err)),
    );
    return false;
  }
}

export async function syncCredentialToServer(
  provider: OAuthProvider,
  credential: OAuthCredential,
  deps: AuthProviderCommandDeps = {}
): Promise<"ok" | "sync_failed" | "mark_failed"> {
  const output = deps.output ?? console;
  const fetchImpl = deps.fetchImpl ?? fetch;

  const syncConfig = (deps.resolveServerSyncConfig ?? resolveServerSyncConfig)();
  if (!syncConfig) {
    output.log(
      t("auth.syncMissingConfig")
    );
    return "sync_failed";
  }

  const { serverOrigin, authToken } = syncConfig;
  const url = `${serverOrigin}/api/oauth/${provider}/sync`;

  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({
        accessToken: credential.accessToken,
        refreshToken: credential.refreshToken,
        expiresAt: credential.expiresAt,
        scope: credential.scope,
        idToken: credential.idToken,
        accountId: credential.accountId,
        email: credential.metadata?.email,
        metadata: credential.metadata,
      }),
    });

    if (res.ok) {
      const marked = markCredentialServerManaged(provider, credential, syncConfig, deps);
      if (marked) {
        output.log(t("auth.syncedTo", serverOrigin));
        output.log(t("auth.syncDoneWebUsable"));
        return "ok";
      }
      return "mark_failed";
    } else {
      let errorDetail = "";
      try {
        const body = (await res.json()) as { error?: string };
        errorDetail = body?.error || "";
      } catch {
        // ignore
      }
      output.log(
        t("auth.syncFailed", `${res.status}${errorDetail ? `: ${errorDetail}` : ""}`)
      );
      return "sync_failed";
    }
  } catch (err: any) {
    output.log(
      t("auth.syncFailed", err?.message ?? "network error")
    );
    return "sync_failed";
  }
}

// ── Main command ──────────────────────────────────────────────────────────────

export async function runAuthProviderCommand(
  provider: OAuthProvider,
  args: string[],
  _ctx?: CliRuntimeContext,
  deps: AuthProviderCommandDeps = {}
): Promise<number> {
  const output = deps.output ?? console;
  const error = deps.error ?? console;
  // Production: default store composes legacy credential migration explicitly
  // (same policy as localRuntimeAdapter / apiKeyRefResolver). --sync-only with
  // NOLO_HOME set must still see a legacy ~/.nolo credential and migrate it.
  // Canonical location stays env/home-dir resolved (homeDir=undefined);
  // tests isolate via credentialMigration.legacyHomeDir + their own NOLO_HOME.
  const tokenStore = deps.tokenStore
    ?? createOAuthTokenStore(
      undefined,
      deps.credentialMigration ?? { enableLegacyMigration: true },
    );

  if (args.includes("--help") || args.includes("-h")) {
    output.log(HELP_BY_PROVIDER[provider]);
    return 0;
  }

  const useBrowser = args.includes("--browser");
  const noBrowser = args.includes("--no-browser") || deps.noBrowserByDefault;
  const syncOnly = args.includes("--sync-only");
  const verify = args.includes("--verify");
  const generateToken = args.includes("--generate-token");
  const writeToEnvRaw = parseFlagWithOptionalValue(args, "--write-to-env");
  const writeToEnvPath =
    typeof writeToEnvRaw === "string"
      ? writeToEnvRaw
      : writeToEnvRaw === true
        ? ".env"
        : undefined;
  const openBrowser = noBrowser ? undefined : (deps.openBrowser ?? defaultOpenBrowser);

  if (syncOnly) {
    const credential = tokenStore.read(provider);
    if (!credential) {
      error.error(
        t("auth.noLocalCredential", provider)
      );
      return 1;
    }
    if (credential.serverManaged) {
      error.error(
        t(
          "auth.credentialServerManaged",
          provider,
          credential.serverManaged.origin,
        )
      );
      return 1;
    }
    const synced = await syncCredentialToServer(provider, credential, deps);
    return synced === "ok" ? 0 : 1;
  }

  const flowDeps: OAuthFlowDeps = {
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.readLine ? { readLine: deps.readLine } : {}),
    ...(noBrowser ? { manualCode: true } : {}),
    openBrowser,
    output,
    error,
  };

  // Extract cloudflare-specific flags from the raw args and pass them into the
  // flow via the deps object. We do not remove them from args here because the
  // auth command does not need to forward them elsewhere.
  const clientIdFlag = args.find((arg, index) => arg === "--client-id" && index + 1 < args.length)
    ? args[args.indexOf("--client-id") + 1]
    : undefined;
  const scopeFlag = args.find((arg, index) => arg === "--scope" && index + 1 < args.length)
    ? args[args.indexOf("--scope") + 1]
    : undefined;
  const zoneNameFlag = args.find((arg, index) => arg === "--zone-name" && index + 1 < args.length)
    ? args[args.indexOf("--zone-name") + 1]
    : undefined;
  const tokenNameFlag = args.find((arg, index) => arg === "--token-name" && index + 1 < args.length)
    ? args[args.indexOf("--token-name") + 1]
    : undefined;

  try {
    let credential;
    if (provider === "chatgpt") {
      credential = useBrowser
        ? await runOpenAiCodexBrowserPkce(flowDeps)
        : await runOpenAiCodexDeviceCode(flowDeps);
    } else if (provider === "xai") {
      // Interactive desktop keeps loopback PKCE. Headless / explicit device-code
      // uses RFC 8628 (no 127.0.0.1 callback). --browser forces loopback.
      const useDeviceCode =
        !useBrowser && (args.includes("--device-code") || noBrowser);
      credential = useDeviceCode
        ? await runXaiOAuthDeviceCode(flowDeps)
        : await runXaiOAuthLogin(flowDeps);
    } else if (provider === "cursor") {
      credential = await runCursorOAuthLogin(flowDeps);
    } else if (provider === "devin") {
      credential = await runDevinOAuthLogin(flowDeps);
    } else if (provider === "cloudflare") {
      credential = await runCloudflareOAuthLogin({
        ...flowDeps,
        ...(clientIdFlag ? { clientId: clientIdFlag } : {}),
        ...(scopeFlag ? { scope: scopeFlag } : {}),
      });

      if (generateToken) {
        const zoneName = zoneNameFlag ?? process.env.CLOUDFLARE_ZONE_NAME ?? "nolo.chat";
        const tokenName = tokenNameFlag ?? `nolo-email-routing-${zoneName}`;
        const { token, zoneId } = await generateCloudflareEmailRoutingToken({
          accessToken: credential.accessToken,
          zoneName,
          tokenName,
          fetchImpl: deps.fetchImpl ?? fetch,
        });
        output.log(
          t(
            "auth.cloudflareTokenGenerated",
            zoneName,
            zoneId,
            token,
          )
        );

        if (writeToEnvPath) {
          upsertEnvVariable(
            writeToEnvPath,
            "CLOUDFLARE_EMAIL_ROUTING_API_TOKEN",
            token
          );
          output.log(
            t("auth.envUpdated", writeToEnvPath)
          );
        }
      }
    } else {
      // provider 已由 isOAuthProvider 收窄，这里只是让 `credential` 的类型收敛。
      throw new Error(`Unsupported OAuth provider: ${provider}`);
    }
    tokenStore.write(provider, credential);
    const accountLabel =
      (credential.metadata?.email as string | undefined) ??
      credential.accountId ??
      "";
    output.log(
      t(
        "auth.authorizationSaved",
        provider,
        accountLabel ? t("auth.authorizationSavedForAccount", accountLabel) : "",
      )
    );

    const hasExplicitNoSync = args.includes("--no-sync-to-server");
    const hasExplicitSync = args.includes("--sync-to-server");
    const envAutoSync = process.env.NOLO_OAUTH_AUTO_SYNC;

    const getOAuthSync =
      deps.getOAuthSyncPreference ?? ((p: OAuthProvider) => getProfileOAuthSync(p));
    const setOAuthSync =
      deps.setOAuthSyncPreference ??
      ((p: OAuthProvider, s: boolean) => {
        saveProfileOAuthSync(p, s);
      });

    let shouldSync = false;

    if (hasExplicitNoSync || envAutoSync === "0") {
      if (hasExplicitNoSync) {
        setOAuthSync(provider, false);
      }
      shouldSync = false;
    } else if (hasExplicitSync || envAutoSync === "1") {
      if (hasExplicitSync) {
        setOAuthSync(provider, true);
      }
      shouldSync = true;
    } else {
      const remembered = getOAuthSync(provider);
      if (remembered !== undefined) {
        shouldSync = remembered;
      } else {
        const syncConfig = (
          deps.resolveServerSyncConfig ?? resolveServerSyncConfig
        )();
        if (!syncConfig) {
          shouldSync = false;
          output.log(
            t("auth.noServerConfigured", provider)
          );
        } else {
          const isTTY =
            typeof deps.isTTY === "function"
              ? deps.isTTY()
              : (deps.isTTY ?? Boolean(process.stdin.isTTY && process.stdout.isTTY));

          if (isTTY) {
            const question = t(
              "auth.syncPrompt",
              syncConfig.serverOrigin,
              provider,
            );
            let answer: boolean;
            if (deps.promptOAuthSync) {
              answer = await deps.promptOAuthSync(question);
            } else if (deps.readLine) {
              const raw = await deps.readLine(question);
              const trimmed = raw.trim().toLowerCase();
              answer = trimmed === "" || trimmed === "y" || trimmed === "yes";
            } else {
              const readline = await import("node:readline");
              const rl = readline.createInterface({
                input: process.stdin,
                output: process.stdout,
              });
              const raw = await new Promise<string>((resolve) => {
                rl.question(question, (ans) => {
                  rl.close();
                  resolve(ans);
                });
              });
              const trimmed = raw.trim().toLowerCase();
              answer = trimmed === "" || trimmed === "y" || trimmed === "yes";
            }

            setOAuthSync(provider, answer);
            shouldSync = answer;
          } else {
            shouldSync = false;
            output.log(
              t("auth.notSyncedToServer", provider)
            );
          }
        }
      }
    }

    if (shouldSync) {
      const syncResult = await syncCredentialToServer(provider, credential, deps);
      if (syncResult === "mark_failed") {
        error.error(t("auth.markFailed"));
        return 1;
      }
    }

    return 0;
  } catch (err) {
    error.error(
      t("auth.commandFailed", provider, toErrorMessage(err))
    );
    return 1;
  }
}

export async function runAuthChatgptCommand(
  args: string[],
  ctx?: CliRuntimeContext,
  deps?: AuthProviderCommandDeps
): Promise<number> {
  return runAuthProviderCommand("chatgpt", args, ctx, deps);
}

export async function runAuthXaiCommand(
  args: string[],
  ctx?: CliRuntimeContext,
  deps?: AuthProviderCommandDeps
): Promise<number> {
  return runAuthProviderCommand("xai", args, ctx, deps);
}

export async function runAuthCloudflareCommand(
  args: string[],
  ctx?: CliRuntimeContext,
  deps?: AuthProviderCommandDeps
): Promise<number> {
  return runAuthProviderCommand("cloudflare", args, ctx, deps);
}

export async function runAuthCursorCommand(
  args: string[],
  ctx?: CliRuntimeContext,
  deps?: AuthProviderCommandDeps
): Promise<number> {
  return runAuthProviderCommand("cursor", args, ctx, deps);
}

export async function runAuthDevinCommand(
  args: string[],
  ctx?: CliRuntimeContext,
  deps?: AuthProviderCommandDeps
): Promise<number> {
  return runAuthProviderCommand("devin", args, ctx, deps);
}
