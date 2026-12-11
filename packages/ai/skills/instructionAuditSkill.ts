import { buildSkillDocMarkdown, type SkillDocConfig } from "./skillDocProtocol";

export const INSTRUCTION_AUDIT_SKILL_SLUG = "instruction-audit";
export const INSTRUCTION_AUDIT_SKILL_ID = "builtin-instruction-audit-skill-v1";

export function buildInstructionAuditSkillConfig(): SkillDocConfig {
  return {
    version: "0.1",
    kind: "skill",
    id: INSTRUCTION_AUDIT_SKILL_ID,
    name: "指令与 Skill 审阅（instruction-audit）",
    description:
      "基于奥卡姆剃刀第一性原理与 MECE 原则，只读审阅 AGENTS.md / CLAUDE.md、工作流文档与 Skill，定位冲突、重叠、过度确认与误停点，区分有意保障与意外收紧，输出带行号引用与扩权标注的可审阅编辑提案。",
    triggerMode: "explicit",
  };
}

const BODY = `# 指令与 Skill 审阅（instruction-audit）

基于奥卡姆剃刀第一性原理与 MECE 原则，对仓库中的 Agent 指令与 Skill 做只读体检，消除不必要停机、多余确认与重复真源漂移。

## 一、作业硬底线

1. **先只读审阅，未经用户确认绝不改文件**：整轮审计阶段保持工作区干净，先提交可审阅的编辑提案与分批方案，待用户勾选后再在独立分支/worktree 实施。
2. **真读全文，诚实标注边界**：完整读取根 \`AGENTS.md\` / \`CLAUDE.md\`、核心工作流文档（如 \`docs/workflow.md\`）以及与自主性、澄清、批准、完成度直接相关的 \`SKILL.md\`；未逐行读取的附属文件（如 \`references/\`）须明确说明边界，绝不编造已读范围。
3. **保留有意安全保障**：明确区分「有意设置的高风险保障措施」与「意外导致常规工作需要确认的措辞」，不可逆/生产发布/强推/删除红线/付费操作等明确批准要求一律保留。

## 二、第一性原理与 MECE 审阅四维

按互斥且穷尽的四个维度组织发现，优先报告带来最大实际差异的问题（P0 → P1 → P2）：

1. **授权与批准边界**：同一动作是否在多处存在口径冲突（例如持续授权与「操作前先问」并存），或把高风险门禁意外泛化到常规可逆工作。
2. **自主推进与澄清阈值**：是否存在无边界的「宁可多问」「更严格者优先」「简单也不得跳过设计批准」等措辞，导致已明确交办的任务反复停问。
3. **任务完成定义（DoD）与验证闭环**：是否存在不可达条件、测试同步与测试准入冲突、或「完成 / 有明示验证缺口 / 受阻」状态混用。
4. **重复真源与事实漂移**：同一条规则是否在入口文件、流程文档与多个 Skill 中全文复述并已出现过期事实；按奥卡姆剃刀收敛为「单一真源 + 指针」。

## 三、每条问题的交付格式

每条发现必须包含以下 5 项要素：
- **位置与原文引用**：精确到 \`文件:行号\` 或节标题及关键原句；
- **类别判断**：明确标出「有意保障（保留）」或「意外过度收紧 / 冲突 / 重复漂移（建议修）」；
- **行为影响**：说明该措辞如何导致 Agent 误停、要求多余确认、或工作半途而废；
- **最小编辑建议**：给出可直接落地的精简改法（必要时附 diff 草案）；
- **扩权标注**：显式说明该建议是否会扩展 Agent 权限（如「零扩权，仅消歧义」vs「⚠️ 扩大已交办范围内的编码自主权，需 owner 拍板」）。

## 四、收尾结构

1. **有意保障保留清单**：集中列出核查后建议保持不动的硬门禁与原因。
2. **分批落地建议**：
   - **Batch A（零扩权去冲突/去重）**：只修正矛盾措辞、过期事实与重复复述，不改变任何授权边界；
   - **Batch B（需用户拍板的语义变更）**：涉及收窄确认阈值或调整门禁宽窄的条款，逐项供用户裁决。

## Boundaries

- 本 Skill 仅负责指令、规范与 Skill 体系的审阅与精简提案，不替代业务代码审查或安全渗透审计。
- 在用户明确确认具体批次/条目之前，不修改任何仓库文件，不执行 commit 或 push。`;

export function buildInstructionAuditSkillContent(): string {
  return buildSkillDocMarkdown({
    body: BODY,
    skillConfig: buildInstructionAuditSkillConfig(),
  });
}
