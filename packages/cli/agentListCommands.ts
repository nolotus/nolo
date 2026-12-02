import { createListAgentsKeyMatcher } from "core/listAgentsKeys";
import { t } from "./i18n";
import { toErrorMessage } from "core/errorMessage";

import { formatQuotaSummary } from "ai/agent/quotaSnapshot";
import { summarizeCredentialGroups } from "ai/agent/safeAgentSummary";
import {
  buildAgentDiscoveryResult,
  matchesAgentQuery,
  resolvePaginationArgs,
  toDiscoverySafeAgentSummary,
} from "ai/agent/agentDiscovery";
import { getReadableCliDb, type AgentCommandDeps } from "./agentCommandSupport";
import { injectSpeedContextIntoListAgentsResult } from "ai/agent/candidateSpeedContext";

import { isLocalDispatchSpeedSource, isServerDispatchSpeedSource } from "ai/agent/dispatchSpeedProvenance";
import { listRecentRunRecords } from "./agentRunControl";
import { resolveRecentRunHealthContext } from "./recentRunHealthScan";

const createCliDispatchSampleDb = (db: any, userId: string, env: Record<string, string | undefined>) => {
  // Lazy metadata-only registry scan: no logs, messages or credential records.
  let localDialogs: Set<string> | undefined;
  return {
    iterator: (options: { gte?: string; lte?: string; gt?: string; limit?: number }) => db.iterator(options),
    isDispatchRun: async (dialogId: string, entryPath: string): Promise<boolean> => {
      if (entryPath === "cli-local") {
        localDialogs ??= new Set(listRecentRunRecords({ env, limit: 400 }).filter(run =>
          typeof run.dialogId === "string" && isLocalDispatchSpeedSource(run, run.dialogId, userId),
        ).map(run => run.dialogId!));
        return localDialogs.has(dialogId);
      }
      if (entryPath !== "agent-run") return false;
      try {
        return isServerDispatchSpeedSource(await db.get(`dialog-${userId}-${dialogId}`), dialogId, userId);
      } catch { return false; }
    },
  };
};
import { refreshSubscriptionQuotas } from "./subscriptionQuotaRefresh";
import {
  shouldClearCooldownFromQuota,
  resolveAgentAvailability,
  DEFAULT_PROVIDER_RETRY_MS,
  resolveCredentialCandidateKeys,
} from "ai/agent/agentAvailabilityShared";
import {
  decorateAgentsWithPublicStatusAcrossServers,
  listFavoriteAgentIdsAcrossServers,
  listLocalCachedAgents,
  listRemoteAgentsAcrossServers,
  listRemoteAgents,
  listRemotePublicAgents,
  normalizeListedAgent,
  parseAgentListArgs,
  isAgentUnavailableNow,
  type ListedAgent,
} from "./agentListHelpers";
import {
  applyCredentialAvailability,
  clearCredentialAvailabilityIfMarkedAt,
  readCredentialAvailability,
  readCredentialEntry,
  readEffectiveCredentialEntry,
  resolveCredentialKeyWithFallback,
} from "./credentialAvailability";
import {
  queryUserRecords,
  readDbRecord,
} from "./agentRecordHelpers";
import { buildSpaceLookup, getSpaceContentKeys } from "./cliSpaceHelpers";
import {
  parseUserIdFromAuthToken,
  readOption,
  resolveAuthToken,
  resolveServerCandidates,
  resolveServerUrl,
} from "./cliEnvHelpers";
import { readLiveDbRecordAfterTombstoneMerge } from "./globalRecordOperations";

/** 与 client/agentRun.ts 的 formatCooldownUntilLocal 同口径；避免引入 client 依赖。 */
function formatCooldownUntilLocal(at: Date, now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const time = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const sameDay =
    at.getFullYear() === now.getFullYear() &&
    at.getMonth() === now.getMonth() &&
    at.getDate() === now.getDate();
  return sameDay ? time : `${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${time}`;
}


export async function runAgentListCommand(
  args: string[],
  deps: AgentCommandDeps = {}
) {
  const env = deps.env ?? process.env;
  // Only the local host bridge injects this; no tool argument/CLI flag accepts caller identity.
  let planningCaller: import("ai/agent/agentDiscovery").PlanningCaller | undefined;
  try {
    const raw = JSON.parse(env.NOLO_PLANNING_CALLER ?? "null");
    if (raw && typeof raw === "object") planningCaller = {
      agentKey: typeof raw.agentKey === "string" ? raw.agentKey : undefined,
      effectiveModel: typeof raw.effectiveModel === "string" ? raw.effectiveModel : undefined,
      runKind: raw.runKind === "subtask" ? "subtask" : "interactive",
    };
  } catch { /* Missing/malformed host context remains unknown, never inferred from names. */ }

  const output = deps.output ?? process.stdout;
  const { wantJson, wantSafe, publicOnly, scope: requestedScope, idsOnly, showUnavailable, verbose, compact, limit, offset, query, agentKeys, fragmentOffset, fragmentAgentKey, fragmentDigest } = parseAgentListArgs(args);
  if (requestedScope && !["preferred", "public", "all"].includes(requestedScope)) {
    throw new Error(`Invalid scope '${requestedScope}'`);
  }
  if (requestedScope && publicOnly && requestedScope !== "public") {
    throw new Error(`Conflicting arguments: scope='${requestedScope}' conflicts with publicOnly=true.`);
  }
  // Keep the legacy CLI --public-only path on its existing companion-proof
  // filtering; explicit --scope=public uses the marketplace datasource.
  // 默认 scope 与共享 resolver（resolveDiscoveryScope）一致为 "all"：一次
  // listAgents 同时给出自有/收藏 + 公开目录；--scope=preferred 仍可显式只看自有。
  const scope = requestedScope ?? "all";
  const spaceInput = readOption(args, "--space") ?? readOption(args, "--space-id");

  const authToken = resolveAuthToken(args, env);
  if (!authToken) {
    output.write("[nolo] agent list requires an auth token. Run `nolo login` or set AUTH_TOKEN.\n");
    return 1;
  }

  const userId = parseUserIdFromAuthToken(authToken);
  if (!userId) {
    output.write("[nolo] agent list could not read userId from AUTH_TOKEN.\n");
    return 1;
  }

  const forceQuotaRefresh = args.includes("--refresh-quota");
  const fetchImpl = deps.fetchImpl ?? fetch;
  const fallbackFetchImpl = deps.fallbackFetchImpl;
  const serverUrl = resolveServerUrl(args, env);
  const serverUrls = resolveServerCandidates(args, env, serverUrl);

  try {
    const pagination = resolvePaginationArgs({ limit, offset });
    const hasQuery = Boolean(query && typeof query === "string" && query.trim());
    const MAX_UPSTREAM_CEILING = 2000;
    const upstreamLimit = Math.min(
      MAX_UPSTREAM_CEILING,
      hasQuery || agentKeys.length
        ? MAX_UPSTREAM_CEILING
        : Math.max(500, (pagination.offset ?? 0) + (pagination.limit ?? 100))
    );

    const ownAgentsPromise = (async (): Promise<{
      agents: ListedAgent[];
      source: "local-cache" | "remote-cache" | "global-cache";
      serverFailures: Array<{ serverUrl: string; error: string }>;
    }> => {
      try {
        const remoteResult = await listRemoteAgentsAcrossServers({
          authToken,
          fallbackFetchImpl,
          fetchImpl,
          serverUrls,
          userId,
        });
        return {
          agents: remoteResult.agents,
          serverFailures: remoteResult.failures,
          source: "global-cache",
        };
      } catch {
        try {
          const db = deps.db ?? await getReadableCliDb(output);
          return {
            agents: await listLocalCachedAgents({ db, userId }),
            serverFailures: [],
            source: "local-cache",
          };
        } catch {
          return {
            agents: await listRemoteAgents({
              authToken,
              fallbackFetchImpl,
              fetchImpl,
              serverUrl,
              userId,
              queryUserRecords,
              readDbRecord,
            }),
            serverFailures: [],
            source: "remote-cache",
          };
        }
      }
    })();

    const publicResultsPromise = scope !== "preferred"
      ? Promise.all(serverUrls.map((url) => listRemotePublicAgents({
          authToken, fetchImpl, serverUrl: url, limit: upstreamLimit, query: hasQuery ? query : undefined,
        })))
      : undefined;

    const spaceLookup = spaceInput ? buildSpaceLookup(spaceInput) : null;
    const spaceReadPromise = spaceLookup
      ? readLiveDbRecordAfterTombstoneMerge({
          authToken,
          dbKey: spaceLookup.spaceKey,
          fallbackFetchImpl,
          fetchImpl,
          serverUrls,
        })
      : undefined;

    const favoritesPromise = wantSafe && !idsOnly
      ? listFavoriteAgentIdsAcrossServers({
          authToken,
          fetchImpl,
          serverUrls,
        }).catch(() => ({} as Record<string, number>))
      : undefined;

    const [ownResult, publicResults, spaceRead] = await Promise.all([
      ownAgentsPromise,
      publicResultsPromise ?? Promise.resolve(undefined),
      spaceReadPromise ?? Promise.resolve(undefined),
    ]);

    let { agents, source, serverFailures } = ownResult;
    let cliUpstreamTruncated = false;
    let cliUpstreamTotal: number | undefined;
    const publicCatalogAgents = new Set<ListedAgent>();

    if (publicResults) {
      const publicAgents = publicResults.flatMap((r) => r.agents);
      for (const r of publicResults) {
        // 目录不完整必须如实报告：上游标记截断（含 fail-open 空结果）即置位。
        if (r.truncated) cliUpstreamTruncated = true;
        if (typeof r.total === "number") {
          cliUpstreamTotal = Math.max(cliUpstreamTotal ?? 0, r.total);
        }
      }
      // scope=public：只要公开目录；scope=all：自有在前、公开目录追加在后。
      // 自有来自本函数前面的 fetch 链（global-cache → local-cache → remote-cache
      // 任一 fallback 命中），这里只做合并，不再重复请求 listRemoteAgentsAcrossServers，
      // 也不覆盖前面已经拿到的自有结果（新用户自有为空时仍能只靠公开目录出结果）。
      // 按 publicKey 去重：同一 agent 的自有记录与其公开记录是同一条 agent，
      // 保留信息更全的自有那条。
      if (scope === "all") {
        const seenPublicKeys = new Set<string>();
        for (const agent of agents) {
          if (agent.publicKey) seenPublicKeys.add(agent.publicKey);
        }
        const addedPublicAgents = publicAgents.filter((agent) => {
          if (!agent.publicKey) return true;
          if (seenPublicKeys.has(agent.publicKey)) return false;
          seenPublicKeys.add(agent.publicKey);
          return true;
        });
        for (const agent of addedPublicAgents) publicCatalogAgents.add(agent);
        agents = [...agents, ...addedPublicAgents];
      } else {
        for (const agent of publicAgents) publicCatalogAgents.add(agent);
        agents = publicAgents;
      }
    }

    agents = agents.filter((agent) => agent.privateKey.startsWith("agent-"));
    let resolvedSpaceId: string | null = null;
    let spaceContentKeys: Set<string> | null = null;
    if (spaceLookup && spaceRead) {
      resolvedSpaceId = spaceLookup.spaceId;
      serverFailures = [...serverFailures, ...spaceRead.failures];
      const spaceRecord = spaceRead.record;
      const currentSpaceContentKeys = getSpaceContentKeys(spaceRecord);
      spaceContentKeys = currentSpaceContentKeys;
      agents = agents.filter((agent) =>
        currentSpaceContentKeys.has(agent.privateKey) ||
        currentSpaceContentKeys.has(agent.publicKey) ||
        currentSpaceContentKeys.has(agent.id)
      );
    }

    // 来自 /rpc/getPublicAgents 的公开条目已具备 isPublic === true 与 publicRecordExists = true，
    // 仅对自有条目核验跨服 tombstone，避免为数十条公开目录条目发 2N 次冗余 db/read。
    const decorateTargets = source === "global-cache"
      ? agents.filter((agent) => !publicCatalogAgents.has(agent))
      : [];
    if (publicOnly && decorateTargets.length > 0) {
      await decorateAgentsWithPublicStatusAcrossServers({
        agents: decorateTargets,
        authToken,
        fallbackFetchImpl,
        fetchImpl,
        serverUrls,
      });
    }
    if (publicOnly) {
      agents = agents.filter((agent) => agent.publicRecordExists);
    }

    // 合并 credential 级冷却：限流是 provider 凭证的属性，共用同一 OAuth
    // （chatgpt / claude / antigravity）的 agent 必须一起被判定为不可用，
    // 否则列表会把「凭证已耗尽但自己还没撞过」的 agent 显示成可用，用户选中
    // 后必然再撞一次。与 agent 自身的 nextAvailableAt 取更晚者。
    const originalAgentDeadlines = new Map(agents.map((agent) => [agent.privateKey, agent.nextAvailableAt]));
    agents = applyCredentialAvailability(
      agents,
      await readCredentialAvailability(env).catch(() => ({})),
    );

    // 429 限流中（nextAvailableAt 在未来）的 agent 也照常列出：额度/冷却是
    // 参考信息而非可用性断言（owner 决策 2026-11-03），每条展示带
    // availability / nextAvailableAt 标注。--show-unavailable 保留解析但不再
    // 改变结果（兼容既有脚本 / agent-runtime 调用）。
    // 在 space/publicOnly 过滤之后计算总数，避免把无关排除的 agent 计入。
    let unavailableCount = agents.filter((agent) => isAgentUnavailableNow(agent)).length;
    let agentsForOutput = agents;
    if (query && typeof query === "string" && query.trim()) {
      agentsForOutput = agentsForOutput.filter((agent) => matchesAgentQuery(agent as any, query));
    }

    // 冷却中的 probeable agent 也参与额度刷新；若未能证明恢复，维持其冷却标注。
    // 其他过滤条件（query/space/public）不变。
    const refreshCandidates = !idsOnly
      ? [...new Set([...agentsForOutput, ...agents.filter((agent) =>
          !agentsForOutput.includes(agent) && isAgentUnavailableNow(agent) && agent.credentialConfigured === true &&
          (!query || !String(query).trim() || matchesAgentQuery(agent as any, query))
        )])]
      : agentsForOutput;
    const decoratePromise = !publicOnly && decorateTargets.length > 0
      ? decorateAgentsWithPublicStatusAcrossServers({
          agents: decorateTargets,
          authToken,
          fallbackFetchImpl,
          fetchImpl,
          serverUrls,
        })
      : Promise.resolve();
    if (!idsOnly) {
      const [, fresh] = await Promise.all([
        decoratePromise,
        refreshSubscriptionQuotas({
          entries: refreshCandidates.map((agent) => ({
            key: agent.privateKey,
            ...(agent.quota ? { quota: agent.quota } : {}),
            probeable: agent.credentialConfigured === true,
          })),
          forceRefresh: forceQuotaRefresh,
          env,
          cliArgs: args,
          fetchImpl,
        }),
      ]);
      const now = Date.now();
      for (const agent of refreshCandidates) {
        const quota = fresh[agent.privateKey];
        if (!quota) continue;
        agent.quota = quota;
        try {
          const key = resolveCredentialKeyWithFallback(agent);
          if (!key) continue;
          const entry = await readEffectiveCredentialEntry(key, env);
          if (entry && shouldClearCooldownFromQuota(entry, quota, now, { model: agent.model })) {
            const candidatesToClear =
              entry.candidates && entry.candidates.length > 0
                ? entry.candidates
                : resolveCredentialCandidateKeys(key).map((candKey) => ({
                    key: candKey,
                    markedAt: entry.markedAt,
                  }));
            for (const cand of candidatesToClear) {
              if (typeof cand.markedAt === "number") {
                await clearCredentialAvailabilityIfMarkedAt(cand.key, cand.markedAt, env);
              }
            }
            const remainingAvailability = await readCredentialAvailability(env).catch(() => ({}));
            // 还原原始 agent deadline，再应用仍存在的凭证冷却，避免误删独立 agent 级冷却。
            for (const sibling of agents) {
              if (resolveCredentialKeyWithFallback(sibling) !== key) continue;
              const originalDeadline = originalAgentDeadlines.get(sibling.privateKey);
              if (typeof originalDeadline === "number") sibling.nextAvailableAt = originalDeadline;
              else delete sibling.nextAvailableAt;
              Object.assign(sibling, applyCredentialAvailability([sibling], remainingAvailability)[0]);
            }
          }
        } catch {
          // 可用性改善失败静默，不影响列表命令。
        }
      }
      for (const agent of agents) {
        const decision = resolveAgentAvailability(agent, now);
        if (decision.status === "quota_exhausted") {
          const resetAt = decision.resetAt ?? (now + DEFAULT_PROVIDER_RETRY_MS);
          if (typeof agent.nextAvailableAt !== "number" || agent.nextAvailableAt < resetAt) {
            agent.nextAvailableAt = resetAt;
          }
        }
      }
      unavailableCount = agents.filter((agent) => isAgentUnavailableNow(agent)).length;
    } else {
      await decoratePromise;
    }

    if ((idsOnly || !wantSafe) && agentKeys.length) {
      const matchesKey = createListAgentsKeyMatcher(agentKeys);
      agentsForOutput = agentsForOutput.filter(agent => matchesKey(toDiscoverySafeAgentSummary(agent, { userId })));
      unavailableCount = agentsForOutput.filter(agent => isAgentUnavailableNow(agent)).length;
    }
    const totalCount = agentsForOutput.length;
    const pagedAgents =
      typeof pagination.limit === "number" || typeof pagination.offset === "number"
        ? agentsForOutput.slice(
            pagination.offset ?? 0,
            (pagination.offset ?? 0) + (pagination.limit ?? agentsForOutput.length)
          )
        : agentsForOutput;

    if (idsOnly) {
      output.write(`${pagedAgents.map((agent) => agent.id).join("\n")}\n`);
      return 0;
    }

    if (wantSafe) {
      const favoritesMap = await (favoritesPromise ?? Promise.resolve({} as Record<string, number>));

      const existingKeys = new Set<string>();
      for (const agent of agents) {
        existingKeys.add(agent.privateKey);
        existingKeys.add(agent.publicKey);
        existingKeys.add(agent.id);
      }
      const extraFavoriteRecords: any[] = [];
      const hydratedFavoriteAgents: ListedAgent[] = [];
      const missingFavKeys = Object.keys(favoritesMap).filter((favKey) => !existingKeys.has(favKey));
      const favReads = await Promise.all(
        missingFavKeys.map(async (favKey) => {
          try {
            const favRead = await readLiveDbRecordAfterTombstoneMerge({
              authToken,
              dbKey: favKey,
              fallbackFetchImpl,
              fetchImpl,
              serverUrls,
            });
            return { favKey, record: favRead.record };
          } catch {
            return { favKey, record: null };
          }
        }),
      );

      for (const { favKey, record } of favReads) {
        if (existingKeys.has(favKey)) continue;
        if (!record || (record.type && record.type !== "agent")) continue;
        const norm = normalizeListedAgent(record);
        const candidateKeys = [record.dbKey, record.publicKey, record.id]
          .filter((key): key is string => typeof key === "string" && key.length > 0);
        if (
          spaceContentKeys &&
          !candidateKeys.some((key) => spaceContentKeys?.has(key))
        ) {
          continue;
        }
        if (norm) {
          // 与 server 端 noloWorkspaceServerTools 收藏水化同一证明标准：读成功
          // 即证明 favKey 可解析。public 形态由 decorateAgentsWithPublicStatus
          // 负责，这里只钉非 public 的他人 agent（空间共享 / grant）。
          if (!favKey.startsWith("agent-pub-")) {
            norm.verifiedAgentKey = favKey;
            if (typeof record.userId === "string" && record.userId) {
              norm.ownerId = record.userId;
            }
          }
          agents.push(norm);
          hydratedFavoriteAgents.push(norm);
          existingKeys.add(norm.privateKey);
          existingKeys.add(norm.publicKey);
          existingKeys.add(norm.id);
        } else {
          extraFavoriteRecords.push(record);
          for (const key of candidateKeys) existingKeys.add(key);
        }
      }

      if (source === "global-cache" && hydratedFavoriteAgents.length > 0) {
        await decorateAgentsWithPublicStatusAcrossServers({
          agents: hydratedFavoriteAgents,
          authToken,
          fallbackFetchImpl,
          fetchImpl,
          serverUrls,
        });
      }

      // --safe 是选人投影而非 scope 重过滤：本地 publicOnly 预过滤保留
      // companion-proof 语义（对 favorites-hydration 补入的 extraFavoriteRecords
      // 同样生效），discovery 侧只做 query + 429 + 投影，不再二次 scope 过滤。
      const safeRecords = [...agents, ...extraFavoriteRecords]
        .map((record) => toDiscoverySafeAgentSummary(record, { favoritesMap, userId }))
        .filter((agent) => (publicOnly ? agent.isPublic === true : true));
      const discovery = buildAgentDiscoveryResult({
        agents: safeRecords,
        caller: planningCaller,
        poolRestricted: Boolean(resolvedSpaceId) || serverFailures.length > 0 || source !== "global-cache",
        scope: requestedScope ?? (publicOnly ? "public" : "all"),
        query,
        agentKeys,
        showUnavailable,
        verbose,
        compact,
        limit,
        offset,
        upstreamTruncated: cliUpstreamTruncated,
        upstreamTotal: cliUpstreamTotal,
      });

      // 紧凑分页有自己的字节预算与字段投影（体积优先），不走下面两处注入。
      const compactPage = compact === true && verbose !== true;
      // 坏通道快败感知：只读本地 runs/ 的旁路标注，没有异常通道时字段完全省略。
      // 它不参与 agents 排序、可用性判定或派发准入（advisory only）。
      const healthContext = compactPage
        ? undefined
        : resolveRecentRunHealthContext({
            agentKeys: discovery.agents
              .map((agent) => (agent as { agentKey?: unknown }).agentKey)
              .filter((key): key is string => typeof key === "string"),
            env,
          });

      const listResult = JSON.stringify({
        success: true,
        userId,
        ...(resolvedSpaceId ? { spaceId: resolvedSpaceId } : {}),
        planningRecommendation: discovery.planningRecommendation,
        // tierHints 是 discovery 给的档位候选提示：原样透传，非空时才出现。
        ...(discovery.tierHints && Object.keys(discovery.tierHints).length > 0
          ? { tierHints: discovery.tierHints }
          : {}),
        total: discovery.total,
        ...(typeof discovery.offset === "number" ? { offset: discovery.offset } : {}),
        ...(typeof discovery.limit === "number" ? { limit: discovery.limit } : {}),
        ...(discovery.truncated ? { truncated: true } : {}),
        unavailableCount: discovery.unavailableCount,
        availableCount: discovery.availableCount,
        // 近期快败通道的参考标注（advisory only）：无异常时整段省略。
        ...(healthContext ? { healthContext } : {}),
        // agents 在最前：host 截断长输出时保头保尾，派发所需的 agentKey
        // 必须落在头部；凭证分组是说明性大块，放最后。
        // 限流 agent 已合入 agents（带 availabilityStatus / nextAvailableAt
        // 参考标注），不再单列 unavailableAgents，避免两套真相。
        agents: discovery.agents,
        credentialGroups: discovery.credentialGroups,
      }, null, agentKeys.length ? undefined : 2);
      // 速度上下文恢复（仅派发实测速度）：不恢复 qualityContext，也不引入自动 tier。
      // 来源按共享契约验证：server 运行元数据 / local 注册记录，未知来源不计入。
      const cliNoloHome =
        env.NOLO_HOME?.trim() || (env.HOME?.trim() ? `${env.HOME.trim()}/.nolo` : "");
      const speedAwareListResult = await injectSpeedContextIntoListAgentsResult(listResult, {
        compactPage,
        targetedRecheck: agentKeys.length > 0,
        fragmentOffset, fragmentAgentKey, fragmentDigest,
        db: createCliDispatchSampleDb(deps.db ?? (await getReadableCliDb(output)), userId, env),
        userId,
        ...(cliNoloHome
          ? { diskCache: { cachePath: `${cliNoloHome}/cache/speed-samples-${userId}.json` } }
          : {}),
      });
      output.write(speedAwareListResult);
      output.write("\n");
      return 0;
    }

    if (wantJson) {
      const credentialGroups = summarizeCredentialGroups(pagedAgents);
      output.write(JSON.stringify({
        userId,
        ...(resolvedSpaceId ? { spaceId: resolvedSpaceId } : {}),
        targetServers: serverUrls,
        ...(serverFailures.length ? { serverFailures } : {}),
        total: totalCount,
        ...(agentKeys.length ? { poolComplete: false } : {}),
        ...(typeof pagination.offset === "number" ? { offset: pagination.offset } : {}),
        ...(typeof pagination.limit === "number" ? { limit: pagination.limit } : {}),
        publicCount: agentsForOutput.filter((agent) => agent.publicRecordExists).length,
        unavailableCount,
        agents: pagedAgents,
        source,
        credentialGroups,
      }, null, 2));
      output.write("\n");
      return 0;
    }

    output.write(`userId: ${userId}\n`);
    if (resolvedSpaceId) {
      output.write(`spaceId: ${resolvedSpaceId}\n`);
    }
    output.write(`targetServers: ${serverUrls.join(", ")}\n`);
    if (serverFailures.length) {
      output.write(`serverFailures: ${serverFailures.length}\n`);
    }
    output.write(`total agents: ${totalCount}\n`);
    output.write(`public agents: ${agentsForOutput.filter((agent) => agent.publicRecordExists).length}\n`);
    if (unavailableCount > 0) {
      output.write(t("agent.rateLimitedSummary", String(unavailableCount)));
    }
    output.write(`source: ${source}\n`);
    if (pagedAgents.length === 0) {
      output.write("\n(no agents found)\n");
      return 0;
    }
    for (const agent of pagedAgents) {
      const status = agent.publicRecordExists ? "public" : "private";
      const flagMismatch = agent.isPublicFlag !== agent.publicRecordExists
        ? ` flag=${agent.isPublicFlag}`
        : "";
      const credentialLine = agent.credentialConfigured
        ? `credentialConfigured=true${agent.credentialRef ? ` credentialRef=${agent.credentialRef}` : ""}${agent.apiKeyRef ? ` apiKeyRef=${agent.apiKeyRef}` : ""}`
        : "credentialConfigured=false";
      const availDecision = resolveAgentAvailability(agent);
      const availabilityStatusLine = `availability=${availDecision.status} (${availDecision.reason})`;
      const availabilityLine =
        typeof agent.nextAvailableAt === "number" && agent.nextAvailableAt > Date.now()
          ? `nextAvailableAt=${new Date(agent.nextAvailableAt).toISOString()} (reference info, not a dispatch gate)`
          : "nextAvailableAt=now";
      const quotaSummary = formatQuotaSummary(agent.quota, Date.now(), { model: agent.model });
      const quotaLine = `quota=${quotaSummary ?? "-"}`;
      if (isAgentUnavailableNow(agent)) {
        const recoveryAt = agent.nextAvailableAt;
        output.write(t(
          "agent.rateLimitedRecovery",
          agent.name,
          agent.id,
          String(typeof recoveryAt === "number" ? Math.max(0, Math.ceil((recoveryAt - Date.now()) / 1000)) : 0),
          quotaSummary ? ` quota=${quotaSummary}` : "",
          typeof recoveryAt === "number" ? formatCooldownUntilLocal(new Date(recoveryAt)) : "-",
        ));
      }
      output.write(
        [
          `\n[${status}] ${agent.name}`,
          `id=${agent.id}`,
          `type=${agent.type ?? "-"}`,
          `model=${agent.model}`,
          `updatedAt=${agent.updatedAt ?? "-"}`,
          // 不输出 privateKey（dbKey 属敏感标识，与 web 端 listAgentsFunc 降权
          // 对齐；需要完整记录请用 --json）。
          // 私有 agent（publicRecordExists=false）的公开记录不存在，输出 "-" 而非
          // 一个库里不存在的 agent-pub-<id>，避免误导调用方拿它去 readAgent。
          `publicKey=${agent.publicRecordExists ? agent.publicKey : "-"}${flagMismatch}`,
          `tools=${agent.tools.join(", ") || "-"}`,
          credentialLine,
          availabilityStatusLine,
          availabilityLine,
          quotaLine,
        ].join("\n")
      );
      output.write("\n");
    }
    return 0;
  } catch (error) {
    output.write(
      `[nolo] agent list failed: ${toErrorMessage(error)}\n`
    );
    return 1;
  }
}
