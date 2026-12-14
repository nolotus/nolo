import { resolveAgentCallPlan } from "../../agent-runtime/agentCallPlan";
import { resolveCatalogImageSupport, withLiveImageSupport, type AgentCapabilityConfig } from "../../ai/llm/agentCapabilities";
/** 发现接口返回的单条模型条目（只取本适配器用到的两个字段）。 */
export type LiveDiscoveredModel = {
  supportsImages?: boolean;
  disabled?: boolean;
};

type Config = AgentCapabilityConfig & {
  key?: string;
  userId?: unknown;
  ownerUserId?: unknown;
  rawRecord?: Record<string, unknown>;
};

/** Adapter-local, lazy and single-flight. No discovery or token read before ownership/route checks. */
export function createLiveImageSupportResolver(
  userId: string,
  discover: () => Promise<Record<string, LiveDiscoveredModel>>,
  timeoutMs = 5_000,
) {
  let discovery: Promise<Record<string, LiveDiscoveredModel>> | undefined;
  return async <T extends Config>(config: T): Promise<T> => {
    if (resolveCatalogImageSupport(config) !== undefined) return config;
    const plan = resolveAgentCallPlan({ ...config, key: config.key ?? "" } as Parameters<typeof resolveAgentCallPlan>[0]);
    // 只对引用型 OAuth 路由生效：发现结果按凭证所属账号给出，其它路由没有可查的账号。
    if (plan.authMethod.kind !== "oauth") return config;
    const raw = config.rawRecord ?? config;
    const owner = typeof raw.userId === "string" && raw.userId.trim()
      ? raw.userId.trim() : typeof raw.ownerUserId === "string" ? raw.ownerUserId.trim() : undefined;
    if (!userId || owner !== userId) return withLiveImageSupport(config, false);
    discovery ??= new Promise<Record<string, LiveDiscoveredModel>>((resolve) => {
      const timer = setTimeout(() => resolve({}), timeoutMs);
      timer.unref?.();
      Promise.resolve()
        .then(discover)
        .then(
          (result) => resolve(result && typeof result === "object" ? result : {}),
          () => resolve({}),
        )
        .finally(() => clearTimeout(timer));
    });
    const models = await discovery;
    const model = config.model?.trim() ?? "";
    const entry = Object.hasOwn(models, model) ? models[model] : undefined;
    return withLiveImageSupport(config, entry?.supportsImages === true && entry.disabled !== true);
  };
}
