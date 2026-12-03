// scripts/dev/bunCssProjection.js
// 打包期「CSS 产物投影」：决定哪些 CSS 产物**根本不需要写盘**。
//
// 背景（2026-11-30 实测，Bun 1.4.4 + NOLO_WEB_BUILDER=bun 生产 cloud 构建）：
// splitting 打开时 Bun 会给每个 JS 分块额外产出一份 CSS（实测 76 份、5,528,175 B）。
// 这些文件在 metafile 里只以「某个 JS 的 cssBundle 归属」出现：
//   - 没有任何 import 边指向它们（任何 kind）；
//   - 构建产物文本里没有任何文件名引用；
//   - 源输入是入口 CSS 输入的子集（入口 CSS 已经包含同样的规则）；
//   - 浏览器实测（首页 / 探索 / 设置外观 / 分类直达 / 分享社区）只请求入口 CSS 与
//     路由样式，从不请求这些分块 CSS（证据见 docs/plans 里第二轮实验的 CSS 审计）。
//
// 本模块只做**判定**：不写文件、不删文件、不改产物字节。调用方（bunWebBuild.js）
// 依据判定结果决定写哪些文件——「不写」必须是从来没有发生过的写，而不是事后删除。
//
// 判定语义是 fail closed（拒绝即保留）：
//   1. 只有**同时**满足全部正面证明的候选才允许跳过；
//   2. 任何一处证据缺失/自相矛盾（入口 CSS 认不出、输入不是子集、有 import 边、
//      没有 cssBundle 归属、运行期文本里出现文件名、显式保留清单命中、开关关闭），
//      一律保留写盘；
//   3. 入口 CSS 永远保留：它是 SSR <link> 与浏览器实际请求的那一份。
//
// 不变量：本模块不改变「旧资源保留」策略（keepRecentAssetBuilds 的窗口、manifest、
// 预压缩都不在此处动），也不删除磁盘上已有的任何文件。

/** 显式保留面的来源说明（写进判定结果的 reason，便于排查）。 */
export const PRESERVE_REASON = Object.freeze({
  NOT_CSS: "not-css",
  ENTRY_CSS: "entry-css",
  EXPLICIT: "explicit-preserve",
  IMPORT_EDGE: "import-edge",
  NO_CSS_BUNDLE_OWNER: "no-css-bundle-owner",
  EMPTY_INPUTS: "empty-inputs",
  INPUT_OUTSIDE_ENTRY_CSS: "input-outside-entry-css",
  ENTRY_CSS_UNPROVEN: "entry-css-unproven",
  RUNTIME_REFERENCE: "runtime-reference",
  DISABLED: "projection-disabled",
});

const isCssKey = (key) => /\.css$/i.test(key);

const basenameOf = (key) => {
  const slash = key.lastIndexOf("/");
  return slash === -1 ? key : key.slice(slash + 1);
};

const inputKeys = (output) => Object.keys(output?.inputs ?? {});

/**
 * 所有输出里被 import（任意 kind）指向的目标集合。
 * @param {Record<string, any>} outputs
 * @returns {Set<string>}
 */
export const collectImportTargets = (outputs) => {
  const targets = new Set();
  for (const output of Object.values(outputs ?? {})) {
    for (const item of output?.imports ?? []) {
      if (typeof item?.path === "string" && item.path !== "") targets.add(item.path);
    }
  }
  return targets;
};

/**
 * CSS 产物 → 把它记为 cssBundle 的 JS 产物清单。
 * @param {Record<string, any>} outputs
 * @returns {Map<string, string[]>}
 */
export const collectCssBundleOwners = (outputs) => {
  const owners = new Map();
  for (const [key, output] of Object.entries(outputs ?? {})) {
    const css = output?.cssBundle;
    if (typeof css !== "string" || css === "") continue;
    const list = owners.get(css) ?? [];
    list.push(key);
    owners.set(css, list);
  }
  return owners;
};

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * 运行期引用扫描器：拿**真实候选文件名**做字面量匹配（不做文件名正则猜解）。
 *
 * 之前的实现用 `[A-Za-z0-9_.@/-]+\.css` 抽取产物文本里的 CSS 名字，含 `+`（或其它被排除
 * 字符）的产物名会被截断，于是「文本里明明有完整 URL」的候选仍被判成没人引用。
 * 现在反过来：以候选 basename 为准逐字面量匹配；产品文件名里出现任何字符都不会漏。
 *
 * 逐文本喂入（add），扫描完立即丢文本，不保留整包副本。
 *
 * @param {Iterable<string>} candidateBasenames
 * @returns {{ add: (text: string) => void, hits: () => Set<string>, candidates: string[] }}
 */
export const createLiteralCssReferenceMatcher = (candidateBasenames) => {
  const candidates = [...new Set(candidateBasenames ?? [])].filter(
    (name) => typeof name === "string" && name !== ""
  );
  const hits = new Set();
  if (candidates.length === 0) {
    return { add: () => undefined, hits: () => hits, candidates };
  }
  const pattern = new RegExp(candidates.map(escapeRegExp).join("|"), "g");
  return {
    add: (text) => {
      if (typeof text !== "string" || text === "") return;
      for (const match of text.matchAll(pattern)) hits.add(match[0]);
    },
    hits: () => hits,
    candidates,
  };
};

/**
 * 一次性版本（测试与一次性调用用）：候选文件名在给定文本里出现过就返回它。
 *
 * @param {{ texts: Iterable<string>, candidateBasenames: Iterable<string> }} params
 * @returns {Set<string>}
 */
export const findLiteralCssReferences = ({ texts, candidateBasenames }) => {
  const matcher = createLiteralCssReferenceMatcher(candidateBasenames);
  for (const text of texts ?? []) matcher.add(text);
  return matcher.hits();
};

/**
 * metafile 里所有 CSS 产物的 basename（运行期引用扫描的候选面）。
 *
 * @param {Record<string, any>} outputs
 * @returns {string[]}
 */
export const cssOutputBasenames = (outputs) =>
  Object.keys(outputs ?? {})
    .filter((key) => isCssKey(key))
    .map((key) => basenameOf(key));

/**
 * 计算本构建的 CSS 产物投影。
 *
 * @param {{
 *   outputs: Record<string, any>,
 *   entryCssKey?: string | null,
 *   preserveCssKeys?: Iterable<string>,
 *   runtimeReferencedCssBasenames?: Iterable<string>,
 *   enabled?: boolean,
 * }} params
 * @returns {{
 *   skipped: Set<string>,
 *   kept: Array<{ key: string, reasons: string[] }>,
 *   skippedBytes: number,
 *   policyVersion: number,
 *   entryCssKey: string | null,
 * }}
 */
export const planCssProjection = ({
  outputs,
  entryCssKey = null,
  preserveCssKeys = [],
  runtimeReferencedCssBasenames = [],
  enabled = true,
}) => {
  const all = outputs ?? {};
  const keys = Object.keys(all).sort();
  const runtimeRefs = new Set(runtimeReferencedCssBasenames);
  const explicitPreserve = new Set(preserveCssKeys);
  const importTargets = collectImportTargets(all);
  const bundleOwners = collectCssBundleOwners(all);

  const entryOutput = entryCssKey ? all[entryCssKey] : undefined;
  const entryInputs = new Set(entryOutput ? inputKeys(entryOutput) : []);
  const entryProven =
    enabled &&
    typeof entryCssKey === "string" &&
    entryCssKey !== "" &&
    isCssKey(entryCssKey) &&
    Boolean(entryOutput) &&
    Number(entryOutput?.bytes) > 0 &&
    entryInputs.size > 0;

  const skipped = new Set();
  const kept = [];
  let skippedBytes = 0;

  for (const key of keys) {
    const output = all[key];
    const reasons = [];

    if (!isCssKey(key)) {
      reasons.push(PRESERVE_REASON.NOT_CSS);
    } else if (!enabled) {
      reasons.push(PRESERVE_REASON.DISABLED);
    } else if (key === entryCssKey) {
      reasons.push(PRESERVE_REASON.ENTRY_CSS);
    } else if (explicitPreserve.has(key)) {
      reasons.push(PRESERVE_REASON.EXPLICIT);
    } else if (!entryProven) {
      // 连入口 CSS 都没证明出来时，任何候选都不能证明自己是它的子集。
      reasons.push(PRESERVE_REASON.ENTRY_CSS_UNPROVEN);
    }

    if (reasons.length === 0) {
      if (importTargets.has(key)) reasons.push(PRESERVE_REASON.IMPORT_EDGE);

      const owners = bundleOwners.get(key) ?? [];
      if (owners.length === 0) reasons.push(PRESERVE_REASON.NO_CSS_BUNDLE_OWNER);

      const inputs = inputKeys(output);
      if (inputs.length === 0) {
        reasons.push(PRESERVE_REASON.EMPTY_INPUTS);
      } else if (inputs.some((input) => !entryInputs.has(input))) {
        reasons.push(PRESERVE_REASON.INPUT_OUTSIDE_ENTRY_CSS);
      }

      if (runtimeRefs.has(basenameOf(key))) reasons.push(PRESERVE_REASON.RUNTIME_REFERENCE);
    }

    if (reasons.length === 0) {
      skipped.add(key);
      skippedBytes += Number(output?.bytes) || 0;
    } else {
      kept.push({ key, reasons });
    }
  }

  return {
    skipped,
    kept,
    skippedBytes,
    policyVersion: 1,
    entryCssKey: entryProven ? entryCssKey : null,
  };
};

/**
 * 把被投影掉的产物从 metafile 里摘掉：连同指向它们的 cssBundle 归属一起清掉。
 * 理由：分发链路（预压缩 / 历史 manifest / meta.json 消费方）只应看到真实写盘的产物，
 * 留下「指向不存在文件」的记录会让产物契约校验（assertBunWebBuildContract）失败。
 *
 * 纯函数：不改入参，返回新对象。
 *
 * @param {{ inputs?: Record<string, unknown>, outputs?: Record<string, any> }} metafile
 * @param {Iterable<string>} skippedKeys
 * @returns {{ inputs: Record<string, unknown>, outputs: Record<string, any> }}
 */
export const withoutProjectedOutputs = (metafile, skippedKeys) => {
  const skipped = new Set(skippedKeys ?? []);
  const outputs = {};
  for (const [key, output] of Object.entries(metafile?.outputs ?? {})) {
    if (skipped.has(key)) continue;
    const next = { ...output };
    if (skipped.has(next.cssBundle)) delete next.cssBundle;
    outputs[key] = next;
  }
  return { inputs: { ...(metafile?.inputs ?? {}) }, outputs };
};
