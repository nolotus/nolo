/**
 * Zero-LLM, byte-deterministic old tool-output budget rescue (`R2-b`).
 *
 * Why this exists:
 * 1. On CLI/Desktop (`localLoop.ts`), when LLM summary compaction is unavailable
 *    (e.g. `PLATFORM_LLM_BUSY` / network hiccup) or a multi-tool round spikes past
 *    the context budget, folding older `role: "tool"` outputs rescues the turn in
 *    <0.1ms without dropping any `user` / `assistant` messages or breaking
 *    `tool_calls` <-> `tool_call_id` pairing.
 * 2. On Server (`loopRequestBody.ts`), long multi-round agent runs previously had
 *    no mid-loop compaction and crashed with upstream `context_length_exceeded` once
 *    accumulated tool outputs + prompt/tool overhead exceeded the model context window.
 *
 * Invariants:
 * - Pure & C7 KV-cache-deterministic: zero timestamps, zero random IDs, zero PIDs,
 *   and discrete watermarked checkpoints (`FoldWatermarkState`) so once a prefix
 *   is folded at Round K, subsequent rounds K+1..K+M replay the exact frozen
 *   fold boundaries without sliding-cutoff prefix mutation until the already-folded
 *   projection itself exceeds budget again.
 * - Preserves deterministic content-addressed spill pointers (`Full output saved to ...`
 *   / `spillFile=...`) so `readFile` / `grep` recovery handles survive middle folding.
 * - UTF-16 surrogate-safe (`sliceUtf16SafeHead` / `sliceUtf16SafeTail`).
 * - Never drops messages and never modifies `system`, `user`, or `assistant` messages.
 */
import {
  estimateTokenCount,
  sliceUtf16SafeHead,
  sliceUtf16SafeTail,
} from "../ai/context/tokenUtils";

export const SERVER_MID_LOOP_TOOL_FOLD_TRIGGER_RATIO = 0.8;

export type FoldTier = 1 | 2;

export interface FoldSegment {
  readonly startIndex: number;
  readonly endIndex: number;
  readonly tier: FoldTier;
  readonly startAnchor: string;
  readonly endAnchor: string;
}

export interface FoldWatermarkState {
  segments: FoldSegment[];
}

export function createFoldWatermarkState(): FoldWatermarkState {
  return { segments: [] };
}

export interface FoldOldToolOutputsOptions<TMessage> {
  /** Number of trailing messages kept 100% verbatim in Tier 1 (default: 10). */
  protectTailMessages?: number;
  /** Minimum tool output character length eligible for folding in Tier 1 (default: 600). */
  minCharsToFold?: number;
  /** Head characters retained on folded tool outputs in Tier 1 (default: 220). */
  headChars?: number;
  /** Tail characters retained on folded tool outputs in Tier 1 (default: 160). */
  tailChars?: number;
  /**
   * Optional set of `tool_call_id`s whose outputs carry `projectInstruction: true`
   * (e.g. `AGENTS.md` / `CLAUDE.md` reads) and must stay verbatim in Tier 1.
   */
  protectedToolCallIds?: ReadonlySet<string>;
  /**
   * Optional per-loop watermark state. When provided, previously committed fold
   * segments are replayed byte-identically on subsequent rounds before checking
   * `isStillOverBudget`, preventing per-round sliding-cutoff KV prefix thrashing.
   */
  watermarkState?: FoldWatermarkState;
  /**
   * Optional budget predicate. When supplied and Tier 1 folding is still over
   * budget, a tighter Tier 2 pass (`protectTailMessages = 4`, `headChars = 120`,
   * `tailChars = 80`, `minCharsToFold = 280`) is attempted automatically.
   */
  isStillOverBudget?: (candidate: TMessage[]) => boolean;
}

export interface FoldOldToolOutputsResult<TMessage> {
  readonly messages: TMessage[];
  readonly foldedCount: number;
  readonly savedChars: number;
}

type FoldableMessageShape = {
  id?: string;
  role?: string;
  content?: unknown;
  tool_call_id?: string;
  tool_calls?: unknown;
  tool_result_metadata?: unknown;
};

interface ResolvedTierParams {
  readonly protectTailMessages: number;
  readonly minCharsToFold: number;
  readonly headChars: number;
  readonly tailChars: number;
  readonly respectProtectedInstructions: boolean;
}

const FOLDED_MARKER_PREFIX = "\n...[budget rescue folded old tool output: ";

const BRACKETED_SPILL_POINTER_RE =
  /\[Omitted \d+ (?:lines|bytes) \([\d.]+ KB\)\. Full output saved to [^\n\]]+\]|\[\.\.\. truncated \d+ bytes\. Full output saved to [^\n\]]+\]|\[TOOL-OVERFLOW: full output spilled to [^\n\]]+\]|\[\.\.\. truncated \d+ chars; spillFile=[^\s\];]+(?:; totalLines=\d+; hint=[^\]]+)? \.\.\.\]/;
const BARE_SPILL_FILE_KV_RE = /spillFile=[^\s\];)]+/;

function extractDeterministicSpillPointer(text: string): {
  rawMatch: string;
  formattedLine: string;
} | null {
  const bracketMatch = BRACKETED_SPILL_POINTER_RE.exec(text);
  if (bracketMatch?.[0]) {
    return { rawMatch: bracketMatch[0], formattedLine: bracketMatch[0] };
  }
  const kvMatch = BARE_SPILL_FILE_KV_RE.exec(text);
  if (kvMatch?.[0]) {
    return { rawMatch: kvMatch[0], formattedLine: `[${kvMatch[0]}]` };
  }
  return null;
}

export function foldSingleToolOutputText(
  text: string,
  headChars: number,
  tailChars: number,
): string {
  if (!text || text.includes(FOLDED_MARKER_PREFIX)) return text;
  const safeHeadBudget = Math.max(32, Math.floor(headChars));
  const safeTailBudget = Math.max(24, Math.floor(tailChars));
  if (text.length <= safeHeadBudget + safeTailBudget + 80) return text;

  const head = sliceUtf16SafeHead(text, safeHeadBudget);
  const remaining = Math.max(0, text.length - head.length);
  const tail = sliceUtf16SafeTail(text, Math.min(safeTailBudget, remaining));
  const omittedStart = head.length;
  const omittedEnd = Math.max(omittedStart, text.length - tail.length);
  const omittedChars = omittedEnd - omittedStart;
  if (omittedChars <= 0) return text;

  // Scan full `text` (not just omittedSlice) because trailing projection footers
  // like `[in-turn tool result truncated ...; spillFile=<path>; totalLines=...; hint=...]`
  // often straddle the `tailChars` (160/80) cut boundary, severing `spillFile=<path>`.
  const spillPointer = extractDeterministicSpillPointer(text);
  const preservedSpillPointer =
    spillPointer &&
    !head.includes(spillPointer.rawMatch) &&
    !tail.includes(spillPointer.rawMatch)
      ? `${spillPointer.formattedLine}\n`
      : "";

  const folded =
    `${head}${FOLDED_MARKER_PREFIX}${omittedChars} chars omitted]...\n${preservedSpillPointer}${tail}`;
  return folded.length < text.length ? folded : text;
}

function computeMessageAnchor(msg: FoldableMessageShape | undefined): string {
  if (!msg) return "";
  const role = typeof msg.role === "string" ? msg.role : "";
  const id = typeof msg.id === "string" ? msg.id : "";
  const callId = typeof msg.tool_call_id === "string" ? msg.tool_call_id : "";
  let firstDeclaredToolCallId = "";
  if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
    const first = msg.tool_calls[0] as { id?: unknown } | undefined;
    if (typeof first?.id === "string") firstDeclaredToolCallId = first.id;
  }
  const contentLen =
    typeof msg.content === "string"
      ? msg.content.length
      : Array.isArray(msg.content)
        ? msg.content.length
        : 0;
  return `${role}:${id}:${callId}:${firstDeclaredToolCallId}:${contentLen}`;
}

function isProtectedInstructionMessage(
  msg: FoldableMessageShape,
  protectedToolCallIds?: ReadonlySet<string>,
): boolean {
  if (
    typeof msg.tool_call_id === "string" &&
    msg.tool_call_id &&
    protectedToolCallIds?.has(msg.tool_call_id)
  ) {
    return true;
  }
  const meta = msg.tool_result_metadata;
  return (
    typeof meta === "object" &&
    meta !== null &&
    (meta as Record<string, unknown>).projectInstruction === true
  );
}

function resolveTierParams<TMessage>(
  tier: FoldTier,
  options?: FoldOldToolOutputsOptions<TMessage>,
): ResolvedTierParams {
  const baseProtect = options?.protectTailMessages ?? 10;
  const baseMinChars = options?.minCharsToFold ?? 600;
  const baseHead = options?.headChars ?? 220;
  const baseTail = options?.tailChars ?? 160;
  if (tier === 1) {
    return {
      protectTailMessages: baseProtect,
      minCharsToFold: baseMinChars,
      headChars: baseHead,
      tailChars: baseTail,
      respectProtectedInstructions: true,
    };
  }
  return {
    protectTailMessages: Math.min(4, baseProtect),
    minCharsToFold: Math.min(280, baseMinChars),
    headChars: Math.min(120, baseHead),
    tailChars: Math.min(80, baseTail),
    respectProtectedInstructions: false,
  };
}

function applySegments<TMessage extends FoldableMessageShape>(
  messages: readonly TMessage[],
  segments: readonly FoldSegment[],
  options?: FoldOldToolOutputsOptions<TMessage>,
): FoldOldToolOutputsResult<TMessage> {
  if (segments.length === 0) {
    return { messages: messages.slice(), foldedCount: 0, savedChars: 0 };
  }
  let cloned: TMessage[] | null = null;
  let foldedCount = 0;
  let savedChars = 0;

  for (const seg of segments) {
    const params = resolveTierParams(seg.tier, options);
    const end = Math.min(messages.length, seg.endIndex);
    for (let i = Math.max(0, seg.startIndex); i < end; i += 1) {
      const msg = messages[i];
      if (!msg || msg.role !== "tool" || typeof msg.content !== "string") {
        continue;
      }
      if (
        params.respectProtectedInstructions &&
        isProtectedInstructionMessage(msg, options?.protectedToolCallIds)
      ) {
        continue;
      }
      if (msg.content.length < params.minCharsToFold) {
        continue;
      }
      const nextContent = foldSingleToolOutputText(
        msg.content,
        params.headChars,
        params.tailChars,
      );
      if (nextContent.length < msg.content.length) {
        if (!cloned) cloned = messages.slice();
        const nextMsg = { ...msg, content: nextContent };
        const metaDesc = Object.getOwnPropertyDescriptor(msg, "tool_result_metadata");
        if (metaDesc && metaDesc.enumerable === false) {
          Object.defineProperty(nextMsg, "tool_result_metadata", metaDesc);
        }
        cloned[i] = nextMsg;
        foldedCount += 1;
        savedChars += msg.content.length - nextContent.length;
      }
    }
  }

  return {
    messages: cloned ?? messages.slice(),
    foldedCount,
    savedChars,
  };
}

function areWatermarkSegmentsValid<TMessage extends FoldableMessageShape>(
  messages: readonly TMessage[],
  segments: readonly FoldSegment[],
): boolean {
  for (const seg of segments) {
    if (
      seg.startIndex < 0 ||
      seg.endIndex <= seg.startIndex ||
      seg.endIndex > messages.length
    ) {
      return false;
    }
    if (computeMessageAnchor(messages[seg.startIndex]) !== seg.startAnchor) {
      return false;
    }
    if (computeMessageAnchor(messages[seg.endIndex - 1]) !== seg.endAnchor) {
      return false;
    }
  }
  return true;
}

function makeSegment<TMessage extends FoldableMessageShape>(
  messages: readonly TMessage[],
  startIndex: number,
  endIndex: number,
  tier: FoldTier,
): FoldSegment | null {
  if (endIndex <= startIndex || endIndex > messages.length || startIndex < 0) {
    return null;
  }
  return {
    startIndex,
    endIndex,
    tier,
    startAnchor: computeMessageAnchor(messages[startIndex]),
    endAnchor: computeMessageAnchor(messages[endIndex - 1]),
  };
}

export function replayFoldWatermark<TMessage extends FoldableMessageShape>(
  messages: readonly TMessage[],
  watermarkState: FoldWatermarkState | undefined,
  options?: FoldOldToolOutputsOptions<TMessage>,
): FoldOldToolOutputsResult<TMessage> {
  if (!watermarkState || watermarkState.segments.length === 0) {
    return { messages: messages as TMessage[], foldedCount: 0, savedChars: 0 };
  }
  if (!areWatermarkSegmentsValid(messages, watermarkState.segments)) {
    watermarkState.segments = [];
    return { messages: messages as TMessage[], foldedCount: 0, savedChars: 0 };
  }
  return applySegments(messages, watermarkState.segments, options);
}

export function foldOldToolOutputsForBudgetRescue<
  TMessage extends FoldableMessageShape,
>(
  messages: readonly TMessage[],
  options?: FoldOldToolOutputsOptions<TMessage>,
): FoldOldToolOutputsResult<TMessage> {
  const watermark = options?.watermarkState;
  const activeSegments =
    watermark &&
    watermark.segments.length > 0 &&
    areWatermarkSegmentsValid(messages, watermark.segments)
      ? watermark.segments
      : [];
  if (watermark && activeSegments.length === 0 && watermark.segments.length > 0) {
    watermark.segments = [];
  }

  if (activeSegments.length > 0) {
    const replayed = applySegments(messages, activeSegments, options);
    if (options?.isStillOverBudget && !options.isStillOverBudget(replayed.messages)) {
      return replayed;
    }
  }

  const lastEnd =
    activeSegments.length > 0
      ? activeSegments[activeSegments.length - 1]!.endIndex
      : 0;

  const tier1Params = resolveTierParams(1, options);
  const tier1Cutoff = Math.max(
    0,
    messages.length - Math.max(0, tier1Params.protectTailMessages),
  );
  const tier1TailSeg = makeSegment(messages, lastEnd, tier1Cutoff, 1);
  const tier1Segments = tier1TailSeg
    ? [...activeSegments, tier1TailSeg]
    : activeSegments;
  const tier1Result = applySegments(messages, tier1Segments, options);

  if (!options?.isStillOverBudget || !options.isStillOverBudget(tier1Result.messages)) {
    if (watermark && tier1Result.foldedCount > 0) {
      watermark.segments = tier1Segments.slice();
    }
    return tier1Result;
  }

  // First try keeping already-committed segments untouched and folding only the
  // newly eligible tail at Tier 2 so older prefix bytes stay C7-identical when possible.
  const tier2Params = resolveTierParams(2, options);
  const tier2Cutoff = Math.max(
    0,
    messages.length - Math.max(0, tier2Params.protectTailMessages),
  );
  const tier1End = tier1Segments.length > 0
    ? tier1Segments[tier1Segments.length - 1]!.endIndex
    : 0;
  const incrementalTier2Seg = makeSegment(messages, tier1End, tier2Cutoff, 2);
  if (incrementalTier2Seg) {
    const incrementalSegments = [...tier1Segments, incrementalTier2Seg];
    const incrementalResult = applySegments(messages, incrementalSegments, options);
    if (!options.isStillOverBudget(incrementalResult.messages)) {
      if (watermark && incrementalResult.foldedCount > 0) {
        watermark.segments = incrementalSegments;
      }
      return incrementalResult;
    }
  }

  // Last-resort emergency escalation: rewrite full `0..tier2Cutoff` at Tier 2
  // rather than failing the turn with `context_length_exceeded`.
  const fullTier2Seg = makeSegment(messages, 0, tier2Cutoff, 2);
  const fullTier2Segments = fullTier2Seg ? [fullTier2Seg] : [];
  const fullTier2Result = applySegments(messages, fullTier2Segments, options);
  if (fullTier2Result.savedChars >= tier1Result.savedChars) {
    if (watermark && fullTier2Result.foldedCount > 0) {
      watermark.segments = fullTier2Segments;
    }
    return fullTier2Result;
  }
  if (watermark && tier1Result.foldedCount > 0) {
    watermark.segments = tier1Segments.slice();
  }
  return tier1Result;
}

function estimateSingleMessageChars(msg: {
  content?: unknown;
  reasoning_content?: unknown;
  tool_calls?: unknown;
}): number {
  let chars = 0;
  if (typeof msg.content === "string") {
    chars += msg.content.length;
  } else if (Array.isArray(msg.content)) {
    for (const part of msg.content) {
      if (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string") {
        chars += (part as { text: string }).text.length;
      }
    }
  }
  if (typeof msg.reasoning_content === "string") {
    chars += msg.reasoning_content.length;
  }
  if (Array.isArray(msg.tool_calls)) {
    for (const tc of msg.tool_calls) {
      const fn = (tc as { function?: { name?: unknown; arguments?: unknown } })?.function;
      if (typeof fn?.name === "string") chars += fn.name.length;
      if (typeof fn?.arguments === "string") chars += fn.arguments.length;
    }
  }
  return chars;
}

export function estimateMessagesTokensForFold<
  TMessage extends {
    role?: string;
    content?: unknown;
    reasoning_content?: unknown;
    tool_calls?: unknown;
  },
>(messages: readonly TMessage[]): number {
  let total = 0;
  for (const msg of messages) {
    if (!msg) continue;
    total += 4;
    if (typeof msg.content === "string") {
      total += estimateTokenCount(msg.content);
    } else if (Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string") {
          total += estimateTokenCount((part as { text: string }).text);
        }
      }
    }
    if (typeof msg.reasoning_content === "string" && msg.reasoning_content) {
      total += estimateTokenCount(msg.reasoning_content);
    }
    if (Array.isArray(msg.tool_calls)) {
      for (const tc of msg.tool_calls) {
        const fn = (tc as { function?: { name?: unknown; arguments?: unknown } })?.function;
        if (typeof fn?.name === "string") total += estimateTokenCount(fn.name);
        if (typeof fn?.arguments === "string") total += estimateTokenCount(fn.arguments);
      }
    }
  }
  return total;
}

export interface ServerRoundBudgetFoldOptions {
  readonly triggerRatio?: number;
  /** Estimated non-message request tokens (system prompt + tool declarations). */
  readonly overheadTokens?: number;
  readonly protectedToolCallIds?: ReadonlySet<string>;
  readonly watermarkState?: FoldWatermarkState;
}

/**
 * Fast O(n) server-round budget check + discrete watermarked rescue folding.
 *
 * - Replays any committed `watermarkState` segments first so prefix bytes remain
 *   100% C7-identical across subsequent rounds after a fold checkpoint.
 * - Deducts `overheadTokens` (system prompt + tool declarations) from the
 *   `contextWindow * triggerRatio` threshold so 32k-64k models with large prompts
 *   or tool schemas cannot silently overflow 100% upstream.
 */
export function maybeFoldServerRoundMessagesForContextBudget<
  TMessage extends FoldableMessageShape & {
    reasoning_content?: unknown;
    tool_calls?: unknown;
  },
>(
  messages: readonly TMessage[],
  contextWindow: number,
  triggerRatioOrOptions: number | ServerRoundBudgetFoldOptions = SERVER_MID_LOOP_TOOL_FOLD_TRIGGER_RATIO,
): FoldOldToolOutputsResult<TMessage> {
  const opts: ServerRoundBudgetFoldOptions =
    typeof triggerRatioOrOptions === "number"
      ? { triggerRatio: triggerRatioOrOptions }
      : triggerRatioOrOptions;
  const triggerRatio = opts.triggerRatio ?? SERVER_MID_LOOP_TOOL_FOLD_TRIGGER_RATIO;
  const overheadTokens = Math.max(0, Math.floor(opts.overheadTokens ?? 0));

  if (!Number.isFinite(contextWindow) || contextWindow <= 0 || messages.length <= 4) {
    return { messages: messages as TMessage[], foldedCount: 0, savedChars: 0 };
  }

  const replayed = replayFoldWatermark(messages, opts.watermarkState, {
    protectedToolCallIds: opts.protectedToolCallIds,
  });
  const baseMessages = replayed.foldedCount > 0 ? replayed.messages : messages;

  const totalTriggerBudget = Math.max(1_024, Math.floor(contextWindow * triggerRatio));
  const messageTriggerTokens = Math.max(1_024, totalTriggerBudget - overheadTokens);

  let roughChars = 0;
  for (const msg of baseMessages) {
    if (msg) roughChars += estimateSingleMessageChars(msg) + 12;
  }
  // Upper bound: 1 char <= 2 tokens even under worst-case CJK/symbol density.
  if (roughChars * 2 < messageTriggerTokens) {
    return replayed.foldedCount > 0
      ? replayed
      : { messages: messages as TMessage[], foldedCount: 0, savedChars: 0 };
  }
  if (estimateMessagesTokensForFold(baseMessages) <= messageTriggerTokens) {
    return replayed.foldedCount > 0
      ? replayed
      : { messages: messages as TMessage[], foldedCount: 0, savedChars: 0 };
  }

  return foldOldToolOutputsForBudgetRescue(messages, {
    protectedToolCallIds: opts.protectedToolCallIds,
    watermarkState: opts.watermarkState,
    isStillOverBudget: (candidate) =>
      estimateMessagesTokensForFold(candidate) > messageTriggerTokens,
  });
}
