/**
 * 稳定 prompt 缓存键。
 *
 * 为什么需要：托管上游是多副本共享池（RunInfra 的 429 会直说
 * "the shared hosted model is momentarily near its concurrency limit of 32"）。
 * 前缀缓存是节点本地的，请求被路由到另一个副本就整条 miss。实测本地近 14 天
 * glm-5-3-flash 的 token 记录：417 次整 miss（cached=0）发生在「同一次 saveTurn
 * 批次里兄弟轮次命中良好」的批中，浪费 5756 万 token —— 占该模型全部 miss token
 * 的 52%。轮内 system 稳定前缀按构造逐字节相同（buildMessages 在工具循环外只算
 * 一次），所以那些整 miss 不可能是我们的字节变了。
 *
 * `prompt_cache_key` 是 OpenAI 系网关的标准缓存路由提示。已实测 RunInfra 接受该
 * 字段（HTTP 200，且不破坏既有命中）；**是否真的改善亲和性尚未验证**，验证方法见
 * 本文件末尾注释。
 *
 * 键的取材必须只含**跨轮稳定**的部分：model + system 稳定前缀 + 工具定义。
 * 把增长中的历史算进去会让键每轮都变，等于没有键。
 */

const PROMPT_CACHE_KEY_ALLOWED_EXACT_HOSTS = new Set([
  "api.openai.com",
  "api.runinfra.ai",
]);

const PROMPT_CACHE_KEY_ALLOWED_SUFFIX_HOSTS = [
  "open-design.ai",
  "opencode.ai",
  "deepseek.com",
] as const;

const PROMPT_CACHE_KEY_ALLOWED_PROVIDERS = new Set([
  "openai",
  "deepseek",
  "runinfra",
  "opendesign",
  "opencode",
  "opencode-go",
]);

/**
 * 严格 HTTPS URL 主机名白名单校验：仅允许已知支持 `prompt_cache_key` 的
 * OpenAI 系直连与聚合网关端点，防止将未知字段发往严格自定义网关触发 400
 * 或向明文 HTTP / 仿冒域名泄漏稳定指纹。
 */
export function isPromptCacheKeyAllowedEndpoint(endpoint?: string): boolean {
  if (typeof endpoint !== "string" || !endpoint.trim()) return false;
  let parsed: URL;
  try {
    parsed = new URL(endpoint.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  if (PROMPT_CACHE_KEY_ALLOWED_EXACT_HOSTS.has(host)) return true;
  for (const suffix of PROMPT_CACHE_KEY_ALLOWED_SUFFIX_HOSTS) {
    if (host === suffix || host.endsWith(`.${suffix}`)) return true;
  }
  return false;
}

/**
 * 统一 `prompt_cache_key` 注入准入判定（单一真相源）：
 * 1. 若配置了 `customProviderUrl`，严格按自定义端点白名单判定，绝不因 provider 标签绕过；
 * 2. 若已解析出外部绝对 `endpoint`（非 `/` 开头的站内代理路径），严格按 `endpoint` 白名单判定，
 *    防止 `provider="openai"` 搭配第三方代理/严格网关时绕过白名单；
 * 3. 仅在无外部端点（如站内代理相对路径或未解析端点）时回退到已验证的 `provider` 白名单。
 */
export function shouldInjectPromptCacheKey(params: {
  provider?: string;
  customProviderUrl?: string;
  endpoint?: string;
}): boolean {
  const customUrl =
    typeof params.customProviderUrl === "string" ? params.customProviderUrl.trim() : "";
  if (customUrl) {
    return isPromptCacheKeyAllowedEndpoint(customUrl);
  }
  const endpoint =
    typeof params.endpoint === "string" ? params.endpoint.trim() : "";
  if (endpoint && (!endpoint.startsWith("/") || endpoint.startsWith("//"))) {
    return isPromptCacheKeyAllowedEndpoint(endpoint);
  }
  const provider =
    typeof params.provider === "string" ? params.provider.trim().toLowerCase() : "";
  return PROMPT_CACHE_KEY_ALLOWED_PROVIDERS.has(provider);
}

/**
 * 取 system/developer 消息里的稳定前缀部分。
 *
 * `stable_prefix_chars` 由 localLoop 的 buildMessages 写入，标记 system 消息里
 * 「session 作用域、逐轮不变」的那一段长度；没有该标记时整条 system 都算稳定。
 */
export function collectStablePromptPrefix(
  messages: unknown[],
  fallbackPrompt?: string,
): string {
  const systemTexts: string[] = [];
  if (fallbackPrompt?.trim()) systemTexts.push(fallbackPrompt.trim());
  for (const raw of messages) {
    if (!raw || typeof raw !== "object") continue;
    const message = raw as Record<string, unknown>;
    const role = String(message.role ?? "");
    if (role !== "system" && role !== "developer") continue;
    let rawText = "";
    if (typeof message.content === "string") {
      rawText = message.content;
    } else if (Array.isArray(message.content)) {
      rawText = message.content
        .map((part) =>
          part && typeof part === "object" && typeof (part as Record<string, unknown>).text === "string"
            ? String((part as Record<string, unknown>).text)
            : "",
        )
        .filter(Boolean)
        .join("\n");
    }
    if (rawText) {
      const hasBoundary =
        typeof message.stable_prefix_chars === "number" &&
        Number.isFinite(message.stable_prefix_chars) &&
        message.stable_prefix_chars >= 0;
      const text = hasBoundary
        ? rawText.slice(0, Math.floor(message.stable_prefix_chars as number))
        : rawText;
      if (text.trim()) systemTexts.push(text.trim());
    }
  }
  return systemTexts.join("\n\n");
}

function canonicalizeJsonValue(val: unknown, ancestors = new Set<object>()): unknown {
  if (val === null || typeof val !== "object") {
    if (typeof val === "function" || typeof val === "symbol") return undefined;
    if (typeof val === "bigint") return val.toString();
    return val;
  }
  if (ancestors.has(val)) {
    return "[Circular]";
  }
  ancestors.add(val);
  try {
    if (Array.isArray(val)) {
      return val.map((item) => canonicalizeJsonValue(item, ancestors));
    }
    const obj = val as Record<string, unknown>;
    const sortedKeys = Object.keys(obj).sort();
    const res: Record<string, unknown> = Object.create(null);
    for (const k of sortedKeys) {
      const v = canonicalizeJsonValue(obj[k], ancestors);
      if (v !== undefined) {
        res[k] = v;
      }
    }
    return res;
  } finally {
    ancestors.delete(val);
  }
}

/**
 * 规范化工具定义列表以生成稳定的缓存键片段：
 * - 兼容 Chat (`function.parameters`)、Responses (`parameters`)、Anthropic (`input_schema`) 三种函数工具形状；
 * - 保留非 function 工具（如 `web_search` / `tool_search` / `code_interpreter` 等）的完整规范化配置；
 * - 对工具数组顺序与 JSON Schema 对象键顺序完全不敏感，并忽略函数引用等非序列化字段。
 */
export function serializeToolsForCacheKey(tools: unknown): string {
  if (!Array.isArray(tools) || tools.length === 0) {
    return "";
  }
  const items: string[] = [];
  for (const tool of tools) {
    if (!tool || typeof tool !== "object") continue;
    const t = tool as Record<string, unknown>;
    const fn =
      typeof t.function === "object" && t.function !== null
        ? (t.function as Record<string, unknown>)
        : undefined;
    const toolType = typeof t.type === "string" ? t.type.trim() : "";
    if (toolType && toolType !== "function" && !fn) {
      items.push(JSON.stringify(canonicalizeJsonValue(t)));
      continue;
    }
    const name = fn?.name ?? t.name ?? (toolType || "");
    const description = fn?.description ?? t.description ?? "";
    const rawParams =
      fn?.parameters !== undefined
        ? fn.parameters
        : t.parameters !== undefined
          ? t.parameters
          : t.input_schema;
    const parameters =
      rawParams !== undefined ? canonicalizeJsonValue(rawParams) ?? null : null;

    items.push(
      JSON.stringify({
        description: typeof description === "string" ? description : String(description),
        name: typeof name === "string" ? name : String(name),
        parameters,
      }),
    );
  }
  if (items.length === 0) return "";
  items.sort();
  return items.join(";");
}

/** FNV-1a：与 contextCompiler 的前缀指纹同族，稳定且无依赖。 */
export function stablePromptCacheKey(parts: unknown[], namespace: string): string {
  const value = JSON.stringify(canonicalizeJsonValue(parts)) ?? "[]";
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${namespace}-${hash.toString(16).padStart(8, "0")}`;
}

// 上线后如何验收（不要凭感觉判断）：对同一模型比较改动前后的
//   「整 miss 且同批兄弟命中良好」次数 / 该模型总 miss token 占比。
// 数据源是本地 token 记录（token-<userId>-*，字段 input_tokens /
// cache_read_input_tokens / dialogId / timestamp）；同一次 saveTurn 批次
// 用「同 dialog 且 timestamp 相差 ≤50ms」聚类识别（timestamp 是落库时间，
// 不是调用时间，别拿它当调用间隔用）。基线：417 次 / 5756 万 token / 52%。
