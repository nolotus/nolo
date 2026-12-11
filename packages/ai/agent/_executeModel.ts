import { classifySummaryError } from "ai/context/summaryRouting";
import type { RootState } from "app/store";
import { Agent, Message } from "app/types";
import { selectCurrentDialogConfig } from "chat/dialog/dialogSlice";
import { read } from "database/dbSlice";
import { fetchAgentContexts } from "ai/agent/fetchAgentContexts";
import { filterAndCleanMessages } from "integrations/openai/filterAndCleanMessages";
import { selectAllMsgs } from "chat/messages/messageSlice";
import { mergeReferences } from "./referenceUtils";
import { generateRequestBody } from "ai/llm/generateRequestBody";
import { getApiEndpoint } from "ai/llm/providers";
import { getRequestConfig } from "ai/tools/toolApiClient";
import { selectIdentityToken } from "identity/selectors";
import { applyChatCompletionsStreamMode } from "integrations/openai/chatCompletionStreamMode";

import { sendOpenAICompletionsRequest } from "../chat/sendOpenAICompletionsRequest";
import { performFetchRequest } from "../chat/fetchUtils";
import { DirectApiKeyResolutionError } from "../chat/resolveDirectRequestApiKey";
import { sanitizeOutboundBody } from "../chat/toolCallArgumentGuard";
import { updateAgentTokens } from "./updateAgentTokens";
import {
  createProviderCallTimingTracker,
  finalizeProviderCallTiming,
  withProviderCallTimingFields,
} from "ai/token/providerCallTiming";
import { extractCustomId } from "core/prefix";
import {
  resolveAgentCallPlan,
  resolveClientWire,
} from "agent-runtime/agentCallPlan";
import { responsesJsonToChatCompletions } from "integrations/openai/responsesJsonToChatCompletions";

/**
 * 按**本次实际发出的 wire** 解析非流式回包（与出站构造同源）。
 *
 * 与 `ai/agent/runAgentClientLoop.ts` 的同名 helper 同一判据、同一理由：
 * 出站形状由 `generateRequestBody` 用
 * `resolveClientWire(resolveAgentCallPlan(agentConfig))` 选定（Responses → body.input，
 * 其余 → body.messages），解析必须用**同一个判定**，否则 Responses wire 的原生回包
 * （`object:"response"` / `output:[…]`）会被只读 `choices[0]` 的这里误判成「模型空响应」。
 *
 * 不用 resolveChatWire：它对 codex-OAuth（DB 实存 `provider:"openai" +
 * apiKeyRef:"chatgpt"`）返回 "responses"，而该 agent 实际发出 chat.completions
 * （服务端 codex 翻译器转换、回包是 choices 形状，见 providerRoutingContract.test.ts
 * 的 INTENDED EXCEPTION 与 chatCodexOAuth.ts）。
 *
 * Responses wire 的转换复用服务端**同一份**真值 `responsesJsonToChatCompletions`，
 * 返回 null（error 帧 / status 非 completed / 缺 output / 已是 chat 形状）→ 交下面
 * 既有的 `missing choices[0].message.content` 错误路径，绝不静默当成功。
 */
const parseCompletionByOutboundWire = (
  raw: unknown,
  agentConfig: Agent
): { chatJson: any; responsesWire: boolean } => {
  const responsesWire =
    resolveClientWire(resolveAgentCallPlan(agentConfig as any)) === "responses";
  if (!responsesWire) return { chatJson: raw, responsesWire };
  return { chatJson: responsesJsonToChatCompletions(raw), responsesWire };
};

/** 回包形状线索（只用于排障信息，不参与判定）。 */
const describeResponseShape = (raw: unknown): string => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return `type=${Array.isArray(raw) ? "array" : typeof raw}`;
  }
  const record = raw as Record<string, unknown>;
  return [
    `object=${typeof record.object === "string" ? record.object : "-"}`,
    `status=${typeof record.status === "string" ? record.status : "-"}`,
    `output=${Array.isArray(record.output) ? "array" : typeof record.output}`,
    `choices=${Array.isArray(record.choices) ? "array" : typeof record.choices}`,
    `keys=${Object.keys(record).slice(0, 8).join("|")}`,
  ].join(" ");
};

export const _executeModel = async (
  options: {
    isStreaming: boolean;
    withAgentContext: boolean;
    withChatHistory: boolean;
    agentConfigOverrides?: Record<string, any>;
  },
  args: {
    summaryCompletion?: boolean;
    llmConfig?: Partial<Agent> & Pick<Agent, "provider" | "model">;
    agentKey?: string;
    agentConfig?: Partial<Agent> & Pick<Agent, "provider" | "model">;
    content: any;
    parentMessageId?: string;
    billingDialogKey?: string;
  },
  thunkApi: any
) => {
  const { isStreaming, withAgentContext, withChatHistory, agentConfigOverrides } = options;
  const { getState, dispatch, rejectWithValue } = thunkApi;
  const { content } = args;
  const state = getState() as RootState;

  let agentConfig: Partial<Agent> & Pick<Agent, "provider" | "model">;
  if (args.llmConfig) {
    agentConfig = args.llmConfig;
  } else if (args.agentConfig) {
    agentConfig = args.agentConfig;
  } else {
    const agentKey = args.agentKey || selectCurrentDialogConfig(state)?.agentKeys?.[0];
    if (!agentKey) {
      const msg = "Model execution failed: No llmConfig, agentConfig, or agentKey provided.";
      console.error(msg);
      return rejectWithValue(msg);
    }
    try {
      agentConfig = await dispatch(read({ dbKey: agentKey })).unwrap();
    } catch (error: any) {
      console.error(`_executeModel failed to load agent [${agentKey}]`, error);
      return rejectWithValue(error.message);
    }
  }

  try {
    const resolvedConfig = agentConfigOverrides
      ? { ...agentConfig, ...agentConfigOverrides }
      : agentConfig;
    const resolvedAgentConfig = resolvedConfig as Agent;
    const agentContexts = withAgentContext
      ? await fetchAgentContexts(mergeReferences(resolvedAgentConfig.references, selectCurrentDialogConfig(state)?.extraReferences), dispatch)
      : {};

    let messages: Message[];
    if (withChatHistory) {
      messages = filterAndCleanMessages(selectAllMsgs(state)) as unknown as Message[];
      messages.push({ role: "user", content: args.content });
    } else {
      messages = [{ role: "user", content: args.content }];
    }

    const requestBody = generateRequestBody({
      agentConfig: resolvedAgentConfig,
      messages,
      userInput: content,
      contexts: agentContexts,
    });
    const bodyData = applyChatCompletionsStreamMode(requestBody, isStreaming) as any;
    const currentDialogKey = selectCurrentDialogConfig(state)?.dbKey ?? "";

    if (isStreaming) {
      await sendOpenAICompletionsRequest({
        bodyData,
        agentConfig: resolvedAgentConfig,
        thunkApi,
        dialogKey: currentDialogKey,
        parentMessageId: args.parentMessageId,
      });
    } else {
      // 防护 B：出站清洗。非流式请求直接走 performFetchRequest，发送前对
      // 纯文本 content 与 tool_calls 做清洗，避免 UPSTREAM_400。
      // body 可能是 chat.completions 形状（含 messages）或 responses 形状
      // （含 input），按实际形状守卫，避免注入多余的 messages: [] 或漏洗 input。
      const sanitizedBodyData = sanitizeOutboundBody(bodyData) as any;
      // Non-streaming: measure fetch + full body read; no first-output observation.
      const timingTracker = createProviderCallTimingTracker();
      const response = await performFetchRequest({
        agentConfig: resolvedAgentConfig,
        api: getApiEndpoint(resolvedAgentConfig),
        bodyData: sanitizedBodyData,
        signal: thunkApi.signal,
        preserveStructuredError: args.summaryCompletion,
        currentServer: getRequestConfig(thunkApi).currentServer,
        token: selectIdentityToken(state) ?? "",
        dialogId:
          extractCustomId(args.billingDialogKey ?? currentDialogKey) ||
          undefined,
      });
      if (!response.ok) {
        let message = `Model request failed with HTTP ${response.status}`;
        let structuredBody: any;
        try {
          const errorBody = await response.json();
          structuredBody = errorBody;
          const upstreamMessage =
            typeof errorBody?.error?.message === "string"
              ? errorBody.error.message
              : typeof errorBody?.message === "string"
                ? errorBody.message
                : "";
          if (upstreamMessage.trim()) message = upstreamMessage.trim();
        } catch {
          // Keep the status-based message when the response body is not JSON.
        }
        if (args.summaryCompletion) throw { ...structuredBody, status: response.status };
        throw new Error(message);
      }
      const rawResult = await response.json();
      const timing = finalizeProviderCallTiming(timingTracker);
      // 按本次实际发出的 wire 解析回包（同源判定见 parseCompletionByOutboundWire）。
      const { chatJson: result, responsesWire } = parseCompletionByOutboundWire(
        rawResult,
        resolvedAgentConfig
      );
      const content = result?.choices?.[0]?.message?.content;
      if (typeof content !== "string") {
        const upstreamMessage =
          typeof rawResult?.error?.message === "string"
            ? rawResult.error.message
            : "";
        throw new Error(
          upstreamMessage.trim() ||
          (responsesWire
            ? // 保留既有错误契约前缀（调用方/测试按此后缀识别「模型没给出可消费内容」），
              // 其后附 Responses wire 的原因与形状线索 —— 上游失败回包的可见原因不能丢。
              `Model response missing choices[0].message.content：Responses wire 回包无法归一成 chat 形状（error 帧 / status 非 completed / 缺 output）：${describeResponseShape(rawResult)}`
            : `Model response missing choices[0].message.content：${describeResponseShape(result)}`)
        );
      }
      if (args.billingDialogKey && result?.usage) {
        await updateAgentTokens(
          {
            dialogId: extractCustomId(args.billingDialogKey),
            dialogKey: args.billingDialogKey,
            usage: withProviderCallTimingFields(result.usage, timing),
            agentConfig: resolvedAgentConfig,
          },
          thunkApi
        );
      }
      if (args.summaryCompletion) {
        const finishReason = result?.choices?.[0]?.finish_reason;
        return { text: content, finishReason, truncated: finishReason === "length" || rawResult?.status === "incomplete" };
      }
      return content;
    }
  } catch (error: any) {
    if (args.summaryCompletion) {
      // Preserve machine-readable failure fields across Redux serialization.
      const failure = classifySummaryError(error);
      return rejectWithValue({ ...failure, type: failure.errorType,
        name: failure.category === "timeout" ? "TimeoutError" : failure.category === "cancelled" ? "AbortError" : "SummaryError",
      });
    }
    if (
      error instanceof DirectApiKeyResolutionError ||
      error?.kind === "credential_missing"
    ) {
      console.error("_executeModel failed: credential missing");
      return rejectWithValue({
        kind: "credential_missing",
        credentialRef: error.credentialRef,
        message: error.message,
      });
    }
    console.error(`_executeModel failed`, error);
    return rejectWithValue(error.message);
  }
};
