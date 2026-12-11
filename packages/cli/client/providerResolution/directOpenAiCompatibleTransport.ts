import { resolveDynamicToolsForMessages } from "../../../agent-runtime/dynamicToolDiscovery";
import { hasDeferrableResponsesTools } from "../../../integrations/openai/responsesToolDiscovery";
import {
  describeOpenAiCompatibleRequestBudget,
  usesNativeToolDiscovery,
  type OpenAiCompatibleProviderConfig,
} from "../../../agent-runtime/openAiCompatibleProvider";
/**
 * transport 分支：直连 OpenAI-compatible endpoint —— 所有分支都未命中时的兜底通道
 *
 * 由 localRuntimeAdapter 原先 940 行的 resolveProviderBase 拆出，逻辑逐字保留。
 * 未命中本通道返回 null，交给 resolveLocalProvider 链上的下一条。
 */
import { inlineImageUrlsForCustomProvider } from "../../../ai/chat/inlineImageUrlsForCustomProvider";
import { executeOpenAiCompatibleChatCompletion } from "../../agentRuntimeLocal";
import { resolveCliOpenAiProviderConfig } from "../localProviderResolver";
import { logLocalRuntimeDiagnostic, summarizeOpenAiToolNames } from "../localRuntimeDiagnostics";
import { fetchWithTransientRetry } from "../localRuntimeFetchRetry";
import { resolveProviderOpenAiToolBundle } from "../localRuntimeTools";
import { resolveLocalToolPolicy } from "../../../agent-runtime/localToolPolicy";
import { asOptionalTrimmedString } from "core/optionalString";
import { summarizeEndpoint } from "core/summarizeEndpoint";
import type { AgentRuntimeProvider } from "../../../agent-runtime/hostAdapter";
import type { ProviderResolutionContext } from "./providerResolutionContext";

export const resolveDirectOpenAiCompatibleTransport = async (
  ctx: ProviderResolutionContext,
  resolvedConfig?: OpenAiCompatibleProviderConfig,
): Promise<AgentRuntimeProvider> => {
  const { agentConfig, deps, fetchImpl, loopbackRequest, additionalToolNames, buildProviderOpenAiTools, recordLocalAvailability, apiKeyRefResolver, credentialBroker, syncFetcher, serverUrl } = ctx;

  const providerConfig = resolvedConfig ?? await resolveCliOpenAiProviderConfig({
    agentConfig,
    env: deps.env,
    apiKeyRefResolver,
    credentialBroker,
    syncFetcher,
  });
  // OAuth provider 的 access token 可能短于一次工具循环的时长。
  // 把 token 解析下沉到每次请求，而不是固化在 providerConfig 里。
  // 非 OAuth ref（broker 的 api-key:*）resolver 会返回 null，回落到已解析的 key。
  const oauthApiKeyRef = asOptionalTrimmedString(agentConfig.apiKeyRef);
  // 不要 catch：resolver 只在「凭证存在、已过期、且刷不动」时抛错，此时旧 token
  // 必定也是死的，吞掉异常只会把「Run `nolo auth <provider>`」这句可执行的指引
  // 降级成一句无信息量的 HTTP 401。非 OAuth ref 走的是 return null，不是抛错。
  const resolveRequestApiKey = oauthApiKeyRef
    ? (opts: { force: boolean }) =>
        apiKeyRefResolver(oauthApiKeyRef, { force: opts.force })
    : undefined;
  logLocalRuntimeDiagnostic("provider.selected", {
    agentKey: agentConfig.key,
    transport: "direct-openai-compatible",
    apiSource: agentConfig.apiSource ?? null,
    provider: providerConfig.provider,
    model: providerConfig.model,
    endpoint: summarizeEndpoint(providerConfig.endpoint) ?? null,
    hasApiKey: Boolean(providerConfig.apiKey),
    apiKeyHeader: providerConfig.apiKeyHeader ?? null,
    useServerProxy: agentConfig.useServerProxy ?? null,
    customProviderEndpoint:
      summarizeEndpoint(agentConfig.customProviderUrl) ?? null,
  });
  const { requestedToolNames, tools } = resolveProviderOpenAiToolBundle(
    agentConfig,
    deps.env,
    buildProviderOpenAiTools,
    additionalToolNames,
  );
  ctx.onExposedToolsResolved?.(tools);
  const nativeDiscoveryRoute = usesNativeToolDiscovery(providerConfig);
  const nativeDiscovery = nativeDiscoveryRoute && hasDeferrableResponsesTools(tools);
  const policyToolNames = summarizeOpenAiToolNames(tools);
  const getRequestTools = (messages?: readonly unknown[]) => {
    const base = nativeDiscovery
      ? tools.filter((tool) => {
          const [toolName] = summarizeOpenAiToolNames([tool]);
          return toolName && resolveLocalToolPolicy({ env: deps.env, agentToolNames: policyToolNames, toolName }).allowed;
        })
      : tools;
    if (!nativeDiscovery && ctx.loadedColdTools) {
      return resolveDynamicToolsForMessages(base, messages, ctx.loadedColdTools) as typeof tools;
    }
    return base;
  };
  return {
    transport: "direct-openai-compatible",
    model: providerConfig.model,
    ...(nativeDiscovery ? { retainToolDiscoveryHistory: true as const } : {}),
    requestBudget: describeOpenAiCompatibleRequestBudget({ providerConfig, tools: !nativeDiscovery && ctx.loadedColdTools ? resolveDynamicToolsForMessages(tools, undefined, new Set()) as typeof tools : tools }),
    complete: async (messages, options) => {
      const stream = Boolean(options?.onTextDelta);
      const requestTools = getRequestTools(messages);
      const discoveryEnabled = nativeDiscovery && hasDeferrableResponsesTools(requestTools);
      const mcpDiscoveryTools = discoveryEnabled && ctx.loadMcpDiscoveryTools &&
        summarizeOpenAiToolNames(requestTools).includes("callMcpTool")
        ? await ctx.loadMcpDiscoveryTools({ dialogId: options?.dialogId, signal: options?.signal }).catch(() => [])
        : undefined;
      const inlinedMessages = (
        await inlineImageUrlsForCustomProvider(
          { messages },
          {
            shouldInline: true,
            serverUrl,
            request: fetchImpl,
            signal: options?.signal,
          },
        ) as { messages: typeof messages }
      ).messages;
      logLocalRuntimeDiagnostic("provider.request.start", {
        agentKey: agentConfig.key,
        transport: "direct-openai-compatible",
        requestUrl: summarizeEndpoint(providerConfig.endpoint) ?? null,
        model: providerConfig.model,
        messageCount: messages.length,
        toolCount: requestTools.length,
        requestedToolNames,
        openAiToolNames: summarizeOpenAiToolNames(requestTools),
        stream,
        ...(providerConfig.enableToolDiscovery ? { toolDiscovery: discoveryEnabled ? providerConfig.openAiSearchMode ?? "client" : "static" } : {}),
      });
      const result = await executeOpenAiCompatibleChatCompletion({
        providerConfig: {
          ...providerConfig,
          // Merge BEFORE wire conversion (Responses / provider quirks), without
          // changing the resolved provider shared with subsequent chat calls.
          requestOptions: {
            ...providerConfig.requestOptions,
            ...(options?.max_tokens !== undefined ? { max_tokens: options.max_tokens } : {}),
            ...(options?.reasoning_effort ? { reasoning_effort: options.reasoning_effort } : {}),
          },
        },
        messages: inlinedMessages,
        tools: requestTools,
        mcpDiscoveryTools,
        fetchImpl: (url: string | URL | Request, init?: RequestInit) =>
          fetchWithTransientRetry(fetchImpl, url, init, {
            sleep: deps.sleep,
            loopbackRequest,
            ...(options?.noRetries || nativeDiscovery ? { maxAttempts: 1, coreDrainingMaxAttempts: 1 } : {}),
          }),
        stream,
        sessionId:
          asOptionalTrimmedString(options?.dialogId) ??
          asOptionalTrimmedString(agentConfig.key),
        onTextDelta: options?.onTextDelta,
        onReasoningDelta: options?.onReasoningDelta,
        signal: options?.signal,
        ...(options?.noRetries ? { noRetries: true as const } : {}),
        outboundDiagnostics: options?.requestId
          ? { callId: options.requestId }
          : undefined,
        onHttpResult: ({ status, body }) =>
          recordLocalAvailability(status, body),
        ...(resolveRequestApiKey ? { resolveApiKey: resolveRequestApiKey } : {}),
      });
      logLocalRuntimeDiagnostic("provider.request.result", {
        agentKey: agentConfig.key,
        transport: "direct-openai-compatible",
        ok: true,
        stream,
        contentChars: result.content.length,
        toolCallCount: result.tool_calls?.length ?? 0,
      });
      return result;
    },
  };
};
