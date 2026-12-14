import { REASONING_REPLAY_PLACEHOLDER } from "../../agent-runtime/openAiCompatibleMessages";
import { projectStaticToolDiscoveryBody } from "../../agent-runtime/toolDiscovery";
import { convertMessagesToResponsesInput, toResponsesTools } from "./responsesHelpers";

export function isMuseEmberModel(model: string | undefined): boolean {
  const normalized = (model ?? "").trim().toLowerCase();
  return (
    normalized === "muse-ember-1.1" || normalized.endsWith("/muse-ember-1.1")
  );
}

/**
 * Strip legacy DeepSeek plaintext/placeholder `type: "reasoning"` items that
 * lack `encrypted_content` when targeting Meta Muse Ember 1.1. Older
 * un-upgraded CLIs replay plaintext `reasoning_text` items from earlier turns,
 * which cause GCP Vertex Meta Responses to return 400 and fall back to
 * Cloudflare. Encrypted reasoning items (`encrypted_content`) are preserved.
 */
export function stripUnencryptedReasoningItemsForMuseEmber(
  input: unknown,
): unknown {
  if (!Array.isArray(input)) return input;
  return input.filter((item) => {
    if (!item || typeof item !== "object") return true;
    const record = item as Record<string, unknown>;
    if (record.type !== "reasoning") return true;
    const hasEncryptedContent =
      typeof record.encrypted_content === "string" &&
      record.encrypted_content.trim().length > 0;
    if (hasEncryptedContent) return true;
    const hasPlaintextContent =
      (typeof record.content === "string" &&
        record.content.trim().length > 0) ||
      (Array.isArray(record.content) &&
        record.content.some(
          (part) =>
            part &&
            typeof part === "object" &&
            ((part as Record<string, unknown>).type === "reasoning_text" ||
              (typeof (part as Record<string, unknown>).text === "string" &&
                ((part as Record<string, unknown>).text as string).trim() ===
                  REASONING_REPLAY_PLACEHOLDER)),
        ));
    if (hasPlaintextContent) return false;
    const summary = Array.isArray(record.summary) ? record.summary : [];
    const hasRealSummary = summary.some(
      (part) =>
        part &&
        typeof part === "object" &&
        typeof (part as Record<string, unknown>).text === "string" &&
        ((part as Record<string, unknown>).text as string).trim().length > 0 &&
        ((part as Record<string, unknown>).text as string).trim() !==
          REASONING_REPLAY_PLACEHOLDER,
    );
    return hasRealSummary;
  });
}

/** Convert a chat-completions-shaped body into the public Responses wire body. */
export function buildResponsesRequestBody(
  body: Record<string, any>,
  model: string,
  options?: { supportsToolImages?: boolean; maxImagesPerRequest?: number; retainToolDiscovery?: boolean },
): Record<string, any> {
  if (!options?.retainToolDiscovery) body = projectStaticToolDiscoveryBody(body);
  const tools = Array.isArray(body.tools) ? toResponsesTools(body.tools) : undefined;
  const reasoningEffort =
    body.reasoning && typeof body.reasoning === "object"
      ? undefined
      : typeof body.reasoning_effort === "string" && body.reasoning_effort.trim()
        ? body.reasoning_effort
        : undefined;
  const promptCacheKey =
    typeof body.prompt_cache_key === "string" && body.prompt_cache_key.trim()
      ? body.prompt_cache_key.trim()
      : undefined;
  const rawInput =
    Array.isArray(body.input) && body.input.length > 0
      ? body.input
      : convertMessagesToResponsesInput(body.messages ?? [], {
          ...options,
        });
  const input = isMuseEmberModel(model)
    ? stripUnencryptedReasoningItemsForMuseEmber(rawInput)
    : rawInput;
  return {
    ...body,
    model,
    input,
    ...(Array.isArray(body.tools) ? { tools: tools ?? undefined } : {}),
    ...(typeof body.max_tokens === "number"
      ? { max_output_tokens: body.max_tokens }
      : {}),
    ...(reasoningEffort ? { reasoning: { effort: reasoningEffort } } : {}),
    prompt_cache_key: promptCacheKey,
    messages: undefined,
    max_tokens: undefined,
    reasoning_effort: undefined,
    tool_choice: undefined,
    // stream_options 是 chat.completions 专属参数；客户端按 chat 线构建的 body
    // 携带它（旧版本 runtime 或 wire 分流窗口期）经此处转 Responses 上游时必须
    // 剥离，否则 OpenAI 直接 400 Unknown parameter: 'stream_options.include_usage'。
    // Responses 线天然在流末返回 usage，无需 include_usage。
    stream_options: undefined,
  };
}
