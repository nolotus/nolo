/** One assistant `tool_calls[]` entry, indexed by its call id. */
type ToolCallIndexEntry = { name: string; call: any };

export type GroupedRenderEntry =
  | { type: "single"; key: string; message: any }
  | {
      type: "tool-group";
      key: string;
      messages: any[];
      activityMessages?: any[];
    };

/**
 * tool 行常常只带 tool_call_id 而缺 toolName（CLI / 旧数据 / 漏带的写库链），
 * 导致折叠头兜底成「工具」。协议里 assistant.tool_calls 必带 function.name，
 * 且与 tool 行的 tool_call_id 一一对应——用它反查，显示不再依赖易丢的冗余字段。
 *
 * `sourceMessages`：渲染列表**不是**消息真值全集——标准工具轮的 assistant 是
 * 「有 tool_calls、无正文」的 stub，会被 `isAssistantToolStub` 从 entries 里过滤掉
 * （MessageList：无旁白的工具轮）。只索引 entries 会让这类历史完全拿不到入参，
 * 所以调用方可以额外传入未过滤的原始消息列表；缺省仍只读 entries（向后兼容）。
 */
function buildToolCallNameIndex(
  entries: GroupedRenderEntry[],
  sourceMessages?: readonly any[]
): Map<string, ToolCallIndexEntry> {
  const index = new Map<string, ToolCallIndexEntry>();
  const indexMessage = (message: any) => {
    const calls = message?.tool_calls;
    if (message?.role !== "assistant" || !Array.isArray(calls)) return;
    for (const call of calls) {
      const id = typeof call?.id === "string" ? call.id.trim() : "";
      const name = typeof call?.function?.name === "string" ? call.function.name.trim() : "";
      // Keep the whole call, not just the name: server-persisted tool rows carry
      // no toolPayload, so the arguments only exist on this assistant call.
      if (id) index.set(id, { name, call });
    }
  };
  for (const entry of entries) {
    if (entry.type === "single") indexMessage(entry.message);
  }
  for (const message of sourceMessages ?? []) indexMessage(message);
  return index;
}

/** Stable enrichment per source message: the memo comparator and the group
 * cache compare `toolPayload` by identity, so a fresh object on every grouping
 * pass would re-render every historical tool group. */
const enrichedToolMessageCache = new WeakMap<object, any>();

function toolPayloadHasArgs(message: any): boolean {
  const payload = message?.toolPayload;
  if (!payload || typeof payload !== "object") return false;
  return payload.input !== undefined || payload.rawToolCall !== undefined;
}

/**
 * Return a shallow copy with the owning tool_call's facts filled in when the
 * tool row lacks them:
 * - `toolName` from `function.name` (CLI / 旧数据 / 漏带的写库链);
 * - `toolPayload.rawToolCall` (the whole call) when neither
 *   `toolPayload.input` nor `toolPayload.rawToolCall` was persisted.
 *
 * Why the payload backfill is needed: the server writes `role:"tool"` rows
 * without `toolPayload`/`rawToolCall` (saveDialog), and the call arguments live
 * only on the preceding assistant `tool_calls[].function.arguments`. Without
 * this, a refreshed dialog (F5) rendered MCP rows with no operand at all.
 * The backfilled payload feeds the SAME `extractToolCallArgs` chain the
 * streaming path uses — one argument parser, not two.
 */
function enrichToolMessageName(
  message: any,
  index: Map<string, ToolCallIndexEntry>
): any {
  if (!message || typeof message !== "object") return message;
  const existing = typeof message?.toolName === "string" ? message.toolName.trim() : "";
  const callId =
    (typeof message?.toolCallId === "string" && message.toolCallId.trim()) ||
    (typeof message?.tool_call_id === "string" ? message.tool_call_id.trim() : "");
  const resolved = callId ? index.get(callId) : undefined;
  if (!resolved) return message;
  const needsName = !existing && !!resolved.name;
  // Interactive/sensitive tools (ask_user / runStreamingAgent / secret-request …)
  // keep their dedicated single renderer and must NOT receive the raw call
  // arguments here: their payload can carry credential input, and their rows do
  // not use the ordinary operand presentation this backfill exists for.
  const needsCall =
    !!resolved.call &&
    !toolPayloadHasArgs(message) &&
    // `existing` 也要参与判定：tool 行的 toolName 可能已经是 secret-request 等
    // 交互工具，而索引里的 call 名反查为空串——只看 resolved.name 会漏豁免。
    !INTERACTIVE_TOOL_NAMES.has(existing || resolved.name);
  if (!needsName && !needsCall) return message;

  const cached = enrichedToolMessageCache.get(message);
  if (
    cached &&
    cached.needsName === needsName &&
    cached.needsCall === needsCall &&
    // The same message object can be regrouped against a DIFFERENT assistant
    // call (late tool name / renamed call), so the resolved facts must match
    // before the cached enrichment is reused.
    cached.name === resolved.name &&
    cached.call === resolved.call
  ) {
    return cached.enriched;
  }

  const enriched = {
    ...message,
    ...(needsName ? { toolName: resolved.name } : {}),
    ...(needsCall
      ? {
          toolPayload: {
            ...(message.toolPayload && typeof message.toolPayload === "object"
              ? message.toolPayload
              : {}),
            rawToolCall: resolved.call,
          },
        }
      : {}),
  };
  enrichedToolMessageCache.set(message, {
    needsName,
    needsCall,
    name: resolved.name,
    call: resolved.call,
    enriched,
  });
  return enriched;
}

function hasActivitySignal(message: any): boolean {
  const activity = message?.metadata?.activity ?? message?.toolPayload?.activity;
  return !!activity && typeof activity === "object";
}

/**
 * 工具名清单：这些工具在 ToolMessageItem 里有独立的交互/导航渲染分支
 * （AskChoicePanelWeb 选项卡片、runStreamingAgent handoff 跳转卡片），
 * 但在 ToolMessageContent.RENDERERS 里没有登记。一旦被 groupToolEntries
 * 折进 tool-group，ToolMessageGroup 会用 ToolMessageContent 渲染，退化为
 * JSON dump，交互/导航能力丢失。所以这类工具必须保持 single entry。
 *
 * 新增此类工具时：先在 ToolMessageItem 加独立分支，再把名字加进这个 Set，
 * 不需要动 ToolMessageContent / ToolMessageGroup。
 */
const INTERACTIVE_TOOL_NAMES = new Set<string>(["ask_user", "runStreamingAgent", "show_interaction", "secret-request"]);

function isInteractiveToolMessage(message: any): boolean {
  if (message?.role !== "tool") return false;
  const toolName =
    (typeof message?.toolName === "string" && message.toolName.trim()) || "";
  return INTERACTIVE_TOOL_NAMES.has(toolName);
}

function toolMessageKey(message: any): string {
  return (
    message?.id ??
    message?.dbKey ??
    message?.tool_call_id ??
    message?.toolCallId ??
    "tool-single"
  );
}

function isFinalActivityAssistant(
  entry: GroupedRenderEntry | undefined
): entry is { type: "single"; key: string; message: any } {
  return (
    entry?.type === "single" &&
    entry.message?.role === "assistant" &&
    !Array.isArray(entry.message?.tool_calls) &&
    hasActivitySignal(entry.message)
  );
}

/**
 * Group only truly consecutive tool rows.
 *
 * Stability contract (anti-flicker):
 * - Key is always `tool-group-<firstToolId>` so appending tools never remounts
 *   the group (and never restarts message-appear / list enter animations).
 * - Any non-empty tool buffer is a `tool-group` (including a single tool), so
 *   the component type does not flip from ToolMessageItem → ToolMessageGroup
 *   when the second tool arrives.
 *
 * Timeline rule:
 * - Any visible assistant narration is a hard boundary. This preserves the
 *   chronological product sequence: tools → narration → tools → narration.
 * - Final assistant rows with a structured activity signal add phase completion
 *   context to `activityMessages` while remaining visible as the answer bubble.
 * - User messages and assistant answers also remain hard boundaries.
 */
export function groupConsecutiveToolEntries(
  entries: GroupedRenderEntry[],
  sourceMessages?: readonly any[]
): GroupedRenderEntry[] {
  const toolCallNameById = buildToolCallNameIndex(entries, sourceMessages);
  const result: GroupedRenderEntry[] = [];
  let currentGroupMessages: any[] = [];
  let currentActivityMessages: any[] = [];

  const flushGroup = () => {
    if (currentGroupMessages.length === 0) return;
    const firstToolId = toolMessageKey(currentGroupMessages[0]);
    const groupKey = `tool-group-${firstToolId}`;
    const groupEntry: GroupedRenderEntry = {
      type: "tool-group",
      key: groupKey,
      messages: [...currentGroupMessages],
      ...(currentActivityMessages.length > 0
        ? { activityMessages: [...currentActivityMessages] }
        : {}),
    };
    result.push(groupEntry);
    currentGroupMessages = [];
    currentActivityMessages = [];
  };

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const isTool = entry.type === "single" && entry.message?.role === "tool";
    // Recover legacy/CLI names before the interactive-vs-group decision.
    const toolMsg = isTool ? enrichToolMessageName(entry.message, toolCallNameById) : null;

    // 交互型工具（ask_user）保持 single entry，走 ToolMessageItem 的
    // AskChoicePanelWeb 渲染，不折进 tool-group（否则退化为 JSON dump）。
    if (isTool && isInteractiveToolMessage(toolMsg)) {
      flushGroup();
      result.push({
        type: "single",
        key: toolMessageKey(entry.message),
        message: toolMsg,
      });
      continue;
    }

    if (isTool) {
      currentGroupMessages.push(toolMsg);
      if (hasActivitySignal(toolMsg)) {
        currentActivityMessages.push(toolMsg);
      }
      continue;
    }

    if (
      currentGroupMessages.length > 0 &&
      isFinalActivityAssistant(entry) &&
      i === entries.length - 1
    ) {
      currentActivityMessages.push(entry.message);
      flushGroup();
      result.push(entry);
      continue;
    }

    flushGroup();
    result.push(entry);
  }

  flushGroup();
  return result;
}

/** Instance-scoped identity reuse; always recompute semantics before comparing. */
export function createToolEntryGrouper() {
  let previous = new Map<string, Extract<GroupedRenderEntry, { type: "tool-group" }>>();
  const sameMessage = (a: any, b: any) => {
    if (a === b) return true;
    if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && Object.is(a[key], b[key]));
  };
  const sameMessages = (a: any[] | undefined, b: any[] | undefined) =>
    a === b || (!!a && !!b && a.length === b.length && a.every((message, i) => sameMessage(message, b[i])));
  return (
    entries: GroupedRenderEntry[],
    sourceMessages?: readonly any[]
  ): GroupedRenderEntry[] => {
    const next = new Map<string, Extract<GroupedRenderEntry, { type: "tool-group" }>>();
    const result = groupConsecutiveToolEntries(entries, sourceMessages).map((entry) => {
      if (entry.type !== "tool-group") return entry;
      const old = previous.get(entry.key);
      const selected = old && sameMessages(old.messages, entry.messages) &&
        sameMessages(old.activityMessages, entry.activityMessages) ? old : entry;
      next.set(entry.key, selected);
      return selected;
    });
    previous = next;
    return result;
  };
}

/** Preserve input identity when no stale running status needs projection. */
export function settleToolMessages(messages: any[]): any[] {
  if (!messages.some((message) => message?.toolPayload?.status === "running")) return messages;
  return messages.map((message) => message?.toolPayload?.status === "running"
    ? { ...message, toolPayload: { ...message.toolPayload, status: "success" } }
    : message);
}

/** Each list instance retains projections only while its input arrays are reachable. */
export function createSettledToolMessagesProjector() {
  const cache = new WeakMap<any[], any[]>();
  return (messages: any[]): any[] => {
    const cached = cache.get(messages);
    if (cached) return cached;
    const projected = settleToolMessages(messages);
    cache.set(messages, projected);
    return projected;
  };
}
