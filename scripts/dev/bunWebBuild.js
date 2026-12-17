// scripts/dev/bunWebBuild.js
// 可选的 Bun 打生产 web 包（NOLO_WEB_BUILDER=bun，见 webBuilderKind.js 的开放范围）。
//
// 边界：
// - 只替换「打 bundle」这一步；发布（latest-assets.json / meta.json / 预压缩 /
//   历史产物清理 / 主题 bootstrap / PDF worker）完全复用 esBuild.runMetaBuild。
// - 模块解析策略复用 esbuild 配置里的同一批 resolver 插件（不是复制一份 stub 表），
//   因此浏览器 fail-closed 重定向（node:fs / node:crypto 等）与 edition 条件不变。
// - StyleX 语义复用 existing 收集实例（与 esbuild 同一份 CSS 规则池）：先做一次
//   只收集规则的预编译，再把聚合 CSS 作为真实 CSS 输入注入 entry 的 bundle，
//   由 Bun 自己算内容 hash —— 不在写盘后追加，避免「文件名 hash 与真实字节不符」。
// - 写盘也由本模块接管（bunWebOutputWriter.js）：Bun 只负责打包，产物留在内存，
//   再按 bunCssProjection.js 的判定逐文件写。这样「不写「证明没被运行期引用的分块
//   CSS」」是从未发生的写，而不是写后删除；旧资产保留策略（keepRecentAssetBuilds
//   的窗口 / manifest / 预压缩）与磁盘上既有文件都不受影响。
//   投影必须逐项正面证明（入口 CSS 输入的子集、无 import 边、无产物文本引用、
//   有 cssBundle 归属、不在显式保留清单里），任何一处不成立就保留写盘（fail closed）。
//   NOLO_BUN_CSS_PROJECTION=0 可整体退回「全部写盘」的老行为。
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { CLOUD_BUN_EXCLUDED_ROUTE_CSS_SOURCES } from "./routeStyles.js";

import { config, ENABLE_STYLEX, getStylexCollectInstance, webEdition } from "./esbuild.config";
import { webResolverPlugins } from "./esbuild.config";
import {
  assertBunWebBuildContract,
  findBunEntryOutputKeys,
  normalizeBunMetafile,
} from "./bunMetafile";
import {
  assertArtifactManifestMatch,
  collectNativeAssets,
  listOutputTargets,
  scanOutputTexts,
  writeOutputs,
} from "./bunWebOutputWriter";
import {
  createLiteralCssReferenceMatcher,
  cssOutputBasenames,
  planCssProjection,
  withoutProjectedOutputs,
} from "./bunCssProjection";

const STYLEX_VIRTUAL_MODULE = "nolo:stylex-css";
const STYLEX_VIRTUAL_NAMESPACE = "nolo-stylex-css";
const JS_LIKE_RE = /\.[cm]?[jt]sx?$/;

// cloud bun 生产包把 settings.css 从 entry CSS 里排除。
//
// 为什么只在这一处：settings.css 只在 /settings 路由用得到，却随 entry CSS 落到
// 每个页面。cloud 构建改走已有的 route-style 通道
// （scripts/dev/routeStyles.js 生成的 public/route-styles/settings.css +
// packages/server/render.tsx 的 syncStylesheets + useSettingsStylesheet 的 head 注入），
// 由 scripts/dev/esBuild.js 写入 latest-assets.json 的 settingsCssMode=route 声明。
//
// 边界：源清单仍是 packages/web/entryStyles.ts 一份（不新增第二份清单）；
// esbuild / desktop 构建不注册本插件，settings.css 继续静态进 entry CSS（桌面端
// 不能依赖 route-style link，见 ca7a41ce4 的 404/FOUC 修复）。
const SETTINGS_CSS_SPECIFIER_RE = /(?:^|\/)app\/settings\/web\/settings\.css$/;
const SETTINGS_CSS_RESOLVED_RE = /\/settings\/web\/settings\.css$/;
const EMPTY_CSS_NAMESPACE = "nolo-settings-route-css";
const EMPTY_CSS_PATH = "nolo:settings-route-css";

const createSettingsRouteCssPlugin = () => ({
  name: "nolo-settings-route-css",
  setup(build) {
    const emptyCss = () => ({
      path: EMPTY_CSS_PATH,
      namespace: EMPTY_CSS_NAMESPACE,
    });
    // 别名 specifier 与已被其它 resolver 改写过的绝对路径都要命中，
    // 否则插件顺序一变就会悄悄把 settings.css 带回 entry CSS。
    build.onResolve({ filter: SETTINGS_CSS_SPECIFIER_RE }, emptyCss);
    build.onResolve({ filter: SETTINGS_CSS_RESOLVED_RE }, emptyCss);
    build.onLoad({ filter: /.*/, namespace: EMPTY_CSS_NAMESPACE }, () => ({
      contents: "/* settings.css 由 /public/route-styles/settings.css 下发 */",
      loader: "css",
    }));
  },
});

const ROUTE_CSS_EXCLUSION_NAMESPACE = "nolo-route-css";
const toPosixPath = (value) => String(value ?? "").replace(/\\/g, "/");

/**
 * 泛化的 cloud bun 路由级 CSS 排除插件：唯一真值来自
 * scripts/dev/routeStyles.js 的 CLOUD_BUN_EXCLUDED_ROUTE_CSS_SOURCES。
 *
 * - 只在非 desktop edition 的 cloud bun 生产构建注册（esbuild / desktop 保持静态打进 entry CSS）；
 * - 同时匹配包别名（如 `render/table.css`）、相对导入（如 `./PluginExplore.css`）
 *   与绝对路径，按完整仓库相对路径精确命中，避免同名 CSS 误伤。
 */
export const createRouteCssExclusionPlugin = ({
  entries = CLOUD_BUN_EXCLUDED_ROUTE_CSS_SOURCES,
  cwd = process.cwd(),
} = {}) => {
  const cwdPosix = toPosixPath(resolve(cwd)).replace(/\/+$/, "");
  const bySourcePath = new Map();
  const byAliasSpecifier = new Map();

  for (const { sourcePath, outputName } of entries) {
    const normalized = toPosixPath(sourcePath).replace(/^\.\//, "");
    bySourcePath.set(normalized, { sourcePath: normalized, outputName });
    if (normalized.startsWith("packages/")) {
      byAliasSpecifier.set(normalized.slice("packages/".length), {
        sourcePath: normalized,
        outputName,
      });
    }
  }

  const matchRouteCss = (specifier, importer) => {
    const raw = toPosixPath(specifier);
    if (!raw.endsWith(".css")) return null;

    const direct = byAliasSpecifier.get(raw) ?? bySourcePath.get(raw.replace(/^\.\//, ""));
    if (direct) return direct;

    if (raw.startsWith(".") && importer) {
      const resolvedAbs = toPosixPath(resolve(dirname(importer), raw));
      if (resolvedAbs.startsWith(`${cwdPosix}/`)) {
        const hit = bySourcePath.get(resolvedAbs.slice(cwdPosix.length + 1));
        if (hit) return hit;
      }
      for (const [sourcePath, entry] of bySourcePath) {
        if (resolvedAbs.endsWith(`/${sourcePath}`)) return entry;
      }
      return null;
    }

    if (raw.startsWith("/")) {
      if (raw.startsWith(`${cwdPosix}/`)) {
        const hit = bySourcePath.get(raw.slice(cwdPosix.length + 1));
        if (hit) return hit;
      }
      for (const [sourcePath, entry] of bySourcePath) {
        if (raw.endsWith(`/${sourcePath}`)) return entry;
      }
    }

    return null;
  };

  return {
    name: "nolo-route-css-exclusion",
    setup(build) {
      build.onResolve({ filter: /\.css$/ }, (args) => {
        const matched = matchRouteCss(args.path, args.importer);
        if (!matched) return undefined;
        return {
          path: `nolo:route-css/${matched.outputName}/${matched.sourcePath}`,
          namespace: ROUTE_CSS_EXCLUSION_NAMESPACE,
        };
      });
      build.onLoad({ filter: /.*/, namespace: ROUTE_CSS_EXCLUSION_NAMESPACE }, (args) => {
        const rest = args.path.replace(/^nolo:route-css\//, "");
        const slashIdx = rest.indexOf("/");
        const outputName = slashIdx > 0 ? rest.slice(0, slashIdx) : rest;
        const sourcePath = slashIdx > 0 ? rest.slice(slashIdx + 1) : rest;
        return {
          contents: `/* ${sourcePath} 由 /public/route-styles/${outputName} 下发 */`,
          loader: "css",
        };
      });
    },
  };
};

/**
 * Bun 生产 web 包的入口：拆分壳（样式 + 一次动态启动）。
 *
 * 这是**仅 Bun** 的入口替换：esbuild / desktop 仍用 esbuild.config 的默认入口
 * packages/web/entry.tsx（静态启动，行为不变）。两侧共用样式清单
 * packages/web/entryStyles.ts，守卫见 scripts/dev/bunWebEntrySeam.test.ts。
 *
 * 文件必须叫 entry.tsx：产物名 entry-<hash>.js/.css 是既有真值（服务端 immutable
 * 正则 + perf 探针只认这两个名字）。
 */
export const BUN_WEB_ENTRY_SOURCE = "packages/web/bun/entry.tsx";

const requireFromWebBuilder = createRequire(import.meta.url);

// Bun 的解析器不消费 package.json 的 legacy "browser" 字段（esbuild 消费），于是 pino /
// level 会解析到 node 入口（require('worker_threads') / require('module')），在
// target=browser 下直接构建失败。这里只把这两个包指回它们**自己声明的** browser 入口
// （pino: ./browser.js；level: browser.js），不引入 polyfill，也不改写其它模块的解析。
const BROWSER_FIELD_ENTRYPOINTS = Object.freeze({
  pino: "pino/browser.js",
  level: "level/browser.js",
});

const createBrowserFieldEntryPlugin = () => ({
  name: "nolo-browser-field-entry",
  setup(build) {
    build.onResolve({ filter: /^(?:pino|level)$/ }, (args) => ({
      path: requireFromWebBuilder.resolve(BROWSER_FIELD_ENTRYPOINTS[args.path]),
    }));
  },
});

/** 把 esbuild 插件（onResolve 规则）适配成 Bun 插件的解析链。 */
const createResolverPlugin = (plugins) => {
  const rules = [];
  for (const plugin of plugins) {
    plugin.setup({
      onResolve: ({ filter }, callback) => {
        rules.push({ filter, callback });
      },
      // esbuild 侧的 onLoad/onEnd 只用于 esbuild 产物处理；Bun 不需要。
      onLoad: () => undefined,
      onEnd: () => undefined,
      onStart: () => undefined,
      initialOptions: {},
    });
  }
  return {
    name: "nolo-web-resolver-chain",
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        for (const { filter, callback } of rules) {
          if (!filter.test(args.path)) continue;
          const result = callback({
            path: args.path,
            importer: args.importer ?? "",
            kind: args.kind,
          });
          if (result?.path) return { path: result.path };
          if (result?.external) return { path: args.path, external: true };
        }
        return undefined;
      });
    },
  };
};

const formatBunLogs = (logs) =>
  (logs ?? [])
    .map((log) => {
      const position = log?.position
        ? `${log.position.file}:${log.position.line}:${log.position.column}`
        : "";
      return `[${log?.level ?? "error"}] ${log?.message ?? ""}${position ? ` (${position})` : ""}`;
    })
    .join("\n");

const throwBuildFailure = (result, stage) => {
  throw new Error(
    `[bun-web-build] ${stage}失败（success=false）：\n${formatBunLogs(result?.logs) || "(Bun 未返回日志)"}`
  );
};

/**
 * StyleX 的编译通道：用仓库既有的 unplugin 收集实例做 transform（规则池与
 * esbuild 链路共享），并按路径缓存结果，避免第二遍重复跑 Babel。
 *
 * entryOverride 把已聚合的 StyleX CSS 作为真实 CSS import 注入 entry，必须在
 * 「是否使用 StyleX」判断之前生效：entry 自身通常不 import @stylexjs/stylex，
 * 先提前返回会把注入静默丢掉（构建成功但样式缺失）。
 */
const loaderFor = (path) => {
  const ext = path.slice(path.lastIndexOf("."));
  return config.loader[ext] ?? ext.replace(/^\./, "");
};

const createStylexTransformPlugin = ({ instance, cache, entryOverride }) => ({
  name: "nolo-stylex-transform",
  setup(build) {
    build.onLoad({ filter: JS_LIKE_RE }, async (args) => {
      if (args.path.includes("/node_modules/")) return undefined;
      const override = entryOverride?.(args.path) ?? null;
      const loader = loaderFor(args.path);
      const withOverride = (contents) =>
        override ? { contents: `${contents}\n${override}\n`, loader } : null;

      const cached = cache.get(args.path);
      if (cached !== undefined) return withOverride(cached) ?? { contents: cached, loader };

      const source = await readFile(args.path, "utf8");
      if (!source.includes("@stylexjs/stylex")) return withOverride(source) ?? undefined;

      const transformed = await instance.transform(source, args.path);
      if (!transformed?.code) return withOverride(source) ?? undefined;
      cache.set(args.path, transformed.code);
      return withOverride(transformed.code) ?? { contents: transformed.code, loader };
    });
  },
});

const createVirtualCssPlugin = (css) => ({
  name: "nolo-stylex-css",
  setup(build) {
    build.onResolve({ filter: /^nolo:stylex-css$/ }, () => ({
      path: STYLEX_VIRTUAL_MODULE,
      namespace: STYLEX_VIRTUAL_NAMESPACE,
    }));
    build.onLoad(
      { filter: /.*/, namespace: STYLEX_VIRTUAL_NAMESPACE },
      () => ({ contents: css, loader: "css" })
    );
  },
});

const bunBuildOptions = ({ baseOptions, outdir }) => ({
  entrypoints: baseOptions.entryPoints,
  outdir,
  publicPath: baseOptions.publicPath,
  target: "browser",
  format: "esm",
  splitting: baseOptions.splitting,
  minify: baseOptions.minify,
  sourcemap: "none",
  metafile: true,
  conditions: baseOptions.conditions,
  define: baseOptions.define,
  external: baseOptions.external,
  loader: baseOptions.loader,
  naming: {
    entry: `${baseOptions.entryNames}.[ext]`,
    chunk: `${baseOptions.chunkNames}.[ext]`,
    asset: `${baseOptions.assetNames}.[ext]`,
  },
});

/**
 * 「打包期 CSS 投影」开关：默认开（见 bunCssProjection.js 的判定语义）。
 * 显式关掉（NOLO_BUN_CSS_PROJECTION=0/off/false）就回到「全部产物都写盘」的老行为，
 * 是出问题时的最小回退面，不需要改代码、也不需要删任何文件。
 */
export const isCssProjectionEnabled = ({ env = process.env } = {}) =>
  !["0", "false", "off"].includes((env.NOLO_BUN_CSS_PROJECTION ?? "").trim().toLowerCase());

/**
 * 仅做内存打包并返回 metafile（不落盘、不跑 StyleX CSS 注入），供 verifyWebBundleGuard
 * 验证真实 web 入口在 target="browser" 下可成功解析且不含 node: 内建导入。
 */
export const buildWebBundleMetafileInMemory = async () => {
  const options = bunBuildOptions({ baseOptions: config, outdir: undefined });
  delete options.outdir;
  options.minify = false;
  options.treeShaking = true;
  const built = await Bun.build({
    ...options,
    plugins: [
      createBrowserFieldEntryPlugin(),
      createResolverPlugin(webResolverPlugins),
    ],
  });
  if (!built.success) throwBuildFailure(built, "内存 web bundle 检查");
  return built.metafile;
};

/**
 * 用 Bun 打生产 web 包，返回与 esbuild 同形的 `{ metafile }`。
 *
 * @param {{ cwd?: string }} [options]
 * @returns {Promise<{ metafile: { inputs: Record<string, unknown>, outputs: Record<string, any> }, entrySource: string }>}
 */
export const buildWebBundleWithBun = async ({ cwd = process.cwd() } = {}) => {
  const webEntrySource = BUN_WEB_ENTRY_SOURCE;
  const artifactRuntimeEntrySource = config.entryPoints[1].replace(/^\.\//, "");
  const entryAbs = resolve(cwd, webEntrySource);
  // 除第一入口外，其余选项与 esbuild 链路同源（resolver / 条件 / 命名 / splitting）。
  const baseOptions = {
    ...config,
    entryPoints: [`./${webEntrySource}`, config.entryPoints[1]],
  };
  const resolverPlugin = createResolverPlugin(webResolverPlugins);
  const transformCache = new Map();

  const stylexInstance = ENABLE_STYLEX ? getStylexCollectInstance() : null;
  let stylexCss = "";
  if (ENABLE_STYLEX && !stylexInstance) {
    throw new Error(
      "[bun-web-build] StyleX 启用但收集实例不可用；拒绝打出没有 StyleX 规则的生产样式（fail closed）"
    );
  }

  const plugins = [
    ...(webEdition === "desktop" ? [] : [createSettingsRouteCssPlugin()]),
    ...(webEdition === "desktop" ? [] : [createRouteCssExclusionPlugin({ cwd })]),
    createBrowserFieldEntryPlugin(),
    resolverPlugin,
  ];
  if (stylexInstance) {
    // 阶段 1：完整图遍历，只为收集 StyleX 规则。不落盘：不给 outdir 且
    // metafile:false 时 Bun 把产物留在内存里，因此既不产生临时目录，也不需要
    // 事后递归删除（phase 1 不再有任何打包期文件系统写入）。
    const collectOptions = bunBuildOptions({ baseOptions, outdir: config.outdir });
    delete collectOptions.outdir;
    collectOptions.metafile = false;
    const collected = await Bun.build({
      ...collectOptions,
      plugins: [
        createStylexTransformPlugin({ instance: stylexInstance, cache: transformCache }),
        createBrowserFieldEntryPlugin(),
        resolverPlugin,
      ],
    });
    if (!collected.success) throwBuildFailure(collected, "StyleX 规则收集");
    stylexCss = stylexInstance.__stylexCollectCss?.() ?? "";
    if (stylexCss.trim() === "") {
      throw new Error(
        "[bun-web-build] StyleX 聚合 CSS 为空；拒绝打出无样式的产物（fail closed）"
      );
    }
    // 阶段 2：把聚合 CSS 作为真实 CSS 输入注入 entry（排在 entry 自身 CSS 之后，
    // 与 esbuild 链路「StyleX 追加在 entry CSS 尾部」的层叠顺序一致）。
    plugins.push(
      createStylexTransformPlugin({
        instance: stylexInstance,
        cache: transformCache,
        entryOverride: (path) =>
          path === entryAbs ? `import "${STYLEX_VIRTUAL_MODULE}";` : null,
      }),
      createVirtualCssPlugin(stylexCss)
    );
  }

  // 投影开关在**动手之前**决定：关掉就走原生 outdir 写入（Bun 自己落盘），
  // 不进内存写盘端口、不额外分配整包副本、也不受新写盘路径的失败模式影响。
  const projectionEnabled = isCssProjectionEnabled();
  const buildOptions = bunBuildOptions({ baseOptions, outdir: config.outdir });

  if (!projectionEnabled) {
    const native = await Bun.build({ ...buildOptions, plugins });
    if (!native.success) throwBuildFailure(native, "Bun 打包");
    const metafile = normalizeBunMetafile(native.metafile, {
      cwd,
      outdir: config.outdir,
      assets: collectNativeAssets({ outputs: native.outputs ?? [], cwd, outdir: config.outdir }),
    });
    const entries = assertBunWebBuildContract(metafile, {
      cwd,
      outdir: config.outdir,
      webEntrySource,
      artifactRuntimeEntrySource,
    });
    console.log(
      `[bun-web-build] entry=${entries.entryJs} css=${entries.entryCss} artifactRuntime=${entries.artifactRuntimeJs} stylexCssBytes=${Buffer.byteLength(stylexCss)} cssProjection=disabled（原生 outdir 写入）`
    );
    return { metafile, entrySource: webEntrySource };
  }

  // 投影模式：outdir **不交给 Bun**。给 outdir 就等于「全部产物直接落盘」，而 Bun.build
  // 没有 write:false；那样「少写某些 CSS」只能事后删，本仓库不允许（会动到既有文件，
  // 且删除不是不写的替代品）。产物先留在内存，写盘由写盘端口按投影结果执行。
  delete buildOptions.outdir;
  const result = await Bun.build({ ...buildOptions, plugins });
  if (!result.success) throwBuildFailure(result, "Bun 打包");

  // 归一化、清单对账与投影只读内存里的产物，不碰磁盘。
  const normalized = normalizeBunMetafile(result.metafile, {
    cwd,
    outdir: config.outdir,
    assets: [],
  });
  const outdirAbs = resolve(cwd, config.outdir);
  const targets = listOutputTargets({ outputs: result.outputs ?? [], cwd, outdirAbs });
  // 本次产物集合 ↔ metafile 记录必须一一对应（防止历史同尺寸文件顶替 / 写进保留清单之外）。
  const manifestMatch = assertArtifactManifestMatch({
    fileKeys: targets.map((target) => target.key),
    metafileKeys: Object.keys(normalized.outputs),
  });

  const { entryJs, artifactRuntimeJs } = findBunEntryOutputKeys(normalized, {
    webEntrySource,
    artifactRuntimeEntrySource,
  });
  const entryCssKey = entryJs ? normalized.outputs[entryJs]?.cssBundle : undefined;
  const preserveCssKeys = [
    entryCssKey,
    artifactRuntimeJs ? normalized.outputs[artifactRuntimeJs]?.cssBundle : undefined,
  ].filter((key) => typeof key === "string" && key !== "");

  // 运行期引用证据：产物文本里出现过候选 CSS 名就保留（正面证明「没人按名引用」才跳过）。
  // 逐产物扫描，扫完即释放文本，不保留整包副本。
  const matcher = createLiteralCssReferenceMatcher(cssOutputBasenames(normalized.outputs));
  await scanOutputTexts({ targets, matcher });

  const projection = planCssProjection({
    outputs: normalized.outputs,
    entryCssKey: entryCssKey ?? null,
    preserveCssKeys,
    runtimeReferencedCssBasenames: matcher.hits(),
    enabled: projectionEnabled,
  });
  if (entryCssKey && projection.skipped.has(entryCssKey)) {
    throw new Error(`[bun-web-build] 不变量被破坏：入口 CSS 进入了跳过集 (${entryCssKey})`);
  }

  const written = await writeOutputs({
    targets,
    outdirAbs,
    skipKeys: projection.skipped,
    allowOverwrite: process.env.NODE_ENV !== "production",
    expectedBytes: Object.fromEntries(
      Object.entries(normalized.outputs).map(([key, output]) => [key, Number(output?.bytes) || 0])
    ),
  });
  if (written.skipped.length !== projection.skipped.size) {
    throw new Error(
      `[bun-web-build] 投影与写盘结果不一致：跳过集 ${projection.skipped.size}，实际跳过 ${written.skipped.length}`
    );
  }

  const metafile = withoutProjectedOutputs(
    normalizeBunMetafile(result.metafile, {
      cwd,
      outdir: config.outdir,
      assets: written.assets,
    }),
    projection.skipped
  );
  const entries = assertBunWebBuildContract(metafile, {
    cwd,
    outdir: config.outdir,
    webEntrySource,
    artifactRuntimeEntrySource,
  });
  const cssOutputCount = Object.keys(normalized.outputs).filter((key) => key.endsWith(".css")).length;
  console.log(
    `[bun-web-build] entry=${entries.entryJs} css=${entries.entryCss} artifactRuntime=${entries.artifactRuntimeJs} stylexCssBytes=${Buffer.byteLength(stylexCss)} cssProjection=skipped ${projection.skipped.size}/${cssOutputCount} (${projection.skippedBytes} B not written) written=${written.written.length} retained=${written.retained.length} manifest=${manifestMatch.fileCount}/${manifestMatch.metafileCount}`
  );
  return { metafile, entrySource: webEntrySource };
};
