/**
 * Pure presentation mapping for the MCP discovery/call tools
 * (`listMcpConnections` / `listMcpTools` / `callMcpTool`).
 *
 * Without this layer a turn that discovers and then calls MCP tools rendered as
 * N identical `callMcpTool` rows: the tool name alone carries no operand, and the
 * only distinguishing facts live inside the opaque arguments
 * (`connectionId` / `toolName` / `arguments`). Everything here is a pure function
 * of those arguments so the row stays unit-testable and every consumer
 * (`buildToolCallTarget`, `formatToolRowHeaderSummary`) shares one mapping.
 *
 * Honesty rules:
 * - Nothing is invented: an unrecognized connection/tool falls back to the raw
 *   (already redacted) `toolName`, never to a guessed provider label.
 * - Every emitted string goes through `redactSecrets` + `withholdIfSecretLike`,
 *   so a token pasted into a tool argument can never reach the row.
 */
import { redactSecrets } from "core/redactSecrets";
import { asOptionalFiniteNumber } from "core/optionalNumber";
import { asOptionalTrimmedString } from "core/optionalString";
import { withholdIfSecretLike } from "../../../cli/tui/redactSecrets";

/** The three MCP bridge tools (single source of truth lives in agent-runtime). */
export const MCP_PRESENTATION_TOOL_NAMES = [
  "listMcpConnections",
  "listMcpTools",
  "callMcpTool",
] as const;

export type McpPresentationToolName = (typeof MCP_PRESENTATION_TOOL_NAMES)[number];

export function isMcpPresentationToolName(
  toolName: string | undefined
): toolName is McpPresentationToolName {
  const normalized = asOptionalTrimmedString(toolName);
  if (!normalized) return false;
  return (MCP_PRESENTATION_TOOL_NAMES as readonly string[]).includes(normalized);
}

/** Action verbs for the three bridge tools (row verb column). */
const MCP_BRIDGE_VERBS: Record<McpPresentationToolName, string> = {
  listMcpConnections: "查询连接",
  listMcpTools: "查看工具",
  callMcpTool: "调用工具",
};

/** zh verb for the bridge tool itself, undefined for ordinary tools. */
export function resolveMcpToolVerb(
  toolName: string | undefined
): string | undefined {
  return isMcpPresentationToolName(toolName) ? MCP_BRIDGE_VERBS[toolName] : undefined;
}

/**
 * Friendly provider/connection labels keyed by the tool-name prefix the provider
 * owns (`zohoMailSearchMessages` → Zoho Mail). Longest prefix wins.
 */
const MCP_TOOL_NAME_PREFIX_LABELS: ReadonlyArray<{
  prefix: string;
  label: string;
}> = [
  { prefix: "zohoMail", label: "Zoho Mail" },
  { prefix: "googleCalendar", label: "Google Calendar" },
  { prefix: "googleDrive", label: "Google Drive" },
  { prefix: "gmail", label: "Gmail" },
  { prefix: "github", label: "GitHub" },
];

/** Known concrete tool actions; unknown names keep their raw toolName. */
const MCP_TOOL_ACTIONS: Readonly<Record<string, string>> = {
  zohoMailSearchMessages: "搜索邮件",
  zohoMailReadMessage: "读取邮件",
  zohoMailReadMessages: "批量读取邮件",
  zohoMailListFolders: "查看文件夹",
  zohoMailListLabels: "查看标签",
  gmailSearchMessages: "搜索邮件",
  gmailReadMessage: "读取邮件",
  gmailReadMessages: "批量读取邮件",
  gmailListMessages: "查看邮件列表",
  gmailListLabels: "查看标签",
  googleCalendarListCalendars: "查看日历列表",
  googleCalendarListEvents: "查看日程",
  githubGetViewer: "查看账号",
  githubListRepos: "查看仓库列表",
  githubListIssues: "查看 Issue 列表",
  githubGetIssue: "读取 Issue",
  githubListPullRequests: "查看 PR 列表",
  githubGetPullRequest: "读取 PR",
  githubReadFile: "读取仓库文件",
  githubSearchCode: "搜索代码",
};

/** Connection ids are stable slugs (`zoho-mail-managed`); their name is not. */
const MCP_CONNECTION_SLUG_LABELS: ReadonlyArray<{
  match: RegExp;
  label: string;
}> = [
  { match: /zoho[-_]?mail/i, label: "Zoho Mail" },
  { match: /google[-_]?calendar/i, label: "Google Calendar" },
  { match: /google[-_]?drive/i, label: "Google Drive" },
  { match: /gmail/i, label: "Gmail" },
  { match: /github/i, label: "GitHub" },
];

function matchToolPrefixLabel(toolName: string): string | undefined {
  const match = MCP_TOOL_NAME_PREFIX_LABELS.find(({ prefix }) =>
    toolName.startsWith(prefix)
  );
  return match?.label;
}

function titleCaseSlug(value: string): string {
  return value
    .split(/[\s-_]+/)
    .filter(Boolean)
    .map((word) =>
      word.length <= 3 && word === word.toUpperCase()
        ? word
        : word.charAt(0).toUpperCase() + word.slice(1)
    )
    .join(" ");
}

/**
 * `zoho-mail-managed` → `Zoho Mail`, `gmail-managed` → `Gmail`.
 * Unknown slugs degrade to a title-cased slug (still a real identifier, never a
 * fabricated provider name). Returns undefined for empty/non-string input.
 */
export function friendlyMcpConnectionName(
  connectionId: unknown
): string | undefined {
  const raw = asOptionalTrimmedString(connectionId);
  if (!raw) return undefined;
  const known = MCP_CONNECTION_SLUG_LABELS.find(({ match }) => match.test(raw));
  if (known) return known.label;
  const slug = raw.replace(/[-_](managed|default|primary|conn|connection)$/i, "");
  const pretty = titleCaseSlug(slug);
  return pretty || undefined;
}

/** Which provider a concrete MCP toolName belongs to, e.g. `Zoho Mail`. */
function connectionLabelForToolName(toolName: string | undefined): string | undefined {
  const raw = asOptionalTrimmedString(toolName);
  if (!raw) return undefined;
  return matchToolPrefixLabel(raw) ?? MCP_CONNECTION_SLUG_LABELS.find(
    ({ match }) => match.test(raw)
  )?.label;
}

/** Keep unknown-argument echoes short and free of secrets. */
function safeArgValue(value: unknown, maxLength: number): string | undefined {
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  const text = asOptionalTrimmedString(value);
  if (!text) return undefined;
  const redacted = redactSecrets(text);
  const safe = withholdIfSecretLike(redacted);
  if (!safe) return undefined;
  return safe.length > maxLength ? `${safe.slice(0, Math.max(1, maxLength - 1))}…` : safe;
}

/**
 * Key names whose VALUE must never be echoed, whatever its length/shape:
 * `password: "hunter2"` or `cookie: "sid=abc"` are too short for the value-level
 * redactors to judge, so the key name itself is the disqualifier.
 */
const SENSITIVE_ARG_KEY_PATTERN =
  /(secret|token|password|passwd|api[_-]?key|auth|cookie|credential|private[_-]?key)/i;

/** Non-sensitive, human summary of the arguments of an unknown MCP tool. */
function summarizeUnknownToolArguments(
  args: Record<string, unknown> | undefined
): string | undefined {
  if (!args) return undefined;
  const parts: string[] = [];
  for (const key of Object.keys(args).sort()) {
    if (key === "connectionId" || key === "expectedRevision" || key === "catalogRevision") {
      continue;
    }
    // Key-level screening first: short values still leak a password/cookie.
    if (SENSITIVE_ARG_KEY_PATTERN.test(key)) continue;
    const value = safeArgValue(args[key], 24);
    if (!value) continue;
    parts.push(`${key}: ${value}`);
    if (parts.length >= 2) break;
  }
  return parts.length ? parts.join(", ") : undefined;
}

function mcpCallArguments(args: Record<string, unknown> | undefined) {
  return args && typeof args.arguments === "object" && args.arguments !== null
    ? (args.arguments as Record<string, unknown>)
    : undefined;
}

/** `unreadOnly: true, limit: 5` → `搜索未读邮件 (5)` for search tools only. */
function describeSearchAction(
  action: string,
  callArgs: Record<string, unknown> | undefined
): string {
  if (!/^搜索/.test(action) || !callArgs) return action;
  const unreadOnly = callArgs.unreadOnly === true;
  const limit = asOptionalFiniteNumber(callArgs.limit ?? callArgs.maxResults);
  const label = unreadOnly ? "搜索未读邮件" : action;
  return limit !== undefined && limit > 0 && Number.isInteger(limit)
    ? `${label} (${limit})`
    : label;
}

/**
 * Row operand for the three MCP bridge tools.
 * - `listMcpConnections`: no operand (the call lists every connection).
 * - `listMcpTools`: friendly connection name.
 * - `callMcpTool`: `<connection> · <action>` with a compact argument summary.
 */
export function buildMcpToolTarget(
  toolName: string | undefined,
  args: Record<string, unknown> | undefined
): string | undefined {
  if (!isMcpPresentationToolName(toolName)) return undefined;

  if (toolName === "listMcpConnections") return undefined;

  if (toolName === "listMcpTools") {
    const label =
      friendlyMcpConnectionName(args?.connectionId) ??
      friendlyMcpConnectionName(args?.connectionLabel) ??
      friendlyMcpConnectionName(args?.label);
    return label ? withholdIfSecretLike(redactSecrets(label)) ?? undefined : undefined;
  }

  // callMcpTool
  const concreteToolName = asOptionalTrimmedString(args?.toolName);
  const connectionLabel =
    connectionLabelForToolName(concreteToolName) ??
    friendlyMcpConnectionName(args?.connectionId) ??
    friendlyMcpConnectionName(args?.connectionLabel);

  if (!concreteToolName) {
    return connectionLabel
      ? withholdIfSecretLike(redactSecrets(connectionLabel)) ?? undefined
      : undefined;
  }

  const callArgs = mcpCallArguments(args);
  const knownAction = MCP_TOOL_ACTIONS[concreteToolName];
  const action = knownAction
    ? describeSearchAction(knownAction, callArgs)
    : asOptionalTrimmedString(concreteToolName);
  if (!action) return undefined;

  const actionWithArgsDetails = knownAction
    ? action
    : [action, summarizeUnknownToolArguments(callArgs)]
        .filter(Boolean)
        .join(", ");

  const composed = connectionLabel
    ? `${connectionLabel} · ${actionWithArgsDetails}`
    : actionWithArgsDetails;

  const redacted = redactSecrets(composed);
  const safe = withholdIfSecretLike(redacted);
  if (!safe) return undefined;
  return safe.length > 80 ? `${safe.slice(0, 79).trimEnd()}…` : safe;
}
