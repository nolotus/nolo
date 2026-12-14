import { useInsertionEffect } from "react";

declare global {
  interface Window {
    /**
     * cloud bun 构建（latest-assets.json 的 settingsCssMode=route）下由 SSR 注入的
     * settings.css route-style href；esbuild / desktop 构建没有这个全局。
     * 见 packages/server/render.tsx 的 ssrSettingsCssScript。
     */
    __NOLO_SETTINGS_CSS_HREF__?: string;
    /**
     * cloud bun 构建下由 SSR 注入的 route-style 版本号（生产为 build timestamp，开发为 ""）；
     * esbuild / desktop 构建没有这个全局（undefined），此时全部路由 CSS 已静态打进 entry CSS。
     */
    __NOLO_ROUTE_STYLE_VERSION__?: string;
    /**
     * 可选的显式 route-style href 映射表（优先于 __NOLO_ROUTE_STYLE_VERSION__ 推导）。
     */
    __NOLO_ROUTE_STYLES__?: Record<string, string>;
  }
}

const SAFE_ROUTE_STYLE_NAME_RE = /^[a-z0-9-]+\.css$/;
const SAFE_ROUTE_STYLE_HREF_RE =
  /^\/public\/route-styles\/[a-z0-9-]+\.css(?:\?v=[a-zA-Z0-9._-]+)?$/;
const SAFE_VERSION_RE = /^[a-zA-Z0-9._-]+$/;

/**
 * 校验 route-style href 严格落在 `/public/route-styles/<safe-name>.css(?v=<safe>)` 范围内，
 * 避免非法输入或 XSS 注入任意外链样式表。
 */
export const isSafeRouteStylesheetHref = (href: unknown): href is string =>
  typeof href === "string" && SAFE_ROUTE_STYLE_HREF_RE.test(href);

/**
 * 解析当前构建形态下指定 route-style 的最终 href：
 * - esbuild / desktop 构建（无 SSR 注入全局）：返回 undefined（不插入任何 <link>）；
 * - cloud bun 构建：按 `__NOLO_ROUTE_STYLES__[name]` → `settings.css` 兼容全局 →
 *   `__NOLO_ROUTE_STYLE_VERSION__` 依次解析并校验安全性。
 */
export const resolveRouteStylesheetHref = (
  routeStyleName: string
): string | undefined => {
  if (typeof window === "undefined") return undefined;
  if (!SAFE_ROUTE_STYLE_NAME_RE.test(routeStyleName)) return undefined;

  const mapped = window.__NOLO_ROUTE_STYLES__?.[routeStyleName];
  if (mapped !== undefined) {
    return isSafeRouteStylesheetHref(mapped) ? mapped : undefined;
  }

  if (routeStyleName === "settings.css") {
    const legacyHref = window.__NOLO_SETTINGS_CSS_HREF__;
    if (legacyHref !== undefined) {
      return isSafeRouteStylesheetHref(legacyHref) ? legacyHref : undefined;
    }
  }

  const version = window.__NOLO_ROUTE_STYLE_VERSION__;
  if (typeof version !== "string") return undefined;

  if (version.length === 0) {
    return `/public/route-styles/${routeStyleName}`;
  }
  if (!SAFE_VERSION_RE.test(version)) {
    return `/public/route-styles/${routeStyleName}`;
  }
  return `/public/route-styles/${routeStyleName}?v=${version}`;
};

const hasMatchingStylesheetLink = (href: string): boolean => {
  if (typeof document === "undefined" || !document.head) return true;
  const links = document.head.querySelectorAll('link[rel="stylesheet"]');
  for (let i = 0; i < links.length; i += 1) {
    if (links[i]?.getAttribute("href") === href) {
      return true;
    }
  }
  return false;
};

export const ensureRouteStylesheetInHead = (href: string): boolean => {
  if (typeof document === "undefined" || !document.head) return false;
  if (!isSafeRouteStylesheetHref(href)) return false;
  if (hasMatchingStylesheetLink(href)) return false;

  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  document.head.appendChild(link);
  return true;
};

/**
 * 懒路由/面板级样式按需加载 hook（Cloud Bun / Desktop / SSR 跨端一致）：
 *
 * - esbuild / desktop：对应 CSS 仍静态打进 entry CSS，SSR 不注入 route-style 全局，
 *   本 hook 什么都不做（零 404、零 FOUC）。
 * - cloud bun：对应 CSS 已由 scripts/dev/bunWebBuild.js 从 entry-*.css 排除，
 *   改走 /public/route-styles/<name>。hard load 由 SSR syncStylesheets 同步下发；
 *   客户端 SPA 导航到该路由/面板时由本 hook 在 useInsertionEffect 中按同一 href 插入
 *   <link rel="stylesheet">，若 <head> 已存在完全相同的 href 则跳过，保证零重复。
 */
export function useRouteStylesheet(routeStyleName: string) {
  useInsertionEffect(() => {
    const href = resolveRouteStylesheetHref(routeStyleName);
    if (!href) return;
    ensureRouteStylesheetInHead(href);
  }, [routeStyleName]);
}
