/**
 * CLI-local dialog title generation via Nolo platform chat proxy or direct providers.
 *
 * Mirrors the web path (`updateDialogTitleAction` → `runLlm` with
 * `BUILTIN_TITLE_LLM_CONFIG`): calls either the platform chat proxy or direct
 * OpenAI-compatible local providers (e.g. Ollama/OpenAI).
 *
 * Degrades gracefully to fallback title on any error or missing auth/config.
 */

import { BUILTIN_DIALOG_LLM_CHAT_FALLBACK_MODEL, BUILTIN_TITLE_LLM_CONFIG } from "../chat/dialog/actions/builtinDialogLlm";
import { redactTextForAuxLlm } from "../chat/dialog/actions/redactForAuxLlm";
import { isInternalNoticeMessage } from "../ai/agent/dispatchIntent";
import { normalizeDialogTitle } from "../chat/dialog/dialogTitle";
import type { AgentRuntimeChatMessage } from "./types";

type EnvLike = Record<string, string | undefined>;

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export type GenerateLocalDialogTitleInput = {
  messages: AgentRuntimeChatMessage[];
  env: EnvLike;
  agentConfig?: any;
  /** Resolved platform chat provider config (from resolvePlatformChatProviderConfig). */
  resolveProviderConfig?: (args: {
    agentConfig: any;
    env: EnvLike;
  }) => Promise<any>;
  /** Optional fallback resolver for direct OpenAI-compatible local providers (e.g. Ollama/OpenAI). */
  resolveDirectProviderConfig?: (args: {
    agentConfig: any;
    env: EnvLike;
  }) => Promise<any>;
  /** Builds the { url, init } request pair for the platform chat proxy. */
  buildRequest?: (args: {
    providerConfig: any;
    messages: AgentRuntimeChatMessage[];
    stream?: boolean;
  }) => { url: string; init: RequestInit };
  /** Parses the non-streaming JSON response into { content, ... }. */
  parseResponse?: (args: { providerConfig: any; data: any }) => { content: string };
  fetchImpl: FetchLike;
  /** Existing title, used to keep the title stable across regeneration. */
  existingTitle?: string;
  /** Fallback title when LLM is unavailable or fails. */
  fallbackTitle: string;
  /** Abort timeout for the title LLM call (ms). */
  timeoutMs?: number;
};

export type GenerateLocalDialogTitleResult = {
  title: string;
  source: "llm" | "fallback";
};

/**
 * Generate a dialog title by calling platform chat proxy or direct LLM provider.
 * Returns a fallback title on any failure.
 */
export async function generateLocalDialogTitle(
  input: GenerateLocalDialogTitleInput,
): Promise<GenerateLocalDialogTitleResult> {
  const { env, messages, fallbackTitle } = input;
  const timeoutMs = input.timeoutMs ?? 15_000;

  // Context selection: 1-2 early user turns + 8-10 recent turns (excluding host internal notices)
  const normalized = messages
    .filter((m) => (m.role === "user" && !isInternalNoticeMessage(m)) || m.role === "assistant")
    .map((m, index) => ({
      id: (m as any).id || `msg-${index}`,
      role: m.role,
      content: typeof m.content === "string" ? m.content : extractText(m.content),
    }))
    .filter((m) => Boolean(m.content.trim()));

  if (normalized.length === 0) {
    return { title: fallbackTitle, source: "fallback" };
  }

  const earlyUserTurns = normalized.filter((m) => m.role === "user").slice(0, 2);
  const recentTurns = normalized.slice(-10);
  const seen = new Set<string>();
  const visibleMessages = [...earlyUserTurns, ...recentTurns]
    .filter((m) => {
      if (seen.has(m.id)) return false;
      seen.add(m.id);
      return true;
    })
    .map((m) => {
      const content = redactTextForAuxLlm(m.content, 500);
      return { role: m.role, content };
    });

  // Trim from the second message, never from the leading user request: shifting
  // from the front evicted the (short) original intent first, letting a long
  // assistant/tool-list reply dominate the title. The first turn stays pinned
  // whenever it is a user turn.
  const pinnedPrefix = visibleMessages[0]?.role === "user" ? 1 : 0;
  while (
    visibleMessages.length > pinnedPrefix + 1 &&
    transcriptLength(visibleMessages) > 4000
  ) {
    visibleMessages.splice(pinnedPrefix, 1);
  }

  const compactTranscript = buildTitleTranscript(visibleMessages);
  if (visibleMessages.length === 0) {
    return { title: fallbackTitle, source: "fallback" };
  }

  // 1. Try platform chat proxy if available.
  // 主模型为 mimo-v2.6-flash；请求失败（网络异常 / 非 2xx / 解析不出标题）时用同一份
  // messages 换回退模型重试一次，之后才落到 direct provider / fallback title。
  if (input.resolveProviderConfig && input.buildRequest && input.parseResponse) {
    const resolveProviderConfig = input.resolveProviderConfig;
    const buildRequest = input.buildRequest;
    const parseResponse = input.parseResponse;

    // 单次平台请求；任何失败点（解析 provider / 网络 / 非 2xx / 空标题）都返回 null，
    // 由外层决定是否换回退模型重试。
    const attemptPlatformTitle = async (model?: string): Promise<string | null> => {
      try {
        const agentConfig = model
          ? { ...BUILTIN_TITLE_LLM_CONFIG, model }
          : BUILTIN_TITLE_LLM_CONFIG;
        const providerConfig = await resolveProviderConfig({
          agentConfig: { ...agentConfig, key: agentConfig.id },
          env,
        });

        if (!providerConfig?.authToken) return null;

        const request = buildRequest({
          providerConfig,
          messages: [
            {
              role: "system",
              content: buildTitleSystemPrompt(input.existingTitle),
            },
            {
              role: "user",
              content: compactTranscript,
            },
          ],
          stream: false,
        });

        let parsedBody: any = {};
        if (typeof request.init?.body === "string") {
          parsedBody = safeParseJson(request.init.body) ?? {};
        } else if (typeof request.init?.body === "object" && request.init?.body !== null) {
          parsedBody = request.init.body;
        }
        const patchedBody = {
          ...parsedBody,
          // response_format 与 reasoning_effort 同发会被 RunInfra 400 拒绝，
          // 标题路径统一走 json mode（跳过 thinking，实测 completion 个位数 tokens）。
          response_format: { type: "json_object" },
          max_tokens: 512,
        };

        const res = await input.fetchImpl(request.url, {
          ...request.init,
          body: JSON.stringify(patchedBody),
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (!res.ok) return null;

        const raw = await res.text().catch(() => "");
        const data = safeParseJson(raw);
        if (!data) return null;

        const parsed = parseResponse({ providerConfig, data });
        const generated = normalizeDialogTitle(
          extractTitleFromLlmContent(parsed.content),
        );
        return generated || null;
      } catch {
        return null;
      }
    };

    const primaryTitle = await attemptPlatformTitle();
    if (primaryTitle) return { title: primaryTitle, source: "llm" };

    // 回退固定走 chat.completions 的 glm-5-3-flash：标题请求带 response_format
    // json mode（chat.completions 专属）且靠它跳过 thinking，deepseek-flash 的
    // Responses wire 无法原样复用这一请求结构（详见 builtinDialogLlm.ts 注释）。
    const fallbackModelTitle = await attemptPlatformTitle(
      BUILTIN_DIALOG_LLM_CHAT_FALLBACK_MODEL,
    );
    if (fallbackModelTitle) {
      return { title: fallbackModelTitle, source: "llm" };
    }
  }

  // 2. Try direct local OpenAI-compatible provider if available
  if (input.resolveDirectProviderConfig) {
    try {
      // HIGH-1(a): the custom branch of buildProviderExecutionPlan only pulls
      // keys from credentialBroker / apiKeyRef / agentConfig.apiKey and never
      // from env (resolveOpenAiCompatibleApiKey). When we synthesize a
      // directAgentConfig from BUILTIN_TITLE_LLM_CONFIG (apiSource:"custom"),
      // propagate the env key onto agentConfig.apiKey so the custom branch
      // apiKey:"" and always 401s. We do NOT touch providerResolution.ts, so
      // the custom branch's general credential priority is preserved.
      const envApiKey =
        env.OPENAI_API_KEY || env.NOLO_LOCAL_OPENAI_API_KEY || "";
      const directAgentConfig =
        input.agentConfig && input.agentConfig.apiSource !== "platform"
          ? {
              ...input.agentConfig,
              // Fill env key only when the caller's agentConfig has no key of
              // its own; never overwrite an explicit agentConfig.apiKey.
              ...(envApiKey && !input.agentConfig.apiKey
                ? { apiKey: envApiKey }
                : {}),
            }
          : {
              ...BUILTIN_TITLE_LLM_CONFIG,
              apiSource: "custom",
              useServerProxy: false,
              key: BUILTIN_TITLE_LLM_CONFIG.id,
              ...(envApiKey ? { apiKey: envApiKey } : {}),
            };

      const directConfig = await input.resolveDirectProviderConfig({
        agentConfig: directAgentConfig,
        env,
      });

      if (directConfig?.endpoint) {
        const apiKeyHeader = directConfig.apiKeyHeader || "Authorization";
        const apiKey = directConfig.apiKey || "";

        // is doomed to 401 — skip the fetch entirely and degrade to fallback
        // instead of burning a guaranteed-failing request. Local ollama /
        // localhost endpoints with no key are legitimate (no auth required),
        // so they must NOT be skipped here.
        if (!apiKey && isRemoteAuthEndpoint(directConfig.endpoint)) {
          return { title: fallbackTitle, source: "fallback" };
        }

        const authValue =
          apiKeyHeader.toLowerCase() === "authorization" && apiKey && !apiKey.startsWith("Bearer ")
            ? `Bearer ${apiKey}`
            : apiKey;

        const headers: Record<string, string> = {
          "content-type": "application/json",
          ...(apiKey ? { [apiKeyHeader]: authValue } : {}),
        };

        const res = await input.fetchImpl(directConfig.endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify({
            model: directConfig.model || input.agentConfig?.model || BUILTIN_TITLE_LLM_CONFIG.model,
            messages: [
              { role: "system", content: buildTitleSystemPrompt(input.existingTitle) },
              { role: "user", content: compactTranscript },
            ],
            // 标题路径统一 json mode（跳过 thinking）；response_format 与
            // reasoning_effort 同发会被 RunInfra 400 拒绝，故不发 reasoning_effort。
            response_format: { type: "json_object" },
            max_tokens: 512,
            stream: false,
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (res.ok) {
          const raw = await res.text().catch(() => "");
          const data = safeParseJson(raw);
          const rawContent = data?.choices?.[0]?.message?.content ?? "";
          const generated = normalizeDialogTitle(
            extractTitleFromLlmContent(rawContent),
          );
          if (generated) {
            return { title: generated, source: "llm" };
          }
        }
      }
    } catch {
      // Direct provider fallback failed; degrade to fallback title.
    }
  }

  return { title: fallbackTitle, source: "fallback" };
}

function buildTitleTranscript(messages: Array<{ role: string; content: string }>): string {
  return messages
    .map((message) => `${message.role === "user" ? "User" : "Assistant"}: ${message.content}`)
    .join("\n");
}

function transcriptLength(messages: Array<{ role: string; content: string }>): number {
  return buildTitleTranscript(messages).length;
}

function buildTitleSystemPrompt(existingTitle?: string): string {
  const title = existingTitle?.trim();
  // 标题路径统一 json mode：模型把答案约束进 {"title": "..."} 并跳过 thinking
  // （json mode 实测 completion 16-18 tokens vs 纯文本 1000-3000，输出更贴题）。
  // response_format 与 reasoning_effort 同发会被 RunInfra 400 拒绝，
  // 故标题请求不发 reasoning_effort。
  const base = `${BUILTIN_TITLE_LLM_CONFIG.prompt}\n输出格式：返回 JSON 对象 {"title": "<标题>"}，除此之外不要有任何字符。`;
  return title
    ? `${base}\n当前标题：${title}。如果对话仍在讨论同一主题，必须原样输出当前标题，不要改写；只有当对话明确转向了不同主题时才生成新标题。`
    : base;
}

/** 标题 json mode 把答案约束进 {"title": "..."}；上游忽略 response_format 时回落纯文本。 */
function extractTitleFromLlmContent(raw: string): string {
  if (raw.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed?.title === "string" && parsed.title.trim()) {
        return parsed.title;
      }
      // JSON 合法但 title 缺失/为空：返回空串走 fallback，
      // 不能把 {"title": ""} 整个 JSON 外壳当成标题文本。
      return "";
    } catch {
      return raw;
    }
  }
  return raw;
}

function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts = content
      .map((part: any) => {
        if (!part) return "";
        if (typeof part === "string") return part;
        if (part.type === "text") return part.text ?? "";
        return "[图片]";
      })
      .filter(Boolean);
    return parts.join(" ");
  }
  if (content && typeof content === "object") {
    const part = content as any;
    if (part.type === "text") return part.text ?? "";
    return "[图片]";
  }
  return "";
}

function safeParseJson(raw: string): any | null {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * HIGH-1(b): detect endpoints that require a bearer and will 401 without one.
 * unauthenticated requests. Local ollama / lmstudio / 127.0.0.1 / localhost /
 * private LAN IPs are intentionally NOT flagged — they legitimately serve
 * without auth. We err on the side of "not doomed" (only flag obvious
 * remote auth hosts) so we never skip a working local provider.
 */
function isRemoteAuthEndpoint(endpoint: string): boolean {
  let host: string;
  try {
    host = new URL(endpoint).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (!host) return false;
  // Local / private addresses: never require auth, never skip.
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host.endsWith(".local") ||
    host.startsWith("192.168.") ||
    host.startsWith("10.") ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    return false;
  }
  // Known remote auth providers: a missing key means guaranteed 401.
  if (
    host === "api.openai.com" ||
    host.endsWith(".openai.com") ||
    host.endsWith(".openai.azure.com") ||
    host === "api.deepseek.com" ||
    host === "api.anthropic.com" ||
    host === "generativelanguage.googleapis.com" ||
    host === "api.together.xyz" ||
    host === "api.groq.com" ||
    host === "openrouter.ai" ||
    host === "api.mistral.ai"
  ) {
    return true;
  }
  // Heuristic: any other public hostname — be conservative and DO NOT skip,
  // because we can't prove it's auth-required (could be a self-hosted no-auth
  // endpoint). Skipping only on a known auth-required host avoids false kills.
  return false;
}
