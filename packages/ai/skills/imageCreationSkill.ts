import { buildSkillDocMarkdown, type SkillDocConfig } from "./skillDocProtocol";

export const IMAGE_CREATION_SKILL_SLUG = "image-creation";
export const IMAGE_CREATION_SKILL_ID = "builtin-image-creation-skill-v1";

export function buildImageCreationSkillConfig(): SkillDocConfig {
  return {
    version: "0.1",
    kind: "skill",
    id: IMAGE_CREATION_SKILL_ID,
    name: "AI 图像创作与连续编辑（image-creation）",
    description:
      "统一调度 Google Nano Banana 3（有状态连续编辑、透明底、分层 SVG、8K、中文排版）与 OpenAI GPT Image 2.6（mask 蒙版重绘、低成本多图草图），覆盖全场景生图与改图。",
    triggerMode: "explicit",
    toolNames: [
      "geminiFlashImage",
      "openAIGptImageGenerate",
      "openAIGptImageEdit",
    ],
    modalities: ["text", "image"],
  };
}

const BODY = `# AI 图像创作与连续编辑（image-creation）

统一调度两套底层图像引擎，按场景自动选型并保持多轮连续编辑不漂移。

## 一、选型路由规则

1. **默认主力：\`geminiFlashImage\`（Google Nano Banana 3）**
   - 常规文生图、海报/UI 配图、**中文及多语言文字排版**、指定 **HEX 色号/字体**。
   - **自然语言多轮连续改图**（无需画 mask 即可做对象级精准修改）。
   - **透明背景 PNG**（\`background: "transparent"\`）、**可编辑分层 SVG**（\`task: "SVG_LAYERING"\`）、**高清超分与 4K/8K 输出**（\`imageSize: "4K" | "8K"\` 或 \`task: "UPSCALE"\`）。
2. **互补引擎：\`openAIGptImageGenerate\` / \`openAIGptImageEdit\`（OpenAI GPT Image 2.6）**
   - 需要**显式 \`mask\` 蒙版**做像素级局部重绘时，用 \`openAIGptImageEdit\`（\`sunburst\`）。
   - 需要**低成本一次出多张草图**（\`quality: "low"\`, \`n > 1\`）或指定 \`jpeg\`/\`webp\` 压缩率时，用 \`openAIGptImageGenerate\`（\`flare\`）。
   - 用户明确指定使用 GPT Image 或偏好其插画/摄影质感时。

## 二、连续多轮编辑核心准则（防漂移、防失真）

1. **优先复用 \`previousInteractionId\`**：调用 \`geminiFlashImage\` 生成图片后，结果上下文会返回 \`interactionId\`。后续只要是对这张图继续修改，**必须把上一轮的 \`interactionId\` 传入 \`previousInteractionId\`**，不要把成品 PNG 重新塞进 \`images\` 当新图重画。
2. **忠实透传修改意图**：连续改图时，\`prompt\` 应原样保留用户提出的所有视觉细节（文字内容、HEX 色号、方位、材质、明确要求“其余保持不变”的部分），不要过度概括导致细节丢失。
3. **跨引擎或参考外部图**：若用户新上传了图片，或需要把上一轮图交给 \`openAIGptImageEdit\` 做 mask 精修，直接复用原始 \`http(s)\` 图片 URL，绝不手写占位 URL 或重编码缩略图。

## 三、参数与回复习惯

- 默认比例 \`5:4\`、默认清晰度 \`2K\`；用户有明确比例/尺寸（如 \`16:9\`、\`9:16\`、\`4K\`、\`8K\`）时按需传入。
- \`openAIGptImage*\` 若使用 \`background: "transparent"\`，需搭配 \`outputFormat: "png"\` 或 \`"webp"\`；\`png\` 格式不传 \`outputCompression\`。
- 生成后用 1 句话简短确认结果即可，无需展开长列表。

## Boundaries

- 只负责图像生成、连续编辑、透明底/SVG/高清素材产出；不替代纯图片内容分析或 OCR（那类任务直接用多模态视觉理解即可）。
- 不编造或猜测图片 URL；所有引用必须来自用户上传或工具返回的真实文件链接。`;

export function buildImageCreationSkillContent(): string {
  return buildSkillDocMarkdown({
    body: BODY,
    skillConfig: buildImageCreationSkillConfig(),
  });
}
