import { resolveToolImagePolicy, type ToolImagePolicyInput } from "../ai/llm/agentCapabilities";
/**
 * Gemini Native generateContent 共享协议与模型怪癖适配器（Google/Gemini Quirk Matrix）。
 *
 * 遵循 Agent Harness Playbook 原则：将 Google/Gemini 专有的线格式、状态机与怪癖隔离在共享层。
 *
 * 核心调用路径（共用，与凭证/通道类型无关）：
 * - server chatHandler → googleNativeChat（平台托管代理直连 Google AI API，Gemini API Key 线）
 * - googleNativeChat image（多模态视觉图像专属路径）
 * - agent-runtime/customNativeProvider 与 cli/client/providerResolution/customNativeTransport
 *   （自定义网关声明 nativeProtocol="gemini" 时的原生 wire）
 *
 * 核心模型怪癖与契约（Gemini Specific Quirks）：
 * 1. 【Thought Signature 签名不变式】：
 *    - 捕获：从流式响应中提取 `thoughtSignature`（存在于 `functionCall` part 自身或前置 `thought` part 中）；
 *    - 回放：多轮历史重放时必须将签名原样挂载回 `functionCall` part；
 *    - 失败模式：gemini-3 缺失签名报错 400（INVALID_ARGUMENT）；而 gemini-3.5 / flash-preview 更为隐蔽——
 *      若签名不合法直接返回空 STOP 帧（0 completion tokens，模型假死沉默）；
 *    - 哨兵兼容：`SKIP_THOUGHT_SIGNATURE`（"skip_thought_signature_validator"）仅 gemini-3 允许兜底，3.5 必须真实签名。
 *
 * 2. 【严格的角色交替与 Tool 响应闭合（Turn Alternation & Auto-Flush）】：
 *    - Gemini API 强制要求 `user` 与 `model` 严格交替出现，相邻同角色消息必须合并；
 *    - 每个 `functionCall` 必须紧随对应的 `functionResponse`。若用户未回传 tool 输出即发送新指令，
 *      必须自动 flush 补齐占位 `functionResponse`，否则 API 报 400 拒绝。
 *
 * 3. 【Cloud Code 网关跨模型（Claude on Cloud Code）映射】：
 *    - 网关 request schema 为 Gemini proto，但后端运行 Claude 时需借助 `functionResponse.id`
 *      建立 `tool_result` 关联，并打上 `labels.used_claude` 标签。
 */

import type { AgentRuntimeChatMessage, AgentRuntimeToolCall } from "./types";
import { projectOpenAiToolImages } from "./openAiToolImages";

/** 哨兵：gemini-3 可用，gemini-3.5/flash-preview 不接受。 */
export const SKIP_THOUGHT_SIGNATURE = "skip_thought_signature_validator";

/** Gemini / Google 模型的显式怪癖特征（Quirk Matrix） */
export type GeminiModelQuirks = {
  /** 是否需要 Thought Signature 签名回放（Gemini 3 家族） */
  requiresThoughtSignature: boolean;
  /** 当缺失真实签名时，是否允许使用哨兵兜底（gemini-3 允许；3.5 / flash-preview 必须真实签名） */
  allowsThoughtSignatureSentinel: boolean;
  /** 是否是经由 Gemini Wire 代理的 Claude 跨模型 */
  isClaudeCrossModel: boolean;
};

/** 解析 Gemini 家族模型及跨模型代理的特征矩阵 */
export function resolveGeminiModelQuirks(modelId: string): GeminiModelQuirks {
  const lower = modelId.toLowerCase();
  // Gemini 3 和 Gemini 4 家族在多轮 tool call 时均强制要求 thought_signature；
  // 缺签名打到 OpenAI 兼容或 native 端点均会 400 INVALID_ARGUMENT。
  const isGemini3Or4 = lower.includes("gemini-3") || lower.includes("gemini-4");
  const isStrictSignatureModel =
    lower.includes("gemini-3.5") || lower.includes("flash-preview");
  const isClaude = lower.includes("claude");

  return {
    requiresThoughtSignature: isGemini3Or4,
    allowsThoughtSignatureSentinel: isGemini3Or4 && !isStrictSignatureModel,
    isClaudeCrossModel: isClaude,
  };
}

/** Gemini 3 family gates the thought_signature requirement. (保持兼容别名) */
export function isGemini3Model(modelId: string): boolean {
  return resolveGeminiModelQuirks(modelId).requiresThoughtSignature;
}

// ---- Types ----

/**
 * Gemini Part 类型定义。
 *
 * 协议依据与工具图片投影策略说明：
 * 1. Google 官方 Protobuf 规范出处：
 *    `google/ai/generativelanguage/v1beta/content.proto`
 *    - `message Part` 的 payload 采用 `oneof data` 联合体：
 *      `text (1)`, `inline_data (2)`, `function_call (3)`, `function_response (4)`, `file_data (5)`。
 *    - `message FunctionResponse` 的字段为：
 *      `string name = 1; google.protobuf.Struct response = 2; string id = 3;`
 *      以及 `repeated FunctionResponsePart parts = 8`；而
 *      `FunctionResponsePart { FunctionResponseBlob inline_data = 1; ... }`
 *      —— 也就是说**协议本身支持**通过 `parts[].inline_data` 携带媒体。
 *      （此前的注释误称“无 inline_data”，已更正：见 googleapis 仓库
 *      `google/ai/generativelanguage/v1beta/content.proto` 第 642/166 行。）
 * 2. 混合 Part 与投影设计的保守选择：
 *    虽然 Gemini `Content` 允许 `repeated Part parts`，理论上一个 user turn 内部可以并列包含
 *    `function_response` 与 `inline_data`，但此种多模态混排在各类下游网关（如把 Gemini
 *    contents 反向映射回 Claude tool_result 的网关、第三方代理与各企业网关）上的兼容性
 *    未经官方端点实测验证，是否触发 400 属**兼容性未验证**（不是协议禁止）。
 *    因此采用保守选择：将工具图片通过 `projectOpenAiToolImages` 投影为紧随工具批次之后的
 *    合成 user 消息（或紧随其后的 user turn parts），既符合官方 Proto 结构，又规避了未知网关
 *    对混排 Part 的兼容性风险。
 */
export type GeminiPart =
  | { text: string }
  | {
      functionCall: {
        name: string;
        args: Record<string, unknown>;
        id?: string;
      };
      thoughtSignature?: string;
    }
  | { functionResponse: { name: string; response: { output: string }; id?: string } }
  | { inlineData: { mimeType: string; data: string } };

export type GeminiContent = { role: "user" | "model"; parts: GeminiPart[] };

export type GeminiFunctionDeclaration = {
  functionDeclarations: Array<{
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  }>;
};

// ---- Message conversion (OpenAI → Gemini) ----

function messageText(
  content: AgentRuntimeChatMessage["content"],
): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (part): part is { type: "text"; text: string } => part?.type === "text",
    )
    .map((part) => part.text)
    .join("\n")
    .trim();
}

function parseDataUrlToInlineData(
  url: string,
): { mimeType: string; data: string } | null {
  const match =
    /^data:([A-Za-z0-9.+-]+\/[A-Za-z0-9.+-]+);base64,([A-Za-z0-9+/=]*)$/.exec(
      url,
    );
  if (!match) return null;
  return { mimeType: match[1], data: match[2] };
}

function extractInlineDataParts(
  content: AgentRuntimeChatMessage["content"],
): { inlineData: { mimeType: string; data: string } }[] {
  if (!Array.isArray(content)) return [];
  const parts: { inlineData: { mimeType: string; data: string } }[] = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    if (part.type !== "image_url") continue;
    const url = (part as { image_url?: { url?: string } }).image_url?.url;
    if (typeof url !== "string" || !url.trim()) continue;
    const inline = parseDataUrlToInlineData(url);
    if (inline) parts.push({ inlineData: inline });
  }
  return parts;
}

/**
 * 提前过滤掉没有匹配 preceding assistant tool_calls 的孤立工具结果（orphaned tool messages）。
 *
 * 必须在 projectOpenAiToolImages() 之前执行：
 * 否则工具消息虽然后续被丢弃，其携带的图片却会被提前合成为 user 附件消息，
 * 并错误挂载到前一条不相关的 user 消息上。
 */
export function filterOrphanedToolMessages(
  messages: AgentRuntimeChatMessage[],
): AgentRuntimeChatMessage[] {
  if (!Array.isArray(messages)) return [];
  const result: AgentRuntimeChatMessage[] = [];
  let pendingFunctionCalls: Array<{ name: string; id: string }> = [];
  let toolCallIndex = 0;

  for (const raw of messages) {
    if (!raw || typeof raw !== "object" || !("role" in raw)) continue;
    const role = String((raw as { role: unknown }).role);

    if (role === "system") {
      result.push(raw);
      continue;
    }

    if (role === "user") {
      pendingFunctionCalls = [];
      result.push(raw);
      continue;
    }

    if (role === "assistant" || role === "model") {
      pendingFunctionCalls = [];
      const calls =
        "tool_calls" in raw && Array.isArray((raw as { tool_calls: unknown }).tool_calls)
          ? ((raw as { tool_calls: unknown[] }).tool_calls as AgentRuntimeToolCall[])
          : [];

      for (const call of calls) {
        if (!call || typeof call !== "object") continue;
        const name = call.function?.name || `tool_${++toolCallIndex}`;
        const id = typeof call.id === "string" ? call.id : "";
        pendingFunctionCalls.push({ name, id });
      }
      result.push(raw);
      continue;
    }

    if (role === "tool") {
      const toolCallId =
        "tool_call_id" in raw &&
        typeof (raw as { tool_call_id: unknown }).tool_call_id === "string"
          ? (raw as { tool_call_id: string }).tool_call_id
          : "";
      const rawName =
        "name" in raw &&
        typeof (raw as { name: unknown }).name === "string"
          ? (raw as { name: string }).name.trim()
          : "";
      const pendingIndex = pendingFunctionCalls.findIndex((p) =>
        toolCallId ? p.id === toolCallId : rawName ? p.name === rawName : true,
      );
      if (pendingIndex === -1) {
        // 孤立工具结果：前面没有未响应的 functionCall，丢弃
        continue;
      }
      pendingFunctionCalls.splice(pendingIndex, 1);
      result.push(raw);
      continue;
    }

    result.push(raw);
  }

  return result;
}

/**
 * Convert OpenAI-format messages to Gemini generateContent contents.
 *
 * Handles thoughtSignature replay:
 * - If a tool_call has a real thought_signature, it's attached to the
 *   functionCall part.
 * - If not, and attachSkipThoughtSignature is true, the sentinel is attached
 *   to the first functionCall part in each assistant turn (gemini-3 fallback).
 * - Subsequent functionCall parts in the same turn never get the sentinel
 *   (matches Gemini's native shape where only the first part carries it).
 */
export function convertOpenAiMessagesToGemini(
  messages: unknown[],
  options: {
    attachSkipThoughtSignature: boolean;
    supportsToolImages?: boolean;
    maxImagesPerRequest?: number;
  },
): { contents: GeminiContent[]; systemTexts: string[] } {
  const sanitizedMessages = filterOrphanedToolMessages(
    (messages ?? []) as AgentRuntimeChatMessage[],
  );
  const effectiveMessages = projectOpenAiToolImages(
    sanitizedMessages,
    options.supportsToolImages === true,
    options.maxImagesPerRequest,
  );
  const contents: GeminiContent[] = [];
  const systemTexts: string[] = [];
  let toolCallIndex = 0;
  let pendingFunctionCalls: Array<{ name: string; id: string }> = [];

  const pushOrMergeContent = (role: "user" | "model", parts: GeminiPart[]) => {
    if (parts.length === 0) return;
    const last = contents[contents.length - 1];
    if (last && last.role === role) {
      last.parts.push(...parts);
    } else {
      contents.push({ role, parts });
    }
  };

  const flushPendingFunctionCalls = () => {
    if (pendingFunctionCalls.length === 0) return;
    const dummyResponses: GeminiPart[] = pendingFunctionCalls.map(
      ({ name, id }) => ({
        functionResponse: {
          name,
          response: { output: "{}" },
          ...(id ? { id } : {}),
        },
      }),
    );
    pendingFunctionCalls = [];
    pushOrMergeContent("user", dummyResponses);
  };

  for (const raw of effectiveMessages) {
    if (!raw || typeof raw !== "object" || !("role" in raw)) continue;
    const role = String((raw as { role: unknown }).role);
    const content =
      "content" in raw ? (raw as { content: unknown }).content : null;

    if (role === "system") {
      const text = messageText(
        content as AgentRuntimeChatMessage["content"],
      );
      if (text) systemTexts.push(text);
      continue;
    }

    if (role === "user") {
      flushPendingFunctionCalls();
      const parts: GeminiPart[] = [];
      if (typeof content === "string") {
        const text = content.trim();
        if (text) parts.push({ text });
      } else if (Array.isArray(content)) {
        for (const part of content) {
          if (!part || typeof part !== "object") continue;
          if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
            parts.push({ text: part.text });
          } else if (part.type === "image_url") {
            const url = (part as { image_url?: { url?: string } }).image_url?.url;
            if (typeof url === "string" && url.trim()) {
              const inline = parseDataUrlToInlineData(url);
              if (inline) parts.push({ inlineData: inline });
            }
          }
        }
      }
      if (parts.length === 0) continue;
      pushOrMergeContent("user", parts);
      continue;
    }

    if (role === "assistant") {
      flushPendingFunctionCalls();
      const text = messageText(
        content as AgentRuntimeChatMessage["content"],
      );

      const toolCalls =
        "tool_calls" in raw &&
        Array.isArray((raw as { tool_calls: unknown }).tool_calls)
          ? ((raw as { tool_calls: AgentRuntimeToolCall[] }).tool_calls ?? [])
          : [];

      // Gemini 原生 generateContent 支持在同一个 model turn 内同时包含 text 和 functionCall。
      // 历史上的 commit (0cf98483c) 曾尝试用空 user 轮 `{ role: "user", parts: [{ text: "" }] }` 桥接，
      // 但 Google Gemini 网关会过滤掉空文本 user turn，导致连续两个 model turn 直接相撞，
      // 触发 HTTP 400 "Please ensure that function call turn comes immediately after a user turn..."。
      // 因此将 text 与 tool_calls 统一放入当前 model turn，由 pushOrMergeContent 保持标准 user ↔ model 交替。
      const parts: GeminiPart[] = [];
      if (text) {
        parts.push({ text });
      }

      for (const call of toolCalls) {
        const name = call?.function?.name?.trim();
        if (!name) continue;
        const id = call.id?.trim() || `${name}_${toolCallIndex++}`;
        pendingFunctionCalls.push({ name, id });

        const realSignature =
          typeof call.thought_signature === "string" &&
          call.thought_signature
            ? call.thought_signature
            : undefined;
        const isFirstFunctionCallPart = !parts.some(
          (p) => "functionCall" in p,
        );
        const signature =
          realSignature ??
          (options.attachSkipThoughtSignature && isFirstFunctionCallPart
            ? SKIP_THOUGHT_SIGNATURE
            : undefined);

        const part: GeminiPart = {
          functionCall: {
            name,
            args: parseToolArgs(call.function?.arguments),
            ...(id ? { id } : {}),
          },
          ...(signature ? { thoughtSignature: signature } : {}),
        };
        parts.push(part);
      }
      pushOrMergeContent("model", parts);
      continue;
    }

    if (role === "tool") {
      const toolCallId =
        "tool_call_id" in raw &&
        typeof (raw as { tool_call_id: unknown }).tool_call_id === "string"
          ? (raw as { tool_call_id: string }).tool_call_id
          : "";
      const rawName =
        "name" in raw &&
        typeof (raw as { name: unknown }).name === "string"
          ? (raw as { name: string }).name.trim()
          : "";
      // A tool result is only valid immediately after its matching function
      // call. Partial syncs and retries can leave orphaned/duplicate tool
      // messages in TUI history; forwarding them creates a Gemini user turn
      // with no preceding functionCall and Cloud Code Assist rejects it.
      const pendingIndex = pendingFunctionCalls.findIndex((p) =>
        toolCallId ? p.id === toolCallId : rawName ? p.name === rawName : true,
      );
      if (pendingIndex === -1) continue;
      const [{ name, id }] = pendingFunctionCalls.splice(pendingIndex, 1);

      const output =
        messageText(content as AgentRuntimeChatMessage["content"]) || "{}";
      pushOrMergeContent("user", [
        {
          functionResponse: {
            name,
            response: { output },
            // 保留 OpenAI tool_call_id：Gemini 网关把
            // Gemini contents 转成 Claude messages 时需要 functionResponse →
            // tool_result 的 tool_use_id；缺 id 时网关报
            // "tool_result.tool_use_id: Field required"（HTTP 400）。
            ...(id ? { id } : {}),
          },
        },
      ]);
    }
  }

  flushPendingFunctionCalls();

  // Gemini API 约束：contents 数组必须以 user 角色起始。
  // 若传入的历史消息首条为 assistant（例如历史摘要 projectDialogHistoryWithSummary 截断至
  // assistant tool_call，或 preset 初始化时），contents[0] 为 model。若该 model 轮包含 functionCall，
  // Google Cloud Code Assist / Gemini 原生网关会校验失败并返回 HTTP 400：
  // "Please ensure that function call turn comes immediately after a user turn or after a function response turn."。
  // 此处在前置自动注入占位 user 轮，确保交替状态机与首轮约束始终满足。
  if (contents.length > 0 && contents[0]?.role === "model") {
    contents.unshift({
      role: "user",
      parts: [{ text: "Continue the conversation." }],
    });
  }

  return { contents, systemTexts };
}

function parseToolArgs(raw: unknown): Record<string, unknown> {
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // fall through
    }
  }
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

/**
 * Gemini Schema 是 JSON Schema 的严格子集：oneOf/anyOf/allOf、const、
 * additionalProperties、type 数组等构造一概不支持。透传会导致 declaration
 * 被拒（单工具场景 HTTP 400）或调用期校验失败——模型发起的函数调用被
 * 端点丢弃，finishReason=MALFORMED_FUNCTION_CALL 且无 parts（2026-09-05
 * 生产实证：收藏 OAuth agent 全天「模型连续返回空消息」熔断的根因）。
 * 递归净化：只拷贝 Gemini 认识的字段（构造上等价于允许清单），
 * 组合子（oneOf/anyOf/allOf/const/type 数组）归并为宽松 schema。
 */
function sanitizeGeminiSchemaNode(
  node: unknown,
  active?: WeakSet<object>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!node || typeof node !== "object" || Array.isArray(node)) {
    return { type: "string" };
  }
  // 循环引用防护：当前递归路径上再次遇到同一节点 → 安全兜底，不再下钻
  // （schema 以 unknown 传入，不保证来自可序列化 JSON；CLI 本地路径可能
  // 传入运行时构造的自引用对象）。
  if (active?.has(node)) {
    return { type: "object", description: "(circular schema reference)" };
  }
  const seen = active ?? new WeakSet<object>();
  seen.add(node);
  try {
    return sanitizeGeminiSchemaNodeInner(node as Record<string, unknown>, out, seen);
  } finally {
    seen.delete(node);
  }
}

/** 记录 sanitize 后节点的原始 enum 取值（合并 oneOf 同名属性时需要原值而非已降级的输出）。 */
type EnumMeta = { values: unknown[]; baseDescription?: string };
const enumMetaByNode = new WeakMap<object, EnumMeta>();

function enumMetaOf(node: unknown): EnumMeta | undefined {
  return node && typeof node === "object"
    ? enumMetaByNode.get(node)
    : undefined;
}

/** 原始 enum 取值：enum 优先，否则 const 转出的单值数组。 */
function rawEnumValues(src: Record<string, unknown>): unknown[] | undefined {
  if (Array.isArray(src.enum) && src.enum.length > 0) return src.enum;
  if ("const" in src && src.const !== undefined) return [src.const];
  return undefined;
}

/**
 * Gemini function_declarations 的 enum 只接受字符串，非字符串会 400；但 String()
 * 化会伪造出原 schema 不允许的值（`null` → 字符串 `"null"`），故非字符串一律降级
 * 为 description 里的取值说明。
 * - 全字符串：原样保留；
 * - 全 number/boolean：丢弃 enum，把取值追加到 description 末尾（模型仍可见约束）；
 * - 混合：同样丢弃结构化 enum，把原值以 JSON 表示追加到 description。
 */
function geminiEnumFields(
  values: unknown[],
  baseDescription: string | undefined,
): { enum?: string[]; description?: string } {
  if (values.every((v) => typeof v === "string")) {
    // 去重（保持顺序）：oneOf/anyOf 同名属性合并后可能带入重复字面量
    return {
      enum: [...new Set(values as string[])],
      description: baseDescription,
    };
  }
  if (values.every((v) => typeof v === "number" || typeof v === "boolean")) {
    const allowed = [...new Set(values.map((v) => String(v)))].join(", ");
    const note = `(allowed: ${allowed})`;
    return {
      description: baseDescription ? `${baseDescription} ${note}` : note,
    };
  }
  // 混合类型（如 ["string","null"]、[1,"auto"]）：不得 String() 化——那会把 null
  // 变成含义不同的字符串 "null"，凭空新增原 schema 不允许的取值。与纯数值/布尔分支
  // 一致：去掉结构化 enum，改为在 description 里保留原值的 JSON 表示（约束降级，
  // 但不伪造一个含义不同的硬 enum）。
  const allowed = [...new Set(values.map(geminiEnumLiteral))].join(", ");
  const note = `(allowed: ${allowed})`;
  return {
    description: baseDescription ? `${baseDescription} ${note}` : note,
  };
}

/**
 * description 中的取值表示：统一用 JSON 字面量，使字符串 `"x"` 与字面量 `x`、
 * 字符串 `"null"` 与 JSON `null` 在文本上可区分。
 */
function geminiEnumLiteral(value: unknown): string {
  const json = JSON.stringify(value);
  return json === undefined ? String(value) : json;
}

function applyGeminiEnum(
  out: Record<string, unknown>,
  fields: { enum?: string[]; description?: string },
): void {
  if (fields.enum) out.enum = fields.enum;
  if (fields.description !== undefined) out.description = fields.description;
}

function sanitizeGeminiSchemaNodeInner(
  src: Record<string, unknown>,
  out: Record<string, unknown>,
  seen: WeakSet<object>,
): Record<string, unknown> {

  // type 数组（["string","null"]）→ 首个非 null 类型 + nullable
  if (Array.isArray(src.type)) {
    const firstNonNull = src.type.find((t) => t !== "null");
    if (typeof firstNonNull === "string") out.type = firstNonNull;
    out.nullable = true;
  } else if (typeof src.type === "string") {
    out.type = src.type === "null" ? "string" : src.type;
    if (src.type === "null") out.nullable = true;
  }

  if (typeof src.description === "string") out.description = src.description;
  if (typeof src.minimum === "number") out.minimum = src.minimum;
  if (typeof src.maximum === "number") out.maximum = src.maximum;
  if (src.nullable === true) out.nullable = true;
  // enum / const（Gemini 无 const）→ 仅字符串 enum，非字符串见 geminiEnumFields
  const enumValues = rawEnumValues(src);
  if (enumValues) {
    const baseDescription =
      typeof src.description === "string" ? src.description : undefined;
    enumMetaByNode.set(out, { values: enumValues, baseDescription });
    applyGeminiEnum(out, geminiEnumFields(enumValues, baseDescription));
    // Gemini 要求带 enum 的 schema 节点 type 必须为 string；Valibot v.picklist /
    // 裸 const/enum 节点省略 type，若不在此补齐，末尾兜底会错误标成 type: "object"。
    if (out.enum && typeof out.type !== "string") {
      out.type = "string";
    }
  }

  if (src.type === "null") {
    out.description = [out.description, "null only"].filter(Boolean).join("\n");
  }

  // oneOf/anyOf：标量联合放宽冲突约束；对象变体保持既有归并行为
  const variantBranches = [
    ...(Array.isArray(src.oneOf) ? src.oneOf : []),
    ...(Array.isArray(src.anyOf) ? src.anyOf : []),
  ];
  if (variantBranches.length > 0) {
    const rawBranches = variantBranches.map((branch): Record<string, unknown> =>
      branch && typeof branch === "object" && !Array.isArray(branch) ? branch : {},
    );
    const allSanitized = variantBranches.map((branch) =>
      sanitizeGeminiSchemaNode(branch, seen),
    );
    // null 必须先于标量/对象分流摘除，且两条路径都传播 nullable。
    if (rawBranches.some((branch, index) =>
      branch.type === "null" || allSanitized[index]?.nullable === true ||
      rawEnumValues(branch)?.includes(null),
    )) out.nullable = true;
    const nonNullIndices = rawBranches.flatMap((branch, index) =>
      branch.type === "null" ? [] : [index],
    );
    const branches = nonNullIndices.map((index) => rawBranches[index]!);
    const sanitizedBranches = nonNullIndices.map((index) => allSanitized[index]!);
    const inferType = (branch: Record<string, unknown>): string | undefined => {
      if (typeof branch.type === "string") return branch.type;
      const values = rawEnumValues(branch)?.filter((value) => value !== null);
      if (!values?.length) return undefined;
      if (values.every((value) => typeof value === "number")) {
        return values.every((value) => Number.isInteger(value)) ? "integer" : "number";
      }
      if (values.every((value) => typeof value === "boolean")) return "boolean";
      if (values.every((value) => typeof value === "string")) return "string";
      return undefined;
    };
    const candidateTypes = (branch: Record<string, unknown>, active = new Set<object>()): string[] => {
      if (active.has(branch)) return [];
      active.add(branch);
      const nested = [branch.oneOf, branch.anyOf].flatMap((value) => Array.isArray(value) ? value : []);
      const type = inferType(branch);
      const types = [
        ...(type && type !== "null" ? [type] : []),
        ...nested.flatMap((value) => value && typeof value === "object"
          ? candidateTypes(value, active) : []),
      ];
      active.delete(branch);
      return types;
    };
    const unconstrainedBranch = branches.some((branch) =>
      branch.type === undefined && rawEnumValues(branch) === undefined &&
      branch.properties === undefined && branch.oneOf === undefined &&
      branch.anyOf === undefined && branch.allOf === undefined && branch.$ref === undefined,
    );
    if (sanitizedBranches.every((branch) =>
      branch.properties === undefined && branch.required === undefined,
    )) {
      const types = [...new Set(branches.flatMap((branch) => candidateTypes(branch)))];
      const first = sanitizedBranches[0] ?? {};
      const baseDescription = typeof out.description === "string"
        ? out.description
        : typeof branches[0]?.description === "string" ? branches[0].description : undefined;
      // Gemini 没有联合类型：混合类型仍选首个候选并在 description 列出全部类型。
      // 单一 type 必然排除另一支，但拒绝转换会让整个工具不可用，代价更大。
      const scalar: Record<string, unknown> = {
        ...first,
        type: types.length > 0 && types.every((type) => type === "integer" || type === "number")
          ? (types.includes("number") ? "number" : "integer")
          : types[0] ?? "string",
        ...out,
      };
      delete scalar.description;
      if (baseDescription !== undefined) scalar.description = baseDescription;
      // 父节点 enum 是联合之外的独立约束，不可被分支候选替换。
      if (!enumValues) {
        delete scalar.enum;
        const values = branches.flatMap((branch, index) =>
          rawEnumValues(branch) ?? enumMetaOf(sanitizedBranches[index])?.values ?? [],
        );
        const allEnum = branches.length > 0 && branches.every((branch, index) =>
          rawEnumValues(branch) !== undefined || enumMetaOf(sanitizedBranches[index]) !== undefined,
        );
        if (values.length > 0) {
          if (allEnum) {
            if (typeof out.type !== "string") {
              scalar.type = inferType({ enum: values }) ?? "string";
            }
            applyGeminiEnum(scalar, geminiEnumFields(values, baseDescription));
            enumMetaByNode.set(out, { values, baseDescription });
          } else {
            scalar.description = [baseDescription,
              `Candidates: ${[...new Set(values.map(geminiEnumLiteral))].join(", ")}`,
            ].filter(Boolean).join("\n");
          }
        }
      }
      const conflictingRanges: Record<string, unknown>[] = [];
      for (const key of ["minimum", "maximum", "minLength", "maxLength"]) {
        if (typeof src[key] === "number") {
          scalar[key] = src[key];
          continue;
        }
        const values = branches.map((branch) => branch[key]).filter((value) => typeof value === "number");
        if (values.length !== branches.length || new Set(values).size > 1) {
          delete scalar[key];
          if (values.length > 0 && conflictingRanges.length === 0) {
            conflictingRanges.push(...branches.map((branch) => Object.fromEntries(
              ["minimum", "maximum", "minLength", "maxLength"].flatMap((name) =>
                typeof branch[name] === "number" ? [[name, branch[name]]] : [],
              ),
            )));
          }
        } else if (values.length > 0) scalar[key] = values[0];
      }
      if (conflictingRanges.length > 0) {
        scalar.description = [scalar.description,
          `Original ranges: ${conflictingRanges.map((range) => JSON.stringify(range)).join(" | ")}`,
        ].filter(Boolean).join("\n");
      }
      // items 必须在所有分支中深度相等；比较原始 schema，避免 sanitize 抹去差异。
      const stableValue = (value: unknown): unknown => {
        if (Array.isArray(value)) return value.map(stableValue);
        if (value && typeof value === "object") return Object.fromEntries(
          Object.keys(value).sort().map((key) => [key, stableValue((value as Record<string, unknown>)[key])]),
        );
        return value;
      };
      if (src.items === undefined && branches.some((branch) => branch.items !== undefined)) {
        const firstItems = branches[0]?.items;
        const sameItems = firstItems !== undefined && branches.every((branch) =>
          branch.items !== undefined &&
          JSON.stringify(stableValue(branch.items)) === JSON.stringify(stableValue(firstItems)),
        );
        if (!sameItems) {
          const itemTypes = branches.map((branch) => {
            const items = branch.items;
            return items && typeof items === "object" && !Array.isArray(items)
              ? (items as Record<string, unknown>).type : undefined;
          });
          const commonType = itemTypes[0];
          const fallbackType = typeof commonType === "string" &&
            ["string", "integer", "number", "boolean", "object", "array"].includes(commonType) &&
            itemTypes.every((type) => type === commonType) ? commonType : "string";
          scalar.items = fallbackType === "array"
            ? { type: "array", items: { type: "string" } } : { type: fallbackType };
          scalar.description = [scalar.description,
            `Original items: ${branches.map((branch) => branch.items === undefined
              ? "unconstrained" : geminiEnumLiteral(branch.items)).join(" | ")}`,
          ].filter(Boolean).join("\n");
        }
      }
      // pattern/format 尚不在输出白名单；即使各分支相同，也必须留下原值和来源。
      const originalConstraints = branches.map((branch) => Object.fromEntries(
        ["pattern", "format"].flatMap((key) => branch[key] !== undefined ? [[key, branch[key]]] : []),
      ));
      if (originalConstraints.some((constraints) => Object.keys(constraints).length > 0)) {
        scalar.description = [scalar.description,
          `Original constraints: ${originalConstraints.map((value) => JSON.stringify(value)).join(" | ")}`,
        ].filter(Boolean).join("\n");
      }
      // 嵌套联合的降级说明不能随外层首分支 description 的重建而消失。
      for (let index = 0; index < branches.length; index++) {
        if ((branches[index]!.oneOf || branches[index]!.anyOf) && sanitizedBranches[index]!.description) {
          scalar.description = [scalar.description,
            `Branch ${index + 1}: ${sanitizedBranches[index]!.description}`,
          ].filter(Boolean).join("\n");
        }
      }
      if (types.length > 1) {
        scalar.description = [scalar.description, `One of: ${types.join(" | ")}`]
          .filter(Boolean).join("\n");
      }
      if (branches.length === 0) {
        scalar.description = [scalar.description, "null only"].filter(Boolean).join("\n");
      } else if (branches.some((branch) => inferType(branch) === undefined && rawEnumValues(branch)?.some((value) => value !== null))) {
        scalar.description = [scalar.description, "Mixed enum types; using a fallback type"]
          .filter(Boolean).join("\n");
      }
      Object.assign(out, scalar);
    } else {
      const mergedProperties: Record<string, unknown> = {};
      let requiredIntersection: string[] | undefined;
      for (const sanitized of sanitizedBranches) {
        const branchProperties = (sanitized.properties as Record<string, unknown>) ?? {};
        for (const [key, value] of Object.entries(branchProperties)) {
          const previous = mergedProperties[key];
          // 同名属性：enum 收并集（典型：各分支用 const 区分变体），其余后者覆盖
          const prevMeta = enumMetaOf(previous);
          const nextMeta = enumMetaOf(value);
          if (prevMeta && nextMeta) {
            // 同一规则：原始取值取并集后重新规范化（非字符串取值 → description 标注）
            const values = [...prevMeta.values, ...nextMeta.values];
            const baseDescription =
              nextMeta.baseDescription ?? prevMeta.baseDescription;
            const node: Record<string, unknown> = {
              ...(value as Record<string, unknown>),
            };
            delete node.enum;
            delete node.description;
            applyGeminiEnum(node, geminiEnumFields(values, baseDescription));
            enumMetaByNode.set(node, { values, baseDescription });
            mergedProperties[key] = node;
          } else {
            mergedProperties[key] = value;
          }
        }
        const branchRequired = Array.isArray(sanitized.required)
          ? (sanitized.required as string[])
          : [];
        requiredIntersection =
          requiredIntersection === undefined
            ? [...branchRequired]
            : requiredIntersection.filter((r) => branchRequired.includes(r));
      }
      const combinedProperties = {
        ...((out.properties as Record<string, unknown>) ?? {}),
        ...mergedProperties,
      };
      out.properties = Object.fromEntries(
        Object.keys(combinedProperties)
          .sort()
          .map((key) => [key, combinedProperties[key]]),
      );
      if (requiredIntersection !== undefined && requiredIntersection.length > 0) {
        out.required = requiredIntersection;
      }
      if (typeof out.type !== "string") out.type = "object";
      // 纯对象变体保持原输出；只有混入非对象候选时才补充有损降级说明。
      if (sanitizedBranches.some((branch) => branch.properties === undefined)) {
        const types = [...new Set(branches.flatMap((branch) =>
          branch.properties !== undefined ? ["object"] : candidateTypes(branch),
        ))].sort();
        if (rawBranches.some((branch) => branch.type === "null")) types.push("null");
        out.description = [out.description,
          `One of: ${types.join(" | ")}. This declaration represents only one branch of the union; other candidates are not structurally represented.`,
        ].filter(Boolean).join("\n");
      }
    }
    if (unconstrainedBranch) {
      out.description = [out.description,
        "An unconstrained branch accepts any JSON value (any value, including null). This declaration uses a fallback type and cannot express the full union.",
      ].filter(Boolean).join("\n");
      if (src.type === undefined) out.nullable = true;
    }
  }
  // allOf → 浅合并（后者覆盖前者：同名属性/嵌套节点整体替换），required 并集
  if (Array.isArray(src.allOf)) {
    for (const branch of src.allOf) {
      const sanitized = sanitizeGeminiSchemaNode(branch, seen);
      // 标量 allOf 不应凭空生成 properties；对象路径维持既有行为。
      if (out.type === undefined || out.type === "object" || out.properties || sanitized.properties) {
        const merged = {
          ...((out.properties as Record<string, unknown>) ?? {}),
          ...((sanitized.properties as Record<string, unknown>) ?? {}),
        };
        out.properties = Object.fromEntries(
          Object.keys(merged)
            .sort()
            .map((key) => [key, merged[key]]),
        );
      }
      if (Array.isArray(sanitized.required)) {
        out.required = [
          ...new Set([
            ...((out.required as string[]) ?? []),
            ...((sanitized.required as string[]) ?? []),
          ]),
        ];
      }
    }
    if (typeof out.type !== "string") out.type = "object";
  }

  if (src.properties && typeof src.properties === "object") {
    const rawProperties = src.properties as Record<string, unknown>;
    const properties: Record<string, unknown> = {};
    for (const key of Object.keys(rawProperties).sort()) {
      properties[key] = sanitizeGeminiSchemaNode(rawProperties[key], seen);
    }
    out.properties = properties;
    if (typeof out.type !== "string") out.type = "object";
  }
  if (Array.isArray(src.required)) {
    const properties = (out.properties ?? {}) as Record<string, unknown>;
    const required = [...new Set(src.required as unknown[])].filter(
      (r): r is string => typeof r === "string" && r in properties,
    );
    if (required.length > 0) out.required = required;
  }
  if (src.items !== undefined) {
    out.items = sanitizeGeminiSchemaNode(src.items, seen);
    if (typeof out.type !== "string") out.type = "array";
  }
  if (typeof out.type !== "string") out.type = "object";
  // 2026-11-01: Gemini 真机对缺少 items 的 array 返回 400 INVALID_ARGUMENT。
  if (out.type === "array" && !out.items) out.items = { type: "string" };
  // object 缺少 properties 是否会被 Gemini 拒绝尚未验证，维持既有行为。
  if (out.type !== "object" && !out.properties) {
    const dropped = Object.fromEntries(["minLength", "maxLength", "pattern", "format"].flatMap((key) =>
      src[key] !== undefined && out[key] === undefined ? [[key, src[key]]] : [],
    ));
    if (Object.keys(dropped).length > 0) out.description = [out.description,
      `Original constraints: ${JSON.stringify(dropped)}`,
    ].filter(Boolean).join("\n");
  }
  return out;
}

/**
 * Convert OpenAI-format tools to Gemini functionDeclarations.
 */
export function convertOpenAiToolsToGemini(
  tools: unknown[] | undefined,
): GeminiFunctionDeclaration[] | undefined {
  if (!Array.isArray(tools) || tools.length === 0) return undefined;
  const declarations: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  }[] = [];
  for (const tool of tools) {
    if (!tool || typeof tool !== "object" || !("function" in tool)) continue;
    const fn = (tool as { function: Record<string, unknown> }).function;
    const name = typeof fn.name === "string" ? fn.name : "";
    if (!name) continue;
    declarations.push({
      name,
      description: typeof fn.description === "string" ? fn.description : "",
      parameters: sanitizeGeminiSchemaNode(
        fn.parameters ?? { type: "object", properties: {} },
      ),
    });
  }
  if (declarations.length === 0) return undefined;
  // 按工具名确定性排序，避免调用方拼接工具顺序抖动破坏 Gemini Implicit Caching 前缀。
  declarations.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return [{ functionDeclarations: declarations }];
}

// ---- Response accumulation (Gemini SSE → OpenAI tool_calls) ----

export type GeminiChunkAccumulatorOptions = {
  onTextDelta?: (chunk: string) => void;
  onReasoningDelta?: (chunk: string) => void;
};

/**
 * Provider-neutral Gemini decode event：Gemini native generateContent 流解码产生的
 * 语义事件，供 platform native / custom native / image 等路径共用。
 *
 * thought_signature 不单独建事件：它附着在 tool_call.toolCall.thought_signature
 * （AgentRuntimeToolCall）与 accumulator 的 pendingThoughtSignature 上，
 * 捕获/回放/哨兵语义见「Thought Signature 签名不变式」。
 */
export type GeminiDecodeEvent =
  | { kind: "text"; text: string }
  | { kind: "reasoning"; text: string }
  | { kind: "tool_call"; toolCall: AgentRuntimeToolCall }
  | { kind: "usage"; usage: Record<string, unknown> }
  | { kind: "finish"; reason?: string };

export type GeminiAccumulatorState = {
  text: string;
  toolCalls: AgentRuntimeToolCall[];
  usage?: Record<string, unknown>;
  pendingThoughtSignature?: string;
  /** 最后一个 chunk 的 candidate.finishReason（原始 Gemini 枚举，如 MAX_TOKENS/STOP）。 */
  finishReason?: string;
  /** thought part 思考文本累积；reasoning-only 空轮与截断兜底都依赖它。 */
  reasoning: string;
  /** Provider-native semantic events, preserved before the compatibility facade. */
  events: GeminiDecodeEvent[];
};

export function createGeminiAccumulatorState(): GeminiAccumulatorState {
  return {
    text: "",
    toolCalls: [],
    reasoning: "",
    events: [],
  };
}

/**
 * Apply a single Gemini SSE chunk to the accumulator state, invoking stream callbacks.
 */
export function applyGeminiChunk(
  chunk: unknown,
  state: GeminiAccumulatorState,
  options?: GeminiChunkAccumulatorOptions,
): void {
  if (!chunk || typeof chunk !== "object") return;
  const response: Record<string, unknown> =
    "response" in chunk && chunk.response && typeof chunk.response === "object"
      ? (chunk.response as Record<string, unknown>)
      : (chunk as Record<string, unknown>);

  if (
    "usageMetadata" in response &&
    response.usageMetadata &&
    typeof response.usageMetadata === "object"
  ) {
    const meta = response.usageMetadata as Record<string, unknown>;
    const hasPromptTokenCount =
      typeof meta.promptTokenCount === "number" &&
      Number.isFinite(meta.promptTokenCount);
    const hasCachedContentTokenCount =
      typeof meta.cachedContentTokenCount === "number" &&
      Number.isFinite(meta.cachedContentTokenCount);
    const prompt = hasPromptTokenCount ? (meta.promptTokenCount as number) : 0;
    const candidates =
      typeof meta.candidatesTokenCount === "number"
        ? meta.candidatesTokenCount
        : 0;
    const total =
      typeof meta.totalTokenCount === "number"
        ? meta.totalTokenCount
        : prompt + candidates;
    // Gemini implicit context caching: cachedContentTokenCount is a subset of
    // promptTokenCount, matching our canonical `input_tokens` = total-input
    // semantics (normalizeUsage reads cache_read_input_tokens directly).
    // 上游返回有效 usageMetadata（提供了 promptTokenCount 或 cachedContentTokenCount）时，
    // 必须显式写入 cache_read_input_tokens（0 或正整数），避免下游把「真实 0 命中」
    // 误判成 null（未知）。
    const clampedPrompt = Math.max(0, Math.floor(prompt));
    const cached = hasCachedContentTokenCount
      ? // cached ⊆ prompt；对畸形上游防御性钳位，避免 cache_read > input 破坏归一化与计费
        Math.min(
          Math.max(0, Math.floor(meta.cachedContentTokenCount as number)),
          clampedPrompt,
        )
      : 0;
    const thoughts =
      typeof meta.thoughtsTokenCount === "number"
        ? meta.thoughtsTokenCount
        : Array.isArray(meta.candidatesTokensDetails) &&
            typeof (meta.candidatesTokensDetails[0] as any)?.tokensCount === "number"
          ? (meta.candidatesTokensDetails[0] as any).tokensCount
          : undefined;
    state.usage = {
      prompt_tokens: prompt,
      completion_tokens: candidates,
      total_tokens: total,
      ...(hasPromptTokenCount || hasCachedContentTokenCount
        ? { cache_read_input_tokens: cached }
        : {}),
      ...(thoughts !== undefined
        ? {
            completion_tokens_details: {
              reasoning_tokens: thoughts,
            },
          }
        : {}),
    };
    state.events.push({ kind: "usage", usage: state.usage });
  }

  const candidates = Array.isArray(response.candidates)
    ? response.candidates
    : [];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object") continue;
    const candidateFinishReason = (candidate as { finishReason?: unknown })
      .finishReason;
    if (
      typeof candidateFinishReason === "string" &&
      candidateFinishReason.trim()
    ) {
      // 上游收尾原因必须透传：thinking 模型把输出预算耗在思考上时，上游是
      // MAX_TOKENS 截断，丢掉它会让空轮被误判成 empty_completion（循环反复
      // repair 后熔断成「模型连续返回空消息」）。多次出现取最后一次。
      state.finishReason = candidateFinishReason.trim();
      state.events.push({ kind: "finish", reason: state.finishReason });
    }
    const parts = Array.isArray(
      (candidate as { content?: { parts?: unknown[] } }).content?.parts,
    )
      ? (candidate as { content: { parts: unknown[] } }).content.parts
      : [];
    for (const part of parts) {
      if (!part || typeof part !== "object") continue;
      const partSignature = (part as { thoughtSignature?: unknown })
        .thoughtSignature;
      const isThought = Boolean((part as { thought?: boolean }).thought);
      if (
        "text" in part &&
        typeof (part as { text: unknown }).text === "string"
      ) {
        const piece = (part as { text: string }).text;
        if (!isThought) {
          state.text += piece;
          if (piece) {
            state.events.push({ kind: "text", text: piece });
            if (options?.onTextDelta) options.onTextDelta(piece);
          }
        } else {
          state.reasoning += piece;
          if (piece) {
            state.events.push({ kind: "reasoning", text: piece });
            if (options?.onReasoningDelta) options.onReasoningDelta(piece);
          }
        }
      }
      // Capture thoughtSignature from thought parts (gemini-3-flash-preview)
      if (
        isThought &&
        typeof partSignature === "string" &&
        partSignature
      ) {
        state.pendingThoughtSignature = partSignature;
      }
      if (
        "functionCall" in part &&
        (part as { functionCall: unknown }).functionCall
      ) {
        const call = (part as { functionCall: Record<string, unknown> })
          .functionCall;
        const name = typeof call.name === "string" ? call.name : "tool";
        const id =
          typeof call.id === "string"
            ? call.id
            : `${name}_${state.toolCalls.length}`;
        const argsObj =
          call.args && typeof call.args === "object"
            ? (call.args as Record<string, unknown>)
            : {};
        const resolvedSignature =
          typeof partSignature === "string" && partSignature
            ? partSignature
            : state.pendingThoughtSignature;
        state.pendingThoughtSignature = undefined;
        const toolCall = {
          id,
          type: "function" as const,
          function: { name, arguments: JSON.stringify(argsObj) },
          ...(typeof resolvedSignature === "string" && resolvedSignature
            ? { thought_signature: resolvedSignature }
            : {}),
        };
        state.toolCalls.push(toolCall);
        state.events.push({ kind: "tool_call", toolCall });
      }
    }
  }
}

/**
 * Accumulate Gemini generateContent SSE chunks into text + tool_calls.
 *
 * Captures thoughtSignature from:
 * 1. functionCall part's own thoughtSignature field
 * 2. Preceding thought part's thoughtSignature (gemini-3-flash-preview pattern)
 *
 * The pending signature from a thought part is passed to the immediately
 * following functionCall part, then cleared.
 */
export function accumulateGeminiChunks(
  chunks: unknown[],
  options?: GeminiChunkAccumulatorOptions,
): {
  text: string;
  toolCalls: AgentRuntimeToolCall[];
  usage?: Record<string, unknown>;
  finishReason?: string;
  reasoningContent?: string;
  events: GeminiDecodeEvent[];
} {
  const state = createGeminiAccumulatorState();
  for (const chunk of chunks) {
    applyGeminiChunk(chunk, state, options);
  }
  return {
    text: state.text,
    toolCalls: state.toolCalls,
    usage: state.usage,
    finishReason: state.finishReason,
    reasoningContent: state.reasoning,
    events: state.events,
  };
}

/**
 * Streamingly accumulate Gemini generateContent SSE chunks from an async iterable.
 */
export async function accumulateGeminiStream(
  stream: AsyncIterable<unknown>,
  options?: GeminiChunkAccumulatorOptions,
): Promise<{
  text: string;
  toolCalls: AgentRuntimeToolCall[];
  usage?: Record<string, unknown>;
  finishReason?: string;
  reasoningContent?: string;
  events: GeminiDecodeEvent[];
}> {
  const state = createGeminiAccumulatorState();
  for await (const chunk of stream) {
    applyGeminiChunk(chunk, state, options);
  }
  return {
    text: state.text,
    toolCalls: state.toolCalls,
    usage: state.usage,
    finishReason: state.finishReason,
    reasoningContent: state.reasoning,
    events: state.events,
  };
}

// ---- Route decision + request builder (shared by all three paths) ----

/**
 * 判断是否应该走 Gemini native generateContent 路径。
 * 三条路径（loopUpstream / chatHandler / localRuntimeAdapter）共用此判断，
 * 避免路由条件分散在三处导致不一致。
 *
 * 条件：provider=google + Gemini 3 系列 + 非 image 模型 + 请求包含 tools。
 * Image 模型优先级更高（由 isGoogleNativeImageModel 单独判断）。
 */
export function shouldUseGeminiNativeToolRoute(
  provider: string,
  model: string,
  tools: unknown[] | undefined,
  isImageModel: (model: string) => boolean,
): boolean {
  // 平台托管的 Gemini 3/4 模型在 d1946eba4 起收敛到 provider="nolo"，
  // 必须与 provider="google" 同样走 native generateContent 以支持 thought_signature 与 schema 清洗。
  const isGoogleOrHostedProvider = provider === "google" || provider === "nolo";
  return (
    isGoogleOrHostedProvider &&
    !isImageModel(model) &&
    isGemini3Model(model) &&
    Array.isArray(tools) &&
    tools.length > 0
  );
}

/**
 * 构建 Gemini generateContent 请求体（含 tools + thoughtSignature 回放）。
 * server native / custom native / CLI native 共用。
 */
export function buildGeminiGenerateContentRequest(args: {
  messages: unknown[];
  tools?: unknown[];
  maxTokens?: number;
  temperature?: number;
  attachSkipThoughtSignature: boolean;
  supportsToolImages?: boolean;
  toolImagePolicy?: ToolImagePolicyInput;
}): Record<string, unknown> {
  const toolImagePolicy = resolveToolImagePolicy(args.toolImagePolicy ?? {
    routeKind: "gemini-native",
    hasVision: args.supportsToolImages,
    legacySupportsToolImages: args.supportsToolImages ?? false,
  });

  const { contents, systemTexts } = convertOpenAiMessagesToGemini(
    args.messages,
    {
      attachSkipThoughtSignature: args.attachSkipThoughtSignature,
      supportsToolImages: toolImagePolicy.supportsToolImages,
      maxImagesPerRequest: toolImagePolicy.maxImagesPerRequest,
    },
  );

  // 稳定前缀（systemInstruction / tools / toolConfig）置于逐轮增长的 contents 之前，
  // 保持序列化 JSON 前缀对隐式上下文缓存一致。
  const request: Record<string, unknown> = {};

  if (systemTexts.length > 0) {
    request.systemInstruction = {
      role: "user",
      parts: systemTexts.map((text) => ({ text })),
    };
  }

  const toolsResult = convertOpenAiToolsToGemini(args.tools);
  if (toolsResult) {
    request.tools = toolsResult;
    // AUTO 而非 VALIDATED：Gemini Schema proto 是 JSON Schema 严格子集
    // （oneOf/anyOf/const/type 数组在线格式无法表达），sanitizeGeminiSchemaNode
    // 必然有损。VALIDATED 用这份失真 schema 校验模型 args 会偶发误拒 →
    // MALFORMED_FUNCTION_CALL 502 且 retryable=false（整条 run 崩）。
    // AUTO 放弃上游 schema 校验；host 侧当前保留 JSON 合法性、工具 allowlist、
    // policy/actionGate 与工具实现自身的参数检查，统一的原始-schema 校验待补
    // （chatHandler 路径的 executeToolCall 不做 schema 校验）。
    request.toolConfig = { functionCallingConfig: { mode: "AUTO" } };
  }

  request.contents = contents;

  const generationConfig: Record<string, unknown> = {};
  if (typeof args.maxTokens === "number" && args.maxTokens > 0) {
    generationConfig.maxOutputTokens = args.maxTokens;
  }
  if (typeof args.temperature === "number") {
    generationConfig.temperature = args.temperature;
  }
  if (Object.keys(generationConfig).length > 0) {
    request.generationConfig = generationConfig;
  }

  return request;
}