// scripts/dev/bunMetafile.js
// Bun.build 的 metafile 形状与 esbuild 不同：输出键相对 outdir（"./entry-x.js"），
// import 路径同样相对 outdir。仓库的发布链路（getEntryFiles /
// collectStaticImportClosure / precompressAssets / keepRecentAssetBuilds /
// public/meta.json 消费方）全部按 esbuild 形状（相对 cwd 的 posix 路径、
// import 路径即输出键）消费。
//
// 这里做且只做一次归一化，随后用 assertBunWebBuildContract 校验「必需产物 + 全部边」
// 都真实存在，任何缺口都在发布前失败（fail closed），不把不全的产物发布出去。
import { existsSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

const toPosix = (value) => value.replace(/\\/g, "/");
const stripDotSlash = (value) => value.replace(/^\.\//, "");

/** 把 outdir 相对键换算成「相对 cwd 的 posix 路径」（与 esbuild metafile 输出键同形）。 */
export const toCwdRelativeOutputPath = (key, { cwd, outdir }) => {
  const abs = isAbsolute(key)
    ? key
    : resolve(cwd, outdir, stripDotSlash(key));
  return toPosix(relative(cwd, abs));
};

/**
 * 解析 Bun metafile 里的 import 目标。
 * Bun 目前把 import 路径写成 outdir 相对键；为免版本差异静默错配，目标不在 outputs
 * 时再按 importer 目录相对解释一次。两者都不命中就返回 null（由契约校验报错）。
 */
const resolveImportTarget = (importPath, importerKey, outputs, context) => {
  if (typeof importPath !== "string" || importPath === "") return null;
  if (isAbsolute(importPath) && importPath.startsWith("/public/assets/")) {
    const key = importPath.slice(1);
    return outputs[key] ? key : null;
  }
  const direct = toCwdRelativeOutputPath(importPath, context);
  if (outputs[direct]) return direct;
  if (!importPath.startsWith("./") && !importPath.startsWith("../")) return null;
  const importerDir = importerKey.includes("/") ? importerKey.slice(0, importerKey.lastIndexOf("/")) : "";
  const nearImporter = toPosix(
    relative(context.cwd, resolve(context.cwd, importerDir, importPath))
  );
  return outputs[nearImporter] ? nearImporter : null;
};

/**
 * 归一化 Bun 原生 metafile（+ 可选产物清单里的非 js/css 资源）成 esbuild 形状。
 *
 * @param {{ inputs?: Record<string, unknown>, outputs?: Record<string, any> }} raw
 * @param {{ cwd: string, outdir: string, assets?: Array<{ path: string, bytes: number }> }} context
 * @returns {{ inputs: Record<string, unknown>, outputs: Record<string, any> }}
 */
export const normalizeBunMetafile = (raw, context) => {
  const rawOutputs = raw?.outputs ?? {};
  const outputs = {};

  // 先建键表，import 目标解析需要完整键集合。
  for (const [key, output] of Object.entries(rawOutputs)) {
    const normalized = toCwdRelativeOutputPath(key, context);
    outputs[normalized] = {
      bytes: Number(output?.bytes) || 0,
      inputs: output?.inputs ?? {},
      entryPoint: typeof output?.entryPoint === "string"
        ? stripDotSlash(output.entryPoint)
        : undefined,
      imports: [],
      exports: [],
    };
  }

  for (const [key, output] of Object.entries(rawOutputs)) {
    const normalized = toCwdRelativeOutputPath(key, context);
    const imports = [];
    for (const item of output?.imports ?? []) {
      const target = resolveImportTarget(item?.path, normalized, outputs, context);
      if (!target) {
        // 保留原始路径，交给契约校验报错并给出上下文。
        imports.push({ path: String(item?.path ?? ""), kind: item?.kind });
        continue;
      }
      imports.push({ path: target, kind: item?.kind });
    }
    outputs[normalized].imports = imports;
    const cssBundle = output?.cssBundle;
    if (typeof cssBundle === "string" && cssBundle !== "") {
      outputs[normalized].cssBundle =
        resolveImportTarget(cssBundle, normalized, outputs, context) ??
        toCwdRelativeOutputPath(cssBundle, context);
    }
  }

  // Bun 的 metafile 不记录非 js/css 资源（图片等），发布链路（keepRecentAssetBuilds /
  // 预压缩 / meta.json）需要一个完整产物清单，这里用真实写入的产物补齐。
  for (const asset of context.assets ?? []) {
    const normalized = toPosix(relative(context.cwd, asset.path));
    if (outputs[normalized]) continue;
    outputs[normalized] = { bytes: Number(asset.bytes) || 0, inputs: {}, imports: [], exports: [] };
  }

  return { inputs: raw?.inputs ?? {}, outputs };
};

const fail = (lines) => {
  throw new Error(`[bun-web-build] 产物契约校验失败：\n- ${lines.join("\n- ")}`);
};

/**
 * 按 entryPoint 元数据找出两个真实入口的产物键（web 入口 + artifactRuntime 入口）。
 * 这是「入口」的唯一判据：不要把 Bun 给动态 import 分块打的 entryPoint 元数据当成入口
 * （Bun 会给每个动态 import 分块的根模块记 entryPoint，esbuild 不会），否则每个分块都
 * 会被误判成入口。
 *
 * @param {{ outputs?: Record<string, any> }} metafile
 * @param {{ webEntrySource: string, artifactRuntimeEntrySource: string }} context
 * @returns {{ entryJs: string | undefined, artifactRuntimeJs: string | undefined }}
 */
export const findBunEntryOutputKeys = (metafile, context) => {
  const outputs = metafile?.outputs ?? {};
  const entryOf = (source, ext) =>
    Object.keys(outputs).find(
      (key) => key.endsWith(ext) && outputs[key]?.entryPoint === source
    );

  return {
    entryJs: entryOf(context.webEntrySource, ".js"),
    artifactRuntimeJs: entryOf(context.artifactRuntimeEntrySource, ".js"),
  };
};

/**
 * 校验归一化后的 metafile 满足发布链路的最小契约。
 *
 * @param {{ outputs: Record<string, any> }} metafile
 * @param {{
 *   cwd: string,
 *   outdir: string,
 *   webEntrySource: string,
 *   artifactRuntimeEntrySource: string,
 * }} context
 * @returns {{ entryJs: string, entryCss: string, artifactRuntimeJs: string }}
 */
export const assertBunWebBuildContract = (metafile, context) => {
  const outputs = metafile?.outputs ?? {};
  const outPrefix = `${toPosix(context.outdir)}/`;
  const problems = [];

  const keys = Object.keys(outputs);
  if (keys.length === 0) fail(["metafile.outputs 为空"]);

  for (const key of keys) {
    if (!key.startsWith(outPrefix)) {
      problems.push(`输出越出 ${context.outdir}: ${key}`);
    }
    const abs = resolve(context.cwd, key);
    if (!existsSync(abs)) {
      problems.push(`metafile 记录了磁盘上不存在的产物: ${key}`);
      continue;
    }
    const diskBytes = statSync(abs).size;
    if (diskBytes !== outputs[key].bytes) {
      problems.push(`metafile.bytes 与磁盘不一致（${outputs[key].bytes} vs ${diskBytes}）: ${key}`);
    }
  }

  const { entryJs, artifactRuntimeJs } = findBunEntryOutputKeys(metafile, {
    webEntrySource: context.webEntrySource,
    artifactRuntimeEntrySource: context.artifactRuntimeEntrySource,
  });
  if (!entryJs) problems.push(`缺少 entry JS 产物（entryPoint=${context.webEntrySource}）`);
  if (!artifactRuntimeJs) {
    problems.push(`缺少 artifactRuntime JS 产物（entryPoint=${context.artifactRuntimeEntrySource}）`);
  }

  const entryCss = entryJs ? outputs[entryJs].cssBundle : undefined;
  if (!entryJs) {
    // 已有更具体的缺失报错。
  } else if (!entryCss) {
    problems.push(`entry JS 没有 cssBundle: ${entryJs}`);
  } else if (!outputs[entryCss]) {
    problems.push(`cssBundle 指向不存在的产物: ${entryCss}`);
  } else if (!(outputs[entryCss].bytes > 0)) {
    problems.push(`entry CSS 为空（StyleX/样式未进入产物）: ${entryCss}`);
  }

  for (const key of keys) {
    for (const item of outputs[key].imports ?? []) {
      if (outputs[item.path]) continue;
      problems.push(`悬空 import 边: ${key} → ${item.path} (${item.kind ?? "unknown"})`);
    }
  }

  if (problems.length > 0) fail(problems);

  return { entryJs, entryCss, artifactRuntimeJs };
};
