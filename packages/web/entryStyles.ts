// packages/web/entryStyles.ts
// web 入口的样式清单（单一真值）。
//
// 两个入口共用这一份、同一顺序：
// - packages/web/entry.tsx（esbuild / desktop 默认入口，静态启动）
// - packages/web/bun/entry.tsx（NOLO_WEB_BUILDER=bun 的生产 web 入口，拆分壳）
//
// 不要在别处再写一份 CSS 清单：壳和默认入口的样式顺序一旦分叉，Bun 与 esbuild 的
// entry CSS 就会是两份不同真值（历史上 entry CSS 顺序直接决定首屏观感）。
import "./input.css";
import "render/table.css";
import "app/settings/web/settings.css";
// StyleX 管线冒烟：导入后其 CSS 宿主进入 entry CSS，StyleX 聚合规则会追加到 entry CSS 产物；
// 模块副作用会把 StyleX 生成的类名写到 <html data-stylex-smoke>（见 ./stylexSmoke.ts）。
import "./stylexSmoke";
