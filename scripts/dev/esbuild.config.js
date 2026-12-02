// esbuild.config.js
// 目标：开发 / 生产 保持几乎一致的打包行为，只保留少数必要差异

import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { webAssetOutdir, webAssetPublicPath } from "../../packages/app/theme/webAssetPaths";

const require = createRequire(import.meta.url);
import stylexUnplugin from "@stylexjs/unplugin";
import { isProduction } from "../../packages/app/utils/env.ts";

const configDir = dirname(fileURLToPath(import.meta.url));
const runtimeCompatBrowserStub = join(
  configDir,
  "../../packages/agent-runtime/runtimeCompat.browser.stub.ts",
);
const fileCredentialBrokerBrowserStub = join(
  configDir,
  "../../packages/agent-runtime/fileCredentialBroker.browser.stub.ts",
);
const oauthTokenStoreBrowserStub = join(
  configDir,
  "../../packages/agent-runtime/oauthTokenStore.browser.stub.ts",
);
const scopedOAuthTokenStoreBrowserStub = join(
  configDir,
  "../../packages/agent-runtime/scopedOAuthTokenStore.browser.stub.ts",
);
const neteaseCryptoBrowserStub = join(
  configDir,
  "../../packages/integrations/netease/neteaseCrypto.browser.stub.ts",
);
const clipHeadAndTailBrowserStub = join(
  configDir,
  "../../packages/core/clipHeadAndTail.browser.stub.ts",
);
const skillDiscoveryBrowserStub = join(
  configDir,
  "../../packages/agent-runtime/skillDiscovery.browser.stub.ts",
);
const dockerRuntimeReadinessBrowserStub = join(
  configDir,
  "../../packages/agent-runtime/dockerReadiness.stub.ts",
);
const dockerWorkloadLifecycleBrowserStub = join(
  configDir,
  "../../packages/agent-runtime/dockerLifecycle.stub.ts",
);

// ---- Web edition（package.json 条件导出版本）--------------------------------
// cloud（默认）: 既有云端 web/SSR 构建，nolo-cloud 条件优先。
// desktop: 公开桌面构建，显式选择 nolo-desktop 条件（排在 nolo-cloud/default
//   之前）。缺 .desktop 实现时模块解析直接失败（fail closed），绝不静默落回
//   local stub —— 隐私隔离不允许把公开桌面悄悄退化成匿名-only Local edition。
const WEB_EDITION_CONDITIONS = {
  cloud: ["browser", "nolo-cloud", "default"],
  desktop: ["browser", "nolo-desktop", "default"],
};

export const resolveWebEditionConditions = (edition) => {
  const conditions = WEB_EDITION_CONDITIONS[edition];
  if (!conditions) {
    throw new Error(
      `Unknown NOLO_WEB_EDITION: "${edition}" (expected one of: ${Object.keys(
        WEB_EDITION_CONDITIONS
      ).join(", ")})`
    );
  }
  return conditions;
};

export const webEdition = process.env.NOLO_WEB_EDITION || "cloud";

// desktop edition 的 fail closed 闸门：任何 .cloud 模块（edition 接缝的实现文件）
// 被解析进桌面 bundle 都直接构建失败，而不是把 cloud edition 源码打进公开包。
// （auth/billing/admin 私有码的硬拒绝由公开投影 gates 负责，见
// scripts/release/prepareNoloOpenSourceMirror.ts。）
const desktopEditionFailClosedPlugin =
  webEdition === "desktop"
    ? {
        name: "desktop-edition-fail-closed",
        setup(build) {
          build.onResolve({ filter: /\.cloud(\.tsx?)?$/ }, (args) => {
            throw new Error(
              `[desktop-edition] forbidden .cloud module import: "${args.path}" (imported by ${args.importer}) — desktop edition must not bundle cloud edition sources`
            );
          });
        },
      }
    : null;

// Browser and dev web builds both use platform: "browser"; stub node-only modules here.
const agentRuntimeBrowserCompatPlugin = {
  name: "agent-runtime-browser-compat-stub",
  setup(build) {
    build.onResolve({ filter: /runtimeCompat$/ }, (args) => {
      if (!/[\\/]agent-runtime[\\/]/.test(args.importer)) return;
      return { path: runtimeCompatBrowserStub };
    });
    // fileCredentialBroker / oauthTokenStore use node:fs — never bundle real impl into web.
    build.onResolve({ filter: /fileCredentialBroker(\.ts)?$/ }, (args) => {
      if (args.kind === "entry-point") return;
      // Allow the stub file itself and tests under agent-runtime to resolve normally
      // only when importing the browser stub path.
      if (args.path.includes("fileCredentialBroker.browser.stub")) return;
      return { path: fileCredentialBrokerBrowserStub };
    });
    build.onResolve({ filter: /oauthTokenStore(\.ts)?$/ }, (args) => {
      if (args.kind === "entry-point") return;
      if (args.path.includes("oauthTokenStore.browser.stub")) return;
      return { path: oauthTokenStoreBrowserStub };
    });
    build.onResolve({ filter: /scopedOAuthTokenStore(\.ts)?$/ }, (args) => {
      if (args.kind === "entry-point") return;
      if (args.path.includes("scopedOAuthTokenStore.browser.stub")) return;
      return { path: scopedOAuthTokenStoreBrowserStub };
    });
    // netease 加解密用 node:crypto：只有桌面端音乐功能需要，但 web 依赖图会经
    // desktop-runtime 走到它 —— 不重定向就整条 web bundle 构建失败
    // （2026-11-03 实测：Could not resolve "node:crypto"）。浏览器侧 stub 显式抛错。
    build.onResolve({ filter: /neteaseCrypto(\.ts)?$/ }, (args) => {
      if (args.kind === "entry-point") return;
      if (args.path.includes("neteaseCrypto.browser.stub")) return;
      return { path: neteaseCryptoBrowserStub };
    });
    // clipHeadAndTail 用 node:fs/path/os 落盘临时日志，不能进 web 构建；
    // 重定向到浏览器 stub（裁剪语义一致，仅去掉临时落盘）。
    build.onResolve({ filter: /core\/clipHeadAndTail$/ }, (args) => {
      if (args.kind === "entry-point") return;
      if (args.path.includes("clipHeadAndTail.browser.stub")) return;
      return { path: clipHeadAndTailBrowserStub };
    });
    // skillDiscovery 用 node:fs/path 扫描 SKILL.md，不能进 web 构建；
    // 重定向到浏览器 stub（所有导出为安全 no-op）。
    build.onResolve({ filter: /skillDiscovery(\.ts)?$/ }, (args) => {
      if (args.kind === "entry-point") return;
      if (args.path.includes("skillDiscovery.browser.stub")) return;
      return { path: skillDiscoveryBrowserStub };
    });
    // dockerRuntimeReadiness 的默认 sbx 探测 runner 懒加载 Node child_process；
    // server/handlers/agentRun 经 agent 工具注册表（listRuntimesTool）静态进入 web 图，
    // 浏览器无法探测、也不允许 Node 内建进入构建 → 重定向到 fail-closed stub
    // （纯逻辑与真实实现一致；探测入口如实 not-configured，绝不默认放行）。
    build.onResolve({ filter: /dockerRuntimeReadiness(\.ts)?$/ }, (args) => {
      if (args.kind === "entry-point") return;
      if (args.path.includes("dockerReadiness.stub")) return;
      return { path: dockerRuntimeReadinessBrowserStub };
    });
    // dockerWorkloadLifecycle 使用 bun:sqlite / node:crypto / node:path（并连带
    // dockerSandboxExecutionBackend / dockerQuotaStore 等 server-only 模块），
    // 经 listRuntimesTool 的「服务端鉴权兜底」动态 import 进入 web 构建解析图；
    // 浏览器不执行该鉴权路径，也不允许 Node/Bun 内建进入构建 → 重定向到
    // fail-closed stub（isBound 恒 false，绝不默认放行；与未配置绑定的服务端语义一致）。
    build.onResolve({ filter: /dockerWorkloadLifecycle(\.ts)?$/ }, (args) => {
      if (args.kind === "entry-point") return;
      if (args.path.includes("dockerLifecycle.stub")) return;
      return { path: dockerWorkloadLifecycleBrowserStub };
    });
  },
};
// `app/i18n/runtime` 的 web slim 边界：浏览器端全部 namespace 由
// /public/locales/*.json 提供（clientResources.ts 加载），runtime.ts 静态内联的
// ai/chat/space locale 在 web 入口静态闭包里是纯重复（约 310 KB）。重定向到
// runtime.web.ts（复用 app/i18n/client 的同一 i18n 单例，不新增初始化路径）。
// 只影响 web esbuild 构建；headless/CLI/RN/server 不读本配置，仍解析真实 runtime.ts。
const i18nRuntimeWebSlimPlugin = {
  name: "i18n-runtime-web-slim",
  setup(build) {
    build.onResolve({ filter: /^app\/i18n\/runtime(\.ts)?$/ }, () => ({
      path: join(configDir, "../../packages/app/i18n/runtime.web.ts"),
    }));
  },
};

const INPUT_ENTRY = "./packages/web/entry.tsx";
const ARTIFACT_RUNTIME_ENTRY = "./packages/web/artifactRuntime.tsx";
const ENABLE_WEB_SOURCEMAP = process.env.NOLO_WEB_SOURCEMAP === "1";
const ENABLE_WEB_MINIFY =
  process.env.NOLO_WEB_SKIP_MINIFY === "1" ? false : isProduction;
// StyleX 支持开关：默认开启，NOLO_WEB_STYLEX=0 可整体关闭（插件不注册、metafile 回到原策略）。
export const ENABLE_STYLEX = process.env.NOLO_WEB_STYLEX !== "0";
const ENABLE_WEB_METAFILE_BASE =
  process.env.NOLO_WEB_SKIP_METAFILE === "1"
    ? false
    : isProduction || process.env.NOLO_WEB_METAFILE === "1";
// StyleX 插件依赖 metafile 定位 esbuild 产出的 CSS asset（见 @stylexjs/unplugin README），
// 因此启用 StyleX 时 dev/prod 都强制 metafile: true
//（dev 以少量额外内存换取 StyleX CSS 能注入到正确的 CSS 产物）。
const ENABLE_WEB_METAFILE = ENABLE_STYLEX || ENABLE_WEB_METAFILE_BASE;

/**
 * 统一的构建标识：
 * - 生产：每次构建仍生成 buildId，用于 manifest 历史和资源清理
 * - 开发：固定为 "dev"，保证 SSR 可稳定指向 /public/assets/entry.js
 */
const buildId = isProduction ? Date.now().toString() : "dev";
export const timestamp = buildId;
/**
 * 输出目录名：
 * - 生产和开发都使用稳定目录 public/assets
 * - 文件名自身带内容 hash；发布后未变更文件继续命中浏览器缓存
 */
export { webAssetOutdir as outdir, webAssetPublicPath as publicPath };
const outdir = webAssetOutdir;
const publicPath = webAssetPublicPath;

// StyleX esbuild 插件（ENABLE_STYLEX 关闭时为 null，plugins 数组里会被过滤掉）。
// useCSSLayers: false，因为 unlayered 普通 CSS 会无条件压过 layer 内 StyleX 规则；
// unstable_moduleResolution: StyleX 运行时按 CommonJS 语义解析，与 esbuild bundle 行为对齐。
const stylexEsbuildPlugin = ENABLE_STYLEX
  ? stylexUnplugin.esbuild({
      useCSSLayers: false,
      importSources: ["@stylexjs/stylex"],
      unstable_moduleResolution: { type: "commonJS" },
      // 与 bun preload（stylexBunPlugin.ts）对齐：0.19 默认开启的
      // enableMediaQueryOrder（lastMediaQueryWinsTransform）在本仓所有
      // *Styles.ts 上报 Invalid media query syntax（文件语法经 node+babel
      // 同参数验证全部合法）。全仓样式同属性至多一个断点，
      // last/first-wins 无行为差异，显式关闭消除 esbuild/esDev 构建失败。
      enableMediaQueryOrder: false,
    })
  : null;

/**
 * StyleX CSS 重定向插件（必须注册在 stylexEsbuildPlugin 之后）。
 *
 * 背景：@stylexjs/unplugin 的 esbuild 适配在 onEnd 里把聚合出的 StyleX CSS
 * 追加到「metafile 里第一个 .css 输出」（或 index.css / style.css）。
 * 本仓库是 splitting 构建，metafile 里有上百个路由 chunk CSS，"第一个"
 * 恰好是某个懒加载路由 chunk —— 规则只在该路由被访问时才加载，
 * 而始终加载的 entry CSS 反而没有 StyleX 规则（2026-08-28 实测踩坑）。
 * 且其 cssInjectionTarget 选项在 esbuild 适配器里并未被使用（见 lib/esbuild.js）。
 *
 * 本插件在 stylex 插件的 onEnd 之后跑：
 * 1) 把同一份 CSS（__stylexCollectCss 幂等，多次调用结果一致）追加到 entry CSS
 *    （dev: public/assets/entry.css；prod: public/assets/entry-<hash>.css）；
 * 2) 从 stylex 插件误追加的 chunk 文件里把这段 CSS 摘掉，避免规则在两个文件重复。
 */
// 收集实例：@stylexjs/unplugin 的 esbuild 适配返回的插件对象只有 {name, setup}，
// __stylexCollectCss 在闭包里拿不到；而 lib/core.js 导出的 unpluginFactory 可以
// 再实例化一个同配置的「收集实例」——transform 的规则池存在 globalThis 共享 store，
// 两个实例的 __stylexCollectCss() 输出完全一致（幂等）。
// 注意：exports map 未导出 ./lib/*，需经包主入口定位 lib/ 目录再 require core.js。
let stylexCollectInstance = null;
if (ENABLE_STYLEX) {
  try {
    const corePath = join(
      dirname(require.resolve("@stylexjs/unplugin")),
      "core.js",
    );
    const { unpluginFactory } = require(corePath);
    stylexCollectInstance = unpluginFactory(
      {
        useCSSLayers: false,
        importSources: ["@stylexjs/stylex"],
        unstable_moduleResolution: { type: "commonJS" },
        enableMediaQueryOrder: false,
      },
      { framework: "esbuild" },
    );
  } catch (error) {
    console.warn("[stylex] 创建收集实例失败，CSS 重定向将不可用:", error);
  }
}

const stylexEsbuildCssRedirectPlugin = {
  name: "stylex-css-redirect-to-entry",
  setup(build) {
    build.onEnd((result) => {
      try {
        const css = stylexCollectInstance?.__stylexCollectCss?.();
        if (!css) return;
        const meta = result?.metafile;
        if (!meta?.outputs) return;
        const cssOutputs = Object.keys(meta.outputs).filter((f) =>
          f.endsWith(".css"),
        );
        if (cssOutputs.length === 0) return;
        // 与 @stylexjs/unplugin lib/esbuild.js 的 onEnd 选择逻辑保持一致
        const misTarget =
          cssOutputs.find((f) => /(^|\/)index\.css$/.test(f)) ||
          cssOutputs.find((f) => /(^|\/)style\.css$/.test(f)) ||
          cssOutputs[0];
        // entry CSS：dev 固定名 entry.css；prod 带 hash entry-<hash>.css
        const entryCss = cssOutputs.find((f) =>
          /(^|\/)entry(-[A-Za-z0-9_-]+)?\.css$/.test(f),
        );
        if (!entryCss) return;
        const toAbs = (p) => (isAbsolute(p) ? p : join(process.cwd(), p));
        // 1) 追加到 entry CSS（已包含则跳过，避免重复构建时重复追加）
        const entryPath = toAbs(entryCss);
        const entryContent = readFileSync(entryPath, "utf8");
        if (!entryContent.includes(css)) {
          writeFileSync(
            entryPath,
            entryContent ? `${entryContent}\n${css}` : css,
            "utf8",
          );
        }
        // 2) 从误追加的 chunk 文件里摘掉（目标就是 entry CSS 本身时跳过）
        if (misTarget !== entryCss) {
          const misPath = toAbs(misTarget);
          const misContent = readFileSync(misPath, "utf8");
          if (misContent.includes(css)) {
            const stripped = misContent
              .replace(css, "")
              .replace(/\n+$/, "\n");
            writeFileSync(misPath, stripped, "utf8");
          }
        }
      } catch (error) {
        console.warn("[stylex-css-redirect] onEnd 重定向失败:", error);
      }
    });
  },
};

/**
 * 公共（环境无关）的基础配置
 */
/**
 * 与打包引擎无关的解析策略（浏览器 fail-closed 重定向 + i18n web slim +
 * desktop edition 闸门）。esbuild 直接用它们；Bun 打包器（NOLO_WEB_BUILDER=bun）
 * 复用同一批插件实例，避免把 stub 表复制第二份。
 */
export const webResolverPlugins = [
  agentRuntimeBrowserCompatPlugin,
  i18nRuntimeWebSlimPlugin,
  // Desktop edition fail-closed gate（仅 NOLO_WEB_EDITION=desktop 时注入）。
  ...(desktopEditionFailClosedPlugin ? [desktopEditionFailClosedPlugin] : []),
];

/** StyleX 规则收集实例（esbuild CSS 重定向与 Bun 打包器共用同一份规则池）。 */
export const getStylexCollectInstance = () => stylexCollectInstance;

const baseConfig = {
  entryPoints: [INPUT_ENTRY, ARTIFACT_RUNTIME_ENTRY],
  outdir,
  publicPath,

  // 始终启用打包 / 代码分割 / tree-shaking
  bundle: true,
  splitting: true,
  /** @type {import("esbuild").BuildOptions["format"]} */
  format: "esm",
  /** @type {import("esbuild").BuildOptions["platform"]} */
  platform: "browser",
  target: ["es2020"],
  treeShaking: true,
  metafile: ENABLE_WEB_METAFILE,
  /** @type {import("esbuild").BuildOptions["legalComments"]} */
  legalComments: "none",

  define: {
    // web 产物显示的 CLI 版本：构建期从 packages/cli/package.json 读，注入成字面量。
    // 目的是让「网页上的版本号」不再是一份需要人工同步的硬编码常量——
    // 版本号的真值只有一处（package.json / tag），web 只是消费方。
    __NOLO_CLI_VERSION__: JSON.stringify(
      (() => {
        try {
          return require("../../packages/cli/package.json").version;
        } catch (error) {
          // fail-closed：这个文件是 monorepo 内的确定性依赖，读不到说明工程目录
          // 已经损坏。此时绝不能静默产出 "0.0.0" 让脏产物逃逸到线上（官网会显示
          // v0.0.0），宁可让构建当场变红。
          throw new Error(
            `[esbuild] 无法读取 packages/cli/package.json 的 version，拒绝构建出错误的 web 版本号: ${String(error)}`
          );
        }
      })()
    ),
    "process.env.PLATFORM": JSON.stringify("web"),
    "process.env.NODE_ENV": JSON.stringify(
      isProduction ? "production" : "development"
    ),
    "process.env.GOOGLE_MAPS_API_KEY": JSON.stringify(
      process.env.GOOGLE_MAPS_API_KEY || ""
    ),
    "process.env.MAPS_API_KEY": JSON.stringify(process.env.MAPS_API_KEY || ""),
  },

  /** @type {Record<string, import("esbuild").Loader>} */
  loader: {
    ".js": "jsx",
    ".webp": "file",
    ".jpg": "file",
    ".png": "file",
    ".svg": "text", // SVG 当作字符串，交给 React 组件或 innerHTML 处理
  },

  resolveExtensions: [".tsx", ".ts", ".jsx", ".js"],
  conditions: resolveWebEditionConditions(webEdition),

  // chunk 始终带 hash，方便强缓存
  chunkNames: "chunks/[name]-[hash]",

  // Web 构建中排除 RN 生态的一些依赖
  external: ["react-native*", "/public/*"],

  plugins: [
    ...webResolverPlugins,
    // StyleX（@stylexjs/unplugin 的 esbuild 适配器）：
    // - 构建期用 Babel 编译 stylex.create / stylex.props（仅对 import 了 stylex 源的文件生效）；
    // - 构建结束后把聚合出的 StyleX CSS 追加到 metafile 定位的 CSS 产物（即 entry CSS）。
    // 详见 node_modules/@stylexjs/unplugin/README.md 的 esbuild 一节。
    ...(stylexEsbuildPlugin
      ? [stylexEsbuildPlugin, stylexEsbuildCssRedirectPlugin]
      : []),
  ],
};

/**
 * 环境相关的差异：集中放在这里，便于维护
 */
const envSpecificConfig = isProduction
  ? {
      // 生产：压缩、无 sourcemap（或按需调整），记录 metafile
      minify: ENABLE_WEB_MINIFY,
      sourcemap: false,
      entryNames: "[name]-[hash]",
      assetNames: "assets/[name]-[hash]",
    }
  : {
      minify: false,
      sourcemap: ENABLE_WEB_SOURCEMAP,
      sourcesContent: ENABLE_WEB_SOURCEMAP,
      entryNames: "[name]",
      // ✅ 关键：dev 也让静态资源带 hash，这样可放心强缓存
      assetNames: "assets/[name]-[hash]",
    };

/**
 * 最终导出的 ESBuild 配置
 */
export const config = {
  ...baseConfig,
  ...envSpecificConfig,
};
