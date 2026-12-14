import type { RawUsage } from "./types";

export const APPROX_CHARS_PER_TOKEN = 4;

/** 任意消息内容（string / 多模态数组 / null）→ 用于 token 估算的纯文本。 */
export const stringifyContent = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "text" in part) {
          return String((part as any).text ?? "");
        }
        return "";
      })
      .join("\n");
  }
  if (content == null) return "";
  return String(content);
};

/**
 * 保守估算请求侧输入 token 数（用于流式调用中途取消且上游尚未回传 usage 时的兜底落账）。
 * 覆盖 Chat Completions（messages）、Responses API（input / instructions）与 Anthropic（system / messages）。
 */
export const estimateInputTokens = (payload?: {
  messages?: unknown;
  input?: unknown;
  instructions?: unknown;
  system?: unknown;
}): number => {
  if (!payload) return 0;
  let totalChars = 0;

  const addContent = (value: unknown) => {
    if (value == null) return;
    if (typeof value === "string" || Array.isArray(value)) {
      totalChars += stringifyContent(value).length;
    }
  };

  addContent(payload.instructions);
  addContent(payload.system);

  if (Array.isArray(payload.messages)) {
    for (const msg of payload.messages) {
      if (typeof msg === "string") {
        totalChars += msg.length;
      } else if (msg && typeof msg === "object") {
        addContent((msg as Record<string, unknown>).content);
      }
    }
  }

  if (typeof payload.input === "string") {
    totalChars += payload.input.length;
  } else if (Array.isArray(payload.input)) {
    for (const item of payload.input) {
      if (typeof item === "string") {
        totalChars += item.length;
      } else if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        if (rec.content !== undefined) {
          addContent(rec.content);
        } else if (typeof rec.text === "string") {
          totalChars += rec.text.length;
        } else if (typeof rec.output === "string") {
          totalChars += rec.output.length;
        }
      }
    }
  }

  return totalChars > 0 ? Math.ceil(totalChars / APPROX_CHARS_PER_TOKEN) : 0;
};

export const estimateMissingUsage = ({
  content,
  minimumOutputTokens = 1,
}: {
  content: unknown;
  minimumOutputTokens?: number;
}): RawUsage => {
  const text = stringifyContent(content);
  const safeMinimumOutputTokens = Number.isFinite(minimumOutputTokens)
    ? Math.max(0, Math.floor(minimumOutputTokens))
    : 1;
  const estimatedOutputTokens = Math.max(
    safeMinimumOutputTokens,
    Math.ceil(text.length / APPROX_CHARS_PER_TOKEN)
  );

  return {
    input_tokens: 0,
    output_tokens: estimatedOutputTokens,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    billing_estimated: true,
  };
};
