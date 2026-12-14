import type { Message } from "app/types";
import { isRecord } from "core/isRecord";
import { asOptionalTrimmedString } from "core/optionalString";
import { bridgeResponsesToolSearch } from "./responsesToolDiscovery";
import { TOOL_DISCOVERY_CALL_NAME } from "../../agent-runtime/toolDiscovery";
import {
  toolImages,
  hadToolImages,
  createToolImageBudget,
  EMPTY_TOOL_RESULT_TEXT,
  TOOL_HAD_IMAGES,
} from "../../agent-runtime/toolImages";
import {
  MAX_TOOL_IMAGES_PER_REQUEST,
  MAX_TOOL_IMAGE_BASE64_BYTES_PER_REQUEST,
  formatToolImageBudgetNote,
} from "../../agent-runtime/openAiToolImages";

type MessageContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail?: "low" | "high" | "auto" } };

type ToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

type ResponseInputTextPart =
  | { type: "input_text"; text: string }
  | { type: "output_text"; text: string };
type ResponseInputImagePart = {
  type: "input_image";
  image_url: string;
  detail?: "low" | "high" | "auto";
};

type ResponseInputMessage = {
  type: "message";
  role: "system" | "developer" | "user" | "assistant";
  content: Array<ResponseInputTextPart | ResponseInputImagePart>;
};

type ResponseFunctionCall = {
  type: "function_call";
  call_id: string;
  name: string;
  arguments: string;
};

export type ResponseFunctionCallOutputItem =
  | { type: "input_text"; text: string }
  | { type: "input_image"; image_url: string; detail?: "low" | "high" | "auto" };

export type ResponseFunctionCallOutput = {
  type: "function_call_output";
  call_id: string;
  output: string | Array<ResponseFunctionCallOutputItem>;
};
type ResponseReasoning =
  | {
      type: "reasoning";
      summary: Array<{ type: "summary_text"; text: string }>;
      content: Array<{ type: "reasoning_text"; text: string }>;
    }
  | {
      type: "reasoning";
      id?: string;
      encrypted_content: string;
      summary: Array<unknown>;
    };

export type ResponseInputItem =
  | ResponseInputMessage
  | ResponseFunctionCall
  | ResponseFunctionCallOutput
  | ResponseReasoning;

export type AssistantToolCall = ToolCall;

const RESPONSES_TOP_LEVEL_SCHEMA_KEYS = ["anyOf", "oneOf", "allOf", "enum", "not"] as const;

const sanitizeResponsesParameters = (parameters: any): any => {
  if (!isRecord(parameters)) {
    return parameters;
  }

  const next = { ...parameters };
  for (const key of RESPONSES_TOP_LEVEL_SCHEMA_KEYS) {
    delete next[key];
  }
  return next;
};

const appendTextPart = (
  parts: Array<ResponseInputTextPart | ResponseInputImagePart>,
  text: string,
  role: "system" | "developer" | "user" | "assistant"
) => {
  if (!text) return;
  const last = parts.at(-1);
  const textType = role === "assistant" ? "output_text" : "input_text";
  if (last?.type === textType) {
    last.text += text;
    return;
  }
  parts.push({ type: textType, text });
};

const normalizeMessageParts = (
  content: Message["content"],
  role: "system" | "developer" | "user" | "assistant"
): Array<ResponseInputTextPart | ResponseInputImagePart> => {
  if (typeof content === "string") {
    if (!content) return [];
    return [
      {
        type: role === "assistant" ? "output_text" : "input_text",
        text: content,
      },
    ];
  }

  const parts: Array<ResponseInputTextPart | ResponseInputImagePart> = [];
  for (const part of content ?? []) {
    const typedPart = part as MessageContentPart;
    if (typedPart?.type === "text" && typeof typedPart.text === "string") {
      appendTextPart(parts, typedPart.text, role);
      continue;
    }

    if (
      typedPart?.type === "image_url" &&
      typeof typedPart.image_url?.url === "string" &&
      typedPart.image_url.url
    ) {
      if (role === "assistant") continue;
      parts.push({
        type: "input_image",
        image_url: typedPart.image_url.url,
        detail: typedPart.image_url.detail,
      });
    }
  }

  return parts;
};

const normalizeToolOutput = (content: Message["content"]): string => {
  if (typeof content === "string") return content;
  return JSON.stringify(content ?? "");
};

export const toResponsesTools = (tools: any[] | undefined): any[] | undefined => {
  if (!Array.isArray(tools) || tools.length === 0) return undefined;

  const normalized = tools
    .map((tool) => {
      // Accept both OpenAI Chat Completions tools and already-normalized
      // Responses tools. The chat proxy may receive either shape depending on
      // whether the caller has already selected its target wire.
      const fn = tool?.function;
      const name = fn?.name ?? tool?.name;
      if (!name) return null;
      const parameters = fn?.parameters ?? tool?.parameters;
      return {
        type: "function",
        name,
        ...(typeof (fn?.description ?? tool?.description) === "string"
          ? { description: fn?.description ?? tool?.description }
          : {}),
        parameters: sanitizeResponsesParameters(parameters),
        ...(fn?.strict !== undefined || tool?.strict !== undefined
          ? { strict: fn?.strict ?? tool?.strict }
          : {}),
      };
    })
    .filter(Boolean);
  return normalized.length > 0 ? normalized : undefined;
};

export const convertMessagesToResponsesInput = (
  messages: Array<
    | (Pick<Message, "role" | "content" | "tool_calls" | "tool_call_id"> & {
        reasoning_content?: unknown;
        reasoning_items?: unknown;
      })
    | {
        role: string;
        content?: any;
        tool_calls?: any;
        tool_call_id?: string;
        reasoning_content?: unknown;
        reasoning_items?: unknown;
      }
  >,
  options?: { stripReasoningContent?: boolean; replayReasoningPlaceholder?: string; supportsToolImages?: boolean; maxImagesPerRequest?: number },
): ResponseInputItem[] => {
  const input: ResponseInputItem[] = [];
  const imageBudget = createToolImageBudget(options?.maxImagesPerRequest);
  let acceptedImages = 0;

  for (const message of messages) {
    if (!message?.role) continue;

    if (message.role === "tool") {
      if (!message.tool_call_id) continue;

      if (!options?.supportsToolImages || !hadToolImages(message as object)) {
        input.push({
          type: "function_call_output",
          call_id: message.tool_call_id,
          output: normalizeToolOutput(message.content),
        });
        continue;
      }

      const images = toolImages(message as object);
      const text = typeof message.content === "string" ? message.content : normalizeToolOutput(message.content);
      const effectiveText = text.trim() ? text : EMPTY_TOOL_RESULT_TEXT;
      const outputParts: ResponseFunctionCallOutputItem[] = [
        { type: "input_text", text: effectiveText },
      ];

      let toolOmitted = 0;
      for (const image of images) {
        const decision = imageBudget(image);
        if (decision === "duplicate") continue;
        if (decision !== "delivered") {
          toolOmitted += 1;
          continue;
        }

        acceptedImages += 1;
        outputParts.push({
          type: "input_text",
          text: `Image ${acceptedImages}`,
        });
        outputParts.push({
          type: "input_image",
          image_url: `data:${image.mimeType};base64,${image.dataBase64}`,
        });
      }

      if (toolOmitted > 0) {
        outputParts.push({
          type: "input_text",
          text: formatToolImageBudgetNote(toolOmitted),
        });
      }

      const hadPersistedImages = (message as any)?.tool_result_metadata?.[TOOL_HAD_IMAGES] === true;
      const hasInjectedParts = outputParts.some((p) => p.type === "input_image") || toolOmitted > 0;
      const shouldUseArray = hadPersistedImages || hasInjectedParts;

      input.push({
        type: "function_call_output",
        call_id: message.tool_call_id,
        output: shouldUseArray ? outputParts : normalizeToolOutput(message.content),
      });
      continue;
    }

    const role = message.role as ResponseInputMessage["role"];
    // 注意：不要在这里判断「整体降级成纯文本的工具轮」——那个标记是非枚举 Symbol，
    // 而本函数的上游（platformChatProvider）会先用 toOpenAiCompatibleMessages 重建
    // 对象，标记到不了这里（2026-11-03 复审实测：直接喂标记消息出 1 个 reasoning item，
    // 走真实重建链路出 0 个）。降级轮的占位统一在那一层注入，这里只认
    // 「非空 reasoning_content」这条既有真值路径。
    const hasReplayableToolCalls =
      Array.isArray(message.tool_calls) && message.tool_calls.length > 0;
    const reasoningText = typeof message.reasoning_content === "string" && message.reasoning_content.trim()
      ? message.reasoning_content
      : hasReplayableToolCalls && options?.replayReasoningPlaceholder?.trim()
        ? options.replayReasoningPlaceholder
        : undefined;
    const rawReasoningItems = message.reasoning_items;
    const encryptedReasoningItems =
      role === "assistant" &&
      !options?.stripReasoningContent &&
      Array.isArray(rawReasoningItems)
        ? rawReasoningItems.filter(
            (item): item is { id?: string; encrypted_content: string } =>
              Boolean(item) &&
              typeof item === "object" &&
              typeof (item as { encrypted_content?: unknown }).encrypted_content === "string" &&
              (item as { encrypted_content: string }).encrypted_content.length > 0,
          )
        : [];
    if (encryptedReasoningItems.length > 0) {
      for (const item of encryptedReasoningItems) {
        const id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : undefined;
        input.push({
          type: "reasoning",
          ...(id ? { id } : {}),
          encrypted_content: item.encrypted_content,
          summary: [],
        });
      }
    } else if (role === "assistant" && !options?.stripReasoningContent && reasoningText) {
      // 数组 content（reasoning_text parts）是 OpenAI 官方与 DeepSeek 官方
      // Responses API 都接受的格式；字符串 content 会被 DeepSeek 拒绝
      // （serde "expected a sequence"，实测 400）。
      input.push({
        type: "reasoning",
        summary: [],
        content: [
          { type: "reasoning_text", text: reasoningText },
        ],
      });
    }
    const contentParts = normalizeMessageParts(message.content, role);
    if (contentParts.length > 0) {
      input.push({
        type: "message",
        role,
        content: contentParts,
      });
    }

    if (role === "assistant" && Array.isArray(message.content)) {
      const replayImages = message.content
        .map((part) => part as MessageContentPart)
        .filter(
          (part): part is Extract<MessageContentPart, { type: "image_url" }> =>
            part?.type === "image_url" &&
            typeof part.image_url?.url === "string" &&
            Boolean(part.image_url.url)
        )
        .map((part) => ({
          type: "input_image" as const,
          image_url: part.image_url.url,
          detail: part.image_url.detail,
        }));

      if (replayImages.length > 0) {
        input.push({
          type: "message",
          role: "user",
          content: replayImages,
        });
      }
    }

    if (role === "assistant" && Array.isArray(message.tool_calls)) {
      for (const toolCall of message.tool_calls as ToolCall[]) {
        if (!toolCall?.id || !toolCall.function?.name) continue;
        input.push({
          type: "function_call",
          call_id: toolCall.id,
          name: toolCall.function.name,
          arguments:
            typeof toolCall.function.arguments === "string"
              ? toolCall.function.arguments
              : JSON.stringify(toolCall.function.arguments ?? {}),
        });
      }
    }
  }

  return input;
};

export const extractTextFromResponseOutput = (response: any): string => {
  const parts: string[] = [];
  for (const item of response?.output ?? []) {
    if (item?.type !== "message") continue;
    for (const content of item.content ?? []) {
      if (content?.type === "output_text" && typeof content.text === "string") {
        parts.push(content.text);
      }
    }
  }
  return parts.join("");
};

export const extractReasoningFromResponseOutput = (response: any): string => {
  const parts: string[] = [];
  for (const item of response?.output ?? []) {
    if (item?.type !== "reasoning") continue;
    if (typeof item.content === "string") {
      parts.push(item.content);
      continue;
    }
    for (const content of item.content ?? []) {
      if (typeof content === "string") parts.push(content);
      else if (typeof content?.text === "string") parts.push(content.text);
    }
  }
  return parts.join("");
};

const toDataUrl = (base64Data: string, mimeType?: string | null): string => {
  const normalizedMimeType = asOptionalTrimmedString(mimeType) ?? "image/png";
  return `data:${normalizedMimeType};base64,${base64Data}`;
};

export const extractImagePartsFromResponseOutput = (
  response: any
): Array<{ type: "image_url"; image_url: { url: string } }> => {
  const images: Array<{ type: "image_url"; image_url: { url: string } }> = [];

  for (const item of response?.output ?? []) {
    if (item?.type === "image_generation_call") {
      const result = asOptionalTrimmedString(item.result);
      if (result) {
        const outputFormat = asOptionalTrimmedString(item.output_format);
        images.push({
          type: "image_url",
          image_url: {
            url: toDataUrl(
              result,
              outputFormat ? `image/${outputFormat}` : undefined
            ),
          },
        });
      }
      continue;
    }

    if (item?.type !== "message") continue;
    for (const content of item.content ?? []) {
      const result = asOptionalTrimmedString(content?.result);
      if (content?.type === "output_image" && result) {
        images.push({
          type: "image_url",
          image_url: {
            url: toDataUrl(
              result,
              content.mime_type ?? content.mimeType ?? null
            ),
          },
        });
      }
    }
  }

  return images;
};

export const extractToolCallsFromResponseOutput = (
  response: any,
  options?: { strictSnapshot?: boolean },
): AssistantToolCall[] => {
  const calls: AssistantToolCall[] = [];
  const wireCalls = new Map<string, AssistantToolCall>();
  const projectedIds = new Set<string>();
  for (const item of response?.output ?? []) {
    const isSearch = item?.type === "tool_search_call" && item.execution === "client";
    if (!isSearch && item?.type !== "function_call") continue;
    if (options?.strictSnapshot && (!asOptionalTrimmedString(item.call_id) ||
      (!isSearch && !asOptionalTrimmedString(item.name)))) {
      throw new Error(`Responses completed snapshot contains a ${item.type} without a valid call_id or name.`);
    }
    let call: AssistantToolCall;
    if (isSearch) {
      call = bridgeResponsesToolSearch(item);
    } else {
      if (!item.call_id || !item.name) continue;
      if (item.name === TOOL_DISCOVERY_CALL_NAME) {
        throw new Error("Responses used a reserved tool discovery name for a function call.");
      }
      call = {
        id: item.call_id,
        type: "function",
        function: {
          name: item.name,
          arguments: typeof item.arguments === "string" ? item.arguments : JSON.stringify(item.arguments ?? {}),
        },
      };
    }
    if (options?.strictSnapshot) {
      const previous = wireCalls.get(item.call_id);
      if (previous) {
        if (previous.function.name === call.function.name &&
          previous.function.arguments === call.function.arguments) continue;
        throw new Error("Responses returned a conflicting duplicate wire tool call ID.");
      }
      if (projectedIds.has(call.id)) throw new Error("Responses returned a conflicting duplicate projected tool call ID.");
      wireCalls.set(item.call_id, call);
      projectedIds.add(call.id);
    }
    calls.push(call);
  }
  if (!options?.strictSnapshot && calls.some((call) => call.function.name === TOOL_DISCOVERY_CALL_NAME)) {
    const firstById = new Map<string, AssistantToolCall>();
    for (const call of calls) {
      const first = firstById.get(call.id);
      if (!first) firstById.set(call.id, call);
      else if (first.function.name !== call.function.name || first.function.arguments !== call.function.arguments) {
        throw new Error("Responses returned a conflicting duplicate tool call ID.");
      }
    }
    return [...firstById.values()];
  }
  return calls;
};

/**
 * Inverse of {@link convertMessagesToResponsesInput}: turn a Responses-wire
 * `input` array back into chat.completions `messages`.
 *
 * Needed because the *client* picks the wire format from its own model→wire
 * table while the *server* picks the upstream endpoint. When a hosted model
 * switches provider (e.g. DeepSeek V4 Flash: official Responses ↔ DeepInfra
 * chat.completions) the two sides disagree for the duration of the rollout
 * skew, and a client on the Responses wire would otherwise send a body with
 * `input` but no `messages` to a chat.completions upstream — which rejects it
 * (`Field required`, HTTP 422).
 *
 * Mapping (mirror of the forward converter):
 *   message              → { role, content }            (parts flattened to text/image_url)
 *   function_call        → assistant.tool_calls[]       (consecutive calls coalesce)
 *   function_call_output → { role: "tool", tool_call_id }
 *   reasoning            → dropped (not representable on the completions wire)
 */
export const convertResponsesInputToMessages = (
  input: readonly any[],
): Array<Record<string, any>> => {
  const messages: Array<Record<string, any>> = [];

  for (const item of input ?? []) {
    if (!isRecord(item)) continue;

    if (item.type === "function_call_output") {
      const callId = asOptionalTrimmedString(item.call_id);
      if (!callId) continue;
      let outputContent: string;
      const imageParts: Array<Record<string, any>> = [];

      if (typeof item.output === "string") {
        outputContent = item.output;
      } else if (Array.isArray(item.output)) {
        const textParts: string[] = [];
        for (const part of item.output) {
          if (!isRecord(part)) continue;
          if (part.type === "input_text" || part.type === "output_text" || part.type === "text") {
            const text = typeof part.text === "string" ? part.text : "";
            if (!text) continue;
            textParts.push(text);
            continue;
          }
          if (part.type === "input_image" || part.type === "image_url") {
            const rawUrl = isRecord(part.image_url) ? part.image_url.url : part.image_url;
            const url = asOptionalTrimmedString(rawUrl);
            if (!url) continue;
            imageParts.push({
              type: "image_url",
              image_url: { url, ...(part.detail ? { detail: part.detail } : {}) },
            });
            continue;
          }
        }
        if (textParts.length > 0) {
          outputContent = textParts.join("\n");
        } else if (imageParts.length > 0) {
          outputContent = "";
        } else {
          outputContent = JSON.stringify(item.output);
        }
      } else {
        outputContent = JSON.stringify(item.output ?? "");
      }
      messages.push({
        role: "tool",
        tool_call_id: callId,
        content: outputContent,
      });
      if (imageParts.length > 0) {
        messages.push({
          role: "user",
          content: imageParts,
        });
      }
      continue;
    }

    if (item.type === "function_call") {
      const callId = asOptionalTrimmedString(item.call_id);
      const name = asOptionalTrimmedString(item.name);
      if (!callId || !name) continue;
      const toolCall = {
        id: callId,
        type: "function" as const,
        function: {
          name,
          arguments:
            typeof item.arguments === "string"
              ? item.arguments
              : JSON.stringify(item.arguments ?? {}),
        },
      };
      // Coalesce runs of function_call items onto one assistant message, the
      // shape the completions wire expects.
      const last = messages.at(-1);
      if (last?.role === "assistant" && Array.isArray(last.tool_calls)) {
        last.tool_calls.push(toolCall);
      } else {
        messages.push({ role: "assistant", content: null, tool_calls: [toolCall] });
      }
      continue;
    }

    // `reasoning` has no completions-wire equivalent: dropping it is what the
    // forward path already does when stripReasoningContent is set.
    if (item.type === "reasoning") continue;

    if (item.type !== "message" && item.role === undefined) continue;

    const role = asOptionalTrimmedString(item.role);
    if (!role) continue;

    if (typeof item.content === "string") {
      messages.push({ role, content: item.content });
      continue;
    }

    const textChunks: string[] = [];
    const parts: Array<Record<string, any>> = [];
    const contentParts = Array.isArray(item.content) ? item.content : [];
    for (const part of contentParts) {
      if (!isRecord(part)) continue;
      if (part.type === "input_text" || part.type === "output_text") {
        const text = typeof part.text === "string" ? part.text : "";
        if (!text) continue;
        textChunks.push(text);
        parts.push({ type: "text", text });
        continue;
      }
      if (part.type === "input_image") {
        // The Responses wire carries a bare `image_url` string, but tolerate the
        // completions-style `{ image_url: { url } }` nesting so a mismatched
        // client cannot make images vanish silently.
        const rawUrl = isRecord(part.image_url) ? part.image_url.url : part.image_url;
        const url = asOptionalTrimmedString(rawUrl);
        if (!url) continue;
        parts.push({
          type: "image_url",
          image_url: { url, ...(part.detail ? { detail: part.detail } : {}) },
        });
      }
    }

    if (parts.length === 0) continue;
    // Text-only content collapses to a plain string (widest provider support);
    // mixed content keeps the parts array.
    const hasImage = parts.some((part) => part.type === "image_url");
    messages.push({ role, content: hasImage ? parts : textChunks.join("") });
  }

  return messages;
};

/**
 * Inverse of {@link toResponsesTools}: turn Responses-wire tool declarations
 * back into the chat.completions shape.
 *
 * The two wires nest differently:
 *   Responses         { type: "function", name, parameters }
 *   chat.completions  { type: "function", function: { name, parameters } }
 *
 * Sending the flat form to a chat.completions upstream fails its tool union
 * validation — DeepInfra reports `Input should be 'web_search'`, naming an
 * unrelated built-in tool variant, which makes the real cause hard to see.
 *
 * Built-in Responses tools (web_search, file_search, …) have no
 * chat.completions equivalent and are dropped rather than forwarded broken.
 */
export const convertResponsesToolsToChatCompletions = (
  tools: readonly any[],
): Array<Record<string, any>> => {
  const out: Array<Record<string, any>> = [];
  for (const tool of tools ?? []) {
    if (!isRecord(tool)) continue;
    // Already in chat.completions shape — keep as is.
    if (isRecord(tool.function)) {
      out.push(tool as Record<string, any>);
      continue;
    }
    if (tool.type !== "function") continue;
    const name = asOptionalTrimmedString(tool.name);
    if (!name) continue;
    out.push({
      type: "function",
      function: {
        name,
        ...(typeof tool.description === "string" ? { description: tool.description } : {}),
        ...(tool.parameters === undefined ? {} : { parameters: tool.parameters }),
      },
    });
  }
  return out;
};

/**
 * Extract stateless encrypted reasoning items from a Responses API envelope
 * (`response.output[]` items with `type === "reasoning"` and non-empty
 * `encrypted_content`). Used to preserve multi-turn reasoning continuity on
 * stateless (`store: false`) Responses models such as Meta Muse Ember 1.1.
 */
export const extractEncryptedReasoningItemsFromResponseOutput = (
  response: unknown,
): Array<{ id?: string; encrypted_content: string }> => {
  const output = isRecord(response) ? response.output : undefined;
  if (!Array.isArray(output)) return [];
  const items: Array<{ id?: string; encrypted_content: string }> = [];
  for (const item of output) {
    if (!isRecord(item) || item.type !== "reasoning") continue;
    const encryptedContent =
      typeof item.encrypted_content === "string" && item.encrypted_content.length > 0
        ? item.encrypted_content
        : undefined;
    if (!encryptedContent) continue;
    const id = asOptionalTrimmedString(item.id);
    items.push({
      ...(id ? { id } : {}),
      encrypted_content: encryptedContent,
    });
  }
  return items;
};
