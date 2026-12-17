import type { EmptyAssistantFallbackReason } from "./emptyAssistantRepair";

export type AgentRuntimeMode = "local" | "server";
export type AgentRuntimeHost = "cli" | "desktop" | "web" | "server";
export type AgentRuntimeRequestedMode = "auto" | AgentRuntimeMode;

export const AGENT_RUNTIME_MESSAGE_ROLES = ["system", "user", "assistant", "tool"] as const;

export type AgentRuntimeMessageContent =
  | string
  | Array<
      | { type: "text"; text: string }
      | {
          type: "image_url";
          image_url: { url: string };
          google_native?: {
            inlineData: {
              mimeType: string;
              data: string;
            };
            thoughtSignature?: string;
          };
        }
    >
  | null;

export interface ResponsesEncryptedReasoningItem {
  id?: string;
  encrypted_content: string;
}

export interface AgentRuntimeToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
  /**
   * Gemini 3.5 家族要求回放 functionCall 时携带真实的 thoughtSignature，
   * 否则返回 400 或空响应。由 antigravity CCA provider 在流式响应中捕获，
   * 随消息记录持久化，回放时原样带回（缺失时才回退哨兵）。
   */
  thought_signature?: string;
  extra_content?: { google: { thought_signature: string } };
}

/** Internal-only ownership marker; symbols never enter provider JSON or persisted records. */
export const AGENT_PROMPT_IN_MESSAGES = Symbol("agent-prompt-in-messages");

/** Only locally assembled system messages own the configured prompt. Never infer from prose. */
export function hasAssembledAgentPrompt(messages: readonly unknown[]): boolean {
  return messages.some((raw) => {
    if (!raw || typeof raw !== "object") return false;
    const message = raw as Record<PropertyKey, unknown>;
    return message.role === "system" && message[AGENT_PROMPT_IN_MESSAGES] === true;
  });
}

export interface AgentRuntimeChatMessage {
  /** Durable dialog message identity, when loaded from persisted history. */
  id?: string;
  /** CLI receipt admission time; persisted separately from its stable identity. */
  cliHistoryOrder?: number;
  role: (typeof AGENT_RUNTIME_MESSAGE_ROLES)[number];
  content: AgentRuntimeMessageContent;
  /** Internal compaction projection. Only the active discovery adapter consumes it. */
  compactedToolLoading?: import("./toolDiscovery").ToolLoadingReferences;
  /** Internal system-prompt boundary used by explicit-cache providers. */
  stable_prefix_chars?: number;
  /** Internal ChatGPT OAuth metadata, not an upstream message field. */
  agent_prompt_in_messages?: true;
  /** Internal provenance: buildMessages already included the configured agent prompt. */
  [AGENT_PROMPT_IN_MESSAGES]?: true;
  /**
   * 宿主内部提醒标记（如连续工具调用轮次预算预警、分工护栏、子任务软预算提醒）。
   * 这类消息以 `role: "user"` 走 append-only 路径注入以保前缀缓存，读取历史、
   * 生成对话标题或检测派发意图时必须与真实用户输入区分，发往 provider 前剥离。
   */
  internalNotice?: true;
  /**
   * Provider-visible replacement for a durable message body. The complete
   * `content` remains the source of truth; local runtime history projection
   * uses this reference and removes the field before sending it to a provider.
   */
  context_reference?: AgentRuntimeMessageContent;
  tool_call_id?: string;
  /** Internal tool output payload retained across persisted-history reads. */
  toolPayload?: unknown;
  tool_calls?: AgentRuntimeToolCall[];
  /** 工具名：tool 行的语义字段，落库 / 回读 / 折叠头显示都依赖它。 */
  toolName?: string;
  /**
   * 消息创建时间（epoch ms）。仅用于判断「距上次活动多久」——隔了很久再继续的
   * 对话，provider 前缀缓存必然已过期，那一轮无论如何都要全量重发，
   * 因此是触发压缩最划算的时刻（见 localAutoCompaction 的 cold-resume 判定）。
   */
  createdAt?: number;
  tool_result_metadata?: Record<string, unknown>;
  reasoning_content?: string;
  /**
   * Responses API 无状态加密思考项（`include: ["reasoning.encrypted_content"]`）。
   * 仅由原生 Responses wire 在多轮工具循环中回放，不进入 Chat Completions 负载。
   */
  reasoning_items?: ResponsesEncryptedReasoningItem[];
  /**
   * web 思考折叠可读的思考内容（web Message 模型只渲染 thinkContent，
   * 不读 reasoning_content）。仅在截断兜底时由运行时附加 reasoning 尾部
   * （带 marker、clip 到 2000 字符）；完整思维链始终走 reasoning_content。
   * 回读映射（dialogMessageRecordToAgentRuntimeMessage）刻意不还原此字段，
   * 避免混入下一轮 provider 请求。
   */
  thinkContent?: string;
  agentKey?: string;
  agentName?: string;
}

/**
 * Turn-boundary injection payload: legacy plain text (internal wakeups), a
 * structured user message (queued user batches admitted mid-turn), or a
 * deferred-commit user message. The `cliMessageId` lets the save path keep the
 * durable pending record instead of writing a duplicate message.
 *
 * The deferred-commit variant carries the receipt write (`commit`) and its
 * inverse (`rollback`). The loop only commits at the request boundary, after
 * the final abort check and immediately before the provider dispatch, so an
 * abort before that point leaves the message retained in the queue with no
 * receipt (re-sendable) instead of a false `requested` marker.
 */
export type LocalTurnInjection =
  | string
  | (AgentRuntimeChatMessage & { cliMessageId?: string })
  | {
      messages: Array<AgentRuntimeChatMessage & { cliMessageId?: string }>;
      commit: () => Promise<void>;
      rollback: () => Promise<void>;
    };

/**
 * Durable continuation identity for the OpenAI Responses wire.
 *
 * This is deliberately separate from usage.audit `provider_response_ids`:
 * only the latest response for the same provider/model can be used as the
 * next turn's `previous_response_id`.
 */
export interface ResponsesConversationState {
  provider: string;
  model: string;
  responseId: string;
}

export type AgentRuntimeOutputBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string }
  | {
      type: "toolCall";
      toolCall: AgentRuntimeToolCall;
      /**
       * 已填充 = provider 流内已执行（如 Cursor exec 通道），localLoop 不得重跑 executeTool。
       */
      result?: { content: string; metadata?: Record<string, unknown> };
    };

export type RuntimeProviderFailure = {
  /** Human-readable message suitable for runtime error persistence. */
  message: string;
  /** Whether the runtime may retry this provider failure. */
  retryable: boolean;
};

export type ToolDiscoveryResult = { callId: string; content: string };

export interface AgentRuntimeResult {
  /** Host loop termination, not provider finish_reason. Missing means unknown. */
  stopReason?: "done" | "pending" | "handoff" | "timeout" | "error" | "aborted";
  content: string;
  model: string;
  provider?: string;
  /** Actual upstream identity used for per-call billing; provider remains product identity. */
  billingProvider?: string;
  billingModel?: string;
  /** Per-provider-call usage, retained when a run switches upstream providers. */
  billingSegments?: Array<{
    provider: string;
    model: string;
    usage: Record<string, any>;
  }>;
  inputPrice?: number;
  outputPrice?: number;
  usage?: Record<string, any>;
  responsesState?: ResponsesConversationState | null;
  trace?: AgentRuntimeChatMessage[];
  tool_calls?: AgentRuntimeToolCall[];
  /** Discovery results paired with tool calls that need a continuation. */
  toolDiscoveryResults?: ToolDiscoveryResult[];
  /** Hosted discovery completed in a terminal response. Journal before the final answer. */
  completedToolDiscovery?: Array<{ call: AgentRuntimeToolCall; content: string }>;
  reasoning_content?: string;
  /**
   * Responses API 无状态加密思考项（`include: ["reasoning.encrypted_content"]`）。
   * 仅由原生 Responses wire 在多轮工具循环中回放，不进入 Chat Completions 负载。
   */
  reasoning_items?: ResponsesEncryptedReasoningItem[];
  /** Generic terminal provider failure used by local/server control flow. */
  runtimeProviderFailure?: RuntimeProviderFailure;
  runtimeToolNames?: string[];
  runtimeToolSurface?: unknown;
  toolCallCount?: number;
  /**
   * Provider 报告的本次 LLM 调用收尾原因（OpenAI chat.completions 语义）。
   * 典型值："stop"（正常说完）、"length"（撞输出 token 上限被砍断）、
   * "tool_calls"（要求调工具）、"content_filter"。
   *
   * 多轮工具循环里只有最后一轮的值有意义，由 localLoop 透出顶层。
   * 消费方据此区分"话说了一半"与"正常结束"，**不**改变控制流。
   */
  finish_reason?: string;
  /**
   * 流是否收到了收尾元数据帧（usage）。
   *
   * 空轮诊断此前只能靠「没有 finish_reason 就当流被切断」，但确实存在从不发
   * finish_reason 的上游——OpenCode Go 的 gpt-5.6-luna 全程 null，也不发
   * `[DONE]`，只在最后给一个 usage 帧。对这类 provider，缺 finish_reason 是常态，
   * 不是故障，误报成「上游响应流被中断」会把排查方向带偏。
   * 收到收尾帧即证明流走完了，此时空轮应判为 empty_completion。
   */
  stream_complete?: boolean;
  /**
   * 流确实在吐完部分正文后断掉（干净 EOF 但既无 finish_reason、也无收尾帧）。
   *
   * 与 `stream_complete` 互斥（reader 侧 `streamTruncated = !streamComplete`）。
   * 目前结算层不直接消费它——判定走 `finishReason` / `streamComplete`
   * （见 emptyAssistantRepair）——它作为**流完整性证据**原样透传，供诊断与
   * 后续消费者区分「健康流」与「真截断」，避免靠 `!stream_complete` 反推。
   */
  stream_truncated?: boolean;
  /**
   * 模型输出流中检测并拦截了伪造/泄露的内部工具协议片段（如 ChatML / to=functions）。
   * 仅用于遥测与状态标识，模型正常正文保留，伪协议未执行。
   */
  leaked_protocol_intercepted?: boolean;
  /** 本次请求工具定义（name+schema）短哈希，仅供缓存遥测。 */
  toolsHash?: string;
  /**
   * Canonical 有序 block 输出序列（text/thinking/toolCall 交错）。
   * provider 有此序列时通过 output 返回，localLoop 按 block 消费。
   * OpenAI 兼容 provider 不设此字段（content + tool_calls 扁平模型足够）。
   */
  output?: AgentRuntimeOutputBlock[];
  /** Set when a turn is persisted after a provider/runtime failure. */
  error?: boolean;
  errorMessage?: string;
  /**
   * 空轮/截断兜底标记（server loop 与 CLI localLoop 共用，同一字段名保证
   * 两侧消费方语义一致）。本轮在空轮判定后走了诊断文案兜底（或半截输出
   * 截断告警）时的成因。只如实陈述，不决定成败：交互侧照常显示文案；
   * 上层（后台 run 编排者 / CLI 子 run 结算）据它决定是否结算为 failed。
   * 无此字段 = 正常轮。
   *
   * 注意：ok_with_warning（半截输出截断，正文保留）也会带此标记，
   * 但那种情况下 emptyAssistantOutputUsable=true，结算层须区别对待。
   */
  emptyAssistantFallbackReason?: EmptyAssistantFallbackReason;
  /**
   * 带 emptyAssistantFallbackReason 但正文完整可用（ok_with_warning 分支）。
   *
   * 起因：ok_with_warning（有可见正文、只缺 finish_reason 收尾帧，部分上游
   * 从不发该帧）与 fallback（真的没拿到输出）共用 reason="stream_truncated"，
   * 上层只看 reason 就把有完整正文的正常轮次也结算为 failed。实测表现为
   * review 子任务完整输出结论后仍被判 failed/exitCode=1，使「run 成功与否」
   * 这一信号对自动化闸门不可用。
   */
  emptyAssistantOutputUsable?: boolean;
  /** 兜底/告警发生时，本轮是否已用过一次 repair（观测字段，不影响行为）。 */
  emptyAssistantRepairUsed?: boolean;
  policyState?: unknown;
  latencyProfile?: {
    totalMs: number;
    llmRequestCount: number;
    llmWaitMs: number;
    llmJsonParseMs: number;
    toolExecutionMs: number;
    timeToFirstAssistantMs?: number;
    timeToFirstToolResultMs?: number;
    endedAt: number;
  };
}

export type AgentRuntimeDecisionInput = {
  requestedMode?: AgentRuntimeRequestedMode;
  syncRequested?: boolean;
  host?: AgentRuntimeHost;
  hasLocalAgentConfig: boolean;
  hasLocalProvider: boolean;
  hasLocalPersistence: boolean;
  missingLocalCapabilities?: string[];
  requiresServer?: boolean;
  serverFallbackAvailable: boolean;
};

export type AgentRuntimeWorkspaceMode = "none" | "current" | "lease";

export type AgentRuntimeShellPolicy = {
  enabled?: boolean;
  /** "worktree"（自动任务 worktree runtime）已于 7edd430bd 移除，字面量保留仅作协议兼容；
   *  当前无消费者，生效开关是 enabled。 */
  mode?: "off" | "worktree";
  commandPolicy?: "denylist" | "allowlist" | "approval";
  networkPolicy?: "default-deny" | "allowed" | "approval";
  /** Web-hosted shell only; exact DNS domains and their subdomains. */
  allowedEgressDomains?: string[];
  /** Web-hosted shell only; names in the authenticated user's hosted secret store. */
  allowedSecrets?: string[];
  maxWorkspaceBytes?: number;
  maxOutputBytes?: number;
};

export type AgentRuntimeGitPolicy = {
  canCommit?: boolean;
  canPushAlpha?: boolean;
  canMergeMain?: boolean;
};

export type AgentRuntimeAuditPolicy = {
  logToolCalls?: boolean;
  logShellCommands?: boolean;
  writeToDialog?: boolean;
  writeToTask?: boolean;
};

export type AgentRuntimeIsolationPolicy = {
  mode?: "none" | "os-sandbox" | "container" | "gvisor" | "microvm" | "dedicated-vm";
};

export type AgentRuntimeToolPolicy = {
  version?: 1;
  mode?: "read_only";
  blockedToolNames?: string[];
  allowedToolNames?: string[];
  /** Monotonic execution-layer environment variable denylist (scrubbed from child processes). */
  deniedEnvVars?: string[];
  /** Monotonic execution-layer subagent dispatch denylist (enforced in startAgentRun). */
  deniedAgentPatterns?: string[];
  agentTools?: string[];
  runtimeTools?: string[];
  workspace?: {
    mode?: AgentRuntimeWorkspaceMode;
    /** Explicit roots visible to this runtime. Empty means no configured read roots. */
    readableRoots?: string[];
    writableRoots?: string[];
    cwd?: string;
  };
  shell?: AgentRuntimeShellPolicy;
  isolation?: AgentRuntimeIsolationPolicy;
  git?: AgentRuntimeGitPolicy;
  budget?: {
    dailyUsdLimit?: number;
    maxRunSeconds?: number;
  };
  audit?: AgentRuntimeAuditPolicy;
};

export type AgentRuntimeDecision = {
  mode: AgentRuntimeMode;
  runnable: boolean;
  reason: string;
  missingLocalCapabilities: string[];
  syncAfterRun: boolean;
};

export type AgentRuntimeContextUsageRecord = {
  inputTokens?: number;
};

