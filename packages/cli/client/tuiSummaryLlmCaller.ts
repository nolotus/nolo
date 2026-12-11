import { isTruncatedCompletion, summaryCompletionTokens } from "../../ai/context/summaryContract";
import { isAbortError } from "../../core/abortError";
/** Fail-open platform summary caller. Both existing models share one deadline. */
import { createSummaryBudget, classifySummaryError, selectSummaryRoute, type SummaryCompletion } from "../../ai/context/summaryRouting";
import { PLATFORM_HOSTED_MUSE_EMBER_1_1_MODEL } from "../../ai/llm/platformHostedRoutingTable";
import { fetchAccountProfile } from "../../core/accountSession/fetchAccountProfile";
import { resolvePlatformAuthToken, resolvePlatformServerUrl } from "../../agent-runtime/providerResolution";
import { parseUserIdFromAuthToken } from "../cliEnvHelpers";
import { randomUUID } from "node:crypto";
import {
  resolvePlatformChatProviderConfig,
  buildPlatformChatCompletionRequest,
  parsePlatformChatCompletionResponse,
  canUsePlatformChatProvider,
} from "../../agent-runtime/platformChatProvider";
import type { LocalCompactionSummaryFallbackOptions } from "../../agent-runtime/localAutoCompaction";
import { COMPACTION_SUMMARY_SYSTEM_PROMPT } from "../../ai/context/compactionShared";
import { BUILTIN_SUMMARY_LLM_CONFIG } from "../../chat/dialog/actions/builtinDialogLlm";
import type { EnvLike } from "./localRuntimeHelpers";

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

// Room for factual handoff, exact commands/paths and file operations; not a
// target length. Request-local only: ordinary chat defaults remain untouched.
export const TUI_SUMMARY_MAX_OUTPUT_TOKENS = 8192;

export type TuiSummaryLlmCaller = ((content: string, options?: LocalCompactionSummaryFallbackOptions) => Promise<string | null>) & {
  preferPlatform: (options?: LocalCompactionSummaryFallbackOptions) => Promise<boolean>;
  complete: (content: string, options?: LocalCompactionSummaryFallbackOptions) => Promise<SummaryCompletion>;
};

export function createTuiSummaryLlmCaller(
  env: EnvLike,
  options?: {
    fetchImpl?: FetchLike;
    /** Automatic compaction: authenticated positive balance, default Flash, no paid retry. */
    platformPrimary?: boolean;
    apiKeyRefResolver?: any;
    credentialBroker?: any;
    timeoutMs?: number;
    resolveProviderConfig?: typeof resolvePlatformChatProviderConfig;
  },
): TuiSummaryLlmCaller {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const configuredTimeout = options?.timeoutMs;
  const timeoutMs = typeof configuredTimeout === "number" && Number.isFinite(configuredTimeout) && configuredTimeout > 0
    ? Math.min(configuredTimeout, 30_000) : 30_000;
  const resolveProviderConfig = options?.resolveProviderConfig ?? resolvePlatformChatProviderConfig;
  // The builtin summary ID labels a feature, not a persisted agent. The chat
  // proxy accepts keyless non-streaming platform calls and routes by model.
  const summaryAgentConfig = { ...BUILTIN_SUMMARY_LLM_CONFIG, key: "" };

  async function complete(content: string, callOptions?: LocalCompactionSummaryFallbackOptions, model: string = PLATFORM_HOSTED_MUSE_EMBER_1_1_MODEL): Promise<SummaryCompletion> {
    const configured = typeof configuredTimeout === "number" && Number.isFinite(configuredTimeout) && configuredTimeout > 0
      ? Date.now() + configuredTimeout : Infinity;
    const budget = createSummaryBudget({ mode: "manual", signal: callOptions?.signal,
      deadlineMs: Math.min(callOptions?.deadlineMs ?? Date.now() + 60_000, configured) });
    const attemptId = callOptions?.attemptId ?? randomUUID();
    let stage = "resolve";
    let httpStatus: number | undefined;
    try {
      return await budget.run(async ({ signal, deadlineMs }) => {
        if (!canUsePlatformChatProvider(env)) throw { code: "PLATFORM_AUTH_UNAVAILABLE", stage: "auth" };
        const requested = callOptions?.maxOutputTokens;
        if (requested !== undefined && (!Number.isFinite(requested) || requested < 1)) throw { code: "INVALID_OUTPUT_BUDGET", stage: "build" };
        const providerConfig = await resolveProviderConfig({
          agentConfig: { ...summaryAgentConfig, model },
          env, apiKeyRefResolver: options?.apiKeyRefResolver, credentialBroker: options?.credentialBroker,
        });
        if (signal.aborted) throw signal.reason;
        if (!providerConfig?.authToken) throw { code: "PLATFORM_AUTH_UNAVAILABLE", stage: "auth" };
        stage = "build";
        const request = buildPlatformChatCompletionRequest({ providerConfig: { ...providerConfig,
            requestOptions: { ...providerConfig.requestOptions, max_tokens: Math.min(TUI_SUMMARY_MAX_OUTPUT_TOKENS, Math.floor(requested ?? TUI_SUMMARY_MAX_OUTPUT_TOKENS)), reasoning_effort: model === PLATFORM_HOSTED_MUSE_EMBER_1_1_MODEL ? "minimal" : "low" } },
          messages: [{ role: "system", content: COMPACTION_SUMMARY_SYSTEM_PROMPT }, { role: "user", content }],
          stream: false, requestId: attemptId,
        });
        stage = "http";
        const response = await fetchImpl(request.url, { ...request.init, signal });
        httpStatus = response.status;
        stage = "body";
        const body = await response.text();
        if (!response.ok) {
          let data: any;
          try { data = JSON.parse(body); } catch { data = {}; }
          // Keep only safe structured fields. Raw bodies/messages never leave this seam.
          throw { status: response.status, code: data?.error?.code ?? data?.code,
            type: data?.error?.type ?? data?.type, balanceSource: data?.balanceSource, stage: "http" };
        }
        stage = "decode";
        let data: any;
        try { data = JSON.parse(body); } catch { throw { code: "INVALID_SUMMARY_JSON" }; }
        const parsed = parsePlatformChatCompletionResponse({ providerConfig, data, trace: [] });
        return { text: parsed.content ?? "", finishReason: parsed.finish_reason,
          responseStatus: data?.status, incompleteReason: data?.incomplete_details?.reason,
          maxOutputTokens: Math.min(TUI_SUMMARY_MAX_OUTPUT_TOKENS, Math.floor(requested ?? TUI_SUMMARY_MAX_OUTPUT_TOKENS)),
          completionTokens: summaryCompletionTokens(parsed.usage),
          truncated: isTruncatedCompletion({ finishReason: parsed.finish_reason, responseStatus: data?.status, incompleteReason: data?.incomplete_details?.reason, truncated: !!data?.incomplete_details }) };
      });
    } catch (cause) {
      const safe = classifySummaryError(budget.signal.aborted ? budget.signal.reason : cause,
        { model, provider: "nolo", attemptId, stage });
      if (httpStatus !== undefined && safe.status === undefined) safe.status = httpStatus;
      throw Object.assign(new Error(safe.message), safe, { type: safe.errorType,
        name: safe.category === "cancelled" ? "AbortError" : safe.category === "timeout" ? "TimeoutError" : "SummaryError" });
    } finally { budget.dispose(); }
  }
  // Legacy callable uses the same transport and one absolute deadline for both models.
  const caller = async (content: string, opts?: LocalCompactionSummaryFallbackOptions) => {
    const deadlineMs = Math.min(Date.now() + timeoutMs, opts?.deadlineMs ?? Infinity);
    const models = [
      options?.platformPrimary
        ? PLATFORM_HOSTED_MUSE_EMBER_1_1_MODEL
        : BUILTIN_SUMMARY_LLM_CONFIG.model,
    ];
    for (const model of models) {
      if (opts?.signal?.aborted) throw new DOMException("Summary cancelled", "AbortError");
      if (Date.now() >= deadlineMs) break;
      const started = Date.now();
      try {
        const value = await complete(content, { ...opts, deadlineMs }, model);
        if (isTruncatedCompletion(value)) throw classifySummaryError({ ...value, code: "SUMMARY_TRUNCATED", stage: "decode", outputChars: value.text.length }, { model, provider: "nolo", attemptId: opts?.attemptId });
        if (value.text.trim()) return value.text.trim();
      } catch (error) {
        if (isAbortError(error) || (error as any)?.code === "SUMMARY_TRUNCATED") throw error;
        const safe = classifySummaryError(error);
        console.warn("[tuiSummary] summary attempt failed", { model, attemptId: opts?.attemptId, elapsedMs: Date.now() - started, stage: safe.category === "timeout" ? "deadline" : safe.stage, operationStage: safe.stage, httpStatus: safe.status });
      }
    }
    if (opts?.signal?.aborted) throw new DOMException("Summary cancelled", "AbortError");
    return null;
  };
  return Object.assign(caller, { complete,
    preferPlatform: async (callOptions?: LocalCompactionSummaryFallbackOptions): Promise<boolean> => {
      if (callOptions?.signal?.aborted) throw new DOMException("Summary cancelled", "AbortError");
      if (!options?.platformPrimary || !canUsePlatformChatProvider(env)) return false;
      const token = resolvePlatformAuthToken(env);
      const userId = parseUserIdFromAuthToken(token);
      if (!userId || userId === "local" || userId === "guest") return false;
      const controller = new AbortController();
      const onAbort = () => controller.abort(callOptions?.signal?.reason);
      callOptions?.signal?.addEventListener("abort", onAbort, { once: true });
      if (callOptions?.signal?.aborted) onAbort();
      const budget = Math.min(5000, (callOptions?.deadlineMs ?? Infinity) - Date.now());
      const timer = setTimeout(() => controller.abort(), Math.max(0, budget));
      try {
        if (!(budget > 0)) throw new DOMException("Summary deadline exceeded", "TimeoutError");
        const profile = await fetchAccountProfile({
          serverUrl: resolvePlatformServerUrl(env), token, userId,
          fetchImpl: (url, init) => fetchImpl(url, { ...init, signal: controller.signal }),
        });
        return selectSummaryRoute({ userId, authenticated: true,
          platformAvailable: !controller.signal.aborted, credits: profile.balance }).kind === "platform";
      } catch (error) {
        if (callOptions?.signal?.aborted) throw callOptions.signal.reason ?? new DOMException("Summary cancelled", "AbortError");
        if (Date.now() >= (callOptions?.deadlineMs ?? Infinity)) throw new DOMException("Summary deadline exceeded", "TimeoutError");
        if ((isAbortError(error) && !controller.signal.aborted)) throw new DOMException("Summary cancelled", "AbortError");
        return false;
      }
      finally {
        clearTimeout(timer);
        callOptions?.signal?.removeEventListener("abort", onAbort);
      }
    },
  });
}
