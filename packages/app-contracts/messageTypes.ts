// Shared message & UI option contract types (zero upward package dependencies).

export type OpenAIImageUrl =
  | `http${string}`
  | `https${string}`
  | `data:image/${string};base64,${string}`;

export interface OpenAIImageContent {
  type: "image_url";
  image_url: {
    url: OpenAIImageUrl;
    detail?: "low" | "high" | "auto";
  };
  google_native?: {
    inlineData?: {
      mimeType: string;
      data: string;
    };
    thoughtSignature?: string;
  };
}

export type UiOptionSource = "agent_menu" | "llm" | "system" | "tool";

export interface UiOptionMeta {
  /** 选项来源：Agent 配置 / LLM 建议 / 系统内置 / Tool 生成 */
  source?: UiOptionSource;
  /** 可选描述：用于 tooltip 或 hover 展示的详细说明 */
  description?: string;
}

/**
 * 一条消息下方的可点击选项（Agent 菜单 / quick reply / Tool 提示等）
 * - 显示给用户的是 label
 * - 发给 LLM 的是 userMessage（如果不写则使用 label）
 */
export interface UiOption {
  /** 选项自身的稳定 ID（和 message.id 不同） */
  id: string;
  /** 按钮上的文案（用户可见） */
  label: string;
  /** 点击后要发给 LLM 的“等价人话”，不填则默认用 label */
  userMessage?: string;
  /** 附加元信息（目前轻量使用，后续可以扩展） */
  meta?: UiOptionMeta;
}
