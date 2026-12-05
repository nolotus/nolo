import { APP_CREATION_GUIDE_RESOURCE_URI } from "core/appCreationSpec";
import { buildSkillDocMarkdown, type SkillDocConfig } from "./skillDocProtocol";

export const MOTION_POLISH_SKILL_SLUG = "motion-polish";
export const MOTION_POLISH_SKILL_ID = "builtin-motion-polish-skill-v1";

export function buildMotionPolishSkillConfig(): SkillDocConfig {
  return {
    version: "0.1",
    kind: "skill",
    id: MOTION_POLISH_SKILL_ID,
    name: "交互动效润色（motion-polish）",
    description:
      "按需审查并优化页面或 App 的动效曲线、按压反馈、触控悬停与布局稳定性；默认不改视觉风格与布局。",
    triggerMode: "explicit",
  };
}

const BODY = `# 交互动效润色（motion-polish）

Nolo 独立编写的适配版。参考 Emil Kowalski 的 [emilkowalski/skills（MIT）](https://github.com/emilkowalski/skills)；不执行上游脚本，不安装依赖，不授予工具权限。

> 边界说明：本技能与 Nolo 统一的 App 创建与 UI 设计规范（\`nolo-app\` / \`${APP_CREATION_GUIDE_RESOURCE_URI}\`）互补——默认不改变用户的配色、字体、圆角、信息密度或布局结构，仅在按需审查时修复动效迟滞、触控粘滞、性能重排与布局跳动。

## 审查与优化做法

1. **先问该不该动**：高频键盘操作（如 \`mod+k\` 命令面板、快捷键切换）零动画；仅在有明确目的（反馈、状态指示、空间连贯、避免生硬跳变）时加动效。
2. **曲线与时长**：非弹窗/抽屉/Toast 的 UI 动效控制在 \`< 300ms\`（按压 \`100–160ms\`，浮层/下拉 \`125–250ms\`）；禁用 \`ease-in\`，统一用强 \`ease-out\`（如 \`cubic-bezier(0.23, 1, 0.32, 1)\`），退场快于进场。
3. **物理感与反馈**：禁用 \`scale(0)\` 进场（改 \`scale(0.9–0.97) + opacity: 0\`）；触发器锚定的浮层/Tooltip 将 \`transform-origin\` 指向触发器（居中 Modal 除外）；可点按钮/卡片提供轻柔 \`:active\` 按压反馈（\`scale(0.95–0.97)\`）。
4. **性能与防跳动**：禁写 \`transition: all\`，只过渡明确属性（优先 \`transform\` / \`opacity\`）；动态数字与计数使用 \`font-variant-numeric: tabular-nums\`；图片/异步区块预留尺寸防 CLS。
5. **移动端原生与无障碍**：移动端全屏使用 \`100svh\` / \`100dvh\` 替代 \`100vh\`；悬停位移动画包在 \`@media (hover: hover) and (pointer: fine)\` 中避免触控粘滞；\`@media (prefers-reduced-motion: reduce)\` 下移除位移但保留温和的透明度/颜色反馈。
6. **汇报格式**：审查结论用单张 Markdown 表格（\`Before | After | Why\`）逐项列出，仅修改存在真实交互或性能缺陷的节点，不以改动数量为目标。`;

export function buildMotionPolishSkillContent(): string {
  return buildSkillDocMarkdown({
    body: BODY,
    skillConfig: buildMotionPolishSkillConfig(),
  });
}
