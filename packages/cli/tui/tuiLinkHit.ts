/**
 * 可见渲染行上的 http(s) URL 命中检测（Ctrl+左键打开用）。
 *
 * 坐标语义与 selection 完全一致：列是「当前可见渲染行」的 cell 列（含行前缀），
 * 全局行号 = scrollTop + screenRow，布局行来自 buildHistoryLayoutRows。
 *
 * 软换行 / 中文 / ANSI 的处理方式：
 * - 先把点击所在的**逻辑源行**的全部物理行拼回一行再找 URL
 *   （`softWrapped === true` 表示下一物理行是同一逻辑源行的续行，
 *    换行处被渲染吃掉的空白从 `softWrapJoiner` 还原），
 *   所以绝不会只打开半截换行 URL；
 * - 列宽按 tokenizeAnsiLine 的宽字符宽度累计，中文/emoji 占 2 列也不会错位；
 * - ANSI SGR/OSC 序列是零宽 token，不参与列累计也不进入 URL 文本。
 *
 * 只在「能可靠完整还原」时才返回命中：行链缺失（软换行续行不在布局里）、
 * 点击列没有对应可见字符、URL 非法或超长，一律返回 null（= 不打开）。
 */
import { tokenizeAnsiLine } from "./tuiAnsi";
import {
  buildHistoryLayoutRows,
  buildTurnOffsets,
  turnSeparatorRows,
  type TurnHistory,
  type TurnLayoutRow,
  type TurnRole,
} from "./tuiHistory";
import {
  MAX_URL_LENGTH,
  normalizeHttpUrl,
  normalizeLocalTarget,
  openExternalTarget,
  type LocalFileTarget,
} from "./tuiUrlOpener";

export type UrlHit = {
  /** 命中的打开目标种类：网址走浏览器，文件走系统默认应用。 */
  kind: "url" | "file";
  /** 完整 URL 或文件原文（软换行已还原，绝不返回半截）；文件时为路径原文。 */
  url: string;
  /** kind=file 时归一后的本地目标（绝对化已由调用方 cwd 完成）。 */
  file?: LocalFileTarget;
  /** 命中的物理行（全局行号，与 SelectionPoint.globalRow 同坐标系） */
  globalRow: number;
  /** 命中行内 URL 覆盖的列区间 [colStart, colEnd)，cell 列、包含行前缀宽度 */
  colStart: number;
  colEnd: number;
  /** URL 所属逻辑行占用的物理行区间 [rowStart, rowEnd]（含端点） */
  rowStart: number;
  rowEnd: number;
};

type GroupChar = {
  value: string;
  width: number;
  globalRow: number;
  /** 可见字符的行内起始列；不可见（软换行空白）为 -1 */
  col: number;
  /** false = 被软换行吃掉的空白，不属于任何可见行 */
  visible: boolean;
  /** 若字符位于 OSC 8 超链接区间内，则记录其目标 URL 与 span ID */
  oscUrl: string | null;
  oscSpanId: number;
};

type LogicalLineGroup = {
  text: string;
  chars: GroupChar[];
  rowStart: number;
  rowEnd: number;
};

// eslint-disable-next-line no-control-regex
const OSC8_TOKEN_REGEX = /^\x1b\]8;[^;\x07\x1b]*;([^\x07\x1b]*)(?:\x07|\x1b\\)$/;
const URL_PATTERN = /https?:\/\/[^\s<>"'`\\\u0000-\u001f\u007f]+/gi;
/**
 * 本地文件路径候选：绝对路径、~/、./、../、file:// URI。
 * 相对裸文件名（如 `report.pdf`）不匹配——无分隔符的短词误伤率太高，
 * 且没有目录锚点无法可靠解析。Windows 盘符路径单独一支。
 */
const FILE_PATH_PATTERN =
  /(?:file:\/\/[^\s<>\"'`\[\]\u0000-\u001f\u007f-\u009f]+|~\/[^\s<>\"'`\[\]\u0000-\u001f\u007f-\u009f]+|\.{1,2}\/[^\s<>\"'`\[\]\u0000-\u001f\u007f-\u009f]+|(?<![A-Za-z0-9._~+\-])\/(?!\d+(?:\/|$))(?:[A-Za-z0-9._~+\-]+\/)+[A-Za-z0-9._~+\-]*|[A-Za-z]:\\[^\s<>\"'`\[\]\u0000-\u001f\u007f-\u009f]+)/g;
/**
 * 句末标点：ASCII 标点/引号与中文全角句末标点（。，、！？：；）无条件剥离。
 * 中文语境里 Agent 常输出「…/api。」，不剥离就会被当成路径的一部分
 * （百分号转义成 %E3%80%82）并打开 404。
 * 只剥**结尾**的标点：正文里的全角字符（…/中文字）不受影响。
 */
const URL_TRAILING_PUNCTUATION = /[.,;:!?'"”“’。，、！？：；]+$/;
/** 成对定界符：只有闭括号多于开括号时才认为是句末标点（含中文全角括号）。 */
const URL_CLOSERS: ReadonlyArray<readonly [string, string]> = [
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
  ["<", ">"],
  ["（", "）"],
  ["【", "】"],
  ["《", "》"],
];

function countOccurrences(text: string, char: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === char) count += 1;
  }
  return count;
}

/**
 * 去掉不属于 URL 的尾部标点：
 * - 句末 `.` `,` `;` `:` `!` `?` 与引号（含中文全角 。，、！？：；）无条件去掉；
 * - 闭括号只在多于配对的开括号时去掉（`.../Foo_(bar)` 这种合法 URL 保持完整，
 *   中文全角括号（）、【】、《》同规则）。
 */
export function trimTrailingUrlJunk(raw: string): string {
  let url = raw;
  for (;;) {
    const stripped = url.replace(URL_TRAILING_PUNCTUATION, "");
    if (stripped !== url) {
      url = stripped;
      continue;
    }
    let next = url;
    for (const [opener, closer] of URL_CLOSERS) {
      if (
        next.endsWith(closer) &&
        countOccurrences(next, closer) > countOccurrences(next, opener)
      ) {
        next = next.slice(0, -1);
        break;
      }
    }
    if (next === url) return url;
    url = next;
  }
}

/**
 * 把点击所在的逻辑源行拼回一行（含不可见字符的坐标记录）。
 * 行链不完整（软换行续行缺失）时返回 null：宁可拒绝，也不还原半截 URL。
 */
function buildLogicalLineGroup(
  rows: readonly TurnLayoutRow[],
  globalRow: number,
): LogicalLineGroup | null {
  if (globalRow < 0 || globalRow >= rows.length) return null;

  let rowStart = globalRow;
  while (rowStart > 0 && rows[rowStart - 1]?.softWrapped === true) {
    rowStart -= 1;
  }
  let rowEnd = globalRow;
  while (rows[rowEnd]?.softWrapped === true) {
    if (rowEnd + 1 >= rows.length) return null;
    rowEnd += 1;
  }

  const chars: GroupChar[] = [];
  let text = "";
  let activeOscUrl: string | null = null;
  let activeOscSpanId = 0;
  let nextOscSpanId = 1;
  for (let r = rowStart; r <= rowEnd; r += 1) {
    const row = rows[r]!;
    let col = 0;
    for (const token of tokenizeAnsiLine(row.rendered)) {
      if (token.kind === "sgr") {
        const oscMatch = OSC8_TOKEN_REGEX.exec(token.value);
        if (oscMatch) {
          const oscTarget = oscMatch[1] ?? "";
          if (oscTarget === "") {
            activeOscUrl = null;
            activeOscSpanId = 0;
          } else if (activeOscUrl !== oscTarget) {
            activeOscUrl = oscTarget;
            activeOscSpanId = nextOscSpanId;
            nextOscSpanId += 1;
          }
        }
        continue;
      }
      const charStartCol = col;
      col += token.width;
      // 与 selection 同一口径：行首 [0, prefixWidth) 是布局自带的 UI 前缀
      // （「┃  」/「◈ 」/悬挂缩进「  」），不属于源文本，必须排除——
      // 否则续行的悬挂缩进会被拼进 URL，把长 URL 截断成半截。
      if (charStartCol < row.prefixWidth) continue;
      chars.push({
        value: token.value,
        width: token.width,
        globalRow: r,
        col: charStartCol,
        visible: true,
        oscUrl: activeOscUrl,
        oscSpanId: activeOscSpanId,
      });
      text += token.value;
    }
    if (r < rowEnd) {
      for (const joinerChar of row.softWrapJoiner ?? "") {
        chars.push({
          value: joinerChar,
          width: 1,
          globalRow: r,
          col: -1,
          visible: false,
          oscUrl: activeOscUrl,
          oscSpanId: activeOscSpanId,
        });
        text += joinerChar;
      }
    }
  }

  return { text, chars, rowStart, rowEnd };
}

/**
 * 命中判定：屏幕行（全局行号）+ 行内 cell 列落在某个完整可见 http(s) URL
 * （明文 URL 或 OSC 8 超链接区间）内时返回该 URL。
 * 任何不确定的情况（无字符、行链缺口、非法协议、超长）都返回 null。
 */
export function findUrlAtRowColumn(
  rows: readonly TurnLayoutRow[],
  globalRow: number,
  screenCol: number,
  cwd?: string,
): UrlHit | null {
  if (screenCol < 0 || !Number.isFinite(screenCol)) return null;

  const group = buildLogicalLineGroup(rows, globalRow);
  if (!group) return null;

  // 点击列 → 该行可见字符索引（宽字符占 2 列，落在其中任一列都算命中）。
  let clickIndex = -1;
  for (let i = 0; i < group.chars.length; i += 1) {
    const char = group.chars[i]!;
    if (!char.visible || char.globalRow !== globalRow) continue;
    if (screenCol >= char.col && screenCol < char.col + char.width) {
      clickIndex = i;
      break;
    }
  }
  if (clickIndex < 0) return null;

  // 优先检查 OSC 8 超链接区间（紧凑短链 `名称 ↗` 的 URL 隐藏在 OSC 8 序列中）。
  const clickedChar = group.chars[clickIndex]!;
  if (clickedChar.oscUrl !== null && clickedChar.oscSpanId > 0) {
    if (clickedChar.oscUrl.length > MAX_URL_LENGTH) return null;
    const asUrl = normalizeHttpUrl(clickedChar.oscUrl);
    const asFile =
      asUrl === null
        ? normalizeLocalTarget(clickedChar.oscUrl, { cwd })
        : null;
    if (asUrl === null && asFile === null) return null;
    // OSC 8 opener terminated early by BEL/control (payload truncated):
    // the span chars belong to plain text after the break, not a link.
    // A well-formed span's visible chars never contain C0/C1 controls.
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f-\u009f]/.test(clickedChar.value)) return null;
    // Opener terminated by BEL with trailing payload junk before ST is a
    // broken/truncated span: the tokenizer assigned the prefix URI to the
    // following plain chars. Reject when the raw logical line contains
    // ESC]8;;<uri>BEL<non-ST junk>ST for this URI.
    {
      const uriNeedle = "\x1b]8;;" + clickedChar.oscUrl + "\x07";
      // rows carry rendered text per physical row; check the clicked row's raw text.
      const rawRow = rows[globalRow];
      const rawText = rawRow ? String((rawRow as { rendered?: string }).rendered ?? "") : "";
      const at = rawText.indexOf(uriNeedle);
      if (at !== -1) {
        const after = rawText.slice(at + uriNeedle.length);
        // Well-formed BEL-terminated opener goes straight to label text then closer;
        // broken one has extra payload chars then ST (\x1b\\) before label.
        // Heuristic: another ESC]8;; closer appears before any ST-delimited label end is
        // indistinguishable here, so use the stricter rule: BEL-terminated opener whose
        // payload is immediately followed by printable junk then ST counts as broken
        // ONLY when junk contains characters that would extend the URI (no whitespace).
        const junk = after.split("\x1b\\")[0] ?? "";
        if (junk.length > 0 && !/^\s/.test(junk) && !junk.includes(" ")) return null;
      }
    }
    const oscKind: UrlHit["kind"] = asUrl !== null ? "url" : "file";
    const hitTarget = asUrl !== null ? asUrl : clickedChar.oscUrl;

    let colStart = -1;
    let colEnd = -1;
    for (const char of group.chars) {
      if (
        !char.visible ||
        char.globalRow !== globalRow ||
        char.oscSpanId !== clickedChar.oscSpanId
      ) {
        continue;
      }
      colStart = colStart < 0 ? char.col : Math.min(colStart, char.col);
      colEnd = Math.max(colEnd, char.col + char.width);
    }
    if (colStart < 0) return null;
    return {
      kind: oscKind,
      url: hitTarget,
      ...(asFile !== null ? { file: asFile } : {}),
      globalRow,
      colStart,
      colEnd,
      rowStart: group.rowStart,
      rowEnd: group.rowEnd,
    };
  }

  URL_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  // eslint-disable-next-line no-cond-assign
  while ((match = URL_PATTERN.exec(group.text)) !== null) {
    if (match[0].length === 0) {
      URL_PATTERN.lastIndex += 1;
      continue;
    }
    const start = match.index;
    const candidate = trimTrailingUrlJunk(match[0]);
    if (candidate.length === 0 || candidate.length > MAX_URL_LENGTH) continue;
    const end = start + candidate.length;
    if (clickIndex < start || clickIndex >= end) continue;

    const url = normalizeHttpUrl(candidate);
    if (url === null) continue;

    let colStart = -1;
    let colEnd = -1;
    for (let i = start; i < end; i += 1) {
      const char = group.chars[i]!;
      if (!char.visible || char.globalRow !== globalRow) continue;
      colStart = colStart < 0 ? char.col : Math.min(colStart, char.col);
      colEnd = Math.max(colEnd, char.col + char.width);
    }
    if (colStart < 0) continue;

    return {
      kind: "url",
      url,
      globalRow,
      colStart,
      colEnd,
      rowStart: group.rowStart,
      rowEnd: group.rowEnd,
    };
  }

  // 本地文件路径：URL 未命中才看。候选必须以路径分隔符锚定（绝对/~/./../
  // 盘符/file://），且归一后仍然包含分隔符，避免把普通单词当文件打开。
  FILE_PATH_PATTERN.lastIndex = 0;
  // eslint-disable-next-line no-cond-assign
  while ((match = FILE_PATH_PATTERN.exec(group.text)) !== null) {
    if (match[0].length === 0) {
      FILE_PATH_PATTERN.lastIndex += 1;
      continue;
    }
    const start = match.index;
    const candidate = trimTrailingUrlJunk(match[0]);
    if (candidate.length === 0 || candidate.length > MAX_URL_LENGTH) continue;
    const end = start + candidate.length;
    if (clickIndex < start || clickIndex >= end) continue;
    // 含 URL 协议前缀的命中归 URL 分支处理（上面已扫过），这里跳过。
    if (/^https?:\/\//i.test(candidate)) continue;
    // 非 http 协议尾巴（ftp://host/path 的 /host/path 部分）与 URL 内段落
    // 不当本地文件：紧邻前一个字符为字母/数字/:/ 时跳过（与 /links 同守卫）。
    const prevChar = start > 0 ? group.text[start - 1] : "";
    if (prevChar && /[A-Za-z0-9:\/]/.test(prevChar)) continue;
    const file = normalizeLocalTarget(candidate, { cwd });
    if (file === null) continue;
    if (!/[\\/]/.test(file.filePath)) continue;

    let colStart = -1;
    let colEnd = -1;
    for (let i = start; i < end; i += 1) {
      const char = group.chars[i]!;
      if (!char.visible || char.globalRow !== globalRow) continue;
      colStart = colStart < 0 ? char.col : Math.min(colStart, char.col);
      colEnd = Math.max(colEnd, char.col + char.width);
    }
    if (colStart < 0) continue;
    return {
      kind: "file",
      url: candidate,
      file,
      globalRow,
      colStart,
      colEnd,
      rowStart: group.rowStart,
      rowEnd: group.rowEnd,
    };
  }

  return null;
}

/**
 * Ctrl+左键入口的粘合层：用 selection 同一套布局行判定命中，命中就用系统默认浏览器打开。
 * 返回是否命中（命中即消费这次点击）；未命中返回 false，普通选区逻辑照旧。
 * 坐标语义：screenRow/screenCol 是屏幕 cell 坐标，全局行号 = scrollTop + screenRow。
 *
 * `visibleHeight` 是当前视口能渲染的历史行数（与 selection 的 hitTestHistory 同一口径）。
 * 屏幕底部留给 Composer / reservedRows（确认弹窗、选择列表）的行不属于历史正文，
 * 因此 `screenRow >= visibleHeight` 一律拒绝：越界判定必须相对**视口**，
 * 而不是相对 scrollTop 偏移，否则会命中当前屏幕根本看不见的历史行 URL。
 */
const MARKDOWN_LINK_SOURCE_REGEX = /\[([^\]]+)\]\(([^)\s]+)\)/g;

function resolveOwnerTurnAtRow(
  history: TurnHistory,
  contentWidth: number,
  globalRow: number,
): { role: TurnRole; content: string } | null {
  const { entries, totalLines } = buildTurnOffsets(history, contentWidth);
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    if (globalRow >= entry.startRow && globalRow < entry.startRow + entry.lineCount) {
      const turn = history.turns[i]!;
      return { role: turn.role, content: turn.content };
    }
  }
  if (history.currentRole !== null && history.currentContent) {
    const prevRole =
      history.turns.length > 0 ? history.turns[history.turns.length - 1]!.role : null;
    const currentStart = totalLines + turnSeparatorRows(prevRole, history.currentRole);
    if (globalRow >= currentStart) {
      return { role: history.currentRole, content: history.currentContent };
    }
  }
  return null;
}

function findMarkdownUrlInTurnRow(
  history: TurnHistory,
  contentWidth: number,
  rows: readonly TurnLayoutRow[],
  globalRow: number,
  screenCol: number,
): string | null {
  const row = rows[globalRow];
  if (!row) return null;
  const owner = resolveOwnerTurnAtRow(history, contentWidth, globalRow);
  if (!owner || owner.role === "local") return null;

  let col = 0;
  let plainOffset = 0;
  let clickedPlainOffset = -1;
  for (const token of tokenizeAnsiLine(row.rendered)) {
    if (token.kind === "sgr") continue;
    const startCol = col;
    col += token.width;
    if (startCol < row.prefixWidth) continue;
    if (screenCol >= startCol && screenCol < startCol + token.width) {
      clickedPlainOffset = plainOffset;
      break;
    }
    plainOffset += token.value.length;
  }
  if (clickedPlainOffset < 0) return null;
  let rawOffset: number;
  if (row.sourceMapping) {
    if (clickedPlainOffset >= row.sourceMapping.length) return null;
    rawOffset = row.sourceMapping[clickedPlainOffset]!;
  } else {
    rawOffset = row.sourceStart + clickedPlainOffset;
    if (rawOffset >= row.sourceEnd) return null;
  }

  const normalized = owner.content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  let offset = 0;
  let fenceMarker: string | null = null;
  let targetLine: string | null = null;
  let targetLineStart = 0;

  for (const line of lines) {
    const lineEnd = offset + line.length;
    const marker = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
    const wasInFence = fenceMarker !== null;
    if (marker) {
      if (fenceMarker === null) fenceMarker = marker;
      else if (marker[0] === fenceMarker[0] && marker.length >= fenceMarker.length) fenceMarker = null;
    }
    if (rawOffset >= offset && rawOffset < lineEnd) {
      if (owner.role === "assistant" && (wasInFence || marker !== undefined)) return null;
      targetLine = line;
      targetLineStart = offset;
      break;
    }
    offset = lineEnd + 1;
  }
  if (targetLine === null) return null;

  const codeSpans: Array<[number, number]> = [];
  if (owner.role === "assistant") {
    const codeRe = /`[^`]+`/g;
    let codeMatch: RegExpExecArray | null;
    // eslint-disable-next-line no-cond-assign
    while ((codeMatch = codeRe.exec(targetLine)) !== null) {
      codeSpans.push([
        targetLineStart + codeMatch.index,
        targetLineStart + codeMatch.index + codeMatch[0].length,
      ]);
    }
  }

  MARKDOWN_LINK_SOURCE_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  // eslint-disable-next-line no-cond-assign
  while ((match = MARKDOWN_LINK_SOURCE_REGEX.exec(targetLine)) !== null) {
    const absMatchStart = targetLineStart + match.index;
    const absLabelStart = absMatchStart + 1;
    const absLabelEnd = absLabelStart + match[1]!.length;
    if (
      codeSpans.some(
        ([spanStart, spanEnd]) => absMatchStart < spanEnd && absLabelEnd > spanStart,
      )
    ) {
      continue;
    }
    const matchesLabel =
      (rawOffset >= absLabelStart && rawOffset < absLabelEnd) ||
      (rawOffset === absMatchStart && normalized[rawOffset] === "[");
    if (!matchesLabel) continue;
    const url = normalizeHttpUrl(match[2]!);
    if (url !== null) return url;
  }
  return null;
}

export function openVisibleUrlAtScreen(
  history: TurnHistory,
  contentWidth: number,
  scrollTop: number,
  screenRow: number,
  screenCol: number,
  visibleHeight: number,
  openUrl: (url: string) => boolean = (url) => openExternalTarget(url),
  cwd?: string,
): boolean {
  if (screenRow < 0 || screenCol < 0) return false;
  // fail-closed：视口高度非法（NaN/0/负数）时没有任何屏幕行可命中。
  if (!Number.isFinite(visibleHeight) || visibleHeight <= 0) return false;
  if (screenRow >= visibleHeight) return false;
  const rows = buildHistoryLayoutRows(history, contentWidth);
  const globalRow = scrollTop + screenRow;
  const hit = findUrlAtRowColumn(rows, globalRow, screenCol, cwd);
  if (hit) {
    openUrl(hit.url);
    return true;
  }
  const markdownUrl = findMarkdownUrlInTurnRow(history, contentWidth, rows, globalRow, screenCol);
  if (markdownUrl === null) return false;
  openUrl(markdownUrl);
  return true;
}
