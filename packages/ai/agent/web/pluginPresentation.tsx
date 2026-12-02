// packages/ai/agent/web/pluginPresentation.tsx
//
// 插件展示层的唯一映射表：把契约值翻成用户能读的词。
// 零 I/O、零状态，广场（PluginExplore）与配置页（PluginConfigPage）共用同一份，
// 避免两处各写一套标签导致同一插件在不同页面显示不同状态。

import React from "react";
import {
  LuBox,
  LuBriefcase,
  LuCalendar,
  LuCloud,
  LuContainer,
  LuDatabase,
  LuDroplet,
  LuGitBranch,
  LuGlobe,
  LuHardDrive,
  LuHouse,
  LuMail,
  LuMusic,
  LuPlug,
  LuServer,
  LuSparkles,
} from "react-icons/lu";

/** 广场全目录图标（云厂商 + Instabox + 通讯/开发 MCP + 内置能力与面板）。 */
export const PLUGIN_ICONS: Record<string, React.ReactNode> = {
  docker: <LuContainer aria-hidden="true" />,
  cloudflare: <LuGlobe aria-hidden="true" />,
  gcp: <LuCloud aria-hidden="true" />,
  vultr: <LuServer aria-hidden="true" />,
  hetzner: <LuHardDrive aria-hidden="true" />,
  digitalocean: <LuDroplet aria-hidden="true" />,
  instabox: <LuBox aria-hidden="true" />,
  "mcp-zoho-mail": <LuMail aria-hidden="true" />,
  "mcp-zoho-calendar": <LuCalendar aria-hidden="true" />,
  "mcp-gmail": <LuMail aria-hidden="true" />,
  "mcp-google-calendar": <LuCalendar aria-hidden="true" />,
  "mcp-github": <LuGitBranch aria-hidden="true" />,
  "mcp-odoo": <LuBriefcase aria-hidden="true" />,
  "mcp-home-assistant": <LuHouse aria-hidden="true" />,
  "agent-capabilities": <LuSparkles aria-hidden="true" />,
  "data-sources": <LuDatabase aria-hidden="true" />,
  music: <LuMusic aria-hidden="true" />,
  calendar: <LuCalendar aria-hidden="true" />,
  mcp: <LuPlug aria-hidden="true" />,
};

/**
 * 凭据方式的人话。Instabox 走 API Key，与 api-token 同义（见 PluginExplore 的
 * INSTABOX_CREDENTIAL_MODE）。
 */
export const CREDENTIAL_MODE_LABEL: Record<string, string> = {
  "operator-binding": "由运营方绑定",
  "api-token": "使用 API Token",
  "oauth-adc": "使用服务账号凭据 (ADC)",
  oauth: "使用 OAuth 授权",
};

export const credentialModeLabel = (mode: string): string =>
  CREDENTIAL_MODE_LABEL[mode] ?? mode;

/** Instabox 用 API Key 绑定凭据，与云厂商的 api-token 同一句人话。 */
export const INSTABOX_CREDENTIAL_MODE = "api-token";

/**
 * 一句话定位：广场卡与配置页的标题下方共用同一句。
 * 技术字段（runtimeKey / 字段名 / capabilities）只出现在配置页的技术细节里。
 */
export const PLUGIN_POSITIONING: Record<string, { key: string; fallback: string }> = {
  instabox: {
    key: "explorePage.plugin.instaboxDesc",
    fallback:
      "提供隔离的云端容器与沙盒运行环境，支持安全的代码执行、动态调试与验证。",
  },
  docker: {
    key: "explorePage.plugin.positioningDocker",
    fallback: "在本机或远程 Docker 上部署与探活容器。",
  },
  cloudflare: {
    key: "explorePage.plugin.positioningCloudflare",
    fallback: "用 Cloudflare 账户把服务部署到边缘网络。",
  },
  gcp: {
    key: "explorePage.plugin.positioningGcp",
    fallback:
      "用 Google Cloud 服务账号部署与探活实例（仅用于云部署与探活，不接入 Gmail / Workspace）。",
  },
  vultr: {
    key: "explorePage.plugin.positioningVultr",
    fallback: "在 Vultr 开通与探活云主机。",
  },
  hetzner: {
    key: "explorePage.plugin.positioningHetzner",
    fallback: "在 Hetzner 开通与探活服务器。",
  },
  digitalocean: {
    key: "explorePage.plugin.positioningDigitalOcean",
    fallback: "在 DigitalOcean 开通与探活云主机。",
  },
};

export type PluginCardState = "connected" | "unconfigured" | "unavailable";

export type PluginBadgeState =
  | PluginCardState
  | "enabled"
  | "ui_enabled"
  | "configured"
  | "needs_reauth"
  | "disabled"
  | "developing";

export const PLUGIN_STATE_BADGE: Record<PluginBadgeState, string> = {
  connected: "plugin-badge--configured",
  enabled: "plugin-badge--configured",
  ui_enabled: "plugin-badge--configured",
  configured: "plugin-badge--configured",
  unconfigured: "plugin-badge--unconfigured",
  disabled: "plugin-badge--unconfigured",
  needs_reauth: "plugin-badge--unavailable",
  unavailable: "plugin-badge--unavailable",
  developing: "plugin-badge--developing",
};

export const PLUGIN_STATE_LABEL: Record<PluginBadgeState, string> = {
  connected: "已连接",
  // 普通 MCP 的开关打开 = 已启用；客户端内置面板（音乐等）保持自己的「已开启」。
  enabled: "已启用",
  ui_enabled: "已开启",
  configured: "已配置",
  unconfigured: "未配置",
  disabled: "已关闭",
  needs_reauth: "需重新授权",
  unavailable: "不可用",
  developing: "开发中",
};

/** 状态标签的 i18n key（广场与配置页都用同一组）。 */
export const PLUGIN_STATE_LABEL_KEY: Record<PluginBadgeState, string> = {
  connected: "explorePage.plugin.statusConnected",
  enabled: "explorePage.plugin.statusEnabled",
  ui_enabled: "explorePage.plugin.statusUiEnabled",
  configured: "explorePage.plugin.statusConfigured",
  unconfigured: "explorePage.plugin.statusUnconfigured",
  disabled: "explorePage.plugin.statusDisabled",
  needs_reauth: "explorePage.plugin.statusNeedsReauth",
  unavailable: "explorePage.plugin.statusUnavailable",
  developing: "explorePage.plugin.statusDeveloping",
};

/**
 * 状态口径的唯一换算入口：卡片徽章与页顶总览栏都从这里取状态，
 * 避免两处各写一套 mapping 后又出现「卡片说已连接、总览说已配置」。
 *
 * - 云厂商 / Instabox 的 `connected` 只代表「服务端已保存凭据」（未验连通），
 *   对用户必须说「已配置」，不能说「已连接」；
 * - 普通 MCP 的「已启用」不是「已连接」：仅表示连接开关打开；
 * - 只有托管 OAuth（Zoho / Gmail）真正完成授权且启用，才叫「已连接」。
 */
export const credentialBadgeState = (
  state: PluginCardState
): PluginBadgeState => (state === "connected" ? "configured" : state);

export type ManagedOAuthSummary = {
  connected: boolean;
  enabled: boolean;
  needsReauth: boolean;
};

export const managedOAuthBadgeState = (
  status: ManagedOAuthSummary | null
): PluginBadgeState => {
  if (!status?.connected) return "unconfigured";
  if (status.needsReauth) return "needs_reauth";
  return status.enabled ? "connected" : "configured";
};

export type PluginRuntimeSurface = "server" | "client" | "cloud";

export const PLUGIN_RUNTIME_SURFACE_LABEL: Record<PluginRuntimeSurface, string> = {
  server: "服务端",
  client: "客户端面板",
  cloud: "云端",
};

export type PluginTaskGroupId =
  | "communication"
  | "development"
  | "builtin"
  | "cloud";

export type PluginExploreCategoryId = "all" | PluginTaskGroupId;

export const PLUGIN_EXPLORE_CATEGORIES: readonly {
  id: PluginExploreCategoryId;
  label: string;
  desc?: string;
}[] = [
  { id: "all", label: "全部" },
  {
    id: "communication",
    label: "通讯与日程",
    desc: "连接个人邮箱与日历服务，在授权范围内只读检索邮件与查看日程。",
  },
  {
    id: "development",
    label: "开发与外部系统",
    desc: "接入代码仓库、企业系统与智能家居等公网 HTTPS MCP 服务。",
  },
  {
    id: "builtin",
    label: "内置能力与数据源",
    desc: "管理 Agent 内置能力、数据源以及客户端应用面板。",
  },
  {
    id: "cloud",
    label: "沙盒与云部署",
    desc: "配置沙盒运行时与云厂商凭据，用于容器隔离执行、部署与探活。",
  },
];

export function resolveMcpPresetGroup(presetId: string): PluginTaskGroupId {
  if (
    presetId === "zoho-mail" ||
    presetId === "zoho-calendar" ||
    presetId === "gmail" ||
    presetId === "google-calendar" ||
    presetId.startsWith("zoho-") ||
    presetId.startsWith("gmail-") ||
    presetId.startsWith("google-")
  ) {
    return "communication";
  }
  return "development";
}

export const MCP_PRESET_PLAZA_COPY: Record<
  string,
  { title: string; description: string; keywords: readonly string[] }
> = {
  "zoho-mail": {
    title: "Zoho Mail",
    description:
      "通过官方 OAuth 一键授权连接个人 Zoho 邮箱，在只读权限下检索、阅读与总结邮件（不代发或删信）。",
    keywords: ["zoho", "mail", "email", "邮箱", "邮件", "oauth", "只读"],
  },
  "zoho-calendar": {
    title: "Zoho Calendar",
    description:
      "通过同一 Zoho 账号 OAuth 授权只读接入 Zoho 日历，查看日历列表与近期日程安排（不修改或删除日程）。",
    keywords: ["zoho", "calendar", "schedule", "日历", "日程", "oauth", "只读"],
  },
  gmail: {
    title: "Gmail MCP",
    description:
      "通过 Google OAuth 只读授权接入个人 Gmail，在 gmail.readonly 范围内检索标签与邮件（不发送、不修改、不删除，也不下载附件）。",
    keywords: [
      "gmail",
      "mail",
      "email",
      "邮箱",
      "邮件",
      "google",
      "oauth",
      "只读",
    ],
  },
  "google-calendar": {
    title: "Google Calendar",
    description:
      "复用同一个 Google 授权，仅追加 calendar.readonly 只读权限接入 Google 日历，查看日历列表与近期日程（不创建、不修改、不删除日程）。",
    keywords: [
      "google",
      "calendar",
      "schedule",
      "google calendar",
      "日历",
      "日程",
      "oauth",
      "只读",
    ],
  },
  github: {
    title: "GitHub",
    description:
      "支持 GitHub OAuth 只读授权接入（服务端托管），无需填写 MCP 地址即可读取账号、仓库、Issue 与 PR；也保留官方远程 MCP 地址 + PAT 手动回退。",
    keywords: [
      "github",
      "git",
      "repo",
      "issue",
      "pr",
      "代码",
      "仓库",
      "mcp",
      "oauth",
      "pat",
      "只读",
    ],
  },
  odoo: {
    title: "Odoo",
    description:
      "接入自行部署的 Odoo MCP 网关服务，在每次调用确认下检索与查看业务记录。",
    keywords: ["odoo", "erp", "crm", "自托管", "mcp"],
  },
  "home-assistant": {
    title: "Home Assistant",
    description:
      "接入公网 HTTPS 可达的 Home Assistant 官方 MCP 服务，经确认后查看或控制智能家居实体。",
    keywords: ["home assistant", "ha", "smart home", "智能家居", "iot", "mcp"],
  },
};
