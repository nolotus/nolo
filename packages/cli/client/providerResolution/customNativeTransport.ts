import { resolveNativeToolDiscoveryProtocol } from "../../../agent-runtime/toolDiscovery";
/**
 * transport 分支：custom provider 的三条 **native wire**，合并成一个壳。
 *
 * 三条 wire 的差异只有「打哪个 URL / 组哪个 body」，判别与准备逐字相同，因此此前
 * 三个各 40–50 行的同构文件（`geminiNativeCustomTransport.ts` /
 * `openAiResponsesCustomTransport.ts` / `anthropicMessagesCustomTransport.ts`）
 * 合并为本文件，按目录声明的 `nativeProtocol` 分派：
 * - `gemini`             → `POST {base}/models/{model}:streamGenerateContent?alt=sse`
 * - `openai-responses`   → `POST {base}/responses`
 * - `anthropic-messages` → `POST {base}/messages`
 *
 * 本文件只做**判别与准备**：`customProviderUrl` + 模型目录 `nativeProtocol` 的
 * gate、`resolveCliOpenAiProviderConfig` 取端点/凭据、工具包解析、
 * `provider.selected` 诊断。执行壳（fetch、SSE 聚合、结果构造、失败记账、
 * `provider.request.*` 诊断）在 `agent-runtime/customNativeProvider.ts`，与桌面本地
 * runtime 共用同一份实现（桌面是直连，不吃服务端翻译，必须在本地执行壳里支持）；
 * 「按 wire 选 builder」的 switch 也在那里，本文件把判出来的 wire 原样传进去即可。
 *
 * 各 wire 的历史注意点（实现都在共享执行器里，此处只留指路）：
 * - OpenCode Go 网关按模型分协议：声明 `provider.npm = "@ai-sdk/openai"` 的模型
 *   （gpt-6-luna / gpt-5.6-luna / grok-4.6 / grok-4.7 / muse-spark-*）不接受
 *   chat/completions（400 ModelProtocolUnsupported），只吃 responses wire；
 *   responses 流的终局判据比 gemini 严（缺 `response.completed` 的截断流不算成功），
 *   由 `readResponsesSseCompletion` 统一处理，不要自写事件状态机。
 * - gemini wire 的 `thoughtSignature` quirks 在 `geminiNativeShared.ts`。
 *
 * 零行为变更：三条通道此前的 gate 语义（`customProviderUrl` 必填 → wire 必须
 * 匹配 → key 为空则 `return null` 交给后续通道）、`provider.selected` 的字段与
 * `transport` 标签、以及执行壳入参逐字保持。回归网是三条通道各自的既有测试文件
 * （`geminiNativeCustomTransport.test.ts` / `openAiResponsesCustomTransport.test.ts`
 * / `anthropicMessagesCustomTransport.test.ts`，按新导出名指向本文件）。
 */
import { findModelConfig } from "../../../ai/llm/providers";
import { detectDeclaredCustomNativeWire } from "agent-runtime/customNativeWire";
import { usesNativeToolDiscovery } from "../../../agent-runtime/openAiCompatibleProvider";
import {
  createCustomNativeProvider,
  TRANSPORT_LABEL,
} from "../../../agent-runtime/customNativeProvider";
import { resolveCliOpenAiProviderConfig } from "../localProviderResolver";
import { logLocalRuntimeDiagnostic } from "../localRuntimeDiagnostics";
import { resolveProviderOpenAiToolBundle } from "../localRuntimeTools";
import { resolveDirectOpenAiCompatibleTransport } from "./directOpenAiCompatibleTransport";
import type { ProviderResolver } from "./providerResolutionContext";

/**
 * 三条 native wire 的统一闸门与分派。
 *
 * `nativeProtocol` 的类型（`ai/llm/types.ts`：`"gemini" | "openai-responses" |
 * "anthropic-messages"`）与执行器的 `CustomNativeWire` 是同一组字符串，所以
 * 「判 wire」与「分派」是同一次读取：`wire` 既是闸门条件，也是交给
 * `createCustomNativeProvider` 的分派键（它在内部 switch 到对应 builder）。
 * 目录里没有 `nativeProtocol`（或不在三种之内）的模型让出，由后续通道接手。
 */
export const resolveCustomNativeTransport: ProviderResolver = async (ctx) => {
  const { agentConfig, deps, apiKeyRefResolver, credentialBroker, syncFetcher, fetchImpl, recordLocalAvailability, buildProviderOpenAiTools, additionalToolNames } = ctx;
  if (!agentConfig.customProviderUrl) return null;
  // 目录的 `nativeProtocol` 是最具体的判据（同一网关按模型分协议）；目录没声明时，
  // 退回「端点自身声明的 wire」（`…/responses`、`…/messages`）。没有这一层回退，
  // 同一个配置会「服务端代理走 responses、本地走 chat/completions」，用户看到的就是
  // 「网页能用、CLI/TUI 404」——而端点后缀本来就是 `customProviderUrl` 的既有语义
  // （`agentCallPlan#resolveCustomUpstreamWire` 规则 2 一直这么判）。
  // 端点后缀回退**只认 `openai-responses`**：服务端代理的规则 2 也只对 `/responses`
  // 做无目录回退（`agentCallPlan#resolveCustomUpstreamWire`），`/messages` 必须靠目录
  // 声明。若本地比服务端宽，就会制造「本地走 messages 协议、网页走 chat.completions」
  // 的镜像分裂，还会误伤以 `/messages` 结尾的 OpenAI 兼容反代。
  const declaredWire = detectDeclaredCustomNativeWire(agentConfig.customProviderUrl);
  const wire =
    findModelConfig(agentConfig.provider ?? "", agentConfig.model ?? "")?.nativeProtocol ??
    (declaredWire === "openai-responses" ? declaredWire : null) ??
    (resolveNativeToolDiscoveryProtocol({
      provider: "anthropic", model: agentConfig.model ?? "", endpoint: agentConfig.customProviderUrl,
      apiFormat: "anthropic-messages", optInFlag: deps.env.NOLO_NATIVE_TOOL_DISCOVERY === "1",
    }) === "anthropic-hosted" ? "anthropic-messages" : null);
  if (!wire) return null;
  const config = await resolveCliOpenAiProviderConfig({ agentConfig, env: deps.env, apiKeyRefResolver, credentialBroker, syncFetcher });
  if (!config.apiKey) return null;
  const responsesConfig = { ...config, wire: "responses" as const };
  if (wire === "openai-responses" && usesNativeToolDiscovery(responsesConfig)) {
    return resolveDirectOpenAiCompatibleTransport(ctx, responsesConfig);
  }
  const { requestedToolNames, tools } = resolveProviderOpenAiToolBundle(agentConfig, deps.env, buildProviderOpenAiTools, additionalToolNames);
  logLocalRuntimeDiagnostic("provider.selected", { agentKey: agentConfig.key, transport: TRANSPORT_LABEL[wire], provider: config.provider, model: config.model, hasApiKey: true, apiKeyHeader: agentConfig.apiKeyHeader ?? null });
  return createCustomNativeProvider({
    wire,
    toolDiscoveryEnv: deps.env,
    model: config.model,
    // 契约端点（chat/completions 形状）；native 路径由共享执行器按 wire 拼。
    endpoint: config.endpoint,
    apiKey: config.apiKey,
    // **原始配置值**，不是 `config.apiKeyHeader`（后者是 resolveProviderAuthHeaderName
    // 的解析结果，缺省恒为 "Authorization"，会把 gemini/anthropic 的 wire 默认凭据头
    // 悄悄换掉）。空/未设置 = 用该 wire 的默认头；非法值由执行器显式抛错。
    apiKeyHeader: agentConfig.apiKeyHeader,
    agentConfig,
    tools,
    fetchImpl,
    requestedToolNames,
    serverUrl: ctx.serverUrl,
    authToken: ctx.authToken,
    log: logLocalRuntimeDiagnostic,
    recordAvailability: recordLocalAvailability,
  });
};
