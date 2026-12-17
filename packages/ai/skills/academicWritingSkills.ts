/**
 * Platform-owned academic writing & paper-check built-in skills.
 *
 * Covers two distinct user needs with honest capability boundaries:
 * 1. Text quality itself (`de-ai-writing`): remove mechanical AI phrasing while
 *    preserving domain terminology and factual accuracy.
 * 2. Plagiarism & AIGC-rate reduction (`academic-paraphrase`, `paper-check-loop`):
 *    restructure red-highlighted passages and run a two-layer pre-screen +
 *    user-owned official checker loop without relying on fragile reseller APIs.
 */

import {
  buildSkillDocMarkdown,
  type SkillDocConfig,
} from "./skillDocProtocol";

export const ACADEMIC_WRITING_SKILL_SLUGS = [
  "de-ai-writing",
  "academic-paraphrase",
  "paper-check-loop",
] as const;

export type AcademicWritingSkillSlug =
  (typeof ACADEMIC_WRITING_SKILL_SLUGS)[number];

/** Same FNV-1a deterministic id used by the other builtin skill seeds. */
function deterministicId(prefix: string, seed: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = (h * 0x01000193) >>> 0;
  }
  const suffix = h.toString(36).toUpperCase().padStart(14, "0");
  return (prefix + suffix).slice(0, 26);
}

function normalizeSkillSeed(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function buildAcademicWritingSkillId(
  slug: AcademicWritingSkillSlug,
): string {
  return deterministicId("01SK", normalizeSkillSeed(slug) || slug);
}

export function buildAcademicWritingSkillPageKey(
  userId: string,
  slug: AcademicWritingSkillSlug,
): string {
  return `page-${userId}-${buildAcademicWritingSkillId(slug)}`;
}

const CONFIG_BY_SLUG: Record<
  AcademicWritingSkillSlug,
  { name: string; description: string }
> = {
  "de-ai-writing": {
    name: "学术去AI味",
    description:
      "消除论文与长文中的 AI 模板腔、机械连接词和过度工整的排比结构，提升人类学术阅读自然度，同时严格锁定专业术语与数据事实。支持 light / standard / deep 三档改写，可结合用户个人写作范文。明确区分可读性润色与官方查重检测。",
  },
  "academic-paraphrase": {
    name: "标红段落降重",
    description:
      "针对知网、维普、万方、PaperPass、Turnitin 等查重或 AIGC 检测报告中的标红段落，进行语义等价的句法重组与视角转换（拒绝机械同义词替换），严格保留专业术语、公式、数据与引用关系，并输出事实保真核对清单。",
  },
  "paper-check-loop": {
    name: "论文查重与AIGC闭环",
    description:
      "面向论文终稿自检的“预检-查重-解析标红-降重-复检”工作流：先用本地/沙箱脚本做零成本 AI 特征与自重复量化初筛，再配合用户自有官方查重/AIGC 检测账号完成报告解析与逐段改写闭环，绝不编造检测分数或未经确认提交外部平台。",
  },
};

export function buildAcademicWritingSkillConfig(
  slug: AcademicWritingSkillSlug,
): SkillDocConfig {
  const meta = CONFIG_BY_SLUG[slug];
  return {
    version: "0.1",
    kind: "skill",
    id: buildAcademicWritingSkillId(slug),
    name: meta.name,
    triggerMode: "explicit",
    description: meta.description,
  };
}

const BODY_BY_SLUG: Record<AcademicWritingSkillSlug, string> = {
  "de-ai-writing": `# 学术去AI味（de-ai-writing）

目标：将带有明显机器生成痕迹的学术段落或长文，改写为克制、自然、符合真实研究者表达习惯的文本，同时保证专业事实零漂移。

## 生效范围与档位

- 仅作用于用户指定的段落或前文草稿；不改变讨论大纲、问答或代码解释时的正常表达。
- 默认档位为 **standard**，用户可显式指定：
  - \`light\`：仅清理高频 AI 套话与生硬衔接，保留原句骨架。
  - \`standard\`（默认）：打破机械总分总与对称排比，调整句长节奏，合并空洞过渡句。
  - \`deep\`：在不改变论点与证据的前提下，从研究者第一手论述视角重构段落推进方式。

## 重点消除的 AI 痕迹

1. **高频模板连接词与空洞起手式**
   - 中文：如“值得注意的是”“综上所述”“总而言之”“不可否认”“此外/另外（连续每段开头）”“这一发现不仅……而且……”“为……奠定了坚实基础”。
   - 英文：如 "It is worth noting that", "delve into", "pivotal", "underscore", "tapestry", "moreover / furthermore (repetitive)", "shed light on", "plays a crucial role"。
2. **过度工整的句式对称**
   - 拆解连续三个字数相近的排比短语或固定“首先/其次/最后”机械分点，改为有主次、有长短交替的论述句。
3. **虚浮拔高与过度对冲**
   - 删掉没有新信息量的总结尾句，用具体条件、数据范围或限定对象替代泛泛的“显著提升”“具有重要意义”。

## 风格对齐（可选）

- 若用户提供了 1–2 段自己过往写的论文范文，或上下文已注入个人写作风格记忆，优先贴近用户的句长习惯、第一/第三人称偏好与用词克制度，避免把一种 AI 腔改成另一种 AI 腔。

## 绝对保真红线

- **严禁篡改**：专业术语、模型/算法名、公式符号、实验数字、统计显著性（如 p 值、置信区间）、引用编号与作者年份。
- **严禁编造**：不得凭空补充文献、实验细节或原文未提及的结论。
- 保持输入文本的原始语种（中文保持中文，英文保持英文），除非用户明确要求翻译。

## 输出格式

1. **改写正文**：直接给出可复制的完整改写结果（不要在正文里夹杂解释）。
2. **改动摘要（简洁 3–5 条）**：说明清理了哪些 AI 模板表达、调整了哪类句式节奏，以及锁定未动的关键术语/数据。
3. **诚实边界提示（简短一句）**：本改写面向人类学术可读性与自然度优化，不保证替代或通过知网、维普、Turnitin 等官方查重及 AIGC 检测，终稿请以目标系统实测为准。`,

  "academic-paraphrase": `# 标红段落降重（academic-paraphrase）

目标：针对用户从知网、维普、万方、PaperPass、Turnitin 等报告中复制的标红段落（高重复率或高 AIGC 疑似段），进行语义等价的深度句法重构。

## 核心降重手法（拒绝机械同义词替换）

机械把“提高”换成“增强”、把“方法”换成“手段”会产生生硬病句，且极易在语义相似度或 AIGC 复检中失效。必须优先采用结构级改写：

1. **语态与主语转换**：把“A 通过 B 实现了 C”重构为以研究对象、机制或结果为主语的表达。
2. **逻辑顺序重组**：将“背景 → 方法 → 结果”或“因果正序”调整为“结论先行 + 机制解释”或条件限定前置。
3. **长短句拆合**：把过长的定语堆叠拆成两个干净的短句，或把松散并列句合并为紧凑的因果/转折句。
4. **具体化展开**：在不新增未证实事实的前提下，用原文上下文已给出的具体指标或操作步骤替代抽象概括词。

## 绝对保真红线

- **术语锁定**：学科标准术语、专有名词、法律/政策条文固定表述、公式与变量名必须原样保留。
- **事实锁定**：数值、样本量、时间范围、统计显著性、因果方向（相关 vs 因果）严禁漂移。
- **引用锁定**：原有引用位置（如 \`[12]\`、\`(Author, 2024)\`）必须保留并对应正确论断，严禁编造新引用。
- 若整段属于必须原文引用的定义、定理或法条，明确提醒用户应规范标注直接引用而非强行改写。

## 异构模型复核建议

- 若该段落的初稿由当前同一模型系列生成，在交付改写结果后，可简短提示用户：切换到不同模型系列做一轮交叉改写，通常能进一步打散同源模型的固定用词分布。

## 输出格式

1. **降重后正文**：保持与原文一致的语种和学术正式度，直接可替换使用。
2. **术语与事实保真核对表**：简明列出保留未改的核心术语、关键数值/引用，以及主要句法重构点。
3. **诚实边界**：明确说明结果需提交学校或期刊指定的官方检测系统复检确认，本技能不承诺具体重复率或 AIGC 百分比。`,

  "paper-check-loop": `# 论文查重与AIGC闭环（paper-check-loop）

目标：在不依赖高断流风险的灰色二级查重 API 的前提下，通过“本地/沙箱量化初筛 + 用户自有官方检测平台闭环”两层路径，把论文的「写 → 查 → 解析标红 → 改写 → 复检」跑通。

## 第一层：零成本量化初筛（优先定位高危段）

当用户提交草稿或长文、尚未跑官方付费检测时，先做低成本预筛，避免反复花钱盲测：

- **有沙箱/代码执行能力时**：运行一段轻量 Python 文本体检脚本，按段落输出客观指标：
  1. 高频中英文 AI 模板词命中次数与位置；
  2. 句长均值与标准差（句长方差过低通常意味着节奏过于机械）；
  3. 段落间 n-gram（如连续 8–12 字或 5–7 词）自重复片段；
  4. 连续段落开头结构雷同度。
- **无代码执行能力时**：逐段人工扫描上述 4 项特征，输出按风险排序的“优先修改段落清单”（Top 3–5 段）。
- 明确说明：第一层只是结构与风格体检，**不是**官方查重率或 AIGC 率，严禁据此编造任何百分比分数。

## 第二层：用户自有官方平台检测闭环

需要真实重复率或 AIGC 分数时，坚持走用户自己的官方入口（如知网个人查重、维普、万方/学信网免费额度、PaperPass、腾讯朱雀 AI 检测、学校图书馆 Turnitin 入口）：

1. **前置确认（硬门禁）**：
   - 如需通过浏览器协助打开或操作检测网站，在登录账号、上传论文原文、点击提交检测或产生任何费用/消耗免费额度之前，**必须明确向用户说明操作与费用归属并等待确认**；绝不擅自上传用户论文或代替下单。
2. **解析检测报告**：
   - 支持用户直接粘贴标红段落、上传查重/AIGC 报告（PDF/HTML/截图），或在授权浏览器页面中读取标红结果，提取每一处高危段落及其风险类型（文献重复 vs AIGC 疑似）。
3. **定向改写与收敛**：
   - 文献重复段：按 \`academic-paraphrase\` 的结构级降重规则改写，严格锁定术语、数据与引用。
   - AIGC 疑似段：按 \`de-ai-writing\` 的去模板腔与句长节奏重构规则改写，必要时建议切换异构模型复核。
   - 汇总修改清单后，由用户确认再进行下一轮复检，直到满足目标学校/期刊阈值。

## 诚实与安全边界

- 绝不虚构、估算或伪造任何平台的“预计查重率 / 预计 AIGC 率”。
- 绝不在未读到真实检测报告的情况下声称“已通过查重”或“已达标”。
- 提醒用户注意论文隐私，避免将未发表手稿上传至来源不明的免费野鸡网站。`,
};

export function buildAcademicWritingSkillContentBySlug(
  slug: AcademicWritingSkillSlug,
): string {
  return buildSkillDocMarkdown({
    body: BODY_BY_SLUG[slug],
    skillConfig: buildAcademicWritingSkillConfig(slug),
  });
}
