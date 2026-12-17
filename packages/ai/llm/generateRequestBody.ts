// ai/llm/generateRequestBody.ts
import { Agent, Message } from "app/types";
import { asTrimmedString } from "core/trimmedString";
import { generateOpenAIRequestBody } from "integrations/openai/generateOpenAIRequestBody";
import { generateResponseRequestBody } from "integrations/openai/generateResponseRequestBody";

import {
  resolveAgentCallPlan,
  resolveClientWire,
} from "../../agent-runtime/agentCallPlan";
import { usesCodexDeveloperPrefix } from "../../agent-runtime/codexOAuthPure";
import {
  serializeToolsForCacheKey,
  shouldInjectPromptCacheKey,
  stablePromptCacheKey,
} from "../../agent-runtime/promptCacheKey";

export { serializeToolsForCacheKey };
import { Contexts } from "../types";
import { getModelConfig } from "./providers";
import type { Model } from "./types";
import type { ResponsesConversationState } from "../../agent-runtime/types";

export interface GenerateRequestBodyArgs {
  agentConfig: Agent;
  messages: Message[]; // 动态历史消息/本轮新增
  userInput: string; // 本次用户输入
  contexts?: Contexts; // 可选上下文
  stableMessages?: Message[]; // 稳定的、已截断的历史快照（用于缓存）
  prependSystemPrompt?: boolean;
  /** Provider/model-bound Responses continuation state; null explicitly clears it. */
  responsesState?: ResponsesConversationState | null;
  tools?: unknown[];
  /** Explicit caller-provided prompt_cache_key; never overwritten when non-empty. */
  promptCacheKey?: string;
}

const IMAGE_OUTPUT_EXECUTION_PROMPT = [
  "When the conversation already includes an input image and the user asks to change any visual attribute such as hairstyle, glasses, outfit, makeup, background, composition, or style, default to returning the edited image in this turn.",
  "When the user asks you to generate, edit, redraw, or return an image, you must return the image in this turn.",
  "Do not answer with only a textual description.",
  "Do not claim that you uploaded, attached, or sent an image unless the response actually includes image output.",
  "Only return text without an image when the user explicitly asks for analysis, recommendations, or explanation without generating an image.",
].join(" ");

type ImageOutputSettings = {
  shouldEnableImage: boolean;
  modelConfig: Model | null;
};

const getImageOutputSettings = (
  agentConfig: Agent,
  provider: string
): ImageOutputSettings => {
  const modelName = agentConfig.model;
  if (!modelName) {
    return { shouldEnableImage: false, modelConfig: null };
  }

  try {
    const modelConfig = getModelConfig(provider as any, modelName);
    const hasImageOutput = !!modelConfig.hasImageOutput;
    const isExplicitlyDisabled = agentConfig.imageConfig?.enabled === false;
    return {
      shouldEnableImage: hasImageOutput && !isExplicitlyDisabled,
      modelConfig,
    };
  } catch {
    return { shouldEnableImage: false, modelConfig: null };
  }
};

const withImageOutputPromptGuard = (
  agentConfig: Agent,
  shouldEnableImage: boolean
): Agent => {
  if (!shouldEnableImage) return agentConfig;

  const basePrompt = asTrimmedString(agentConfig.prompt);
  if (basePrompt.includes(IMAGE_OUTPUT_EXECUTION_PROMPT)) {
    return agentConfig;
  }

  return {
    ...agentConfig,
    prompt: basePrompt
      ? `${basePrompt}\n\n${IMAGE_OUTPUT_EXECUTION_PROMPT}`
      : IMAGE_OUTPUT_EXECUTION_PROMPT,
  };
};

/**
 * 根据模型元数据 + Agent 配置，为 chat/completions 请求体注入
 * - modalities: ["image", "text"]
 * - image_config: { aspect_ratio, image_size }
 */
const applyImageConfigIfNeeded = (
  body: any,
  agentConfig: Agent,
  provider: string
): any => {
  const { shouldEnableImage, modelConfig } = getImageOutputSettings(
    agentConfig,
    provider
  );
  const agentImageCfg = agentConfig.imageConfig;

  if (!shouldEnableImage || !modelConfig) {
    return body;
  }

  // 1) 处理 modalities
  // 优先级：Agent.forceModalities > Model.defaultModalities > requiresImageModalities ? ["image","text"] : 不强制
  const modalities: Array<"text" | "image"> | undefined =
    agentImageCfg?.forceModalities ??
    modelConfig.defaultModalities ??
    (modelConfig.requiresImageModalities
      ? (["image", "text"] as Array<"text" | "image">)
      : undefined);

  if (modalities && !body.modalities) {
    body.modalities = modalities;
  }

  // 2) 处理 image_config（仅在模型声明 supportsImageConfig 时生效）
  if (!modelConfig.supportsImageConfig) {
    return body;
  }

  const aspectRatio = agentImageCfg?.aspectRatio;
  const imageSize = agentImageCfg?.imageSize;

  if (!aspectRatio && !imageSize) {
    // Agent 未指定任何 image_config 参数，则沿用模型默认
    return body;
  }

  body.image_config = {
    ...(body.image_config ?? {}),
    ...(aspectRatio ? { aspect_ratio: aspectRatio } : {}),
    ...(imageSize ? { image_size: imageSize } : {}),
  };

  return body;
};

/**
 * 委托 `agent-runtime/promptCacheKey` 单一真相源执行白名单判定，
 * 避免跨包双实现与主机匹配策略漂移。
 */
export function shouldInjectChatPromptCacheKey(
  provider: string,
  customProviderUrl?: string,
  resolvedEndpoint?: string,
): boolean {
  return shouldInjectPromptCacheKey({
    provider,
    customProviderUrl,
    endpoint: resolvedEndpoint,
  });
}

function buildStablePromptCacheKey(agentConfig: Agent, tools: unknown): string {
  const serializedTools = serializeToolsForCacheKey(tools);
  return stablePromptCacheKey(
    [
      asTrimmedString(agentConfig.model),
      asTrimmedString(agentConfig.dbKey),
      asTrimmedString(agentConfig.prompt),
      serializedTools,
    ],
    "nolo-openai",
  );
}

export const generateRequestBody = ({
  agentConfig,
  messages,
  contexts,
  stableMessages,
  prependSystemPrompt = true,
  responsesState,
  tools,
  promptCacheKey,
}: GenerateRequestBodyArgs) => {
  const provider = asTrimmedString(agentConfig.provider).toLowerCase();
  const imageSettings = getImageOutputSettings(agentConfig, provider);
  const agentConfigForRequest = withImageOutputPromptGuard(
    agentConfig,
    imageSettings.shouldEnableImage
  );
  const explicitPromptCacheKey =
    asTrimmedString(promptCacheKey) ||
    asTrimmedString((agentConfigForRequest as Record<string, unknown>).prompt_cache_key);

  // 1) Response API 走新版 /v1/responses。用描述符的 client wire 判定，
  //    而不是 isResponseAPIModel —— 后者只看 provider/model，对 codex
  //    (apiKeyRef:chatgpt) 会误判为 responses 而发 input（F1 bug）。
  const plan = resolveAgentCallPlan(agentConfigForRequest as any, {});
  const clientWire = resolveClientWire(plan);
  if (clientWire === "responses") {
    const body = generateResponseRequestBody(
      agentConfigForRequest,
      [...(stableMessages ?? []), ...messages],
      contexts,
      prependSystemPrompt,
      responsesState,
    );
    // 缓存路由亲和：generated instructions 含时间/摘要等动态尾巴，不能整串进键；
    // model + agent 身份 + 自定义 prompt + 工具定义是跨轮稳定子集。同 agent 同模型同工具的轮次
    if (explicitPromptCacheKey) {
      body.prompt_cache_key ??= explicitPromptCacheKey;
    } else if (
      !body.prompt_cache_key &&
      shouldInjectChatPromptCacheKey(
        provider,
        agentConfigForRequest.customProviderUrl,
        plan.endpoint,
      )
    ) {
      body.prompt_cache_key = buildStablePromptCacheKey(agentConfigForRequest, tools);
    }
    return body;
  }

  // 2) 其余走老版 chat/completions
  const codexOAuth = plan.authMethod.kind === "oauth" && plan.authMethod.ref === "chatgpt";
  const baseBody = generateOpenAIRequestBody(
    agentConfigForRequest,
    provider,
    messages,
    contexts,
    stableMessages,
    prependSystemPrompt,
    undefined,
    codexOAuth && usesCodexDeveloperPrefix(agentConfigForRequest, agentConfigForRequest.model),
    codexOAuth,
  );

  // 在基础请求体上注入图像相关配置（如果模型 + Agent 都支持/需要）
  const finalBody = applyImageConfigIfNeeded(baseBody, agentConfigForRequest, provider);

  // chat/completions 缓存路由亲和：与 /v1/responses 共用跨轮稳定前缀派生口径，
  // 但仅在白名单兼容 provider/endpoint 下注入，绝不向未知第三方网关透传未知字段，
  // 也不覆盖调用方显式传入的 prompt_cache_key；Codex OAuth 由专用翻译器单独生成。
  if (explicitPromptCacheKey) {
    finalBody.prompt_cache_key ??= explicitPromptCacheKey;
  } else if (
    !codexOAuth &&
    !finalBody.prompt_cache_key &&
    shouldInjectChatPromptCacheKey(
      provider,
      agentConfigForRequest.customProviderUrl,
      plan.endpoint,
    )
  ) {
    finalBody.prompt_cache_key = buildStablePromptCacheKey(agentConfigForRequest, tools);
  }

  return finalBody;
};
