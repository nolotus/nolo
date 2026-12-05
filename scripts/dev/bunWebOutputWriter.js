// scripts/dev/bunWebOutputWriter.js
// Bun web 构建的写盘端口：把内存里的产物按「允许写」的键写到 outdir。
//
// 为什么要自己写：Bun.build 给了 outdir 就会把全部产物直接落盘，没有 write:false。
// 于是「避免写入某些 CSS」只有两种诚实做法——事后删（本仓库禁止，且会动到既有文件）
// 或者从不让这批文件落盘。这里选后者：Bun 只负责打包（产物留在内存），写盘由本模块
// 逐文件执行，投影掉的键根本不进入写路径。
//
// 安全边界（fail closed：任何可疑都抛错停机，不猜路径、不覆盖、不截断）：
//   - 只接受 outdir 内部的相对路径；拒绝绝对路径、`..` 段、解析后逃出 outdir 的路径；
//   - 拒绝符号链接：outdir 自身、路径上已存在的每一级组件、以及已存在的叶子。
//     lexical 包含检查防不住预置的 symlink —— mkdir/writeFile 会顺着链接写到 outdir 之外，
//     事后按尺寸校验也会顺着同一个链接通过；
//   - 已存在的同名产物：内容相同则原样保留（不重写、不改 mtime、不 truncate）；
//     内容或类型不同则抛错（绝不截断/覆盖已保留文件，由人处理）；
//   - 新文件用「独占创建 + O_NOFOLLOW」写入，写前核对字节数与 metafile 记录一致；
//   - 写盘前校验「本次产物集合 ↔ metafile 记录」一一对应（见 assertArtifactManifestMatch），
//     避免同尺寸历史文件顶替缺失的本次产物，或写入不进保留清单的 js/css。
//   - 内存边界：只按单个产物读入/扫描/写入，不保留整包副本。

import { constants, statSync } from "node:fs";
import { lstat, mkdir, open, readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

const toPosix = (value) => value.replace(/\\/g, "/");
const isTextOutput = (key) => /\.(?:js|css)$/i.test(key);
const NOFOLLOW = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;

/**
 * 把 Bun 产物的 `output.path`（naming 之后的 outdir 相对路径）解析成绝对目标路径。
 * 任何越界或不合法形态都直接抛错（调用方据此整体失败，不静默跳过）。
 *
 * @param {{ outputPath: string, outdirAbs: string }} params
 * @returns {string} 绝对路径
 */
export const resolveOutputTarget = ({ outputPath, outdirAbs }) => {
  if (typeof outputPath !== "string" || outputPath.trim() === "") {
    throw new Error(`[bun-web-build] 产物缺少输出路径：${String(outputPath)}`);
  }
  if (isAbsolute(outputPath)) {
    throw new Error(`[bun-web-build] 产物路径必须是 outdir 相对路径，收到绝对路径：${outputPath}`);
  }
  const stripped = outputPath.replace(/^\.\//, "");
  if (stripped.split("/").some((segment) => segment === "..")) {
    throw new Error(`[bun-web-build] 产物路径含上级目录引用：${outputPath}`);
  }
  const target = resolve(outdirAbs, stripped);
  const rel = toPosix(relative(outdirAbs, target));
  if (rel === "" || rel.startsWith("../") || isAbsolute(rel)) {
    throw new Error(`[bun-web-build] 产物路径逃出 outdir：${outputPath}`);
  }
  return target;
};

/**
 * 拒绝符号链接路径：outdir 自身、目标路径上已存在的每一级组件（含已存在的叶子）。
 * 不存在的分量直接跳出（它们由本模块新建）。
 *
 * @param {{ outdirAbs: string, target: string }} params
 * @returns {Promise<void>}
 */
export const assertNoSymlinkedPath = async ({ outdirAbs, target }) => {
  const outdirStat = await lstat(outdirAbs).catch(() => null);
  if (outdirStat?.isSymbolicLink()) {
    throw new Error(`[bun-web-build] outdir 自身是符号链接，拒绝写入：${outdirAbs}`);
  }
  const segments = toPosix(relative(outdirAbs, target)).split("/");
  let current = outdirAbs;
  for (const segment of segments) {
    current = join(current, segment);
    const stat = await lstat(current).catch(() => null);
    if (!stat) return;
    if (stat.isSymbolicLink()) {
      throw new Error(`[bun-web-build] 产物路径命中符号链接，拒绝写入：${current}`);
    }
  }
};

/**
 * 列出本构建的写盘目标（不读产物字节）。同一路径出现两次视为构建异常，直接失败。
 *
 * @param {{ outputs: Iterable<any>, cwd: string, outdirAbs: string }} params
 * @returns {Array<{ output: any, key: string, target: string }>}
 */
export const listOutputTargets = ({ outputs, cwd, outdirAbs }) => {
  const targets = [];
  const seen = new Set();
  for (const output of outputs ?? []) {
    const target = resolveOutputTarget({ outputPath: output?.path, outdirAbs });
    const key = toPosix(relative(cwd, target));
    if (seen.has(key)) {
      throw new Error(`[bun-web-build] 同一路径出现多个产物目标：${key}`);
    }
    seen.add(key);
    targets.push({ output, key, target });
  }
  targets.sort((a, b) => a.key.localeCompare(b.key));
  return targets;
};

/**
 * 校验本次产物集合与 metafile 记录一一对应。
 *
 * 为什么必须逐一对上一一校验：后续的产物契约（assertBunWebBuildContract）是按磁盘核对的，
 * 若「本次产物少一个、磁盘上恰有同尺寸历史文件」，磁盘核对会被历史文件满足；
 * 反之若某个 js/css 产物不在 metafile 记录里，它写盘后不会进本次保留清单，
 * 下一次 keepRecentAssetBuilds 会把它当陈旧文件删掉。
 *
 * 非 js/css 二进制资源（图片等）不在 Bun metafile 里，属显式允许的例外（由 assets 补录）。
 *
 * @param {{ fileKeys: Iterable<string>, metafileKeys: Iterable<string> }} params
 * @returns {{ fileCount: number, metafileCount: number }}
 */
export const assertArtifactManifestMatch = ({ fileKeys, metafileKeys }) => {
  const problems = [];
  const files = new Set();
  for (const key of fileKeys ?? []) {
    if (files.has(key)) problems.push(`产物目标重复（同一路径被写多次）: ${key}`);
    files.add(key);
  }
  const meta = new Set(metafileKeys ?? []);
  for (const key of files) {
    if (meta.has(key)) continue;
    if (isTextOutput(key)) {
      problems.push(`js/css 产物不在 metafile 记录里（写盘后会脱离保留清单）: ${key}`);
    }
  }
  for (const key of meta) {
    if (!files.has(key)) {
      problems.push(`metafile 记录了本次没有产出对应写入的产物（可能被历史同尺寸文件顶替）: ${key}`);
    }
  }
  if (problems.length > 0) {
    throw new Error(`[bun-web-build] 产物清单与本次构建不一致：\n- ${problems.join("\n- ")}`);
  }
  return { fileCount: files.size, metafileCount: meta.size };
};

/**
 * 逐产物读入文本并交给 matcher 扫描，随后立即释放（不保留整包副本）。
 *
 * @param {{ targets: Iterable<any>, matcher: { add: (text: string) => void } }} params
 * @returns {Promise<void>}
 */
export const scanOutputTexts = async ({ targets, matcher }) => {
  for (const target of targets ?? []) {
    if (!isTextOutput(target.key)) continue;
    const buffer = Buffer.from(await target.output.arrayBuffer());
    matcher.add(buffer.toString("utf8"));
  }
};

/** 已存在同名产物时：同内容保留、异内容/异类型拒绝（dev 非哈希产物允许 allowOverwrite 覆盖）。 */
const retainOrReject = async ({ target, key, buffer, allowOverwrite = false }) => {
  const stat = await lstat(target).catch(() => null);
  if (!stat) return "missing";
  if (!stat.isFile()) {
    throw new Error(`[bun-web-build] 已存在的同名路径不是普通文件，拒绝覆盖：${key}`);
  }
  const current = await readFile(target);
  if (current.equals(buffer)) {
    return "retained";
  }
  if (allowOverwrite) {
    return "overwrite";
  }
  throw new Error(
    `[bun-web-build] 已存在的同名产物内容不同，拒绝覆盖/截断（保留原文件，请人工处理）：${key}`
  );
};

/**
 * 按计划写盘。被投影掉的键不写（不是写后删）；已保留的同内容文件不重写。
 *
 * @param {{
 *   targets: Array<{ output: any, key: string, target: string }>,
 *   outdirAbs: string,
 *   skipKeys?: Iterable<string>,
 *   expectedBytes?: Record<string, number>,
 *   allowOverwrite?: boolean,
 * }} params
 * @returns {Promise<{
 *   written: string[], retained: string[], skipped: string[],
 *   assets: Array<{ path: string, bytes: number }>,
 *   writtenBytes: number, retainedBytes: number,
 * }>}
 */
export const writeOutputs = async ({
  targets,
  outdirAbs,
  skipKeys = [],
  expectedBytes = {},
  allowOverwrite = false,
}) => {
  const skip = new Set(skipKeys);
  const written = [];
  const retained = [];
  const skipped = [];
  const assets = [];
  let writtenBytes = 0;
  let retainedBytes = 0;

  const noteAssets = (key, target, bytes) => {
    // Bun 的 metafile 不记录非 js/css 资源（图片等），发布链路需要真实字节数。
    if (!isTextOutput(key)) assets.push({ path: target, bytes });
  };

  for (const entry of targets) {
    if (skip.has(entry.key)) {
      skipped.push(entry.key);
      continue;
    }
    const buffer = Buffer.from(await entry.output.arrayBuffer());
    const expected = expectedBytes[entry.key];
    if (typeof expected === "number" && expected !== buffer.length) {
      throw new Error(
        `[bun-web-build] 产物字节数与 metafile 记录不一致（${expected} vs ${buffer.length}）：${entry.key}`
      );
    }

    await assertNoSymlinkedPath({ outdirAbs, target: entry.target });
    const preState = await retainOrReject({ target: entry.target, key: entry.key, buffer, allowOverwrite });
    if (preState === "retained") {
      retained.push(entry.key);
      retainedBytes += buffer.length;
      noteAssets(entry.key, entry.target, buffer.length);
      continue;
    }

    await mkdir(dirname(entry.target), { recursive: true });
    // mkdir 之后再核一次：目录可能是刚建的，也可能被别人换成链接。
    await assertNoSymlinkedPath({ outdirAbs, target: entry.target });
    const postState = await retainOrReject({ target: entry.target, key: entry.key, buffer, allowOverwrite });
    if (postState === "retained") {
      retained.push(entry.key);
      retainedBytes += buffer.length;
      noteAssets(entry.key, entry.target, buffer.length);
      continue;
    }

    const flags =
      postState === "overwrite"
        ? constants.O_WRONLY | constants.O_TRUNC | NOFOLLOW
        : constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW;
    let handle;
    try {
      handle = await open(entry.target, flags, 0o644);
    } catch (error) {
      if (
        error?.code === "EEXIST" &&
        (await retainOrReject({ target: entry.target, key: entry.key, buffer, allowOverwrite })) === "retained"
      ) {
        retained.push(entry.key);
        retainedBytes += buffer.length;
        noteAssets(entry.key, entry.target, buffer.length);
        continue;
      }
      throw error;
    }
    try {
      await handle.writeFile(buffer);
    } finally {
      await handle.close();
    }
    written.push(entry.key);
    writtenBytes += buffer.length;
    noteAssets(entry.key, entry.target, buffer.length);
  }

  return { written, retained, skipped, assets, writtenBytes, retainedBytes };
};

/**
 * 原生 outdir 写入（投影关闭时）的附属清单：Bun 自己写盘，非 js/css 资源不在 metafile 里，
 * 按磁盘真实字节补齐。
 *
 * @param {{ outputs: Iterable<any>, cwd: string, outdir: string }} params
 * @returns {Array<{ path: string, bytes: number }>}
 */
export const collectNativeAssets = ({ outputs, cwd, outdir }) => {
  const outdirAbs = resolve(cwd, outdir);
  const assets = [];
  for (const output of outputs ?? []) {
    if (!output?.path) continue;
    const abs = isAbsolute(output.path) ? output.path : resolve(cwd, output.path);
    if (!abs.startsWith(`${outdirAbs}/`)) continue;
    if (isTextOutput(abs)) continue;
    assets.push({ path: abs, bytes: statSync(abs).size });
  }
  return assets;
};
