#!/usr/bin/env bun
/**
 * checkDangling.mjs — 检测 esbuild 压缩产物 chunk 的悬空引用（Dangling Identifier）。
 *
 * 背景：esbuild splitting+minify 在 re-export 层（如 identity/useDeleteOwnAccountFlow
 * re-export auth/hooks）场景下会丢失懒加载 chunk 的共享符号级 import，构建产物出现
 * 「使用点引用了但既无 import 也无本地定义」的标识符（生产事故：Oe is not defined，
 * 2026-08-21）。本脚本在构建后扫描全部产物 chunk，检出悬空即失败，防止复发。
 *
 * 用法：
 *   bun scripts/dev/checkDangling.mjs <dir>          # 扫描目录下所有 .js
 *   bun scripts/dev/checkDangling.mjs <file.js>      # 扫描单文件
 *   bun scripts/dev/checkDangling.mjs <dir> --manifest <build-manifest.json>
 *                                                    # 只分析清单列出的当前构建 .js
 *
 * 清单模式（--manifest；清单由 esBuild.js 的 keepRecentAssetBuilds 写成
 * public/.asset-builds/<timestamp>.json，形如 { timestamp, files: [...] }）：
 *   public/assets 保留最近 N 次构建的 hash 产物（keepRecentAssetBuilds），整目录扫描会把
 *   历史产物重复分析（本机实测 1854 个 .js vs 当前构建 782 个：6897ms → 4716ms，检出结果逐文件一致）。
 *   清单不可用（不存在 / 解析失败 / 无 .js / 列出的 .js 不在磁盘）时告警并回退整目录扫描，
 *   宁可慢，也不跳过任何当前构建产物。
 *
 * 判定（启发式，针对 esbuild esm 压缩产物）：
 *   1. 提取 import 绑定（import{a as X,...} → X + a；import X；import * as X）
 *   2. 提取顶层声明（function/var/let/const/class/无关键字赋值 X=/解构 [X,Y]=/{a:X}=/({a:X})=>）
 *   3. 提取 export{...} 名字
 *   4. 扫描标识符引用（排除属性访问 .N、?.N、对象 key N:、字符串/正则）
 *   5. 引用 > 0 且不在 import ∪ 声明 ∪ export ∪ 全局白名单 → 悬空候选
 */

import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";

const GLOBALS = new Set(`
window document navigator console Object Array String Number Boolean JSON Math Date RegExp
Promise Map Set Symbol Reflect Proxy Error TypeError RangeError SyntaxError ReferenceError
undefined NaN Infinity globalThis self location history sessionStorage localStorage fetch
XMLHttpRequest WebSocket URL URLSearchParams TextEncoder TextDecoder Intl AbortController
AbortSignal requestAnimationFrame cancelAnimationFrame queueMicrotask setTimeout clearTimeout
setInterval clearInterval atob btoa structuredClone crypto customElements Event EventTarget
CustomEvent HTMLElement Element Node Document global process Bun importScripts
Blob FormData File FileReader Headers Request Response
IntersectionObserver ResizeObserver MutationObserver WeakMap WeakSet WeakRef FinalizationRegistry
isNaN isFinite parseFloat parseInt encodeURIComponent decodeURIComponent
Uint8Array Uint16Array Uint32Array Int8Array Int16Array Int32Array Float32Array Float64Array
ArrayBuffer DataView SharedArrayBuffer BigInt BigInt64Array BigUint64Array Buffer
Image Notification HTMLImageElement HTMLInputElement HTMLTextAreaElement HTMLSelectElement
InputEvent KeyboardEvent MouseEvent FocusEvent Performance performance
requestIdleCallback cancelIdleCallback getComputedStyle matchMedia
__esModule React
`.trim().split(/\s+/));

const KEYWORDS = new Set(`
import from export default function var let const class return if else for while switch case
break continue new typeof instanceof in of this null true false void delete throw try catch
finally do yield await async static get set extends super debugger arguments as
`.trim().split(/\s+/));

function stripStrings(content) {
  // 去字符串字面量（含转义与 \uXXXX），避免字符串内容被当标识符
  return content
    .replace(/"(?:[^"\\]|\\.|\\u[0-9a-fA-F]{4})*"/g, ' "" ')
    .replace(/'(?:[^'\\]|\\.|\\u[0-9a-fA-F]{4})*'/g, " '' ")
    .replace(/`(?:[^`\\]|\\.)*`/g, ' `` ');
}

export function analyze(content) {
  const cleaned = stripStrings(content);

  const known = new Set(GLOBALS);

  // import 绑定
  const importRe = /import\s*(?:([^"'()]*?)\s*from\s*)?["'][^"']*["']/g;
  let m;
  while ((m = importRe.exec(cleaned))) {
    const spec = (m[1] || "").trim();
    if (!spec) continue;
    if (spec.startsWith("*")) {
      const star = spec.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/);
      if (star) known.add(star[1]);
    } else if (spec.startsWith("{")) {
      const namedRe = /\b([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?/g;
      let n;
      while ((n = namedRe.exec(spec))) {
        known.add(n[1]);
        if (n[2]) known.add(n[2]);
      }
    } else {
      const def = spec.match(/^([A-Za-z_$][\w$]*)/);
      if (def) known.add(def[1]);
    }
  }

  // 顶层声明：function/var/let/const/class/无关键字赋值/解构
  const declRe = /(?:function\s+([A-Za-z_$][\w$]*)|(?:var|let|const|class)\s+([A-Za-z_$][\w$]*)|(?<![\w$.])([A-Za-z_$][\w$]*)=(?!=))/g;
  while ((m = declRe.exec(cleaned))) {
    for (let i = 1; i <= 3; i++) if (m[i]) known.add(m[i]);
  }
  // 数组解构 [X,Y]=
  const arrRe = /\[([^\]]*)\]=/g;
  while ((m = arrRe.exec(cleaned))) {
    for (const n of m[1].matchAll(/[A-Za-z_$][\w$]*/g)) known.add(n[0]);
  }
  // 对象解构 {a:X,b:Y}=
  const objRe = /\{([^}]*)\}=/g;
  while ((m = objRe.exec(cleaned))) {
    for (const part of m[1].split(",")) {
      const p = part.trim();
      if (!p) continue;
      known.add(p.includes(":") ? p.split(":").pop().trim() : p);
    }
  }
  // 函数参数解构 ({icon:p,label:t,...})=>
  const paramRe = /\(\s*(\{[^}]*\}|\[[^\]]*\])\s*\)\s*=>/g;
  while ((m = paramRe.exec(cleaned))) {
    const body = m[1];
    if (body.startsWith("{")) {
      for (const part of body.slice(1, -1).split(",")) {
        const p = part.trim();
        if (!p) continue;
        known.add(p.includes(":") ? p.split(":").pop().trim() : p);
      }
    } else {
      for (const n of body.matchAll(/[A-Za-z_$][\w$]*/g)) known.add(n[0]);
    }
  }

  // export{...} 名字
  const expRe = /export\s*\{([^}]*)\}/g;
  while ((m = expRe.exec(cleaned))) {
    for (const part of m[1].split(",")) {
      const p = part.trim();
      if (!p) continue;
      if (p.includes(" as ")) {
        const [a, b] = p.split(" as ", 2);
        known.add(a.trim());
        known.add(b.trim());
      } else {
        known.add(p);
      }
    }
  }

  // 标识符引用
  const identRe = /(?<![\w$.])\b([A-Za-z_$][\w$]*)\b(?!\s*:)/g;
  const refs = new Map();
  while ((m = identRe.exec(cleaned))) {
    const name = m[1];
    if (KEYWORDS.has(name) || known.has(name)) continue;
    refs.set(name, (refs.get(name) || 0) + 1);
  }

  return [...refs.entries()].map(([name, cnt]) => ({ name, count: cnt }));
}

function scanFiles(files) {
  const hits = [];
  for (const file of files) {
    const dangling = analyze(readFileSync(file, "utf8"));
    if (dangling.length) hits.push({ file, dangling });
  }
  return hits;
}

function listDirFiles(dir) {
  const files = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(path);
      } else if (entry.name.endsWith(".js")) {
        files.push(path);
      }
    }
  };
  walk(dir);
  return files;
}

function scanDir(dir) {
  return scanFiles(listDirFiles(dir));
}

/**
 * 读取当前构建清单里的 .js 产物（唯一权威来源：写盘时的 metafile.outputs）。
 * 返回 { ok: true, files } 或 { ok: false, reason }；不可靠时调用方回退整目录扫描。
 */
export function readBuildManifest(manifestPath) {
  if (!existsSync(manifestPath)) {
    return { ok: false, reason: `清单不存在: ${manifestPath}` };
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: `清单无法解析: ${manifestPath} (${message})` };
  }
  if (!Array.isArray(manifest?.files)) {
    return { ok: false, reason: `清单缺少 files 数组: ${manifestPath}` };
  }
  const files = manifest.files.filter((file) => typeof file === "string" && file.endsWith(".js"));
  if (!files.length) {
    return { ok: false, reason: `清单未列出任何 .js 产物: ${manifestPath}` };
  }
  const isExistingFile = (file) => {
    try {
      return statSync(file).isFile();
    } catch {
      return false;
    }
  };
  const missing = files.filter((file) => !isExistingFile(file));
  if (missing.length) {
    return {
      ok: false,
      reason: `清单列出的 ${missing.length} 个 .js 不在磁盘（例: ${missing[0]}）: ${manifestPath}`,
    };
  }
  return { ok: true, files };
}

const USAGE =
  "用法: bun scripts/dev/checkDangling.mjs <dir|file> [--warn] [--manifest <build-manifest.json>]";

function main() {
  const args = process.argv.slice(2);
  let warnOnly = false;
  const positional = [];
  let manifestPath = null;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "-h" || arg === "--help") {
      console.log(USAGE);
      process.exit(0);
    }
    if (arg === "--warn") {
      warnOnly = true;
      continue;
    }
    if (arg === "--manifest") {
      manifestPath = args[i + 1] && !args[i + 1].startsWith("-") ? args[++i] : null;
      if (!manifestPath) {
        console.error(USAGE);
        process.exit(2);
      }
      continue;
    }
    if (arg.startsWith("--manifest=")) {
      manifestPath = arg.slice("--manifest=".length).trim() || null;
      if (!manifestPath) {
        console.error(USAGE);
        process.exit(2);
      }
      continue;
    }
    if (arg.startsWith("-")) {
      console.error(`[checkDangling] 未知选项: ${arg}
${USAGE}`);
      process.exit(2);
    }
    positional.push(arg);
  }
  if (!positional.length) {
    console.error(USAGE);
    process.exit(2);
  }
  const target = positional[0];
  let targetStat;
  try {
    targetStat = statSync(target);
  } catch {
    console.error(`[checkDangling] 目标路径不存在: ${target}`);
    process.exit(2);
  }
  const isDirectory = targetStat.isDirectory();
  let hits;
  let scope = "目录";
  if (isDirectory) {
    const inventory = manifestPath ? readBuildManifest(manifestPath) : null;
    if (inventory && !inventory.ok) {
      console.warn(`[checkDangling] 当前构建清单不可用，回退扫描目录: ${inventory.reason}`);
    }
    if (inventory?.ok) {
      hits = scanFiles(inventory.files);
      scope = `清单（${inventory.files.length} 个当前构建 .js）`;
    } else {
      hits = scanDir(target);
    }
  } else {
    if (manifestPath) {
      console.warn("[checkDangling] --manifest 只作用于目录目标，本次按单文件扫描");
    }
    scope = "文件";
    const content = readFileSync(target, "utf8");
    const dangling = analyze(content);
    hits = dangling.length ? [{ file: target, dangling }] : [];
  }

  if (hits.length) {
    console.error(`[checkDangling] 检出 ${hits.length} 个文件存在悬空引用候选:`);
    for (const { file, dangling } of hits) {
      console.error(`  ${file}: ${dangling.map((d) => `${d.name}(${d.count})`).join(", ")}`);
    }
    if (warnOnly) {
      console.error("[checkDangling] 警告模式：请人工确认以上候选（已知误报：第三方库方法名/字符串/正则内容）。");
      process.exit(0);
    }
    console.error("[checkDangling] 构建产物存在悬空引用（esbuild splitting+minify 缺陷），请检查相关 re-export 层。");
    process.exit(1);
  }
  console.log(`[checkDangling] 通过：${scope}无悬空引用`);
}

if (import.meta.main) main();
