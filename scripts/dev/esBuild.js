// scripts/dev/esBuild.js
// 作用：使用 esbuild 打包前端资源，并生成：
// - public/meta.json：生产构建时输出完整 metafile（开发环境默认关闭以降低内存）
// - public/latest-assets.json：给服务端 SSR 使用的入口 JS/CSS 信息

import { write } from "bun";
import { writeThemeBootstrapAsset } from "./themeBootstrapAsset.js";
import { brotliCompress, constants, gzip } from "node:zlib";
import { copyFile, mkdir, readdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { availableParallelism, cpus } from "node:os";
import { dirname } from "node:path";
import { promisify } from "node:util";
import { config, timestamp, publicPath, webEdition, outdir } from "./esbuild.config";
import { resolveWebBuilderKind } from "./webBuilderKind.js";
import { shouldPrecompressWebAssets } from "./webBuildPolicy";
import { publishDevWebBuildSignal } from "./devAssetManifest.js";
import { copyRouteStyles } from "./routeStyles.js";
import {
  collectStaticImportClosure,
  resolvePreloadBudget,
  toPublicUrl,
} from "./staticImportClosure.js";
import { writeClientLocaleFiles } from "./clientLocaleFiles.js";

const require = createRequire(import.meta.url);

const gzipAsync = promisify(gzip);
const brotliCompressAsync = promisify(brotliCompress);

/**
 * brotli 压缩档位。默认 9。
 *
 * 想回到最高压缩比：NOLO_WEB_BROTLI_QUALITY=11。
 */
export function resolveBrotliQuality(env = process.env) {
  const raw = env.NOLO_WEB_BROTLI_QUALITY?.trim();
  const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 11 ? parsed : 9;
}

/**
 * 预压缩并发上限：避免把数百个 brotli/gzip 任务一次性塞进 libuv 线程池，
 * 与并行的 SSR 构建 / typecheck:ci 争抢 CPU。
 * 默认 2..4（按可用核数封顶 4），可用 NOLO_WEB_PRECOMPRESS_CONCURRENCY 覆盖（1..16）。
 */
export function resolvePrecompressConcurrency(env = process.env) {
  const raw = env.NOLO_WEB_PRECOMPRESS_CONCURRENCY?.trim();
  const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 16) {
    return parsed;
  }
  const detected =
    typeof availableParallelism === "function"
      ? availableParallelism()
      : cpus().length || 2;
  return Math.max(2, Math.min(4, detected));
}
const ASSET_BUILD_MANIFEST_DIR = "public/.asset-builds";
const ASSET_OUTPUT_DIR = outdir;
const PDF_WORKER_SOURCE = (() => {
  try {
    return require.resolve("pdfjs-dist/build/pdf.worker.mjs");
  } catch {
    return "node_modules/pdfjs-dist/build/pdf.worker.mjs";
  }
})();
const PDF_WORKER_OUTPUT = "public/assets/pdf.worker.mjs";
const COMPRESS_MIN_BYTES = 1024;
const COMPRESSIBLE_OUTPUT_RE = /\.(?:js|css|json|svg)$/i;

// SSR modulepreload 预算（2026-11-19 线上实测）：无限制展开 entry 静态闭包会把 88–91 个
// chunk 全部写进 <head> 的 modulepreload，首屏 800ms 内发起 95 个请求 / 605KB，FCP 2.7s
// 而 TTFB 只有 0.7s。解析逻辑与默认值在 staticImportClosure.js（单一真值，可单测）。
// StyleX 启用后 dev/prod 都会生成 metafile（供插件定位 CSS asset），
// 但 meta.json 落盘不应随之下放：dev 无消费方且文件多 MB，还会覆盖生产 meta.json，
// 因此 dev 恒跳过写盘（保持 StyleX 引入前的行为）。
const skipMetaJson = process.env.NOLO_WEB_SKIP_META === "1" || timestamp === "dev";

// -----------------------------
// 通用工具
// -----------------------------

/**
 * 计时执行一个异步任务，并输出耗时日志
 */
const measureTime = async (label, action) => {
  const start = performance.now();
  const result = await action();
  const end = performance.now();
  console.log(`${label} 耗时 ${(end - start).toFixed(2)} 毫秒`);
  return result;
};

/**
 * 从 esbuild metafile 中提取入口 JS/CSS 文件
 * 要求输出文件名中包含 entry，例如：
 * - public/assets/entry-xxx.js
 * - public/assets/entry-xxx.css
 */

const defaultRouteEntryPoint = "packages/app/web/routes.tsx";

// Keep the BFS prefix, dropping empty stubs before trimming any real chunks.
export const reserveRoutePreload = (
  outputs, entryPreloads, routePath, { maxFiles, maxBytes }, preserveEntryBytes = false
) => {
  const [entry, ...staticPreloads] = entryPreloads;
  if (!entry) return null;
  const route = toPublicUrl(routePath);
  const size = (href) => outputs[href.slice(1)]?.bytes ?? 0;
  const routeBytes = size(route);
  const entryBytes = size(entry);
  if (maxFiles < 2 || routeBytes <= 0 || entryBytes + routeBytes > maxBytes) return null;

  const candidates = staticPreloads.filter((href) => href !== route && size(href) > 0);
  let bytes = candidates.reduce((sum, href) => sum + size(href), entryBytes + routeBytes);
  // The public homepage must not grow its preload payload to fit its larger route.
  const budget = preserveEntryBytes
    ? Math.min(maxBytes, Math.max(entryBytes + routeBytes,
        entryPreloads.reduce((sum, href) => sum + size(href), 0)))
    : maxBytes;
  while (bytes > budget || candidates.length + 2 > maxFiles) {
    bytes -= size(candidates.pop());
  }
  return [entry, route, ...candidates];
};

// entry 产物识别：优先按 entryPoint 源路径（esbuild 与 Bun 都会记录），命名启发式只作回落。
// Bun 的分块命名与 esbuild 不同（chunk 可能叫 chunks/entry-*），只按文件名匹配会把
// chunk 误认成 entry —— 因此精确识别不依赖文件名。
const WEB_ENTRY_SOURCE = config.entryPoints[0].replace(/^\.\//, "");
const ARTIFACT_RUNTIME_ENTRY_SOURCE = config.entryPoints[1].replace(/^\.\//, "");

const normalizeEntrySource = (value) =>
  typeof value === "string" ? value.replace(/^\.\//, "") : "";

const findOutputByEntryPoint = (outputs, source, extension) =>
  Object.keys(outputs).find(
    (path) =>
      path.endsWith(extension) &&
      normalizeEntrySource(outputs[path]?.entryPoint) === source
  );

export const getEntryFiles = (metafile, entrySource = WEB_ENTRY_SOURCE) => {
  const entryFiles = {
    js: "",
    css: "",
    artifactRuntimeJs: "",
    artifactRuntimePreloads: [],
    // entry 的静态 import 传递闭包（含 entry 自身，不含 dynamic import），供 SSR 输出 modulepreload
    entryPreloads: [],
  };

  if (!metafile || !metafile.outputs) {
    console.warn("metafile.outputs 为空，未能找到 entry 文件");
    return entryFiles;
  }

  const applyEntryJs = (path) => {
    // 示例：public/assets/entry-xxx.js → /public/assets/entry-xxx.js
    entryFiles.js = "/" + path;
    const preloadBudget = resolvePreloadBudget();
    entryFiles.entryPreloads = collectStaticImportClosure(metafile.outputs, path, preloadBudget);
    const routePath = (metafile.outputs[path]?.imports || []).find(
      ({ kind, path: importedPath }) => kind === "dynamic-import" &&
        metafile.outputs[importedPath]?.entryPoint === defaultRouteEntryPoint
    )?.path;
    const preloads = routePath && reserveRoutePreload(
      metafile.outputs, entryFiles.entryPreloads, routePath, preloadBudget, true
    );
    entryFiles.entryPreloadsBySite = preloads ? { default: preloads } : {};
  };

  const applyArtifactRuntime = (path) => {
    entryFiles.artifactRuntimeJs = "/" + path;
    const staticImports = (metafile.outputs[path]?.imports || []).flatMap((item) => {
      if (item.kind !== "import-statement" || typeof item.path !== "string") return [];
      return [toPublicUrl(item.path)];
    });
    entryFiles.artifactRuntimePreloads = Array.from(
      new Set([entryFiles.artifactRuntimeJs, ...staticImports])
    );
  };

  Object.entries(metafile.outputs).forEach(([path, output]) => {
    if (path.endsWith(".js") && path.includes("artifactRuntime") && !entryFiles.artifactRuntimeJs) {
      applyArtifactRuntime(path);
      return;
    }

    // 只关心包含 entry 的输出文件
    if (!path.includes("entry") && !path.match(/entry[-_\w]*\.(js|css)$/)) {
      return;
    }

    if (path.endsWith(".js")) {
      if (!entryFiles.js) applyEntryJs(path);
    } else if (path.endsWith(".css")) {
      if (!entryFiles.css) entryFiles.css = "/" + path;
    }
  });

  // 精确识别（entryPoint / cssBundle）覆盖命名启发式，保证与产物清单同源。
  const preciseEntryJs = findOutputByEntryPoint(metafile.outputs, entrySource, ".js");
  if (preciseEntryJs) applyEntryJs(preciseEntryJs);
  const preciseArtifactRuntimeJs = findOutputByEntryPoint(
    metafile.outputs,
    ARTIFACT_RUNTIME_ENTRY_SOURCE,
    ".js"
  );
  if (preciseArtifactRuntimeJs) applyArtifactRuntime(preciseArtifactRuntimeJs);
  const declaredCss = preciseEntryJs ? metafile.outputs[preciseEntryJs]?.cssBundle : undefined;
  const preciseEntryCss =
    declaredCss && metafile.outputs[declaredCss]
      ? declaredCss
      : findOutputByEntryPoint(metafile.outputs, entrySource, ".css");
  if (preciseEntryCss) entryFiles.css = "/" + preciseEntryCss;

  if (!entryFiles.js || !entryFiles.css) {
    console.warn(
      "未能在 metafile 中找到完整的 entry js/css，请检查 esbuild.output 配置"
    );
  }

  return entryFiles;
};

const getDevEntryFiles = () => ({
  js: "/public/assets/entry.js",
  css: "/public/assets/entry.css",
  artifactRuntimeJs: "/public/assets/artifactRuntime.js",
  artifactRuntimePreloads: [],
  entryPreloads: [],
});

const resolveEntryFilesFromOutputDir = async () => {
  const entryFiles = {
    js: "",
    css: "",
    artifactRuntimeJs: "",
    artifactRuntimePreloads: [],
    // entry 的静态 import 传递闭包（含 entry 自身，不含 dynamic import），供 SSR 输出 modulepreload
    entryPreloads: [],
  };

  const entries = await readdir(ASSET_OUTPUT_DIR, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (entry.name.startsWith("entry-") && entry.name.endsWith(".js")) {
      entryFiles.js = `/${ASSET_OUTPUT_DIR}/${entry.name}`;
      continue;
    }
    if (entry.name.startsWith("entry-") && entry.name.endsWith(".css")) {
      entryFiles.css = `/${ASSET_OUTPUT_DIR}/${entry.name}`;
      continue;
    }
    if (entry.name.startsWith("artifactRuntime-") && entry.name.endsWith(".js")) {
      entryFiles.artifactRuntimeJs = `/${ASSET_OUTPUT_DIR}/${entry.name}`;
      entryFiles.artifactRuntimePreloads = [entryFiles.artifactRuntimeJs];
    }
  }

  if (!entryFiles.js || !entryFiles.css) {
    console.warn("未能从输出目录中找到完整的 entry js/css，请检查 esbuild 输出结果");
  }

  return entryFiles;
};

const readPreviousAssetManifests = async () => {
  try {
    const entries = await readdir(ASSET_BUILD_MANIFEST_DIR, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && /^\d+\.json$/.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => Number.parseInt(b, 10) - Number.parseInt(a, 10));
  } catch {
    return [];
  }
};

const writeAssetBuildManifest = async (outputs) => {
  if (timestamp === "dev") return;

  await mkdir(ASSET_BUILD_MANIFEST_DIR, { recursive: true });
  const assetFiles = Object.keys(outputs)
    .filter((path) => path.startsWith(`${ASSET_OUTPUT_DIR}/`))
    .filter((path) => !path.endsWith(".map"))
    .sort();

  await writeFile(
    `${ASSET_BUILD_MANIFEST_DIR}/${timestamp}.json`,
    JSON.stringify({ timestamp, files: assetFiles }, null, 2)
  );
};

const readManifestFiles = async (manifestName) => {
  try {
    const manifest = JSON.parse(
      await readFile(`${ASSET_BUILD_MANIFEST_DIR}/${manifestName}`, "utf8")
    );
    return Array.isArray(manifest.files) ? manifest.files.filter((file) => typeof file === "string") : [];
  } catch {
    return [];
  }
};

const listGeneratedAssetFiles = async (dir = ASSET_OUTPUT_DIR) => {
  const result = [];
  let entries = [];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return result;
  }

  for (const entry of entries) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      result.push(...(await listGeneratedAssetFiles(path)));
      continue;
    }
    if (entry.isFile()) {
      result.push(path.replace(/\\/g, "/"));
    }
  }

  return result;
};

const removeEmptyAssetDirs = async (dir = ASSET_OUTPUT_DIR) => {
  let entries = [];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }

  await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map(async (entry) => {
        const child = `${dir}/${entry.name}`;
        await removeEmptyAssetDirs(child);
        try {
          await rm(child, { recursive: false });
        } catch {
          // Directory still has live files.
        }
      })
  );
};

// 默认保留最近 N 次构建的 hash 产物。2026-10-03 事故：默认 2 在 deploy 后立即
// 清掉旧 chunk，存量会话请求旧 hash 得到 Caddy/Cloudflare 404（实测单次 ~7.89s），
// QuickChat 动态 import 失败、提交卡死。放宽到 10 次构建窗口以覆盖一次部署后
// 还在前台/后台标签页里停留的会话。可用 NOLO_WEB_KEEP_ASSET_BUILDS 覆盖。
const DEFAULT_ASSET_BUILDS_TO_KEEP = 10;

export const keepRecentAssetBuilds = async (outputs) => {
  const keepCount = Math.max(
    1,
    Number.parseInt(
      process.env.NOLO_WEB_KEEP_ASSET_BUILDS ?? String(DEFAULT_ASSET_BUILDS_TO_KEEP),
      10
    ) || DEFAULT_ASSET_BUILDS_TO_KEEP
  );
  await writeAssetBuildManifest(outputs);

  const manifests = await readPreviousAssetManifests();
  const keepManifests = manifests.slice(0, keepCount);
  const staleManifests = manifests.slice(keepCount);
  const keepFiles = new Set();

  for (const manifestName of keepManifests) {
    for (const file of await readManifestFiles(manifestName)) {
      keepFiles.add(file);
      keepFiles.add(`${file}.br`);
      keepFiles.add(`${file}.gz`);
    }
  }

  const generatedFiles = await listGeneratedAssetFiles();
  const staleFiles = generatedFiles.filter((file) => !keepFiles.has(file));

  await Promise.all(staleFiles.map((file) => unlink(file).catch(() => undefined)));
  await Promise.all(
    staleManifests.map((manifestName) =>
      unlink(`${ASSET_BUILD_MANIFEST_DIR}/${manifestName}`).catch(() => undefined)
    )
  );
  await removeEmptyAssetDirs();

  if (staleFiles.length > 0 || staleManifests.length > 0) {
    console.log(
      `已清理静态资源: files=${staleFiles.length}, manifests=${staleManifests.length}`
    );
  }
};

const precompressAssets = async (outputs) => {
  if (timestamp === "dev") return;

  const files = Object.entries(outputs)
    .filter(([path, output]) => path.startsWith(`${ASSET_OUTPUT_DIR}/`))
    .filter(([path, output]) => !path.endsWith(".map") && COMPRESSIBLE_OUTPUT_RE.test(path))
    .filter(([path, output]) => Number(output.bytes) >= COMPRESS_MIN_BYTES)
    .map(([path]) => path);

  const quality = resolveBrotliQuality();
  const concurrency = resolvePrecompressConcurrency();
  let nextIndex = 0;

  const compressOne = async (path) => {
    const bytes = await readFile(path);
    const [brBytes, gzBytes] = await Promise.all([
      brotliCompressAsync(bytes, {
        params: {
          [constants.BROTLI_PARAM_QUALITY]: quality,
        },
      }),
      gzipAsync(bytes),
    ]);
    await mkdir(dirname(path), { recursive: true });
    await Promise.all([
      writeFile(`${path}.br`, brBytes),
      writeFile(`${path}.gz`, gzBytes),
    ]);
  };

  const workerCount = Math.min(concurrency, files.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < files.length) {
        const current = files[nextIndex++];
        await compressOne(current);
      }
    })
  );

  if (files.length > 0) {
    const originalBytes = files.reduce((sum, path) => sum + (outputs[path]?.bytes ?? 0), 0);
    console.log(
      `已预压缩静态资源: files=${files.length}, original=${originalBytes} bytes, brotliQ=${quality}, concurrency=${workerCount}`
    );
  }
};

const copyPdfWorker = async () => {
  await mkdir(ASSET_OUTPUT_DIR, { recursive: true });
  await copyFile(PDF_WORKER_SOURCE, PDF_WORKER_OUTPUT);
};

/**
 * 悬空检测的生产参数：只分析当前构建清单（public/.asset-builds/<timestamp>.json，
 * 由 keepRecentAssetBuilds 从本次 metafile.outputs 落盘）里的 .js，避免把 public/assets
 * 保留的历史 hash 产物重复分析（本机实测 1854 个 .js vs 当前 782 个：6897ms → 4716ms，检出一致）。
 * 清单缺失/不可靠时 checkDangling 自身告警并回退整目录扫描，不跳过任何当前产物。
 */
export const getDanglingScanArgs = (buildTimestamp) => [
  "scripts/dev/checkDangling.mjs",
  ASSET_OUTPUT_DIR,
  "--warn",
  "--manifest",
  `${ASSET_BUILD_MANIFEST_DIR}/${buildTimestamp}.json`,
];

// -----------------------------
// 主构建流程
// -----------------------------

// Publication must work even when esbuild does not produce a metafile.
export const publishThemeBootstrap = async (result) => {
  const { path, bytes, url } = await writeThemeBootstrapAsset(outdir, publicPath);
  if (result.metafile?.outputs) {
    result.metafile.outputs[path] = {
      bytes, inputs: {}, imports: [], exports: [],
    };
  }
  return { themeBootstrapJs: url };
};

export const runMetaBuild = async () => {
  const totalStart = performance.now();

  // 打包引擎在任何构建/发布动作之前确定：不支持的组合（dev/watch、desktop
  // edition、NOLO_WEB_SKIP_METAFILE=1、sourcemap）在这里当场失败，
  // 不会产出半套产物或悄悄落回别的引擎。
  resolveWebBuilderKind();

  const runWebBundle = async () => {
    const { buildWebBundleWithBun } = await import("./bunWebBuild.js");
    return buildWebBundleWithBun({ cwd: process.cwd() });
  };
  const bundle = () => measureTime("bun 构建", runWebBundle);

  // 1. 打包 + independent prep (route-styles / locales) share the wall clock.
  // PDF worker is copied *after* asset cleanup so keepRecentAssetBuilds does not
  // delete public/assets/pdf.worker.mjs (it is not in the esbuild metafile).
  const [result] = await Promise.all([
    bundle(),
    measureTime("复制路由级样式", copyRouteStyles),
    measureTime("写入客户端语言包", writeClientLocaleFiles),
  ]);

  if (result.metafile && !skipMetaJson) {
    // Compact JSON: production meta is multi-MB; pretty-print only costs size/I/O.
    await measureTime("写入 meta.json", () =>
      write("public/meta.json", JSON.stringify(result.metafile))
    );
  } else if (result.metafile && skipMetaJson) {
    console.log("跳过写入 meta.json；当前构建只需要 latest-assets.json");
  }

  // 2. 提取入口 JS / CSS。开发环境默认不用 metafile，直接走固定 entry 路径。
  const assets =
    result.metafile
      ? getEntryFiles(result.metafile, result.entrySource)
      : timestamp === "dev"
        ? getDevEntryFiles()
        : await resolveEntryFilesFromOutputDir();

  const { themeBootstrapJs } = await publishThemeBootstrap(result);

  const buildInfo = {
    themeBootstrapJs,
    // 资源基础路径（与服务端路由匹配）
    basePath: publicPath,

    // 入口文件的完整 URL 路径（供服务端注入 <script>/<link>）
    js: assets.js, // 例: "/public/assets/entry-abc123.js"
    css: assets.css, // 例: "/public/assets/entry-def456.css"
    artifactRuntimeJs: assets.artifactRuntimeJs,
    artifactRuntimePreloads: assets.artifactRuntimePreloads,
    // 可选字段：缺失时 SSR 退回只预加载 entry 本身
    entryPreloads: assets.entryPreloads || [],
    entryPreloadsBySite: assets.entryPreloadsBySite,

    // 版本 / 构建信息
    timestamp,
    buildTime: new Date().toISOString(),
    buildSha: process.env.NOLO_BUILD_SHA || process.env.GITHUB_SHA || null,

    // Web edition 声明（desktop pre-build 据此 fail closed 校验打包的是
    // nolo-desktop edition 产物，而不是旧 cloud/local 构建）。
    // settings.css 的交付模式：bun 生产 cloud 包把它从 entry CSS 排除，改走
    // route-style（scripts/dev/bunWebBuild.js 的 nolo-settings-route-css 插件 +
    // packages/server/render.tsx 的 settingsRouteCss）。
    settingsCssMode: webEdition !== "desktop" ? "route" : "entry",
    edition: webEdition,
  };

  // 3. 写入 latest-assets.json（开发固定 entry 路径）
  if (timestamp === "dev") {
    await measureTime("发布 dev web 构建信号", () =>
      publishDevWebBuildSignal()
    );
  } else {
    await measureTime("写入 latest-assets.json", () =>
      write("public/latest-assets.json", JSON.stringify(buildInfo, null, 2))
    );
  }
  if (result.metafile && shouldPrecompressWebAssets({ timestamp })) {
    await measureTime("预压缩静态资源", () => precompressAssets(result.metafile.outputs));
  } else if (result.metafile && timestamp !== "dev") {
    console.log("跳过静态资源预压缩；设置 NOLO_WEB_PRECOMPRESS=1 可为 release 构建生成 .br/.gz");
  }
  // dev 产物用固定文件名（entry.js / entry.css，无 hash），没有"历史构建"可清理；
  // 启用 StyleX 后 dev 也会开 metafile，但清理逻辑只针对生产的 hash 产物。
  if (result.metafile && timestamp !== "dev") {
    await measureTime("清理历史 assets", () => keepRecentAssetBuilds(result.metafile.outputs));
  }
  if (timestamp !== "dev") {
    // 悬空引用检测（esbuild splitting+minify 缺陷防护，2026-08-21 生产事故）
    // 警告模式：检出候选仅告警不失败，人工确认（已知误报：第三方库方法名/字符串/正则）。
    // 只分析当前构建清单里的 .js；清单不可用时 checkDangling 自身告警并回退整目录扫描。
    await measureTime("检测悬空引用", async () => {
      const { execFileSync } = await import("node:child_process");
      try {
        execFileSync(process.execPath, getDanglingScanArgs(timestamp), {
          stdio: "inherit",
        });
      } catch (error) {
        console.warn("[checkDangling] 运行失败（不影响构建）:", error instanceof Error ? error.message : error);
      }
    });
  }
  await measureTime("复制 PDF worker", copyPdfWorker);

  const totalEnd = performance.now();
  console.log(`总耗时 ${(totalEnd - totalStart).toFixed(2)} 毫秒`);
  console.log("构建信息:", buildInfo);
};

// 直接执行构建
if (import.meta.main) await runMetaBuild();
