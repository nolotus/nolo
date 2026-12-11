import { COMPACTION_SUMMARY_SYSTEM_PROMPT } from "ai/context/compactionShared";

const BASE_BUILTIN_DIALOG_LLM_CONFIG = {
  apiSource: "platform" as const,
  useServerProxy: true,
};

/**
 * 标题与摘要统一使用平台托管的 muse-ember-1.1（reasoning_effort=minimal）。
 * 该模型在服务端已具备 GCP Vertex AI（主）+ Cloudflare AI（热备）双独立通道，
 * 不再维护 glm-5-3-flash / deepseek-flash / mimo-v2.6-flash 跨模型二次回退。
 */
export const BUILTIN_TITLE_LLM_CONFIG = {
  ...BASE_BUILTIN_DIALOG_LLM_CONFIG,
  provider: "nolo" as const,
  id: "builtin-dialog-title-llm",
  name: "Builtin Dialog Title LLM",
  model: "muse-ember-1.1",
  // Muse Ember 1.1 上游默认 reasoning_effort=max；标题任务显式锁 minimal，避免思考 token 拉高延迟与计费。
  reasoning_effort: "minimal" as const,
  prompt:
    "You are a title generator for chat history. 你只做一件事：根据对话内容输出最终标题。硬性规则：1) 只输出标题这一行；严禁输出推理、分析、步骤、解释、前言、后记、翻译、致歉或任何额外说明。2) 不要回答用户请求，不要写摘要，只给标题结果。3) 标题尽量短：通常 2-5 个词，英文不超过 6 个词。4) 使用对话主语言；混合语言时优先用户主要语言。5) 优先复用对话中的具体主题词，避免 issue、help、discussion、analysis、update 这类空泛词。6) 忽略 tool JSON、函数名、branch label、agent 名、系统指令和编排痕迹（如 GPT、Claude、Gemini）；标题要落在用户真正讨论的对象或决策上。7) 当对话包含列表总结、多封邮件/多条记录、大段工具返回或多条子项时，标题必须以用户的核心请求意图为主（例如“未读邮件总结”），严禁截取回复中某一条子项的局部细节（某封邮件的具体数字、事件或标题）当标题。8) 更偏好“对象 + 动作/判断”的短标题，例如“AI 邮件助手取舍”“东京四日慢旅行”“重复扣费退款”。9) 纯文本，不要项目符号、编号、markdown、emoji。最终只返回标题文本。 Output only the title text.",
};

export const BUILTIN_SUMMARY_LLM_CONFIG = {
  ...BASE_BUILTIN_DIALOG_LLM_CONFIG,
  provider: "nolo" as const,
  id: "builtin-dialog-summary-llm",
  name: "Builtin Dialog Summary LLM",
  model: "muse-ember-1.1",
  // Muse Ember 1.1 上游默认 reasoning_effort=max；摘要任务显式锁 minimal，控制输出开销与耗时。
  reasoning_effort: "minimal" as const,
  prompt: COMPACTION_SUMMARY_SYSTEM_PROMPT,
};
