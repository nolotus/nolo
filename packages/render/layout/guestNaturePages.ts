// Guest "nature" pages: public pages a logged-out visitor sees that share the
// guest home's look — nature palette tokens, no app-canvas white. One predicate
// for MainLayout and Public Header so the two never disagree.
//
// Scope is deliberately an allow-list: the guest home plus the auth entry
// pages. Logged-in users and the desktop shell keep the normal app chrome.

export type GuestNaturePage = "home" | "auth";

const AUTH_PATHS = new Set(["/login", "/signup", "/cli/authorize"]);

export const normalizeRoutePathname = (pathname: string): string =>
  pathname.length > 1 ? pathname.replace(/\/+$/, "") || "/" : pathname;

export function getGuestNaturePage(
  pathname: string,
  { isLoggedIn, isDesktop }: { isLoggedIn: boolean; isDesktop: boolean },
): GuestNaturePage | null {
  if (isLoggedIn || isDesktop) return null;
  const path = normalizeRoutePathname(pathname);
  if (path === "/") return "home";
  if (AUTH_PATHS.has(path)) return "auth";
  return null;
}

// 内容对象页（page / app- / agent / meta- / file / image / task / dialog）自带
// 页面头部，Home 入口由那里承载；页面头部之外的游客页（含首页、登录、注册、定价、
// 下载、法务页等）共享同一套 Public Header 品牌入口。
const CONTENT_OBJECT_SEGMENT = /^(page|app-|agent|meta-|file|image|task|dialog)/;

export function isContentObjectPath(pathname: string): boolean {
  const segments = pathname.split("/").filter(Boolean);
  const last = segments[segments.length - 1] ?? "";
  return CONTENT_OBJECT_SEGMENT.test(last);
}

/**
 * 游客页左上角是否渲染可点的 Nolo 品牌入口（回首页）。
 * 所有非内容对象公开页（含首页 `/`）共享同一品牌 Logo；内容对象页有自己的页头 Home；
 * 登录态走侧栏 / 页头，桌面壳有原生导航。
 */
export function shouldShowGuestBrandHome(
  pathname: string,
  { isLoggedIn, isDesktop }: { isLoggedIn: boolean; isDesktop: boolean },
): boolean {
  if (isLoggedIn || isDesktop) return false;
  if (typeof pathname !== "string" || !pathname) return false;
  const path = normalizeRoutePathname(pathname);
  if (!path) return false;
  return !isContentObjectPath(path);
}
