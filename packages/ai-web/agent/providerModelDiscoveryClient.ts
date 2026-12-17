// packages/ai-web/agent/providerModelDiscoveryClient.ts
//
// 客户端封装：调用服务端 POST /api/agents/providers/discover-models。
// 失败语义：任何异常/非 200/409 都返回 null（调用方保持静态 modelOptions 渲染）。
// key 只出现在请求体里；响应不携带 key（服务端契约保证）。

export type DiscoveredModelOption = {
  id: string;
  label: string;
  recommended?: boolean;
  hasVision?: boolean;
};

export type ProviderDiscoveryClientResult = {
  source: "live" | "static";
  models: DiscoveredModelOption[];
  observedAt?: number;
  truncated?: boolean;
  fallbackReason?: string;
};

export const DISCOVERABLE_PRESET_IDS: ReadonlySet<string> = new Set([
  "devin-oauth",
  "deepseek-api",
  "zai-coding-plan",
  "bigmodel-coding-plan",
  "openai-api",
  "xai-api",
  "qwen-api",
  "kimi-api",
  "minimax-api",
  "lithosai-api",
  "opendesign",
]);

/** 客户端白名单（API endpoint presets + OAuth 通道；双端各自维护，契约由测试锁定）。 */
export function isDiscoverablePreset(presetId: string | null | undefined): boolean {
  return !!presetId && DISCOVERABLE_PRESET_IDS.has(presetId);
}

/** OAuth discovery 使用服务端已保存的凭证，绝不发送表单 key。 */
export function isOAuthDiscoveryPreset(presetId: string): boolean {
  return presetId === "devin-oauth";
}

export type FetchDiscoveredModelsArgs = {
  serverOrigin: string;
  token: string;
  presetId: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
};

/**
 * 合并静态 modelOptions 与服务端 live 发现结果（纯函数，可单测）：
 * - 静态目录优先保序（用户熟悉的默认项在前），live 新模型按上游顺序追加在尾部；
 * - 同 id 时 live 条目覆盖静态（label/能力位以 live 为准）；
 * - recommended 只保留一个（defaultModel 优先），避免 UI 出现多个「（推荐）」。
 * discovery 为 null/static/空 → 原样返回静态选项（失败回退语义）。
 */
export type ModelOption = {
  id: string;
  label: string;
  recommended?: boolean;
  hasVision?: boolean;
};

export function mergeModelOptionsWithDiscovery(
  staticOptions: ReadonlyArray<ModelOption>,
  discovery: {
    source: "live" | "static";
    models: ModelOption[];
  } | null,
): ModelOption[] {
  if (!discovery || discovery.source !== "live" || discovery.models.length === 0) return [...staticOptions];
  const liveById = new Map<string, ModelOption>();
  for (const raw of discovery.models) {
    const id = raw.id.trim();
    if (!id) continue;
    liveById.set(id, { ...raw, id, label: raw.label.trim() || id });
  }
  const merged: ModelOption[] = [];
  const seen = new Set<string>();
  for (const m of staticOptions) {
    const id = m.id.trim();
    const live = liveById.get(id);
    seen.add(id);
    if (!live) {
      merged.push({ ...m });
    } else {
      merged.push({
        ...m,
        ...live,
        ...(live.hasVision === undefined && m.hasVision !== undefined ? { hasVision: m.hasVision } : {}),
        ...(live.recommended === undefined && m.recommended !== undefined ? { recommended: m.recommended } : {}),
      });
    }
  }
  for (const [id, live] of liveById) {
    if (seen.has(id)) continue;
    seen.add(id);
    merged.push({ ...live });
  }
  const recommendedId = merged.find((m) => m.recommended)?.id ?? merged[0]?.id;
  return merged.map((m) =>
    m.id === recommendedId ? { ...m, recommended: true } : { ...m, recommended: undefined },
  );
}

export async function fetchDiscoveredModels(
  args: FetchDiscoveredModelsArgs,
): Promise<ProviderDiscoveryClientResult | null> {
  const presetId = typeof args.presetId === "string" ? args.presetId.trim() : "";
  if (!isDiscoverablePreset(presetId)) return null;
  const token = typeof args.token === "string" ? args.token.trim() : "";
  if (!token) return null;
  const base = (args.serverOrigin ?? "").trim().replace(/\/+$/, "");
  if (!base) return null;

  if (args.signal?.aborted) return null;

  const fetchImpl = args.fetchImpl ?? fetch;
  try {
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    args.signal?.addEventListener("abort", onExternalAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), 20_000);
    let body: Record<string, unknown>;
    try {
      const res = await fetchImpl(`${base}/api/agents/providers/discover-models`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ presetId }),
        signal: controller.signal,
      });
      if (!res.ok) return null;
      body = (await res.json()) as Record<string, unknown>;
    } finally {
      clearTimeout(timer);
      args.signal?.removeEventListener("abort", onExternalAbort);
    }
    if (body.ok !== true) return null;
    const models = Array.isArray(body.models)
      ? body.models.flatMap((raw): DiscoveredModelOption[] => {
          if (!raw || typeof raw !== "object") return [];
          const item = raw as Record<string, unknown>;
          if (typeof item.id !== "string" || !item.id.trim() || typeof item.label !== "string") return [];
          const id = item.id.trim();
          const label = item.label.trim() || id;
          const model: DiscoveredModelOption = { id, label };
          if (typeof item.recommended === "boolean") model.recommended = item.recommended;
          if (typeof item.hasVision === "boolean") model.hasVision = item.hasVision;
          return [model];
        })
      : [];
    if (models.length === 0 && body.source !== "static") return null;
    return {
      source: body.source === "live" ? "live" : "static",
      models,
      ...(body.source === "live" && typeof body.observedAt === "number" && Number.isFinite(body.observedAt)
        ? { observedAt: body.observedAt }
        : {}),
      ...(body.truncated === true ? { truncated: true } : {}),
      ...(typeof body.fallbackReason === "string"
        ? { fallbackReason: body.fallbackReason }
        : {}),
    };
  } catch {
    return null;
  }
}
