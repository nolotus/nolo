import React, { Suspense, lazy } from "react";
import { Navigate } from "app/routing";
import Home from "app/pages/Home";
import MainLayout from "render/layout/MainLayout";
import { CreateRoutePaths } from "create/routePaths";
import { AppRoutePaths } from "app/constants/routePaths";
import { spaceRoutes } from "create/space/routes";
import { isCloudEdition } from "identity";
import { cloudLazy } from "identity/cloudLazy";
import { cloudRoutes } from "identity/cloudRoutes";
import {
  MY_ROUTE_SECTIONS,
  type MySectionDefinition,
} from "app/constants/mySections";
import { legacySettingRoutes, settingRoutes } from "app/settings/routes";
import NotFoundPage from "app/pages/NotFoundPage";
import { NOT_FOUND_ROUTE_ID, PAGE_KEY_ROUTE_ID } from "app/constants/routePaths";
import ShareImportPage from "app/pages/ShareImportPage";
// Keep the dialog/editor/tool graph off unrelated URLs. The existing route
// Suspense boundary is also used by streaming SSR, so matched pages still render
// fully; Home remains eager rather than delaying the first paint.
import PageLoader from "render/page/pageLoaderPreload";
const MediaLecturePage = lazy(() => import("app/pages/MediaLecturePage"));
// NewChatPage 原先 eager，代价是所有首页访客都要替 /new 下载 QuickChat 及其 react-aria
// 依赖；改回 lazy（使用点已在 withSuspense 内）。
// ShareImportPage 保持 eager：`/share/:token` 的 SSR 直出契约依赖它，且它不引 react-aria。
const NewChatPage = lazy(() => import("app/pages/NewChatPage"));

import PageLoading from "render/web/ui/PageLoading";
import { getIsDesktopApp } from "app/utils/env";
import PublicStatusPage from "render/web/ui/PublicStatusPage";

// Non-shell pages: route-level lazy so dialog/home first paint does not sync-pull lab/create/pricing.
const Lab = lazy(() => import("app/pages/Lab"));
// Cloud-only pages: 用 cloudLazy 包装，local 模式返回 null 组件。
const RechargePage = cloudLazy("app/pages/Recharge", () => null);
const AgentExplore = lazy(() => import("ai-web/agent/AgentExplore"));
const GuidedAgentCreatePage = lazy(() => import("ai-web/agent/GuidedAgentCreatePage"));
const LocalQuickCreateAgent = lazy(() => import("app/pages/LocalQuickCreateAgent"));
const CreatorPage = lazy(() => import("ai-web/agent/CreatorPage"));
const PluginConfigPage = lazy(() => import("ai-web/agent/PluginConfigPage"));
const MyContentPage = lazy(() => import("app/pages/MyContentPage"));
const ShareCommunityPage = lazy(() => import("app/pages/ShareCommunityPage"));
const NotificationsPage = lazy(() => import("app/pages/NotificationsPage"));
const AutomationsPage = lazy(() => import("app/pages/AutomationsPage"));
const MemoryPage = lazy(() => import("app/pages/MemoryPage"));
const BrowserPage = lazy(() => import("app/pages/browser-workbench/BrowserPage"));
const BrowserFixturePage = lazy(
  () => import("app/pages/browser-workbench/BrowserFixturePage"),
);
const LectureOverviewFixturePage = lazy(
  () => import("app/pages/lecture-overview-fixture/LectureOverviewFixturePage"),
);
const AgentEmailE2EPage = cloudLazy("app/email/AgentEmailE2EPage", () => null);
const AgentInboxPage = lazy(() => import("ai-web/agent/AgentInboxPage"));
const SpaceInvite = cloudLazy("create/space/pages/SpaceInvite", () => null);

// ADMIN_PAGE_PATHS 在 app/admin/ 里（被排除）。local 模式不需要 admin 路由，
// 用条件避免 static import 指向被排除的模块。
// cloud 模式的值必须与 app/admin/adminPages.ts 的 ADMIN_PAGE_PATHS.email 保持同步。
const ADMIN_EMAIL_PATH = isCloudEdition ? "/life/users/email" : "/";

/**
 * 统一的 Suspense 包装：
 * - 使用 PageLoading 作为 fallback
 * - message 会根据传入的 pageName 生成「在加载什么」
 */

/**
 * First-party marketing/policy/download routes are owned by standalone nolo-site (NOLO_SITE_APP_ID)
 * and navigated via native document links (<a href> / window.location.assign).
 * If the main SPA ever renders one of these paths (e.g. NOLO_SITE_APP_ID unset, desktop, or fallback),
 * render a static status page with zero reload effects so self-reload loops are structurally impossible.
 */
const RETIRED_FIRST_PARTY_SITE_FALLBACK = <PublicStatusPage kind="unavailable" />;

const withSuspense = (element: React.ReactNode, pageName?: string) => {
  const message = pageName ? `${pageName}加载中...` : "内容加载中，请稍候...";

  return (
    <Suspense
      fallback={
        <PageLoading
          fullHeight
          message={getIsDesktopApp() ? undefined : message}
        />
      }
    >
      {element}
    </Suspense>
  );
};

const renderMySectionRoute = (section: MySectionDefinition) => {
  if (section.kind === "favorites") {
    return {
      path: section.path,
      element: <Navigate to="/" replace />,
    };
  }

  return {
    path: section.path,
    element: withSuspense(
      <MyContentPage sectionId={section.id} />,
      section.defaultTitle,
    ),
  };
};

const commonRoutes = [
  ...cloudRoutes,
  {
    path: CreateRoutePaths.CREATE_AGENT,
    element: withSuspense(<GuidedAgentCreatePage />, "创建 AI"),
  },
  {
    path: CreateRoutePaths.CREATE_LOCAL_AGENT,
    element: withSuspense(<LocalQuickCreateAgent />, "本地创建 Agent"),
  },
  settingRoutes,
  legacySettingRoutes,
  ...MY_ROUTE_SECTIONS.map(renderMySectionRoute),
  {
    path: "profile/:userId",
    element: withSuspense(<CreatorPage />, "个人主页"),
  },
  {
    path: "share/community",
    element: withSuspense(<ShareCommunityPage />, "社区分享"),
  },
  {
    path: "share/:token",
    element: withSuspense(<ShareImportPage />, "分享内容"),
  },
  {
    path: ":agentPageKey/inbox",
    element: withSuspense(<AgentInboxPage />, "Agent 收件箱"),
  },
  {
    path: ":pageKey",
    id: PAGE_KEY_ROUTE_ID,
    element: withSuspense(<PageLoader />, "页面内容"),
  },
];

// Browser spike 探针路由只在 dev/test 构建注册，production 路由表完全不包含它们。
// 判断必须内联在注册点：esbuild define 把 process.env.NODE_ENV 静态替换为 "production"
// 后，内联表达式在 minify（生产默认开）下整支折叠消失；抽成共享 const 实测会把死分支
// 留在产物里（esbuild 不做跨语句常量传播）。注意 NOLO_WEB_SKIP_MINIFY=1 时只剩运行时
// 挡板；也不能用 app/utils/env 的 isDevelopment——浏览器 bundle（无 process 全局）恒为
// true，挡不住 production。
export const routes = () => [
  // fixture 是 iframe 内容页，必须保持裸 route（不套 MainLayout）。
  ...(process.env.NODE_ENV !== "production"
    ? [
        {
          // iframe fixture 必须裸渲染，不能套 MainLayout shell，否则 iframe 内会出现整个 app。
          path: "/dev/browser-fixture",
          element: withSuspense(<BrowserFixturePage />, "Browser Fixture"),
        },
        {
          path: "/dev/lecture-overview",
          element: withSuspense(
            <LectureOverviewFixturePage />,
            "Lecture Overview",
          ),
        },
      ]
    : []),
  {
    path: "/",
    element: <MainLayout />,
    children: [
      { path: "blog", id: NOT_FOUND_ROUTE_ID, element: <NotFoundPage /> },
      { path: "blog/*", id: NOT_FOUND_ROUTE_ID, element: <NotFoundPage /> },
      ...commonRoutes,
      { index: true, element: <Home /> },
      {
        path: "media-jobs/:id",
        element: withSuspense(<MediaLecturePage />, "课程笔记"),
      },

      // 按页面给出清晰的加载文案
      { path: "lab", element: withSuspense(<Lab />, "实验室页面") },
      {
        path: "pricing",
        element: RETIRED_FIRST_PARTY_SITE_FALLBACK,
      },
      {
        path: "recharge",
        element: withSuspense(<RechargePage />, "充值页面"),
      },
      {
        path: AppRoutePaths.CHAT.slice(1),
        element: withSuspense(<NewChatPage />, "新对话"),
      },
      {
        path: AppRoutePaths.GUIDE.slice(1),
        element: RETIRED_FIRST_PARTY_SITE_FALLBACK,
      },
      {
        path: "privacy",
        element: RETIRED_FIRST_PARTY_SITE_FALLBACK,
      },
      {
        path: "terms",
        element: RETIRED_FIRST_PARTY_SITE_FALLBACK,
      },
      {
        path: "aup",
        element: RETIRED_FIRST_PARTY_SITE_FALLBACK,
      },
      {
        path: AppRoutePaths.CLIENT_DOWNLOADS.slice(1),
        element: RETIRED_FIRST_PARTY_SITE_FALLBACK,
      },
      {
        // 单数 /download 曾是导航与外部链接里的常见手误，落进 SPA 兜底后只渲染
        // 首页壳（200 但零张下载卡片），用户看到"有页面但没有下载内容"。
        // 显式重定向到真正的下载页，消除这个假入口。
        path: "download",
        element: <Navigate to={AppRoutePaths.CLIENT_DOWNLOADS} replace />,
      },
      {
        path: AppRoutePaths.NOTIFICATIONS.slice(1),
        element: withSuspense(<NotificationsPage />, "通知中心"),
      },
      {
        path: AppRoutePaths.SPACE_INVITE.slice(1),
        element: withSuspense(<SpaceInvite />, "空间邀请"),
      },
      spaceRoutes,
      {
        path: AppRoutePaths.AUTOMATIONS.slice(1),
        element: withSuspense(<AutomationsPage />, "自动化"),
      },
      {
        path: AppRoutePaths.MEMORY.slice(1),
        element: withSuspense(<MemoryPage />, "长期记忆"),
      },
      {
        path: "explore",
        element: withSuspense(<AgentExplore />, "智能体广场"),
      },
      {
        // 插件广场只做介绍，配置在独立页面（PluginConfigPage）。
        path: "plugins/:pluginId",
        element: withSuspense(<PluginConfigPage />, "插件配置"),
      },
      {
        path: "admin/email",
        element: <Navigate to={ADMIN_EMAIL_PATH} replace />,
      },
      {
        path: "dev/email-e2e",
        element: withSuspense(<AgentEmailE2EPage />, "Agent Email E2E"),
      },
      // workbench 是 shell 探针页，必须保持 MainLayout child route。
      ...(process.env.NODE_ENV !== "production"
        ? [
            {
              path: "dev/browser-workbench",
              element: withSuspense(<BrowserPage />, "Browser Workbench"),
            },
          ]
        : []),
      // 主路由树最终 catch-all：未匹配任何真实路由时渲染 404 页。
      // 注意 `:pageKey` 仍优先兜住单段未知路径（page/dialog/agent 等对象 key
      // 无法在不查库的情况下区分），多段未知路径落到这里。
      {
        path: "*",
        id: NOT_FOUND_ROUTE_ID,
        element: <NotFoundPage />,
      },
    ],
  },
];
