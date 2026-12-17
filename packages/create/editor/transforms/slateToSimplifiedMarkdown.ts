import {
  slateToRenderMarkdown,
  type RenderMarkdownOptions,
} from "./slateToRenderMarkdown";

export type SimplifiedMarkdownOptions = RenderMarkdownOptions;

/**
 * 把 Slate 转成给 AI / 工具消费的 markdown 文本。
 *
 * 目标：
 * - 保留结构信息，让模型和工具容易读。
 * - 保持 mention 等关键语义可逆。
 *
 * 非目标：
 * - 不保证展示侧完全复刻编辑器视觉。
 * - 不作为只读渲染缓存；展示侧请用 `slateToRenderMarkdown`。
 */
export function slateToSimplifiedMarkdown(
  nodes: any[],
  options: SimplifiedMarkdownOptions = {}
): string {
  return slateToRenderMarkdown(nodes, options);
}
