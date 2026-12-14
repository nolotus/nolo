// Claude 特定的类型定义
export type ClaudeContent = Array<
  | {
      type: "text";
      text: string;
    }
  | {
      type: "image";
      source: {
        type: "base64";
        media_type: string;
        data: string;
      };
    }
>;
