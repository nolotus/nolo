import { useRouteStylesheet } from "render/web/useRouteStylesheet";

/**
 * settings 样式的交付方式由构建形态决定，两种都不得闪烁或重复加载：
 *
 * - esbuild / desktop：settings.css 静态打进 entry CSS（packages/web/entryStyles.ts），
 *   SSR 不下发 link，本 hook 什么都不做——与拆分前完全一致。
 * - cloud bun：settings.css 不再进 entry CSS（由 scripts/dev/bunWebBuild.js 的 route-css 插件排除），改走
 *   /public/route-styles/settings.css。hard load 由 SSR 的 syncStylesheets 同步下发
 *   （无闪烁）；客户端导航到 /settings 时由本 hook 按 SSR 注入的同一 href 插入 link，
 *   已存在则跳过，因此不会重复。首次客户端导航仍需一次网络获取（与 agent-form.css
 *   等既有 route-style 同级）；该文件带版本号，可走 immutable 缓存。
 */
export function useSettingsStylesheet() {
  useRouteStylesheet("settings.css");
}
