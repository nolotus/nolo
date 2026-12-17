import {
  isAgentRunStartFailureStatus,
  isAgentRunStatusNormal,
} from "core/agentRunStatusKind";
import { clipCompactText } from "core/clipCompactText";
import { clipHeadAndTail } from "core/clipHeadAndTail";
export { clipHeadAndTail };
import type { LocalAgentToolEvent } from "../../agent-runtime/localLoop";
import { readActionGate } from "../../agent-runtime/actionGate";
import { parseUiAskChoiceContent } from "../../ai/tools/uiAskChoiceTool";
import { parseUiCard, uiCardFallback } from "../../ai/tools/uiCardSchema";
import { formatAgentListCard } from "../../ai/tools/agent/agentRunDisplayHelpers";
import {
  formatListRunsCard,
  formatNotFoundRunCard,
  formatFinishedRunCard,
  formatIdentityRow,
  getAgentRunStatusIcon,
  formatStatusRunCard,
  formatStopRunCard,
  isAgentRunTerminalStatus,
  type RunLabelFields,
} from "../../ai/tools/agent/agentRunDisplayHelpers";
import { type AgentRunSnapshot, parseAgentRunEvent } from "./agentRunSnapshot";
import { dimCliText, resolveCliColorEnabled, styleCliText } from "./terminalStyles";
import { composerSurfaceBackgroundSequence, renderSurfaceLine, themeText, type DiffLineKind, type TuiBrightness, renderDiffLine, resolveTuiBrightness, supportsTruecolor } from "../tui/theme";
import { resolveSurfacePaintWidth, resolveHistoryLayoutGeometry } from "../tui/tuiLayout";
import { displayWidth, stripAnsi, fitAnsiLine } from "../tui/tuiAnsi";
import { redactSecrets } from "../tui/redactSecrets";
import { summarizeShellCommand } from "../../core/shellCommandGist";
import { projectToolActivity, canCoalesceToolActivities, type ToolActivityProjection } from "../../core/toolActivityPresentation";
import { safeAskText, safeApprovalMultilineText, withholdIfSecretLike } from "../tui/askTextSanitize";
import { diffLines } from "diff";
import { type CodeLang, detectCodeLangFromPath, highlightCodeLine } from "./assistantOutput";
import { agentRunCardLabels, getCliLocale, t, toolDisplayVerb, toolFamilyLabel, toolFamilyOf, toolFamilyOfIcon, toolIcon, toolLabel } from "../tui/i18n";
import { formatPasteByteSize } from "../../core/collapsedPaste";
import {
  formatFetchItemUrl,
  formatHomePath,
  formatReadItemPath,
  formatRunItemCommand,
  formatSearchItemQuery,
} from "./formatReadPathTree";

function clip(value: string, max = 72) {
  return clipCompactText(value, max, "…");
}

/**
 * Normal-display spinner/activity label: the action verb only, never the
 * argument preview — for shell-running tools that preview IS the command
 * line (cwd/echo/pipeline), which normal mode must not surface anywhere,
 * including the composer activity line.
 */
export function formatConservativeActiveToolLabel(
  event: Pick<LocalAgentToolEvent, "toolName" | "argumentsPreview">
) {
  return event.toolName === "startAgentRun" ? t("agentStartingLabel") : toolLabel(event.toolName || "tool");
}

function isRunToolName(name?: string): boolean {
  return name === "execShell" || name === "runCommand" || name === "launchProcess" || name === "manageProcess";
}

function isFailedToolResult(event: LocalAgentToolEvent): boolean {
  if (event.type === "tool-error") return true;
  const metadata = (event.metadata ?? {}) as Record<string, unknown>;
  if (metadata.actionGate) return false;
  const exitCode = metadata.exitCode;
  if (typeof exitCode === "number" && exitCode !== 0) return true;
  if (Boolean(metadata.timedOut) || Boolean(metadata.failed) || Boolean(event.metadata?.failed)) return true;
  if (metadata.success === false) return true;
  if (typeof metadata.error === "string" && metadata.error.trim().length > 0) return true;
  if (typeof metadata.errorMessage === "string" && metadata.errorMessage.trim().length > 0) return true;

  // 仅针对系统包装的明确失败 payload 进行结构化判断，绝不扫描用户数据文本（如 readFile 内容里的 Error: 等）
  if (typeof event.content === "string") {
    const trimmed = event.content.trim();
    if (/^\[工具\s*"[^"]+"\s*执行失败:\s*[^\]]+\]$/.test(trimmed)) return true;
  }
  return false;
}

/**
 * Parse a ask_user tool result into a question + numbered option list
 * for CLI display. Returns null when the content is not a ask_user
 * payload (so non-choice tools fall through to the generic compact line).
 * Delegates wire parsing to the shared parseUiAskChoiceContent source of
 * truth; keeps the display-specific trim/filter of choices here.
 */
function parseUiAskChoiceForCli(event: LocalAgentToolEvent): {
  question: string;
  choices: Array<{ label: string; userMessage?: string }>;
  selected?: { label: string; userMessage: string };
  answers?: Array<{
    questionId: string;
    selectedIds: string[];
    otherText: string;
    userMessage: string;
  }>;
  cancelled?: boolean;
  resolved: boolean;
} | null {
  if (event.toolName !== "ask_user" && !event.metadata?.uiAskChoice) {
    return null;
  }
  const parsed = parseUiAskChoiceContent(event.content);
  if (!parsed) return null;
  const question = typeof parsed.question === "string" ? parsed.question.trim() : "";
  const choices = (Array.isArray(parsed.choices) ? parsed.choices : [])
    // 运行时防御：choices 声明为 UiAskChoiceOption[]（label 必填），但内容来自
    // 线上 JSON，实际可能缺字段。这里只过滤非对象，不再声明类型谓词——
    // 原谓词把 label 写成可选，与元素类型不兼容（TS2677）；下面的 map 已用
    // `c.label ?? ""` 兜底，行为不变。
    .filter((c) => Boolean(c && typeof c === "object"))
    .map((c) => ({
      label: String(c.label ?? "").trim(),
      userMessage: typeof c.userMessage === "string" ? c.userMessage : undefined,
    }))
    .filter((c) => c.label.length > 0);
  const selected =
    parsed.selected && typeof parsed.selected === "object"
      ? {
          label: String(parsed.selected.label ?? "").trim(),
          userMessage: String(parsed.selected.userMessage ?? "").trim(),
        }
      : undefined;
  // 运行时防御：answers 元素来自线上 JSON，可能是 null / 非对象；先过滤，
  // 避免后续 a.userMessage 访问抛 TypeError。
  const answers = Array.isArray(parsed.answers)
    ? parsed.answers.filter((a) => Boolean(a && typeof a === "object"))
    : undefined;
  const cancelled = Boolean(parsed.cancelled);
  const resolved = Boolean(
    event.metadata?.resolved || selected || cancelled || (answers && answers.length > 0),
  );
  // Unresolved interactive prompts need a question + at least one choice.
  // Resolved / cancelled payloads may omit choices (or only carry selected).
  if (!resolved && (!question || choices.length === 0)) return null;
  if (!question && !selected && !cancelled) return null;
  return {
    question,
    choices,
    ...(selected ? { selected } : {}),
    ...(answers ? { answers } : {}),
    ...(cancelled ? { cancelled: true } : {}),
    resolved,
  };
}

function formatUiAskChoiceBlock(
  event: LocalAgentToolEvent,
  colorEnabled: boolean,
): string | null {
  const parsed = parseUiAskChoiceForCli(event);
  if (!parsed) return null;
  const lines: string[] = [];
  lines.push("");

  const questionText = safeAskText(parsed.question, 200);
  if (colorEnabled) {
    lines.push(`${themeText("? ", "info", true)}${styleCliText(questionText, "cyan", true)}`);
  } else {
    lines.push(`? ${questionText}`);
  }

  // Resolved: show what the user picked (or cancelled) instead of re-printing
  // the interactive menu + "type a number" hint into message history.
  if (parsed.resolved) {
    if (parsed.cancelled) {
      const cancelled = t("askChoiceHistoryCancelled");
      lines.push(
        colorEnabled
          ? `  ${themeText("·", "chrome", true)} ${themeText(cancelled, "muted", true)}`
          : `  · ${cancelled}`,
      );
      return `${lines.join("\n")}\n`;
    }

    const rawSelected = parsed.selected?.label || parsed.selected?.userMessage;
    const selectedLabel = rawSelected
      ? safeAskText(rawSelected, 160)
      : (parsed.answers
          ? parsed.answers
              .map((a) => safeAskText(a.userMessage, 160))
              .filter(Boolean)
              .join(", ")
          : "");
    const marker = t("askChoiceHistorySelected");
    const displayLabel = selectedLabel || "—";
    if (colorEnabled) {
      lines.push(
        `  ${themeText("✓", "success", true)} ${themeText(marker, "muted", true)} ${displayLabel}`,
      );
    } else {
      lines.push(`  ✓ ${marker} ${displayLabel}`);
    }
    // Multi-question: list each answer on its own line when present.
    if (parsed.answers && parsed.answers.length > 1) {
      for (const answer of parsed.answers) {
        if (!answer.userMessage) continue;
        const answerText = safeAskText(answer.userMessage, 160);
        lines.push(
          colorEnabled
            ? `    ${themeText("·", "chrome", true)} ${answerText}`
            : `    · ${answerText}`,
        );
      }
    }
    return `${lines.join("\n")}\n`;
  }

  parsed.choices.forEach((choice, i) => {
    const num = String(i + 1);
    const label = safeAskText(choice.label, 160);
    if (colorEnabled) {
      lines.push(
        `  ${themeText(num + ".", "chrome", true)} ${label}`,
      );
    } else {
      lines.push(`  ${num}. ${label}`);
    }
  });
  const hint = t("askChoiceHistoryHint");
  if (colorEnabled) {
    lines.push(`  ${dimCliText(hint, true)}`);
  } else {
    lines.push(`  ${hint}`);
  }
  return `${lines.join("\n")}\n`;
}

function formatShowInteractionBlock(
  event: LocalAgentToolEvent,
  colorEnabled: boolean,
): string {
  const label = toolIcon(event.toolName || "show_interaction");
  let parsedPayload: any;
  if (typeof event.content === "string") {
    try {
      parsedPayload = JSON.parse(event.content);
    } catch {
      const metadata = (event.metadata ?? {}) as Record<string, unknown>;
      const rawMetaError = metadata.error ?? metadata.errorMessage;
      const rawMessage = event.message?.trim();
      const rawContent = event.content.trim();
      let reason = "";
      if (typeof rawMetaError === "string" && rawMetaError.trim()) {
        reason = rawMetaError.trim();
      } else if (rawMessage) {
        reason = rawMessage;
      } else if (/^\[工具\s*"[^"]+"\s*执行失败:\s*[^\]]+\]$/.test(rawContent)) {
        reason = rawContent;
      }
      const detail = reason ? clip(redactSecrets(cleanUserText(reason)), 96) : "invalid card payload";
      return formatToolTraceLine(`▸ ${label}  ✗ ${detail}`, colorEnabled, "error");
    }
  } else if (event.content && typeof event.content === "object") {
    parsedPayload = event.content;
  } else {
    const metadata = (event.metadata ?? {}) as Record<string, unknown>;
    const rawMetaError = metadata.error ?? metadata.errorMessage;
    const reason = (typeof rawMetaError === "string" && rawMetaError.trim()) || event.message?.trim() || "";
    const detail = reason ? clip(redactSecrets(cleanUserText(reason)), 96) : "invalid card payload";
    return formatToolTraceLine(`▸ ${label}  ✗ ${detail}`, colorEnabled, "error");
  }

  // Handle server/tool failure wrapper e.g. { error: "show_interaction", detail: "..." }
  if (parsedPayload && typeof parsedPayload === "object" && parsedPayload.error) {
    const detail = typeof parsedPayload.detail === "string" && parsedPayload.detail.trim()
      ? clip(redactSecrets(cleanUserText(parsedPayload.detail)), 96)
      : "card error";
    return formatToolTraceLine(`▸ ${label}  ✗ ${detail}`, colorEnabled, "error");
  }

  const rawCard =
    parsedPayload && typeof parsedPayload === "object" && (parsedPayload.type === "show_interaction" || parsedPayload.card !== undefined)
      ? parsedPayload.card
      : parsedPayload;

  const parsedCard = parseUiCard(rawCard);
  if (!parsedCard.ok) {
    const errorText = clip(redactSecrets(cleanUserText(parsedCard.error)), 96);
    return formatToolTraceLine(`▸ ${label}  ✗ ${errorText}`, colorEnabled, "error");
  }

  const fallback = uiCardFallback(parsedCard.value);
  const maxLines = 12;
  const maxDisplayWidth = 400;

  const rawLines = fallback.split("\n");
  const clippedLines: string[] = [];
  let currentWidth = 0;
  let wasClipped = false;

  for (let i = 0; i < rawLines.length; i++) {
    if (clippedLines.length >= maxLines) {
      wasClipped = true;
      break;
    }
    const cleanLine = redactSecrets(cleanUserText(rawLines[i]));
    const lineWidth = displayWidth(cleanLine);
    const separatorWidth = clippedLines.length > 0 ? 1 : 0;
    if (currentWidth + lineWidth + separatorWidth > maxDisplayWidth) {
      const remainingWidth = maxDisplayWidth - currentWidth - separatorWidth;
      if (remainingWidth > 0) {
        clippedLines.push(truncateByDisplayWidth(cleanLine, remainingWidth));
      }
      wasClipped = true;
      break;
    }
    clippedLines.push(cleanLine);
    currentWidth += lineWidth + separatorWidth;
  }

  if (clippedLines.length === 0 && rawLines.length > 0 && maxDisplayWidth > 0) {
    const cleanLine = redactSecrets(cleanUserText(rawLines[0]));
    clippedLines.push(truncateByDisplayWidth(cleanLine, maxDisplayWidth));
    wasClipped = true;
  }

  if (wasClipped) {
    clippedLines.push("…");
  }

  const cleanLines = clippedLines.map((l) => (colorEnabled ? themeText(l, "muted", true) : l));
  return `\n${cleanLines.join("\n")}\n\n`;
}

function formatToolTraceLine(text: string, colorEnabled: boolean, accent: "none" | "error" = "none") {
  if (!colorEnabled) return `${text}\n`;
  const width = resolveSurfacePaintWidth(process.stdout.columns || 80);
  const fitted = fitAnsiLine(text.replace(/\r?\n/g, " "), width);
  const styled = accent === "error"
    ? themeText(fitted, "danger", true)
    : themeText(fitted, "muted", true);
  return `${styled}\n`;
}

function formatStatusDot(kind: "ok" | "error" | "action", colorEnabled: boolean): string {
  if (!colorEnabled) {
    return kind === "ok" ? "●" : kind === "error" ? "✗" : "!";
  }
  const token = kind === "ok" ? "success" : kind === "error" ? "danger" : "warning";
  return themeText("●", token, true);
}

function styleInlineDiffStats(stats: string, colorEnabled: boolean): string {
  if (!colorEnabled || !stats) return stats;
  const match = stats.match(/^\(([^)]+)\)$/);
  if (!match) return themeText(stats, "chrome", true);
  const parts = match[1]!.split(", ").map((part) => {
    if (part.startsWith("+")) return themeText(part, "success", true);
    if (part.startsWith("-")) return themeText(part, "danger", true);
    return themeText(part, "chrome", true);
  });
  return `${themeText("(", "chrome", true)}${parts.join(themeText(", ", "chrome", true))}${themeText(")", "chrome", true)}`;
}

function recoverPathGistFromArgumentsPreview(preview?: string): string {
  if (!preview || !preview.trim()) return "";
  const trimmed = preview.trim();
  let pathVal = "";
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      pathVal = typeof parsed.path === "string" ? parsed.path : typeof parsed.filePath === "string" ? parsed.filePath : "";
    } catch {
      const pathMatch = trimmed.match(/"(?:path|filePath)"\s*:\s*"([^"]+)"/);
      if (pathMatch?.[1]) pathVal = pathMatch[1];
    }
  } else {
    const kvPath = trimmed.match(/(?:^|\s)(?:path|filePath)=([^\s,]+)/);
    if (kvPath?.[1]) pathVal = kvPath[1];
  }
  return pathVal ? withholdIfSecretLike(redactSecrets(pathBasenameGist(pathVal))) : "";
}

// safe（normal）投影通用清洗：剥 ANSI/OSC（含剪贴板写、超链接）、折叠换行。
// 供 renderRunCard（客户端重建）与 recoverOrchestrationCard 的 start 卡共用，
// 与 dock 侧 sanitizeRunSnapshotForNormal 的 clean 同语义。

const cleanUserText = (value: string) =>
  stripAnsi(value).replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();

/**
 * Render a run snapshot as a card body. Safe mode rebuilds the card without
 * error/log fields and cleans user-controlled text; pro mode stays complete.
 */
function renderRunCard(
  snapshot: AgentRunSnapshot,
  opts?: { includeLogTail?: boolean; safe?: boolean }
): string {
  const labels = agentRunCardLabels();
  const timing = { startedAt: snapshot.startedAt, finishedAt: snapshot.finishedAt };
  const safe = opts?.safe === true;
  const name = safe ? cleanUserText(snapshot.agentName ?? "agent") : (snapshot.agentName ?? "agent");
  // safe（normal）投影：与 dock 侧 sanitizeRunSnapshotForNormal 同规则清洗
  // （剥 ANSI/OSC、折叠换行），防止 provider 可控文本清屏/写剪贴板/伪造链接。
  const source = safe
    ? {
        ...snapshot,
        agentName: snapshot.agentName ? cleanUserText(snapshot.agentName) : snapshot.agentName,
        taskPreview: snapshot.taskPreview ? cleanUserText(snapshot.taskPreview) : snapshot.taskPreview,
        title: snapshot.title ? cleanUserText(snapshot.title) : snapshot.title,
        lastAssistantText: snapshot.lastAssistantText
          ? cleanUserText(snapshot.lastAssistantText)
          : snapshot.lastAssistantText,
        lastToolNames: snapshot.lastToolNames?.map(cleanUserText),
      }
    : snapshot;
  const hadError = safe && Boolean(source.errorMessage?.trim());
  // 失败时 normal 模式同样显示具体错误（2026-09-01 owner 定调：run 失败不
  // 折叠、想知道具体的）。errorMessage 仍按 safe 规则清洗（剥 ANSI/OSC、
  // 折叠换行）并 clip，防止 provider 可控文本清屏/写剪贴板/伪造链接；
  // logLines（无界进程输出）保持 pro/verbose 专属。
  const errorFields = safe
    ? {
        errorMessage: hadError ? clip(redactSecrets(cleanUserText(source.errorMessage!)), 160) : undefined,
        logLines: undefined,
      }
    : { errorMessage: source.errorMessage, logLines: source.logLines };
  const body = isAgentRunTerminalStatus(snapshot.status)
    ? formatFinishedRunCard(name, snapshot.status, {
        runId: snapshot.runId,
        ...(snapshot.title ? { title: snapshot.title } : {}),
        toolCallCount: source.toolCallCount,
        lastToolNames: source.lastToolNames,
        lastAssistantText: source.lastAssistantText,
        ...errorFields,
        timing,
        ...(opts?.includeLogTail !== undefined ? { includeLogTail: opts.includeLogTail } : {}),
        labels,
      })
    : formatStatusRunCard(name, snapshot.status, {
        runId: snapshot.runId,
        ...(snapshot.title ? { title: snapshot.title } : {}),
        toolCallCount: source.toolCallCount,
        lastToolNames: source.lastToolNames,
        lastAssistantText: source.lastAssistantText,
        ...errorFields,
        timing,
        ...(opts?.includeLogTail !== undefined ? { includeLogTail: opts.includeLogTail } : {}),
        labels,
      });
  return body;
}

/**
 * Render an orchestration card from the event's structured payload, or null
 * when this process cannot build one.
 *
 * Preferred over `metadata.displayData` wherever it succeeds. displayData is a
 * card *string* baked by whichever server build answered the call, so this
 * process can only grep it after the fact — which is why a `agent   agent` row
 * from an old build has to be filtered out by regex below. Rendering from
 * `rawData` instead means new fields (task, runId, progress) appear without the
 * server needing to ship a matching renderer, and the string-patching stays a
 * fallback rather than the main path.
 */
function recoverOrchestrationCard(
  event: LocalAgentToolEvent,
  toolName: string,
  opts?: { safe?: boolean }
): string | null {
  const safe = opts?.safe === true;
  const content = typeof event.content === "string" ? event.content : "";
  const trimmed = content.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
  const labels = agentRunCardLabels();

  if (toolName === "listAgents") {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (parsed.success === false || !Array.isArray(parsed.agents)) return null;
      const agents = parsed.agents;
      // The shared card body stays as-is (raw rows are never rewritten); only
      // its header (`Agents (2)`) is a display label this process owns, so it
      // is relabeled under the active locale.
      const card = formatAgentListCard(agents as Parameters<typeof formatAgentListCard>[0], 8, new Date(), !safe);
      const lines = card.split("\n");
      lines[0] = t("agentsListLabel", String(agents.length));
      return lines.join("\n");
    } catch {
      return null;
    }
  }

  // `list` is the one run payload the shared parser declines (a set of runs,
  // not one run), so it is handled here before delegating.
  if (toolName === "controlAgentRun") {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (Array.isArray(parsed.runs)) {
        return formatListRunsCard(
          parsed.runs as Array<RunLabelFields & { status?: string }>,
          labels
        );
      }
    } catch {
      return null;
    }
  }

  const parsedEvent = parseAgentRunEvent(event);
  if (!parsedEvent) return null;
  const { kind, snapshot } = parsedEvent;

  if (kind === "start") {
    // safe（normal）投影：与 renderRunCard 同规则清洗 provider 可控文本
    // （agentName/taskPreview/title 剥 ANSI/OSC、折叠换行）。
    const name = safe ? cleanUserText(snapshot.agentName ?? "agent") : (snapshot.agentName ?? "agent");
    const task = snapshot.taskPreview ? (safe ? cleanUserText(snapshot.taskPreview) : snapshot.taskPreview) : snapshot.taskPreview;
    const title = snapshot.title ? (safe ? cleanUserText(snapshot.title) : snapshot.title) : snapshot.title;
    const identity = formatIdentityRow(name, snapshot.runId, {
      title, unnamedAgent: labels.unnamedAgent,
    });
    const status = `${getAgentRunStatusIcon(snapshot.status)} ${labels.statusWord(snapshot.status)}`;
    const oneLine = identity ? `${identity} · ${status}` : status;
    // Break at the semantic boundary instead of clipping either field. Very
    // long individual fields still wrap naturally at the terminal edge.
    const columns = process.stdout.columns || 80;
    const secondary = formatIdentityRow(name, snapshot.runId, { title, titleOnOwnLine: true, unnamedAgent: labels.unnamedAgent });
    const rows = identity && title && displayWidth(`  ${oneLine}`) > columns
      ? [title, `  ${secondary ? `${secondary} · ` : ""}${status}`]
      : [oneLine];
    if (task && !title) rows.push(`  ${labels.rows.task}${task}`);
    if (snapshot.errorMessage) rows.push(`  ${labels.rows.error}${redactSecrets(cleanUserText(snapshot.errorMessage.split("\n")[0]))}`);
    return rows.join("\n");
  }
  if (kind === "gone") return formatNotFoundRunCard(labels);
  if (kind === "stop") return formatStopRunCard(snapshot.status, labels);
  return renderRunCard(snapshot, opts);
}

function formatOrchestrationCardBlock(
  event: LocalAgentToolEvent,
  toolName: string,
  colorEnabled: boolean,
  opts?: { safe?: boolean; visibleRunIds?: () => ReadonlySet<string> }
): string {
  const safe = opts?.safe === true;
  const rawLabel = toolLabel(toolName);
  const bakedCard =
    typeof event.metadata?.displayData === "string" && event.metadata.displayData.trim()
      ? event.metadata.displayData
      : "";
  // Client render first (see recoverOrchestrationCard); the server-baked card
  // and then the raw content are fallbacks for payloads we cannot rebuild.
  let listPayload: Record<string, unknown> | undefined;
  if (toolName === "listAgents" && typeof event.content === "string") {
    try {
      const value: unknown = JSON.parse(event.content);
      if (value && typeof value === "object" && !Array.isArray(value)) listPayload = value as Record<string, unknown>;
    } catch { /* Legacy plain text. */ }
  }
  const listFailed = listPayload?.success === false;
  const rawDataStr = listFailed
    ? (typeof listPayload?.error === "string" ? listPayload.error : event.content || bakedCard)
    : recoverOrchestrationCard(event, toolName, { safe }) ||
      bakedCard ||
      (typeof event.content === "string" ? event.content : "");
  const failed =
    event.type === "tool-error" ||
    isFailedToolResult(event) ||
    Boolean(event.metadata?.failed) ||
    listFailed ||
    /^Error:/i.test(rawDataStr.trim());

  if (failed) {
    // 失败要说为什么（2026-09-01 owner 定调）：normal 模式同样显示清洗后的
    // 首行原因；无界续行（堆栈/头/进程输出）仍不上屏。
    const failureSnapshot = toolName === "startAgentRun" ? parseAgentRunEvent(event)?.snapshot : undefined;
    const firstLine = stripAnsi(failureSnapshot?.errorMessage || rawDataStr.trim().split("\n")[0] || event.summary || event.message || t("toolFailed"));
    const message = clip(redactSecrets(firstLine), 96);
    const verb = toolDisplayVerb(toolName);
    if (!colorEnabled) {
      return `✗ ${verb} · ${message}\n`;
    }
    const dot = formatStatusDot("error", true);
    const verbPart = `\x1b[1m${verb}\x1b[0m`;
    const sep = themeText(" · ", "chrome", true);
    const msgPart = themeText(message, "danger", true);
    return `${dot} ${verbPart}${sep}${msgPart}\n`;
  }

  // 固定运行区（TUI 顶部 run dock）**逐行画着**这条 run 时，启动成功的「已启动」
  // 卡片在聊天里才是重复反馈。判定依据是真实可见的 runId 集合，不是「支持固定区」：
  // 宿主没提供查询（bare CLI / headless）、查询抛错、该 run 被降级/`+N` 折叠/被
  // 进程行挤掉，一律保留回执。
  if (opts?.visibleRunIds && toolName === "startAgentRun") {
    // 省略回执的两个前提，缺一不可：
    // ① 这是**成功**的启动 —— 有 start 快照与 runId、没有 errorMessage、状态属
    //    core 分类里的「明确正常」一侧（`isAgentRunStatusNormal`：active /
    //    succeeded，与 Web 同一张表）。abnormal / unknown / 未登记状态都不算成功
    //    → 保留回执。
    // ② 这条 run **真的逐行画在固定运行区里** —— 短终端降级、`+N` 折叠、后台进程
    //    占用行预算时它可能不在屏上。查询失败或集合不含它，就保留回执：宁可重复
    //    一次，也不能让用户对一条看不见的 run 一无所知。
    const started = parseAgentRunEvent(event);
    const runId = started?.snapshot.runId;
    const startedStatus = started?.snapshot.status;
    if (
      started?.kind === "start" &&
      typeof runId === "string" &&
      runId.length > 0 &&
      !started.snapshot.errorMessage &&
      // 只认 core 定义的已知正常态。unknown/cancelling/not_found/未来新增状态
      // 都不算正常 → 保留回执。
      isAgentRunStatusNormal(startedStatus)
    ) {
      let visible: ReadonlySet<string> | undefined;
      try {
        visible = opts.visibleRunIds();
      } catch {
        // 宿主查询抛错 = 没有可见证据 → 保留回执。
        visible = undefined;
      }
      if (visible?.has(runId)) return "";
    }
  }

  const parsedStart = toolName === "startAgentRun" ? parseAgentRunEvent(event) : null;
  const startFailed = parsedStart && isAgentRunStartFailureStatus(parsedStart.snapshot.status);
  // A legacy unstructured card cannot reliably establish launch success.
  let heading = parsedStart ? t(startFailed ? "agentStartFailedLabel" : "agentStartedLabel") : rawLabel;
  const displayData = rawDataStr.trim();
  // A server from an older build may bake a multiline error into displayData.
  // In safe mode remove the error row and its indented continuation lines until
  // the next card label (or blank line), rather than filtering only its first line.
  const lines = displayData ? displayData.split("\n") : [];
  // Older servers supplied this redundant header as part of displayData.
  if (toolName === "startAgentRun" && ["Run started", "运行已启动"].includes(lines[0]?.trim())) lines.shift();
  let projected = safe ? sanitizeRunCardForNormal(lines) : lines;
  if (safe && toolName === "listAgents") {
    if (Array.isArray(listPayload?.agents)) {
      const count = listPayload.agents.length;
      const total = typeof listPayload.total === "number" && Number.isSafeInteger(listPayload.total) && listPayload.total >= count
        ? listPayload.total : count;
      heading = t("agentsCompactCount", String(total));
      if (total !== count) heading += ` · ${t("agentsPageCount", String(count))}`;
      if (listPayload.truncated === true) heading += ` · ${t("agentsTruncated")}`;
      // Recovery can fail on malformed entries and fall back to displayData,
      // whose first line need not be a header.
      // Legacy builds baked the card header in either locale; the current build
      // bakes the 🤖 marker. Whichever it is, the compact heading above already
      // carries the count, so drop that duplicated first row.
      if (/^(?:Agents|智能体|🤖)\s*\(\d+\)$/.test(projected[0]?.trim() ?? "")) {
        projected = projected.slice(1);
      }
    } else {
      // No structured payload: a baked card header is the only count source we
      // have. Recognize it and relabel it the same way, so the old wording does
      // not survive on this fallback path. An unrecognized first row is left
      // alone — it may be an agent row, not a header.
      const bakedHeader = /^(?:Agents|智能体|🤖)\s*\((\d+)\)$/.exec(projected[0]?.trim() ?? "");
      if (bakedHeader) {
        heading = t("agentsCompactCount", bakedHeader[1]);
        projected = projected.slice(1);
      }
    }
    // Recovery failures also fall back to legacy rows, so sanitize both paths.
    projected = projected.map((line) => line.replace(/\s{2,}(?:agent-pub-[a-z0-9]+|agent-system-[a-z0-9]+|agent-[0-9a-f]{6,}-[a-z0-9-]+|\(agentKey unavailable\))\s*$/i, ""));
  }
  if (safe && toolName === "controlAgentRun" && projected.length > 0) {
    const first = projected[0].trim();
    const recognized = ["Run status", "运行状态", "Run finished", "运行已结束", "Run stopped", "运行已停止"];
    const merged = `${heading} · ${first}`;
    if (recognized.includes(first) && displayWidth(`● ${merged}`) <= (process.stdout.columns || 80)) {
      heading = merged;
      projected = projected.slice(1);
    }
  }

  if (!colorEnabled) {
    let out = `● ${heading}\n`;
    for (const line of projected) {
      out += `  ${line}\n`;
    }
    return out;
  }

  const bullet = formatStatusDot("ok", true);
  const headingMatch = heading.match(/^(🤖\s+\S+|\S+)(\s+.*)?$/);
  const labelPart = headingMatch
    ? `\x1b[1m${headingMatch[1]}\x1b[0m${headingMatch[2] ? themeText(headingMatch[2], "chrome", true) : ""}`
    : `\x1b[1m${heading}\x1b[0m`;
  let out = `${bullet} ${labelPart}\n`;
  for (const line of projected) {
    out += `  ${themeText(line, "muted", true)}\n`;
  }
  return out;
}

/**
 * Normal-mode safe projection of a run card body (client-rebuilt or
 * server-baked — both arrive here as lines).
 *
 * Keeps the required facts: status/outcome row (✗ failed), identity, tool
 * counts, note, and the `error   …` row itself — a failed run must say why
 * (2026-09-01 owner: 失败要知道具体的). What still leaks nothing: the error
 * row's indented continuation lines (stack frames / Authorization headers)
 * and the trailing `Log tail:` section (unfiltered process output). Lines
 * are pre-sanitized by cleanUserText upstream; here we only keep/drop.
 */
function sanitizeRunCardForNormal(lines: string[]): string[] {
  const out: string[] = [];
  // error 行命中后的缩进深度：其后更深缩进的行是同一错误的续行
  // （堆栈帧 / Authorization 头），与 error 本体一起吞掉，直到下一个
  // 卡标签行（双空格 label 形态）或空行。
  let errorIndent: number | null = null;
  for (const line of lines) {
    // The log tail is always the card's last section: drop it and the blank
    // separator above its header. Header text matches both the CLI-injected
    // localized label and the packages/ai English default (server-baked
    // cards always carry the default).
    if (/^(log tail:?|日志尾部：?)$/i.test(line.trim())) {
      if (out.length > 0 && out[out.length - 1].trim() === "") out.pop();
      break;
    }
    if (/^\s*error\b/i.test(line)) {
      // 保留 error 首行本体（失败要说为什么），凭据形态打码，仍吞更深缩进续行。
      out.push(clip(redactSecrets(stripAnsi(line)), 160));
      errorIndent = line.length - line.trimStart().length;
      continue;
    }
    if (errorIndent !== null) {
      if (line.trim() === "") {
        // 空行结束续行块
        errorIndent = null;
        out.push(line);
        continue;
      }
      const indent = line.length - line.trimStart().length;
      const isLabelRow = /^\s{2}[a-z][a-zA-Z0-9]*\s{2,}/.test(line);
      if (indent > errorIndent && !isLabelRow) continue; // 吞缩进续行
      errorIndent = null; // 到达下一标签行/同级行，恢复正常投影
    }
    out.push(line);
  }
  return out;
}

/**
 * normal 模式 gist 宽度预算：够认出对象，短到不破坏单行扫描。
 */
const NORMAL_TOOL_GIST_MAX = 28;

function gistClip(value: string, max = NORMAL_TOOL_GIST_MAX): string {
  const oneLine = value.replace(/\s+/g, " ").trim();
  if (!oneLine) return "";
  return oneLine.length <= max ? oneLine : `${oneLine.slice(0, max - 1)}…`;
}

/**
 * Run 行 gist 宽度预算：终端宽度减去 `▸ Run · ` 前缀与 ` ✓ 12.3s` 尾缀的余量，
 * 下限 48（窄窗不塌到没信息），上限 160（超宽屏不无限拉长扫描线）；无 columns
 * 信息时回退 96（与 edit snippet 的默认预算一致）。NOLO_TEST_RUN_GIST_WIDTH
 * 供测试钉死预算（仿 NOLO_TEST_DIFF_WIDTH）。
 */
const DEFAULT_RUN_GIST_MAX = 96;

function normalRunGistMaxWidth(
  env: Record<string, string | undefined> = process.env,
  columns?: number,
): number {
  const pinned = parseInt(env.NOLO_TEST_RUN_GIST_WIDTH ?? "", 10);
  if (!Number.isNaN(pinned) && pinned > 0) return pinned;
  const cols =
    typeof columns === "number"
      ? columns
      : typeof process !== "undefined" && typeof process.stdout?.columns === "number"
        ? process.stdout.columns
        : 0;
  if (cols > 0) {
    return Math.max(48, Math.min(160, cols - 32));
  }
  return DEFAULT_RUN_GIST_MAX;
}

/**
 * 命令的「全量安全投影」（2026-09-02 owner 定调，替代旧的 24 字符 commandHeadGist）：
 * 整条命令折叠成单行、过 redactSecrets 打码凭据形态，再按终端宽度截断；
 * 复合 shell 的 && / ; / | 骨架原样保留。密钥护栏分层：redactSecrets 打码
 * 高置信形态，normalToolGist 出口的 withholdIfSecretLike 对打码后仍可疑的串
 * 整行放弃——宁可少显示，不上屏可疑串。命令参数/路径不再回避：它们在展开的
 * Run 树里本来可见。
 */
function commandFullGist(command: string, max: number): string {
  const oneLine = command.replace(/\s+/g, " ").trim();
  if (!oneLine) return "";
  return truncateByDisplayWidth(redactSecrets(oneLine), max);
}
function pathBasenameGist(path: string): string {
  const segments = path.split(/[\\/]/).filter((segment) => segment.length > 0);
  const base = segments.pop();
  return base ? gistClip(base) : "";
}

// ---------------------------------------------------------------------------
// editFile diff snippet（恢复自 bc71a400f / 5ee8fae69^）：editFile 的 added/
// removed 片段是用户真正盯着看的内容面——单行 gist 只回答「动了哪个文件」，
// diff 块回答「改了什么」。数据来自 executor 的 safe 投影 metadata
// （oldSnippet/newSnippet，已被 agent-runtime 裁剪 ≤24 行/160 列）。
// ---------------------------------------------------------------------------

export type EditSnippetLine = { kind: DiffLineKind; text: string };

const EDIT_SNIPPET_MAX_LINES = 24;
const DEFAULT_EDIT_SNIPPET_MAX_WIDTH = 96;

export function resolveEditSnippetMaxWidth(
  env: Record<string, string | undefined> = process.env,
  columns?: number
): number {
  if (env.NOLO_TEST_DIFF_WIDTH) {
    const parsed = parseInt(env.NOLO_TEST_DIFF_WIDTH, 10);
    if (!Number.isNaN(parsed) && parsed > 0) return parsed;
  }
  const cols =
    typeof columns === "number"
      ? columns
      : typeof process !== "undefined" && typeof process.stdout?.columns === "number"
        ? process.stdout.columns
        : 0;
  if (cols > 0) {
    return Math.max(80, Math.min(160, cols - 8));
  }
  return DEFAULT_EDIT_SNIPPET_MAX_WIDTH;
}

interface FormattedEditSnippet {
  lines: EditSnippetLine[];
  addedCount: number;
  removedCount: number;
}

function prefixFor(kind: DiffLineKind): string {
  return kind === "added" ? "+ " : kind === "removed" ? "- " : "  ";
}

/**
 * Build one diff line: kind prefix + width-clipped body. Clipping uses
 * display width (CJK-aware), not code-unit count, so a 60-char CJK line
 * (120 display columns) is clipped where a `.length` check would overflow.
 */
function buildEditLine(kind: DiffLineKind, body: string, maxWidth = resolveEditSnippetMaxWidth()): EditSnippetLine {
  return { kind, text: prefixFor(kind) + truncateByDisplayWidth(body.replace(/\t/g, "  "), maxWidth) };
}

/** One-sided fallback: tag every line of a snippet with a single kind. */
function snippetLinesWithKind(
  snippet: string,
  kind: DiffLineKind,
  maxWidth = resolveEditSnippetMaxWidth()
): EditSnippetLine[] {
  const lines = snippet.split(/\r?\n/);
  // Preserve blank lines: an empty added/removed line is still a real edit.
  if (lines.at(-1) === "") lines.pop();
  return lines.slice(0, EDIT_SNIPPET_MAX_LINES).map((line) => buildEditLine(kind, line, maxWidth));
}

/**
 * Clip a line to a display-width budget, appending "…" when it overflows.
 */
function truncateByDisplayWidth(line: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  if (displayWidth(line) <= maxWidth) return line;
  let width = 0;
  let kept = "";
  for (const char of line) {
    const w = displayWidth(char);
    if (width + w + 1 > maxWidth) break; // +1 reserves room for "…"
    kept += char;
    width += w;
  }
  return `${kept}…`;
}

/**
 * Keep the window centered on the first changed line so a change at the tail
 * of a long snippet isn't clipped away by a naive head truncation.
 */
function windowAndTruncate(lines: EditSnippetLine[], maxLines: number): EditSnippetLine[] {
  if (lines.length <= maxLines) return lines;
  const firstChange = lines.findIndex((l) => l.kind !== "context");
  if (firstChange === -1) return lines.slice(0, maxLines);
  const half = Math.floor(maxLines / 2);
  let start = Math.max(0, firstChange - half);
  if (start + maxLines > lines.length) start = Math.max(0, lines.length - maxLines);
  const kept = lines.slice(start, start + maxLines);
  const omitted = lines.length - kept.length;
  if (omitted > 0) {
    kept.push({ kind: "context", text: `  … +${omitted} more lines` });
  }
  return kept;
}

function formatEditFileSnippet(
  metadata: Record<string, unknown>
): FormattedEditSnippet | undefined {
  const oldSnippet = typeof metadata.oldSnippet === "string" ? metadata.oldSnippet : undefined;
  const newSnippet = typeof metadata.newSnippet === "string" ? metadata.newSnippet : undefined;
  if (!oldSnippet && !newSnippet) return undefined;

  const maxWidth = resolveEditSnippetMaxWidth();

  // Degraded path: one side missing — show whichever side we have, tagged
  // wholesale as removed/added so the user at least sees something.
  if (oldSnippet && !newSnippet) {
    const lines = snippetLinesWithKind(oldSnippet, "removed", maxWidth);
    return { lines, addedCount: 0, removedCount: lines.length };
  }
  if (newSnippet && !oldSnippet) {
    const lines = snippetLinesWithKind(newSnippet, "added", maxWidth);
    return { lines, addedCount: lines.length, removedCount: 0 };
  }

  // Both present: produce a real line-level diff via `diffLines`.
  const parts = diffLines(oldSnippet!, newSnippet!);
  const all: EditSnippetLine[] = [];
  let addedCount = 0;
  let removedCount = 0;

  for (const part of parts) {
    const kind: DiffLineKind = part.added ? "added" : part.removed ? "removed" : "context";
    // `diffLines` values end with "\n", so split drops a trailing empty element.
    const bodyLines = part.value.replace(/\n$/, "").split("\n");
    for (const line of bodyLines) {
      if (kind === "added") addedCount++;
      if (kind === "removed") removedCount++;
      all.push(buildEditLine(kind, line, maxWidth));
    }
  }

  return {
    lines: windowAndTruncate(all, EDIT_SNIPPET_MAX_LINES),
    addedCount,
    removedCount,
  };
}

/**
 * editFile 成功结果的展示 hint：inline 统计 `(+3, -1)` + 多行 diff detail。
 * 无 snippet metadata（旧 server / 非 editFile）时返回 null，调用方退回纯 gist 行。
 */
function editFileResultHint(event: LocalAgentToolEvent): { inline: string; detail?: EditSnippetLine[] } | null {
  if (event.toolName !== "editFile" || !event.metadata) return null;
  const res = formatEditFileSnippet(event.metadata);
  if (!res) return null;
  const stats: string[] = [];
  if (res.addedCount > 0) stats.push(`+${res.addedCount}`);
  if (res.removedCount > 0) stats.push(`-${res.removedCount}`);
  const inline = stats.length > 0 ? `(${stats.join(", ")})` : "";
  return { inline, detail: res.lines };
}

function formatEditDetailBlock(
  lines: EditSnippetLine[],
  colorEnabled: boolean,
  filePath?: string,
  env: Record<string, string | undefined> = process.env
): string {
  if (!colorEnabled) {
    return lines.map((line) => `  ${line.text}\n`).join("");
  }
  const isTruecolor = supportsTruecolor(env);
  const lang: CodeLang = isTruecolor ? detectCodeLangFromPath(filePath) : "unknown";
  const brightness: TuiBrightness = resolveTuiBrightness(env);
  // History owns outer margins; reserve the detail indent and the two-cell rail.
  const contentWidth = resolveHistoryLayoutGeometry(process.stdout.columns || 80).contentWidth;
  const bodyBudget = Math.max(0, contentWidth - 4);
  const clipped = lines.map(line => ({ ...line, text: truncateByDisplayWidth(line.text, bodyBudget) }));
  const padTo = Math.max(0, ...clipped.map(line => displayWidth(line.text)));
  return clipped
    .map((line) => {
      const rendered = renderDiffLine({
        kind: line.kind,
        text: line.text,
        highlightedText: shouldHighlightEditLine(line, lang, isTruecolor)
          ? buildHighlightedEditLine(line, lang, brightness, env)
          : undefined,
        gutter: true,
        padTo,
        colorEnabled: true,
        env,
      });
      return `${fitAnsiLine(`  ${rendered}`, contentWidth)}\n`;
    })
    .join("");
}

/** 一行是否值得语法高亮：truecolor + 已知语言 + 非 ellipsis + 有 +/- 前缀。 */
function shouldHighlightEditLine(
  line: EditSnippetLine,
  lang: CodeLang,
  isTruecolor: boolean,
): boolean {
  if (!isTruecolor || lang === "unknown") return false;
  if (line.text.startsWith("  …") || line.text.startsWith("…")) return false;
  return line.text.length >= 2;
}

/** 给 edit diff 行的前缀上色 + 对剩余部分做语法高亮。 */
function buildHighlightedEditLine(
  line: EditSnippetLine,
  lang: CodeLang,
  brightness: TuiBrightness,
  env: Record<string, string | undefined>,
): string {
  const prefix = line.text.slice(0, 2);
  const body = line.text.slice(2);
  const prefixToken = line.kind === "added" ? "success" : line.kind === "removed" ? "danger" : "chrome";
  const coloredPrefix = themeText(prefix, prefixToken, true, env);
  const highlightedBody = highlightCodeLine(body, lang, brightness);
  return `${coloredPrefix}${highlightedBody}`;
}

/**
 * normal 模式的派生摘要（gist）：只从 localLoop 安全观测投影取值
 * （metadata.path / metadata.command，已裁剪 <=240）；argumentsPreview 是
 * 模型可控的原始参数文本，绝不进 normal 行。缺失时回退纯「label ✓」形式。
 * 原则演进：2026-08-31 owner 定调「raw args 是管道噪音，gist 是最小可感知
 * 名词」；2026-09-02 owner 反转 Run 行——命令改全量安全投影（redactSecrets
 * 脱敏 + 终端宽度截断），其余工具 gist 维持最小可感知名词不变。
 */
/**
 * 2026-09-26 memory 三工具的紧凑行统一形态：ASCII 记号标语义——
 * `+` 存入（rememberMemory）、`?` 查询（queryMemory）、`-` 删除
 * （deleteMemory）。记号各 1 列 + 1 空格，任何 locale / 终端列宽下都
 * 对齐；全角符号与中文短前缀占 2 列且随字体漂移，emoji 对齐更差，均弃用。
 * 正文取 executor 写入的 runtime metadata 投影：remember→content、
 * query→query、delete→reason 优先，其次 contentKeyword，最后按
 * idsCount 用 TUI i18n 报删除请求数量。正文沿用 normal 工具 gist 的 64 列
 * 预算（搜索 query 也是该预算；Read 的 52 列是路径专用预算）并经
 * redactSecrets 脱敏，出口仍有 withholdIfSecretLike 兜底。工具 label 也走
 * toolLabel 的本地化动作词。gist 不再叠加「已保存记忆」前缀，避免与 label
 * 重复语义并挤占正文。
 */
const MEMORY_TOOL_GIST_MAX = 64;

function memoryToolGist(
  toolName: string,
  metadata: Record<string, unknown>,
): string {
  const body = (value: unknown): string => {
    if (typeof value !== "string" || !value) return "";
    return clipCompactText(redactSecrets(value), MEMORY_TOOL_GIST_MAX, "…");
  };
  const effectiveTool =
    toolName === "manageMemory"
      ? metadata.memoryAction === "delete" || metadata.memoryDelete
        ? "deleteMemory"
        : metadata.memoryAction === "remember" || metadata.content
          ? "rememberMemory"
          : "queryMemory"
      : toolName;
  if (effectiveTool === "rememberMemory") {
    const content = body(metadata.content);
    return content ? `+ ${content}` : "";
  }
  if (effectiveTool === "queryMemory") {
    const query = body(metadata.query);
    return query ? `? ${query}` : "";
  }
  if (effectiveTool === "deleteMemory") {
    const reason = body(metadata.reason);
    if (reason) return `- ${reason}`;
    const keyword = body(metadata.contentKeyword);
    if (keyword) return `- ${keyword}`;
    const idsCount = typeof metadata.idsCount === "number" ? metadata.idsCount : 0;
    if (idsCount > 0) return `- ${t("memoryDeleteRequestedCount", String(idsCount))}`;
  }
  return "";
}

/** Keep the filename at the right edge, even when the terminal narrows. */
function clipReadPath(value: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  if (displayWidth(value) <= maxWidth) return value;
  const marker = "…";
  const available = maxWidth - displayWidth(marker);
  const basename = value.slice(Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\")) + 1);
  const suffixBudget = Math.max(available - Math.floor(available / 3), Math.min(available, displayWidth(basename)));
  const chars = Array.from(value);
  let suffix = "";
  let suffixWidth = 0;
  for (let i = chars.length - 1; i >= 0; i--) {
    const width = displayWidth(chars[i]);
    if (suffixWidth + width > suffixBudget) break;
    suffix = chars[i] + suffix;
    suffixWidth += width;
  }
  const prefix = truncateByDisplayWidth(value, available - suffixWidth + displayWidth(marker)).slice(0, -marker.length);
  return `${prefix}${marker}${suffix}`;
}

function compactReadPath(path: string, metadata: Record<string, unknown>): string {
  // Redact before eliding so clipping cannot split a secret-shaped token.
  const safePath = withholdIfSecretLike(redactSecrets(formatReadItemPath(path, metadata, undefined, Infinity)));
  return clipReadPath(safePath, 52);
}

function formatReadImageSummary(metadata: Record<string, unknown>): string {
  const rawPaths = Array.isArray(metadata.paths)
    ? metadata.paths.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
    : [];
  const singlePath =
    (typeof metadata.path === "string" && metadata.path.trim()) ||
    (rawPaths.length === 1 ? rawPaths[0].trim() : "");
  if (singlePath && rawPaths.length <= 1) {
    return compactReadPath(singlePath, metadata);
  }
  if (rawPaths.length > 1) {
    const firstRaw = rawPaths[0];
    const first = pathBasenameGist(redactSecrets(firstRaw)) || gistClip(redactSecrets(formatHomePath(firstRaw)), 28) || "image";
    const text = getCliLocale() === "zh"
      ? `${first} 等 ${rawPaths.length} 张图`
      : `${first} +${rawPaths.length - 1} more`;
    return gistClip(redactSecrets(text), 52);
  }
  return "";
}

function normalToolGistRaw(event: LocalAgentToolEvent): string {
  const metadata = (event.metadata ?? {}) as Record<string, unknown>;
  const toolName = event.toolName || "";

  // These fields are runtime-produced projections (not model-controlled
  // arguments), so they are safe to show in the compact TUI activity line.
  // Keep the same clipping rules as the expanded Read/Run/Fetch trees.
  if (toolName === "read_image" || toolName === "readImage") {
    const summary = formatReadImageSummary(metadata);
    if (summary) return summary;
  }
  if (toolName === "readFile" || toolName === "writeFile" || toolName === "editFile") {
    const path = typeof metadata.path === "string"
      ? metadata.path
      : typeof metadata.filePath === "string" ? metadata.filePath : "";
    if (path) return compactReadPath(path, metadata);
  }
  if (toolName === "fetchWebpage") {
    const url = typeof metadata.url === "string" ? metadata.url : "";
    if (url) return formatFetchItemUrl(url);
  }
  if (toolName === "exa_search" || toolName === "codeSearch" || toolName === "globFiles" || toolName === "searchFiles") {
    const query = typeof metadata.query === "string"
      ? metadata.query
      : typeof metadata.pattern === "string" ? metadata.pattern : "";
    const path = typeof metadata.path === "string" ? metadata.path : undefined;
    if (query || path) return formatSearchItemQuery(query, path);
  }
  if (isRunToolName(toolName)) {
    const command = typeof metadata.command === "string" ? metadata.command : typeof metadata.cmd === "string" ? metadata.cmd : "";
    if (command) {
      // 2026-11-15 owner 定调：Run 行改「可读摘要」投影。此前是整条命令
      // 平铺上屏（2026-09-02 的「全量安全投影」），多段 && 复合命令会占满
      // 整行且读者必须自己解析 shell。现在默认显示意图摘要
      // （`进入 xxx：建目录 palettes、复制 2 个文件`），需要审计原文时走
      // 展开层（Run 树 / verbose），那里仍保留整条命令。
      //
      // 退化策略：summarizeShellCommand 识别不了（含破坏性动作、管道喂 shell
      // 等危险形态）就返回 null，此时退回原文全量投影——宁可显示命令，
      // 也不显示编造的摘要。
      //
      // 护栏（review M1/M5 后修正）：摘要同样要走宽度预算，否则 target 是
      // 无 `/` 的长 token 时 baseName 原样返回，能渲染出 321 列的行；
      // 同样要过 redactSecrets：摘要会带 target（如 `bun run` 的脚本名），
      // 那是凭据的新出口。出口 withholdIfSecretLike 仍在。
      const gist = summarizeShellCommand(command);
      if (gist) return truncateByDisplayWidth(redactSecrets(gist.summary), normalRunGistMaxWidth());
      return commandFullGist(command, normalRunGistMaxWidth());
    }
  }

  // Memory 三工具（remember/query/delete）走统一记号 gist，必须排在通用
  // query/path 回退之前：queryMemory 的 metadata.query 否则会被通用 query
  // 分支吃掉（失去「?」记号），deleteMemory 的 reason/contentKeyword/
  // idsCount 则完全落在回退链之外（2026-09-26）。
  const memoryGist = memoryToolGist(toolName, metadata);
  if (memoryGist) return memoryGist;

  const path = typeof metadata.path === "string" ? metadata.path : "";
  if (path) return pathBasenameGist(path);
  const command = typeof metadata.command === "string" ? metadata.command : "";
  if (command) {
    const gist = summarizeShellCommand(command);
    if (gist) return truncateByDisplayWidth(redactSecrets(gist.summary), normalRunGistMaxWidth());
    return commandFullGist(command, normalRunGistMaxWidth());
  }
  const query = typeof metadata.query === "string" ? metadata.query : "";
  if (query) return clipCompactText(query, 64, "…");
  const acpTitle = typeof metadata.acpTitle === "string" ? cleanUserText(metadata.acpTitle) : "";
  if (acpTitle) {
    return truncateByDisplayWidth(redactSecrets(acpTitle), normalRunGistMaxWidth());
  }
  if (metadata.source === "cli-external") {
    const trimmedName = cleanUserText(toolName);
    if (
      trimmedName &&
      !/^(?:tool|other|unknown)$/i.test(trimmedName) &&
      trimmedName.toLowerCase() !== toolIcon(trimmedName).toLowerCase()
    ) {
      return clipCompactText(redactSecrets(trimmedName), 64, "…");
    }
  }
  return "";
}

function normalToolGist(event: LocalAgentToolEvent): string {
  return withholdIfSecretLike(normalToolGistRaw(event));
}

/** >500ms 才显示，避免每行都挂 `(0s)` 噪音；<1s 用 ms，其余一位小数 s。 */
function formatNormalToolDuration(elapsedMs: unknown, includeThreshold = false): string {
  if (typeof elapsedMs !== "number" || !Number.isFinite(elapsedMs) || elapsedMs < 500 || (elapsedMs === 500 && !includeThreshold)) return "";
  if (elapsedMs < 1000) return `${Math.round(elapsedMs)}ms`;
  return `${(elapsedMs / 1000).toFixed(1)}s`;
}

/**
 * Ordinary-user projection of a tool event.
 *
 * Raw arguments and result bodies stay out of normal mode. Runtime-produced
 * details for the three activity-heavy tools are shown compactly: Read gets
 * its path and line range, Run gets its clipped command, and Fetch gets its
 * clipped URL. Other tools retain their derived basename/head gist.
 */
// Only runtime-owned, typed result metadata may describe an outcome. Never infer
// business success or result counts from arbitrary command stdout.
function normalResultSummary(event: LocalAgentToolEvent): string {
  const m = event.metadata ?? {};
  const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
  if (event.toolName === "readFile" && count(m.startLine) && count(m.endLine)) {
    const lines = Math.max(0, m.endLine - m.startLine + 1);
    return m.truncated
      ? `${t("toolStatLines", String(lines))} · ${t("toolStatTruncated")}`
      : t("toolStatLines", String(lines));
  }
  if (event.toolName === "writeFile" && count(m.bytes)) {
    return `(${formatPasteByteSize(m.bytes)})`;
  }
  if (event.toolName === "editFile" && count(m.replacements)) {
    return m.replacements > 1 ? t("toolStatEdits", String(m.replacements)) : "";
  }
  if (event.toolName === "searchText" && count(m.matchCount)) {
    return m.truncated
      ? `${t("toolStatMatches", String(m.matchCount))} · ${t("toolStatTruncated")}`
      : t("toolStatMatches", String(m.matchCount));
  }
  return "";
}

// Reserve the status first, then fit every other field, including the label.
function fitNormalLine(head: string, tail: string, budget: number): string {
  const status = budget === 1 ? tail.trimStart().slice(0, 1) : truncateByDisplayWidth(tail.trimStart(), budget);
  const room = Math.max(0, budget - displayWidth(status) - 2);
  return room ? `${truncateByDisplayWidth(head, room)}  ${status}` : status;
}

function formatNormalToolLine(
  event: LocalAgentToolEvent,
  pending: { toolName: string; argumentsPreview?: string } | undefined,
  colorEnabled: boolean,
  opts?: { tuiTrees?: boolean; visibleRunIds?: () => ReadonlySet<string> },
  omitSuccessGlyph?: (toolName: string) => boolean,
) {
  if (event.type === "tool-call") return "";
  const toolName = event.toolName || pending?.toolName || "tool";

  // Interactive / product blocks keep their full rendering in normal mode:
  // an ask_user menu is the headless reply surface, and run cards
  // are product status — none of them are shell plumbing (cwd/echo/pipeline).
  if (event.type === "tool-result" && (event.toolName === "ask_user" || event.metadata?.uiAskChoice)) {
    const block = formatUiAskChoiceBlock(event, colorEnabled);
    if (block) return block;
  }
  if (
    event.type === "tool-result" &&
    (toolName === "listAgents" || toolName === "startAgentRun" || toolName === "controlAgentRun")
  ) {
    // Safe projection: normal mode keeps status/outcome/counts but never the
    // raw errorMessage/logLines of a failed run — those belong to pro/verbose.
    return formatOrchestrationCardBlock(event, toolName, colorEnabled, {
      safe: true,
      visibleRunIds: opts?.visibleRunIds,
    });
  }
  if (event.type === "tool-result" && toolName === "loadSkill") {
    return formatLoadSkillBlock({ ...event, argumentsPreview: event.argumentsPreview || pending?.argumentsPreview }, colorEnabled, { safe: true }) ?? "";
  }
  if (event.type === "tool-result" && toolName === "show_interaction") {
    return formatShowInteractionBlock(event, colorEnabled);
  }

  const verb = toolDisplayVerb(toolName);
  const cols =
    typeof process !== "undefined" && typeof process.stdout?.columns === "number" && process.stdout.columns > 0
      ? process.stdout.columns
      : 80;
  const totalBudget = Math.max(1, resolveHistoryLayoutGeometry(cols).contentWidth - displayWidth("◈ "));

  const buildUnifiedLine = (params: {
    kind: "ok" | "error" | "action";
    verbText: string;
    target?: string;
    stats?: string;
    meta?: string;
    reason?: string;
  }): string => {
    const plainDot = params.kind === "ok" ? "●" : params.kind === "error" ? "✗" : "!";
    const styledDot = formatStatusDot(params.kind, colorEnabled);
    const verbPlain = params.verbText;
    const verbStyled = colorEnabled ? `\x1b[1m${verbPlain}\x1b[0m` : verbPlain;

    const statsPlain = params.stats ? ` ${params.stats}` : "";
    const metaPlain = params.meta
      ? params.meta.startsWith("(") ? ` ${params.meta}` : ` · ${params.meta}`
      : "";
    const reasonPlain = params.reason ? ` · ${params.reason}` : "";
    const suffixPlain = `${statsPlain}${metaPlain}${reasonPlain}`;

    const headPrefixPlain = `${plainDot} ${verbPlain}`;
    let fittedTarget = params.target ?? "";
    if (fittedTarget) {
      const maxTargetWidth = Math.max(
        0,
        totalBudget - displayWidth(headPrefixPlain) - 1 - displayWidth(suffixPlain),
      );
      if (displayWidth(fittedTarget) > maxTargetWidth) {
        const imageCount = Array.isArray(event.metadata?.paths)
          ? event.metadata.paths.filter((path) => typeof path === "string" && path.trim()).length : 0;
        const pathTarget =
          toolName === "readFile" ||
          ((toolName === "read_image" || toolName === "readImage") && imageCount <= 1);
        fittedTarget = pathTarget
          ? clipReadPath(fittedTarget, maxTargetWidth)
          : truncateByDisplayWidth(fittedTarget, maxTargetWidth);
      }
    }

    let rendered = `${styledDot} ${verbStyled}`;
    if (fittedTarget) {
      rendered += ` ${colorEnabled ? themeText(fittedTarget, "muted", true) : fittedTarget}`;
    }
    if (params.stats) {
      rendered += ` ${styleInlineDiffStats(params.stats, colorEnabled)}`;
    }
    if (params.meta) {
      const metaWithSep = params.meta.startsWith("(") ? ` ${params.meta}` : ` · ${params.meta}`;
      rendered += colorEnabled ? themeText(metaWithSep, "chrome", true) : metaWithSep;
    }
    if (params.reason) {
      const reasonToken = params.kind === "action" ? "warning" : "danger";
      rendered += colorEnabled
        ? `${themeText(" · ", "chrome", true)}${themeText(params.reason, reasonToken, true)}`
        : ` · ${params.reason}`;
    }
    if (totalBudget <= 1) return `${styledDot}\n`;
    return `${fitAnsiLine(rendered.replace(/\r?\n/g, " "), totalBudget)}\n`;
  };

  if (readActionGate(event.metadata?.actionGate) || event.metadata?.permissionRequest) {
    const gist = opts?.tuiTrees ? normalToolGist(event) : "";
    return buildUnifiedLine({
      kind: "action",
      verbText: verb,
      target: gist,
      reason: t("toolNeedsAction"),
    });
  }
  if (event.type === "tool-error" || event.metadata?.timedOut || isFailedToolResult(event)) {
    const reason = event.metadata?.timedOut
      ? t("toolTimedOut")
      : (toolFailureReason(event) || t("toolFailed"));
    const gist = (opts?.tuiTrees ? normalToolGist(event) : "") || recoverPathGistFromArgumentsPreview(event.argumentsPreview || pending?.argumentsPreview);
    return buildUnifiedLine({
      kind: "error",
      verbText: verb,
      target: gist,
      reason,
    });
  }
  const resultSummary = normalResultSummary(event);
  const operand = normalToolGist(event);
  const hint = editFileResultHint(event);
  const durationInline = formatNormalToolDuration(event.elapsedMs);
  const metaParts = [resultSummary, durationInline].filter(Boolean);
  const meta = metaParts.join(" · ");
  const canOmitLabel = Boolean(operand || hint?.inline || meta);
  const successVerb = canOmitLabel && omitSuccessGlyph?.(toolName) ? " ".repeat(displayWidth(verb)) : verb;

  const mainLine = buildUnifiedLine({
    kind: "ok",
    verbText: successVerb,
    target: operand,
    stats: hint?.inline || undefined,
    meta: meta || undefined,
  });
  if (hint?.detail?.length) {
    const filePath = typeof event.metadata?.path === "string" ? event.metadata.path : undefined;
    return `${mainLine}${formatEditDetailBlock(hint.detail, colorEnabled, filePath)}`;
  }
  return mainLine;
}

/**
 * 失败原因首行（normal 模式同 pro 一样显示，2026-09-01 owner 定调：失败时
 * 用户要知道具体的，而不是「工具失败」一吞了之）。清洗 ANSI/OSC、取首行、
 * clip 96，异常细节只保留可读首行，堆栈与多行诊断不上屏。
 */
function toolFailureReason(event: LocalAgentToolEvent): string {
  const metadata = (event.metadata ?? {}) as Record<string, unknown>;
  const rawError = metadata.error ?? metadata.errorMessage;
  const raw =
    (typeof rawError === "string" && rawError.trim()) ||
    event.message?.trim() ||
    (typeof event.content === "string" && event.content.trim()) ||
    event.summary?.trim() ||
    "";
  const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  // execShell content is structured as `stdout:` / `stderr:` sections. Prefer
  // the first actual stderr line, then stdout, then the first non-label line;
  // progress output must not hide the actionable stderr reason.
  const sectionLines = (section: "stderr" | "stdout") => {
    const start = lines.findIndex((line) => new RegExp(`^${section}\\s*:$`, "i").test(line));
    if (start < 0) return [];
    const end = lines.findIndex((line, index) => index > start && /^(stdout|stderr|exitCode)\s*:/i.test(line));
    return lines.slice(start + 1, end < 0 ? lines.length : end);
  };
  const reasonLine = sectionLines("stderr")[0] ?? sectionLines("stdout")[0] ??
    lines.find((line) => !/^(stdout|stderr|exitCode)\s*:/i.test(line)) ?? lines[0] ?? "";
  return reasonLine ? clip(redactSecrets(stripAnsi(reasonLine)), 96) : "";
}

/** Select a short human-readable identity from a result or its reference. */
function resolveLoadSkillName(event: LocalAgentToolEvent): string {
  const content = typeof event.content === "string" ? event.content : "";
  let result: Record<string, unknown> | undefined;
  try {
    const value: unknown = JSON.parse(content);
    if (value && typeof value === "object" && !Array.isArray(value)) result = value as Record<string, unknown>;
  } catch { /* Local executors return plain text. */ }
  const preview = event.argumentsPreview?.trim() ?? "";
  let args: Record<string, unknown> = {};
  if (preview.startsWith("{")) {
    try {
      const value: unknown = JSON.parse(preview);
      if (value && typeof value === "object" && !Array.isArray(value)) args = value as Record<string, unknown>;
    } catch { /* A truncated preview is not a reliable reference. */ }
  } else if (/^(?:name|source|slug|dbKey|projectBinding|relativePath)=/.test(preview)) {
    for (const match of preview.matchAll(/(?:^|\s)(name|source|slug|dbKey|projectBinding|relativePath)=([^\s]+)/g)) args[match[1]] = match[2];
  } else if (preview) {
    args.name = preview;
  }
  const textName = content.match(/^Skill "([^"\n]+)" loaded inline\./)?.[1];
  const name = result?.name ?? textName ?? event.metadata?.name ?? args.name;
  const source = result?.source ?? event.metadata?.source ?? args.source;
  const slug = result?.slug ?? event.metadata?.slug ?? args.slug;
  const dbKey = result?.dbKey ?? event.metadata?.dbKey ?? args.dbKey;
  const relativePath = result?.relativePath ?? event.metadata?.relativePath ?? args.relativePath;
  const shortReference = (value: unknown): string | undefined => {
    if (typeof value !== "string" || !value.trim()) return undefined;
    const normalized = value.trim().replace(/\\/g, "/");
    const parts = normalized.split("/").filter(Boolean);
    return parts.at(-1) === "SKILL.md" && parts.length > 1 ? parts.at(-2) : parts.at(-1);
  };
  const candidate = shortReference(name) ?? shortReference(slug) ?? shortReference(dbKey) ?? shortReference(relativePath) ?? shortReference(source) ?? t("unnamedSkillReference");
  return clip(redactSecrets(cleanUserText(candidate)), 80);
}

/**
 * loadSkill: render Kimi-style "● Used Skill (<name>)" with the inline
 * follow-instructions line indented below it. not-found is a plain
 * tool-result (executors return text, never throw), so detect it here — same
 * minimal-prefix contract the web/RN renderers use — and render a failure
 * line instead of the success bullet. Shared by compact/pro and normal: the
 * loaded skill name is product feedback, not shell plumbing.
 *
 * Safe projection (normal mode): the raw failure first line (paths, exception
 * detail) stays in pro/compact; normal mode shows the localized failure only.
 */
function formatLoadSkillBlock(
  event: LocalAgentToolEvent,
  colorEnabled: boolean,
  opts?: { safe?: boolean }
): string | null {
  if (event.type !== "tool-result" || event.toolName !== "loadSkill") return null;
  const skillName = resolveLoadSkillName(event);
  const content = typeof event.content === "string" ? event.content : "";
  let result: Record<string, unknown> | undefined;
  try {
    const value: unknown = JSON.parse(content);
    if (value && typeof value === "object" && !Array.isArray(value)) result = value as Record<string, unknown>;
  } catch { /* Local executors return plain text. */ }
  const failed =
    /^Skill\s+"[^"]*"\s+not found/i.test(content) ||
    /^Skill reference rejected:/i.test(content) ||
    event.metadata?.resolved === false || Boolean(event.metadata?.failed) ||
    result?.success === false || isFailedToolResult(event);
  const verb = toolDisplayVerb("loadSkill");
  if (failed) {
    const message = opts?.safe === true
      ? t("toolFailed")
      : clip(content.split("\n")[0] || t("toolFailed"), 96);
    if (!colorEnabled) return `✗ ${verb} ${skillName} · ${message}\n`;
    return `${formatStatusDot("error", true)} \x1b[1m${verb}\x1b[0m ${themeText(skillName, "muted", true)}${themeText(" · ", "chrome", true)}${themeText(message, "danger", true)}\n`;
  }
  if (!colorEnabled) {
    return `● ${verb} ${skillName}\n`;
  }
  const dot = formatStatusDot("ok", true);
  const verbPart = `\x1b[1m${verb}\x1b[0m`;
  const namePart = themeText(skillName, "muted", true);
  return `${dot} ${verbPart} ${namePart}\n`;
}

export const TUI_TREE_MARKER = "\u0001TUI_TREE\n";
export const TUI_TREE_END = "\u0002";
export const TUI_TREE_TOOLS = {
  Run: ["execShell", "runCommand", "launchProcess", "manageProcess"],
  Read: ["readFile", "read_image", "readImage"],
  Search: ["exa_search", "globFiles", "searchFiles", "codeSearch"],
  Fetch: ["fetchWebpage"],
} as const;
export type TuiTreeKind = keyof typeof TUI_TREE_TOOLS;
export type TuiTreePayload = {
  kind: TuiTreeKind;
  summary: string;
  expandedSummary?: string;
  fallback: string;
  previousRow?: string;
  appendOnly?: boolean;
  details?: string;
  lines?: string[];
  previousLines?: string[];
  finalizedSummary?: string;
};

const RUN_WINDOW_SIZE = 3;

export type ToolEventFormatter = ((event: LocalAgentToolEvent) => string) & {
  flush?: () => string;
  reset?: () => void;
  consume?: (event: LocalAgentToolEvent) => void;
};

function shouldEmitExpandedCommand(command: string, line: string): boolean {
  const safe = safeApprovalMultilineText(command).trim();
  if (!safe) return false;
  if (safe.includes("\n")) return true;
  // Always expand when the parent header displayed a human summary instead of raw shell.
  if (summarizeShellCommand(command) !== null) return true;
  // Otherwise the header showed commandFullGist; emit only if truncated or withheld.
  const plainLine = stripAnsi(line).trim();
  return !plainLine.includes(safe);
}

function formatExpandedCommandLines(command: string, colorEnabled: boolean): string {
  const safe = safeApprovalMultilineText(command);
  if (!safe) return "";
  const rail = colorEnabled ? `  ${themeText("│", "chrome", true)} ` : "  │ ";
  return (
    safe
      .split("\n")
      .map((cmdLine) => `${rail}${colorEnabled ? themeText(cmdLine, "chrome", true) : cmdLine}`)
      .join("\n") + "\n"
  );
}

function formatConciseExpandedRunHeader(event: LocalAgentToolEvent, colorEnabled: boolean): string {
  const verb = toolDisplayVerb(event.toolName || "execShell");
  const isAction = Boolean(readActionGate(event.metadata?.actionGate) || event.metadata?.permissionRequest);
  const isError =
    !isAction &&
    (event.type === "tool-error" || Boolean(event.metadata?.timedOut) || isFailedToolResult(event));
  const kind: "ok" | "error" | "action" = isAction ? "action" : isError ? "error" : "ok";
  const reason = isAction
    ? t("toolNeedsAction")
    : isError
      ? (event.metadata?.timedOut ? t("toolTimedOut") : (toolFailureReason(event) || t("toolFailed")))
      : "";
  const duration = kind === "ok" ? formatNormalToolDuration(event.elapsedMs) : "";
  if (!colorEnabled) {
    const dot = kind === "ok" ? "●" : kind === "error" ? "✗" : "!";
    const suffix = reason ? ` · ${reason}` : duration ? ` · ${duration}` : "";
    return `${dot} ${verb}${suffix}\n`;
  }
  const dot = formatStatusDot(kind, true);
  const verbPart = `\x1b[1m${verb}\x1b[0m`;
  if (reason) {
    const token = kind === "action" ? "warning" : "danger";
    return `${dot} ${verbPart}${themeText(" · ", "chrome", true)}${themeText(reason, token, true)}\n`;
  }
  if (duration) {
    return `${dot} ${verbPart}${themeText(` · ${duration}`, "chrome", true)}\n`;
  }
  return `${dot} ${verbPart}\n`;
}

function toolDetails(event: LocalAgentToolEvent, line: string, colorEnabled: boolean): string {
  const command = event.metadata?.command ?? event.metadata?.cmd;
  if (
    isRunToolName(event.toolName) &&
    typeof command === "string" &&
    shouldEmitExpandedCommand(command, line)
  ) {
    const header =
      summarizeShellCommand(command) !== null
        ? toolRowDetailLine(line)
        : formatConciseExpandedRunHeader(event, colorEnabled);
    return `${header}${formatExpandedCommandLines(command, colorEnabled)}`;
  }
  return toolRowDetailLine(line);
}

/**
 * 详情视图（`/tools`、展开层）把紧凑行首的图标换回可读族名：
 * `▸ 📄 · a.ts  ✓` → `▸ Read · a.ts  ✓`（zh: `▸ 读取 · a.ts  ✓`）。
 * 默认视图压缩成图标，详情必须仍然读得懂——压缩不删能力。
 *
 * 只转换规则表里已知的图标：历史 transcript 里仍是本地化工具名
 * （`▸ 读取 · a.ts`、`▸ Read · a.ts`）或其他自由文本时原样返回，
 * 因此本函数幂等，可以被重复调用。
 */
export function toolRowDetailLine(line: string): string {
  // A blank icon slot (2+ spaces after `● ` or `▸ `) is not a family label, even if the gist is.
  if (/^(?:\u001b\[[0-9;]*m)*[●▸]  /.test(line)) return line;
  const match = /^(?:\u001b\[[0-9;]*m)*([●▸]) (?:\u001b\[[0-9;]*m)*(\S+)/.exec(line);
  if (!match) return line;
  const glyph = match[2] ?? "";
  const family = toolFamilyOfIcon(glyph);
  if (!family) return line;
  if (glyph === family.en || glyph === family.zh) return line;
  const familyName = toolFamilyLabel(glyph);
  const glyphIndex = match[0].length - glyph.length;
  return `${line.slice(0, glyphIndex)}${familyName}${line.slice(match[0].length)}`;
}

export function createToolEventFormatter(
  colorEnabled = resolveCliColorEnabled(),
  opts: { tuiTrees?: boolean; visibleRunIds?: () => ReadonlySet<string> } = {},
): ToolEventFormatter {
  const pending = new Map<string, { toolName: string; argumentsPreview?: string }>();
  let scope = 0;
  let lastFamilyId: string | undefined;
  let tree: {
    counts: Record<TuiTreeKind, number>;
    items: string[];
    lastRow?: string;
    activity: ToolActivityProjection;
  } | null = null;
  let runGroup: { count: number; elapsedMs: number; recent: Array<{ gist: string; duration: string }>; rows: string[] } | undefined;
  const formatRunGroup = (event: LocalAgentToolEvent, line: string): string => {
    const group = (runGroup ??= { count: 0, elapsedMs: 0, recent: [], rows: [] });
    const elapsed = event.elapsedMs;
    group.count++;
    if (typeof elapsed === "number" && Number.isFinite(elapsed) && elapsed > 0) group.elapsedMs += elapsed;

    // safeAskText also applies redactSecrets and the secret-like-string guard.
    const gist = safeAskText(normalToolGist(event)) || toolLabel(event.toolName);
    group.recent.push({ gist, duration: formatNormalToolDuration(elapsed) });
    if (group.recent.length > RUN_WINDOW_SIZE) group.recent.shift();

    const payload: TuiTreePayload = { kind: "Run", summary: "", fallback: line, details: toolDetails(event, line, colorEnabled) };
    if (group.count <= RUN_WINDOW_SIZE) {
      group.rows.push(line.replace(/\n$/, ""));
      payload.appendOnly = true;
    } else {
      const budget = Math.max(1, resolveHistoryLayoutGeometry(process.stdout.columns).contentWidth - displayWidth("◈ "));
      const fit = (text: string) => themeText(truncateByDisplayWidth(text, budget), "muted", colorEnabled);
      const fitHeader = (verbText: string, restText: string) => {
        const plain = `● ${verbText} ${restText}`;
        if (!colorEnabled) return truncateByDisplayWidth(plain, budget);
        const dot = formatStatusDot("ok", true);
        const restBudget = Math.max(0, budget - displayWidth(`● ${verbText} `));
        return `${dot} \x1b[1m${verbText}\x1b[0m ${themeText(truncateByDisplayWidth(restText, restBudget), "muted", true)}`;
      };
      const total = formatNormalToolDuration(group.elapsedMs, true);
      const timing = total ? t("runGroupTiming", total) : "";
      const count = String(group.count);
      const runVerb = toolDisplayVerb("execShell");
      payload.previousLines = group.rows;
      payload.lines = [
        fitHeader(runVerb, t("runGroupHeader", count, timing)),
        fit(`  … ${t("runGroupCollapsed", String(group.count - RUN_WINDOW_SIZE))}`),
        ...group.recent.map(({ gist, duration }) => {
          const leafPrefix = "  ● ";
          const leafTail = duration ? ` · ${duration}` : "";
          const gistBudget = Math.max(0, budget - displayWidth(leafPrefix + leafTail));
          return fit(`${leafPrefix}${truncateByDisplayWidth(gist, gistBudget)}${leafTail}`);
        }),
      ];
      const finalRest = t("runGroupFinal", count, timing);
      const expandedRest = finalRest
        .replace(t("toolDetailsExpandHint"), t("toolDetailsCollapseHint"))
        .replace("（Ctrl+O 展开）", "（Ctrl+O 收起）");
      payload.finalizedSummary = fitHeader(runVerb, finalRest);
      payload.expandedSummary = fitHeader(runVerb, expandedRest);
      group.rows = payload.lines;
    }
    return `${TUI_TREE_MARKER}${JSON.stringify(payload)}${TUI_TREE_END}\n`;
  };
  const treeKind = (name: string): TuiTreeKind | null =>
    (Object.keys(TUI_TREE_TOOLS) as TuiTreeKind[]).find(kind =>
      (TUI_TREE_TOOLS[kind] as readonly string[]).includes(name)) ?? null;
  const treeLine = (
    kind: TuiTreeKind,
    counts: Record<TuiTreeKind, number>,
    items: string[],
    fallback: string,
    details: string,
  ) => {
    const activeKinds = (Object.keys(counts) as TuiTreeKind[]).filter((k) => counts[k] > 0);
    const isMixed = activeKinds.length > 1;
    // Summary rows receive the assistant's "◈ " anchor (measured display width).
    const columns = resolveHistoryLayoutGeometry(process.stdout.columns).contentWidth - displayWidth("◈ ");
    const budget = Math.max(1, columns);
    const expandHint = t("toolDetailsExpandHint");
    const collapseHint = t("toolDetailsCollapseHint");
    const hintSuffix = ` ${expandHint}`;
    const collapseSuffix = ` ${collapseHint}`;
    const hintReserve = displayWidth(hintSuffix);
    const showHint = budget >= hintReserve + 24;
    let summaryBase: string;
    let payloadKind: TuiTreeKind = kind;
    if (isMixed) {
      const parts = [
        counts.Read > 0 ? t("explorePartRead", String(counts.Read)) : "",
        counts.Search > 0 ? t("explorePartSearch", String(counts.Search)) : "",
        counts.Run > 0 ? t("explorePartRun", String(counts.Run)) : "",
        counts.Fetch > 0 ? t("explorePartFetch", String(counts.Fetch)) : "",
      ].filter(Boolean).join(", ");
      const baseBudget = Math.max(1, budget - 2 - (showHint ? hintReserve : 0));
      summaryBase = truncateByDisplayWidth(t("exploreSummary", String(items.length), parts), baseBudget);
      payloadKind = "Read";
    } else {
      const singleKind = activeKinds[0] ?? kind;
      payloadKind = singleKind;
      const verb = singleKind === "Run" ? toolDisplayVerb("execShell") : singleKind === "Read" ? toolDisplayVerb("readFile") : singleKind === "Fetch" ? toolDisplayVerb("fetchWebpage") : toolDisplayVerb("exa_search");
      const header = `${verb} (${items.length}) `;
      const effectiveBudget = showHint ? budget - hintReserve : budget;
      let shown = 1;
      for (let count = 2; count <= items.length; count++) {
        const suffix = count < items.length ? ", …" : "";
        if (displayWidth(`● ${header}${items.slice(0, count).join(", ")}${suffix}`) > effectiveBudget) break;
        shown = count;
      }
      summaryBase = truncateByDisplayWidth(`${header}${items.slice(0, shown).join(", ")}${shown < items.length ? ", …" : ""}`, Math.max(1, effectiveBudget - 2));
    }
    const summary = showHint ? `${summaryBase}${hintSuffix}` : summaryBase;
    const expandedSummary = showHint ? `${summaryBase}${collapseSuffix}` : summaryBase;
    const payload: TuiTreePayload = {
      kind: payloadKind,
      summary,
      expandedSummary,
      fallback,
      details,
      previousRow: tree?.lastRow,
    };
    if (tree) tree.lastRow = `● ${summary}`;
    return `${TUI_TREE_MARKER}${JSON.stringify(payload)}${TUI_TREE_END}\n`;
  };

  const formatTreeEvent = (event: LocalAgentToolEvent, call: { toolName: string; argumentsPreview?: string } | undefined): string | null => {
    if (event.type === "tool-error") {
      tree = null;
      runGroup = undefined;
    }
    if (!opts.tuiTrees || event.type !== "tool-result") return null;
    if (isFailedToolResult(event) || event.metadata?.failed || event.metadata?.timedOut || readActionGate(event.metadata?.actionGate) || event.metadata?.permissionRequest) {
      tree = null;
      runGroup = undefined;
      return null;
    }
    const name = event.toolName || call?.toolName || "tool";
    // Internal tool-discovery calls (toolquery / toolSearch) have no user-visible operand:
    // keep them hidden in collapsed view without breaking active tree folding, while
    // preserving their detail line so Ctrl+O reveals them.
    if (name === "toolquery" || name === "toolSearch") {
      const detailLine = formatNormalToolLine(event, call, colorEnabled, opts);
      return `${TUI_TREE_MARKER}${JSON.stringify({ kind: "Read", summary: "", fallback: "", details: toolDetails(event, detailLine, colorEnabled), appendOnly: true } satisfies TuiTreePayload)}${TUI_TREE_END}\n`;
    }
    const kind = treeKind(name);
    if (!kind) { tree = null; runGroup = undefined; return null; }
    const activity = projectToolActivity({
      key: event.toolCallId, toolName: name, args: event.metadata,
      state: "success", attention: [], mode: "ordinary",
      // Formatter lifecycle/reset is the real assistant-output boundary;
      // consecutive read-only exploration folds across rounds until a
      // non-readonly tool, error/gate, or assistant prose interrupts it.
      scopeKey: `assistant:${scope}`,
      batchKey: `explore:${scope}`,
      evidenceKey: event.toolCallId,
    });
    const isReadOnlyExploration =
      kind === "Read" ||
      kind === "Search" ||
      kind === "Fetch" ||
      (kind === "Run" && activity.readOnly === true);
    if (!isReadOnlyExploration) {
      tree = null;
      if (event.metadata?.actionGate) {
        runGroup = undefined;
        return null;
      }
      const runEvent = name === event.toolName ? event : { ...event, toolName: name };
      return formatRunGroup(runEvent, formatNormalToolLine(runEvent, call, colorEnabled, opts));
    }
    runGroup = undefined;
    let item = "";
    const m = event.metadata ?? {};
    if (kind === "Run") {
      item = activity.summary
        ?? (activity.confidence === "raw-fallback"
          ? clipCompactText(redactSecrets(activity.object ?? ""), 56, "…")
          : [activity.action, activity.object].filter(Boolean).join(" "));
    }
    if (kind === "Read") {
      if (name === "read_image" || name === "readImage") {
        item = formatReadImageSummary(m) || toolIcon(name);
      } else {
        item = compactReadPath(typeof m.path === "string" ? m.path : typeof m.filePath === "string" ? m.filePath : "file", m);
      }
    }
    if (kind === "Search") item = formatSearchItemQuery(typeof m.query === "string" ? m.query : typeof m.pattern === "string" ? m.pattern : "search", typeof m.path === "string" ? m.path : undefined);
    if (kind === "Fetch") item = formatFetchItemUrl(typeof m.url === "string" ? m.url : "webpage");
    // 折叠树叶子与单行 normal 共用 secret 出口护栏：URL/query/command 叶子
    // 携带密钥形态串时退回纯工具 label，不让 token 上屏（第二个及后续结果
    // 只走 treeLine，不经过 normalToolGist，必须在这里再包一次）。
    item = safeAskText(withholdIfSecretLike(item)) || toolLabel(name);
    if (!tree || !canCoalesceToolActivities(tree.activity, activity)) {
      tree = { counts: { Run: 0, Read: 0, Search: 0, Fetch: 0 }, items: [], activity };
    }
    tree.counts[kind] += 1;
    tree.items.push(item);
    // Keep the first call visible immediately; the second result replaces this
    // tail row with the complete tree in the TUI history.
    if (tree.items.length < 2) {
      const line = formatNormalToolLine(event, call, colorEnabled, opts);
      tree.lastRow = stripAnsi(line).trimEnd();
      // Every tool call keeps its own row: transcript folding was removed
      // because deciding "same action" from rendered text let a body line that
      // merely quotes tool output swallow a real call. Do not reintroduce
      // folding here or in tuiHistory without an identity that comes from the
      // call itself, not from the text.
      return `${TUI_TREE_MARKER}${JSON.stringify({ kind, summary: stripAnsi(line).trimEnd().replace(/^[●▸] /, ""), fallback: line, details: toolDetails(event, line, colorEnabled), appendOnly: true } satisfies TuiTreePayload)}${TUI_TREE_END}\n`;
    }
    const line = formatNormalToolLine(event, call, colorEnabled, opts);
    return treeLine(kind, tree.counts, tree.items, line, toolDetails(event, line, colorEnabled));
  };
  const format = ((event: LocalAgentToolEvent): string => {
    if (event.type === "tool-call") {
      if (!isRunToolName(event.toolName)) runGroup = undefined;
      pending.set(event.toolCallId, {
        toolName: event.toolName,
        argumentsPreview: event.argumentsPreview,
      });
      return "";
    }
    const call = pending.get(event.toolCallId);
    pending.delete(event.toolCallId);
    const previousFamilyId = lastFamilyId;
    lastFamilyId = undefined;
    const treeOutput = formatTreeEvent(event, call);
    if (treeOutput !== null) return treeOutput;
    // Tree payloads (including fallback/details) stay byte-for-byte unchanged.
    // Only a standalone successful row can extend the event-family streak.
    const line = formatNormalToolLine(event, call, colorEnabled, opts, opts.tuiTrees ? undefined : (name) => {
      lastFamilyId = toolFamilyOf(name).id;
      return previousFamilyId === lastFamilyId;
    });
    if (opts.tuiTrees && line && isRunToolName(event.toolName)) {
      return `${TUI_TREE_MARKER}${JSON.stringify({ kind: "Run", summary: "", fallback: line, details: toolDetails(event, line, colorEnabled), appendOnly: true } satisfies TuiTreePayload)}${TUI_TREE_END}\n`;
    }
    return line;
  }) as ToolEventFormatter;
  format.reset = () => { tree = null; runGroup = undefined; lastFamilyId = undefined; scope++; };
  format.consume = (event: LocalAgentToolEvent) => {
    runGroup = undefined;
    if (event.type === "tool-call") {
      pending.set(event.toolCallId, {
        toolName: event.toolName,
        argumentsPreview: event.argumentsPreview,
      });
      return;
    }
    pending.delete(event.toolCallId);
    tree = null;
    lastFamilyId = undefined;
  };
  return format;
}

export function createSseToolEventAdapter(
  onEvent?: (event: LocalAgentToolEvent) => void
) {
  let round = 0;
  let callIndex = 0;
  let pendingCalls: Array<{ toolCallId: string; toolName: string }> = [];

  const emit = (event: LocalAgentToolEvent): LocalAgentToolEvent => {
    onEvent?.(event);
    return event;
  };

  return {
    onToolStart(
      payload:
        | { calls?: Array<string | { toolCallId: string; toolName: string }> }
        | Array<string | { toolCallId: string; toolName: string }>,
    ): LocalAgentToolEvent[] {
      const calls = Array.isArray(payload) ? payload : payload?.calls ?? [];
      pendingCalls = [];
      const events: LocalAgentToolEvent[] = [];
      for (const call of calls) {
        callIndex++;
        const toolCallId =
          typeof call === "string" && call.trim()
            ? `sse-call-${callIndex}`
            : typeof call === "object" && call.toolCallId
              ? call.toolCallId
              : `sse-call-${callIndex}`;
        const toolName =
          typeof call === "string" ? call || "tool" : call?.toolName || "tool";
        pendingCalls.push({ toolCallId, toolName });
        const event: LocalAgentToolEvent = {
          type: "tool-call",
          toolCallId,
          toolName,
          round,
        };
        events.push(emit(event));
      }
      return events;
    },

    onToolResult(payload: {
      toolCallId?: string;
      toolName?: string;
      content?: string;
      metadata?: Record<string, any>;
    }): LocalAgentToolEvent {
      const pending = payload.toolCallId
        ? pendingCalls.find((p) => p.toolCallId === payload.toolCallId)
        : pendingCalls.shift();

      if (pending && payload.toolCallId) {
        pendingCalls = pendingCalls.filter((p) => p.toolCallId !== payload.toolCallId);
      }

      const toolCallId = payload.toolCallId || pending?.toolCallId || `sse-call-${callIndex}`;
      const toolName = payload.toolName || pending?.toolName || "tool";
      const rawContent = typeof payload.content === "string" ? payload.content : "";
      const summary = rawContent ? clipCompactText(rawContent, 120, "…") : undefined;

      const event: LocalAgentToolEvent = {
        type: "tool-result",
        toolCallId,
        toolName,
        // The full payload, not just the clipped summary. Consumers that parse
        // structured results — the agent-run snapshot parser feeding the dock
        // panel, the orchestration card renderer, ask_user — all read
        // `content`; dropping it here made every one of them silently inert on
        // the HTTP/SSE path while working on the local path.
        ...(rawContent ? { content: rawContent } : {}),
        summary,
        metadata: payload.metadata,
        round,
      };
      return emit(event);
    },

    onToolEnd() {
      round++;
      pendingCalls = [];
    },
  };
}
