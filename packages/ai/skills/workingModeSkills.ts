/** Built-in proactive working mode skills; pure methodology docs, no tool grants or dependencies. */
import { buildSkillDocMarkdown, type SkillDocConfig } from "./skillDocProtocol";

export const WORKING_MODE_SKILL_SLUGS = [
  "grill-me",
  "plan",
  "boost",
  "goal",
] as const;

export type WorkingModeSkillSlug = (typeof WORKING_MODE_SKILL_SLUGS)[number];

export function buildWorkingModeSkillId(slug: WorkingModeSkillSlug): string {
  return `builtin-${slug}-skill-v1`;
}

export function buildWorkingModeSkillPageKey(
  userId: string,
  slug: WorkingModeSkillSlug,
): string {
  return `page-${userId}-${buildWorkingModeSkillId(slug)}`;
}

const WORKING_MODES: Record<
  WorkingModeSkillSlug,
  { title: string; description: string; body: string }
> = {
  "grill-me": {
    title: "需求追问澄清",
    description:
      "需求模糊、存在产品取舍或多种合理方案时按需加载：先读仓库后追问，每轮≤3个正交问题并带推荐项，最多2轮拍板。",
    body: [
      "# 需求追问澄清（grill-me）",
      "适用于需求边界不清、存在主观产品取舍或多种高成本实现路径的场景。",
      "1. 先读后问（Read-Before-Grill）：先用只读工具检查仓库代码、配置与文档，凡是代码库或当前环境已经给出答案的事实，绝不反问用户。",
      "2. 只问真正需要用户拍板的决策点（主观产品取舍、优先级、目标范围、外部约束），不问实现细节废话。",
      "3. 使用 `ask_user`（若未预装先 `discoverTools` 加载）结构化提问：每轮 ≤3 个正交问题，每个问题附带清晰选项并标记 `recommended: true` 推荐项与一句理由。",
      "4. 最多 2 轮追问；拿到核心决策后立即收敛方案并推进执行，不把澄清拖成无休止访谈。",
      "",
      "## 边界",
      "纯方法论指导，不授予额外工具或操作权限；不跳过删除、git push、生产发布等平台安全红线。",
    ].join("\n"),
  },
  plan: {
    title: "结构化规划",
    description:
      "多文件改动、架构调整或存在并行/串行依赖时按需加载：精确定位文件与行号、拆分依赖，可逆小改动直行，大改/不可逆改动先审批。",
    body: [
      "# 结构化规划（plan）",
      "适用于跨多文件变更、架构改造或需要拆分并行/串行依赖的任务。",
      "1. 先用只读工具精确定位目标文件、关键符号与行号，核实调用链与测试入口，不凭猜测列计划。",
      "2. 明确写清终点与边界（做完 = … / 不碰 = …）、改动文件清单、验证命令，并区分可并行推进的独立工作与必须串行的依赖步骤。",
      "3. 可逆、低风险、范围明确的任务：简述目标与步骤后直接执行，不询问“要不要先规划/分析”。",
      "4. 不可逆改动、大范围架构重构、破坏性迁移或存在多种高成本路径时：给出精简方案与权衡，通过 `ask_user` 取得批准后再动手。",
      "",
      "## 边界",
      "纯方法论指导，不授予额外工具或操作权限；不跳过删除、git push、生产发布等平台安全红线。",
    ].join("\n"),
  },
  boost: {
    title: "高风险深度攻坚",
    description:
      "涉及鉴权/计费/存储/并发等高风险域，或同类问题连续修复≥2次未收敛时按需加载：多假设对抗验证、免费池独立复核，付费升级先获批。",
    body: [
      "# 高风险深度攻坚（boost）",
      "适用于鉴权/权限、计费/额度、存储/迁移、并发/状态机等高风险域，或同一问题连续修复 ≥2 次仍未收敛的场景。",
      "1. 停止单路径盲修：列出 ≥2 个竞争假设，为每个假设设计可证伪的最小复现或探针验证，用真实证据排除错误根因。",
      "2. 实施修复后，在免费/默认池内进行独立全新上下文（fresh-context）对抗复核，重点审查边界条件、回归面与隐蔽副作用。",
      "3. 若需升级到付费更强模型或高消耗外部验证：先说明已排除假设、预期收益与费用估算，通过 `ask_user` 取得预算批准后再升级；严禁擅自更改当前 agent 的 model/provider。",
      "",
      "## 边界",
      "纯方法论指导，不授予额外工具或操作权限；不跳过删除、git push、生产发布等平台安全红线。",
    ].join("\n"),
  },
  goal: {
    title: "长程目标自治",
    description:
      "需要多阶段持续推进的复杂长程任务按需加载：先通过 ask_user 确认客观验收命令与轮次/额度/时间预算章程，再进入自治闭环。",
    body: [
      "# 长程目标自治（goal）",
      "适用于需要多阶段、多轮验证持续推进的长程任务（如大型迁移、批量重构、端到端交付）。",
      "1. 启动自治循环前，先通过 `ask_user`/显式确认敲定目标章程：",
      "   - 客观可执行的验收命令与完成判据（如具体测试集、构建或校验命令）；",
      "   - 明确的预算上限（最大轮次、积分/费用预算或时间盒）与阶段检查点；",
      "   - 明确范围边界（允许修改的目录与禁止触碰的区域）。",
      "2. 章程获批后按阶段推进，每阶段用真实命令自检验收；触及预算上限、连续阻塞或需求漂移时立即停下汇报并请示。",
      "3. 绝不因目标自治模式豁免安全红线：数据/分支删除、git push、生产发布、外部不可逆写入始终须按平台硬门逐次授权。",
      "",
      "## 边界",
      "纯方法论指导，不授予额外工具或操作权限。",
    ].join("\n"),
  },
};

export function buildWorkingModeSkillConfig(
  slug: WorkingModeSkillSlug,
): SkillDocConfig {
  const mode = WORKING_MODES[slug];
  return {
    version: "0.1",
    kind: "skill",
    id: buildWorkingModeSkillId(slug),
    name: `${mode.title}（${slug}）`,
    triggerMode: "recommended",
    description: mode.description,
  };
}

export function buildWorkingModeSkillContentBySlug(
  slug: WorkingModeSkillSlug,
): string {
  return buildSkillDocMarkdown({
    body: WORKING_MODES[slug].body,
    skillConfig: buildWorkingModeSkillConfig(slug),
  });
}
