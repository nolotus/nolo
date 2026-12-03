/**
 * Pure presentation mapping for ordinary grouped Web tool calls (Phase 1).
 *
 * No React / StyleX in this file: every message → display-model conversion is
 * a pure function so the mapping stays unit-testable and reusable by future
 * phases. `ToolCallRow` (web group body) consumes `ToolCallPresentation`.
 *
 * Contract (user-goal shape):
 *   verb / context? / target? / status / durationMs? / meta? / mode / expandable
 * - verb: zh action verb (修改/命令/搜索/读取/查找文件/加载技能 …), never a raw API name.
 * - target: the operand (path/query/command/url/name); context: ONLY read from
 *   fields the renderers really consume (execShell cwd, readFile startLine/endLine)
 *   — never guessed, undefined when missing.
 * - durationMs: only when startedAt/finishedAt are both finite numbers with a
 *   positive span — no synthesized timing.
 * - meta.diff: only when real persisted added/removed numbers exist on the
 *   message (never recomputed from diff text).
 * - mode: row | interactive | handoff | artifact; ordinary tools are rows.
 *   ask_user / runStreamingAgent never enter ordinary groups (groupToolEntries
 *   keeps them single), but the model can still classify their modes.
 *
 * Non-goals: named activity phases keep their dedicated renderer in
 * ToolMessageGroup; this layer carries the ordinary continuous-tool presentation.
 */
import { isRecord } from "core/isRecord";
import { summarizeShellCommand } from "core/shellCommandGist";
import { redactSecrets } from "core/redactSecrets";
import { projectToolActivity, toolShellActionTranslationKey, type AttentionEvidence } from "core/toolActivityPresentation";
import { asOptionalFiniteNumber } from "core/optionalNumber";
import { asOptionalTrimmedString } from "core/optionalString";
import { asTrimmedString } from "core/trimmedString";
import { withholdIfSecretLike } from "../../../cli/tui/redactSecrets";
import {
  projectToolExecutionLocation,
  type ToolExecutionLocation,
} from "agent-runtime/ownerOriginExecution";
import { resolveToolExecutionSemantics } from "ai/tools/toolExecutionSemantics";
import {
  buildFallbackActivity,
  extractToolCallArgs,
  formatReadFileArgsLineRange,
  normalizeToolNameKey,
  normalizeToolActivity,
  resolveToolDisplayName,
  shortenActivityTitle,
} from "./toolDisplayName";
import {
  buildMcpToolTarget,
  isMcpPresentationToolName,
  resolveMcpToolVerb,
} from "./mcpToolPresentation";

/** I18n-aware translate with a hard fallback; mirrors createToolNameTranslator output. */
export type ToolCallTranslate = ((key: string, fallback: string) => string) & { locale?: string };

/**
 * Status union. pending/running/success/failed/cancelled are the contract;
 * `repairing` stays as a compat extension for legacy payload statuses.
 */
export type ToolCallStatus =
  | "unknown"
  | "pending"
  | "running"
  | "success"
  | "failed"
  | "cancelled"
  | "repairing";

/** Presentation mode. Ordinary grouped calls are rows; the other modes exist
 * so interactive/handoff/artifact tools classify correctly even though they
 * never render through ToolCallRow. */
export type ToolCallMode = "row" | "interactive" | "handoff" | "artifact";

/**
 * Quiet-detail tools (TUI parity): their bodies are long terminal output or
 * file contents, so the row stays a folded one-line summary by default —
 * even while running — and opens only on explicit user click. Failures still
 * surface via the standalone item's error auto-open.
 */
const QUIET_DETAIL_TOOL_KEYS = new Set([
  "execShell",
  "exec_shell",
  "shell",
  "readFile",
  "read_file",
  "readWorkspaceFile",
]);

/** True when the tool's detail body must stay folded until the user opens it. */
export function isQuietDetailTool(toolName: string | undefined): boolean {
  return QUIET_DETAIL_TOOL_KEYS.has(normalizeToolNameKey(toolName));
}

export interface ToolCallDiffMeta {
  added: number;
  removed: number;
}

export interface ToolCallMeta {
  /** Only present when real added/removed numbers are persisted on the message. */
  diff?: ToolCallDiffMeta;
}

/** Structural subset of a persisted tool message this layer reads. */
export interface ToolCallMessageInput {
  id?: string;
  dbKey?: string;
  tool_call_id?: string;
  toolCallId?: string;
  toolName?: string;
  isStreaming?: boolean;
  content?: string;
  metadata?: Record<string, unknown>;
  toolPayload?: Record<string, unknown>;
}

export interface ToolCallPresentation {
  /** Stable React key / DOM id fragment. */
  key: string;
  toolName: string;

  // ── User-goal contract fields ──
  /** zh action verb (读取/修改/命令/搜索/网页搜索/查找文件/加载技能 …). */
  verb: string;
  /** Reliable secondary context (cwd / line range). undefined unless a real field provides it. */
  context?: string;
  /** The operand: path / query / command / url / name. undefined when the tool has none. */
  target?: string;
  status: ToolCallStatus;
  attention?: readonly AttentionEvidence[];
  /** Real wall-clock span in ms; only when both timestamps are finite and positive. */
  durationMs?: number;
  /** Extra structured facts (diff added/removed) when the message really carries them. */
  meta?: ToolCallMeta;
  mode: ToolCallMode;
  /**
   * Server-projected actual tool execution location (F1), already passed through
   * `projectToolExecutionLocation`. `{status:"unknown"}` whenever the server did
   * not attach `metadata.executionLocation` (old server) or the field failed
   * allowlist validation — the renderer must show "未知"/unknown, never guess or
   * leave blank. Distinct from the dialog's *intended* runtimeBinding.target.
   */
  executionLocation: ToolExecutionLocation;
  /** Ordinary rows expand inline; card/handoff/interactive modes do not. */
  expandable: boolean;

  // ── Compat aliases (Phase 1 shape; derived from the contract fields) ──
  /** Human label: explicit activity title > i18n tool display name. */
  label: string;
  /** Alias of target (activity detail fallback). Empty string when none. */
  detail: string;
  /** Formatted duration text ("850ms" / "1.2s"); null without real timing. */
  duration: string | null;
  /** Failure reason echoed as a native tooltip on the failed status dot. */
  errorMessage?: string;
}

const VALID_PAYLOAD_STATUSES = new Set<string>([
  "running",
  "pending",
  "failed",
  "cancelled",
  "repairing",
  "success",
  "succeeded",
]);

/** zh action verbs per tool family (locale-independent defaults, like toolDisplayName). */
const TOOL_VERBS: Record<string, string> = {
  readFile: "读取",
  read_file: "读取",
  readWorkspaceFile: "读取",
  writeFile: "写入",
  write_file: "写入",
  writeWorkspaceFile: "写入",
  editFile: "修改",
  edit_file: "修改",
  replaceWorkspaceText: "修改",
  applyDiff: "修改",
  globFiles: "查找文件",
  glob_files: "查找文件",
  searchWorkspace: "查找文件",
  codeSearch: "搜索",
  code_search: "搜索",
  exa_search: "网页搜索",
  firecrawl_search: "网页搜索",
  fetchWebpage: "网页抓取",
  fetch_webpage: "网页抓取",
  firecrawl_scrape: "网页抓取",
  execShell: "命令",
  exec_shell: "命令",
  shell: "命令",
  loadSkill: "加载技能",
  listAgents: "列出助手",
  readAgent: "读取助手",
  startAgentRun: "启动子任务",
  controlAgentRun: "控制任务",
  createAgent: "创建助手",
  updateAgent: "更新助手",
  queryDialogsBySubjectRef: "检索对话",
  deleteDialogs: "删除对话",
  startPreview: "启动预览",
  getPreviewStatus: "预览状态",
  stopPreview: "停止预览",
  releasePreview: "释放预览",
  captureVisualState: "截图检查",
  appDeploy: "部署应用",
  // Not ordinary rows, but the model classifies them without leaking raw names.
  ask_user: "提问",
  runStreamingAgent: "转交",
};

/**
 * Collapse snake_case / legacy aliases onto canonical `toolVerbs.*` i18n keys
 * so the chat locale carries one entry per verb family (minimal keys).
 */
const TOOL_VERB_I18N_KEY_ALIASES: Record<string, string> = {
  read_file: "readFile",
  write_file: "writeFile",
  edit_file: "editFile",
  glob_files: "globFiles",
  code_search: "codeSearch",
  fetch_webpage: "fetchWebpage",
  exec_shell: "execShell",
  shell: "execShell",
};

/**
 * Localized action verb (P0.5): prefers `toolVerbs.<key>` from the chat
 * locale, falls back to the zh default from TOOL_VERBS. Unmapped tools keep
 * the resolveToolDisplayName chain — raw API names never leak, and an i18n
 * miss never swaps languages (key paths / empty strings keep the default).
 */
export function resolveToolCallVerb(
  toolName: string | undefined,
  normalized: string,
  translate?: ToolCallTranslate
): string {
  const fallback = resolveMcpToolVerb(normalized) ?? TOOL_VERBS[normalized];
  if (!fallback) {
    return resolveToolDisplayName(toolName || undefined, translate);
  }
  if (!translate) return fallback;
  const key = `toolVerbs.${TOOL_VERB_I18N_KEY_ALIASES[normalized] ?? normalized}`;
  const translated = asOptionalTrimmedString(translate(key, fallback));
  // Miss shapes: createToolNameTranslator returns the fallback; naive test
  // doubles return the key path or "". Both keep the zh default.
  if (!translated || translated === key) return fallback;
  return translated;
}

/** Tools that render dedicated cards instead of expandable rows. */
const ARTIFACT_MODE_TOOLS = new Set([
  "applyDiff",
  "prepareAgentDraft",
  "createAgent",
  "updateAgent",
  "geminiFlashImage",
  "openAIGptImage",
  "openAIGptImageGenerate",
  "openAIGptImageEdit",
  "chatgptWebImageGenerate",
  "appDeploy",
  "read_x_post",
  "createTable",
]);

const INTERACTIVE_MODE_TOOLS = new Set(["ask_user"]);
const HANDOFF_MODE_TOOLS = new Set(["runStreamingAgent"]);

function safeParseContent(content: unknown): unknown {
  if (typeof content !== "string") return content;
  try {
    return JSON.parse(content);
  } catch {
    return content;
  }
}

function readPayload(message: ToolCallMessageInput | undefined | null) {
  return isRecord(message?.toolPayload) ? message.toolPayload : undefined;
}

/** Error details from execution evidence, not from file contents. */
export function readToolCallErrorMessage(message: ToolCallMessageInput | undefined | null): string | undefined {
  const payload = readPayload(message);
  const errorText = (value: unknown): string | undefined =>
    asOptionalTrimmedString(value) ?? (isRecord(value)
      ? asOptionalTrimmedString(value.message) ?? asOptionalTrimmedString(value.error)
      : undefined);
  const trusted = errorText(payload?.error) ?? errorText(message?.metadata?.error);
  if (trusted) return redactSecrets(trusted);
  const name = normalizeToolNameKey(asTrimmedString(message?.toolName));
  if (["readFile", "read_file", "readWorkspaceFile"].includes(name)) return undefined;
  const content = safeParseContent(message?.content);
  const text = isRecord(content) ? errorText(content.error) : undefined;
  return text ? redactSecrets(text) : undefined;
}

/** Same failure signals ToolMessageGroup / ToolMessageContent already use. */
export function isToolCallFailed(message: ToolCallMessageInput | undefined | null): boolean {
  const payload = readPayload(message);
  if (payload?.status === "failed") return true;
  if (payload?.error) {
    if (typeof payload.error === "string") {
      if (asOptionalTrimmedString(payload.error)) return true;
    } else if (isRecord(payload.error)) {
      return true;
    }
  }
  if (isRecord(message?.metadata) && message.metadata.error) return true;
  const name = normalizeToolNameKey(asTrimmedString(message?.toolName));
  // readFile rawResult is file data (including legacy unwrapped JSON), not a
  // result envelope. Actual executor errors are carried by toolPayload.
  if (["readFile", "read_file", "readWorkspaceFile"].includes(name)) return false;
  const parsed = safeParseContent(message?.content);
  if (isRecord(parsed)) {
    if (parsed.ok === false) return true;
    if (asOptionalTrimmedString(parsed.error)) return true;
  }
  return false;
}

/**
 * Derive the row status without ever faking motion: settled payloads keep
 * their explicit status (including legacy repairing / cancelled), streaming
 * rows run, everything else is unknown. Spinning loaders remain an explicit
 * no-go (see StatusIcon contract).
 */
export function resolveToolCallStatus(
  message: ToolCallMessageInput | undefined | null
): ToolCallStatus {
  const rawStatus = asTrimmedString(readPayload(message)?.status);
  const isSuccessStatus = rawStatus === "success" || rawStatus === "succeeded";
  // Error evidence outranks a *claimed success* (P0.5): a settled payload can
  // claim success while payload/content carries a real error. Other explicit
  // statuses keep their own meaning — cancellation persists an
  // "aborted"-style error string that must not repaint the row as failed.
  if (isSuccessStatus && isToolCallFailed(message)) {
    return "failed";
  }
  if (isSuccessStatus) {
    return "success";
  }
  if (VALID_PAYLOAD_STATUSES.has(rawStatus)) {
    return rawStatus as ToolCallStatus;
  }
  if (rawStatus) {
    return "unknown";
  }
  if (message?.isStreaming) return "running";
  if (isToolCallFailed(message)) return "failed";
  const name = normalizeToolNameKey(asTrimmedString(message?.toolName));
  const content = safeParseContent(message?.content);
  if (["readFile", "read_file", "readWorkspaceFile"].includes(name) &&
      isRecord(content) && (content.ok === false || Boolean(content.error))) {
    // Legacy bare JSON can be either a file body or an error envelope.
    return "unknown";
  }
  return "success";
}

/**
 * Tool args resolution for display only — mirrors the persisted payload
 * chain: toolPayload.input → desktop-projected metadata fields → content JSON.
 */
export function readToolCallArgs(
  message: ToolCallMessageInput | undefined | null
): Record<string, unknown> | undefined {
  const payload = readPayload(message);
  const payloadArgs = extractToolCallArgs(payload);
  if (payloadArgs) return payloadArgs;

  const meta = message?.metadata;
  if (isRecord(meta)) {
    const derived: Record<string, unknown> = {};
    let hasField = false;
    for (const field of ["path", "command", "cmd", "query", "pattern", "url", "glob", "name", "cwd"] as const) {
      const value = asOptionalTrimmedString(meta[field]);
      if (value) {
        derived[field] = value;
        hasField = true;
      }
    }
    if (Array.isArray(meta.paths)) {
      derived.paths = meta.paths;
      hasField = true;
    }
    if (hasField) return derived;
  }

  const content = asTrimmedString(message?.content);
  if (content) {
    try {
      const parsed = JSON.parse(content);
      if (isRecord(parsed)) return parsed;
    } catch {
      // not JSON — no args to show
    }
  }
  return undefined;
}

/**
 * Human activity title for the compat label: explicit activity metadata first,
 * then the shared buildFallbackActivity mapping (readFile → 查看相关文件,
 * git status → 检查改动 …). Undefined when neither applies.
 */
export function readToolCallActivity(
  message: ToolCallMessageInput | undefined | null,
  args?: Record<string, unknown>
): { title?: string; detail?: string } | undefined {
  const meta = isRecord(message?.metadata) ? message.metadata : undefined;
  const explicit =
    normalizeToolActivity(meta?.activity) ??
    normalizeToolActivity(readPayload(message)?.activity);
  if (explicit) {
    const action = isRecord(explicit.action) ? explicit.action : undefined;
    const title = asOptionalTrimmedString(action?.title ?? explicit.title);
    if (!title) return undefined;
    const detail = asOptionalTrimmedString(action?.detail ?? explicit.detail);
    return {
      title: shortenActivityTitle(redactSecrets(title)),
      detail: detail ? redactSecrets(detail) : undefined,
    };
  }

  const fallback = buildFallbackActivity(
    asTrimmedString(message?.toolName) || undefined,
    args ?? readToolCallArgs(message)
  );
  if (!fallback) return undefined;
  const title = asOptionalTrimmedString(fallback.title);
  if (!title) return undefined;
  return {
    title: shortenActivityTitle(redactSecrets(title)),
    detail: fallback.detail ? redactSecrets(fallback.detail) : undefined,
  };
}

function truncateDetail(value: string, maxLength: number, path = false): string {
  if (value.length <= maxLength) return value;
  if (path) {
    const head = Math.floor((maxLength - 1) / 3);
    return `${value.slice(0, head)}…${value.slice(-(maxLength - head - 1))}`;
  }
  return `${value.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

/**
 * The operand of the call: path / query / command / url / pattern / name.
 * Same tool families as formatToolRowHeaderSummary, minus the tool-name
 * prefix — the row renders verb and target as separate columns.
 */
export function buildToolCallTarget(
  toolName: string | undefined,
  args: Record<string, unknown> | undefined
): string | undefined {
  const normalized = normalizeToolNameKey(toolName);
  // MCP discovery/call tools carry their operand inside the arguments
  // (connectionId / toolName / arguments) — resolve them before the generic
  // "no args → no target" path so `listMcpConnections` still reads as a call.
  if (isMcpPresentationToolName(normalized)) {
    return buildMcpToolTarget(normalized, args);
  }
  if (!args) return undefined;
  let target = "";
  switch (normalized) {
    case "readFile":
    case "read_file":
    case "readWorkspaceFile":
    case "writeFile":
    case "write_file":
    case "writeWorkspaceFile":
    case "editFile":
    case "edit_file":
    case "replaceWorkspaceText":
      target =
        asOptionalTrimmedString(args.path) ??
        asOptionalTrimmedString(args.filePath) ??
        "";
      break;
    case "codeSearch":
    case "code_search":
      target = asOptionalTrimmedString(args.query) ?? "";
      break;
    case "fetchWebpage":
    case "fetch_webpage":
      target = asOptionalTrimmedString(args.url) ?? "";
      break;
    case "globFiles":
    case "glob_files":
      target =
        asOptionalTrimmedString(args.pattern) ??
        asOptionalTrimmedString(args.glob) ??
        "";
      break;
    case "searchWorkspace":
      // query is the primary operand; pattern/glob are legacy aliases.
      target =
        asOptionalTrimmedString(args.query) ??
        asOptionalTrimmedString(args.pattern) ??
        asOptionalTrimmedString(args.glob) ??
        "";
      break;
    case "execShell":
    case "exec_shell":
    case "shell": {
      const cmd =
        asOptionalTrimmedString(args.cmd) ??
        asOptionalTrimmedString(args.command) ??
        "";
      if (!cmd) return undefined;
      // Redact before basename/operand extraction so stripped prefixes
      // (`token=abc/ghp_...`) cannot expose a bare token in the gist.
      const redactedCmd = redactSecrets(cmd);
      const gist = summarizeShellCommand(redactedCmd);
      const candidate = redactSecrets(gist ? gist.summary : redactedCmd);
      const safeTarget = withholdIfSecretLike(candidate);
      if (!safeTarget) {
        const fallbackVerb = gist?.action ? redactSecrets(gist.action) : "";
        const safeVerb = fallbackVerb ? withholdIfSecretLike(fallbackVerb) : "";
        return safeVerb || undefined;
      }
      return truncateDetail(safeTarget, 80);
    }
    case "loadSkill":
      target = asOptionalTrimmedString(args.name) ?? "";
      break;
    case "listAgents":
      target = asOptionalTrimmedString(args.query) ?? "";
      break;
    case "readAgent":
      target =
        asOptionalTrimmedString(args.name) ??
        asOptionalTrimmedString(args.agent) ??
        asOptionalTrimmedString(args.agentKey) ??
        "";
      break;
    case "startAgentRun": {
      const title = asOptionalTrimmedString(args.title);
      const agentLabel =
        asOptionalTrimmedString(args.agentName) ??
        asOptionalTrimmedString(args.name) ??
        asOptionalTrimmedString(args.agentKey);
      if (title && agentLabel) {
        target = `${title} (${agentLabel})`;
      } else {
        target = title ?? agentLabel ?? asOptionalTrimmedString(args.task) ?? "";
      }
      break;
    }
    case "controlAgentRun": {
      const action = asOptionalTrimmedString(args.action);
      const runId = asOptionalTrimmedString(args.runId);
      const batchId = asOptionalTrimmedString(args.batchId);
      const targetId = runId || batchId;
      if (action && targetId) {
        target = `${action} ${targetId}`;
      } else {
        target = action ?? targetId ?? "";
      }
      break;
    }
    case "queryDialogsBySubjectRef":
      target =
        asOptionalTrimmedString(args.subjectId) ??
        asOptionalTrimmedString(args.rowDbKey) ??
        asOptionalTrimmedString(args.subjectKind) ??
        "";
      break;
    case "deleteDialogs":
      target = asOptionalTrimmedString(args.query) ?? "";
      break;
    default:
      return undefined;
  }
  return target ? truncateDetail(target, 60) : undefined;
}

/**
 * Secondary context — read ONLY from fields the renderers really consume:
 * - execShell: `cwd` (ExecShellViewer renders `${cwd} $ ${command}`);
 * - readFile: `startLine`/`endLine` (code preview renders a real line range).
 * Anything else stays undefined — never guessed.
 */
export function buildToolCallContext(
  toolName: string | undefined,
  args: Record<string, unknown> | undefined,
  contentRecord: Record<string, unknown> | undefined
): string | undefined {
  const normalized = normalizeToolNameKey(toolName);
  switch (normalized) {
    case "execShell":
    case "exec_shell":
    case "shell": {
      const cwd =
        asOptionalTrimmedString(contentRecord?.cwd) ??
        asOptionalTrimmedString(args?.cwd);
      return cwd || undefined;
    }
    case "searchWorkspace": {
      // Workspace scope: only when the real args actually carry a path —
      // never guessed from query/pattern content.
      return asOptionalTrimmedString(args?.path) || undefined;
    }
    case "readFile":
    case "read_file":
    case "readWorkspaceFile": {
      const response = isRecord(contentRecord?.response) ? contentRecord.response : undefined;
      const start =
        asOptionalFiniteNumber(contentRecord?.startLine) ??
        asOptionalFiniteNumber(response?.startLine);
      const end =
        asOptionalFiniteNumber(contentRecord?.endLine) ??
        asOptionalFiniteNumber(response?.endLine);
      if (
        typeof start === "number" &&
        typeof end === "number" &&
        start >= 1 &&
        end >= start
      ) {
        return `L${start}–L${end}`;
      }
      // In-flight rows have no response range yet — fall back to the
      // requested range from args (startLine/endLine numbers or a `lines`
      // slice string), so a folded row still reads 读取 <file> L40–L120.
      return formatReadFileArgsLineRange(args);
    }
    default:
      return undefined;
  }
}

/**
 * Diff meta — only when the message really persists added/removed numbers
 * (top level or under summary). Never recomputed from diff text.
 */
export function buildToolCallMeta(
  contentRecord: Record<string, unknown> | undefined
): ToolCallMeta | undefined {
  if (!contentRecord) return undefined;
  const summary = isRecord(contentRecord.summary) ? contentRecord.summary : undefined;
  const added =
    asOptionalFiniteNumber(contentRecord.added) ??
    asOptionalFiniteNumber(summary?.added);
  const removed =
    asOptionalFiniteNumber(contentRecord.removed) ??
    asOptionalFiniteNumber(summary?.removed);
  if (
    typeof added !== "number" ||
    typeof removed !== "number" ||
    added < 0 ||
    removed < 0
  ) {
    return undefined;
  }
  return { diff: { added, removed } };
}

/** Short human duration for a real span: `850ms` under a second, else `1.2s`. */
export function formatToolDurationMs(durationMs: number): string {
  if (durationMs < 1000) return `${durationMs}ms`;
  return `${(durationMs / 1000).toFixed(1)}s`;
}

/**
 * Legacy timestamp-pair helper: returns the real span only when BOTH values
 * are finite numbers and the difference is positive — never invents timing.
 */
export function formatToolCallDuration(
  startedAt: unknown,
  finishedAt: unknown
): string | null {
  if (typeof startedAt !== "number" || typeof finishedAt !== "number") return null;
  const ms = finishedAt - startedAt;
  if (!(ms > 0)) return null;
  return formatToolDurationMs(ms);
}

export function toolCallKey(message: ToolCallMessageInput | undefined | null): string {
  return (
    message?.id ??
    message?.dbKey ??
    message?.tool_call_id ??
    message?.toolCallId ??
    "tool-call"
  );
}

export function resolveToolCallMode(toolName: string | undefined): ToolCallMode {
  const normalized = normalizeToolNameKey(toolName);
  if (normalized === "show_interaction") return "artifact";
  if (INTERACTIVE_MODE_TOOLS.has(normalized)) return "interactive";
  if (HANDOFF_MODE_TOOLS.has(normalized)) return "handoff";
  if (ARTIFACT_MODE_TOOLS.has(normalized)) return "artifact";
  return "row";
}

/**
 * Map one tool message onto its presentation model.
 * `translate` is optional; without it the zh defaults from
 * toolDisplayName keep labels human even in tests / SSR.
 */
/** Shell result fields consumed by ExecShellViewer; never scan output text.
 * Interactive permission/delete confirmations remain their existing single cards
 * (groupToolEntries), not inferred from arbitrary JSON or keywords here. */
export function readToolCallAttention(message: ToolCallMessageInput | undefined | null): AttentionEvidence[] {
  const evidence: AttentionEvidence[] = [];
  if (resolveToolCallStatus(message) === "failed") evidence.push({ kind: "failure", source: "tool-result" });
  const name = normalizeToolNameKey(asTrimmedString(message?.toolName));
  const result = safeParseContent(message?.content);
  if (["execShell", "exec_shell", "shell"].includes(name) && isRecord(result)) {
    if (result.blocked === true) evidence.push({ kind: "blocked", source: "shell-result.blocked" });
    if (result.requireUnsafe === true) evidence.push({ kind: "permission", source: "shell-result.requireUnsafe" });
  }
  return evidence;
}

export function buildToolCallPresentation(
  message: ToolCallMessageInput | undefined | null,
  translate?: ToolCallTranslate
): ToolCallPresentation {
  const toolName = asTrimmedString(message?.toolName);
  const normalized = normalizeToolNameKey(toolName);
  const rawArgs = readToolCallArgs(message);
  const args = rawArgs && Object.fromEntries(Object.entries(rawArgs).map(([key, value]) =>
    [key, typeof value === "string" ? redactSecrets(value)
      : key === "paths" && Array.isArray(value)
        ? value.map((path) => typeof path === "string" ? redactSecrets(path) : path)
        : value]
  ));
  const activity = readToolCallActivity(message, args);
  const parsedContent = safeParseContent(message?.content);
  const contentRecord = isRecord(parsedContent) ? parsedContent : undefined;

  const status = resolveToolCallStatus(message);
  const attention = readToolCallAttention(message);
  // Project only redacted argument strings; persisted arguments remain unchanged.
  // No coalescing/batch inference here: the containing message group owns scope.
  const projected = projectToolActivity({
    key: String(toolCallKey(message)), toolName: normalized === "shell" ? "execShell" : normalized, args, state: status, attention,
    mode: resolveToolCallMode(toolName) === "row" ? "ordinary" : resolveToolCallMode(toolName) as "interactive" | "handoff" | "artifact",
    scopeKey: "", evidenceKey: String(toolCallKey(message)),
  }, translate);
  const localizedVerb = resolveToolCallVerb(toolName, normalized, translate);
  const shell = ["execShell", "exec_shell", "shell", "runCommand", "launchProcess"].includes(normalized);
  const image = normalized === "read_image" || normalized === "readImage";
  const shellCommand = shell ? asOptionalTrimmedString(args?.command) ?? asOptionalTrimmedString(args?.cmd) : undefined;
  const gist = shellCommand ? summarizeShellCommand(shellCommand) : null;
  // Projection operands can lose credential-bearing prefixes during extraction.
  // Do not reintroduce withheld operands through a summary or a raw fallback.
  const safeObject = projected.object ? withholdIfSecretLike(redactSecrets(projected.object)) : "";
  const concrete = !!toolShellActionTranslationKey(gist?.action) || (!translate && !!gist?.action && !!gist.object);
  let verb = image ? projected.action : localizedVerb;
  let target: string | undefined;
  if (shell) {
    if (concrete && gist?.action) verb = projected.action;
    const detail = gist?.object && !safeObject ? ""
      : concrete ? safeObject
      : gist && (translate?.locale === "zh-CN" || !translate) ? withholdIfSecretLike(redactSecrets(gist.summary))
      : shellCommand ? withholdIfSecretLike(redactSecrets(shellCommand)) : "";
    target = detail ? truncateDetail(detail, 80, concrete) : undefined;
  } else if (projected.objectKind === "path" || image) {
    target = safeObject ? truncateDetail(safeObject, 80, true) : undefined;
  } else {
    target = buildToolCallTarget(toolName, args)
      ?? (projected.confidence === "recognized" && safeObject ? truncateDetail(safeObject, 80) : undefined);
  }

  const rawContext = buildToolCallContext(toolName, args, contentRecord) ?? projected.context;
  const context = rawContext ? redactSecrets(rawContext) : undefined;
  const payload = readPayload(message);
  const startedAt = payload?.startedAt;
  const finishedAt = payload?.finishedAt;
  const durationMs =
    typeof startedAt === "number" &&
    typeof finishedAt === "number" &&
    finishedAt - startedAt > 0
      ? finishedAt - startedAt
      : undefined;
  const meta = buildToolCallMeta(contentRecord);
  const mode = resolveToolCallMode(toolName);
  // F1: server attaches the actual execution host under metadata.executionLocation.
  // Pass it through the allowlist projector — a missing/foreign/partial field
  // (old server, hand-built payload) degrades to {status:"unknown"}, and the row
  // renders "未知" rather than guessing or dropping the line.
  const executionLocation = projectToolExecutionLocation(
    isRecord(message?.metadata) ? message.metadata.executionLocation : undefined,
  );
  const label =
    activity?.title ||
    resolveToolDisplayName(toolName || undefined, translate);
  const errorMessage = readToolCallErrorMessage(message);

  return {
    key: String(toolCallKey(message)),
    toolName,
    verb: redactSecrets(verb),
    ...(context ? { context } : {}),
    ...(target ? { target } : {}),
    status,
    attention,
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(meta ? { meta } : {}),
    mode,
    executionLocation,
    expandable: mode === "row",
    // Compat aliases.
    label: redactSecrets(label),
    detail: redactSecrets(activity?.detail || target || ""),
    duration: durationMs !== undefined ? formatToolDurationMs(durationMs) : null,
    ...(errorMessage ? { errorMessage: redactSecrets(errorMessage) } : {}),
  };
}

export interface ToolCallGroupCounts {
  total: number;
  running: number;
  failed: number;
}

/** Pure count summary over already-visibility-filtered messages. */
export function summarizeToolCallStatuses(
  messages: ToolCallMessageInput[]
): ToolCallGroupCounts {
  let running = 0;
  let failed = 0;
  for (const message of messages) {
    const status = resolveToolCallStatus(message);
    if (status === "running") running += 1;
    else if (status === "failed") failed += 1;
  }
  return { total: messages.length, running, failed };
}

const interpolateCount = (template: string, count: number) =>
  template.replace("{{count}}", String(count));

/**
 * Compact grouped header summary: total calls, plus running / failed counts
 * when non-zero ("2 个调用 · 1 个运行中 · 1 个失败"). The header does not
 * render duration; timing appears only in each tool-call row.
 *
 * i18n keys (zh fallbacks; the chat locale may override):
 * - toolActivity.batchCount "{{count}} 次工具调用"
 * - toolGroup.runningCalls "{{count}} 个运行中"
 * - toolGroup.failedCalls  "{{count}} 个失败"
 */
export function formatToolGroupStatusSummary(
  counts: ToolCallGroupCounts,
  translate?: ToolCallTranslate
): string {
  const t: ToolCallTranslate = translate ?? ((_key, fallback) => fallback);
  const parts = [
    interpolateCount(t("toolActivity.batchCount", "{{count}} 次工具调用"), counts.total),
  ];
  if (counts.running > 0) {
    parts.push(
      interpolateCount(t("toolGroup.runningCalls", "{{count}} 个运行中"), counts.running)
    );
  }
  if (counts.failed > 0) {
    parts.push(
      interpolateCount(t("toolGroup.failedCalls", "{{count}} 个失败"), counts.failed)
    );
  }
  return parts.join(" · ");
}

/**
 * Human line for one tool call's ACTUAL execution host (F1). The contract
 * input is the already-projected `ToolExecutionLocation`, but the row mounts
 * presentations from outside this module (tests, partial stubs, older cached
 * payloads), so a missing/malformed `executionLocation` reaches here at
 * runtime. Re-project through the same allowlist projector instead of
 * dereferencing `location.status` directly: undefined / null / non-object /
 * partial shapes all degrade to `{status:"unknown"}` → the localized "未知"
 * fallback — never a TypeError, never blank, never an invented host.
 *
 * Shape (zh fallback): `在 {deviceName}({deviceId}) · {workspace.root} 执行`
 * i18n keys (chat locale may override):
 * - toolExecLocation.line    "在 {{device}} · {{root}} 执行"
 * - toolExecLocation.unknown "执行位置未知"
 */
export function formatToolExecutionLocationLine(
  location: ToolExecutionLocation,
  translate?: ToolCallTranslate
): string {
  // Resolve a translation, but treat an echoed-back key (or empty) as a miss:
  // minimal t() test doubles return the raw key, and a miss must never render
  // "toolExecLocation.unknown" to the user — fall back to the zh default.
  const resolve = (key: string, fallback: string): string => {
    if (!translate) return fallback;
    try {
      const value = translate(key, fallback);
      return typeof value === "string" && value.trim() && value !== key
        ? value
        : fallback;
    } catch {
      return fallback;
    }
  };
  // Undefined / null / non-record / partial shapes → { status: "unknown" }.
  const projected = projectToolExecutionLocation(location);
  if (projected.status === "unknown") {
    return resolve("toolExecLocation.unknown", "执行位置未知");
  }
  const device = `${projected.deviceName}(${projected.deviceId})`;
  const template = resolve(
    "toolExecLocation.line",
    "在 {{device}} · {{root}} 执行"
  );
  return template
    .replace("{{device}}", redactSecrets(device))
    .replace("{{root}}", redactSecrets(projected.workspace.root));
}

/**
 * Executor-locality fallback for the location line (Web only).
 *
 * Why this exists: the F1 contract can only name a location when the producer
 * has a verified device identity + workspace snapshot (`{status:"unknown"}`
 * otherwise). Tools whose executor runs inside the server process — the MCP
 * bridge (`listMcpConnections` / `listMcpTools` / `callMcpTool`) and the other
 * `locality: "server"` tools — have no device/workspace at all, so the Web turn
 * never gets a non-unknown projection and the detail header said
 * "执行位置未知" forever.
 *
 * The fallback is NOT a guessed host: it is read from the canonical per-tool
 * execution contract (`toolExecutionSemantics.TOOL_EXECUTION_CONTRACT`), which
 * states where the executor itself runs. It only fires when the projection is
 * unknown AND the contract says `server`; every tool that really executes on a
 * device/workspace (execShell, readFile, …) keeps "执行位置未知" so old records
 * missing the field are never fabricated.
 */
export function formatToolExecutionLocationLineForTool(
  toolName: string | undefined,
  location: ToolExecutionLocation,
  translate?: ToolCallTranslate
): string {
  const projected = projectToolExecutionLocation(location);
  if (projected.status === "unknown") {
    const locality = resolveToolExecutionSemantics(toolName).locality;
    if (locality === "server") {
      return resolveExecLocationText(translate, "toolExecLocation.server", "在服务端执行");
    }
  }
  return formatToolExecutionLocationLine(location, translate);
}

/** Resolve a `toolExecLocation.*` string, treating an echoed key as a miss. */
function resolveExecLocationText(
  translate: ToolCallTranslate | undefined,
  key: string,
  fallback: string
): string {
  if (!translate) return fallback;
  try {
    const value = translate(key, fallback);
    return typeof value === "string" && value.trim() && value !== key ? value : fallback;
  } catch {
    return fallback;
  }
}
