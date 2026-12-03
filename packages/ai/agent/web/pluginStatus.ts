// packages/ai/agent/web/pluginStatus.ts
//
// 插件状态契约的唯一实现：secret key 常量、连接摘要解析、失败原因解析，
// 以及广场卡需要的只读状态探针。
//
// 只读取服务端声明的“是否存在凭据”（布尔 / 掩码），绝不取回、缓存或渲染明文。
// 配置页的读写逻辑仍在 PluginConfigPage，这里只供广场展示状态标签，
// 因此不改动配置页的任何读写行为。

import { useEffect, useRef, useState } from "react";
import { CLOUD_PLUGIN_SPECS } from "../../../agent-runtime/cloudPluginSpecs";
import {
  GOOGLE_CAPABILITY_IDS,
  type GoogleCapabilityId,
} from "../../../agent-runtime/gmailSpecs";
import type { PluginCardState } from "./pluginPresentation";

export const SECRET_KEY_API_KEY = "INSTABOX_API_KEY";
export const SECRET_KEY_TEMPLATE_ID = "INSTABOX_TEMPLATE_ID";

const CLOUD_IDS = CLOUD_PLUGIN_SPECS.map((spec) => spec.id);

export type SecretsMap = Record<string, string>;

export type CloudConnection = {
  platformId: string;
  owner?: { kind: string };
  /**
   * 连接所属 Space。缺席 = 个人私有连接。服务端的 listConnections 是 caller-scoped，
   * 会把「Space 内授权给你」的连接一并返回，且这些连接的 owner.kind 同样是 "user"
   * （owner 只记创建者身份、不表授权范围）。判断「这是不是你自己的个人连接」必须看
   * spaceId，不能看 owner.kind，否则空间共享的凭据会被显示成「我已配置」。
   */
  spaceId?: string;
  credentialPresent?: boolean | Record<string, boolean>;
  reasonCode?: string;
};

// Only server-declared presence is retained, never returned credential values.
export const connectionSummary = (value: unknown): CloudConnection[] => {
  const rows = Array.isArray(value) ? value :
    value && typeof value === "object" && "connections" in value ? value.connections : null;
  if (!Array.isArray(rows)) throw new Error("INVALID_CONNECTION_RESPONSE");
  return rows.flatMap((row) => {
    if (!row || typeof row !== "object" || typeof row.platformId !== "string") return [];
    const presence = row.credentialPresent;
    return [{
      platformId: row.platformId,
      owner: row.owner && typeof row.owner === "object" && typeof row.owner.kind === "string"
        ? { kind: row.owner.kind } : undefined,
      spaceId: typeof row.spaceId === "string" ? row.spaceId : undefined,
      credentialPresent: typeof presence === "boolean" ? presence :
        presence && typeof presence === "object" ? Object.fromEntries(
          Object.entries(presence).map(([key, present]) => [key, present === true])
        ) : false,
      reasonCode: typeof row.reasonCode === "string" ? row.reasonCode : undefined,
    }];
  });
};

export const unavailableReason = async (res: Response): Promise<string> => {
  const data = await res.json().catch(() => null);
  const reasonCode = typeof data?.reasonCode === "string" ? data.reasonCode :
    typeof data?.error?.reasonCode === "string" ? data.error.reasonCode : `HTTP_${res.status}`;
  return `未接线/不可用 · ${reasonCode}`;
};

const idleStates = (): Record<string, PluginCardState> => {
  const states: Record<string, PluginCardState> = { instabox: "unconfigured" };
  for (const id of CLOUD_IDS) states[id] = "unconfigured";
  return states;
};

export type ZohoCapabilityId = "mail_read" | "calendar_read";

export type ZohoIntegrationStatus = {
  connected: boolean;
  enabled: boolean;
  needsReauth: boolean;
  grantedCapabilities: ZohoCapabilityId[];
  emailMasked: string | null;
};

export type McpConnectionOverviewItem = {
  id: string;
  label: string;
  enabled: boolean;
  presetId?: string;
};

/** Gmail 托管只读 OAuth（`GET /api/gmail/status` → `GmailStatusView`）。 */
export type GmailIntegrationStatus = {
  connected: boolean;
  enabled: boolean;
  needsReauth: boolean;
  oauthConfigured: boolean;
  emailMasked: string | null;
  /**
   * 同一次 Google 授权已获得的只读能力（`mail_read` / `calendar_read`）。
   * Google 日历复用这一个授权，广场据此区分「Gmail 已连接」与「日历已授权」。
   */
  grantedCapabilities: GoogleCapabilityId[];
};

/** GitHub 托管只读 OAuth（`GET /api/github-mcp/status` → `GitHubMcpStatusView`）。 */
export type GitHubMcpIntegrationStatus = {
  connected: boolean;
  enabled: boolean;
  needsReauth: boolean;
  oauthConfigured: boolean;
  /** 服务端返回的掩码登录名，绝不含原始 token。 */
  loginMasked: string | null;
};

export type ManagedOAuthStatusId = "zoho" | "gmail" | "github";

export type ManagedOAuthStatusEntry = {
  id: ManagedOAuthStatusId;
  path: string;
};

/**
 * 托管 OAuth 状态扩展点：已上线的 Zoho (`/api/zoho-mail/status`)、
 * Gmail (`/api/gmail/status`) 与 GitHub (`/api/github-mcp/status`)
 * 共用同一套并发探针、安全降级与代次守卫。
 * 新增托管接入时在此登记一条即可，不要在组件里另写一路 fetch。
 */
export const MANAGED_OAUTH_STATUS_ENDPOINTS: Record<
  ManagedOAuthStatusId,
  ManagedOAuthStatusEntry
> = {
  zoho: { id: "zoho", path: "/api/zoho-mail/status" },
  gmail: { id: "gmail", path: "/api/gmail/status" },
  github: { id: "github", path: "/api/github-mcp/status" },
};

export type PluginOverviewStatus = {
  cloudStates: Record<string, PluginCardState>;
  zohoStatus: ZohoIntegrationStatus | null;
  gmailStatus: GmailIntegrationStatus | null;
  githubStatus: GitHubMcpIntegrationStatus | null;
  mcpConnections: McpConnectionOverviewItem[];
  loading: boolean;
};

/** 核心状态（Instabox / 云厂商 / MCP），与托管 OAuth 分开交付。 */
export type PluginExploreCore = {
  cloudStates: Record<string, PluginCardState>;
  mcpConnections: McpConnectionOverviewItem[];
};

/** 托管 OAuth 状态（Zoho / Gmail / GitHub），失败或超时一律降级为 null。 */
export type PluginExploreManagedOAuth = {
  zohoStatus: ZohoIntegrationStatus | null;
  gmailStatus: GmailIntegrationStatus | null;
  githubStatus: GitHubMcpIntegrationStatus | null;
};

const emptyOverviewStatus = (loading = false): PluginOverviewStatus => ({
  cloudStates: idleStates(),
  zohoStatus: null,
  gmailStatus: null,
  githubStatus: null,
  mcpConnections: [],
  loading,
});

/**
 * Gmail 托管 OAuth 摘要：形状严格对齐服务端 `GET /api/gmail/status` 的
 * `{ ok: true, value: GmailStatusView }`（`packages/server/gmail/gmailRoutes.ts` +
 * `agent-runtime/gmailSpecs.ts`），只保留展示需要的字段。
 */
export const parseGmailStatusSummary = (
  value: unknown
): GmailIntegrationStatus | null => {
  if (!value || typeof value !== "object") return null;
  const envelope = value as { ok?: unknown; value?: unknown };
  // 只认服务端的成功信封：ok 必须严格为 true，错误载荷不得被当成状态。
  if (envelope.ok !== true) return null;
  const raw = envelope.value;
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;

  // 影响展示的布尔字段必须是真实布尔值；字符串 "true"、缺字段等一律安全降级。
  if (typeof record.connected !== "boolean") return null;
  if (typeof record.enabled !== "boolean") return null;
  if (typeof record.needsReauth !== "boolean") return null;
  if (typeof record.oauthConfigured !== "boolean") return null;

  const emailMasked = record.emailMasked;
  if (
    emailMasked !== undefined &&
    emailMasked !== null &&
    typeof emailMasked !== "string"
  ) {
    return null;
  }

  return {
    connected: record.connected,
    enabled: record.enabled,
    needsReauth: record.needsReauth,
    oauthConfigured: record.oauthConfigured,
    emailMasked: typeof emailMasked === "string" ? emailMasked : null,
    grantedCapabilities: parseGrantedGoogleCapabilities(
      record.grantedCapabilities,
      record.connected
    ),
  };
};

/**
 * `grantedCapabilities` 的宽容解析（兼容旧状态记录）：
 *
 * - 合法的授权记录是字符串数组，未知/非法的元素被丢弃（不猜能力）；
 * - 字段缺失或类型非法（旧记录没有这个字段）时安全降级：
 *   沿用历史语义「已连接即具备邮件只读」，未连接则没有任何能力；
 * - 绝不因为字段异常就返回 null，否则旧账号会从广场上整片消失。
 */
const parseGrantedGoogleCapabilities = (
  value: unknown,
  connected: boolean
): GoogleCapabilityId[] => {
  if (Array.isArray(value)) {
    const granted = new Set<GoogleCapabilityId>();
    for (const item of value) {
      const known = GOOGLE_CAPABILITY_IDS.find((id) => id === item);
      if (known) granted.add(known);
    }
    return [...granted];
  }
  return connected ? ["mail_read"] : [];
};

/**
 * GitHub 托管只读 OAuth 摘要：形状严格对齐服务端 `GET /api/github-mcp/status` 的
 * `{ ok: true, value: GitHubMcpStatusView }`（`packages/server/githubMcp/githubMcpRoutes.ts`
 * + `agent-runtime/githubMcpSpecs.ts`），只保留展示需要的字段。
 */
export const parseGitHubMcpStatusSummary = (
  value: unknown
): GitHubMcpIntegrationStatus | null => {
  if (!value || typeof value !== "object") return null;
  const envelope = value as { ok?: unknown; value?: unknown };
  // 只认服务端的成功信封：`ok === true` 之外一律不当作状态。
  if (envelope.ok !== true) return null;
  const raw = envelope.value;
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;

  // 所有影响展示的布尔字段都强校验：字符串 "true"、缺字段一律安全降级为 null。
  if (typeof record.connected !== "boolean") return null;
  if (typeof record.enabled !== "boolean") return null;
  if (typeof record.needsReauth !== "boolean") return null;
  if (typeof record.oauthConfigured !== "boolean") return null;

  const loginMasked = record.loginMasked;
  if (
    loginMasked !== undefined &&
    loginMasked !== null &&
    typeof loginMasked !== "string"
  ) {
    return null;
  }

  return {
    connected: record.connected,
    enabled: record.enabled,
    needsReauth: record.needsReauth,
    oauthConfigured: record.oauthConfigured,
    loginMasked: typeof loginMasked === "string" ? loginMasked : null,
  };
};

export const parseZohoStatusSummary = (
  value: unknown
): ZohoIntegrationStatus | null => {
  if (!value || typeof value !== "object") return null;
  const raw =
    "ok" in value
      ? (value as { ok?: unknown; value?: unknown }).ok === true
        ? (value as { value?: unknown }).value
        : null
      : value;
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.connected !== "boolean") return null;

  const connected = record.connected === true;
  const enabled = record.enabled !== false;
  const needsReauth = record.needsReauth === true;
  const emailMasked =
    typeof record.emailMasked === "string" ? record.emailMasked : null;
  const grantedCapabilities: ZohoCapabilityId[] = Array.isArray(
    record.grantedCapabilities
  )
    ? record.grantedCapabilities.filter(
        (cap): cap is ZohoCapabilityId =>
          cap === "mail_read" || cap === "calendar_read"
      )
    : connected
      ? ["mail_read"]
      : [];

  return {
    connected,
    enabled,
    needsReauth,
    grantedCapabilities,
    emailMasked,
  };
};

export const parseMcpConnectionsSummary = (
  value: unknown
): McpConnectionOverviewItem[] => {
  if (!value || typeof value !== "object") return [];
  const raw =
    "ok" in value
      ? (value as { ok?: unknown; value?: unknown }).ok === true
        ? (value as { value?: unknown }).value
        : null
      : value;
  if (!Array.isArray(raw)) return [];

  return raw.flatMap((row): McpConnectionOverviewItem[] => {
    if (!row || typeof row !== "object") return [];
    const item = row as Record<string, unknown>;
    if (typeof item.id !== "string" || typeof item.label !== "string") {
      return [];
    }
    return [
      {
        id: item.id,
        label: item.label,
        enabled: item.enabled === true,
        presetId: typeof item.presetId === "string" ? item.presetId : undefined,
      },
    ];
  });
};

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<Response>;

const normalizeServerBase = (server: string): string =>
  server.trim().replace(/\/+$/, "");

/** 托管 OAuth 端点（Zoho / Gmail）的默认独立超时：慢或挂起不影响其他状态交付。 */
export const MANAGED_OAUTH_TIMEOUT_MS = 4000;

/**
 * 给单个托管 OAuth 探针套上「独立短超时 + 外层 AbortSignal 组合」的截止时间。
 *
 * `run` 必须是**整个**异步任务（fetch + `response.ok` 判断 + `response.json()` + parser），
 * 而不只是 `fetch()`：定时器与外层 abort 监听会一直保留到整条任务结束。
 * 因此「返回 200 响应头但响应体永不结束」同样会在 `timeoutMs` 后降级，
 * 外层取消也会立即中止并返回。即使 fetch / body 完全忽略 abort 信号，也不会拖死整页。
 */
const settledWithDeadline = <T>(
  run: (signal: AbortSignal) => Promise<T>,
  outer: AbortSignal,
  timeoutMs: number
): Promise<PromiseSettledResult<T>> =>
  new Promise((resolve) => {
    if (outer.aborted) {
      resolve({ status: "rejected", reason: new Error("ABORTED") });
      return;
    }
    const controller = new AbortController();
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: PromiseSettledResult<T>) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      outer.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const onAbort = () => {
      controller.abort();
      finish({ status: "rejected", reason: new Error("ABORTED") });
    };
    timer = setTimeout(() => {
      controller.abort();
      finish({ status: "rejected", reason: new Error("MANAGED_OAUTH_TIMEOUT") });
    }, timeoutMs);
    outer.addEventListener("abort", onAbort, { once: true });
    run(controller.signal).then(
      (value) => finish({ status: "fulfilled", value }),
      (reason) => finish({ status: "rejected", reason })
    );
  });

/**
 * 第一段：账号级的「核心」状态，3 路并发——
 * - /api/user-secrets（Instabox）
 * - /api/cloud-plugins/connections（6 个云厂商）
 * - /api/mcp/connections（服务端 MCP 连接）
 *
 * 这一段不包含托管 OAuth，因此页面可以先拿到并使用它，不被邮箱 OAuth 拖住。
 */
export const fetchPluginCoreOverview = async (input: {
  token: string;
  server: string;
  signal: AbortSignal;
  fetchImpl?: FetchLike;
}): Promise<PluginExploreCore> => {
  const base = normalizeServerBase(input.server);
  const fetcher: FetchLike = input.fetchImpl ?? fetch;
  const nextCloud = idleStates();

  if (!input.token || !base) {
    return {
      cloudStates: nextCloud,
      mcpConnections: [],
    };
  }

  const authHeaders = { Authorization: `Bearer ${input.token}` };

  const [instaboxResult, cloudResult, mcpResult] = await Promise.allSettled([
    fetcher(`${base}/api/user-secrets`, {
      headers: authHeaders,
      signal: input.signal,
    }),
    fetcher(`${base}/api/cloud-plugins/connections`, {
      headers: authHeaders,
      signal: input.signal,
    }),
    fetcher(`${base}/api/mcp/connections`, {
      credentials: "same-origin",
      headers: authHeaders,
      cache: "no-store",
      signal: input.signal,
    }),
  ]);

  // Instabox
  if (instaboxResult.status === "fulfilled" && instaboxResult.value.ok) {
    try {
      const data = await instaboxResult.value.json();
      const secrets: SecretsMap = data?.secrets ?? {};
      nextCloud.instabox = secrets[SECRET_KEY_API_KEY]
        ? "connected"
        : "unconfigured";
    } catch {
      nextCloud.instabox = "unavailable";
    }
  } else {
    nextCloud.instabox = "unavailable";
  }

  // 云厂商
  if (cloudResult.status === "fulfilled" && cloudResult.value.ok) {
    try {
      const rows = connectionSummary(await cloudResult.value.json());
      for (const spec of CLOUD_PLUGIN_SPECS) {
        const connection = rows.find(
          (item) => item.platformId === spec.id && !item.spaceId
        );
        const presence = connection?.credentialPresent;
        const present = (key: string) =>
          typeof presence === "boolean" ? presence : presence?.[key] === true;
        nextCloud[spec.id] = connection?.reasonCode
          ? "unavailable"
          : spec.configFields.some((field) => present(field.key))
            ? "connected"
            : "unconfigured";
      }
    } catch {
      for (const id of CLOUD_IDS) nextCloud[id] = "unavailable";
    }
  } else {
    for (const id of CLOUD_IDS) nextCloud[id] = "unavailable";
  }

  // 服务端 MCP 连接（失败安全降级为空列表）
  let mcpConnections: McpConnectionOverviewItem[] = [];
  if (mcpResult.status === "fulfilled" && mcpResult.value.ok) {
    try {
      mcpConnections = parseMcpConnectionsSummary(await mcpResult.value.json());
    } catch {
      mcpConnections = [];
    }
  }

  return { cloudStates: nextCloud, mcpConnections };
};

/**
 * 第二段：托管 OAuth（Zoho / Gmail）。
 *
 * - 每路独立截止时间（默认 {@link MANAGED_OAUTH_TIMEOUT_MS}，可注入 `oauthTimeoutMs` 便于测试），
 *   与外层 `AbortSignal` 组合：超时/取消/非 2xx/形状不符 → 该路降级为 `null`；
 * - 与核心状态分开拉取，慢或挂起的邮箱 OAuth 不会阻塞 Instabox / 云插件 / MCP 的交付。
 */
export const fetchManagedOAuthOverview = async (input: {
  token: string;
  server: string;
  signal: AbortSignal;
  fetchImpl?: FetchLike;
  oauthTimeoutMs?: number;
}): Promise<PluginExploreManagedOAuth> => {
  const base = normalizeServerBase(input.server);
  const fetcher: FetchLike = input.fetchImpl ?? fetch;
  const timeoutMs = input.oauthTimeoutMs ?? MANAGED_OAUTH_TIMEOUT_MS;

  if (!input.token || !base) {
    return { zohoStatus: null, gmailStatus: null, githubStatus: null };
  }

  const authHeaders = { Authorization: `Bearer ${input.token}` };

  // 整条任务（fetch → ok 判断 → 读 body → parse）共用同一个截止时间与取消信号，
  // 因此「200 但响应体永不结束」也会在超时/取消时降级为 null。
  const probe = <T>(
    path: string,
    parse: (value: unknown) => T | null
  ): Promise<PromiseSettledResult<T | null>> =>
    settledWithDeadline(async (signal) => {
      const res = await fetcher(`${base}${path}`, {
        credentials: "same-origin",
        headers: authHeaders,
        cache: "no-store",
        signal,
      });
      if (!res.ok) return null;
      return parse(await res.json());
    }, input.signal, timeoutMs);

  const [zohoResult, gmailResult, githubResult] = await Promise.all([
    probe(MANAGED_OAUTH_STATUS_ENDPOINTS.zoho.path, parseZohoStatusSummary),
    probe(MANAGED_OAUTH_STATUS_ENDPOINTS.gmail.path, parseGmailStatusSummary),
    probe(MANAGED_OAUTH_STATUS_ENDPOINTS.github.path, parseGitHubMcpStatusSummary),
  ]);

  // 失败、未接线、形状不符、超时或取消 → 该路一律安全降级为 null，不打断页面。
  return {
    zohoStatus: zohoResult.status === "fulfilled" ? zohoResult.value : null,
    gmailStatus: gmailResult.status === "fulfilled" ? gmailResult.value : null,
    githubStatus: githubResult.status === "fulfilled" ? githubResult.value : null,
  };
};

/**
 * 便捷合并入口：核心状态 + 托管 OAuth 并发拉取后一次返回。
 * 需要渐进交付的调用方（广场页）请分别调用两段，避免被托管 OAuth 拖住。
 */
export const fetchPluginExploreOverview = async (input: {
  token: string;
  server: string;
  signal: AbortSignal;
  fetchImpl?: FetchLike;
  oauthTimeoutMs?: number;
}): Promise<Omit<PluginOverviewStatus, "loading">> => {
  const [core, managed] = await Promise.all([
    fetchPluginCoreOverview(input),
    fetchManagedOAuthOverview(input),
  ]);
  return { ...core, ...managed };
};

/**
 * 广场全页只读状态：并发拉取 Instabox、云厂商、服务端 MCP 与托管 OAuth 状态。
 *
 * 身份键绑定 + 代次守卫 + AbortController：
 * - render 时同步比对当前 { token, server } 身份键，退出登录或切换账号/服务器后的
 *   第一次 DOM 提交立刻返回空快照，彻底避免 useEffect 清理前闪现旧账号数据；
 * - token/server 一变，上一轮在途请求全部作废，绝不回写到新身份画面。
 */
export const usePluginExploreStatuses = (
  token: string,
  server: string
): PluginOverviewStatus => {
  const [snapshot, setSnapshot] = useState<{
    token: string;
    server: string;
    status: PluginOverviewStatus;
  }>(() => ({
    token,
    server,
    status: emptyOverviewStatus(Boolean(token && server)),
  }));
  const generationRef = useRef(0);

  useEffect(() => {
    const generation = ++generationRef.current;
    const controller = new AbortController();

    if (!token || !server) {
      setSnapshot({
        token,
        server,
        status: emptyOverviewStatus(false),
      });
      return () => {
        controller.abort();
      };
    }

    setSnapshot({
      token,
      server,
      status: emptyOverviewStatus(true),
    });

    const alive = () =>
      !controller.signal.aborted && generationRef.current === generation;

    const load = async () => {
      // 第一段：核心状态（Instabox / 云插件 / MCP）就绪即交付，
      // 不被慢或挂起的邮箱 OAuth 拖住。
      const core = await fetchPluginCoreOverview({
        token,
        server,
        signal: controller.signal,
      });
      if (!alive()) return;
      setSnapshot({
        token,
        server,
        status: {
          ...core,
          zohoStatus: null,
          gmailStatus: null,
          githubStatus: null,
          loading: true,
        },
      });

      // 第二段：托管 OAuth 各自带独立超时，超时/失败/形状异常都降级为 null。
      const managed = await fetchManagedOAuthOverview({
        token,
        server,
        signal: controller.signal,
      });
      if (!alive()) return;
      setSnapshot({
        token,
        server,
        status: { ...core, ...managed, loading: false },
      });
    };

    void load();

    return () => {
      ++generationRef.current;
      controller.abort();
    };
  }, [token, server]);

  if (!token || !server) {
    return emptyOverviewStatus(false);
  }
  if (snapshot.token !== token || snapshot.server !== server) {
    return emptyOverviewStatus(true);
  }
  return snapshot.status;
};

/**
 * 广场卡的只读状态：6 个云厂商 + Instabox。
 *
 * 身份键绑定 + 代次守卫 + AbortController：render 时同步比对 { token, server }，
 * 并在切换时中止旧请求，绝不让旧身份数据在首次渲染或异步回写时泄漏。
 */
export const usePluginCardStates = (
  token: string,
  server: string
): Record<string, PluginCardState> => {
  const [snapshot, setSnapshot] = useState<{
    token: string;
    server: string;
    states: Record<string, PluginCardState>;
  }>(() => ({
    token,
    server,
    states: idleStates(),
  }));
  const generationRef = useRef(0);

  useEffect(() => {
    const generation = ++generationRef.current;
    const controller = new AbortController();
    setSnapshot({ token, server, states: idleStates() });

    if (!token || !server) {
      return () => {
        controller.abort();
      };
    }

    const alive = () => !controller.signal.aborted && generationRef.current === generation;

    const readStates = async () => {
      const next = idleStates();

      // Instabox：沿用 /api/user-secrets，只看 key 是否存在。
      try {
        const res = await fetch(`${server}/api/user-secrets`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(await unavailableReason(res));
        const data = await res.json();
        if (!alive()) return;
        const secrets: SecretsMap = data?.secrets ?? {};
        next.instabox = secrets[SECRET_KEY_API_KEY] ? "connected" : "unconfigured";
      } catch {
        if (!alive()) return;
        next.instabox = "unavailable";
      }

      // 云厂商：沿用 /api/cloud-plugins/connections，逐 spec 算同一套状态。
      try {
        const res = await fetch(`${server}/api/cloud-plugins/connections`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(await unavailableReason(res));
        const rows = connectionSummary(await res.json());
        if (!alive()) return;
        for (const spec of CLOUD_PLUGIN_SPECS) {
          const connection = rows.find(
            (item) => item.platformId === spec.id && !item.spaceId
          );
          const presence = connection?.credentialPresent;
          const present = (key: string) =>
            typeof presence === "boolean" ? presence : presence?.[key] === true;
          next[spec.id] = connection?.reasonCode
            ? "unavailable"
            : spec.configFields.some((field) => present(field.key))
              ? "connected"
              : "unconfigured";
        }
      } catch {
        if (!alive()) return;
        for (const id of CLOUD_IDS) next[id] = "unavailable";
      }

      if (!alive()) return;
      setSnapshot({ token, server, states: next });
    };

    void readStates();

    return () => {
      ++generationRef.current;
      controller.abort();
    };
  }, [token, server]);

  if (!token || !server || snapshot.token !== token || snapshot.server !== server) {
    return idleStates();
  }
  return snapshot.states;
};
