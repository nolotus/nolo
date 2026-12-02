import { useRemoteServer } from "app/settings/storeRuntimeServer";
// packages/ai/agent/web/PluginExplore.tsx
//
// 插件广场：统一按用户任务分组（通讯与日程 / 开发与外部系统 / 内置能力与数据源 / 沙盒与云部署），
// 页顶提供「我的已连接 / 已启用」总览与本地 CLI 诚实提示，页头提供搜索、分类筛选与自定义 MCP 入口。
// 凭据表单、就绪检查、技术明细折叠全部留在 /plugins/:pluginId（PluginConfigPage），
// 卡片上没有任何凭据输入控件——点操作按钮进入独立配置页。

import React, { useMemo, useState } from "react";
import { useTranslation } from "app/i18n/react";
import { Link } from "app/routing";
import { useToken } from "identity";
import { UI_PLUGIN_SPECS, type UiPlugins } from "app/plugins/uiPlugins";
import { useUiPlugins } from "app/hooks/index";
import { LuPlug, LuSearch, LuTerminal, LuX } from "react-icons/lu";
import { CLOUD_PLUGIN_SPECS } from "../../../agent-runtime/cloudPluginSpecs";
import { MCP_PRESET_SPECS } from "../../../agent-runtime/mcpConnectionSpecs";
import {
  INSTABOX_CREDENTIAL_MODE,
  MCP_PRESET_PLAZA_COPY,
  PLUGIN_EXPLORE_CATEGORIES,
  PLUGIN_ICONS,
  PLUGIN_POSITIONING,
  PLUGIN_RUNTIME_SURFACE_LABEL,
  PLUGIN_STATE_BADGE,
  PLUGIN_STATE_LABEL,
  PLUGIN_STATE_LABEL_KEY,
  credentialBadgeState,
  credentialModeLabel,
  managedOAuthBadgeState,
  resolveMcpPresetGroup,
  type PluginBadgeState,
  type PluginExploreCategoryId,
  type PluginRuntimeSurface,
  type PluginTaskGroupId,
} from "./pluginPresentation";
import {
  usePluginExploreStatuses,
  type GmailIntegrationStatus,
  type GitHubMcpIntegrationStatus,
  type McpConnectionOverviewItem,
  type PluginOverviewStatus,
  type ZohoIntegrationStatus,
} from "./pluginStatus";
import "./PluginExplore.css";

const INSTABOX_ID = "instabox";

export type PluginCatalogLinkProps = {
  to: string;
  className?: string;
  children: React.ReactNode;
  "data-testid"?: string;
};

export type PluginCatalogItem = {
  id: string;
  title: string;
  description: string;
  /** 可选检索文案，避免「不接入 Gmail / Workspace」这类否定说明在搜 Gmail 时误命中。 */
  searchDescription?: string;
  group: PluginTaskGroupId;
  runtimeSurface: PluginRuntimeSurface;
  state: PluginBadgeState;
  actionLabel: string;
  credentialMode?: string;
  keywords: readonly string[];
  sortWeight: number;
};

export type ConnectedOverviewChip = {
  key: string;
  label: string;
  statusText: string;
  tone: "connected" | "configured" | "warning";
  to: string;
  subtitle?: string;
};

const DEVELOPMENT_PRESET_ORDER: Record<string, number> = {
  github: 10,
  odoo: 20,
  "home-assistant": 30,
};

function resolveZohoPresetState(
  presetId: string,
  zohoStatus: ZohoIntegrationStatus | null
): PluginBadgeState {
  if (!zohoStatus?.connected) return "unconfigured";
  if (presetId === "zoho-calendar") {
    if (!zohoStatus.grantedCapabilities.includes("calendar_read")) {
      return "unconfigured";
    }
    return managedOAuthBadgeState(zohoStatus);
  }
  return managedOAuthBadgeState(zohoStatus);
}

/**
 * Gmail 走的是同一套托管 OAuth：只有真正完成 Google 授权（`connected`）才算连上，
 * 授权过期要显示「需重新授权」，断开授权则回到「未配置」。
 */
function resolveGmailPresetState(
  gmailStatus: GmailIntegrationStatus | null
): PluginBadgeState {
  if (!gmailStatus?.oauthConfigured && !gmailStatus?.connected) {
    return "unconfigured";
  }
  return managedOAuthBadgeState(gmailStatus);
}

/**
 * Google 日历复用同一个 Google 授权：只有真的拿到 `calendar_read` 才算已授权，
 * 只有 Gmail 授权的账号在日历卡片上必须是「未配置」（需要补授权）。
 */
function resolveGoogleCalendarPresetState(
  gmailStatus: GmailIntegrationStatus | null
): PluginBadgeState {
  if (!gmailStatus?.grantedCapabilities.includes("calendar_read")) {
    return "unconfigured";
  }
  return managedOAuthBadgeState(gmailStatus);
}

/**
 * GitHub 有两条真实通路：服务端托管的 OAuth 只读授权（首选）与用户手动启用的
 * HTTPS MCP（PAT 回退）。两者都不存在时才是「未配置」，不拿「已配置」冒充「已连接」。
 */
function resolveGitHubPresetState(
  githubStatus: GitHubMcpIntegrationStatus | null,
  mcpConnections: readonly McpConnectionOverviewItem[]
): PluginBadgeState {
  if (githubStatus?.needsReauth) return "needs_reauth";
  if (githubStatus?.connected) {
    return managedOAuthBadgeState(githubStatus);
  }
  return resolveMcpPresetState("github", mcpConnections);
}

function resolveMcpPresetState(
  presetId: string,
  mcpConnections: readonly McpConnectionOverviewItem[]
): PluginBadgeState {
  const matches = mcpConnections.filter((conn) => conn.presetId === presetId);
  if (matches.length === 0) return "unconfigured";
  // 普通 MCP 只有「开关已启用 / 仅保存了配置」两态，不冒充「已连接」。
  return matches.some((conn) => conn.enabled) ? "enabled" : "configured";
}

/**
 * 状态 → 总览栏色调。卡片徽章与总览栏的状态词都取自 PLUGIN_STATE_LABEL，
 * 这里只决定颜色，不另造一套措辞。
 */
function overviewTone(
  state: PluginBadgeState
): ConnectedOverviewChip["tone"] {
  if (state === "connected") return "connected";
  if (state === "needs_reauth" || state === "unavailable") return "warning";
  return "configured";
}

/** 能进入「我的已连接 / 已启用」总览栏的状态。 */
const OVERVIEW_VISIBLE_STATES: readonly PluginBadgeState[] = [
  "connected",
  "enabled",
  "configured",
  "needs_reauth",
];

export function buildConnectedOverviewChips(input: {
  uiPlugins: UiPlugins;
  overview: PluginOverviewStatus;
}): ConnectedOverviewChip[] {
  const { uiPlugins, overview } = input;
  const chips: ConnectedOverviewChip[] = [];

  const pushManagedOAuth = (args: {
    key: string;
    label: string;
    to: string;
    state: PluginBadgeState;
    subtitle?: string;
  }) => {
    if (!OVERVIEW_VISIBLE_STATES.includes(args.state)) return;
    chips.push({
      key: args.key,
      label: args.label,
      statusText: PLUGIN_STATE_LABEL[args.state],
      tone: overviewTone(args.state),
      to: args.to,
      subtitle: args.subtitle,
    });
  };

  if (overview.zohoStatus?.connected) {
    const zoho = overview.zohoStatus;
    const zohoState = managedOAuthBadgeState(zoho);

    pushManagedOAuth({
      key: "zoho-mail",
      label: "Zoho Mail（只读）",
      to: "/plugins/mcp-zoho-mail",
      state: zohoState,
      subtitle: zoho.emailMasked ?? undefined,
    });

    if (zoho.grantedCapabilities.includes("calendar_read")) {
      pushManagedOAuth({
        key: "zoho-calendar",
        label: "Zoho 日历（只读）",
        to: "/plugins/mcp-zoho-calendar",
        state: zohoState,
      });
    }
  }

  // Gmail：只有 Google 授权真的完成才进总览栏，与卡片同一套状态口径。
  if (overview.gmailStatus?.connected) {
    pushManagedOAuth({
      key: "gmail",
      label: "Gmail（只读）",
      to: "/plugins/mcp-gmail",
      state: managedOAuthBadgeState(overview.gmailStatus),
      subtitle: overview.gmailStatus.emailMasked ?? undefined,
    });
  }

  // Google 日历：复用同一个 Google 授权，只有真的拿到 calendar_read 才进总览栏。
  if (overview.gmailStatus?.grantedCapabilities.includes("calendar_read")) {
    pushManagedOAuth({
      key: "google-calendar",
      label: "Google 日历（只读）",
      to: "/plugins/mcp-google-calendar",
      state: managedOAuthBadgeState(overview.gmailStatus),
      subtitle: overview.gmailStatus.emailMasked ?? undefined,
    });
  }

  // GitHub：服务端托管 OAuth 的已连接 / 需重新授权都进总览栏（带掩码账号，不含 token）。
  const githubStatus = overview.githubStatus;
  const githubOAuthBadge: PluginBadgeState | undefined =
    githubStatus?.needsReauth
      ? "needs_reauth"
      : githubStatus?.connected
        ? managedOAuthBadgeState(githubStatus)
        : undefined;
  if (githubOAuthBadge) {
    pushManagedOAuth({
      key: "github",
      label: "GitHub（只读）",
      to: "/plugins/mcp-github",
      state: githubOAuthBadge,
      subtitle: githubStatus?.loginMasked ?? undefined,
    });
  }

  for (const spec of UI_PLUGIN_SPECS) {
    if (uiPlugins[spec.id] === "enabled") {
      chips.push({
        key: `ui-${spec.id}`,
        label: spec.title,
        statusText: PLUGIN_STATE_LABEL.ui_enabled,
        tone: "connected",
        to: `/plugins/${spec.id}`,
      });
    }
  }

  for (const conn of overview.mcpConnections) {
    // 托管 OAuth 已经给出 GitHub 状态时，不再为手动 GitHub MCP 重复出一条，
    // 避免同一个插件在总览栏里出现两次且状态不一致。
    if (conn.presetId === "github" && githubOAuthBadge) continue;
    const state: PluginBadgeState = conn.enabled ? "enabled" : "configured";
    chips.push({
      key: `mcp-${conn.id}`,
      label: conn.label,
      statusText: PLUGIN_STATE_LABEL[state],
      tone: overviewTone(state),
      to: conn.presetId ? `/plugins/mcp-${conn.presetId}` : "/plugins/mcp",
    });
  }

  // Instabox / 云厂商：服务端只声明「凭据已保存」，未验连通，故一律说「已配置」。
  if (overview.cloudStates[INSTABOX_ID] === "connected") {
    chips.push({
      key: INSTABOX_ID,
      label: "Instabox",
      statusText: `${PLUGIN_STATE_LABEL.configured}（未验连通）`,
      tone: "configured",
      to: `/plugins/${INSTABOX_ID}`,
    });
  }

  for (const spec of CLOUD_PLUGIN_SPECS) {
    if (overview.cloudStates[spec.id] === "connected") {
      chips.push({
        key: `cloud-${spec.id}`,
        label: spec.displayName,
        statusText: `${PLUGIN_STATE_LABEL.configured}（未验连通）`,
        tone: "configured",
        to: `/plugins/${spec.id}`,
      });
    }
  }

  return chips;
}

export function buildPluginCatalogItems(input: {
  uiPlugins: UiPlugins;
  overview: PluginOverviewStatus;
  t: (key: string, fallback: string) => string;
}): PluginCatalogItem[] {
  const { uiPlugins, overview, t } = input;
  const states = overview.cloudStates;

  const mcpItems: PluginCatalogItem[] = MCP_PRESET_SPECS.map((preset, index) => {
    const group = resolveMcpPresetGroup(preset.id);
    const copy = MCP_PRESET_PLAZA_COPY[preset.id];
    const state: PluginBadgeState =
      preset.id === "zoho-mail" || preset.id === "zoho-calendar"
        ? resolveZohoPresetState(preset.id, overview.zohoStatus)
        : preset.id === "gmail"
          ? resolveGmailPresetState(overview.gmailStatus)
          : preset.id === "google-calendar"
            ? resolveGoogleCalendarPresetState(overview.gmailStatus)
            : preset.id === "github"
              ? resolveGitHubPresetState(
                  overview.githubStatus,
                  overview.mcpConnections
                )
              : resolveMcpPresetState(preset.id, overview.mcpConnections);

    const sortWeight =
      group === "communication"
        ? preset.id === "zoho-mail"
          ? 10
          : preset.id === "zoho-calendar"
            ? 20
            : preset.id === "gmail"
              ? 30
              : preset.id === "google-calendar"
                ? 40
                : 50 + index
        : (DEVELOPMENT_PRESET_ORDER[preset.id] ?? 100 + index);

    return {
      id: `mcp-${preset.id}`,
      title: copy?.title ?? preset.title,
      description: copy?.description ?? preset.summary,
      group,
      runtimeSurface: "server",
      state,
      actionLabel:
        state === "unconfigured" || state === "disabled" ? "配置" : "管理",
      keywords: [
        preset.id,
        `mcp-${preset.id}`,
        preset.title,
        ...(copy?.keywords ?? []),
      ],
      sortWeight,
    };
  });

  const builtinFixedItems: PluginCatalogItem[] = [
    {
      id: "agent-capabilities",
      title: "Agent 能力",
      description: "管理 Agent 内置能力开关，沿用已有配置与生效规则。",
      group: "builtin",
      runtimeSurface: "server",
      state: "enabled",
      actionLabel: "管理",
      keywords: ["agent", "能力", "builtin", "skills", "capabilities"],
      sortWeight: 10,
    },
    {
      id: "data-sources",
      title: "数据源",
      description: "查看已注册数据源并配置启用偏好，保留现有权限与凭据。",
      group: "builtin",
      runtimeSurface: "server",
      state: "enabled",
      actionLabel: "管理",
      keywords: ["data", "source", "数据源", "知识库", "检索"],
      sortWeight: 20,
    },
  ];

  const uiItems: PluginCatalogItem[] = UI_PLUGIN_SPECS.map((spec, index) => {
    const uiState = uiPlugins[spec.id];
    const isCalendar = spec.id === "calendar";
    const state: PluginBadgeState = isCalendar
      ? "developing"
      : uiState === "enabled"
        ? "ui_enabled"
        : uiState === "disabled"
          ? "disabled"
          : "unconfigured";

    return {
      id: spec.id,
      title: spec.title,
      description:
        spec.id === "music"
          ? "播放、搜索及管理本地音乐库，在独立面板或侧栏随时控制。"
          : "独立日历面板占位，日程、提醒与同步功能仍在开发中。",
      group: "builtin",
      runtimeSurface: "client",
      state,
      actionLabel: isCalendar
        ? "配置"
        : uiState === "absent"
          ? "创建并开启"
          : uiState === "enabled"
            ? "管理"
            : "配置",
      keywords:
        spec.id === "music"
          ? ["music", "音乐", "播放器", "本地音乐"]
          : ["calendar", "日历", "占位", "开发中"],
      // 未实现的「日历」降权排序到最后，不与正式功能平级抢位
      sortWeight: isCalendar ? 999 : 30 + index,
    };
  });

  const instaboxPositioning = PLUGIN_POSITIONING[INSTABOX_ID];
  const instaboxState = credentialBadgeState(
    states[INSTABOX_ID] ?? "unconfigured"
  );
  const instaboxItem: PluginCatalogItem = {
    id: INSTABOX_ID,
    title: "Instabox",
    description: t(instaboxPositioning.key, instaboxPositioning.fallback),
    group: "cloud",
    runtimeSurface: "cloud",
    state: instaboxState,
    actionLabel: instaboxState === "configured" ? "管理" : "配置",
    credentialMode: INSTABOX_CREDENTIAL_MODE,
    keywords: ["instabox", "sandbox", "沙盒", "容器", "运行环境"],
    sortWeight: 10,
  };

  const cloudItems: PluginCatalogItem[] = CLOUD_PLUGIN_SPECS.map((spec, index) => {
    const positioning = PLUGIN_POSITIONING[spec.id];
    const state = credentialBadgeState(states[spec.id] ?? "unconfigured");
    const gcpKeywords =
      spec.id === "gcp"
        ? ["gcp", "google cloud", "adc", "云部署", "探活"]
        : [spec.id, spec.runtimeKey, spec.displayName, "云部署", "探活"];
    return {
      id: spec.id,
      title: spec.displayName,
      description: t(positioning.key, positioning.fallback),
      ...(spec.id === "gcp"
        ? { searchDescription: "用 Google Cloud 服务账号部署与探活实例" }
        : {}),
      group: "cloud",
      runtimeSurface: "cloud",
      state,
      actionLabel: state === "configured" ? "管理" : "配置",
      credentialMode: spec.credentialMode,
      keywords: gcpKeywords,
      sortWeight: 20 + index,
    };
  });

  return [
    ...mcpItems,
    ...builtinFixedItems,
    ...uiItems,
    instaboxItem,
    ...cloudItems,
  ].sort((a, b) => a.sortWeight - b.sortWeight);
}

export function filterPluginCatalogItems(
  items: readonly PluginCatalogItem[],
  category: PluginExploreCategoryId,
  query: string
): PluginCatalogItem[] {
  const normalizedQuery = query.trim().toLowerCase();
  return items.filter((item) => {
    if (category !== "all" && item.group !== category) return false;
    if (!normalizedQuery) return true;
    const haystack = [
      item.id,
      item.title,
      item.searchDescription ?? item.description,
      ...item.keywords,
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(normalizedQuery);
  });
}

const PluginIntroCard: React.FC<{
  plugin: PluginCatalogItem;
  LinkComponent: React.ComponentType<PluginCatalogLinkProps>;
}> = ({ plugin, LinkComponent }) => {
  const { t } = useTranslation();
  const state = plugin.state;
  const cardClasses =
    state === "developing" ? "plugin-card plugin-card--developing" : "plugin-card";

  return (
    <section className={cardClasses} data-testid={`plugin-card-${plugin.id}`}>
      <header className="plugin-card__header">
        <div className="plugin-card__header-left">
          <div className="plugin-card__icon">
            {PLUGIN_ICONS[plugin.id] ?? <LuPlug aria-hidden="true" />}
          </div>
          <div className="plugin-card__title-row">
            <h3 className="plugin-card__title">{plugin.title}</h3>
            <span className="plugin-card__runtime-tag">
              {PLUGIN_RUNTIME_SURFACE_LABEL[plugin.runtimeSurface]}
            </span>
          </div>
        </div>
        <div className="plugin-card__header-right">
          <span className={`plugin-badge ${PLUGIN_STATE_BADGE[state]}`}>
            {t(PLUGIN_STATE_LABEL_KEY[state], PLUGIN_STATE_LABEL[state])}
          </span>
        </div>
      </header>

      <p className="plugin-card__desc">{plugin.description}</p>

      {plugin.credentialMode ? (
        <p className="plugin-card__method">
          <span className="plugin-card__method-label">
            {t("explorePage.plugin.credentialMethod", "凭据方式")}
          </span>
          <span className="plugin-card__method-value">
            {credentialModeLabel(plugin.credentialMode)}
          </span>
        </p>
      ) : null}

      <div className="plugin-card__actions">
        <LinkComponent to={`/plugins/${plugin.id}`} className="plugin-card__configure">
          {plugin.actionLabel}
        </LinkComponent>
      </div>
    </section>
  );
};

export const PluginExploreView: React.FC<{
  uiPlugins: UiPlugins;
  overview: PluginOverviewStatus;
  isAuthenticated: boolean;
  LinkComponent?: React.ComponentType<PluginCatalogLinkProps>;
}> = ({ uiPlugins, overview, isAuthenticated, LinkComponent = Link }) => {
  const { t } = useTranslation();
  const [searchQuery, setSearchQuery] = useState("");
  const [activeCategory, setActiveCategory] =
    useState<PluginExploreCategoryId>("all");

  const catalogItems = useMemo(
    () => buildPluginCatalogItems({ uiPlugins, overview, t }),
    [uiPlugins, overview, t]
  );

  const filteredItems = useMemo(
    () => filterPluginCatalogItems(catalogItems, activeCategory, searchQuery),
    [catalogItems, activeCategory, searchQuery]
  );

  const overviewChips = useMemo(
    () => buildConnectedOverviewChips({ uiPlugins, overview }),
    [uiPlugins, overview]
  );

  const visibleGroups = useMemo(() => {
    const groups = PLUGIN_EXPLORE_CATEGORIES.filter(
      (cat): cat is { id: PluginTaskGroupId; label: string; desc?: string } =>
        cat.id !== "all"
    );
    return groups
      .map((group) => ({
        ...group,
        items: filteredItems.filter((item) => item.group === group.id),
      }))
      .filter((group) => group.items.length > 0);
  }, [filteredItems]);

  const trimmedQuery = searchQuery.trim();
  const isGmailLikeQuery = /gmail|google\s*workspace|google\s*mail/i.test(
    trimmedQuery
  );

  return (
    <div className="plugin-explore" data-testid="plugin-explore">
      {/* 页顶：我的已连接 / 已启用总览 + 本机 CLI 诚实提示 */}
      <section
        className="plugin-explore__overview"
        data-testid="plugin-connected-overview"
        aria-label="我的已连接与已启用插件"
      >
        <div className="plugin-explore__overview-head">
          <div className="plugin-explore__overview-title-wrap">
            <h2 className="plugin-explore__overview-title">我的已连接 / 已启用</h2>
            {overviewChips.length > 0 ? (
              <span className="plugin-explore__overview-count">
                {overviewChips.length} 项
              </span>
            ) : null}
          </div>
          {overview.loading ? (
            <span className="plugin-explore__overview-sync" role="status">
              同步状态中…
            </span>
          ) : null}
        </div>

        {overviewChips.length > 0 ? (
          <div className="plugin-explore__overview-list">
            {overviewChips.map((chip) => (
              <LinkComponent
                key={chip.key}
                to={chip.to}
                className={`plugin-explore__overview-chip plugin-explore__overview-chip--${chip.tone}`}
                data-testid={`plugin-overview-chip-${chip.key}`}
              >
                <span className="plugin-explore__overview-dot" aria-hidden="true" />
                <span className="plugin-explore__overview-name">{chip.label}</span>
                {chip.subtitle ? (
                  <span className="plugin-explore__overview-sub">
                    {chip.subtitle}
                  </span>
                ) : null}
                <span className="plugin-explore__overview-status">
                  {chip.statusText}
                </span>
              </LinkComponent>
            ))}
          </div>
        ) : (
          <p className="plugin-explore__overview-empty">
            {!isAuthenticated
              ? "登录后可查看当前账号已连接的邮箱、服务端 MCP 与云厂商凭据。"
              : overview.loading
                ? "正在同步当前账号的插件连接状态…"
                : "当前暂无已连接或已启用的插件，可在下方选择能力配置，或添加自定义 MCP。"}
          </p>
        )}

        <p
          className="plugin-explore__cli-notice"
          data-testid="plugin-local-cli-notice"
        >
          <LuTerminal size={14} aria-hidden="true" />
          <span>
            本机 CLI 添加的 <code>stdio</code> MCP（如 Colab
            等）仅在本机终端/桌面生效，网页端无法查看或管理；可在终端运行{" "}
            <code>nolo mcp local list</code> 查看（并用{" "}
            <code>nolo mcp local</code> 子命令管理）。
          </span>
        </p>
      </section>

      {/* 页头工具栏：实时搜索 + 主按钮「+ 添加自定义 MCP」+ 分类筛选 */}
      <div className="plugin-explore__toolbar">
        <div className="plugin-explore__controls">
          <div className="plugin-explore__search-wrap">
            <LuSearch
              size={15}
              className="plugin-explore__search-icon"
              aria-hidden="true"
            />
            <input
              type="search"
              className="plugin-explore__search-input"
              data-testid="plugin-explore-search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder={t(
                "explorePage.plugin.searchPlaceholder",
                "搜索插件、MCP 预设或关键词（如 Zoho、GitHub、Docker）..."
              )}
              aria-label="搜索插件"
            />
            {searchQuery ? (
              <button
                type="button"
                className="plugin-explore__search-clear"
                data-testid="plugin-explore-search-clear"
                aria-label="清空搜索"
                onClick={() => setSearchQuery("")}
              >
                <LuX size={14} aria-hidden="true" />
              </button>
            ) : null}
          </div>

          <LinkComponent
            to="/plugins/mcp"
            className="plugin-explore__primary-cta"
            data-testid="plugin-add-custom-mcp"
          >
            + 添加自定义 MCP
          </LinkComponent>
        </div>

        <div
          className="plugin-explore__categories"
          role="tablist"
          aria-label="插件分类筛选"
        >
          {PLUGIN_EXPLORE_CATEGORIES.map((category) => {
            const active = activeCategory === category.id;
            return (
              <button
                key={category.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-active={active ? "true" : "false"}
                data-testid={`plugin-category-${category.id}`}
                className="plugin-explore__category-pill"
                onClick={() => setActiveCategory(category.id)}
              >
                {category.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 按用户任务分组渲染统一卡片，或展示空态 */}
      {visibleGroups.length === 0 ? (
        <section
          className="plugin-explore__empty"
          data-testid="plugin-explore-empty"
          role="status"
        >
          <h2 className="plugin-explore__empty-title">
            {trimmedQuery
              ? `未找到与「${trimmedQuery}」匹配的插件或预设`
              : "当前分类下暂无可展示的插件"}
          </h2>
          <p className="plugin-explore__empty-desc">
            {isGmailLikeQuery
              ? "当前搜索没有匹配的预设。Gmail 可通过 Google OAuth 只读授权接入（仅申请 gmail.readonly，不会发信或改邮件）；其他 Google Workspace 服务暂未提供预设，可用「+ 添加自定义 MCP」接入已有远程 HTTPS MCP。注意：云部署中的 Google Cloud 仅用于云部署与探活，不接入 Gmail / Workspace。"
              : "当前无对应预设，你可以清空搜索/切换分类，或点击「+ 添加自定义 MCP」接入公网 HTTPS MCP 服务。"}
          </p>
          <div className="plugin-explore__empty-actions">
            {isGmailLikeQuery ? (
              <LinkComponent
                to="/plugins/mcp-gmail"
                className="plugin-explore__primary-cta"
                data-testid="plugin-empty-gmail-link"
              >
                前往配置 Gmail MCP
              </LinkComponent>
            ) : null}
            <LinkComponent
              to="/plugins/mcp"
              className="plugin-explore__primary-cta"
              data-testid="plugin-empty-add-custom-mcp"
            >
              + 添加自定义 MCP
            </LinkComponent>
            {isGmailLikeQuery && activeCategory !== "communication" ? (
              <button
                type="button"
                className="plugin-explore__reset-btn"
                data-testid="plugin-empty-gmail-category"
                onClick={() => {
                  setSearchQuery("");
                  setActiveCategory("communication");
                }}
              >
                查看通讯与日程
              </button>
            ) : null}
            {(trimmedQuery || activeCategory !== "all") && (
              <button
                type="button"
                className="plugin-explore__reset-btn"
                onClick={() => {
                  setSearchQuery("");
                  setActiveCategory("all");
                }}
              >
                查看全部插件
              </button>
            )}
          </div>
        </section>
      ) : (
        <div className="plugin-explore__groups">
          {visibleGroups.map((group) => (
            <section
              key={group.id}
              className="plugin-explore__group"
              data-testid={`plugin-group-${group.id}`}
            >
              <div className="plugin-explore__section-head">
                <h2 className="plugin-explore__section-title">{group.label}</h2>
                {group.desc ? (
                  <p className="plugin-explore__section-desc">{group.desc}</p>
                ) : null}
              </div>
              <div className="plugin-explore__grid">
                {group.items.map((item) => (
                  <PluginIntroCard
                    key={item.id}
                    plugin={item}
                    LinkComponent={LinkComponent}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
};

export const PluginExplore: React.FC = () => {
  const uiPlugins = useUiPlugins();
  const currentToken = useToken();
  const configuredServer = useRemoteServer();
  const currentServer =
    typeof window !== "undefined" && /^https?:\/\//.test(window.location.origin)
      ? window.location.origin.replace(/\/+$/, "")
      : configuredServer;
  const overview = usePluginExploreStatuses(
    currentToken || "",
    currentServer || ""
  );

  return (
    <PluginExploreView
      uiPlugins={uiPlugins}
      overview={overview}
      isAuthenticated={Boolean(currentToken)}
      LinkComponent={Link}
    />
  );
};

export default PluginExplore;
