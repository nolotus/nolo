import { isAgentCredentialShared } from "../shared/providerSecrets";
import { asOptionalTrimmedString } from "core/optionalString";
import { normalizeServerOrigin } from "core/serverOrigin";
import { asTrimmedLowercaseString } from "core/trimmedLowercaseString";
import { asTrimmedString } from "core/trimmedString";
import type { AgentRuntimeAgentConfig } from "./hostAdapter";
import { pickAgentRuntimeInferenceOptions } from "./agentConfigOptions";
import type { CredentialBroker } from "./credentialBroker";
import {
  isOpenAiResponsesModel,
  resolvePlatformResponsesEndpoint,
  resolvePlatformChatCompletionsEndpoint,
  resolvePlatformHostedCredentialProvider,
  resolvePlatformProxyChatGatewayEndpoint,
} from "./platformProviderEndpoints";
import { evaluatePlatformHostedClientVersionGate, buildClientVersionGateErrorDetail } from "../ai/llm/platformHostedClientVersionGate";
import { CLI_PROVIDER_VALUES } from "../ai/agent/cliProviders";
import { CLIENT_VERSION_TOO_OLD_CODE } from "core/clientVersionGate";

type EnvLike = Record<string, string | undefined>;

function resolvePlatformProviderEndpoint(agentConfig: AgentRuntimeAgentConfig) {
  const customProviderUrl = agentConfig.customProviderUrl?.trim();
  if (customProviderUrl) return resolveCustomProviderEndpoint(customProviderUrl);

  const provider = asTrimmedLowercaseString(
    agentConfig.provider ?? agentConfig.apiSource ?? "openai"
  );
  if (!provider) {
    throw new Error("Platform chat provider requires agentConfig.provider.");
  }
  if (isOpenAiResponsesModel({
    provider,
    model: agentConfig.model,
    endpointKey: (agentConfig as any).endpointKey,
  })) {
    // model 必须传下去：平台托管 Responses 模型（DeepSeek 系 / Cloudflare GPT 系）
    // 的端点由真值表按模型解析；漏传会让路由落到 DeepSeek 默认端点。
    return resolvePlatformResponsesEndpoint(provider, agentConfig.model) ?? "";
  }
  // ── proxy-only 逻辑网关（在 public chat 选择器之前判）────────────────────
  // 平台托管 Claude（wire = anthropic.messages）没有客户端可拨号的 chat 端点：
  // 真实 Messages URL 是账号作用域模板，账号只在服务端 runtime 解析。这里把该线
  // 映射成逻辑网关标记，客户端只借它判定线形状（OpenAI chat SSE，与服务端
  // Messages→chat adapter 对接），不会把它当 URL 发出去。
  const chatGateway = resolvePlatformProxyChatGatewayEndpoint(
    provider,
    agentConfig.model,
  );
  if (chatGateway) return chatGateway;
  const endpoint = resolvePlatformChatCompletionsEndpoint(
    provider,
    agentConfig.model,
  );
  if (!endpoint) {
    throw new Error(`Platform chat provider does not support provider "${provider}".`);
  }
  return endpoint;
}

export type AgentProviderMode = "cli" | "platform" | "custom";
export type ProviderExecutionTransport = "direct" | "proxy";
export type AgentRuntimeLocation = "server" | "bound-machine" | "local-host";

/**
 * Resolves an `apiKeyRef` (e.g. "chatgpt") into a fresh OAuth access token.
 * Injected by the caller so agent-runtime stays free of provider-specific OAuth
 * wiring (which lives in packages/cli/oauth).
 */
export type ApiKeyRefResolver = (
  ref: string,
  opts?: { force?: boolean },
) => Promise<string | null>;

/**
 * Load a secret from the local credential broker by explicit ref.
 * Prefer this for metered API keys stored under `$NOLO_HOME/credentials/keys/` (or `~/.nolo/credentials/keys/` when `NOLO_HOME` is unset).
 */
export async function resolveCredentialFromBroker(
  broker: CredentialBroker,
  ref: string,
): Promise<string | null> {
  const trimmed = asTrimmedString(ref);
  if (!trimmed) return null;
  try {
    if (!(await broker.has(trimmed))) return null;
    const secret = await broker.get(trimmed);
    return asOptionalTrimmedString(secret) ?? null;
  } catch {
    return null;
  }
}

/**
 * Build an ApiKeyRefResolver that reads from a CredentialBroker first.
 * Callers may compose with OAuth resolvers (try broker, then OAuth).
 */
export function createBrokerApiKeyRefResolver(broker: CredentialBroker): ApiKeyRefResolver {
  return (ref) => resolveCredentialFromBroker(broker, ref);
}

export type ProviderTransportDecision = {
  mode: AgentProviderMode;
  transport: ProviderExecutionTransport;
  reason:
    | "cli-provider"
    | "custom-provider"
    | "custom-server-proxy"
    | "platform-agent"
    | "forced-platform-env"
    | "forced-direct-env"
    | "direct-provider-env"
    | "platform-proxy-fallback";
};

type ProviderExecutionPlanBase = {
  mode: AgentProviderMode;
  transport: ProviderExecutionTransport;
  model: string;
  provider: string;
  requestOptions: Record<string, number | string>;
};

export type CliProviderExecutionPlan = ProviderExecutionPlanBase & {
  mode: "cli";
  transport: "direct";
  cliProvider: string;
};

export type DirectProviderExecutionPlan = ProviderExecutionPlanBase & {
  mode: "platform" | "custom";
  transport: "direct";
  endpoint: string;
  apiKey: string;
  apiKeyHeader?: string;
  /**
   * 实际上游 provider id（usage 白名单查询用），仅平台托管分流时设置。
   * 对外 provider 语义保持 "nolo"（计费归属 / 错误分类锚定平台），与 server
   * 侧 loopUpstream 的 primaryProvider vs primaryUsageProvider 是同一组概念。
   */
  usageProvider?: string;
};

export type ProxyProviderExecutionPlan = ProviderExecutionPlanBase & {
  mode: "platform" | "custom";
  transport: "proxy";
  endpoint: string;
  serverUrl: string;
  authToken: string;
  agentKey: string;
  apiSource?: string;
  apiKey?: string;
  credentialSynced?: true;
  apiKeyHeader?: string;
  /** 同 DirectProviderExecutionPlan.usageProvider。 */
  usageProvider?: string;
  /**
   * 本客户端自身版本（NOLO_CLI_VERSION）。透传给 platformChatProvider，
   * 作为 x-nolo-client-version 头发给 server 的版本闸门。
   */
  clientVersion?: string;
};

export type ProviderExecutionPlan =
  | CliProviderExecutionPlan
  | DirectProviderExecutionPlan
  | ProxyProviderExecutionPlan;

export function trimTrailingSlash(value: string) {
  return normalizeServerOrigin(value);
}

export function resolveChatCompletionsEndpoint(value: string) {
  const trimmed = trimTrailingSlash(value);
  return trimmed.endsWith("/chat/completions")
    ? trimmed
    : `${trimmed}/chat/completions`;
}

export function resolveCustomProviderEndpoint(value: string) {
  const trimmed = trimTrailingSlash(value);
  if (!trimmed) return "";
  if (/\/responses$/i.test(trimmed) || /\/chat\/completions$/i.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed}/chat/completions`;
}

export function resolveOpenAiCompatibleBaseUrl(env: EnvLike) {
  return env.NOLO_LOCAL_OPENAI_BASE_URL || env.OPENAI_BASE_URL || "https://api.openai.com/v1";
}

export function resolveOpenAiCompatibleApiKey(env: EnvLike) {
  return env.OPENAI_API_KEY || env.NOLO_LOCAL_OPENAI_API_KEY || "";
}

export function resolvePlatformServerUrl(env: EnvLike) {
  return trimTrailingSlash(env.NOLO_SERVER || env.BASE_URL || "https://nolo.chat");
}

/**
 * 本客户端自身版本（客户端版本闸门用）。
 *
 * 单一来源：CLI 入口 packages/cli/index.ts 把 packages/cli/package.json 的
 * version 写进 NOLO_CLI_VERSION。desktop 打包时同样注入这个变量即可复用整套
 * 闸门，无需再加一个平行的 env 名。
 *
 * 返回 undefined = 本进程不知道自己的版本（如脚本/测试直接调 runtime）。
 * 此时既不发版本头、本地 self-check 也放行 —— fail-open 一致。
 */
export function resolveClientVersion(env: EnvLike): string | undefined {
  return asOptionalTrimmedString(env.NOLO_CLI_VERSION);
}

export function resolvePlatformAuthToken(env: EnvLike) {
  // Single source of truth for "which env vars count as a valid server-proxy
  // bearer". A machine key (NOLO_MACHINE_API_KEY) is a valid bearer for the
  // builtin title/summary LLM even though it is not a JWT, so it counts here.
  // CLI-side resolveRuntimeAuthToken delegates to this — do not duplicate the
  // token list anywhere else.
  return (
    env.AUTH_TOKEN ||
    env.AUTH ||
    env.NOLO_MACHINE_API_KEY ||
    env.BENCHMARK_AUTH_TOKEN ||
    ""
  );
}

export function canUsePlatformChatProvider(env: EnvLike) {
  return Boolean(resolvePlatformAuthToken(env));
}

export function hasDirectOpenAiCompatibleProvider(env: EnvLike) {
  return Boolean(
    env.NOLO_LOCAL_OPENAI_API_KEY ||
      env.OPENAI_API_KEY ||
      env.NOLO_LOCAL_OPENAI_BASE_URL ||
      env.OPENAI_BASE_URL ||
      env.OLLAMA_BASE_URL
  );
}

export function resolveAgentProviderMode(
  agentConfig: Pick<
    AgentRuntimeAgentConfig,
    "apiSource" | "cliProvider" | "provider" | "customProviderUrl"
  > & { key?: string },
): AgentProviderMode {
  // cliProvider 白名单防御：机器派发 payload 的 cliProvider 是服务端
  // `cliProvider ?? provider` 兜底产物。平台 agent（provider="nolo"）会带出
  // cliProvider:"nolo"，若不设防会被判成 CLI 模式，平台代理通道被跳过、
  // 直连通道又拒绝 cli 模式，整条链失败。非白名单名不作数。
  const cliProviderName = asTrimmedLowercaseString(agentConfig.cliProvider);
  const hasRealCliProvider =
    Boolean(cliProviderName && (CLI_PROVIDER_VALUES as readonly string[]).includes(cliProviderName)) ||
    asTrimmedLowercaseString(agentConfig.provider) === "cli";
  if (agentConfig.apiSource === "cli" || (hasRealCliProvider && agentConfig.apiSource !== "platform")) {
    return "cli";
  }
  if (agentConfig.apiSource === "custom" || agentConfig.customProviderUrl) {
    return "custom";
  }
  return "platform";
}

export function resolveAgentRuntimeLocation(args: {
  agentConfig: AgentRuntimeAgentConfig;
  runtimeKind: "local" | "desktop" | "server";
}): AgentRuntimeLocation {
  const runtimeBinding = args.agentConfig.runtimeBinding;
  const machineId = asTrimmedString(runtimeBinding?.machineId);
  if (machineId) return "bound-machine";
  if (args.runtimeKind === "server") return "server";
  return "local-host";
}

export function resolveProviderTransportDecision(args: {
  agentConfig: AgentRuntimeAgentConfig;
  env: EnvLike;
  runtimeLocation: AgentRuntimeLocation;
}): ProviderTransportDecision {
  const mode = resolveAgentProviderMode(args.agentConfig);
  if (mode === "cli") {
    return { mode, transport: "direct", reason: "cli-provider" };
  }
  if (mode === "custom") {
    if (args.runtimeLocation === "server" && args.agentConfig.useServerProxy === true) {
      return { mode, transport: "proxy", reason: "custom-server-proxy" };
    }
    return { mode, transport: "direct", reason: "custom-provider" };
  }
  if (args.agentConfig.apiSource === "platform" || args.agentConfig.useServerProxy === true) {
    return { mode, transport: "proxy", reason: "platform-agent" };
  }
  if (args.env.NOLO_LOCAL_LLM === "platform") {
    return { mode, transport: "proxy", reason: "forced-platform-env" };
  }
  if (args.env.NOLO_LOCAL_LLM === "direct") {
    return { mode, transport: "direct", reason: "forced-direct-env" };
  }
  if (hasDirectOpenAiCompatibleProvider(args.env)) {
    return { mode, transport: "direct", reason: "direct-provider-env" };
  }
  if (canUsePlatformChatProvider(args.env)) {
    return { mode, transport: "proxy", reason: "platform-proxy-fallback" };
  }
  return { mode, transport: "direct", reason: "direct-provider-env" };
}

function isXiaomiMimoEndpoint(endpoint: string): boolean {
  try {
    const host = new URL(endpoint.trim()).hostname.toLowerCase();
    return host === "xiaomimimo.com" || host.endsWith(".xiaomimimo.com");
  } catch {
    return false;
  }
}

export function resolveProviderAuthHeaderName(args: {
  endpoint: string;
  apiKeyHeader?: string;
}) {
  const explicitHeader = args.apiKeyHeader?.trim();
  if (explicitHeader) return explicitHeader;
  if (isXiaomiMimoEndpoint(args.endpoint)) return "api-key";
  return "Authorization";
}

const OPENCODE_GO_ENDPOINT_RE = /^https?:\/\/opencode\.ai\/(?:zen|inference)\/go\//i;
export const OPENCODE_SESSION_HEADER = "x-opencode-session";
export const OPENCODE_USER_AGENT = "nolo-agent/1.0";
// Last-resort stable id (per process) when the caller has no dialog/agent id.
// Never derived from the apiKey.
const PROCESS_FALLBACK_SESSION_ID = `nolo-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;

export function isOpenCodeGoEndpoint(endpoint: string | undefined | null): boolean {
  return typeof endpoint === "string" && OPENCODE_GO_ENDPOINT_RE.test(endpoint.trim());
}

/**
 * OpenCode Go requires a stable `x-opencode-session` header (400 MissingSessionID
 * otherwise) and a non-generic User-Agent. Returns {} for every other endpoint.
 * `sessionId` should be the most stable conversation id (dialogId, else agent key).
 */
export function buildProviderSessionHeaders(args: {
  endpoint: string;
  sessionId?: string | null;
}): Record<string, string> {
  if (!isOpenCodeGoEndpoint(args.endpoint)) return {};
  return {
    [OPENCODE_SESSION_HEADER]: args.sessionId?.trim() || PROCESS_FALLBACK_SESSION_ID,
    "User-Agent": OPENCODE_USER_AGENT,
  };
}

export function buildProviderAuthHeaders(args: {
  endpoint: string;
  apiKey: string;
  apiKeyHeader?: string;
  /** Stable conversation id; only used by endpoints that require it (OpenCode Go). */
  sessionId?: string | null;
}): Record<string, string> {
  const sessionHeaders = buildProviderSessionHeaders(args);
  if (!args.apiKey) return sessionHeaders;
  const headerName = resolveProviderAuthHeaderName(args);
  return {
    ...sessionHeaders,
    ...(headerName.toLowerCase() === "authorization"
      ? { Authorization: `Bearer ${args.apiKey}` }
      : { [headerName]: args.apiKey }),
  };
}

export async function buildProviderExecutionPlan(args: {
  agentConfig: AgentRuntimeAgentConfig;
  env: EnvLike;
  runtimeKind: "local" | "desktop" | "server";
  apiKeyRefResolver?: ApiKeyRefResolver;
  /** Local-first OS credential broker (API keys). Prefer over raw agent.apiKey. */
  credentialBroker?: CredentialBroker;
  /** Server sync fallback; only invoked when credentialSynced is true and broker misses. */
  syncFetcher?: (credentialRef: string) => Promise<string | null>;
}): Promise<ProviderExecutionPlan> {
  const { agentConfig, env } = args;
  const mode = resolveAgentProviderMode(agentConfig);
  const runtimeLocation = resolveAgentRuntimeLocation({
    agentConfig,
    runtimeKind: args.runtimeKind,
  });
  const transportDecision = resolveProviderTransportDecision({
    agentConfig,
    env,
    runtimeLocation,
  });
  const model = agentConfig.model || "gpt-4.1-mini";
  const requestOptions = pickAgentRuntimeInferenceOptions(agentConfig);

  if (mode === "cli") {
    return {
      mode,
      transport: "direct",
      cliProvider: agentConfig.cliProvider || agentConfig.provider || "codex",
      model,
      provider: agentConfig.provider || "cli",
      requestOptions,
    };
  }

  if (mode === "custom") {
    const endpoint = resolveCustomProviderEndpoint(agentConfig.customProviderUrl || resolveOpenAiCompatibleBaseUrl(env));
    let apiKey = "";
    const credentialRef = agentConfig.credentialRef?.trim();
    const apiKeyRef = agentConfig.apiKeyRef?.trim();

    // Prefer local broker (migrated API keys) before raw record fields / OAuth resolver.
    if (args.credentialBroker) {
      const brokerRefs = [credentialRef, ...(!credentialRef || !apiKeyRef?.startsWith("provider-key:") ? [apiKeyRef] : [])].filter(
        (ref): ref is string => Boolean(ref),
      );
      for (const ref of brokerRefs) {
        const fromBroker = await resolveCredentialFromBroker(args.credentialBroker, ref);
        if (fromBroker) {
          apiKey = fromBroker;
          break;
        }
      }
    }

    // broker miss → server sync fallback (only when opted in)
    if (!apiKey && isAgentCredentialShared(agentConfig) && args.syncFetcher && credentialRef) {
      let synced: string | null = null;
      try {
        synced = await args.syncFetcher(credentialRef);
      } catch {
        // Local execution must survive a transient server deployment; a
        // missing synced copy is handled by the normal local credential hint.
      }
      const trimmed = asTrimmedString(synced);
      if (trimmed) {
        try { await args.credentialBroker?.put(credentialRef, trimmed); } catch {}
        apiKey = trimmed;
      }
    }

    // Legacy provider-only records may resolve the account copy only with explicit
    // sharing consent. Never substitute it for a missing explicit per-Agent ref.
    if (!apiKey && isAgentCredentialShared(agentConfig) && !credentialRef &&
      apiKeyRef?.startsWith("provider-key:") && args.syncFetcher) {
      try {
        const shared = await args.syncFetcher(apiKeyRef);
        const trimmed = asTrimmedString(shared);
        if (trimmed) {
          try { await args.credentialBroker?.put(apiKeyRef, trimmed); } catch {}
          apiKey = trimmed;
        }
      } catch {
        // Best-effort: a missing provider key falls through to the hint below.
      }
    }

    if (!apiKey && apiKeyRef && args.apiKeyRefResolver) {
      const resolved = apiKeyRef.startsWith("provider-key:") ? null : await args.apiKeyRefResolver(apiKeyRef);
      if (resolved) {
        apiKey = resolved;
      } else if (!agentConfig.apiKey?.trim() && !agentConfig.apiKeyFromAgentKey?.trim()) {
        const isApiKeyRef = /^(api-key|provider-key):/.test(apiKeyRef);
        const hint = isApiKeyRef
          ? (isAgentCredentialShared(agentConfig)
            ? `Local credential for "${apiKeyRef}" not found. It is synced to your account — run this agent once on a device that has the key, or re-enter it in agent settings.`
            : `Local credential for "${apiKeyRef}" not found. Re-enter the API key in agent settings, or enable cross-device sync.`)
          : `OAuth credential for "${apiKeyRef}" not found locally. Run \`nolo auth ${apiKeyRef}\` (and \`--sync-to-server\` for server-side agent runs).`;
        throw new Error(hint);
      }
    }

    if (!apiKey) {
      apiKey =
        asOptionalTrimmedString(agentConfig.apiKey) ??
        asOptionalTrimmedString(agentConfig.apiKeyFromAgentKey) ??
        "";
    }

    const apiKeyHeader = resolveProviderAuthHeaderName({
      endpoint,
      apiKeyHeader: agentConfig.apiKeyHeader,
    });
    if (transportDecision.transport === "proxy") {
      return {
        mode,
        transport: "proxy",
        model,
        provider: agentConfig.provider || "custom",
        endpoint,
        requestOptions,
        serverUrl: resolvePlatformServerUrl(env),
        authToken: resolvePlatformAuthToken(env),
        agentKey: agentConfig.key,
        ...(agentConfig.apiSource ? { apiSource: agentConfig.apiSource } : {}),
        ...(apiKey ? { apiKey } : {}),
        ...(isAgentCredentialShared(agentConfig) ? { credentialSynced: true as const } : {}),
        ...(apiKeyHeader ? { apiKeyHeader } : {}),
      };
    }
    return {
      mode,
      transport: "direct",
      model,
      provider: agentConfig.provider || "custom",
      endpoint,
      requestOptions,
      apiKey,
      ...(apiKeyHeader ? { apiKeyHeader } : {}),
    };
  }

  const provider = agentConfig.provider || agentConfig.apiSource || "openai";
  // ── 客户端版本闸门：本地 runtime self-check ─────────────────────────────
  // 解析平台托管路由的同一处，比对「自身版本」与「表里的 minClientVersion」。
  // 低于要求就在这里抛错——**不发起任何上游调用，也不发出 proxy 请求**，
  // 一分钱都不烧。这是对旧客户端最实际的保护：server 侧闸门拦不住不发版本头
  // 的客户端，而带了这段 self-check 的客户端在本地就把自己拦下了。
  //
  // 只管平台托管（provider=nolo 家族）；custom / 自带 key / OAuth 订阅在上面
  // 的 mode==="custom" 分支就已经 return，走不到这里。
  const localClientVersion = resolveClientVersion(env);
  const clientVersionGate = evaluatePlatformHostedClientVersionGate({
    provider,
    model,
    clientVersion: localClientVersion,
    isCustomApi:
      agentConfig.apiSource === "custom" ||
      Boolean(agentConfig.customProviderUrl?.trim()),
    hasExplicitCredential:
      Boolean(agentConfig.apiKey?.trim()) ||
      Boolean(agentConfig.apiKeyRef?.trim()),
  });
  if (clientVersionGate.blocked) {
    // 结构化 detail 与 server 侧 ClientVersionTooOldError 对齐（同一份
    // buildClientVersionGateErrorDetail）：CLI describeLocalRunFailure 据此渲染
    // 可操作的升级提示，而不是只有一句裸 message。message 文案不变（已验收）。
    const gateError = new Error(clientVersionGate.message) as Error & {
      code: typeof CLIENT_VERSION_TOO_OLD_CODE;
      detail: Record<string, unknown>;
    };
    gateError.code = CLIENT_VERSION_TOO_OLD_CODE;
    gateError.detail = buildClientVersionGateErrorDetail(clientVersionGate);
    throw gateError;
  }
  // 平台托管分流出的真实上游 id（baseten / runinfra / google…），
  // 供 usage 白名单查询使用；对外 provider 语义仍是 "nolo"。custom 模式不设置
  // （用户自带 provider 的行为不变）。
  const platformUsageProvider = resolvePlatformHostedCredentialProvider(provider, model);
  const endpoint = transportDecision.transport === "proxy"
    ? resolvePlatformProviderEndpoint(agentConfig)
    : resolveChatCompletionsEndpoint(resolveOpenAiCompatibleBaseUrl(env));
  if (transportDecision.transport === "proxy") {
    return {
      mode,
      transport: "proxy",
      model,
      provider,
      endpoint,
      requestOptions,
      serverUrl: resolvePlatformServerUrl(env),
      authToken: resolvePlatformAuthToken(env),
      agentKey: agentConfig.key,
      ...(localClientVersion ? { clientVersion: localClientVersion } : {}),
      ...(agentConfig.apiSource ? { apiSource: agentConfig.apiSource } : {}),
      ...(platformUsageProvider ? { usageProvider: platformUsageProvider } : {}),
      // Platform agents use the server-managed provider credential. Never
      // forward a raw credential from a stale/local agent record through the
      // platform proxy; credentials are resolved by the platform server.
    };
  }
  // Platform direct: prefer brokered credentialRef (migrated keys) before env.
  let apiKey = "";
  const credentialRef = agentConfig.credentialRef?.trim();
  if (args.credentialBroker && credentialRef) {
    const fromBroker = await resolveCredentialFromBroker(args.credentialBroker, credentialRef);
    if (fromBroker) {
      apiKey = fromBroker;
    }
  }
  // broker miss → server sync fallback (only when opted in)
  if (!apiKey && isAgentCredentialShared(agentConfig) && args.syncFetcher && credentialRef) {
    let synced: string | null = null;
    try {
      synced = await args.syncFetcher(credentialRef);
    } catch {
      // Local execution must survive a transient server deployment; a
      // missing synced copy is handled by the normal local credential hint.
    }
    const trimmed = asTrimmedString(synced);
    if (trimmed) {
      try { await args.credentialBroker?.put(credentialRef, trimmed); } catch {}
      apiKey = trimmed;
    }
  }
  if (!apiKey) {
    apiKey = resolveOpenAiCompatibleApiKey(env);
  }

  return {
    mode,
    transport: "direct",
    model,
    provider: agentConfig.provider || "openai-compatible",
    endpoint,
    requestOptions,
    apiKey,
    ...(platformUsageProvider ? { usageProvider: platformUsageProvider } : {}),
  };
}
