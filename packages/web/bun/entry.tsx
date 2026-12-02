// packages/web/bun/entry.tsx
// 仅用于 NOLO_WEB_BUILDER=bun 的生产 web 包（scripts/dev/bunWebBuild.js 的第一入口）。
//
// 为什么需要它：Bun 打包器会把 entry 的静态闭包整个塞进入口 chunk，SSR 的
// modulepreload 预算被吃满；把启动本体放到动态 chunk 后，entry 只同步做
// 「样式 + 一次动态启动」，首屏 modulepreload 从预算上限降到个位数。
//
// 边界：
// - esbuild / desktop 生产包仍以 packages/web/entry.tsx 为入口，静态启动，行为不变；
// - 本文件不得出现启动副作用（store / locale / hydrate），启动本体只有 entry.tsx 一份；
// - 样式清单走 ../entryStyles（与 entry.tsx 同一份），两侧 entry CSS 同源同序。
//
// 文件名必须保持 entry.tsx（目录随意）：产物名 entry-<hash>.js / entry-<hash>.css 是既有
// 真值——packages/server/handlers/publicHandler.ts 的 production immutable 正则
// （/^assets\/(?:entry|artifactRuntime)-[A-Z0-9]{8,}\.js$/ 等）与
// scripts/dev/webAssetPerfProbe.cjs 的 entry 归因都只认这两个名字。改成别的名字会让
// entry 退回 no-store 缓存、并从首屏归因里消失。
// 守卫见 scripts/dev/bunWebEntrySeam.test.ts。
import "../entryStyles";
import { maybeRecoverFromChunkLoadError } from "../chunkLoadRecovery";

// 这里不安装 window 级 chunk 恢复监听：默认入口 packages/web/entry.tsx 启动后会自己装
// （installChunkLoadRecovery，一次性，覆盖之后的 lazy chunk）。本壳只处理「动态启动
// chunk 自身加载失败」这一种，且只对 chunk 加载失败做恢复；其它启动错误原样抛回
// （未处理的 rejection），保持与默认入口一致的可见性，不静默吞错。
void import("../entry").catch((error: unknown) => {
  if (maybeRecoverFromChunkLoadError(error)) return;
  throw error;
});
