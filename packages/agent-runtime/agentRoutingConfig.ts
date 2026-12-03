/**
 * Agent 路由字段的通用口径（与任何具体 OAuth provider 无关）。
 *
 * 这两个函数此前住在 `antigravityOAuth.ts` 里，但语义是**平台记录 vs 引用型记录**
 * 的通用判定：`declaresNoloPlatformSource` 判「这是平台来源记录」，
 * `effectiveAgentRoutingConfig` 据此剥掉陈旧的自定义/引用字段。它们被
 * `agentCallPlan`、`chatCallPlan`、`chatHandler`、`loop`、`loopUpstream`、
 * `loopHelpers`、`ai/llm/providers` 共用，所以单独放在这个零 provider 依赖的叶子模块。
 */

/** Only apply this precedence to a trusted record, not request-supplied routing fields. */
export function declaresNoloPlatformSource(
  config: { apiSource?: unknown; provider?: unknown } | null | undefined,
): boolean {
  return config?.apiSource === "platform" && config.provider === "nolo";
}

/** Build the effective routing config without changing the stored Agent. */
export function effectiveAgentRoutingConfig<T extends {
  apiSource?: unknown;
  provider?: unknown;
  customProviderUrl?: unknown;
  apiKey?: unknown;
  apiKeyFromAgentKey?: unknown;
  apiKeyRef?: unknown;
  credentialRef?: unknown;
  apiKeyHeader?: unknown;
  cliProvider?: unknown;
  useServerProxy?: unknown;
}>(config: T): T {
  if (!declaresNoloPlatformSource(config)) return config;
  const {
    customProviderUrl, apiKey, apiKeyFromAgentKey, apiKeyRef, credentialRef,
    apiKeyHeader, cliProvider, ...platformConfig
  } = config;
  // `useServerProxy` 不是「陈旧自定义字段」：它是请求走平台代理的开关。平台 key 由
  // 服务端持有，剥掉它会让 platform 计划退化成 direct 并把平台请求指向厂商端点
  // （authMethod 仍是 platform-key）。按声明保留，语义与 precedence 引入前一致。
  return platformConfig as T;
}
