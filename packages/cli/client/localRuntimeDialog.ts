import { normalizeServerOrigin } from "core/serverOrigin";
import { registerDialogOwner } from "database-engine/dialogOwner";
import { dialogIdFromKey } from "core/dialogKeyIdentity";
import { classifyDialogSyncFailure, startOwnedDialogSync } from "./cliExitSync";
import type {
  AgentRuntimeChatMessage,
  AgentRuntimeSaveTurnInput,
} from "../../agent-runtime";
import type { HybridRecordStore } from "./hybridRecordStore";
import { createCliHybridRecordStore } from "./hybridRecordStore";
import {
  buildSharedStoreCacheKey,
  defaultLocalRuntimeDb,
  hasAuthorityEnvOverride,
  normalizeRuntimeCacheCwd,
  hybridStoreCache,
  type CliLocalRuntimeAdapterDeps,
} from "./localRuntimeDiagnostics";
import {
  acquireLocalDialogTurnLease,
  DialogTurnBusyError,
  DialogTurnCommitError,
  isDialogAuthorityProtectedStore,
  resolveLocalDialogTurnAuthority,
  sanitizeDialogTurnIdentifier,
  type DialogTurnLease,
} from "./localDialogTurnAuthority";
import {
  canUsePlatformChatProvider,
  hasDirectOpenAiCompatibleProvider,
  resolvePlatformChatProviderConfig,
  buildPlatformChatCompletionRequest,
  parsePlatformChatCompletionResponse,
} from "../../agent-runtime/platformChatProvider";
import { generateLocalDialogTitle } from "../../agent-runtime/dialogTitleLlm";
import {
  fetchWithTransientRetry,
  type FetchInput,
  type FetchInit,
} from "./localRuntimeFetchRetry";
import { prepareTokenUsageData } from "../../ai/token/prepareTokenUsageData";
import { normalizeUsage } from "../../ai/token/normalizeUsage";
import { applyTokenUsageToDayStats } from "../../ai/token/applyTokenUsageToDayStats";
import { createTokenKey, createTokenStatsKey } from "../../database/keys";
import { buildTokenDialogIndexOps } from "../../ai/token/tokenDialogIndex";
import { runKeyed } from "core/keyedTaskQueue";
import { formatLocalDate as format } from "core/dateDisplay";
import { appendFileSync, mkdirSync } from "fs";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "os";
import { join } from "path";
import { resolveRuntimeAuthToken, resolveRuntimeServerUrl, type EnvLike } from "./localRuntimeHelpers";
import { resolveFallbackDialogTitle } from "../agentRuntimeLocal";
import { localTurnHasSubjectRefs } from "./cliAgentConfigHelpers";
import { buildLocalDialogWritePlan, buildCliBatchCompletionOp } from "./localDialogRecords";
import { readExistingMachineId } from "connector/machineInfo";
import {
  buildRemoteDialogSyncTurn,
  patchRemoteDialogMetadata,
  syncLocalDialogEvidenceToRemote,
  type RemoteDialogSyncResult,
} from "./cliRemoteDialogSync";
import {
  isDialogTurnRef,
  type DialogMetadataPatch,
  type DialogTurnAuthority,
  type DialogTurnRef,
} from "shared/contracts/dialogTurnAuthority";
import { captureCliCompletedTurn, readCliCaptureSources, type CliMemoryCaptureResult } from "./cliCompletedTurnCapture";
import { resolveCliOpenAiProviderConfig } from "./localProviderResolver";
import { toErrorMessage } from "core/errorMessage";
import type { CliFetchImpl } from "../cliFetch";
import { getLogger } from "../diagnostics";

// TUI 模式下诊断只进 ring buffer / 日志文件（/logs 可见）；非 TUI 仍到 stderr。
// 调用时再取：模块加载可能早于 initializeDiagnostics，提前取会拿到直写 stderr 的降级 logger。
const diagLog = {
  warn: (msg: string) => getLogger("cli.localRuntimeDialog").warn(msg),
  info: (msg: string) => getLogger("cli.localRuntimeDialog").info(msg),
};

const RAW_USAGE_SCALARS = [
  "prompt_tokens",
  "completion_tokens",
  "total_tokens",
  "input_tokens",
  "output_tokens",
  "cache_read_input_tokens",
  "cache_creation_input_tokens",
  "prompt_cache_hit_tokens",
  "prompt_cache_miss_tokens",
  "cost",
  "cost_in_usd_ticks",
  "provider_call_id",
] as const;
const RAW_USAGE_DETAIL_OBJECTS = [
  "prompt_tokens_details",
  "completion_tokens_details",
  "input_tokens_details",
  "output_tokens_details",
  "cost_details",
] as const;

/**
 * 白名单投影：只保留数值型 token/cost 字段与 provider_call_id，
 * details 对象也只保留数值叶子——从结构上保证不写入任何消息内容或
 * provider 私有字段（review HIGH-1）。
 */
function projectRawUsage(usage: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of RAW_USAGE_SCALARS) {
    const value = usage[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      out[key] = value;
    } else if (key === "provider_call_id" && typeof value === "string" && value.trim()) {
      out[key] = value;
    }
  }
  for (const key of RAW_USAGE_DETAIL_OBJECTS) {
    const value = usage[key];
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const numericLeaves = Object.fromEntries(
      Object.entries(value as Record<string, unknown>).filter(
        ([, leaf]) => typeof leaf === "number" && Number.isFinite(leaf),
      ),
    );
    if (Object.keys(numericLeaves).length > 0) out[key] = numericLeaves;
  }
  return out;
}

/**
 * ④ 原始 usage 审计捕获（默认关闭）：NOLO_DEBUG_RAW_USAGE=1 时把每条
 * provider 调用 usage 的白名单投影（仅数值 token/cost 字段）追加到
 * `$NOLO_HOME/logs/raw-usage.jsonl`（默认 ~/.nolo/logs/），用于判定
 * ollama-cloud / Codex OAuth 等通道是「上游没报 cache 字段」还是「真 0」。
 */
function debugCaptureRawUsage(item: {
  usage: Record<string, unknown>;
  model?: string;
  provider?: string;
}): void {
  if (!process.env.NOLO_DEBUG_RAW_USAGE) return;
  try {
    const noloHome = process.env.NOLO_HOME?.trim() || join(homedir(), ".nolo");
    const dir = join(noloHome, "logs");
    mkdirSync(dir, { recursive: true });
    appendFileSync(
      join(dir, "raw-usage.jsonl"),
      JSON.stringify({
        ts: Date.now(),
        model: item.model,
        provider: item.provider,
        usage: projectRawUsage(item.usage),
      }) + "\n",
    );
  } catch {
    // 审计捕获绝不能影响计费主链路
  }
}

export async function resolveStore(deps: CliLocalRuntimeAdapterDeps) {
  if (deps.store) return deps.store;
  return createCliHybridRecordStore({
    db: deps.db ?? (await defaultLocalRuntimeDb(deps.env)),
    env: deps.env,
    fetchImpl: deps.fetchImpl,
  });
}

export async function getOrCreateSharedStore(deps: CliLocalRuntimeAdapterDeps) {
  if (deps.store) return deps.store;
  if (deps.db) return resolveStore(deps);
  const cacheKey = buildSharedStoreCacheKey({ cwd: deps.cwd, env: deps.env });
  let storePromise = hybridStoreCache.get(cacheKey);
  if (!storePromise && !hasAuthorityEnvOverride(deps.env)) {
    const legacyKey = normalizeRuntimeCacheCwd(deps.cwd);
    const legacy = hybridStoreCache.get(legacyKey);
    if (legacy) return legacy;
  }
  if (!storePromise) {
    storePromise = resolveStore(deps);
    hybridStoreCache.set(cacheKey, storePromise);
  }
  return storePromise;
}

const TITLE_WARN_THROTTLE_MS = 30 * 60 * 1000;
let lastTitleWarnAtMs = 0;

export function createLocalDialogTitleGenerator(
  deps: CliLocalRuntimeAdapterDeps,
  ctx: {
    apiKeyRefResolver: any;
    credentialBroker: any;
    loopbackRequest?: (input: FetchInput, init?: FetchInit) => Promise<Response>;
  },
): ((input: {
  messages: AgentRuntimeChatMessage[];
  fallbackTitle: string;
  existingTitle?: string;
}) => Promise<string | null>) | null {
  // Only build a generator when at least one provider path is available:
  // the platform chat proxy (auth token) OR a direct OpenAI-compatible local
  // provider (OPENAI_API_KEY / base url / ollama). Without either, title
  // generation would always degrade to the fallback, so we skip it entirely
  // and let writeDialog use the synchronous fallback title.
  if (!canUsePlatformChatProvider(deps.env) && !hasDirectOpenAiCompatibleProvider(deps.env)) {
    return null;
  }
  return async (input) => {
    const result = await generateLocalDialogTitle({
      messages: input.messages,
      existingTitle: input.existingTitle,
      env: deps.env,
      fetchImpl: async (url: RequestInfo | URL, init?: RequestInit) =>
        fetchWithTransientRetry(
          deps.fetchImpl ?? fetch,
          url as FetchInput,
          init as FetchInit | undefined,
          {
            sleep: deps.sleep,
            loopbackRequest: ctx.loopbackRequest,
            maxAttempts: 1,
          },
        ),
      resolveProviderConfig: async (args: { agentConfig: any; env: any }) =>
        resolvePlatformChatProviderConfig({
          agentConfig: args.agentConfig,
          env: args.env,
          apiKeyRefResolver: ctx.apiKeyRefResolver,
          credentialBroker: ctx.credentialBroker,
        }),
      resolveDirectProviderConfig: async (args: { agentConfig: any; env: any }) =>
        resolveCliOpenAiProviderConfig({
          agentConfig: args.agentConfig,
          env: args.env,
          apiKeyRefResolver: ctx.apiKeyRefResolver,
          credentialBroker: ctx.credentialBroker,
        }),
      buildRequest: (args: { providerConfig: any; messages: any; stream?: boolean }) =>
        buildPlatformChatCompletionRequest({
          providerConfig: args.providerConfig,
          messages: args.messages,
          stream: false,
        }),
      parseResponse: (args: { providerConfig: any; data: any }) =>
        parsePlatformChatCompletionResponse({
          providerConfig: args.providerConfig,
          data: args.data,
          trace: [],
        }),
      fallbackTitle: input.fallbackTitle,
      timeoutMs: 30_000,
    });
    if (result.source !== "llm") {
      const now = Date.now();
      if (now - lastTitleWarnAtMs >= TITLE_WARN_THROTTLE_MS) {
        lastTitleWarnAtMs = now;
        diagLog.warn("Dialog title LLM unavailable; using fallback title.");
      }
      return null;
    }
    return result.title;
  };
}

export async function writeLocalTokenRecord(args: {
  store: HybridRecordStore;
  input: AgentRuntimeSaveTurnInput;
  userId: string;
  dialogId: string;
  now: () => number;
  createId: () => string;
  output?: { write(chunk: string): unknown };
}): Promise<Array<{ type: "put"; key: string; value: any }>> {
  const usageRecords: NonNullable<AgentRuntimeSaveTurnInput["usageRecords"]> = args.input.usageRecords?.length
    ? args.input.usageRecords
    : args.input.result.usage
      ? [{
          callId:
            typeof args.input.result.usage?.provider_call_id === "string" &&
            args.input.result.usage.provider_call_id.trim()
              ? args.input.result.usage.provider_call_id.trim()
              : args.createId(),
          usage: args.input.result.usage,
          model: args.input.result.model,
          ...(args.input.result.provider ? { provider: args.input.result.provider } : {}),
        }]
      : [];
  // Skip when usage is absent or empty — nothing meaningful to record.
  if (usageRecords.length === 0) {
    return [];
  }

  const ops: Array<{ type: "put"; key: string; value: any }> = [];
  for (const item of usageRecords) {
    if (!item.usage || Object.keys(item.usage).length === 0) continue;
    debugCaptureRawUsage(item);
    const timestamp = args.now();
    const callId =
      item.callId ||
      (typeof item.usage.provider_call_id === "string" && item.usage.provider_call_id.trim()) ||
      args.createId();
    const prepared = prepareTokenUsageData({
      rawUsage: item.usage,
      agentConfig: {
        model: item.model || args.input.billingConfig?.model || "unknown",
        provider: item.provider || args.input.billingConfig?.provider,
        apiSource: args.input.billingConfig?.apiSource,
        apiKeyRef: args.input.billingConfig?.apiKeyRef,
        inputPrice: args.input.billingConfig?.inputPrice,
        outputPrice: args.input.billingConfig?.outputPrice,
        sharingLevel: args.input.billingConfig?.sharingLevel,
        id: args.input.billingConfig?.id,
        userId: args.input.billingConfig?.userId,
      },
      userId: args.userId,
      agentId: args.input.agentKey,
      dialogId: args.dialogId,
      timestamp,
      entry_path: "cli-local",
      ...(item.stablePrefixHash
        ? {
            stable_prefix_hash: item.stablePrefixHash,
            stable_prefix_estimated_tokens: item.stablePrefixEstimatedTokens,
          }
        : {}),
    });

    const recordKey = createTokenKey.recordForStableCall(args.userId, callId);
    // Align with Desktop adapter: skip if detail token already recorded (idempotent retry).
    const existingToken = await args.store.read(recordKey, { remote: false }).catch(() => null);
    if (existingToken) continue;

    const tokenRecord = {
      id: args.createId(),
      type: "token" as const,
      ...prepared.tokenData,
    };

    await args.store.batch([
      { type: "put", key: recordKey, value: tokenRecord },
      ...buildTokenDialogIndexOps({
        userId: args.userId,
        dialogId: typeof prepared.tokenData.dialogId === "string" ? prepared.tokenData.dialogId : "",
        callId,
        recordKey,
      }),
    ]);
    // Note: only detail records are returned in `ops` for remote sync.
    // Server-side `ownsCliProjection` handles server stats projection authoritatively from details,
    // avoiding dual-writer race conditions between stats upload and server projection.
    ops.push({ type: "put", key: recordKey, value: tokenRecord });

    // Update local DayStats under per-key queue so TUI displays stats immediately.
    const dateKey = format(timestamp, "yyyy-MM-dd");
    const statsKey = createTokenStatsKey(args.userId, dateKey);
    await runKeyed(statsKey, async () => {
      let existingStats: any = null;
      try {
        existingStats = await args.store.read(statsKey, { remote: false });
      } catch {
        // First stats entry for this day — start from null.
      }
      const newStats = applyTokenUsageToDayStats(existingStats, {
        userId: args.userId,
        timeKey: dateKey,
        model: prepared.billedModel,
        provider: prepared.recordProvider,
        input_tokens: prepared.usage.input_tokens,
        output_tokens: prepared.usage.output_tokens,
        cost: prepared.tokenData.cost,
        // Cache counters are parsed by normalizeUsage already; dropping them
        // here made every CLI-local day bucket report cacheRead=0 even when the
        // provider did report hits (the detail records carried the real value).
        cache_read_input_tokens: prepared.usage.cache_read_input_tokens,
        cache_creation_input_tokens: prepared.usage.cache_creation_input_tokens,
        // DayStats.agents exists and every other writer feeds it; the CLI-local
        // path was the only one leaving every agent bucket empty.
        agentId: prepared.tokenData.agentId,
        entry_path: prepared.tokenData.entry_path,
        billingCategory: (prepared.tokenData.billable ?? false) ? "platform" : "subscription",
      });
      const statsRecord = { ...newStats, id: statsKey, type: "token" as const };
      await args.store.write(statsKey, statsRecord);
    });
  }
  return ops;
}

/**
 * 从 saveTurn 输入中提取「最后一次 provider 调用」的真实 input tokens。
 * 针对多轮工具循环：
 * 1. 优先从 usageRecords 倒序查找具有有效 input_tokens 的调用（compaction 位于 index 0，末尾为最近的主循环调用）；
 * 2. 次选 input.result.usage（即 localLoop 最后一次 complete() 的 contextUsage）；
 * 3. 绝不使用累加值（turnUsage / accountingUsage），避免多轮工具循环导致 token 虚高。
 */
export function extractLastProviderInputTokens(input: {
  result?: { usage?: Record<string, unknown> };
  usageRecords?: ReadonlyArray<{ usage?: Record<string, unknown> | null }>;
}): number | undefined {
  if (input.usageRecords && input.usageRecords.length > 0) {
    for (let i = input.usageRecords.length - 1; i >= 0; i--) {
      const record = input.usageRecords[i];
      if (!record?.usage) continue;
      const normalized = normalizeUsage(record.usage as any);
      if (normalized.input_tokens > 0) {
        return normalized.input_tokens;
      }
    }
  }
  if (input.result?.usage) {
    const normalized = normalizeUsage(input.result.usage as any);
    if (normalized.input_tokens > 0) {
      return normalized.input_tokens;
    }
  }
  return undefined;
}

async function commitLocalDialogTurn(args: {
  authority: DialogTurnAuthority;
  dialogRef: DialogTurnRef;
  runToken: string;
  baseRevision: number;
  commandId: string;
  dialogRecord: Record<string, unknown>;
  messageRecords: Array<{ key: string; value: Record<string, unknown> }>;
  keepTurnActive?: boolean;
}): Promise<number> {
  const commitRes = await args.authority.commitDialogTurn({
    dialogRef: args.dialogRef,
    runToken: args.runToken,
    baseRevision: args.baseRevision,
    commandId: args.commandId,
    dialogRecord: args.dialogRecord,
    messageRecords: args.messageRecords,
    ...(args.keepTurnActive ? { keepTurnActive: true } : {}),
  });
  if (commitRes.status !== "committed") {
    throw new DialogTurnCommitError({
      status: commitRes.status,
      dialogRef: args.dialogRef,
      activeTurn: "activeTurn" in commitRes ? commitRes.activeTurn : undefined,
      expectedRevision: "expectedRevision" in commitRes ? commitRes.expectedRevision : undefined,
      actualRevision: "actualRevision" in commitRes ? commitRes.actualRevision : undefined,
    });
  }
  return commitRes.dialogRevision;
}

// Track successful writeDialog calls on the lease instance, not the starting
// revision: hydration and other fenced prewrites can also advance that revision.
const keptLeaseWriteCounts = new WeakMap<object, number>();

export async function writeDialog(args: {
  store: HybridRecordStore;
  input: AgentRuntimeSaveTurnInput;
  userId: string;
  now: () => number;
  createId: () => string;
  env: EnvLike;
  fetchImpl: CliFetchImpl;
  output?: { write(chunk: string): unknown };
  cwd?: string;
  /**
   * Existing local machine identity recorded as dialog origin metadata.
   * Defaults to a strictly read-only read of `NOLO_HOME/machine-id` (never
   * minted, never hostname-derived), so unregistered/signed-out devices simply
   * persist no `machineId`. Evidence only: `dialog.runtimeBinding.target` is
   * preserved as-is and never rewritten from this.
   */
  originMachineId?: string;
  /**
   * Atomic batch completion evidence: when present, the tail message's
   * `cliBatchPhase:"completed"` op is appended to the SAME `store.batch` as the
   * reply save. A batch failure therefore leaves the reply unpersisted and the
   * tail at `requested` (recovery stays unknown); a success persists both.
   */
  cliBatchCompletion?: { batchIds: string[] };
  /**
   * Active turn lease acquired before the turn started (TUI / Connector).
   * When present, writeDialog commits atomically through commitDialogTurn
   * (failing closed on fenced/revision_conflict without bypassing to store.batch).
   * When absent, writeDialog acquires + commits through the local authority.
   */
  dialogTurn?: {
    authority?: DialogTurnAuthority;
    runToken: string;
    baseRevision?: number;
    commandId: string;
    keepTurnActive?: boolean;
  };
  titleGenerator?: ((input: {
    messages: AgentRuntimeChatMessage[];
    fallbackTitle: string;
    existingTitle?: string;
  }) => Promise<string | null>) | null;
  /**
   * @deprecated title 生成现在是 fire-and-forget，此参数不再阻塞 turn
   * 返回。保留声明仅为向后兼容（测试注入用），实际值不再被使用。
   */
  titleTimeoutMs?: number;
}) {
  const __perfEnabled = args.env?.NOLO_CLI_PERF === "1";
  const __perfT0 = __perfEnabled ? performance.now() : 0;
  let existingDialog: any = null;
  if (args.input.continueDialogId) {
    const dialogKey = `dialog-${args.userId}-${args.input.continueDialogId}`;
    // 安全前提：落库 key 由 dialogWritePlan 的 continueDialogId || createId() 决定，
    // 因此 fresh 时 key 必为本进程新铸、远端不可能存在。
    // 本路径只读本地（remote: false，亚毫秒），不触发远端兜底，避免新会话首轮白等读取超时。
    // 注意：这里信任调用方给的 freshDialog。若把已有会话误标为 fresh，本地读不到旧记录，
    // 记录会按默认值重建（spaceId/createdAt/手工标题可能丢失），因此调用方只能在
    // 「本进程刚生成新 dialogId」时置真——见 agentRun.ts 的 freshDialog 推导。
    existingDialog = args.input.freshDialog
      ? await args.store.read(dialogKey, { remote: false })
      : await args.store.read(dialogKey);
  }
  if (__perfEnabled) {
    const ms = (performance.now() - __perfT0).toFixed(1);
    diagLog.info(`perf writeDialog A:read-dialog: ${ms}ms`);
  }

  const nowMs = args.now();
  const existingTitle =
    typeof existingDialog?.title === "string" ? existingDialog.title.trim() : "";
  const existingTitleSource = existingDialog?.titleSource;

  // MEDIUM-1(a): throttle title regeneration by titleUpdatedAt (not updatedAt,
  // which is bumped every turn for unrelated fields). A manual title
  // (titleSource:"manual") is never regenerated. When titleUpdatedAt is
  // missing we are conservative: only regenerate when there is no existing
  // non-empty title — this avoids re-running the LLM on every turn for old
  // records that predate titleUpdatedAt.
  let needsTitleUpdate = false;
  if (existingTitleSource === "manual") {
    // MEDIUM-1(b): manual titles are never overwritten by LLM regeneration.
    needsTitleUpdate = false;
  } else if (!existingTitle) {
    needsTitleUpdate = true;
  } else {
    const titleUpdatedAtMs = parseTitleUpdatedAtMs(existingDialog);
    if (titleUpdatedAtMs > 0) {
      // 30-minute window (titleUpdated semantics: "idle 30 minutes").
      if (nowMs - titleUpdatedAtMs >= 30 * 60 * 1000) {
        needsTitleUpdate = true;
      }
    } else {
      // titleUpdatedAt missing → conservative: keep the existing non-empty
      // title, do NOT regenerate. (Old behavior treated missing as 0 → always
      // true → regenerated every turn, which was a regression.)
      needsTitleUpdate = false;
    }
  }

  // PERF: title 生成改为 fire-and-forget。不再 await Promise.race 阻塞 turn
  // 返回——避免同步阻塞 turn。
  // 现在先用 fallback title 写入并立即返回，title
  // 回来后后台 patch dialog 记录。one-shot CLI 进程退出时 title 可能丢失，
  // 但 TUI 是长驻进程，patch 几乎总能完成；即使丢失，下一轮 title 节流逻辑
  // 会重新生成（needsTitleUpdate 仍为 true，因为 titleUpdatedAt 未刷新）。
  // 不再 await title——先同步构造 write plan，直接复用 plan.title 避免同轮重复算 fallbackTitle。
  const plan = buildLocalDialogWritePlan({
    input: args.input,
    userId: args.userId,
    now: nowMs,
    createId: args.createId,
    existingDialog,
    cwd: args.cwd,
    originMachineId: args.originMachineId ?? readExistingMachineId(args.env),
  });

  let titlePromise: Promise<string | null> | undefined;
  if (needsTitleUpdate && args.titleGenerator) {
    const fallbackTitle = existingTitle
      ? resolveFallbackDialogTitle(args.input.messages)
      : plan.title;
    titlePromise = args
      .titleGenerator({
        messages: args.input.messages,
        fallbackTitle,
        existingTitle: existingTitle || undefined,
      })
      .catch(() => null as string | null);
  }

  // Re-saving this host turn must keep its source immutable (including time).
  const prefetchedUserMessages = new Map<string, any>();
  if (plan.captureUserMessageIds.length > 0) {
    const captureEntries = plan.captureUserMessageIds.map((id) => ({
      id,
      op: plan.ops.find((op) => op.value.id === id && op.value.role === "user")!,
    }));
    const uniqueKeys = [...new Set(captureEntries.map((entry) => entry.op.key))];
    const readResults = await Promise.all(
      uniqueKeys.map(async (key) => [key, await args.store.read(key, { remote: false })] as const),
    );
    const existingByKey = new Map<string, any>(readResults);
    for (const { id, op } of captureEntries) {
      const existing = existingByKey.get(op.key);
      if (existing) {
        if (existing.id !== id || existing.dialogId !== plan.dialogId || existing.userId !== args.userId ||
          existing.role !== "user" || JSON.stringify(existing.content) !== JSON.stringify(op.value.content)) {
          throw new Error("CLI persisted turn source conflict");
        }
        op.value = existing;
      }
      // After `args.store.batch(plan.ops)` below succeeds, `op.key` holds `op.value`
      // (either the preserved `existing` record or the newly persisted user message).
      prefetchedUserMessages.set(op.key, op.value);
    }
  }

  // 持久化该 dialog 上一次 provider 调用的真实 input tokens 到 dialog 记录（方案 a）。
  // 若本轮无有效调用，保留已有 dialog 记录上的历史值。
  const lastInputTokens =
    extractLastProviderInputTokens(args.input) ??
    (typeof existingDialog?.lastInputTokens === "number" &&
    Number.isFinite(existingDialog.lastInputTokens) &&
    existingDialog.lastInputTokens > 0
      ? existingDialog.lastInputTokens
      : undefined);
  if (typeof lastInputTokens === "number" && lastInputTokens > 0) {
    const dialogOp = plan.ops.find(
      (op) => op.type === "put" && op.key === `dialog-${args.userId}-${plan.dialogId}`,
    );
    if (dialogOp && dialogOp.value && typeof dialogOp.value === "object") {
      dialogOp.value.lastInputTokens = lastInputTokens;
    }
  }

  if (args.cliBatchCompletion) {
    const completionOps = await Promise.all(
      args.cliBatchCompletion.batchIds.map((batchId) =>
        buildCliBatchCompletionOp(args.store, plan.dialogId, batchId),
      ),
    );
    plan.ops.push(...completionOps);
  }

  const dialogKey = `dialog-${args.userId}-${plan.dialogId}`;
  const dialogOp = plan.ops.find((op) => op.type === "put" && op.key === dialogKey);
  if (!dialogOp || !dialogOp.value || typeof dialogOp.value !== "object") {
    throw new Error(`Missing dialog header op for ${dialogKey}`);
  }
  const sanitizeJsonRecord = (record: Record<string, any>): Record<string, unknown> =>
    JSON.parse(JSON.stringify(record)) as Record<string, unknown>;
  const dialogRecord = sanitizeJsonRecord(dialogOp.value);
  const messageRecords = plan.ops
    .filter((op) => op !== dialogOp)
    .map((op) => ({ key: op.key, value: sanitizeJsonRecord(op.value) }));
  const inputDialogTurn = (
    args.input as AgentRuntimeSaveTurnInput & { cliDialogTurn?: DialogTurnLease }
  ).cliDialogTurn;
  const effectiveDialogTurn = args.dialogTurn ?? inputDialogTurn;
  const localAuthority = effectiveDialogTurn?.authority ?? resolveLocalDialogTurnAuthority(args.store);
  const dialogRef = { userId: args.userId, dialogId: plan.dialogId };
  const autoRunId = effectiveDialogTurn
    ? undefined
    : sanitizeDialogTurnIdentifier(`cli-${randomUUID()}`, "cli");
  const baseRevision = effectiveDialogTurn?.baseRevision ??
    (typeof existingDialog?.dialogRevision === "number" ? existingDialog.dialogRevision : 0);
  const keptLease = effectiveDialogTurn?.keepTurnActive ? effectiveDialogTurn : undefined;
  const writeCount = keptLease ? keptLeaseWriteCounts.get(keptLease) ?? 0 : 0;
  const initialCommandId = sanitizeDialogTurnIdentifier(effectiveDialogTurn?.commandId ?? `commit-${autoRunId}`, "commit");
  const turnCommandId = writeCount === 0
    ? initialCommandId
    : `commit-${createHash("sha256").update(initialCommandId).digest("hex")}-${baseRevision}-${writeCount}`;

  let committedDialogRevision: number | undefined;
  if (effectiveDialogTurn) {
    committedDialogRevision = await commitLocalDialogTurn({
      authority: localAuthority,
      dialogRef,
      runToken: effectiveDialogTurn.runToken,
      baseRevision,
      commandId: turnCommandId,
      dialogRecord,
      messageRecords,
      keepTurnActive: effectiveDialogTurn.keepTurnActive,
    });
  } else if (isDialogTurnRef(dialogRef)) {
    const acquired = await acquireLocalDialogTurnLease({
      authority: localAuthority,
      dialogRef,
      runId: autoRunId!,
      holder: "cli-writeDialog",
      holderKind: "cli",
      commandId: turnCommandId,
    });
    if (!acquired.ok) {
      if (acquired.status === "busy") {
        throw new DialogTurnBusyError({
          dialogRef,
          dialogRevision: acquired.dialogRevision,
          activeTurn: acquired.activeTurn,
        });
      }
      throw new DialogTurnCommitError({
        status: acquired.status,
        dialogRef,
      });
    }
    let committed = false;
    try {
      committedDialogRevision = await commitLocalDialogTurn({
        authority: localAuthority,
        dialogRef,
        runToken: acquired.lease.runToken,
        baseRevision: acquired.lease.baseRevision,
        commandId: acquired.lease.commandId,
        dialogRecord,
        messageRecords,
      });
      committed = true;
    } finally {
      if (!committed) {
        await localAuthority
          .endDialogTurn({
            dialogRef,
            runToken: acquired.lease.runToken,
            reason: "write_dialog_commit_aborted",
          })
          .catch(() => {});
      }
    }
  } else {
    if (
      isDialogAuthorityProtectedStore(args.store) ||
      typeof existingDialog?.dialogRevision === "number"
    ) {
      throw new DialogTurnCommitError({
        status: "invalid_request",
        dialogRef,
        message: "Protected dialog requires valid dialogRef for authority commit",
      });
    }
    // Unprotected minimal-mock legacy synthetic hyphenated test fixture IDs only.
    await args.store.batch(plan.ops);
  }

  if (committedDialogRevision !== undefined) {
    dialogOp.value = { ...dialogOp.value, dialogRevision: committedDialogRevision };
  }
  await registerDialogOwner({
    store: { get: (key) => args.store.read(key, { remote: false }), put: (key, value) => args.store.write(key, value) },
    dialogId: plan.dialogId, ownerId: args.userId, spaceId: args.input.spaceId, source: "cli-local",
  });

  if (__perfEnabled) {
    const ms = (performance.now() - __perfT0).toFixed(1);
    diagLog.info(`perf writeDialog C:store-batch (cumulative): ${ms}ms`);
  }

  let tokenOps: Array<{ type: "put"; key: string; value: any }> = [];
  try {
    tokenOps = await writeLocalTokenRecord({
      store: args.store,
      input: args.input,
      userId: args.userId,
      dialogId: plan.dialogId,
      now: args.now,
      createId: args.createId,
      output: args.output,
    });
  } catch (error) {
    args.output?.write(
      `[nolo] Token usage record write failed (non-fatal): ${toErrorMessage(error)}\n`,
    );
  }
  if (__perfEnabled) {
    const ms = (performance.now() - __perfT0).toFixed(1);
    diagLog.info(`perf writeDialog D:token-record (cumulative): ${ms}ms`);
  }

  const hasSubjectRefs = localTurnHasSubjectRefs(args.input);
  let memoryCaptureResults: CliMemoryCaptureResult[] = [];
  const reportCapture = (results: CliMemoryCaptureResult[]) => {
    memoryCaptureResults = results;
    for (const result of results) {
      diagLog.info(`memory_capture ${result.status}: ${result.reason}`);
    }
  };
  // Receipt sources are already persisted; never substitute generated save-time IDs.
  const captureSources = await readCliCaptureSources({ input: args.input,
    dialogId: plan.dialogId, userId: args.userId, persistedUserMessageIds: plan.captureUserMessageIds,
    read: key => prefetchedUserMessages.has(key)
      ? Promise.resolve(prefetchedUserMessages.get(key))
      : args.store.read(key, { remote: false }),
  }).catch(() => []);
  let remoteSyncResult: RemoteDialogSyncResult = { attempted: false };
  const structuredTurn = buildRemoteDialogSyncTurn({
    dialogId: plan.dialogId,
    userId: args.userId,
    planOps: plan.ops,
    captureSources,
    ...(tokenOps.length > 0 ? { extraOps: tokenOps } : {}),
  });
  const syncToRemoteOnly = async (fetchImpl: CliFetchImpl): Promise<RemoteDialogSyncResult> => {
    try {
      const targetServerUrl = resolveRuntimeServerUrl(args.env);
      const remoteBaseRevision =
        targetServerUrl &&
        typeof existingDialog?.serverOrigin === "string" &&
        normalizeServerOrigin(existingDialog.serverOrigin) ===
          normalizeServerOrigin(targetServerUrl) &&
        typeof existingDialog?.dialogRevision === "number"
          ? existingDialog.dialogRevision
          : undefined;
      const syncResult = args.userId === "local" ? { attempted: false as const } :
        await syncLocalDialogEvidenceToRemote({
          env: args.env,
          fetchImpl,
          input: args.input,
          turn: structuredTurn,
          localStore: args.store,
          output: args.output,
          userId: args.userId,
          commandId: turnCommandId,
          ...(remoteBaseRevision !== undefined ? { remoteBaseRevision } : {}),
        });
      remoteSyncResult = syncResult;
      if (__perfEnabled) diagLog.info(`perf writeDialog E:remote-commit (proc=${performance.now().toFixed(1)}ms)`);
      if (!syncResult.attempted) {
        if (hasSubjectRefs) args.output?.write(
          "[nolo] Local dialog evidence is local-only; set NOLO_SERVER and AUTH_TOKEN to make subjectRefs remotely queryable.\n");
        const result = args.input.result.stopReason !== "done" || args.input.result.error
          ? { status: "skipped" as const, reason: "turn_not_completed" }
          : { status: "deferred" as const, reason: !resolveRuntimeServerUrl(args.env) ? "server_not_configured" :
            args.userId === "local" || !resolveRuntimeAuthToken(args.env) ? "not_authenticated" : "remote_sync_unavailable" };
        reportCapture([result]);
        return syncResult;
      }
      if (!syncResult.synced) {
        const safeHttp =
          typeof syncResult.httpStatus === "number" && Number.isInteger(syncResult.httpStatus)
            ? `http=${syncResult.httpStatus}`
            : "";
        const safeServer =
          typeof syncResult.serverStatus === "string" && /^[a-z0-9_]{1,48}$/i.test(syncResult.serverStatus)
            ? `server=${syncResult.serverStatus}`
            : "";
        const diagSuffix = [safeHttp, safeServer].filter(Boolean).join(" ");
        args.output?.write(
          `[nolo] Remote dialog sync skipped (${syncResult.reason})${diagSuffix ? ` [${diagSuffix}]` : ""}; local history retained.\n`,
        );
        reportCapture([{ status: "deferred", reason: syncResult.reason }]);
        return syncResult;
      }
      return syncResult;
    } catch (error) {
      reportCapture([{ status: "deferred", reason: "remote_sync_failed" }]);
      throw error;
    }
  };
  const captureAfterSync = async (syncResult: RemoteDialogSyncResult): Promise<void> => {
    if (!syncResult.attempted || !syncResult.synced) return;
    const __capT0 = __perfEnabled ? performance.now() : 0;
    reportCapture(
      await captureCliCompletedTurn({
        input: args.input,
        dialogId: plan.dialogId,
        sources: captureSources,
        env: args.env,
        fetchImpl: args.fetchImpl,
      }),
    );
    if (__perfEnabled) diagLog.info(`perf writeDialog F:memory-capture: +${(performance.now() - __capT0).toFixed(1)}ms (proc=${performance.now().toFixed(1)}ms)`);
  };
  // Exit-owned sync drains ONLY durable dialog evidence commit (`/dialogs/turn/commit`),
  // never blocking process exit or failing exit code on non-critical memory capture.
  // Callers awaiting `remoteSyncPromise` (TUI / background capture tests) still observe capture completion.
  const syncPromise = hasSubjectRefs && !keptLease
    ? syncToRemoteOnly(args.fetchImpl).then(async (result) => {
        if (result.attempted && !result.synced) {
          throw new Error(`remote dialog evidence write failed: ${result.reason}`);
        }
        await captureAfterSync(result);
      })
    : startOwnedDialogSync(args.fetchImpl, syncToRemoteOnly, (result) =>
        result.attempted && !result.synced ? result.reason : undefined,
      ).then((result) => captureAfterSync(result));
  // Once a kept lease has committed locally, a failed upload must not make
  // callers retry that history write as a fresh command. Report it separately.
  const syncCompletion = syncPromise.then(() => undefined);
  const remoteSyncPromise = hasSubjectRefs && !keptLease ? syncCompletion : syncCompletion.catch(error => {
    args.output?.write(`[nolo] Remote dialog evidence sync failed; class=${classifyDialogSyncFailure(error)}; local history retained; remote sync incomplete.\n`);
  });
  if (hasSubjectRefs) await remoteSyncPromise;

  // PERF: title 后台 patch——titlePromise resolve 后通过持库者 patchDialogMetadata
  // 原子更新 title + titleSource + titleUpdatedAt（若同步到远端则走 /api/v1/dialogs/turn/metadata），
  // 绝不覆盖历史或伪造高 revision。
  let titlePatchPromise: Promise<string | null> | undefined;
  if (titlePromise) {
    titlePatchPromise = titlePromise.then(async (resolvedTitle) => {
      if (!resolvedTitle) return null;
      try {
        const existing = await args.store.read(dialogKey, { remote: false }) ?? await args.store.read(dialogKey);
        if (!existing || typeof existing !== "object") return null;
        // 尊重 manual title：用户手动设的标题不被 LLM 覆盖。
        if (existing?.titleSource === "manual") return null;
        // H-1 修复：竞态保护——如果 patch 读回的 record 的 titleUpdatedAt
        // 比本轮（nowMs）更新，说明已有更新的 turn 写过这条 dialog。跳过
        // patch 避免用旧 turn 的 titleUpdatedAt 覆盖新 turn 的值（会污染
        // 新 turn 的 title 30 分钟节流判断）。
        const existingTitleUpdatedAtMs = parseTitleUpdatedAtMs(existing);
        if (existingTitleUpdatedAtMs > nowMs) return null;
        const patch: DialogMetadataPatch = {
          title: resolvedTitle,
          titleSource: "auto",
          titleUpdatedAt: new Date(nowMs).toISOString(),
        };
        const expectedTitleUpdatedAt =
          typeof existing.titleUpdatedAt === "string" ? existing.titleUpdatedAt : null;
        const titleCommandId = sanitizeDialogTurnIdentifier(`title-${plan.dialogId}-${nowMs}`, "title");
        if (
          isDialogTurnRef(dialogRef) ||
          effectiveDialogTurn ||
          isDialogAuthorityProtectedStore(args.store) ||
          typeof existing.dialogRevision === "number"
        ) {
          const patchRes = await runKeyed(`local-dialog-post:${dialogKey}`, () =>
            localAuthority.patchDialogMetadata({
              dialogRef,
              commandId: titleCommandId,
              patch,
              expectedTitleUpdatedAt,
            }),
          );
          if (patchRes.status !== "patched") return null;
        } else {
          await args.store.write(dialogKey, {
            ...existing,
            ...patch,
          });
        }
        if (args.userId !== "local" && resolveRuntimeServerUrl(args.env) && resolveRuntimeAuthToken(args.env)) {
          await remoteSyncPromise.catch(() => {});
          if (remoteSyncResult.attempted && remoteSyncResult.synced) {
            await patchRemoteDialogMetadata({
              env: args.env,
              fetchImpl: args.fetchImpl,
              userId: args.userId,
              dialogId: plan.dialogId,
              patch,
              expectedTitleUpdatedAt,
              commandId: titleCommandId,
              localStore: args.store,
            }).catch(() => {});
          }
        }
        return resolvedTitle;
      } catch {
        // 静默失败：下一轮 needsTitleUpdate 仍为 true（titleUpdatedAt 未刷新），
        // 会重新生成。不值得为此打扰用户。
        return null;
      }
    });
  }

  if (__perfEnabled) {
    const ms = (performance.now() - __perfT0).toFixed(1);
    diagLog.info(`perf writeDialog total (blocking): ${ms}ms`);
  }
  if (keptLease && committedDialogRevision !== undefined) {
    keptLease.baseRevision = committedDialogRevision;
    keptLeaseWriteCounts.set(keptLease, writeCount + 1);
  }
  return { dialogId: plan.dialogId, title: plan.title, dialogRevision: committedDialogRevision, titlePatchPromise, remoteSyncPromise, get remoteSyncResult() { return remoteSyncResult; }, get memoryCaptureResults() { return memoryCaptureResults; } };
}

export function resolveCliDialogRecordKey(userId: string, dialogId: string): string {
  if (dialogId.startsWith("dialog-") && !dialogId.includes("-msg-")) {
    return dialogId;
  }
  return `dialog-${userId}-${dialogId}`;
}

export async function loadCliDialogSummary(args: {
  store: HybridRecordStore;
  userId: string;
  dialogId: string;
}): Promise<{
  summary: string;
  summarizedBeforeId?: string;
  sourceHash?: string;
  sourceCount?: number;
  schemaVersion?: unknown;
  referenceKeys?: string[];
} | null> {
  const dialogKey = resolveCliDialogRecordKey(args.userId, args.dialogId);
  const record = await args.store.read(dialogKey);
  if (!record || typeof record !== "object") return null;
  const summary =
    typeof (record as any).summary === "string"
      ? (record as any).summary.trim()
      : "";
  if (!summary) return null;
  const summarizedBeforeId = (record as any).summarizedBeforeId;
  const sourceHash = (record as any).sourceHash;
  const sourceCount = (record as any).sourceCount;
  // 键存在即透传（值为任意），由 validateStoredSummary 判无效：
  // 畸形值（null / "2" / 非数字）也必须触发失效，不能静默当成字段缺失按 v1 信任。
  const schemaVersion = (record as any).schemaVersion;
  return {
    summary,
    ...(typeof summarizedBeforeId === "string" && summarizedBeforeId
      ? { summarizedBeforeId }
      : {}),
    ...(typeof sourceHash === "string" && sourceHash
      ? { sourceHash }
      : {}),
    ...(typeof sourceCount === "number" && sourceCount > 0
      ? { sourceCount }
      : {}),
    ...("schemaVersion" in record ? { schemaVersion } : {}),
    ...(Array.isArray((record as any).referenceKeys)
      ? { referenceKeys: (record as any).referenceKeys.filter((key: unknown): key is string => typeof key === "string") }
      : {}),
  };
}

export async function saveCliDialogSummary(args: {
  store: HybridRecordStore;
  userId: string;
  dialogId: string;
  summary: string;
  summarizedBeforeId?: string;
  sourceHash?: string;
  sourceCount?: number;
  schemaVersion?: number;
  referenceKeys?: string[];
}): Promise<void> {
  const dialogKey = resolveCliDialogRecordKey(args.userId, args.dialogId);
  const existing = (await args.store.read(dialogKey)) ?? {};
  // 身份口径：existing.id 优先（既有语义），缺失时按共享 dialogKeyIdentity 从 key 取裸
  // id——不能再按「最后一个 '-'」切，否则 UUID dialogId 会被截成 `2245777f3ec3` 并
  // 同时写进记录 id 与 ownership registry（dialogown-<dialogId>）。
  const bareId =
    typeof (existing as any).id === "string" && (existing as any).id
      ? (existing as any).id
      : args.dialogId.startsWith("dialog-")
        ? dialogIdFromKey(dialogKey)
        : args.dialogId;
  const compressionCount =
    typeof (existing as any).compressionCount === "number"
      ? (existing as any).compressionCount + 1
      : 1;
  await registerDialogOwner({
    store: { get: (key) => args.store.read(key, { remote: false }), put: (key, value) => args.store.write(key, value) },
    dialogId: bareId, ownerId: args.userId, source: "cli-summary",
  });
  await args.store.write(dialogKey, {
    ...existing,
    id: bareId,
    dbKey: dialogKey,
    type: "dialog",
    userId: args.userId,
    summary: args.summary,
    ...(args.summarizedBeforeId !== undefined
      ? { summarizedBeforeId: args.summarizedBeforeId }
      : {}),
    ...(args.sourceHash !== undefined
      ? { sourceHash: args.sourceHash }
      : {}),
    ...(args.sourceCount !== undefined
      ? { sourceCount: args.sourceCount }
      : {}),
    ...(args.schemaVersion !== undefined
      ? { schemaVersion: args.schemaVersion }
      : {}),
    referenceKeys: Array.from(new Set([
      ...(Array.isArray((existing as any).referenceKeys)
        ? (existing as any).referenceKeys.filter((key: unknown): key is string => typeof key === "string")
        : []),
      ...(args.referenceKeys ?? []),
    ])),
    compressionCount,
    updatedAt: new Date().toISOString(),
  });
}

/**
 * 从本地 per-dialog 记录读取上一次 provider 调用的真实 input tokens（方案 a）。
 * 仅当数值有效 (>0 且有限) 时返回，缺失或异常返回 null 回退估算路径。
 */
export async function loadCliDialogLastContextUsage(args: {
  store: HybridRecordStore;
  userId: string;
  dialogId: string;
}): Promise<{ inputTokens?: number } | null> {
  const dialogKey = resolveCliDialogRecordKey(args.userId, args.dialogId);
  const record = await args.store.read(dialogKey, { remote: false });
  if (!record || typeof record !== "object") return null;
  const lastInputTokens = (record as any).lastInputTokens;
  if (
    typeof lastInputTokens === "number" &&
    Number.isFinite(lastInputTokens) &&
    lastInputTokens > 0
  ) {
    return { inputTokens: lastInputTokens };
  }
  return null;
}

/**
 * MEDIUM-1: parse titleUpdatedAt (ms epoch) from an existing dialog record for
 * the writeDialog throttle. Mirrors dialogWritePlan.parseTitleUpdatedAtMs.
 * Returns 0 when absent/unparseable — writeDialog treats 0 conservatively
 * (don't regenerate when a non-empty title already exists).
 */
function parseTitleUpdatedAtMs(existingDialog: any): number {
  const raw = existingDialog?.titleUpdatedAt;
  if (typeof raw === "number" && !Number.isNaN(raw)) return raw;
  if (typeof raw === "string" && raw.trim()) {
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return 0;
}
