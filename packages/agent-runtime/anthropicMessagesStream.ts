// agent-runtime/anthropicMessagesStream.ts
//
// Anthropic Messages SSE（stream:true）→ 聚合回与非流式一次性 JSON 相同形状的
// Anthropic message payload，交给既有 mapAnthropicMessageToOpenAi 复用。
//
// 存在理由：Claude OAuth 路径此前恒为 stream:false，按 providerCallTiming 契约
// 非流式不得伪造 firstOutputMs，导致 Claude 系 token 记录 firstOutputMs 恒缺。
// 流式聚合时在「首个有效输出」（text / thinking 非空 delta、tool_use 块开始或
// 非空 input_json_delta）调用 onMeaningfulOutput，由调用方喂给 timing tracker
// （first-write-wins 在 tracker 内保证）。signature_delta / ping / usage-only
// 事件不算有效输出。
//
// 可选增量回调：onTextDelta（text_delta）与 onThinkingDelta（thinking_delta），
// 每个非空 delta 一次、按上游到达顺序。两者都是**可选**参数，不传时与「只聚合」
// 的历史行为逐字一致（Claude OAuth 路径只传前两个参数，语义未变）；翻译代理
// （server/handlers/customProviderNativeWire.ts）用它们发 reasoning/content 增量帧。

import { readSseStream } from "core/sseParser";

type JsonRecord = Record<string, unknown>;

export type AnthropicStreamAggregateResult =
  | { ok: true; payload: JsonRecord }
  | { ok: false; status: number; body: JsonRecord; usage?: JsonRecord };

const ANTHROPIC_STREAM_ERROR_STATUS: Record<string, number> = {
  overloaded_error: 529,
  rate_limit_error: 429,
  api_error: 500,
  invalid_request_error: 400,
  authentication_error: 401,
  permission_error: 403,
  not_found_error: 404,
  request_too_large: 413,
};

const isJsonRecord = (value: unknown): value is JsonRecord =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const isBlockIndex = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const mergeUsage = (target: JsonRecord, source: unknown): JsonRecord => {
  if (!isJsonRecord(source)) return target;
  const next = { ...target };
  for (const [key, value] of Object.entries(source)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    // message_delta.usage 里的 null 表示「本帧未给」，不能覆盖 message_start 的值。
    if (value === null || value === undefined) continue;
    next[key] = value;
  }
  return next;
};

/** 把 SSE 事件的 data 负载解析成 JSON 对象；非 JSON / 空 / [DONE] 返回 null。 */
const parseSseDataJson = (data: string): JsonRecord | null => {
  if (!data || data === "[DONE]") return null;
  try {
    const parsed = JSON.parse(data);
    return isJsonRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

export async function aggregateAnthropicMessageStream(
  body: ReadableStream<Uint8Array>,
  onMeaningfulOutput: () => void,
  onTextDelta: (text: string) => void = () => {},
  onThinkingDelta: (text: string) => void = () => {},
  options?: { strictToolBlocks?: boolean },
): Promise<AnthropicStreamAggregateResult> {
  let payload: JsonRecord | null = null;
  let usage: JsonRecord = {};
  const blocks = new Map<number, JsonRecord>();
  const partialJson = new Map<number, string>();
  let stopped = false;
  const incompleteTools = new Set<number>();
  let invalidToolInput = false;
  let streamError: AnthropicStreamAggregateResult | null = null;

  const blockAt = (index: unknown): JsonRecord | undefined =>
    isBlockIndex(index) ? blocks.get(index) : undefined;

  const handleEvent = (event: JsonRecord): void => {
    switch (event.type) {
      case "message_start": {
        const message = isJsonRecord(event.message) ? event.message : {};
        payload = { ...message, content: [] };
        usage = mergeUsage({}, message.usage);
        return;
      }
      case "content_block_start": {
        if (!isBlockIndex(event.index)) return;
        const start = isJsonRecord(event.content_block) ? { ...event.content_block } : {};
        if (start.type === "tool_use" || start.type === "server_tool_use" && start.name === "tool_search_tool_bm25") {
          start.input ??= {};
          partialJson.set(event.index, "");
          if (options?.strictToolBlocks) incompleteTools.add(event.index);
          if (typeof start.name === "string" && start.name) onMeaningfulOutput();
        }
        if (start.type === "text" && typeof start.text === "string" && start.text) onMeaningfulOutput();
        if (start.type === "thinking" && typeof start.thinking === "string" && start.thinking) {
          onMeaningfulOutput();
        }
        blocks.set(event.index, start);
        return;
      }
      case "content_block_delta": {
        const block = blockAt(event.index);
        const delta = isJsonRecord(event.delta) ? event.delta : {};
        if (!block) return;
        if (delta.type === "text_delta" && typeof delta.text === "string") {
          block.text = `${typeof block.text === "string" ? block.text : ""}${delta.text}`;
          if (delta.text) { onMeaningfulOutput(); onTextDelta(delta.text); }
        } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
          block.thinking = `${typeof block.thinking === "string" ? block.thinking : ""}${delta.thinking}`;
          if (delta.thinking) { onMeaningfulOutput(); onThinkingDelta(delta.thinking); }
        } else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") {
          const index = event.index as number;
          partialJson.set(index, `${partialJson.get(index) ?? ""}${delta.partial_json}`);
          if (delta.partial_json) onMeaningfulOutput();
        } else if (delta.type === "signature_delta" && typeof delta.signature === "string") {
          block.signature = `${typeof block.signature === "string" ? block.signature : ""}${delta.signature}`;
        }
        return;
      }
      case "content_block_stop": {
        const block = blockAt(event.index);
        if (!block || !partialJson.has(event.index as number)) return;
        incompleteTools.delete(event.index as number);
        const raw = partialJson.get(event.index as number) ?? "";
        if (raw.trim()) {
          try {
            block.input = JSON.parse(raw);
          } catch {
            invalidToolInput = true;
            block.input = {};
          }
        }
        return;
      }
      case "message_delta": {
        const delta = isJsonRecord(event.delta) ? event.delta : {};
        if (payload) {
          if (delta.stop_reason !== undefined) payload.stop_reason = delta.stop_reason;
          if (delta.stop_sequence !== undefined) payload.stop_sequence = delta.stop_sequence;
        }
        usage = mergeUsage(usage, event.usage);
        return;
      }
      case "message_stop":
        stopped = true;
        return;
      case "error": {
        const error = isJsonRecord(event.error) ? event.error : { message: "Anthropic stream error" };
        const errorType = typeof error.type === "string" ? error.type : "";
        streamError = {
          ok: false,
          status: Object.prototype.hasOwnProperty.call(ANTHROPIC_STREAM_ERROR_STATUS, errorType)
            ? ANTHROPIC_STREAM_ERROR_STATUS[errorType]!
            : 500,
          body: { type: "error", error },
        };
        return;
      }
      default:
        return; // ping 及未知事件忽略
    }
  };

  await readSseStream(body, {
    shouldStop: () => Boolean(streamError),
    flushTrailing: true,
    onEvent(sseEvent) {
      const event = parseSseDataJson(sseEvent.data);
      if (event) handleEvent(event);
    },
  });

  if (streamError) return streamError;
  if (!payload || !stopped || (options?.strictToolBlocks && (incompleteTools.size || invalidToolInput))) {
    return {
      ok: false,
      status: 502,
      ...(options?.strictToolBlocks ? { usage } : {}),
      body: {
        type: "error",
        error: {
          type: "stream_truncated",
          message: !payload || !stopped ? "Anthropic stream ended before message_stop" : "Anthropic stream ended with incomplete tool blocks",
        },
      },
    };
  }
  const finalPayload = payload as JsonRecord;
  const orderedBlocks = [...blocks.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, block]) => block);
  return {
    ok: true,
    payload: { ...finalPayload, content: orderedBlocks, usage },
  };
}
