import type { AgentRuntimeMessageContent } from "./types";

/**
 * 空 assistant 回复修复协议常量与纯逻辑判定。
 *
 * 抽离为独立模块，确保前端 web 打包 / esbuild (platform: "browser")
 * 引入 repair prompt 时，不会意外带入 localLoop 及其 Node 原生模块依赖（child_process, fs, path）。
 */

/**
 * 空轮修复提示。工具相关措辞必须与声明边界一致：模型空轮的常见根因之一是
 * 试图调用「未在本次请求中声明」的工具——上游（如 antigravity）会把这种
 * functionCall 静默剥掉、返回 STOP + 空正文。若此时还笼统鼓励「直接输出
 * tool_calls」，模型只会反复重发那个注定被剥掉的调用，直至熔断（2026-09-08
 * 生产实证：分享 agent tools:[] 场景，指名调用未声明的 listDir/bash 必现）。
 * 因此提示必须钉死边界：只能用已声明的工具，缺工具就用文字说明能力边界。
 */
export const EMPTY_ASSISTANT_REPAIR_PROMPT =
  "请给出明确的文字回答或执行下一步：如果任务已完成，请直接总结结果；如果需要调用工具，只能调用本次请求中已声明的工具——你想用的工具不在声明列表中时，不要尝试调用它，直接用文字说明该能力当前不可用。请切勿返回空内容。";
export const EMPTY_ASSISTANT_FALLBACK_MESSAGE =
  "模型连续返回空消息，当前任务未完成。请重试当前步骤，或给出更具体的修改范围。";

/**
 * length 截断兜底文案。服务端 loop 经 agent-runtime 复用本常量（loopMessageExtract.ts）：
 * finish_reason === "length" 时不再重试，直接以此文案结束，给用户一个明确诊断，而不是空串。
 *
 * "length" 有两种上游成因，文案必须同时覆盖：输出撞 max_tokens，以及输入上下文
 * 超出模型窗口（Anthropic model_context_window_exceeded 也映射为 length）。
 * 只提「提高输出上限」会把上下文超窗的排查方向带偏。
 */
export const LENGTH_TRUNCATED_FALLBACK_MESSAGE =
  "输出达到长度上限被截断，或上下文已超出模型窗口。建议缩短任务、压缩或新开对话，或提高输出上限。";

/**
 * 上游流被中途切断（而不是模型真的没话说）时的文案。服务端 loop 经
 * agent-runtime 复用本常量（loopMessageExtract.ts）。
 *
 * 判据是「完全没有 finish_reason」：健康的 OpenAI 兼容流最后一个 chunk 必带它，
 * 拿不到就说明流在收尾前就断了。实测过两种成因：代理侧把整个 fetch 连同正在
 * 流式返回的 body 一起 abort（已在 providerGateway 修掉），以及上游自己提前
 * 关闭连接。两者对客户端的表征相同，且都会伪装成「模型返回空内容」。
 */
export const STREAM_TRUNCATED_FALLBACK_MESSAGE =
  "上游响应流在收尾前被中断（未收到结束标记），本轮输出不完整。请重试当前步骤。";

export const REPETITION_LOOP_FALLBACK_MESSAGE =
  "检测到模型陷入重复输出死循环，已自动熔断终止当前任务。";

export const STAGNANT_TOOL_CALLS_FALLBACK_MESSAGE =
  "检测到连续多次相同工具调用且无实质进展，已自动熔断终止当前任务。";

/**
 * 前三个值是 provider 返回形态的成因，server loop 与 CLI 共用。
 *
 * 后两个（repetition_loop / stagnant_tool_calls）是 CLI 侧 progressGuard 熔断
 * 的产物，server 路径不可达——复用本枚举只为直接拿到 fallback 文案。这构成
 * 一处跨层语义泄漏（server 的类型里出现了它永远不会产生的值），与
 * docs/archive/handoff/2026-08-27-async-task-agents-archive.md 12.7 讨论的
 * 问题同类。
 *
 * TODO(独立 PR)：把 ProgressGuardVerdict.reason 改为 CLI 本地的
 * LoopStallReason，在 localLoop 内映射到本枚举（仅用于取文案），使本类型恢复
 * 为纯 provider 语义。本次不做以免 PR 范围膨胀，且属纯重构无行为收益。
 */
export type EmptyAssistantFallbackReason =
  | "empty_completion"
  | "length_truncated"
  | "stream_truncated"
  | "repetition_loop"
  | "stagnant_tool_calls";

/**
 * reasoning-only 空轮允许的最大 repair 次数。reasoning 模型（如 deepseek-v4-flash）
 * 在长期 loop 中可能出现「只输出思考、没落正文也没调工具」的轮次。这不是静默失败
 * （模型确实在思考），值得给它几次引导（请输出正文/tool_calls），但必须有上限，防止
 * 模型反复只思考造成死循环。
 */
export const MAX_REASONING_ONLY_REPAIRS = 2;

export function resolveEmptyAssistantOutcome(args: {
  hasToolCalls: boolean;
  hasVisibleOutput: boolean;
  repairUsed: boolean;
  finishReason?: string;
  /**
   * 流收到了收尾元数据帧。有这个证据时它压过「缺 finish_reason」的推断——
   * 见 AgentRuntimeResult.stream_complete：确实存在从不发 finish_reason 的上游。
   */
  streamComplete?: boolean;
  /**
   * 该轮是否产生了 reasoning_content（有思考过程）。reasoning-only 且无正文/工具时，
   * 说明模型在思考但没落正文——区别于「真·空轮」（连思考都没有）的静默失败。
   */
  hasReasoning?: boolean;
  /**
   * reasoning-only 空轮累计已 repair 的次数。达到 MAX_REASONING_ONLY_REPAIRS 后
   * 不再 repair，走向 fallback，避免死循环。
   */
  reasoningRepairCount?: number;
}):
  | { kind: "ok" }
  | { kind: "ok_with_warning"; reason: "stream_truncated" }
  | { kind: "repair" }
  | { kind: "fallback"; reason: EmptyAssistantFallbackReason } {
  // 半截输出截断：有可见正文、但既无 finish_reason 也无收尾帧——流在吐出部分
  // 正文后被切断。不再静默判 ok（用户拿到半截代码而平台零告警的事故形态）。
  // 条件缺一不可：
  //   - 正常流（finishReason="stop" 或有 streamComplete）绝不落入；
  //   - 带 tool_calls 的轮次不落入——工具轮之后循环还会继续，成功判定发生在
  //     终轮（无工具调用的那一轮）；这也使 server 与 CLI 的可达域完全一致
  //     （CLI 仅在无 tool_calls 时调用本判定）。
  // reason 复用既有 "stream_truncated" 枚举值，不新增 SSE/CLI 不可达值
  // （跨层语义泄漏教训见本文件 EmptyAssistantFallbackReason 的 TODO）。
  if (
    args.hasVisibleOutput &&
    !args.hasToolCalls &&
    !args.finishReason &&
    !args.streamComplete
  ) {
    return { kind: "ok_with_warning", reason: "stream_truncated" };
  }
  if (args.hasToolCalls || args.hasVisibleOutput) return { kind: "ok" };
  // 长度截断：模型输出被截断（可能在思考阶段就被截断），无法靠 repair 补救 → fallback。
  if (args.finishReason === "length") return { kind: "fallback", reason: "length_truncated" };
  // 流截断：完全没有 finish_reason（健康的 OpenAI 兼容流最后一个 chunk 必带它）。
  // 这是传输层故障而非「模型想不出正文」，repair 一次（瞬时故障重试），仍截断则 fallback
  // stream_truncated。不受 reasoning 影响。
  if (!args.finishReason && !args.streamComplete) {
    if (!args.repairUsed) return { kind: "repair" };
    return { kind: "fallback", reason: "stream_truncated" };
  }
  // 到这里：流正常完成（有 finishReason 或 streamComplete）但无正文/无工具。
  // reasoning-only 空轮：模型有思考但没落正文/工具，属「有过程无结果」，
  // 给它可计数的 repair（提示输出正文/tool_calls），达到上限后 fallback，防死循环。
  // 真·空轮不受影响。
  if (args.hasReasoning && (args.reasoningRepairCount ?? 0) < MAX_REASONING_ONLY_REPAIRS) {
    return { kind: "repair" };
  }
  if (!args.repairUsed) return { kind: "repair" };
  return { kind: "fallback", reason: "empty_completion" };
}

/**
 * 成因 → 用户可见文案。三种成因各自指向不同的排查方向，
 * 退化成同一句会把方向带偏，所以这里是唯一的映射点。
 */
export function resolveEmptyAssistantFallbackMessage(
  reason: EmptyAssistantFallbackReason,
): string {
  if (reason === "length_truncated") return LENGTH_TRUNCATED_FALLBACK_MESSAGE;
  if (reason === "stream_truncated") return STREAM_TRUNCATED_FALLBACK_MESSAGE;
  if (reason === "repetition_loop") return REPETITION_LOOP_FALLBACK_MESSAGE;
  if (reason === "stagnant_tool_calls") return STAGNANT_TOOL_CALLS_FALLBACK_MESSAGE;
  return EMPTY_ASSISTANT_FALLBACK_MESSAGE;
}

const DEGENERATE_CLOSING_BRACKET_FRAGMENT_RE = /^[}\])]+$/;
const MAX_DEGENERATE_FRAGMENT_CHARS = 4;

/**
 * 识别上游流/JSON 工具调用收尾抖动产生的畸形孤立右闭合符号残片（如 `}`、`}}`、`]`、`})`）。
 *
 * 2026-11-18 生产实证（run-2026-11-17T17-31-13-802Z-10ml2u / sl5jre）：
 * 上游在多轮工具循环后返回 `content: "}"`、`tool_calls: []`、`finish_reason: "stop"`。
 * 严格限定为「去空白后仅 1..4 字符，且全部由孤立右闭合括号构成（`}`/`]`/`)`）」，
 * 不含任何字母、数字、汉字、分隔标点（`,`/`;`/`:`）或左开括号（`{`/`[`/`(`），
 * 确保 `"0"`、`"ok"`、`"是"`、`"{}"`、`","`、`";"`、`":"` 等合法短回复零误伤。
 */
export function isDegenerateClosingBracketFragment(
  text: string | null | undefined,
): boolean {
  if (typeof text !== "string") return false;
  const compact = text.replace(/\s+/g, "");
  return (
    compact.length >= 1 &&
    compact.length <= MAX_DEGENERATE_FRAGMENT_CHARS &&
    DEGENERATE_CLOSING_BRACKET_FRAGMENT_RE.test(compact)
  );
}

/** assistant 是否产生了可见输出（文本/图片）。tool_calls 由调用方单独判定。
 *  reasoning_content 不算可见输出——与服务端 loopMessageExtract.hasAssistantVisibleOutput 一致：
 *  reasoning-only 且无 tool_calls 视为空轮，走 repair/fallback，避免用户只看到空串。 */
export function hasAssistantVisibleOutput(
  content: AgentRuntimeMessageContent,
): boolean {
  if (typeof content === "string") {
    const trimmed = content.trim();
    return trimmed.length > 0 && !isDegenerateClosingBracketFragment(trimmed);
  }
  if (!Array.isArray(content)) return false;
  return content.some((part) => {
    if (part?.type === "text") {
      const text = String(part.text ?? "").trim();
      return text.length > 0 && !isDegenerateClosingBracketFragment(text);
    }
    if (part?.type === "image_url") {
      const url = part?.image_url?.url;
      return typeof url === "string" && url.trim().length > 0;
    }
    return false;
  });
}

export const LENGTH_TRUNCATED_REASONING_MARKER = "[length_truncated_reasoning_tail]";
/**
 * stream_truncated 专属 marker（而非复用 length 的 marker）：
 * 两者成因不同——length 是模型撞输出上限，stream 是上游传输层断流。
 * run 日志 / 复盘检索按 marker 归因，混用会把排查方向带偏（K3 事故即断流，
 * 若打上 length marker 会被误读为输出上限问题）。裁剪与格式化逻辑与 length
 * 版本共用同一段实现，不存在逻辑分叉。
 */
export const STREAM_TRUNCATED_REASONING_MARKER = "[stream_truncated_reasoning_tail]";
export const MAX_TRUNCATED_REASONING_CHARS = 2000;

function formatReasoningTailWithMarker(
  reasoning_content: string | undefined | null,
  marker: string,
  maxChars: number,
): string | null {
  if (typeof reasoning_content !== "string") return null;
  const trimmed = reasoning_content.trim();
  if (trimmed.length === 0) return null;
  const tail = trimmed.length > maxChars ? trimmed.slice(-maxChars) : trimmed;
  return `[nolo] ${marker}\n${tail}`;
}

/**
 * 当模型因 length 截断导致正文一行未落（reasoning-only 被截断）时，
 * 提取已有思考过程的尾部（clip 到约 2000 字符）并带上可识别标记，
 * 供运行时写入 run 日志以便编排者/宿主复盘与提取审查结论。
 */
export function formatLengthTruncatedReasoningTail(
  reasoning_content: string | undefined | null,
  maxChars = MAX_TRUNCATED_REASONING_CHARS,
): string | null {
  return formatReasoningTailWithMarker(reasoning_content, LENGTH_TRUNCATED_REASONING_MARKER, maxChars);
}

/**
 * stream_truncated（上游断流）版本的 reasoning 尾部提取。断流轮的思考往往正是
 * 最该留存的（长思考后断流），机制与 length 版本对齐，仅 marker 不同。
 */
export function formatStreamTruncatedReasoningTail(
  reasoning_content: string | undefined | null,
  maxChars = MAX_TRUNCATED_REASONING_CHARS,
): string | null {
  return formatReasoningTailWithMarker(reasoning_content, STREAM_TRUNCATED_REASONING_MARKER, maxChars);
}

/**
 * 截断类 fallback 成因 → reasoning 尾部日志。server loop 与 CLI localLoop 的
 * fallback 分支统一经此取尾部，保证两侧落盘机制一致；其它成因返回 null。
 */
export function resolveTruncatedReasoningTailLog(
  reason: EmptyAssistantFallbackReason | undefined,
  reasoning_content: string | undefined | null,
): string | null {
  if (reason === "length_truncated") {
    return formatLengthTruncatedReasoningTail(reasoning_content);
  }
  if (reason === "stream_truncated") {
    return formatStreamTruncatedReasoningTail(reasoning_content);
  }
  return null;
}

export const HOLLOW_TOOL_INTENT_REPAIR_PROMPT =
  "Do not narrate an intended tool call without actually invoking it. Call the required tool now, or provide the complete verified answer directly.";

const HOLLOW_TOOL_INTENT_EN_RE =
  /^(?:(?:sure|okay|ok|alright|got it)[!.,]?\s+)?(?:(?:i(?:'ll| will|'m going to| am going to|'m| am)|let me|going to)\s+(?:(?:first|quickly|now|go ahead and)\s+)?)?(?:read(?:ing)?|check(?:ing)?|inspect(?:ing)?|look(?:ing)?\s+(?:at|into|up)|take\s+a\s+look\s+at|open(?:ing)?|search(?:ing)?|find(?:ing)?|grep(?:ping)?|run(?:ning)?|execut(?:e|ing)|examin(?:e|ing)|view(?:ing)?|list(?:ing)?|fetch(?:ing)?|verif(?:y|ying))\b/i;

const HOLLOW_TOOL_INTENT_ZH_RE =
  /^(?:(?:好的|明白|收到)[，,。！!]?\s*)?(?:我(?:先|来|马上|现在|将|这就|去|帮你|先帮你)?(?:读取|读一下|查看|查一下|检查|看一下|搜索|搜一下|打开|运行|执行|排查)|让我(?:先|来)?(?:读取|查看|检查|看一下|搜索|打开|运行))/u;

/**
 * Detects a short, single-paragraph "narrate-and-stop" response (e.g.
 * "I'll read the file." / "我先查看一下这个文件。") emitted with zero tool_calls
 * when tools are available. Strictly bounded to <= 160 chars with no code
 * blocks, lists, tables, or questions so concise real answers and clarifying
 * questions never false-positive.
 */
export function isHollowToolIntentNarration(content: string | undefined): boolean {
  if (typeof content !== "string") return false;
  const trimmed = content.trim();
  if (!trimmed || trimmed.length > 160) return false;
  if (
    trimmed.includes("\n") ||
    trimmed.includes("```") ||
    trimmed.includes("|") ||
    trimmed.includes("?") ||
    trimmed.includes("？")
  ) {
    return false;
  }
  return HOLLOW_TOOL_INTENT_EN_RE.test(trimmed) || HOLLOW_TOOL_INTENT_ZH_RE.test(trimmed);
}
