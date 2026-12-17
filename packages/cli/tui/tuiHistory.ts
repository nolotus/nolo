/**
 * TUI 对话历史：turn 数据结构、样式化渲染、滚动条贴边、滚动动作应用。
 *
 * 从 readlineWorkspace.ts 抽出。依赖：
 * - ./tuiAnsi：wrapTranscriptLine / wrapTranscriptLineWithLayout / padOrTruncateToWidth / applyTerminalOutputToText
 * - ./tuiScrollbar：renderScrollbarRow / parseScrollAction / ScrollAction / WHEEL_SCROLL_LINES
 * - ./theme：themeColorSequence / themeText / resolveCliColorEnabled
 * - ../client/assistantOutput：formatAssistantDisplay（assistant turn 的唯一渲染器，
 *   与流式输出共享同一份实现，避免历史重绘与流式样式漂移）
 */
import {
  applyTerminalOutputToText,
  buildSourceMapping,
  padOrTruncateToWidth,
  stripAnsi,
  stripAnsiKeepingOsc8,
  visibleWidth,
  displayWidth,
  wrapTranscriptLine,
  wrapTranscriptLineWithLayout,
  type WrappedTranscriptRow,
} from "./tuiAnsi";
import {
  computeScrollbarGeometry,
  renderScrollbarRowWithGeometry,
  SCROLLBAR_TRACK_GLYPH,
  type ScrollAction,
  WHEEL_SCROLL_LINES,
} from "./tuiScrollbar";
import {
  renderSurfaceLine,
  themeColorSequence,
  themeText,
  tuiRenderThemeFingerprint,
  userBubbleSurfaceBackgroundSequence,
} from "./theme";
import { getCliLocale, toolFamilyOf, toolLabelVariants } from "./i18n";
import { COLLAPSED_PASTE_MODEL_REFERENCE_RE } from "../../core/collapsedPaste";
import { CODE_LABEL_ROW_MARKER, CODE_ROW_MARKER, formatAssistantDisplay, polishBreathInsertsBlankBetween } from "../client/assistantOutput";
import { isTableRow, isTableSeparatorLine } from "../client/markdownTable";
import { TUI_TREE_MARKER, TUI_TREE_TOOLS, toolRowDetailLine, type TuiTreePayload } from "../client/toolOutput";
import {
  getTopReservedRows,
  resolveHistoryViewportHeight,
  resolveHistoryLayoutGeometry,
  resolveSurfacePaintWidth,
  type HistoryLayoutGeometry,
} from "./tuiLayout";
export { resolveHistoryLayoutGeometry, type HistoryLayoutGeometry };
import {
  layoutImageRows,
  turnImagesSignature,
  type TurnImage,
  type TurnImageRowInfo,
} from "./tuiImageLayout";
import { resolveCliColorEnabled, resolveCliHyperlinkEnabled } from "../client/terminalStyles";
import {
  applySelectionOverlay,
  type TuiSelectionState,
} from "./tuiSelection";

export const PROSE_READABLE_MAX_WIDTH = 98;

export type TurnRole = "user" | "assistant" | "local";

export type TurnBlock = {
  kind: "assistant" | "tool";
  content: string;
  /** Full uncollapsed tool detail lines for in-place Ctrl+O expansion. */
  expandedContent?: string;
};

type StreamingTurnBlock = TurnBlock & {
  /** Exact span in currentContent; avoids searching prose or later tool output. */
  runWindow?: {
    start: number;
    finalizedSummary: string;
    expandedSummary?: string;
    leafDetails: string[];
  };
  /** Coalesced exploration/read tree group; keeps parent header + indented leaves on Ctrl+O. */
  treeGroup?: {
    expandedSummary: string;
    leafDetails: string[];
  };
  /** Per-event detail entries appended to this block (used to split cleanly when a group starts). */
  detailEntries?: Array<{ collapsed: string; detail: string }>;
};

export type Turn = {
  role: TurnRole;
  content: string;
  /** TUI-only transcript structure; content remains the compatible projection. */
  blocks?: TurnBlock[];
  /**
   * 本地命令/事件回显专用（role === "local"）：触发它的命令原文，例如
   * "/switch 2"。为空字符串表示无对应命令的系统反馈（如 "Turn stopped"），
   * 渲染时省略 `› ` 前缀，只显示内容行。
   */
  command?: string;
  /** 结构化图片元数据（不含字节）；占位行追加在该轮文字行之后。 */
  images?: TurnImage[];
  /** 显式工具图片产物元数据（仅可见性与路径复制；无 FS IO、无打开动作）。 */
  imageArtifacts?: import("./tuiImageExtractor").TurnImageArtifact[];
};

export type TurnLayoutRow = {
  rendered: string;
  sourceStart: number;
  sourceEnd: number;
  prefixWidth: number;
  sourceMapping?: number[];
  softWrapped?: boolean;
  softWrapJoiner?: string;
  /** Rendered code-fence interior row (2-space code indent owned by layout); copy strips the indent. */
  codeBlock?: boolean;
  /** Rendered code-fence language label row; omitted from copied text. */
  codeLabel?: boolean;
  /** 仅图片占位行携带；文字行与分隔行没有该字段。 */
  image?: TurnImageRowInfo;
  /** 局部紧凑底色（如用户气泡）：renderHistory 不做全宽背景延展，也不向相邻空行传染。 */
  compactSurface?: boolean;
};

export type TurnHistory = {
  turns: Turn[];
  currentRole: TurnRole | null;
  currentContent: string;
  currentBlocks: StreamingTurnBlock[];
  /** Uncollapsed tool rows for the on-demand /tools view. */
  toolDetails?: string[];
  lastTurnToolDetailStart?: number;
  scrollTop: number;
  followBottom: boolean;
  hasMoreAbove?: boolean;
  hasMoreBelow?: boolean;
  /** 每个 history 实例自有的图形开关；缺省为 false（文字附件提示）。 */
  graphicsEnabled?: boolean;
  /** Whether collapsed tool blocks render their expanded detail lines in place (Ctrl+O). */
  toolsExpanded?: boolean;
};

/** 图片占位布局选项；缺省等价于无图片、图形关闭。 */
export type TurnLayoutOptions = {
  images?: readonly TurnImage[];
  graphicsEnabled?: boolean;
};

export const MAX_TUI_HISTORY_TURNS = 500;
export const MAX_TUI_HISTORY_BYTES = 4 * 1024 * 1024;
const MAX_COMPACT_HEAD_LINES = 200;
const MAX_COMPACT_TAIL_LINES = 100;
const COMPACT_MARKER = "⋯";

const utf8Bytes = (value: string) => new TextEncoder().encode(value).byteLength;

function compactTurnContent(content: string): string {
  const lines = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  if (lines.length <= MAX_COMPACT_HEAD_LINES + MAX_COMPACT_TAIL_LINES) return content;
  const omitted = lines.length - MAX_COMPACT_HEAD_LINES - MAX_COMPACT_TAIL_LINES;
  return [
    ...lines.slice(0, MAX_COMPACT_HEAD_LINES),
    `${COMPACT_MARKER} ${omitted} lines elided`,
    ...lines.slice(-MAX_COMPACT_TAIL_LINES),
  ].join("\n");
}

function trimHistoryToBudget(history: TurnHistory): void {
  while (history.turns.length > MAX_TUI_HISTORY_TURNS) history.turns.shift();
  let bytes = history.turns.reduce((sum, turn) => sum + utf8Bytes(turn.content), 0);
  while (history.turns.length > 1 && bytes > MAX_TUI_HISTORY_BYTES) {
    const removed = history.turns.shift()!;
    bytes -= utf8Bytes(removed.content);
  }
}

type TurnLineCacheEntry = {
  width: number;
  color: boolean;
  /**
   * Theme fingerprint. `/theme` changes both the accent foreground and the
   * user-bubble wash; without this the cache would replay rows painted in the
   * previous theme's colors.
   */
  themeFingerprint: string;
  /** 图形开关与图片元数据签名变化都会改变占位行数，必须参与失效判定。 */
  graphicsEnabled: boolean;
  toolsExpanded: boolean;
  imagesSignature: string;
  lines: string[];
  layoutRows: TurnLayoutRow[];
};

function isTurnLineCacheValid(
  cached: TurnLineCacheEntry,
  turn: Turn,
  contentWidth: number,
  colorEnabled: boolean,
  themeFingerprint: string,
  graphicsEnabled: boolean,
  toolsExpanded = false,
): boolean {
  return (
    cached.width === contentWidth &&
    cached.color === colorEnabled &&
    cached.themeFingerprint === themeFingerprint &&
    cached.graphicsEnabled === graphicsEnabled &&
    cached.toolsExpanded === toolsExpanded &&
    cached.imagesSignature === turnImagesSignature(turn.images)
  );
}

/** Finalized turns are immutable; cache entries GC when truncation drops them. */
// Scenario D calibration (fresh child process per capacity; 500 turns, 90
// overlapping back/forth 20-turn viewports). Hit rate / retained cache lines:
//   16 = 35.0% / 48 lines    32 = 51.7% / 96 lines
//   64 = 61.7% / 192 lines   128 = 75.0% / 384 lines
// Retained lines is the deterministic cost signal and scales linearly with
// capacity; heapUsed was NOT reproducible across runs even with per-capacity
// child processes and GC medians (16/32 repeatedly measured *higher* than 64),
// so it is deliberately not used as a decision input here.
// 64 is selected: 128 doubles cache volume to buy +13.3 points, and hit rate
// has clearly entered diminishing returns by then.
const TURN_LINE_CACHE_CAPACITY = 64;
const turnLineCache = new Map<Turn, TurnLineCacheEntry>();

export type TurnLineCacheStats = {
  size: number;
  capacity: number;
  hits: number;
  misses: number;
  evictions: number;
};

let turnLineCacheHits = 0;
let turnLineCacheMisses = 0;
let turnLineCacheEvictions = 0;


/** Test/benchmark-only snapshot; callers cannot mutate cache state through it. */
export function getTurnLineCacheStats(): TurnLineCacheStats {
  return { size: turnLineCache.size, capacity: TURN_LINE_CACHE_CAPACITY, hits: turnLineCacheHits, misses: turnLineCacheMisses, evictions: turnLineCacheEvictions };
}

/** Test/benchmark-only reset; production code does not call this. */
export function resetTurnLineCacheStats(): void {
  turnLineCache.clear();
  turnLineCacheHits = 0;
  turnLineCacheMisses = 0;
  turnLineCacheEvictions = 0;
}

function getCachedTurnLine(turn: Turn): TurnLineCacheEntry | undefined {
  const cached = turnLineCache.get(turn);
  if (cached) {
    turnLineCacheHits += 1;
    turnLineCache.delete(turn);
    turnLineCache.set(turn, cached);
  } else {
    turnLineCacheMisses += 1;
  }
  return cached;
}

function setCachedTurnLine(turn: Turn, entry: TurnLineCacheEntry): void {
  turnLineCache.delete(turn);
  turnLineCache.set(turn, entry);
  while (turnLineCache.size > TURN_LINE_CACHE_CAPACITY) {
    turnLineCache.delete(turnLineCache.keys().next().value!);
    turnLineCacheEvictions += 1;
  }
}

/**
 * Line-count cache: how many terminal rows a finalized turn occupies at a
 * given width. Deliberately keyed by width ONLY — ANSI styling, bubble surface
 * and separators never change wrap counts (styles are zero-width and turn
 * separators live outside the cache). This is what lets renderHistory rebuild
 * its row-offset index without re-running markdown when /theme or the
 * background auto-follow poller invalidate the render cache: counts survive,
 * so only the visible window needs repainting instead of all 400 turns.
 */
const turnLineCountCache = new WeakMap<Turn, Map<string, number>>();

/** 行数缓存键：宽度 + 图形开关 + 工具展开态 + 图片签名；任一变化都不会复用旧计数。 */
function lineCountCacheKey(
  contentWidth: number,
  graphicsEnabled: boolean,
  turn: Turn,
  toolsExpanded = false,
): string {
  return `${contentWidth}|${graphicsEnabled ? 1 : 0}|${toolsExpanded ? 1 : 0}|${turnImagesSignature(turn.images)}`;
}

function resolveTurnRenderContent(turn: Turn, toolsExpanded: boolean): string {
  if (!toolsExpanded || turn.role !== "assistant" || !turn.blocks?.length) {
    return turn.content;
  }
  if (!turn.blocks.some((b) => b.kind === "tool" && b.expandedContent !== undefined)) {
    return turn.content;
  }
  return compactTurnContent(
    turn.blocks.map((b) => b.expandedContent ?? b.content).join(""),
  );
}

function resolveCurrentTurnRenderContent(history: TurnHistory): string {
  if (
    history.toolsExpanded !== true ||
    history.currentRole !== "assistant" ||
    history.currentBlocks.length === 0
  ) {
    return history.currentContent;
  }
  if (!history.currentBlocks.some((b) => b.kind === "tool" && b.expandedContent !== undefined)) {
    return history.currentContent;
  }
  return history.currentBlocks.map((b) => b.expandedContent ?? b.content).join("");
}

type HistoryFrameBuffer = {
  rows: number;
  columns: number;
  inputLines: number;
  reservedRows?: number;
  topReservedRows?: number;
  lines: string[];
};

const frameBufferByOutput = new WeakMap<object, HistoryFrameBuffer>();

export function resetHistoryFrameDiffCache(output?: NodeJS.WritableStream): void {
  if (output && typeof output === "object") {
    frameBufferByOutput.delete(output);
  }
}

export function createTurnHistory(): TurnHistory {
  return {
    turns: [],
    currentRole: null,
    currentContent: "",
    currentBlocks: [],
    scrollTop: 0,
    followBottom: true,
  };
}

export function formatToolDetails(history: TurnHistory, last: boolean): string {
  return (last ? history.toolDetails?.slice(history.lastTurnToolDetailStart ?? 0) : history.toolDetails)?.join("") ?? "";
}

export function startTurn(history: TurnHistory, role: TurnRole, options?: { continueAssistantTurn?: boolean }) {
  if (history.currentRole !== null && history.currentContent) {
    finalizeCurrentTurn(history);
  }
  if (role === "assistant" && !options?.continueAssistantTurn) {
    history.lastTurnToolDetailStart = history.toolDetails?.length ?? 0;
  }
  history.currentRole = role;
  history.currentContent = "";
  history.currentBlocks = [];
  resetStreamingTurnCache();
}

export function appendToCurrentTurn(history: TurnHistory, chunk: string) {
  history.currentContent += chunk;
  appendCurrentBlock(history, "assistant", chunk);
}

function appendCurrentBlock(
  history: TurnHistory,
  kind: TurnBlock["kind"],
  chunk: string,
) {
  if (!chunk) return;
  const last = history.currentBlocks.at(-1);
  if (last?.kind === kind && !last.runWindow && !last.treeGroup) {
    last.content = applyTerminalOutputToText(last.content, chunk);
  } else {
    history.currentBlocks.push({
      kind,
      content: applyTerminalOutputToText("", chunk),
    });
  }
}

export function finalizeCurrentTurn(history: TurnHistory) {
  if (history.currentRole !== null) {
    let content = history.currentContent;
    const blocks: TurnBlock[] = [];
    // Collapse back-to-front so each window's recorded offset still applies.
    for (let index = history.currentBlocks.length - 1; index >= 0; index--) {
      const block = history.currentBlocks[index];
      const window = block.runWindow;
      const end = window ? window.start + block.content.length : 0;
      if (window && content.slice(window.start, end) === block.content) {
        const summary = `${window.finalizedSummary}\n`;
        content = content.slice(0, window.start) + summary + content.slice(end);
        blocks.push({
          kind: block.kind,
          content: summary,
          ...(block.expandedContent !== undefined ? { expandedContent: block.expandedContent } : {}),
        });
      } else {
        blocks.push({
          kind: block.kind,
          content: block.content,
          ...(block.expandedContent !== undefined ? { expandedContent: block.expandedContent } : {}),
        });
      }
    }
    blocks.reverse();
    history.turns.push({
      role: history.currentRole,
      content: compactTurnContent(content),
      ...(history.currentRole === "assistant" && history.currentBlocks.length > 0
        ? {
            blocks: blocks
              .map((block) => ({
                ...block,
                content: compactTurnContent(block.content),
                ...(block.expandedContent !== undefined
                  ? { expandedContent: compactTurnContent(block.expandedContent) }
                  : {}),
              }))
              .filter((block) => block.content.length > 0 || (block.expandedContent?.length ?? 0) > 0),
          }
        : {}),
    });
    history.currentRole = null;
    history.currentContent = "";
    history.currentBlocks = [];
    resetStreamingTurnCache();
    trimHistoryToBudget(history);
  }
}

/**
 * 追加一条本地命令/事件回显 turn。用于 slash 命令回显（/switch、/context
 * 等）以及异步系统反馈（Turn stopped、Quota exhausted 等）——这些都不
 * 是真实对话，用 `local` 角色与 user/assistant 视觉区分。
 *
 * 先收尾任何进行中的 streaming turn，再追加 finalized 的 local turn。
 * `command` 为空字符串时表示无对应命令的系统反馈，渲染时省略 `› ` 前缀。
 */
export function appendLocalTurn(
  history: TurnHistory,
  command: string,
  output: string,
) {
  finalizeCurrentTurn(history);
  history.turns.push({
    role: "local",
    command,
    content: compactTurnContent(output),
  });
  trimHistoryToBudget(history);
  resetStreamingTurnCache();
}

function readTreePayload(chunk: string): TuiTreePayload {
  return JSON.parse(chunk.slice(TUI_TREE_MARKER.length).replace(/\u0002\n?$/, ""));
}

function applyTreeRewrite(text: string, payload: TuiTreePayload): string | null {
  if (payload.previousLines && payload.lines) {
    // Walk just the tail and require a complete, contiguous row-by-row match.
    let end = text.length - Number(text.endsWith("\n"));
    for (let i = payload.previousLines.length - 1; i >= 0; i--) {
      if (end < 0) return null;
      const start = end === 0 ? 0 : text.lastIndexOf("\n", end - 1) + 1;
      if (stripAnsi(text.slice(start, end)) !== stripAnsi(payload.previousLines[i])) return null;
      end = start - 1;
    }
    return `${text.slice(0, end + 1)}${payload.lines.join("\n")}\n`;
  }
  const tree = `● ${payload.summary}`;
  const hadTrailingNewline = text.endsWith("\n");
  const body = hadTrailingNewline ? text.slice(0, -1) : text;
  const bodyLines = body.split("\n");
  const plainLines = bodyLines.map((line) => stripAnsi(line));
  const tail = plainLines.at(-1) ?? "";
  // The second result replaces exactly the immediately preceding flat row.
  // Never scan past it: a failure/action row must remain visible and break the
  // group rather than being swallowed by a later tree.
  // 树头两种拼写都要认：图标/标签 + 历史 transcript 里的本地化工具名。
  const labels = TUI_TREE_TOOLS[payload.kind].flatMap((name) => {
    const fam = toolFamilyOf(name);
    return [fam.icon, fam.en, fam.zh, ...toolLabelVariants(name)];
  });
  // Support both unified `● ` and legacy `▸ ...  ✓` flat/summary headers.
  const flatLabel =
    tail.match(/^▸ (.+?)(?: · .*?)?  ✓(?: \d+(?:\.\d+)?(?:ms|s))*$/)?.[1] ??
    tail.match(/^● (.+?)(?: · .*?)?(?:  ✓(?: \d+(?:\.\d+)?(?:ms|s))*)?$/)?.[1];
  const summaryLabel = tail.match(/^(?:●|▸) (.+?) \(\d+\) · .*$/)?.[1];
  // The formatter carries the exact prior rendered row as a replacement token.
  // This survives arbitrary width/locale clipping without parsing its title.
  // Legacy producers without a token retain the old display compatibility.
  if (payload.previousRow !== undefined) {
    if (tail.trimEnd() !== payload.previousRow) return null;
  } else if (!labels.includes(flatLabel ?? "") && summaryLabel !== labels[0]) return null;
  const prefix = bodyLines.length < 2 ? "" : `${bodyLines.slice(0, -1).join("\n")}\n`;
  return `${prefix}${tree}\n`;
}

function formatExpandedGroupBlock(
  headerLine: string,
  rawLeafDetails: readonly string[],
): string {
  const cleanHeader = headerLine.replace(/\n$/, "");
  const hasAnsi =
    cleanHeader.includes("\x1b") || rawLeafDetails.some((d) => d.includes("\x1b"));
  const rail = hasAnsi ? `  ${themeText("│", "chrome", true)} ` : "  │ ";
  const outLines: string[] = [cleanHeader];
  const leaves = rawLeafDetails.filter((d) => d.trim().length > 0);
  for (let i = 0; i < leaves.length; i++) {
    const lines = leaves[i]!.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
    const firstLine = lines[0] ?? "";
    const plainFirst = stripAnsi(firstLine);
    let leafBody: string;
    if (/^[✗!] /.test(plainFirst)) {
      leafBody = firstLine;
    } else {
      leafBody = firstLine.replace(/^(?:\x1b\[[0-9;]*m)*[●▸](?:\x1b\[[0-9;]*m)*\s+/, "");
      if (hasAnsi) {
        leafBody = leafBody.replace(
          /^\x1b\[1m([^\x1b]+)\x1b\[0m/,
          (_, verb: string) => themeText(verb, "muted", true),
        );
      }
    }
    outLines.push(`${rail}${leafBody}`);
    for (let j = 1; j < lines.length; j++) {
      const sub = lines[j]!;
      const plainSub = stripAnsi(sub).replace(/^  │ /, "").replace(/^  /, "");
      const body = hasAnsi ? themeText(plainSub, "chrome", true) : plainSub;
      outLines.push(`${rail}  ${body}`);
    }
  }
  return `${outLines.join("\n")}\n`;
}

export function applyOutputChunkToCurrentTurn(
  history: TurnHistory,
  chunk: string,
  kind: TurnBlock["kind"] = "assistant",
): boolean {
  if (kind === "tool") {
    const payload = chunk.startsWith(TUI_TREE_MARKER) ? readTreePayload(chunk) : null;
    const detailChunk = payload ? (payload.details ?? payload.fallback) : toolRowDetailLine(chunk);
    const details = (history.toolDetails ??= []);
    details.push(detailChunk);
    // Match transcript retention rather than accumulating an unbounded log.
    while (details.length > MAX_TUI_HISTORY_TURNS * 10) {
      details.shift();
      history.lastTurnToolDetailStart = Math.max(0, (history.lastTurnToolDetailStart ?? 0) - 1);
    }
    const appendToolBlock = (collapsedChunk: string, detailText: string) => {
      if (!collapsedChunk && !detailText) return;
      const entry = { collapsed: collapsedChunk, detail: detailText || collapsedChunk };
      const last = history.currentBlocks.at(-1);
      if (last?.kind === "tool" && !last.runWindow && !last.treeGroup) {
        const prevExpanded = last.expandedContent ?? last.content;
        if (collapsedChunk) {
          last.content = applyTerminalOutputToText(last.content, collapsedChunk);
        }
        if (detailText) {
          const nextExpanded = applyTerminalOutputToText(prevExpanded, detailText);
          if (nextExpanded !== last.content || last.expandedContent !== undefined) {
            last.expandedContent = nextExpanded;
          }
        }
        (last.detailEntries ??= []).push(entry);
      } else {
        const nextContent = collapsedChunk ? applyTerminalOutputToText("", collapsedChunk) : "";
        const nextExpanded = detailText ? applyTerminalOutputToText("", detailText) : nextContent;
        history.currentBlocks.push({
          kind: "tool",
          content: nextContent,
          ...(nextExpanded !== nextContent ? { expandedContent: nextExpanded } : {}),
          detailEntries: [entry],
        });
      }
    };
    if (payload) {
      const appendFallback = () => {
        if (payload.fallback) {
          history.currentContent = applyTerminalOutputToText(history.currentContent, payload.fallback);
        }
        appendToolBlock(payload.fallback, detailChunk);
      };
      if (payload.appendOnly) {
        appendFallback();
        return true;
      }
      const lastBlock = history.currentBlocks.at(-1);
      const rewrittenTree = applyTreeRewrite(history.currentContent, payload);
      if (payload.previousLines && payload.lines) {
        const rewrittenBlock = lastBlock?.kind === "tool" ? applyTreeRewrite(lastBlock.content, payload) : null;
        if (rewrittenTree !== null && rewrittenBlock !== null && lastBlock) {
          const window = `${payload.lines.join("\n")}\n`;
          const header = payload.expandedSummary ?? payload.finalizedSummary ?? payload.lines[0]!;
          if (lastBlock.runWindow) {
            lastBlock.content = window;
            if (payload.finalizedSummary !== undefined) {
              lastBlock.runWindow.finalizedSummary = payload.finalizedSummary;
            }
            if (payload.expandedSummary !== undefined) {
              lastBlock.runWindow.expandedSummary = payload.expandedSummary;
            }
            lastBlock.runWindow.start = rewrittenTree.length - window.length;
            if (detailChunk) lastBlock.runWindow.leafDetails.push(detailChunk);
            lastBlock.expandedContent = formatExpandedGroupBlock(header, lastBlock.runWindow.leafDetails);
          } else {
            const prefix = rewrittenBlock.slice(0, -window.length);
            const entries = lastBlock.detailEntries ?? [];
            const visibleIndices: number[] = [];
            for (let idx = 0; idx < entries.length; idx++) {
              if (entries[idx]!.collapsed.length > 0) visibleIndices.push(idx);
            }
            const takeCount = Math.min(payload.previousLines.length, visibleIndices.length);
            const groupIndexSet = new Set(visibleIndices.slice(visibleIndices.length - takeCount));
            const prefixEntries = entries.filter((_, idx) => !groupIndexSet.has(idx));
            const prevLeafDetails = entries.filter((_, idx) => groupIndexSet.has(idx)).map((e) => e.detail);
            const runLeafDetails =
              prevLeafDetails.length > 0
                ? [...prevLeafDetails, ...(detailChunk ? [detailChunk] : [])]
                : [
                    ...lastBlock.content.slice(prefix.length).replace(/\n$/, "").split("\n").filter(Boolean),
                    ...(detailChunk ? [detailChunk] : []),
                  ];
            const prefixExpanded = prefixEntries.map((e) => e.detail).join("");
            history.currentBlocks.pop();
            if (prefix || prefixExpanded) {
              history.currentBlocks.push({
                kind: "tool",
                content: prefix,
                ...(prefixExpanded && prefixExpanded !== prefix ? { expandedContent: prefixExpanded } : {}),
              });
            }
            history.currentBlocks.push({
              kind: "tool",
              content: window,
              expandedContent: formatExpandedGroupBlock(header, runLeafDetails),
              ...(payload.finalizedSummary !== undefined && {
                runWindow: {
                  start: rewrittenTree.length - window.length,
                  finalizedSummary: payload.finalizedSummary,
                  expandedSummary: payload.expandedSummary,
                  leafDetails: runLeafDetails,
                },
              }),
            });
          }
          history.currentContent = rewrittenTree;
          return true;
        }
      } else if (rewrittenTree !== null) {
        history.currentContent = rewrittenTree;
        const treeBlock = `● ${payload.summary}\n`;
        const expandedHeader = `● ${payload.expandedSummary ?? payload.summary}`;
        if (lastBlock?.kind === "tool" && lastBlock.treeGroup) {
          lastBlock.content = treeBlock;
          lastBlock.treeGroup.expandedSummary = expandedHeader;
          if (detailChunk) lastBlock.treeGroup.leafDetails.push(detailChunk);
          lastBlock.expandedContent = formatExpandedGroupBlock(
            expandedHeader,
            lastBlock.treeGroup.leafDetails,
          );
        } else if (lastBlock?.kind === "tool") {
          const rewrittenBlock = applyTreeRewrite(lastBlock.content, payload);
          const prefix =
            rewrittenBlock !== null ? rewrittenBlock.slice(0, -treeBlock.length) : lastBlock.content;
          const entries = lastBlock.detailEntries ?? [];
          let lastVisibleIdx = -1;
          for (let idx = entries.length - 1; idx >= 0; idx--) {
            if (entries[idx]!.collapsed.length > 0) {
              lastVisibleIdx = idx;
              break;
            }
          }
          const prefixEntries =
            lastVisibleIdx >= 0 ? entries.filter((_, idx) => idx !== lastVisibleIdx) : entries;
          const firstLeaf =
            lastVisibleIdx >= 0
              ? entries[lastVisibleIdx]!.detail
              : rewrittenBlock !== null
                ? lastBlock.content.slice(prefix.length)
                : "";
          const leafDetails = [firstLeaf, detailChunk].filter(Boolean);
          const prefixExpanded = prefixEntries.map((e) => e.detail).join("");
          history.currentBlocks.pop();
          if (prefix || prefixExpanded) {
            history.currentBlocks.push({
              kind: "tool",
              content: prefix,
              ...(prefixExpanded && prefixExpanded !== prefix ? { expandedContent: prefixExpanded } : {}),
            });
          }
          history.currentBlocks.push({
            kind: "tool",
            content: treeBlock,
            expandedContent: formatExpandedGroupBlock(expandedHeader, leafDetails),
            treeGroup: { expandedSummary: expandedHeader, leafDetails },
          });
        } else {
          const leafDetails = detailChunk ? [detailChunk] : [];
          history.currentBlocks.push({
            kind: "tool",
            content: treeBlock,
            expandedContent: formatExpandedGroupBlock(expandedHeader, leafDetails),
            treeGroup: { expandedSummary: expandedHeader, leafDetails },
          });
        }
        return true;
      }
      // Only the newest result is new: earlier items are already visible.
      // Return false to reset the formatter, independently of repainting.
      appendFallback();
      return false;
    }
    const next = applyTerminalOutputToText(history.currentContent, chunk);
    if (next === history.currentContent) return false;
    history.currentContent = next;
    appendToolBlock(chunk, detailChunk);
    return true;
  }
  const next = applyTerminalOutputToText(history.currentContent, chunk);
  if (next === history.currentContent) return false;
  history.currentContent = next;
  appendCurrentBlock(history, kind, chunk);
  return true;
}

/** True when the first non-tool prose line will be a rendered box (table or code fence). */
function firstAnchorIsBoxBlock(content: string, state: AssistantLayoutState): boolean {
  if (state.anchored) return false;
  let inTool = state.inToolBlock;
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const plain = stripAnsi(lines[i] ?? "");
    if (plain.trim().length === 0 || plain.startsWith("[nolo]")) continue;
    if (/^[●▸✦✗!]/.test(plain)) {
      inTool = true;
      continue;
    }
    if (inTool && /^\s+/.test(plain)) continue;
    if (/^[ ]{0,3}(?:`{3,}|~{3,})/.test(plain)) return true;
    const next = stripAnsi(lines[i + 1] ?? "");
    if (isTableRow(plain) && isTableSeparatorLine(next)) {
      return true;
    }
    return false;
  }
  return false;
}

/** True when the first non-tool prose line is a Markdown heading (flush-left without `◈ `). */
function firstAnchorIsHeading(content: string, state: AssistantLayoutState): boolean {
  if (state.anchored) return false;
  let inTool = state.inToolBlock;
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? "";
    const plain = stripAnsi(raw);
    if (plain.trim().length === 0 || plain.startsWith("[nolo]")) continue;
    if (/^[●▸✦✗!]/.test(plain)) {
      inTool = true;
      continue;
    }
    if (inTool && /^\s+/.test(plain)) continue;
    if (/^#{1,6}\s+/.test(plain)) return true;
    if (raw.startsWith("\x1b[1m\x1b[4m") || plain.startsWith("▪ ")) return true;
    if (raw.startsWith("\x1b[1m") && raw.endsWith("\x1b[0m") && (lines[i + 1] ?? "").trim() === "") {
      return true;
    }
    return false;
  }
  return false;
}

/** Replace model-side collapsed-paste references with a clean human-readable chip for display. */
function formatUserPasteReferencesForDisplay(line: string, colorEnabled: boolean): string {
  if (!line.includes("readPastedText(pasteId=")) return line;
  const locale = getCliLocale() === "zh" ? "zh" : "en";
  const mutedSeq = colorEnabled ? themeColorSequence("muted") : "";
  COLLAPSED_PASTE_MODEL_REFERENCE_RE.lastIndex = 0;
  return line.replace(COLLAPSED_PASTE_MODEL_REFERENCE_RE, (match, idRaw) => {
    const id = Number(idRaw);
    const meta = match.match(/·\s*(\d+)\s+lines\s*·\s*([^;]+);/);
    const label = meta
      ? locale === "zh"
        ? `已粘贴文本 #${id} · ${meta[1]} 行 · ${meta[2]!.trim()}`
        : `Pasted text #${id} · ${meta[1]} lines · ${meta[2]!.trim()}`
      : locale === "zh"
        ? `已粘贴文本 #${id}`
        : `Pasted text #${id}`;
    const chip = `[${label}]`;
    return colorEnabled ? `\x1b[22m${mutedSeq}${chip}\x1b[39m\x1b[1m` : chip;
  });
}

function styleAssistantTurn(
  content: string,
  colorEnabled: boolean,
  state = assistantLayoutState(),
  contentWidth?: number,
  codeKindsOut?: Array<"code" | "label" | undefined>,
): string {
  // Tool rows arrive padded for standalone output. Remove only their surface
  // padding before history wrapping; margins are painted at the viewport edge.
  content = content.split("\n").map(line =>
    /^[●▸✦✗]/.test(stripAnsi(line)) && /\x1b\[(?:48;2;[0-9;]+|100)m/.test(line)
      ? line.replace(/ +(?=(?:\x1b\[[0-9;]*m)*$)/, "")
      : line,
  ).join("\n");
  // When the first anchored line is a box block (table / code fence), the ◈
  // prefix + matching continuation indent consume `anchorWidth` columns (2 in
  // narrow mode, 3 in wide mode), so size tables within `contentWidth - anchorWidth`
  // to prevent wrapTranscriptLine from splitting borders or trailing CJK chars.
  const boxNeedsAnchorIndent = firstAnchorIsBoxBlock(content, state);
  const headingOmitAnchor = firstAnchorIsHeading(content, state);
  const anchorWidth = displayWidth("◈ ");
  const anchorIndent = " ".repeat(anchorWidth);
  const tableWidth =
    typeof contentWidth === "number" && contentWidth > 0
      ? Math.max(1, contentWidth - (boxNeedsAnchorIndent ? anchorWidth : 0))
      : undefined;
  const formatted = formatAssistantDisplay(content, {
    trimEdges: false,
    width: tableWidth,
    markCodeRows: true,
  }).split("\n").map((markedLine) => {
    const kind = markedLine.startsWith(CODE_ROW_MARKER)
      ? "code"
      : markedLine.startsWith(CODE_LABEL_ROW_MARKER)
        ? "label"
        : undefined;
    codeKindsOut?.push(kind);
    return kind ? markedLine.slice(1) : markedLine;
  }).join("\n");
  const highlighted = colorEnabled
    ? formatted
    : resolveCliHyperlinkEnabled()
      ? stripAnsiKeepingOsc8(formatted)
      : stripAnsi(formatted);
  const rawLines = highlighted.split("\n");
  let { anchored, inToolBlock } = state;
  let alignAnchoredBoxBlock = false;
  const isBorderlessTableRule = (text: string) =>
    /^[─-]+(?:[┼+][─-]+)+$/.test(text);
  const isBorderlessTableRow = (text: string) =>
    /^ .* (?:│|\|) /.test(text);
  const isBorderlessTableLine = (text: string) =>
    isBorderlessTableRule(text) || isBorderlessTableRow(text);
  const startsBorderlessTable = (startIdx: number): boolean => {
    if (!isBorderlessTableRow(stripAnsi(rawLines[startIdx] ?? ""))) return false;
    for (let j = startIdx + 1; j < rawLines.length; j += 1) {
      const candidate = stripAnsi(rawLines[j] ?? "");
      if (isBorderlessTableRule(candidate)) return true;
      if (!isBorderlessTableRow(candidate)) return false;
    }
    return false;
  };
  const styledLines = rawLines.map((line, idx) => {
    const plain = stripAnsi(line);
    if (!anchored && plain.trim().length > 0 && !plain.startsWith("[nolo]")) {
      // 工具顶层行（●/▸/✦/✗）进入工具块，卡片续行属于工具块；正文首行退出工具块并挂载 ◈ 锚点
      if (/^[●▸✦✗!]/.test(plain)) {
        inToolBlock = true;
      } else if (inToolBlock && /^\s+/.test(plain)) {
        // 工具卡片缩进详情，保持在工具块中
      } else {
        inToolBlock = false;
        anchored = true;
        if (headingOmitAnchor) {
          return line;
        }
        if (
          /^(?:[┌╭]─|\+-)/.test(plain) ||
          startsBorderlessTable(idx)
        ) {
          alignAnchoredBoxBlock = true;
        }
        const anchorPrefix = colorEnabled
          ? `${themeColorSequence("chrome")}◈\x1b[39m `
          : "◈ ";
        return `${anchorPrefix}${line}`;
      }
    } else if (alignAnchoredBoxBlock) {
      // Align remaining rows of an anchored table / code fence under the ◈ prefix.
      if (/^(?:[│├└╰]|\||\+-)/.test(plain) || isBorderlessTableLine(plain)) {
        if (/^[└╰]─/.test(plain)) {
          alignAnchoredBoxBlock = false;
        }
        return `${anchorIndent}${line}`;
      }
      alignAnchoredBoxBlock = false;
    }
    return line.startsWith("[nolo]") && colorEnabled
      ? themeText(line, "chrome", true)
      : line;
  });
  Object.assign(state, { anchored, inToolBlock });
  return styledLines.join("\n");
}

const USER_BUBBLE_RIGHT_PAD = 2;

function gutterForRole(role: TurnRole, colorEnabled: boolean) {
  if (role === "user") {
    const accentSeq = colorEnabled ? themeColorSequence("accent") : "";
    const prefix = colorEnabled ? `${accentSeq}\x1b[1m▌  \x1b[0m` : "▌  ";
    return { prefix, prefixWidth: 3 };
  }
  if (role === "local") {
    const dimSeq = colorEnabled ? "\x1b[2m" : "";
    const resetSeq = colorEnabled ? "\x1b[0m" : "";
    return { prefix: `${dimSeq}  ${resetSeq}`, prefixWidth: 2 };
  }
  return { prefix: "", prefixWidth: 0 };
}

/**
 * Layout one turn into rows with exact source metadata for hit-test and selection.
 */
export function layoutTurnRows(
  role: TurnRole,
  content: string,
  contentWidth: number,
  colorEnabled: boolean,
  command?: string,
  options?: TurnLayoutOptions,
): TurnLayoutRow[] {
  const textRows = layoutTextRows(role, content, contentWidth, colorEnabled, command);
  const images = options?.images;
  if (!images || images.length === 0) return textRows;
  const bodyEnd = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n").length;
  const gutter = gutterForRole(role, colorEnabled);
  const imageContentWidth = Math.max(1, contentWidth - gutter.prefixWidth);
  const rawImageRows = layoutImageRows(images, imageContentWidth, options?.graphicsEnabled === true, bodyEnd);
  const imageRows: TurnLayoutRow[] = rawImageRows.map((r) => {
    let rendered = r.rendered;
    if (gutter.prefixWidth > 0) {
      rendered = `${gutter.prefix}${rendered}`;
    }
    return {
      rendered,
      sourceStart: r.sourceStart,
      sourceEnd: r.sourceEnd,
      prefixWidth: gutter.prefixWidth,
      image: r.image,
    };
  });
  return [...textRows, ...imageRows];
}

type AssistantLayoutState = {
  anchored: boolean;
  inToolBlock: boolean;
  fenceMarker: string | null;
  inRenderedFence: boolean;
};

function assistantLayoutState(): AssistantLayoutState {
  return { anchored: false, inToolBlock: false, fenceMarker: null, inRenderedFence: false };
}

function layoutTextRows(
  role: TurnRole,
  content: string,
  contentWidth: number,
  colorEnabled: boolean,
  command?: string,
  state = assistantLayoutState(),
): TurnLayoutRow[] {
  content = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (role === "user") {
    const logicalLines = content.split("\n");
    const accentSeq = colorEnabled ? themeColorSequence("accent") : "";
    const surfaceSeq = colorEnabled ? userBubbleSurfaceBackgroundSequence() : "";
    const firstPrefix = colorEnabled ? `${accentSeq}\x1b[1m▌  \x1b[0m` : "▌  ";
    const multilinePrefix = colorEnabled ? `${accentSeq}\x1b[1m▌  \x1b[0m` : "▌  ";
    const hangingIndent = colorEnabled ? `${accentSeq}\x1b[1m▌  \x1b[0m` : "▌  ";
    // Body text: clean primary terminal foreground + bold on a compact neutral
    // bubble surface, anchored by the heavy accent ▌  bar. Keeping prose on
    // default foreground avoids a saturated blue wall while the content-fit
    // neutral card keeps user prompts immediately scannable without stretching
    // a full-width banner across short messages.
    const boldOn = colorEnabled ? "\x1b[1m" : "";
    const boldOff = colorEnabled ? "\x1b[22m" : "";
    const fgOff = colorEnabled ? "\x1b[39m" : "";
    const prefixWidth = 3;

    let lineSourceStart = 0;
    const rows: TurnLayoutRow[] = [];
    for (let i = 0; i < logicalLines.length; i++) {
      const line = logicalLines[i]!;
      const displayLine = formatUserPasteReferencesForDisplay(line, colorEnabled);
      const prefix = i === 0 ? firstPrefix : multilinePrefix;
      const styledLine = `${prefix}${boldOn}${displayLine}${boldOff}${fgOff}`;
      const prefixCharCount = prefix.length;
      const wrappedRows = wrapTranscriptLineWithLayout(
        styledLine,
        contentWidth,
        hangingIndent,
        lineSourceStart,
        prefixWidth,
        prefixCharCount,
        undefined,
        line.length,
      );
      for (const r of wrappedRows) {
        rows.push({
          rendered: r.rendered,
          sourceStart: r.sourceStart,
          sourceEnd: r.sourceEnd,
          prefixWidth: r.prefixWidth,
          sourceMapping: r.sourceMapping,
          softWrapped: r.softWrapped,
          softWrapJoiner: r.softWrapJoiner,
        });
      }
      lineSourceStart += line.length + 1;
    }
    const baseRows: TurnLayoutRow[] = rows.length > 0
      ? rows
      : [{ rendered: firstPrefix, sourceStart: 0, sourceEnd: 0, prefixWidth: 3 }];
    if (!surfaceSeq) return baseRows;
    let maxRowWidth = 0;
    for (const row of baseRows) {
      const width = visibleWidth(row.rendered);
      if (width > maxRowWidth) maxRowWidth = width;
    }
    const bubbleWidth = Math.min(contentWidth, maxRowWidth + USER_BUBBLE_RIGHT_PAD);
    return baseRows.map((row) => ({
      ...row,
      rendered: renderSurfaceLine({
        text: row.rendered,
        surface: surfaceSeq,
        padTo: bubbleWidth,
      }),
      compactSurface: true,
    }));
  }

  if (role === "local") {
    const dimSeq = colorEnabled ? "\x1b[2m" : "";
    const resetSeq = colorEnabled ? "\x1b[0m" : "";
    const rows: TurnLayoutRow[] = [];
    if (command) {
      const cmdPrefix = `${dimSeq}› `;
      const cmdLine = `${cmdPrefix}${command}${resetSeq}`;
      const cmdRows = wrapTranscriptLineWithLayout(
        cmdLine,
        contentWidth,
        "",
        0,
        2,
        cmdPrefix.length,
      );
      for (const r of cmdRows) {
        rows.push({
          rendered: r.rendered,
          sourceStart: 0,
          sourceEnd: 0,
          prefixWidth: 2,
          sourceMapping: undefined,
          softWrapped: r.softWrapped,
          softWrapJoiner: r.softWrapJoiner,
        });
      }
    }
    let lineSourceStart = 0;
    if (content) {
      for (const line of content.split("\n")) {
        const prefix = `${dimSeq}  `;
        const styledLine = `${prefix}${line}${resetSeq}`;
        const prefixCharCount = prefix.length;
        const wrappedRows = wrapTranscriptLineWithLayout(
          styledLine,
          contentWidth,
          "  ",
          lineSourceStart,
          2,
          prefixCharCount,
        );
        rows.push(...wrappedRows);
        lineSourceStart += line.length + 1;
      }
    }
    return rows.length > 0
      ? rows
      : [{ rendered: "", sourceStart: 0, sourceEnd: 0, prefixWidth: 2 }];
  }

  // Measure starts from the incoming block state, not the styling pass's
  // end state (a later prose line may already have exited a tool block).
  let { inToolBlock, fenceMarker, inRenderedFence } = state;
  const codeKinds: Array<"code" | "label" | undefined> = [];
  const styledEntry = styleAssistantTurn(content, colorEnabled, state, contentWidth, codeKinds);
  const styledLines = styledEntry.split("\n");
  const rawLines = content.split("\n");
  let rawIdx = 0;
  let rawOffset = 0;
  const rows: TurnLayoutRow[] = [];

  // styleAssistantTurn anchored the first assistant prose line (skipping [nolo]
  // and tool blocks); match the exact line that received the ◈ prefix so the
  // wrap bookkeeping (prefixWidth) never drifts.
  let anchored = false;
  for (let i = 0; i < styledLines.length; i++) {
    const styledLine = styledLines[i]!;

    // Check if this styled line is an inserted blank line (not in raw source)
    if (styledLine === "" && rawIdx < rawLines.length && rawLines[rawIdx] !== "") {
      rows.push({
        rendered: "",
        sourceStart: rawOffset,
        sourceEnd: rawOffset,
        prefixWidth: 0,
      });
      continue;
    }

    const rawLine = rawIdx < rawLines.length ? rawLines[rawIdx]! : "";
    const plainStyled = stripAnsi(styledLine);
    const isFirstLine =
      !anchored &&
      (styledLine.startsWith("◈ ") || plainStyled.startsWith("◈ "));
    if (isFirstLine) anchored = true;
    const anchorPrefix = isFirstLine
      ? (colorEnabled ? `${themeColorSequence("chrome")}◈\x1b[39m ` : "◈ ")
      : "";
    const prefixWidth = isFirstLine ? displayWidth("◈ ") : 0;
    const prefixCharCount = anchorPrefix.length;
    const rawLineLen = rawLine.length;
    // `sourceMapping` is only consumed by `tuiLinkHit.findMarkdownUrlInTurnRow` for
    // `[text](url)` Markdown links; non-link lines use identity offsets (`sourceStart + col`)
    // and avoid allocating per-character `number[]` arrays across long histories.
    const sourceMapping = rawLine.includes("](")
      ? buildSourceMapping(rawLine, styledLine, prefixCharCount)
      : undefined;
    const plain = plainStyled.startsWith("◈ ") ? plainStyled.slice(2) : plainStyled;
    const listMarker = plain.match(/^(\s*(?:\d+[.)]|[•*+-])\s+)/)?.[1];
    const rawPlain = stripAnsi(rawLine);
    const marker = rawPlain.match(/^\s*(`{3,}|~{3,})/)?.[1];
    const wasInFence = fenceMarker !== null;
    if (marker) {
      if (fenceMarker === null) fenceMarker = marker;
      else if (marker[0] === fenceMarker[0] && marker.length >= fenceMarker.length) fenceMarker = null;
    }
    // ASCII fences have one leading corner and no further '+' junctions.
    // Table borders (+---+---+) and ordinary '+-' prose are not fences.
    const trimmedPlain = plain.trimStart();
    const asciiFence = /^\+(?:-{24,}|- [^+]+ -{4,})$/.test(trimmedPlain);
    const renderedOpen = /^[┌╭]─/.test(trimmedPlain) || (asciiFence && !inRenderedFence);
    const renderedClose = /^[└╰]─/.test(trimmedPlain) || (asciiFence && inRenderedFence);
    if (renderedOpen && !inRenderedFence) inRenderedFence = true;
    if (/^[●▸✦✗!]/.test(plain)) inToolBlock = true;
    else if (plain.trim() && !/^\s/.test(plain)) inToolBlock = false;
    const structural = wasInFence || marker !== undefined || inRenderedFence ||
      inToolBlock || /^\s*[▎│|┃┌┐└┘├┤┬┴┼╭╮╰╯]/.test(plain) ||
      /^\s*[─-]+(?:[┼+][─-]+)+$/.test(plain) || /^ .* (?:│|\|) /.test(plain) ||
      /^\s*(?:[-─━═_*]\s*){3,}$/.test(plain);
    const wrapWidth = contentWidth;
    if (renderedClose) inRenderedFence = false;
    const railIndent = colorEnabled ? `  ${themeText("│", "chrome", true)} ` : "  │ ";
    const toolDetailHangingIndent =
      inToolBlock && /^  │   \S/.test(plain)
        ? `${railIndent}  `
        : inToolBlock && /^  │ /.test(plain)
          ? railIndent
          : inToolBlock && /^  [├└]─ /.test(plain)
            ? "     "
            : inToolBlock && /^     \S/.test(plain)
              ? "     "
              : inToolBlock && /^  (?:◎|◦|★|▎)/.test(plain)
                ? "    "
                : inToolBlock && /^  \S/.test(plain)
                  ? "  "
                  : "";
    const codeKind = codeKinds[i];
    const codeHangingIndent = codeKind === "code" ? "  " : "";
    const lineRows = wrapTranscriptLineWithLayout(
      styledLine,
      wrapWidth,
      listMarker
        ? " ".repeat(prefixWidth + displayWidth(listMarker))
        : toolDetailHangingIndent || codeHangingIndent,
      rawOffset,
      prefixWidth,
      prefixCharCount,
      sourceMapping,
      rawLineLen,
    );
    // Clipboard extraction trims rendered row ends. Move prose wrap whitespace
    // into the layout-owned joiner, so a narrower measure cannot glue words.
    if (!structural) {
      for (const row of lineRows) {
        if (!row.softWrapped) continue;
        const trailing = stripAnsi(row.rendered).match(/ +$/)?.[0] ?? "";
        if (!trailing) continue;
        row.rendered = row.rendered.replace(/ +(?=(?:\x1b\[[0-9;]*m)*$)/, "");
        row.sourceMapping = row.sourceMapping?.slice(0, -trailing.length);
        row.softWrapJoiner = trailing + (row.softWrapJoiner ?? "");
      }
    }
    if (codeKind) {
      for (const row of lineRows) {
        if (codeKind === "code") row.codeBlock = true;
        else row.codeLabel = true;
      }
    }
    rows.push(...lineRows);
    rawIdx += 1;
    rawOffset += rawLineLen + 1;
  }
  Object.assign(state, { inToolBlock, fenceMarker, inRenderedFence });
  return rows.length > 0
    ? rows
    : [{ rendered: "", sourceStart: 0, sourceEnd: 0, prefixWidth: 0 }];
}

export function getTurnLayoutRows(
  turn: Turn,
  contentWidth: number,
  colorEnabled: boolean,
  themeFingerprint: string,
  graphicsEnabled = false,
  toolsExpanded = false,
): TurnLayoutRow[] {
  const cached = getCachedTurnLine(turn);
  if (
    cached &&
    isTurnLineCacheValid(
      cached,
      turn,
      contentWidth,
      colorEnabled,
      themeFingerprint,
      graphicsEnabled,
      toolsExpanded,
    )
  ) {
    return cached.layoutRows;
  }
  const renderContent = resolveTurnRenderContent(turn, toolsExpanded);
  const layoutRows = layoutTurnRows(turn.role, renderContent, contentWidth, colorEnabled, turn.command, {
    images: turn.images,
    graphicsEnabled,
  });
  const lines = layoutRows.map((r) => r.rendered);
  setCachedTurnLine(turn, {
    width: contentWidth,
    color: colorEnabled,
    themeFingerprint,
    graphicsEnabled,
    toolsExpanded,
    imagesSignature: turnImagesSignature(turn.images),
    lines,
    layoutRows,
  });
  return layoutRows;
}

/** Decorate + wrap one turn; separators stay outside so position can vary. */
export function renderTurnBlock(
  role: TurnRole,
  content: string,
  contentWidth: number,
  colorEnabled: boolean,
  command?: string,
): string[] {
  return layoutTurnRows(role, content, contentWidth, colorEnabled, command).map((r) => r.rendered);
}

/**
 * 流式 turn 的增量渲染缓存（H1 优化：paint 成本与当前 turn 总行数解耦）。
 *
 * 结构：把当前 turn 源文本切成「已提交完整逻辑行」+「未完行 tail」两段。
 * 已提交段渲染一次后不再重排；每帧只重渲染 pendingTail（≈ 最近一个 tool block
 * 或当前未完行）。全量渲染仅在缓存失效（非纯追加/换宽换主题）或命中可疑
 * 内容守卫时发生，成本回退到旧实现（逐帧全量，正确性优先）。
 *
 * 安全模型（splice 等价性）：formatAssistantDisplay 的跨行状态只有
 * fence/mermaid（``` 奇偶）、多行数学块（$$ / \[ \]）、表格
 * （convertMarkdownTablesForTerminal + 逐行管道行）、polishAssistantStructure
 * 的标题呼吸 / 列表↔prose 空行 / \n{4,} 压缩。以上形态出现即放弃 splice
 * （该帧全量渲染并重新提交行缓存）；其余内容逐行渲染与整段渲染逐行一致
 * （assistantOutput 高亮器刻意 LINE-LOCAL）。首次 splice 另做一次与全量渲染的
 * 等价校验（失配 → 本 turn 永久关闭快路径）。NOLO_TUI_RENDER_VALIDATE=1 可强制
 * 每帧校验（等价性测试用）。
 */
export function resetStreamingTurnCache(): void {
  streamingLayoutCache = null;
}

/**
 * 当前流式 turn 的 layout 元数据增量缓存（选择高亮 / 复制需要每行的
 * sourceStart/sourceEnd/prefixWidth/softWrapped/softWrapJoiner）。
 *
 * 绘制与选择共用此缓存：把当前 turn 源文本切成「已提交完整逻辑行」+
 * 「未完 tail」，已提交段按段渲染一次后不再重排，每帧只重排 pendingTail；差别在于这里
 * 保留 selection 需要的元数据，因此等价性校验逐字段对照全量 layoutTurnRows（rendered
 * 之外的 offset / prefixWidth / softWrap / sourceMapping 全部比对），不是只比纯文本。
 *
 * 安全模型：非纯追加（含 \r 重写、内容收缩）、role/宽度/配色/
 * 主题变化一律失效重建；可疑内容（fence / 数学块 / 表格 / 标题与列表呼吸 / \r / \x00）
 * 与分段拼接边界一律回退全量布局；首次 splice 另做一次逐字段等价校验（NOLO_TUI_RENDER_VALIDATE=1
 * 可强制每帧校验），失配即本 turn 永久关闭快路径、回退旧行为。只有 assistant 走增量
 * （user / local 不逐字符流式，保持整段 layoutTurnRows）。
 */
type StreamingLayoutCache = {
  role: TurnRole;
  contentWidth: number;
  colorEnabled: boolean;
  themeFingerprint: string;
  /** 本 turn 完整源文本（含 pendingTail），纯追加判定基准。 */
  fullContent: string;
  /** 已提交完整逻辑行的 layout 行（按段渲染一次，之后不再重排）。 */
  committedRows: TurnLayoutRow[];
  committedState: AssistantLayoutState;
  /** 已提交源文本长度（截到最后一个 \n；0 = 尚无完整逻辑行）。 */
  completeContentLength: number;
  /** 最后一个 \n 之后的未完行源文本（"" = 干净行边界）。 */
  pendingTail: string;
  /** 已提交源文本的 ``` 翻转次数（奇偶 = 围栏内外状态）。 */
  fenceFlips: number;
  /** 已提交区域最后一个逻辑行（边界守卫用）。 */
  committedLastLine: string;
  /** 是否允许 append-splice（校验失配或非 assistant 时为 false）。 */
  fastPathEnabled: boolean;
  /** 快路径与全量布局的一次性逐字段等价校验是否已通过。 */
  spliceValidated: boolean;
  /** 上次 compose 的完整结果（内容未变时直接复用，零渲染成本）。 */
  lastRows: TurnLayoutRow[] | null;
};

let streamingLayoutCache: StreamingLayoutCache | null = null;

/** 逐字段比对两行 layout 元数据（selection/复制的等价性判据，不只看 rendered）。 */
function layoutLayoutRowEqual(a: TurnLayoutRow, b: TurnLayoutRow): boolean {
  if (a.rendered !== b.rendered) return false;
  if (a.sourceStart !== b.sourceStart || a.sourceEnd !== b.sourceEnd) return false;
  if (a.prefixWidth !== b.prefixWidth) return false;
  if ((a.softWrapped ?? false) !== (b.softWrapped ?? false)) return false;
  if ((a.softWrapJoiner ?? "") !== (b.softWrapJoiner ?? "")) return false;
  if ((a.compactSurface ?? false) !== (b.compactSurface ?? false)) return false;
  if ((a.codeBlock ?? false) !== (b.codeBlock ?? false)) return false;
  if ((a.codeLabel ?? false) !== (b.codeLabel ?? false)) return false;
  const ma = a.sourceMapping;
  const mb = b.sourceMapping;
  if (ma || mb) {
    if (!ma || !mb || ma.length !== mb.length) return false;
    for (let i = 0; i < ma.length; i++) {
      if (ma[i] !== mb[i]) return false;
    }
  }
  return true;
}

function layoutRowsEqual(a: readonly TurnLayoutRow[], b: readonly TurnLayoutRow[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!layoutLayoutRowEqual(a[i]!, b[i]!)) return false;
  }
  return true;
}

/**
 * 继续段（非首段）的 layout 行：与 renderTailTurnBlock 同一渲染语义（不挂 ◈ 锚点、
 * 走 formatAssistantDisplay + [nolo] 着色），但保留 source 偏移映射。prefixWidth 恒为 0，
 * 软换行元数据由同一个 wrapTranscriptLineWithLayout 产生，因此与全量网格同义。
 */
function renderContinuationTurnRows(
  role: TurnRole,
  source: string,
  contentWidth: number,
  colorEnabled: boolean,
  sourceOffset: number,
  state: AssistantLayoutState,
): TurnLayoutRow[] {
  const rows = layoutTextRows(role, source, contentWidth, colorEnabled, undefined, state);
  return rows.map(row => ({
    ...row,
    sourceStart: row.sourceStart + sourceOffset,
    sourceEnd: row.sourceEnd + sourceOffset,
    sourceMapping: row.sourceMapping?.map(offset => offset + sourceOffset),
  }));
}

/** 内容/几何变化或非纯追加时的全量重建（成本回退旧行为，正确性优先）。 */
function rebuildStreamingLayoutCache(
  content: string,
  role: TurnRole,
  contentWidth: number,
  colorEnabled: boolean,
  themeFingerprint: string,
): TurnLayoutRow[] {
  const rows = layoutTurnRows(role, content, contentWidth, colorEnabled);
  const lastNewline = content.lastIndexOf("\n");
  const completeContentLength = lastNewline + 1;
  const committedSource = content.slice(0, completeContentLength).slice(0, -1);
  const committedState = assistantLayoutState();
  const committedRows = completeContentLength === 0 ? [] :
    layoutTextRows(role, committedSource, contentWidth, colorEnabled, undefined, committedState);
  streamingLayoutCache = {
    role,
    contentWidth,
    colorEnabled,
    themeFingerprint,
    fullContent: content,
    committedRows,
    committedState,
    completeContentLength,
    pendingTail: lastNewline === -1 ? content : content.slice(lastNewline + 1),
    fenceFlips: countFenceFlips(content),
    committedLastLine: lastLogicalLineOf(content.slice(0, completeContentLength)),
    // assistant 逐字符流式；user / local 不逐字符增长，保持整段布局（旧行为）。
    fastPathEnabled: role === "assistant",
    spliceValidated: false,
    lastRows: rows,
  };
  return rows;
}

function computeStreamingTurnLayoutRows(
  role: TurnRole,
  content: string,
  contentWidth: number,
  colorEnabled: boolean,
  themeFingerprint: string,
): TurnLayoutRow[] {
  const forceValidate = process.env.NOLO_TUI_RENDER_VALIDATE === "1";
  let cache = streamingLayoutCache;

  const geometryChanged =
    !cache ||
    cache.role !== role ||
    cache.contentWidth !== contentWidth ||
    cache.colorEnabled !== colorEnabled ||
    cache.themeFingerprint !== themeFingerprint;
  if (geometryChanged || !content.startsWith(cache.fullContent)) {
    return rebuildStreamingLayoutCache(
      content,
      role,
      contentWidth,
      colorEnabled,
      themeFingerprint,
    );
  }

  if (content === cache.fullContent && cache.lastRows) {
    return cache.lastRows;
  }

  const suffix = content.slice(cache.fullContent.length);
  if (suffix === "") {
    return cache.lastRows ?? cache.committedRows;
  }

  const newTail = cache.pendingTail + suffix;
  if (
    !cache.fastPathEnabled ||
    isSuspiciousAppend(newTail, cache.fenceFlips % 2 === 0) ||
    isSuspiciousBoundary(cache.committedLastLine, newTail)
  ) {
    return rebuildStreamingLayoutCache(
      content,
      role,
      contentWidth,
      colorEnabled,
      themeFingerprint,
    );
  }

  // 已提交段只渲染一次（按段 append，不重排）；每帧只重排 pendingTail。
  const lastNewline = newTail.lastIndexOf("\n");
  const committedRows = [...cache.committedRows];
  let completeContentLength = cache.completeContentLength;
  const committedState = { ...cache.committedState };
  if (lastNewline !== -1) {
    const completePart = newTail.slice(0, lastNewline + 1);
    const renderSource = completePart.slice(0, -1);
    committedRows.push(
      ...(completeContentLength === 0
        ? layoutTextRows(role, renderSource, contentWidth, colorEnabled, undefined, committedState)
        : renderContinuationTurnRows(
            role,
            renderSource,
            contentWidth,
            colorEnabled,
            completeContentLength,
            committedState,
          )),
    );
    completeContentLength += completePart.length;
  }
  const pendingTail = newTail.slice(lastNewline + 1);
  const composed = [
    ...committedRows,
    ...renderContinuationTurnRows(
      role,
      pendingTail,
      contentWidth,
      colorEnabled,
      completeContentLength,
      { ...committedState },
    ),
  ];

  if (!cache.spliceValidated || forceValidate) {
    const full = layoutTurnRows(role, content, contentWidth, colorEnabled);
    if (!layoutRowsEqual(composed, full)) {
      // 元数据或文本失配 → 本 turn 永久关闭快路径（旧行为，正确性不变）。
      return rebuildStreamingLayoutCache(
        content,
        role,
        contentWidth,
        colorEnabled,
        themeFingerprint,
      );
    }
    cache.spliceValidated = true;
  }

  cache.fullContent = content;
  cache.committedRows = committedRows;
  cache.committedState = committedState;
  cache.completeContentLength = completeContentLength;
  cache.pendingTail = pendingTail;
  if (lastNewline !== -1) {
    cache.fenceFlips += countFenceFlips(newTail.slice(0, lastNewline + 1));
    cache.committedLastLine = lastLogicalLineOf(newTail.slice(0, lastNewline + 1));
  }
  cache.lastRows = composed;
  return composed;
}

/** 流式 turn 的 layout 行；与 layoutTurnRows 同一网格（含全部 selection 元数据）。 */
function getStreamingTurnLayoutRows(
  history: TurnHistory,
  contentWidth: number,
  colorEnabled: boolean,
  themeFingerprint: string,
): TurnLayoutRow[] {
  const role = history.currentRole;
  if (role === null) return [];
  return computeStreamingTurnLayoutRows(
    role,
    resolveCurrentTurnRenderContent(history),
    contentWidth,
    colorEnabled,
    themeFingerprint,
  );
}

/** Test/benchmark-only：按显式参数驱动流式 layout 增量缓存（不读 history）。 */
export function getStreamingTurnLayoutRowsForTest(
  role: TurnRole,
  content: string,
  contentWidth: number,
  colorEnabled: boolean,
  themeFingerprint: string,
): TurnLayoutRow[] {
  return computeStreamingTurnLayoutRows(
    role,
    content,
    contentWidth,
    colorEnabled,
    themeFingerprint,
  );
}

/** Test/benchmark-only：快路径状态（失配即 false → 优化对本 turn 失效）。 */
export function getStreamingLayoutCacheStateForTest(): {
  fastPathEnabled: boolean;
  spliceValidated: boolean;
  committedRowCount: number;
  pendingTailLength: number;
} {
  const cache = streamingLayoutCache;
  if (!cache) {
    return {
      fastPathEnabled: false,
      spliceValidated: false,
      committedRowCount: 0,
      pendingTailLength: 0,
    };
  }
  return {
    fastPathEnabled: cache.fastPathEnabled,
    spliceValidated: cache.spliceValidated,
    committedRowCount: cache.committedRows.length,
    pendingTailLength: cache.pendingTail.length,
  };
}

/** 与 layoutTurnRows/fence 语义对齐：``` 开头的行（含缩进）翻转围栏状态。 */
function countFenceFlips(text: string): number {
  const matches = text.match(/^[ \t]*```/gm);
  return matches ? matches.length : 0;
}

const HEADING_LIKE_RE = /^#{1,3} /;

/** 管道表格行形态（trimmed 以 | 开头）→ 表格块跨行状态，走全量渲染。 */
function isPipeRowLike(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.length > 0 && trimmed.startsWith("|");
}

/**
 * 快路径可疑内容守卫：命中任一项 → 该帧全量渲染（成本回退旧行为，正确性不变）。
 * 扫描对象是合并后的 newTail（pendingTail + suffix），捕捉跨段拼接的形态
 * （如未完行以 "``" 结尾、suffix 续成 ```）。tool block（› / ├ / └ / 缩进行）
 * 不含以下形态，正常走 splice。
 */
function isSuspiciousAppend(newTail: string, fenceParityEven: boolean): boolean {
  if (!fenceParityEven) return true; // 已提交内容处于未闭合围栏内
  if (newTail.includes("\r")) return true; // 回车重写历史
  if (newTail.includes("~~~") || /^#{1,6} /m.test(newTail)) return true;
  if (newTail.includes("```")) return true; // fence 开/闭（含 mermaid）
  if (newTail.includes("$$") || newTail.includes("\\[") || newTail.includes("\\]")) {
    return true; // 多行数学块开/闭
  }
  if (/\n{3,}/.test(newTail)) return true; // polish 的空白压缩（最多 1 个空行）
  if (newTail.includes("\x00")) return true; // polish 哨兵字符（convertMarkdownTables 遮罩冲突）
  return hasPipeRowLine(newTail);
}

/** 管道表格行形态：trimmed 以 | 开头（含分隔行 ---|---）。 */
function hasPipeRowLine(text: string): boolean {
  const lines = text.split("\n");
  return lines.some((line) => isPipeRowLike(line));
}

/**
 * 边界守卫：committed 最后一行与 tail 首行之间的 polish 行为
 * （标题呼吸空行 / 列表↔prose 呼吸空行 / 表格续行）。
 * 判定与 polishAssistantStructure 的逐对规则严格对齐。
 */
function isSuspiciousBoundary(committedLastLine: string, newTail: string): boolean {
  const newlineIdx = newTail.indexOf("\n");
  const firstLine = newlineIdx === -1 ? newTail : newTail.slice(0, newlineIdx);
  // 标题呼吸：非空行 ↔ 标题行相邻（两个方向都会被 polish 插入空行）。
  if (HEADING_LIKE_RE.test(firstLine) && committedLastLine !== "") return true;
  if (HEADING_LIKE_RE.test(committedLastLine) && firstLine !== "") return true;
  if (isPipeRowLike(firstLine) || isPipeRowLike(committedLastLine)) {
    return true; // 表格块跨行（列宽对齐依赖上下文）
  }
  return polishBreathInsertsBlankBetween(committedLastLine, firstLine);
}


/** Painting and hit-testing share one incremental cache and block-state machine. */
function getStreamingTurnLines(
  role: TurnRole,
  content: string,
  contentWidth: number,
  colorEnabled: boolean,
  themeFingerprint: string,
): string[] {
  return computeStreamingTurnLayoutRows(role, content, contentWidth, colorEnabled, themeFingerprint)
    .map(row => row.rendered);
}

function lastLogicalLineOf(content: string): string {
  const trimmed = content.endsWith("\n") ? content.slice(0, -1) : content;
  const idx = trimmed.lastIndexOf("\n");
  return idx === -1 ? trimmed : trimmed.slice(idx + 1);
}

export function getStreamingTurnLinesForTest(
  role: TurnRole,
  content: string,
  contentWidth: number,
  colorEnabled: boolean,
  themeFingerprint: string,
): string[] {
  return getStreamingTurnLines(role, content, contentWidth, colorEnabled, themeFingerprint);
}

export function countTurnLines(
  role: TurnRole,
  content: string,
  contentWidth: number,
  command?: string,
  options?: TurnLayoutOptions,
): number {
  return layoutTurnRows(role, content, contentWidth, false, command, options).length;
}

export type TurnOffsetEntry = {
  /** Row of this turn's first line (after any separator above it). */
  startRow: number;
  /** Rows this turn's content occupies (separator excluded). */
  lineCount: number;
  /** 1 when a blank row is inserted above this turn (user-first or after another turn). */
  separatorAbove: number;
};

export type TurnOffsets = {
  entries: TurnOffsetEntry[];
  totalLines: number;
};

/**
 * 轮间垂直间距的唯一判定点。终端只能以整行为单位，所以返回「这一轮上方
 * 插入几行空行」而不是布尔值。规则：
 * - 第一轮上方 0 行；
 * - user 轮上方 2 行（与上一轮的任何内容拉开明显轮次层级，区别于回复内 1 行换段）；
 * - assistant 紧跟在 user / local 之后 1 行（不与用户气泡糊在一起）；
 * - local 轮（slash 回显 / 系统提示）上方有任何轮时 1 行，自成一段；
 * - 其余（assistant 续写、assistant 接 assistant）0 行。
 * 行数统计（buildTurnOffsets）、滚动度量（computeScrollMetrics）与可视窗口
 * 渲染（renderHistory 的 sepRow）必须全部走这里，否则统计与绘制会错行。
 */
export function turnSeparatorRows(prevRole: TurnRole | null, role: TurnRole): number {
  if (prevRole === null) return 0;
  if (role === "user") return 2;
  if (role === "local") return 1;
  if (role === "assistant") {
    return prevRole === "user" || prevRole === "local" ? 1 : 0;
  }
  return 0;
}

/**
 * Scan TurnHistory → index of turn → start row. O(n) but reads only the line-count
 * cache — no markdown re-rendering; on a miss the count comes from the cheap
 * countTurnLines pass and is recorded for later frames. Turn separators
 * depend on position, so they are indexed here rather than cached.
 */
export function buildTurnOffsets(
  history: TurnHistory,
  contentWidth: number
): TurnOffsets {
  const entries: TurnOffsetEntry[] = [];
  let offset = 0;
  const graphicsEnabled = history.graphicsEnabled === true;
  const toolsExpanded = history.toolsExpanded === true;
  for (let i = 0; i < history.turns.length; i++) {
    const turn = history.turns[i]!;
    const separatorAbove = turnSeparatorRows(
      i > 0 ? history.turns[i - 1]!.role : null,
      turn.role,
    );
    offset += separatorAbove;
    const cacheMap = turnLineCountCache.get(turn);
    const key = lineCountCacheKey(contentWidth, graphicsEnabled, turn, toolsExpanded);
    let lineCount: number;
    if (cacheMap && cacheMap.has(key)) {
      lineCount = cacheMap.get(key)!;
    } else {
      lineCount = countTurnLines(
        turn.role,
        resolveTurnRenderContent(turn, toolsExpanded),
        contentWidth,
        turn.command,
        {
          images: turn.images,
          graphicsEnabled,
        },
      );
      if (!cacheMap) {
        const nextMap = new Map<string, number>();
        nextMap.set(key, lineCount);
        turnLineCountCache.set(turn, nextMap);
      } else {
        if (cacheMap.size >= 8) {
          const oldestKey = cacheMap.keys().next().value;
          if (oldestKey !== undefined) cacheMap.delete(oldestKey);
        }
        cacheMap.set(key, lineCount);
      }
    }
    entries.push({ startRow: offset, lineCount, separatorAbove });
    offset += lineCount;
  }
  return { entries, totalLines: offset };
}

export function getAllTurnEntries(
  history: TurnHistory,
  contentWidth: number,
): { entries: TurnOffsetEntry[]; totalLines: number; turns: Turn[] } {
  const { entries, totalLines: finalizedLines } = buildTurnOffsets(history, contentWidth);
  const turns = [...history.turns];

  const currentRenderContent = resolveCurrentTurnRenderContent(history);
  if (history.currentRole !== null && currentRenderContent) {
    const colorEnabled = resolveCliColorEnabled();
    const themeFingerprint = tuiRenderThemeFingerprint(colorEnabled);
    const streamingLines = getStreamingTurnLines(
      history.currentRole,
      currentRenderContent,
      contentWidth,
      colorEnabled,
      themeFingerprint,
    );
    const sep = currentTurnSeparator(history);
    const startRow = finalizedLines + sep;
    entries.push({
      startRow,
      lineCount: streamingLines.length,
      separatorAbove: sep,
    });
    turns.push({
      role: history.currentRole,
      content: currentRenderContent,
    });
    return { entries, totalLines: startRow + streamingLines.length, turns };
  }

  return { entries, totalLines: finalizedLines, turns };
}

/** Row index of the blank separator above the current streaming turn, if any. */
function currentTurnSeparator(history: TurnHistory): number {
  const role = history.currentRole;
  if (role === null) return 0;
  const previous = history.turns.at(-1);
  return turnSeparatorRows(previous ? previous.role : null, role);
}

export function buildHistoryLines(history: TurnHistory, contentWidth: number): string[] {
  const colorEnabled = resolveCliColorEnabled();
  const themeFingerprint = tuiRenderThemeFingerprint(colorEnabled);
  const graphicsEnabled = history.graphicsEnabled === true;
  const toolsExpanded = history.toolsExpanded === true;
  const wrapped: string[] = [];

  for (let i = 0; i < history.turns.length; i++) {
    const turn = history.turns[i]!;
    for (let s = turnSeparatorRows(i > 0 ? history.turns[i - 1]!.role : null, turn.role); s > 0; s--) {
      wrapped.push("");
    }
    const layoutRows = getTurnLayoutRows(
      turn,
      contentWidth,
      colorEnabled,
      themeFingerprint,
      graphicsEnabled,
      toolsExpanded,
    );
    wrapped.push(...layoutRows.map((r) => r.rendered));
  }

  // Streaming turn mutates per chunk — incremental prefix cache.
  const currentRenderContent = resolveCurrentTurnRenderContent(history);
  if (history.currentRole !== null && currentRenderContent) {
    const i = history.turns.length;
    for (let s = currentTurnSeparator(history); s > 0; s--) {
      wrapped.push("");
    }
    const streamingLines = getStreamingTurnLines(
      history.currentRole,
      currentRenderContent,
      contentWidth,
      colorEnabled,
      themeFingerprint,
    );
    wrapped.push(...streamingLines);
  }

  return wrapped;
}

/**
 * Build the same global row grid used by history rendering, retaining the
 * prefix and soft-wrap metadata needed by selection/copy. This is deliberately
 * separate from the streaming render cache: it only runs on mouse release or
 * while painting an active selection, never for ordinary transcript frames.
 */
export function buildHistoryLayoutRows(
  history: TurnHistory,
  contentWidth: number,
): TurnLayoutRow[] {
  const colorEnabled = resolveCliColorEnabled();
  const themeFingerprint = tuiRenderThemeFingerprint(colorEnabled);
  const graphicsEnabled = history.graphicsEnabled === true;
  const toolsExpanded = history.toolsExpanded === true;
  const rows: TurnLayoutRow[] = [];

  for (let i = 0; i < history.turns.length; i++) {
    const turn = history.turns[i]!;
    for (let s = turnSeparatorRows(i > 0 ? history.turns[i - 1]!.role : null, turn.role); s > 0; s--) {
      rows.push(blankLayoutRow());
    }
    rows.push(...getTurnLayoutRows(
      turn,
      contentWidth,
      colorEnabled,
      themeFingerprint,
      graphicsEnabled,
      toolsExpanded,
    ));
  }

  if (history.currentRole !== null && resolveCurrentTurnRenderContent(history)) {
    for (let s = currentTurnSeparator(history); s > 0; s--) {
      rows.push(blankLayoutRow());
    }
    rows.push(
      ...getStreamingTurnLayoutRows(history, contentWidth, colorEnabled, themeFingerprint),
    );
  }

  return rows;
}

/** 空白（分隔）行占位：与 buildHistoryLayoutRows 的 separator 行完全同形。 */
function blankLayoutRow(): TurnLayoutRow {
  return {
    rendered: "",
    sourceStart: 0,
    sourceEnd: 0,
    prefixWidth: 0,
  };
}

export type LayoutRowWindow = {
  /** 全局行号 rows[0] 对应的行；rows[k] 即全局行 baseRow + k。 */
  readonly baseRow: number;
  /** 窗口内的 layout 行；范围外/超出行尾的槽位为 undefined（与全量网格同义）。 */
  readonly rows: (TurnLayoutRow | undefined)[];
};

/**
 * 与 buildHistoryLayoutRows 完全同一张全局行网格，但只物化 [fromRow, toRowExclusive)
 * 窗口内的行。行位置来自 buildTurnOffsets：只读行数缓存、不跑 markdown，成本 O(turns)
 * （turns ≤ MAX_TUI_HISTORY_TURNS = 500，与总行数/总字符数无关）。只有与窗口相交的
 * turn 才取 getTurnLayoutRows（每 turn 缓存）并按窗口切片——离屏 turn 一行都不会展开。
 * 注意：相交的 turn 仍按整条物化（首次或缓存失效时），因此单条超长消息与窗口相交时
 * 那一次调用的成本与这条消息自身的长度成正比，之后靠 turn 缓存复用。语义（分隔行、
 * 前缀宽度、软换行）与全量构建一致。
 */
export function buildLayoutRowWindow(
  history: TurnHistory,
  contentWidth: number,
  fromRow: number,
  toRowExclusive: number,
): LayoutRowWindow {
  const baseRow = Math.max(0, Math.floor(fromRow));
  const endRow = Math.max(baseRow, Math.floor(toRowExclusive));
  const rows: (TurnLayoutRow | undefined)[] = new Array(endRow - baseRow);
  if (rows.length === 0) return { baseRow, rows };

  const colorEnabled = resolveCliColorEnabled();
  const themeFingerprint = tuiRenderThemeFingerprint(colorEnabled);
  const graphicsEnabled = history.graphicsEnabled === true;
  const toolsExpanded = history.toolsExpanded === true;

  const assignSeparators = (startRow: number, count: number): void => {
    for (let s = 0; s < count; s++) {
      const row = startRow + s;
      if (row >= baseRow && row < endRow) rows[row - baseRow] = blankLayoutRow();
    }
  };
  const assignTurnRows = (startRow: number, turnRows: readonly TurnLayoutRow[]): void => {
    const sliceStart = Math.max(baseRow, startRow);
    const sliceEnd = Math.min(endRow, startRow + turnRows.length);
    for (let row = sliceStart; row < sliceEnd; row++) {
      rows[row - baseRow] = turnRows[row - startRow];
    }
  };

  const { entries, totalLines } = buildTurnOffsets(history, contentWidth);
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (entry.startRow >= endRow) break;
    assignSeparators(entry.startRow - entry.separatorAbove, entry.separatorAbove);
    if (entry.startRow + entry.lineCount > baseRow) {
      assignTurnRows(
        entry.startRow,
        getTurnLayoutRows(
          history.turns[i]!,
          contentWidth,
          colorEnabled,
          themeFingerprint,
          graphicsEnabled,
          toolsExpanded,
        ),
      );
    }
  }

  if (history.currentRole !== null && resolveCurrentTurnRenderContent(history)) {
    let offset = totalLines;
    const separatorAbove = currentTurnSeparator(history);
    if (offset < endRow) assignSeparators(offset, separatorAbove);
    offset += separatorAbove;
    if (offset < endRow) {
      assignTurnRows(
        offset,
        getStreamingTurnLayoutRows(history, contentWidth, colorEnabled, themeFingerprint),
      );
    }
  }

  return { baseRow, rows };
}

export let renderCacheMissCount = 0;
export function getRenderCacheMissCount(): number {
  return renderCacheMissCount;
}
export function resetRenderCacheMissCount(): void {
  renderCacheMissCount = 0;
}

/** 本帧视口内完全可见的图片占位（首行坐标，0 基于视口）。 */
export type HistoryVisibleImage = {
  readonly occurrence: string;
  readonly key: string;
  /** 0 基，与 renderHistory 写入的视口行一致（终端行 = row + 1）。 */
  readonly row: number;
  /** 0 基视口列；内容区从第 0 列开始。 */
  readonly column: number;
  readonly columns: number;
  readonly rows: number;
};

export type RenderHistoryOptions = {
  /**
   * 每帧文字写完后回调完全可见的图形占位（仅 graphicsEnabled 时非空）与本帧视口尺寸。
   * 缺省时 renderHistory 行为与之前完全一致。
   */
  onVisibleImages?: (
    images: HistoryVisibleImage[],
    viewport: { readonly rows: number; readonly columns: number },
  ) => void;
};

function collectVisibleImageRows(
  layoutRows: readonly TurnLayoutRow[],
  turnIndex: number,
  turnStart: number,
  winStart: number,
  winEnd: number,
  out: HistoryVisibleImage[],
): void {
  for (let k = 0; k < layoutRows.length; k++) {
    const row = layoutRows[k]!;
    const info = row.image;
    if (!info || !info.graphics || info.index !== 0) continue;
    const start = turnStart + k;
    if (start < winStart || start + info.rows > winEnd) continue;
    out.push({
      // 轮次序号 + 图内序号：与宽度、滚动、视口高度无关，重绘与改宽度时保持稳定，
      // 渲染器才能把同一处认成同一处（不重复传输、不乱删放置）。
      occurrence: `${turnIndex}:${info.key}:${info.index}`,
      key: info.key,
      row: start - winStart,
      column: row.prefixWidth,
      columns: info.columns,
      rows: info.rows,
    });
  }
}

export function renderHistory(
  output: NodeJS.WritableStream,
  history: TurnHistory,
  inputLines: number,
  selection?: TuiSelectionState,
  reservedRows = 0,
  options?: RenderHistoryOptions,
): void {
  const tty = output as { isTTY?: boolean; rows?: number; columns?: number };
  if (!tty.isTTY) return;
  // 欢迎 banner 与 transcript 共用屏幕顶部，但 banner 不走本双缓冲——它由
  // readlineWorkspace 直接写出、按绝对行重绘（repaintBanner）。空 transcript
  // 时若仍按「全空帧」绘制：① 会把 banner 从屏幕上擦掉（启动后的 git status
  // 刷新、composer 长高、resize、Ctrl+L 都会触发）；② 更糟的是把帧缓冲预处理
  // 成全空白，之后 banner 重绘（如 /update 提示行）落在缓冲认为是空白的行上，
  // 首条真实 turn 的 diff 渲染跳过这些行 → 消息压在 banner 上方形成重合，
  // 直到流式输出逐行覆盖才消失。空 transcript 时让出屏幕：banner 保持由
  // repaintBanner 所有，首条 turn 到来时 prevFrame 为空 → 整屏重绘，banner
  // 被干净替换。清空 transcript 的路径（/new、切对话）都会紧随一条 local
  // turn，屏幕仍由那一次渲染清干净。
  if (history.turns.length === 0 && history.currentRole === null) return;
  const rows = tty.rows ?? 24;
  const columns = tty.columns ?? 80;
  const visibleHeight = Math.max(
    1,
    resolveHistoryViewportHeight(rows, inputLines, reservedRows, getTopReservedRows(output)),
  );
  const { contentWidth, marginLeft, marginRight } = resolveHistoryLayoutGeometry(columns);
  const colorEnabled = resolveCliColorEnabled();
  const themeFingerprint = tuiRenderThemeFingerprint(colorEnabled);
  const graphicsEnabled = history.graphicsEnabled === true;
  const toolsExpanded = history.toolsExpanded === true;

  const { entries, totalLines: finalizedLines } = buildTurnOffsets(history, contentWidth);

  let currentLayoutRows: TurnLayoutRow[] = [];
  let currentLines: string[] = [];
  let currentStart = -1;
  const currentRenderContent = resolveCurrentTurnRenderContent(history);
  if (history.currentRole !== null && currentRenderContent) {
    currentLayoutRows = computeStreamingTurnLayoutRows(
      history.currentRole,
      currentRenderContent,
      contentWidth,
      colorEnabled,
      themeFingerprint,
    );
    currentLines = currentLayoutRows.map((r) => r.rendered);
    const sep = currentTurnSeparator(history);
    currentStart = finalizedLines + sep;
  }
  const totalLines =
    currentStart >= 0 ? currentStart + currentLines.length : finalizedLines;

  const maxScroll = Math.max(0, totalLines - visibleHeight);
  if (history.followBottom) {
    history.scrollTop = maxScroll;
  } else {
    if (history.scrollTop > maxScroll) {
      history.scrollTop = maxScroll;
    }
  }

  history.hasMoreAbove = history.scrollTop > 0;
  history.hasMoreBelow = history.scrollTop + visibleHeight < totalLines;

  const winStart = history.scrollTop;
  const winEnd = Math.min(totalLines, winStart + visibleHeight);
  let visibleLines: string[] = new Array(visibleHeight).fill("");
  const visibleCompactSurface: boolean[] = new Array(visibleHeight).fill(false);
  const visibleImages: HistoryVisibleImage[] = [];

  // Paint ONLY the turns overlapping the visible window.
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    for (let s = entry.separatorAbove; s > 0; s--) {
      const sepRow = entry.startRow - s;
      if (sepRow >= winStart && sepRow < winEnd) {
        visibleLines[sepRow - winStart] = "";
        visibleCompactSurface[sepRow - winStart] = false;
      }
    }
    const turnStart = entry.startRow;
    const turnEnd = turnStart + entry.lineCount;
    if (turnEnd <= winStart || turnStart >= winEnd) continue;

    const turn = history.turns[i]!;
    const cached = getCachedTurnLine(turn);
    let layoutRows: TurnLayoutRow[];
    if (
      cached &&
      isTurnLineCacheValid(
        cached,
        turn,
        contentWidth,
        colorEnabled,
        themeFingerprint,
        graphicsEnabled,
        toolsExpanded,
      )
    ) {
      layoutRows = cached.layoutRows;
    } else {
      renderCacheMissCount += 1;
      layoutRows = getTurnLayoutRows(
        turn,
        contentWidth,
        colorEnabled,
        themeFingerprint,
        graphicsEnabled,
        toolsExpanded,
      );
    }
    const lines = layoutRows.map((r) => r.rendered);

    const interStart = Math.max(turnStart, winStart);
    const interEnd = Math.min(turnEnd, winEnd);
    for (let r = interStart; r < interEnd; r++) {
      visibleLines[r - winStart] = lines[r - turnStart] ?? "";
      visibleCompactSurface[r - winStart] = layoutRows[r - turnStart]?.compactSurface === true;
    }
    if (options?.onVisibleImages) {
      collectVisibleImageRows(layoutRows, i, turnStart, winStart, winEnd, visibleImages);
    }
  }
  if (currentStart >= 0) {
    const separatorAbove = currentTurnSeparator(history);
    for (let s = separatorAbove; s > 0; s--) {
      const sepRow = currentStart - s;
      if (sepRow >= winStart && sepRow < winEnd) {
        visibleLines[sepRow - winStart] = "";
        visibleCompactSurface[sepRow - winStart] = false;
      }
    }
    const currentEnd = currentStart + currentLines.length;
    if (currentEnd > winStart && currentStart < winEnd) {
      const interStart = Math.max(currentStart, winStart);
      const interEnd = Math.min(currentEnd, winEnd);
      for (let r = interStart; r < interEnd; r++) {
        visibleLines[r - winStart] = currentLines[r - currentStart] ?? "";
        visibleCompactSurface[r - winStart] =
          currentLayoutRows[r - currentStart]?.compactSurface === true;
      }
    }
  }

  if (selection && selection.anchor && selection.head) {
    visibleLines = applySelectionOverlay(
      visibleLines,
      history,
      contentWidth,
      winStart,
      selection,
    );
  }

  // Double-buffering / Line diffing:
  const prevBuffer =
    typeof output === "object" && output !== null
      ? frameBufferByOutput.get(output)
      : undefined;
  const isGeometryCompatible =
    prevBuffer !== undefined &&
    prevBuffer.rows === rows &&
    prevBuffer.columns === columns &&
    prevBuffer.inputLines === inputLines &&
    (prevBuffer.topReservedRows ?? 0) === getTopReservedRows(output) &&
    (prevBuffer.reservedRows ?? 0) === reservedRows &&
    prevBuffer.lines.length === visibleHeight;
  const prevLines = isGeometryCompatible ? prevBuffer.lines : undefined;

  // Resolve blank seams against absolute transcript rows, not the clipped
  // viewport. Fetch only the neighboring turns needed at a viewport edge.
  const outsideRows = new Map<number, TurnLayoutRow[]>();
  const transcriptRowInfo = (row: number): { line: string; compactSurface: boolean } => {
    if (row >= winStart && row < winEnd) {
      return {
        line: visibleLines[row - winStart] ?? "",
        compactSurface: visibleCompactSurface[row - winStart] === true,
      };
    }
    if (currentStart >= 0 && row >= currentStart) {
      const layoutRow = currentLayoutRows[row - currentStart];
      return {
        line: currentLines[row - currentStart] ?? "",
        compactSurface: layoutRow?.compactSurface === true,
      };
    }
    const index = entries.findIndex(entry => row >= entry.startRow && row < entry.startRow + entry.lineCount);
    if (index < 0) return { line: "", compactSurface: false }; // semantic separator between turns
    let layoutRows = outsideRows.get(index);
    if (!layoutRows) {
      layoutRows = getTurnLayoutRows(history.turns[index]!, contentWidth, colorEnabled, themeFingerprint, graphicsEnabled, toolsExpanded);
      outsideRows.set(index, layoutRows);
    }
    const layoutRow = layoutRows[row - entries[index]!.startRow];
    return {
      line: layoutRow?.rendered ?? "",
      compactSurface: layoutRow?.compactSurface === true,
    };
  };
  const surfaceOf = (line: string, compactSurface: boolean): string =>
    colorEnabled && !compactSurface
      ? line.match(/\x1b\[(?:48;2;[0-9;]+|100)m/)?.[0] ?? ""
      : "";
  const rowSurfaces = visibleLines.map((line, i) =>
    surfaceOf(line, visibleCompactSurface[i] === true),
  );
  for (let start = 0; colorEnabled && start < winEnd - winStart; start++) {
    if (stripAnsi(visibleLines[start] ?? "").trim()) continue;
    let end = start;
    while (end < winEnd - winStart && !stripAnsi(visibleLines[end] ?? "").trim()) end++;
    let before = winStart + start - 1;
    while (before >= 0 && !stripAnsi(transcriptRowInfo(before).line).trim()) before--;
    let after = winStart + end;
    while (after < totalLines && !stripAnsi(transcriptRowInfo(after).line).trim()) after++;
    const beforeInfo = before >= 0 ? transcriptRowInfo(before) : null;
    const afterInfo = after < totalLines ? transcriptRowInfo(after) : null;
    const preceding = beforeInfo ? surfaceOf(beforeInfo.line, beforeInfo.compactSurface) : "";
    const following = afterInfo ? surfaceOf(afterInfo.line, afterInfo.compactSurface) : "";
    if (preceding && following) rowSurfaces.fill(preceding, start, end);
    start = end - 1;
  }
  let frame = "";
  const nextLines: string[] = new Array(visibleHeight);

  // 每帧只算一次滚动条几何与 chrome 前后缀（逐行渲染复用）。
  const scrollbarGeom = computeScrollbarGeometry(visibleHeight, totalLines, history.scrollTop);
  const scrollbarPrefix = colorEnabled ? themeColorSequence("chrome") : "";
  const scrollbarSuffix = colorEnabled ? "\x1b[39m" : "";

  for (let i = 0; i < visibleHeight; i++) {
    const content = visibleLines[i] ?? "";
    const padded = padOrTruncateToWidth(content, contentWidth);
    const thumb = renderScrollbarRowWithGeometry(i, scrollbarGeom);
    const leftPad = marginLeft > 0 ? " ".repeat(marginLeft) : "";
    const rightPad = marginRight > 0 ? " ".repeat(marginRight) : "";
    // Surface rows include both margins without changing text/wrap geometry.
    // The scrollbar glyph is appended after the band (not placed with an
    // absolute CHA to column `columns`): the band already paints columns-1
    // cells, so the glyph lands in the final column. Keeping the CHA would
    // be a no-op whenever the cursor already sits there and only adds a
    // redundant escape to every scrollable row. 可滚动行绝不能再追加
    // \x1b[K：光标停在末列（自动换行待定）时 EL 0 会从该列擦到行尾，
    // 把刚画的字形抹掉（旧实现 4795f57eca 即无此后缀）。
    const surface = rowSurfaces[i] ?? "";
    const band = renderSurfaceLine({
      text: `${leftPad}${padded}${rightPad}`,
      surface,
      padTo: resolveSurfacePaintWidth(columns),
    });
    // 不可滚动 → EL 收尾；可滚动轨道行 → 裸空格（不可见轨道，覆盖上一帧
    // 滑块，无需着色）；滑块行 → chrome 着色的细竖条。可滚动行一律不带 EL。
    // band 可能因宽字符跨界截断而短 1 列（padOrTruncateToWidth→truncateAnsi
    // 在宽字跨界时 break）——那时在末列补一个空格对齐。绝不能用 CHA 绝对定位：
    // 光标已在末列（自动换行待定）时 CHA 是无操作且每行多一次转义（4795f57eca）。
    const bandWidth = visibleWidth(band);
    const bandPad = bandWidth < resolveSurfacePaintWidth(columns) ? " ".repeat(resolveSurfacePaintWidth(columns) - bandWidth) : "";
    const rowContent = !scrollbarGeom
      ? `${band}${bandPad}\x1b[K`
      : thumb === SCROLLBAR_TRACK_GLYPH
        ? `${band}${bandPad}${thumb}`
        : `${band}${bandPad}${scrollbarPrefix}${thumb}${scrollbarSuffix}`;
    nextLines[i] = rowContent;

    if (!prevLines || prevLines[i] !== rowContent) {
      // Direct full-row overwrite without \x1b[2K clear-line.
      // `padded` is already padOrTruncateToWidth'd to full contentWidth, so
      // writing rowContent completely paints all columns, avoiding blank-flash
      // flicker on terminals that don't support synchronized output (DECSET 2026).
      frame += `\x1b[${i + 1 + getTopReservedRows(output)};1H${rowContent}`;
    }
  }

  if (typeof output === "object" && output !== null) {
    frameBufferByOutput.set(output, {
      rows,
      columns,
      inputLines,
      reservedRows,
      topReservedRows: getTopReservedRows(output),
      lines: nextLines,
    });
  }

  if (frame.length > 0) {
    const mainBottom = Math.max(1, rows - inputLines);
    frame += `\x1b[${mainBottom};1H`;
    output.write(frame);
  }

  // 图片在文字帧之后放置；可选回调缺省时保持原行为。
  options?.onVisibleImages?.(visibleImages.map(image => ({ ...image, row: image.row + getTopReservedRows(output) })), { rows: visibleHeight, columns: contentWidth });
}

export function createHistoryOutputStream(
  history: TurnHistory,
  onUpdate: () => void,
  /**
   * 固定运行区的真实逐行可见 runId 查询（runDock.visibleRunIds）。缺省时聊天
   * 层拿不到可见证据 → 启动回执全部保留（宁可重复也不静默丢失）。
   */
  opts: { visibleRunIds?: () => ReadonlySet<string> } = {}
): NodeJS.WritableStream {
  const stream = {
    isTTY: true,
    assistantLabelManaged: true,
    tuiTrees: true,
    // 固定运行区（runDock/runZoneLines）的真实逐行可见集合：只有确实画在
    // 面板上的 run 才省略聊天里的启动回执。
    visibleRunIds: opts.visibleRunIds,
    write(chunk: string | Buffer): boolean {
      const text = typeof chunk === "string" ? chunk : chunk.toString();
      if (applyOutputChunkToCurrentTurn(history, text)) {
        onUpdate();
      }
      return true;
    },
    writeToolBlock(chunk: string): boolean {
      const previousContent = history.currentContent;
      const applied = applyOutputChunkToCurrentTurn(history, chunk, "tool");
      if (applied || history.currentContent !== previousContent) onUpdate();
      return applied;
    },
  };
  return stream as unknown as NodeJS.WritableStream;
}

/**
 * 滚动所需的视口/内容度量（applyScrollAction 与平滑滚动推进器共用，保证
 * clamp 口径一致）。行数统计走 buildTurnOffsets + countTurnLines——与
 * applyScrollAction 历史实现逐行等价。
 */
export function computeScrollMetrics(
  history: TurnHistory,
  output: NodeJS.WritableStream,
  inputLines: number,
  reservedRows = 0,
): {
  visibleHeight: number;
  contentWidth: number;
  totalLines: number;
  maxScrollTop: number;
} {
  const tty = output as { rows?: number; columns?: number };
  const rows = tty.rows ?? 24;
  const columns = tty.columns ?? 80;
  const visibleHeight = Math.max(
    1,
    resolveHistoryViewportHeight(rows, inputLines, reservedRows, getTopReservedRows(output)),
  );
  const { contentWidth } = resolveHistoryLayoutGeometry(columns);
  const { totalLines: finalizedLines } = buildTurnOffsets(history, contentWidth);
  let totalLines = finalizedLines;
  if (history.currentRole !== null && history.currentContent) {
    totalLines +=
      currentTurnSeparator(history) +
      countTurnLines(history.currentRole, history.currentContent, contentWidth, undefined, {
        graphicsEnabled: history.graphicsEnabled === true,
      });
  }
  const maxScrollTop = Math.max(0, totalLines - visibleHeight);
  return { visibleHeight, contentWidth, totalLines, maxScrollTop };
}

export function applyScrollAction(
  history: TurnHistory,
  action: ScrollAction,
  output: NodeJS.WritableStream,
  inputLines: number,
  reservedRows = 0,
): void {
  const { visibleHeight, maxScrollTop } = computeScrollMetrics(
    history,
    output,
    inputLines,
    reservedRows,
  );

  history.followBottom = false;

  switch (action) {
    case "page-up":
      history.scrollTop = Math.max(0, history.scrollTop - visibleHeight);
      break;
    case "page-down":
      history.scrollTop = Math.min(maxScrollTop, history.scrollTop + visibleHeight);
      break;
    case "half-page-up":
      history.scrollTop = Math.max(0, history.scrollTop - Math.floor(visibleHeight / 2));
      break;
    case "half-page-down":
      history.scrollTop = Math.min(
        maxScrollTop,
        history.scrollTop + Math.floor(visibleHeight / 2)
      );
      break;
    case "wheel-up":
      history.scrollTop = Math.max(0, history.scrollTop - WHEEL_SCROLL_LINES);
      break;
    case "wheel-down":
      history.scrollTop = Math.min(maxScrollTop, history.scrollTop + WHEEL_SCROLL_LINES);
      // Scrolling back to the bottom resumes live-tail, like the End key.
      if (history.scrollTop >= maxScrollTop) history.followBottom = true;
      break;
    case "top":
      history.scrollTop = 0;
      break;
    case "bottom":
      history.scrollTop = maxScrollTop;
      history.followBottom = true;
      break;
  }
}
