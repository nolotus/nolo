import { TokenUsageData } from "ai/token/types";
import { DataType } from "create/types";
import { createTokenKey, createTokenStatsKey } from "database/keys";
import { ulid } from "ulid";
import { formatLocalDate as format } from "core/dateDisplay";
import { patch, read, selectById, write } from "database/dbSlice";
import { toast } from "app-contracts/toast";
import {
  createTokenRecord,
  saveTokenRecord,
} from "ai/token/saveTokenRecord";
import { createClientLogger } from "core/clientLogger";
import type { AccountSessionService } from "identity/types";
import { selectIdentityUser } from "identity/selectors";
import { prepareTokenUsageData } from "ai/token/prepareTokenUsageData";
import { findModelConfig } from "ai/llm/providers";
import { resolveMessageOwner } from "chat/messages/resolveMessageOwner";
import { applyTokenUsageToDayStats, type DayStats } from "ai/token/applyTokenUsageToDayStats";
import { runKeyed } from "core/keyedTaskQueue";

const logger = createClientLogger("token-usage");

const safeNonNegativeFinite = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

const updateStats = async (
  data: TokenUsageData,
  existingStats: DayStats | null,
  key: string,
  thunkApi: any
) => {
  try {
    const dateKey = format(data.timestamp ?? Date.now(), "yyyy-MM-dd");
    const newStats = applyTokenUsageToDayStats(existingStats, {
      userId: data.userId ?? "",
      timeKey: dateKey,
      model: data.model || "unknown",
      provider: data.provider || "unknown",
      input_tokens: data.input_tokens,
      output_tokens: data.output_tokens,
      cost: data.cost,
      cache_read_input_tokens: data.cache_read_input_tokens,
      cache_creation_input_tokens: data.cache_creation_input_tokens,
      agentId: data.agentId,
      entry_path: data.entry_path,
      billingCategory: data.billable ? "platform" : "subscription",
    });

    await (thunkApi.dispatch(
      write({
        data: { ...newStats, id: key, type: DataType.TOKEN },
        customKey: key,
        userId: data.userId,
      })
    ) as any).unwrap();

    return newStats;
  } catch (error) {
    logger.error(
      { key, userId: data.userId, error: (error as any).message },
      "Failed to update token stats"
    );
    toast.error("Failed to update token stats");
    throw error;
  }
};

/**
 * 客户端本地日用量统计更新。
 *
 * 架构说明 (Authority & Evolution)：
 * 1. 服务端是 token-stats-* 的唯一权威写入源（write/patch/delete 三处均已拦截客户端写 stats）。
 *    agent-run 与 chat-proxy 均由服务端原子写入 daily stats 与 dialog projection。
 * 2. 客户端此处仍保留本地 stats 写入，主要用于离线模式/local 用户本地状态展示与兼容既有单测契约。
 *    `resolveAuthorityReplicationServers` 已在客户端拦截 `token-stats-*` 复制（返回空列表），不再发往服务端。
 * 3. 后续规划：待按明细聚合（detail aggregation）读路径改造落地后，客户端日统计写入将彻底下线。
 */
export const saveTokenUsage = async (data: TokenUsageData, thunkApi: any) => {
  // 用 data.timestamp（而非 Date.now()）取 dateKey，与 updateStats 内的
  // timeKey 计算保持一致，避免零点交界处 DB Key 与 Payload timeKey 错配。
  const dateKey = format(data.timestamp ?? Date.now(), "yyyy-MM-dd");
  const tokenDayStatsKey = createTokenStatsKey(data.userId ?? "", dateKey);
  // per-key 串行队列防止并发 read-modify-write 丢失增量（与服务端 runKeyed 对齐）
  return runKeyed(tokenDayStatsKey, async () => {
    try {
      let currentStats = null;
      try {
        currentStats = await thunkApi.dispatch(read({
          dbKey: tokenDayStatsKey
        })).unwrap();
      } catch (err) {
        logger.warn({ tokenDayStatsKey }, "No existing stats found");
      }

      const updatedStats = await updateStats(
        data,
        currentStats,
        tokenDayStatsKey,
        thunkApi
      );

      return {
        success: true,
        id: ulid(Date.now()),
        record: updatedStats,
      };
    } catch (error: any) {
      logger.error(
        {
          key: tokenDayStatsKey,
          userId: data.userId,
          error: error.message,
          tokenData: {
            input: data.input_tokens,
            output: data.output_tokens,
            model: data.model,
          },
        },
        "Failed to process token usage"
      );

      toast.error("Failed to process token usage");
      throw error;
    }
  });
};

export const updateTokensAction = async (
  { dialogId, dialogKey, usage: legacyUsage, usageRecord, agentConfig }: any,
  thunkApi: any
) => {
  const initialState = thunkApi.getState();
  const currentUser = selectIdentityUser(initialState);
  // Same owner priority as message writes (resolveMessageOwner): dialog
  // config → dialog key (dialog-local-*) → account → "local". Logged-out
  // local dialogs produce token-local-* / token-stats-day-user-local-* and
  // hit the shared device-local no-replication boundary.
  const initialDialogConfig = dialogKey ? selectById(initialState, dialogKey) : null;
  const dialogConfigUserId = (initialDialogConfig as { userId?: unknown } | null)
    ?.userId;
  const ownerUserId = resolveMessageOwner({
    dialogConfigUserId:
      typeof dialogConfigUserId === "string" ? dialogConfigUserId : null,
    dialogKey: typeof dialogKey === "string" ? dialogKey : "",
    currentAccountUserId: currentUser?.userId ?? null,
  });
  const usageRaw = usageRecord?.usage ?? legacyUsage;
  const callId =
    (typeof usageRecord?.callId === "string" && usageRecord.callId.trim()
      ? usageRecord.callId.trim()
      : undefined) ??
    (typeof usageRaw?.provider_call_id === "string" && usageRaw.provider_call_id.trim()
      ? usageRaw.provider_call_id.trim()
      : undefined);
  const stableTokenKey = callId
    ? createTokenKey.recordForStableCall(ownerUserId, callId)
    : null;

  const executeUpdate = async () => {
    const state = thunkApi.getState();
    const timestamp = Date.now();
    const usageWithStableCallId = callId && !usageRaw?.provider_call_id
      ? { ...usageRaw, provider_call_id: callId }
      : usageRaw;
    const callAgentConfig = {
      ...agentConfig,
      ...(typeof usageRecord?.model === "string" ? { model: usageRecord.model } : {}),
      ...(typeof usageRecord?.provider === "string" ? { provider: usageRecord.provider } : {}),
    };
    const prepared = prepareTokenUsageData({
      rawUsage: usageWithStableCallId,
      agentConfig: callAgentConfig,
      userId: ownerUserId,
      username: currentUser?.username,
      // agentConfig.id is the canonical ulid; dbKey (agent-<userId>-<id>) is
      // always present on db records. Quick-chat may construct agentConfig with
      // only dbKey, so fall back to keep billing working (matches serverTokenWriter
      // which passes agentKey = dbKey directly).
      agentId: agentConfig?.id || agentConfig?.dbKey,
      dialogId,
      timestamp,
      entry_path: "web-chat",
    });
    const { usage, tokenData, recordProvider, billedModel } = prepared;
    const safeInputTokens = safeNonNegativeFinite(usage.input_tokens);
    const safeOutputTokens = safeNonNegativeFinite(usage.output_tokens);
    const safeCost = safeNonNegativeFinite(tokenData.cost);
    const result = { cost: safeCost, pay: tokenData.pay };

    const persistedTokenData = {
      ...tokenData,
      type: DataType.TOKEN,
      id: ulid(timestamp),
      dateKey: format(timestamp, "yyyy-MM-dd"),
      // Keep the same clock used for id/dateKey so record keys never see
      // undefined when a prepare helper omits timestamp.
      timestamp,
    } as TokenUsageData;
    const accountingAlreadyProjected = stableTokenKey
      ? Boolean(selectById(state, stableTokenKey))
      : false;

    // Display unit prices for the actually billed provider/model (e.g. Flash
    // fallback → official DeepSeek 1/2), not the agent snapshot that may still
    // carry nolo Ollama list prices after upstream fallback.
    const billedCatalog = findModelConfig(recordProvider, billedModel)?.price;
    const record = createTokenRecord(persistedTokenData, {
      cost: result.cost,
      inputPrice: billedCatalog?.input ?? agentConfig?.inputPrice,
      outputPrice: billedCatalog?.output ?? agentConfig?.outputPrice,
    });

    await saveTokenRecord(persistedTokenData, record as any, thunkApi, callId);
    // Always retry the detail write: its server handler owns ledger retry.
    // Local day/dialog/live projections, however, are exactly-once per call.
    if (accountingAlreadyProjected) {
      return {
        input_tokens: safeInputTokens,
        output_tokens: safeOutputTokens,
        cost: result.cost,
      };
    }
    await saveTokenUsage(persistedTokenData, thunkApi);

    if (persistedTokenData.billable === true ||
        (persistedTokenData.billable === undefined && result.cost > 0)) {
      // Phase 5: deduction goes straight to the explicit AccountSessionService
      // carried in the thunk extra (extra.accountSession). Null in SSR / local
      // edition → no deduction, matching the retired identity/actions shim.
      (thunkApi.extra?.accountSession as AccountSessionService | null | undefined)
        ?.deductBalance(result.cost);
    }

    if (dialogKey) {
      await runKeyed(`dialog-token-patch:${dialogKey}`, async () => {
        const latestState = thunkApi.getState();
        const dialogConfig =
          selectById(latestState, dialogKey) ??
          await thunkApi.dispatch(read({ dbKey: dialogKey })).unwrap();

        if (!dialogConfig) {
          throw new Error(`Dialog not found for token update: ${dialogKey}`);
        }

        await thunkApi.dispatch(
          patch({
            dbKey: dialogKey,
            changes: {
              inputTokens: safeNonNegativeFinite(dialogConfig.inputTokens) + safeInputTokens,
              outputTokens: safeNonNegativeFinite(dialogConfig.outputTokens) + safeOutputTokens,
              totalCost: safeNonNegativeFinite(dialogConfig.totalCost) + result.cost,
            },
          })
        ).unwrap();
      });
    }

    // 返回本轮最终记账结果；TopBar 展示由持久化 dialog 统计 + runtime live 增量合并得到
    return {
      input_tokens: safeInputTokens,
      output_tokens: safeOutputTokens,
      cost: result.cost,
    };
  };

  return stableTokenKey
    ? runKeyed(`token-call:${stableTokenKey}`, executeUpdate)
    : executeUpdate();
};
