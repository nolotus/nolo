import { normalizeListAgentsKeys } from "core/listAgentsKeys";
import type { CliKvDb } from "./client/hybridRecordStore";
import type { CliFetchImpl } from "./cliFetch";
import {
  deriveCredentialGroup,
  summarizeCredentialGroups,
  type CredentialKind,
  type CredentialGroupSummary,
  type SafeAgentSummary,
  type SafeAgentSummaryOptions,
} from "ai/agent/safeAgentSummary";
import { toDiscoverySafeAgentSummary } from "ai/agent/agentDiscovery";
import { isAgentUnavailableNow } from "ai/agent/agentAvailabilityShared";
export {
  isAgentUnavailableNow,
  deriveCredentialGroup,
  summarizeCredentialGroups,
  type CredentialKind,
  type CredentialGroupSummary,
};
import {
  listUserRecordsFromServers,
  readLiveDbRecordAfterTombstoneMerge,
} from "./globalRecordOperations";
import { agentRecordHasConfiguredCredential } from "./agentRecordHelpers";
import { isTombstoneRecord } from "../database/tombstones";
import {
  isOwnedAgentKey,
  ownedAgentKey,
  ownedAgentKeyPrefix,
  parseOwnedAgentId,
  publicAgentKey,
  PUBLIC_AGENT_KEY_PREFIX,
} from "core/prefix";

import type { AgentQuota } from "ai/agent/quotaSnapshot";

export type ListedAgent = {
  id: string;
  privateKey: string;
  publicKey: string;
  name: string;
  model: string;
  handle?: string;
  introduction?: string;
  provider?: string;
  /** Custom endpoint；只用于计费归类（订阅端点识别），不进 safe 输出。 */
  customProviderUrl?: string;
  inputPrice?: number;
  outputPrice?: number;
  updatedAt: string | number | null;
  isPublicFlag: boolean;
  publicRecordExists: boolean;
  type: string | null;
  tools: string[];
  credentialConfigured: boolean;
  credentialRef?: string;
  apiKeyRef?: string;
  credentialGroup?: string;
  credentialKind?: CredentialKind;
  /** 执行来源：platform=平台API  custom=自定义API  cli=订阅制 CLI 工具。 */
  apiSource?: string;
  /** apiSource=cli 时的具体 CLI（copilot/codex/claude 等订阅）。 */
  cliProvider?: string;
  /** Epoch ms when the provider is expected to become available again. */
  nextAvailableAt?: number;
  /** 上游最近一次上报的配额快照。 */
  quota?: AgentQuota;
  /**
   * 仅收藏水化分支设置：非自有 agent 的属主 userId。toSafeAgentSummary →
   * resolveBillingSource 靠它识别 owner_subscription（缺失会被封顶成
   * platform_credits，误导编排者去索取平台积分授权）。
   */
  ownerId?: string;
  /** 属主用户 ID，统一与 resolveCredentialKey / resolveAgentOwnerUserId 对齐 */
  userId?: string;
  ownerUserId?: string;
  agentKey?: string;
  /**
   * 仅收藏水化分支设置：本次用调用者凭据读成功的那把 key（证明可解析）。
   * 空间共享 / grant 的他人 agent 既非自有也无 public 记录，没有它
   * agentKey 会被整个省略，列表里表现为「不可派发」。
   */
  verifiedAgentKey?: string;
};

function parseAgentRecordId(privateKey: string, explicitId?: string) {
  if (explicitId) return explicitId;
  const agentMatch = privateKey.match(/^agent-[^-]+-(.+)$/i);
  return agentMatch?.[1] ?? "";
}

function buildCompanionKeys(rawId: string, userId: string) {
  return {
    privateKey: ownedAgentKey(userId, rawId),
    publicKey: publicAgentKey(rawId),
  };
}

export function normalizeListedAgent(record: any): ListedAgent | null {
  if (isTombstoneRecord(record)) return null;
  const privateKey = typeof record?.dbKey === "string" ? record.dbKey : "";
  const explicitId = typeof record?.id === "string" && record.id ? record.id : undefined;
  const ownerUserId = typeof record?.userId === "string" ? record.userId : "";
  const rawId = explicitId
    || (ownerUserId ? parseOwnedAgentId(privateKey, ownerUserId) : null)
    || parseAgentRecordId(privateKey, explicitId);
  if (!privateKey || !rawId || !ownerUserId) return null;
  const keys = buildCompanionKeys(rawId, ownerUserId);
  const credentialConfigured = agentRecordHasConfiguredCredential(record);
  const credentialRef = typeof record?.credentialRef === "string" && record.credentialRef
    ? record.credentialRef
    : undefined;
  const apiKeyRef = typeof record?.apiKeyRef === "string" && record.apiKeyRef
    ? record.apiKeyRef
    : undefined;
  const rawCredRef = apiKeyRef || credentialRef;
  const credInfo = deriveCredentialGroup(record?.credentialGroup ?? rawCredRef);
  const credentialGroup = record?.credentialGroup ?? credInfo?.credentialGroup;
  const credentialKind = record?.credentialKind ?? credInfo?.credentialKind;

  return {
    id: rawId,
    privateKey,
    publicKey: keys.publicKey,
    userId: ownerUserId,
    ownerUserId,
    agentKey: privateKey,
    name: typeof record?.name === "string" && record.name ? record.name : "(unnamed)",
    model: typeof record?.model === "string" && record.model ? record.model : "-",
    ...(typeof record?.handle === "string" && record.handle ? { handle: record.handle } : {}),
    ...(typeof record?.introduction === "string" && record.introduction
      ? { introduction: record.introduction }
      : typeof record?.description === "string" && record.description
        ? { introduction: record.description }
        : {}),
    ...(typeof record?.provider === "string" && record.provider ? { provider: record.provider } : {}),
    // 仅供 resolveBillingSource 判定订阅端点（Step Plan / OpenCode Go 等），
    // safe 投影不输出它。缺了它本地 agent list 会把订阅端点全报成 user_api。
    ...(typeof record?.customProviderUrl === "string" && record.customProviderUrl
      ? { customProviderUrl: record.customProviderUrl }
      : {}),
    ...(typeof record?.inputPrice === "number" && Number.isFinite(record.inputPrice)
      ? { inputPrice: record.inputPrice }
      : {}),
    ...(typeof record?.outputPrice === "number" && Number.isFinite(record.outputPrice)
      ? { outputPrice: record.outputPrice }
      : {}),
    updatedAt:
      typeof record?.updatedAt === "string" || typeof record?.updatedAt === "number"
        ? record.updatedAt
        : typeof record?.createdAt === "string" || typeof record?.createdAt === "number"
          ? record.createdAt
          : typeof record?.created === "string" || typeof record?.created === "number"
            ? record.created
            : null,
    isPublicFlag: !!record?.isPublic,
    publicRecordExists: false,
    type: typeof record?.type === "string" ? record.type : null,
    tools: Array.isArray(record?.tools)
      ? record.tools.filter((tool: unknown): tool is string => typeof tool === "string")
      : [],
    credentialConfigured,
    credentialRef,
    apiKeyRef,
    ...(credentialGroup !== undefined ? { credentialGroup } : {}),
    ...(credentialKind !== undefined ? { credentialKind } : {}),
    ...(typeof record?.apiSource === "string" && record.apiSource
      ? { apiSource: record.apiSource }
      : {}),
    ...(typeof record?.cliProvider === "string" && record.cliProvider
      ? { cliProvider: record.cliProvider }
      : {}),
    ...(typeof record?.nextAvailableAt === "number" && Number.isFinite(record.nextAvailableAt)
      ? { nextAvailableAt: record.nextAvailableAt }
      : {}),
    ...(record?.quota && typeof record.quota === "object" && Array.isArray(record.quota.windows)
      ? { quota: record.quota }
      : {}),
  };
}

/**
 * `--safe` 输出用的 agent 摘要：统一走 agentDiscovery 的
 * `toDiscoverySafeAgentSummary`。ListedAgent.publicRecordExists === false
 * 会通过 record 字段传导给 toSafeAgentSummary，省略不可解析的 publicKey
 * （行为与旧实现一致，投影逻辑不再重复维护）。
 */
export function toSafeListedAgentSummary(
  agent: ListedAgent,
  options?: SafeAgentSummaryOptions
): SafeAgentSummary {
  return toDiscoverySafeAgentSummary(agent, options);
}

export function sortListedAgents(agents: ListedAgent[]) {
  agents.sort((a, b) => {
    const ta = a.updatedAt == null ? 0 : new Date(a.updatedAt).getTime();
    const tb = b.updatedAt == null ? 0 : new Date(b.updatedAt).getTime();
    return tb - ta;
  });
  return agents;
}

function readArgValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index === -1) return undefined;
  const value = index >= 0 ? args[index + 1] : undefined;
  if (!value || value.startsWith("--")) {
    throw new Error(`Missing value for flag '${flag}'`);
  }
  return value;
}

export function parseAgentListArgs(args: string[]) {
  const encodedKeys = readArgValue(args, "--agent-keys");
  return {
    agentKeys: normalizeListAgentsKeys(encodedKeys === undefined ? undefined : JSON.parse(encodedKeys)),
    wantJson: args.includes("--json"),
    wantSafe: args.includes("--safe"),
    publicOnly: args.includes("--public-only"),
    idsOnly: args.includes("--ids-only"),
    scope: readArgValue(args, "--scope"),
    query: readArgValue(args, "--query"),
    showUnavailable: args.includes("--show-unavailable"),
    // --safe 默认输出精简投影（与 server listAgents 一致，防大列表被截断）；
    // --verbose 拿回完整字段集排障。
    verbose: args.includes("--verbose"),
    compact: args.includes("--compact"),
    fragmentOffset: readArgValue(args, "--fragment-offset"),
    fragmentAgentKey: readArgValue(args, "--fragment-agent-key"),
    fragmentDigest: readArgValue(args, "--fragment-digest"),
    limit: readArgValue(args, "--limit") ?? undefined,
    offset: readArgValue(args, "--offset") ?? undefined,
  };
}

export async function listLocalCachedAgents(args: {
  db: CliKvDb;
  userId: string;
}) {
  const privateRecords = new Map<string, any>();
  const publicKeys = new Set<string>();
  // 只扫两个前缀区间，不做全库扫描：本地库含大量 dialog/message 记录，
  // 实测全库迭代 30s 仅扫 2800 条，会让 /switch 永远停在「正在加载」。
  const ownedPrefix = ownedAgentKeyPrefix(args.userId);
  for (const prefix of [ownedPrefix, PUBLIC_AGENT_KEY_PREFIX]) {
    for await (const [key, value] of args.db.iterator({ gte: prefix, lte: `${prefix}\uffff` })) {
      if (typeof key !== "string" || !value || typeof value !== "object") continue;
      if (isTombstoneRecord(value)) continue;
      if (isOwnedAgentKey(key, args.userId)) {
        privateRecords.set(key, { ...(value as Record<string, unknown>), dbKey: key });
        continue;
      }
      if ((key as string).startsWith(PUBLIC_AGENT_KEY_PREFIX)) {
        publicKeys.add(key);
      }
    }
  }

  const agents = sortListedAgents(
    [...privateRecords.values()]
      .map((record) => normalizeListedAgent(record))
      .filter((agent): agent is ListedAgent => agent != null)
  );

  for (const agent of agents) {
    agent.publicRecordExists = publicKeys.has(agent.publicKey);
  }
  return agents;
}

async function hasReadableRecord(args: {
  authToken: string;
  dbKey: string;
  fallbackFetchImpl?: CliFetchImpl;
  fetchImpl: CliFetchImpl;
  serverUrl: string;
  readDbRecord: (args: {
    authToken: string;
    dbKey: string;
    fallbackFetchImpl?: CliFetchImpl;
    fetchImpl: CliFetchImpl;
    serverUrl: string;
  }) => Promise<any>;
}) {
  try {
    await args.readDbRecord(args);
    return true;
  } catch {
    return false;
  }
}

export async function listRemotePublicAgents(args: {
  authToken: string;
  fetchImpl: CliFetchImpl;
  serverUrl: string;
  limit?: number;
  query?: string;
}): Promise<{ agents: ListedAgent[]; total: number; hasMore: boolean; truncated: boolean }> {
  const MAX_CEILING = 2000;
  const targetLimit = typeof args.limit === "number"
    ? Math.min(Math.max(1, args.limit), MAX_CEILING)
    : args.query
      ? MAX_CEILING
      : 500;
  let currentOffset = 0;
  let accumulated: any[] = [];
  let upstreamTotal = 0;
  let upstreamHasMore = false;
  let isTruncated = false;
  const batchLimit = 100;
  let iteration = 0;
  const seenIds = new Set<string>();
  const searchName = args.query && typeof args.query === "string" && args.query.trim()
    ? args.query.trim()
    : undefined;

  while (accumulated.length < targetLimit && iteration < 20) {
    iteration++;
    const toFetch = Math.min(batchLimit, targetLimit - accumulated.length);
    try {
      const response = await args.fetchImpl(`${args.serverUrl}/rpc/getPublicAgents`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${args.authToken}` },
        body: JSON.stringify({
          limit: toFetch,
          offset: currentOffset,
          summary: true,
          ...(searchName ? { searchName } : {}),
        }),
      });
      if (!response.ok) {
        // 弹性降级 (fail-open)：上游请求失败时标记截断并保留已拉取数据
        isTruncated = true;
        break;
      }
      const payload: any = await response.json();
      const resultObj = payload?.data && typeof payload.data === "object" && !Array.isArray(payload.data)
        ? payload.data
        : payload;
      const records = Array.isArray(resultObj?.data)
        ? resultObj.data
        : Array.isArray(payload?.data) ? payload.data : [];

      let newBatchCount = 0;
      for (const item of records) {
        const id = item?.id ?? item?.dbKey;
        if (!id || !seenIds.has(id)) {
          if (id) seenIds.add(id);
          accumulated.push(item);
          newBatchCount++;
        }
      }

      upstreamTotal = typeof resultObj?.total === "number" ? resultObj.total : accumulated.length;
      upstreamHasMore = Boolean(resultObj?.hasMore ?? (currentOffset + records.length < upstreamTotal));

      if (!upstreamHasMore || records.length === 0 || newBatchCount === 0) break;
      currentOffset += records.length;
    } catch {
      // 网络抖动/异常弹性降级
      isTruncated = true;
      break;
    }
  }

  const agents = accumulated
    .filter((record: any) => record?.isPublic === true)
    .map((record: any) => normalizeListedAgent({ ...record, userId: record?.userId || "system" }))
    .filter((agent: ListedAgent | null): agent is ListedAgent => agent != null)
    .map((agent: ListedAgent) => ({ ...agent, publicRecordExists: true }));

  return {
    agents,
    total: upstreamTotal,
    hasMore: upstreamHasMore,
    truncated: isTruncated || (upstreamHasMore && accumulated.length < upstreamTotal),
  };
}

export async function listRemoteAgents(args: {
  authToken: string;
  fallbackFetchImpl?: CliFetchImpl;
  fetchImpl: CliFetchImpl;
  serverUrl: string;
  userId: string;
  queryUserRecords: (args: {
    authToken: string;
    fallbackFetchImpl?: CliFetchImpl;
    fetchImpl: CliFetchImpl;
    serverUrl: string;
    userId: string;
    type: "agent";
  }) => Promise<any[]>;
  readDbRecord: (args: {
    authToken: string;
    dbKey: string;
    fallbackFetchImpl?: CliFetchImpl;
    fetchImpl: CliFetchImpl;
    serverUrl: string;
  }) => Promise<any>;
}) {
  const recordGroups = [await args.queryUserRecords({ ...args, type: "agent" as const })];
  const agents = sortListedAgents(
    recordGroups
      .flat()
      .map((record) => normalizeListedAgent(record))
      .filter((agent): agent is ListedAgent => agent != null)
  );
  await Promise.all(
    agents.map(async (agent) => {
      agent.publicRecordExists = await hasReadableRecord({
        authToken: args.authToken,
        dbKey: agent.publicKey,
        fallbackFetchImpl: args.fallbackFetchImpl,
        fetchImpl: args.fetchImpl,
        serverUrl: args.serverUrl,
        readDbRecord: args.readDbRecord,
      });
    })
  );
  return agents;
}

export async function listRemoteAgentsAcrossServers(args: {
  authToken: string;
  fallbackFetchImpl?: CliFetchImpl;
  fetchImpl: CliFetchImpl;
  serverUrls: string[];
  userId: string;
}) {
  const remoteResult = await listUserRecordsFromServers({
    authToken: args.authToken,
    fallbackFetchImpl: args.fallbackFetchImpl,
    fetchImpl: args.fetchImpl,
    label: "agent query",
    serverUrls: args.serverUrls,
    type: "agent",
    userId: args.userId,
  });
  const agents = sortListedAgents(
    remoteResult.records
      .map((record) => normalizeListedAgent(record))
      .filter((agent): agent is ListedAgent => agent != null)
  );
  return { agents, failures: remoteResult.failures };
}

/**
 * 拉取用户收藏的 agent（web 收藏功能的同一 RPC：POST /rpc/listFavorites）。
 * 返回 agentKey → favoritedAt；多服务器合并取最新，无时间戳时以 1 标记。
 * 单个服务器失败静默跳过（目录展示不阻塞）。
 */
export async function listFavoriteAgentIdsAcrossServers(args: {
  authToken: string;
  fetchImpl: CliFetchImpl;
  serverUrls: string[];
  /** Optional diagnostics; legacy callers still receive best-effort favorites. */
  onFailure?: (serverUrl: string) => void;
  /**
   * Optional out-param: 服务端在**收藏写入时**采集的显示摘要（displayTitle /
   * displayAvatarFileId）也一并带出来。
   * 三态：displayTitle === undefined = 从未采集（老收藏记录）；"" = 采集过但为空。
   * 老服务端不返回这些字段 → 这里就没有条目（向后兼容）。
   */
  summariesByKey?: Record<string, { displayTitle?: string; displayAvatarFileId?: string | null }>;
}): Promise<Record<string, number>> {
  const favoritedAtByKey: Record<string, number> = {};
  await Promise.all(
    args.serverUrls.map(async (serverUrl) => {
      try {
        const res = await args.fetchImpl(`${serverUrl}/rpc/listFavorites`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${args.authToken}`,
          },
          body: JSON.stringify({ targetType: "agent" }),
        });
        if (!res.ok) throw new Error("favorites request failed");
        const data: any = await res.json();
        if (!Array.isArray(data?.items) && !Array.isArray(data?.ids)) {
          throw new Error("invalid favorites response");
        }
        const items = Array.isArray(data?.items) ? data.items : [];
        for (const item of items) {
          const id = typeof item?.id === "string" ? item.id : "";
          if (!id) continue;
          const at = Number(item?.favoritedAt) || 0;
          favoritedAtByKey[id] = Math.max(
            favoritedAtByKey[id] ?? 0,
            at || Date.now(),
          );
          if (
            args.summariesByKey &&
            (item?.displayTitle !== undefined || item?.displayAvatarFileId !== undefined)
          ) {
            args.summariesByKey[id] = {
              ...(typeof item?.displayTitle === "string"
                ? { displayTitle: item.displayTitle }
                : {}),
              ...(item?.displayAvatarFileId !== undefined
                ? { displayAvatarFileId: item.displayAvatarFileId }
                : {}),
            };
          }
        }
        const ids = Array.isArray(data?.ids) ? data.ids : [];
        for (const id of ids) {
          if (typeof id === "string" && id && !(id in favoritedAtByKey)) {
            favoritedAtByKey[id] = 1;
          }
        }
      } catch {
        args.onFailure?.(serverUrl);
        // 单服务器失败不阻塞目录
      }
    }),
  );
  return favoritedAtByKey;
}

export async function decorateAgentsWithPublicStatusAcrossServers(args: {
  agents: ListedAgent[];
  authToken: string;
  fallbackFetchImpl?: CliFetchImpl;
  fetchImpl: CliFetchImpl;
  serverUrls: string[];
}) {
  await Promise.all(
    args.agents.map(async (agent) => {
      try {
        const result = await readLiveDbRecordAfterTombstoneMerge({
          authToken: args.authToken,
          dbKey: agent.publicKey,
          fallbackFetchImpl: args.fallbackFetchImpl,
          fetchImpl: args.fetchImpl,
          serverUrls: args.serverUrls,
        });
        agent.publicRecordExists = result.record?.isPublic === true;
      } catch {
        agent.publicRecordExists = false;
      }
    })
  );
  return args.agents;
}
