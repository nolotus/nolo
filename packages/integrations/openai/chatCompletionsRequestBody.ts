import { projectStaticToolDiscoveryBody } from "../../agent-runtime/toolDiscovery";
import {
  convertResponsesInputToMessages,
  convertResponsesToolsToChatCompletions,
} from "./responsesHelpers";
import { getUsageRequestOptions } from "ai/llm/usageRequestOptions";
import { applyFunctionToolReasoningCompatibility } from "./providerBodyCompatibility";

/**
 * Normalize an inbound proxy body for a **chat.completions** upstream.
 *
 * Mirror image of {@link buildResponsesRequestBody}, which normalizes for a
 * `/responses` upstream. Together they make the proxy accept either wire
 * format regardless of which one the client chose.
 *
 * Why this exists: the client picks its wire format from its own model→wire
 * table, but the server picks the upstream endpoint. A hosted model that
 * switches provider (DeepSeek V4 Flash moved official Responses ↔ DeepInfra
 * chat.completions) leaves the two sides disagreeing for the whole rollout
 * window — clients are desktop/CLI builds that upgrade on their own schedule.
 * Without this, a Responses-wire client hitting a chat.completions upstream
 * sends `input` with no `messages` and the provider answers HTTP 422
 * `Field required`.
 *
 * Only fills the gap: an existing non-empty `messages` always wins, so bodies
 * keep the Chat conversation and discard Responses-only fields.
 */
export function buildChatCompletionsRequestBody(
  body: Record<string, any>,
  model: string,
  providerName?: string,
  endpoint?: string | null,
): Record<string, any> {
  const hasResponsesInput = Array.isArray(body.input);
  body = projectStaticToolDiscoveryBody(body);
  const usageRequestOptions =
    body.stream === true && providerName
      ? getUsageRequestOptions(providerName, { api: "chat-completions", endpoint })
      : {};
  // Tools are normalized independently of messages: a client can send the
  // Responses tool shape together with plain `messages` (that is exactly what
  // the TUI does today), so keying tool conversion off `input` would miss it.
  const normalizedTools = Array.isArray(body.tools)
    ? convertResponsesToolsToChatCompletions(body.tools)
    : undefined;
  const withTools = normalizedTools ? { tools: normalizedTools } : {};

  const hasMessages = Array.isArray(body.messages) && body.messages.length > 0;
  const convertedMessages = hasResponsesInput && !hasMessages
    ? convertResponsesInputToMessages(body.input)
    : undefined;
  if (convertedMessages?.length === 0) {
    throw new Error("Cannot convert Responses input to Chat Completions: no conversation messages remain.");
  }
  const outboundBody: Record<string, any> = { ...body, ...usageRequestOptions, ...withTools, model };
  if (convertedMessages) {
    outboundBody.messages = [
      ...(typeof body.instructions === "string" && body.instructions.trim()
        ? [{ role: "system", content: body.instructions }]
        : []),
      ...convertedMessages,
    ];
    if (typeof body.reasoning?.effort === "string" && body.reasoning.effort.trim() && !body.reasoning_effort) {
      outboundBody.reasoning_effort = body.reasoning.effort;
    }
    if (typeof body.max_output_tokens === "number" && body.max_tokens === undefined) {
      outboundBody.max_tokens = body.max_output_tokens;
    }
  }
  if (hasMessages || convertedMessages) {
    // `store` is also valid Chat Completions input; preserve it whenever messages win.
    if (convertedMessages) delete outboundBody.store;
    for (const key of ["input", "instructions", "reasoning", "include", "previous_response_id", "max_output_tokens",
      "text", "truncation", "background", "conversation", "max_tool_calls", "prompt", "context_management"]) {
      delete outboundBody[key];
    }
  }

  return applyFunctionToolReasoningCompatibility(outboundBody, model);
}
