import { httpOrigin, sanitizeErrorDiagnostics } from "../../ai/chat/errorDiagnostics";
import { getAllToolRuns, type ToolRun } from "ai/tools/toolRunStore";
import { inferMessageDialogIdFromDbKey } from "../messages/messageDialogIdentity";
import type { Message } from "../messages/types";
import { getIsDesktopApp } from "app-contracts/env";
import { asOptionalTrimmedString } from "core/optionalString";
import { extractCustomId } from "core/prefix";
import { asTrimmedNonEmptyStringArray } from "core/stringArray";

export type DialogDiagnosticsRuntime = "desktop" | "web";

export type DialogDiagnosticsRoute = {
  origin?: string;
  pathname?: string;
  search?: string;
};

export type DialogDiagnosticsToolRun = Pick<
  ToolRun,
  "messageId" | "toolName" | "status" | "interaction" | "error"
>;

export type DialogDiagnosticsMessageSummary = {
  total: number;
  byRole: {
    user: number;
    assistant: number;
    tool: number;
    other: number;
  };
  streamingCount: number;
  lastRole?: string;
  lastMessageAt?: string | number;
};

export type DialogDiagnosticsRecentTool = {
  toolName: string;
  status?: string;
  interaction?: string;
  errorCode?: string;
  isStreaming?: boolean;
};

export type DialogDiagnosticsPendingToolRun = {
  toolName: string;
  status: string;
  interaction?: string;
  hasError?: boolean;
};

export type DialogDiagnosticsSource = {
  dialog?: Record<string, unknown> | null;
  dialogKey?: string | null;
  pageKey?: string | null;
  currentServer?: string | null;
  currentSpaceId?: string | null;
  route?: DialogDiagnosticsRoute | null;
  generatedAt?: string;
  runtime?: DialogDiagnosticsRuntime;
  latestError?: unknown;
  messages?: readonly Message[] | null;
  toolRuns?: readonly DialogDiagnosticsToolRun[] | null;
};

type DialogDiagnosticsPayload = {
  generatedAt: string;
  runtime: DialogDiagnosticsRuntime;
  serverOrigin?: string;
  route?: DialogDiagnosticsRoute;
  dialogKey?: string;
  pageKey?: string;
  dialogId?: string;
  spaceId?: string;
  primaryAgentKey?: string;
  agentKeys?: string[];
  status?: string;
  createdAt?: string | number;
  updatedAt?: string | number;
  compressionCount?: number;
  messageSummary?: DialogDiagnosticsMessageSummary;
  recentTools?: DialogDiagnosticsRecentTool[];
  pendingToolRuns?: DialogDiagnosticsPendingToolRun[];
  latestError?: Record<string, string | number>;
};

const SAFE_ERROR_CODE_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/i;
const MAX_RECENT_TOOLS = 10;

const SENSITIVE_QUERY_KEY =
  /(?:token|auth|key|secret|password|passwd|pwd|cookie|session|code|credential)/i;

const asStringOrNumber = (value: unknown): string | number | undefined =>
  typeof value === "string" || typeof value === "number" ? value : undefined;

const getDialogField = (
  dialog: Record<string, unknown> | null | undefined,
  ...keys: string[]
): unknown => {
  if (!dialog) return undefined;
  for (const key of keys) {
    const value = dialog[key];
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return undefined;
};

export const sanitizeSearchParams = (
  search: string | undefined,
): string | undefined => {
  if (!search) return undefined;

  const normalized = search.startsWith("?") ? search.slice(1) : search;
  if (!normalized) return undefined;

  const params = new URLSearchParams(normalized);
  for (const key of Array.from(params.keys())) {
    if (SENSITIVE_QUERY_KEY.test(key)) {
      params.set(key, "[REDACTED]");
    }
  }

  const output = params.toString();
  return output ? `?${output}` : undefined;
};

export const buildCurrentRouteDiagnostics = ():
  | DialogDiagnosticsRoute
  | undefined => {
  if (typeof window === "undefined") return undefined;

  return {
    origin: window.location.origin,
    pathname: window.location.pathname,
    search: sanitizeSearchParams(window.location.search),
  };
};

const extractSafeToolErrorCode = (message: Message): string | undefined => {
  const fromMeta = asOptionalTrimmedString((message.metadata as any)?.errorCode);
  if (fromMeta && SAFE_ERROR_CODE_RE.test(fromMeta)) return fromMeta;
  if (typeof message.content === "string" && message.content.startsWith("{")) {
    try {
      const parsed = JSON.parse(message.content);
      const rawCode =
        asOptionalTrimmedString(parsed?.code) ||
        asOptionalTrimmedString(parsed?.error);
      if (rawCode && SAFE_ERROR_CODE_RE.test(rawCode)) return rawCode;
    } catch {
      // Ignore non-JSON tool payloads; never expose free-form content.
    }
  }
  return undefined;
};

const filterMessagesForDialog = (
  messages: readonly Message[] | null | undefined,
  dialogId: string | undefined,
): Message[] => {
  if (!messages?.length) return [];
  if (!dialogId) return [...messages];
  return messages.filter((message) => {
    const inferred = inferMessageDialogIdFromDbKey(message.dbKey);
    return inferred ? inferred === dialogId : true;
  });
};

const buildMessageDiagnostics = (messages: readonly Message[]): {
  messageSummary?: DialogDiagnosticsMessageSummary;
  recentTools?: DialogDiagnosticsRecentTool[];
  inferredAgentKeys: string[];
} => {
  if (!messages.length) return { inferredAgentKeys: [] };
  const byRole = { user: 0, assistant: 0, tool: 0, other: 0 };
  let streamingCount = 0;
  const recentTools: DialogDiagnosticsRecentTool[] = [];
  const agentKeySet = new Set<string>();

  for (const message of messages) {
    if (message.role === "user") byRole.user += 1;
    else if (message.role === "assistant") byRole.assistant += 1;
    else if (message.role === "tool") byRole.tool += 1;
    else byRole.other += 1;

    if (message.isStreaming) streamingCount += 1;

    const msgAgentKey = asOptionalTrimmedString(message.agentKey);
    if (msgAgentKey) agentKeySet.add(msgAgentKey);

    if (message.role === "tool") {
      const toolName =
        asOptionalTrimmedString(message.toolName) ||
        asOptionalTrimmedString(message.toolPayload?.toolName);
      if (toolName) {
        const entry: DialogDiagnosticsRecentTool = {
          toolName,
          status: asOptionalTrimmedString(message.toolPayload?.status),
          interaction: asOptionalTrimmedString((message.toolPayload as any)?.interaction),
          errorCode: extractSafeToolErrorCode(message),
          ...(message.isStreaming ? { isStreaming: true } : {}),
        };
        recentTools.push(entry);
      }
    }
  }

  const lastMessage = messages[messages.length - 1];
  const lastMsgRecord = lastMessage as unknown as Record<string, unknown> | undefined;
  const messageSummary: DialogDiagnosticsMessageSummary = {
    total: messages.length,
    byRole,
    streamingCount,
    lastRole: asOptionalTrimmedString(lastMessage?.role),
    lastMessageAt: asStringOrNumber(
      lastMsgRecord?.updatedAt ?? lastMsgRecord?.createdAt ?? lastMsgRecord?.timestamp,
    ),
  };

  return {
    messageSummary,
    recentTools: recentTools.length
      ? recentTools.slice(-MAX_RECENT_TOOLS)
      : undefined,
    inferredAgentKeys: Array.from(agentKeySet),
  };
};

export const collectDialogToolRuns = (
  messages: readonly Message[],
  dialogId?: string,
): DialogDiagnosticsToolRun[] => {
  const scoped = filterMessagesForDialog(messages, dialogId);
  if (!scoped.length) return [];
  const messageIds = new Set<string>();
  for (const message of scoped) {
    const id = asOptionalTrimmedString(message.id);
    if (id) messageIds.add(id);
  }
  if (!messageIds.size) return [];
  return getAllToolRuns()
    .filter((run) => messageIds.has(run.messageId))
    .map((run) => ({
      messageId: run.messageId,
      toolName: run.toolName,
      status: run.status,
      interaction: run.interaction,
      error: run.error,
    }));
};

export const buildDialogDiagnosticsPayload = (
  source: DialogDiagnosticsSource,
): DialogDiagnosticsPayload => {
  const dialog = source.dialog ?? undefined;
  const dialogKey =
    asOptionalTrimmedString(source.dialogKey) ||
    asOptionalTrimmedString(getDialogField(dialog, "dbKey", "key", "dialogKey"));
  const pageKey =
    asOptionalTrimmedString(source.pageKey) ||
    asOptionalTrimmedString(
      getDialogField(dialog, "pageKey", "dbKey", "key", "dialogKey"),
    );
  const explicitDialogId = asOptionalTrimmedString(
    getDialogField(dialog, "id", "dialogId"),
  );
  const dialogIdForScope =
    explicitDialogId ||
    (dialogKey ? asOptionalTrimmedString(extractCustomId(dialogKey)) : undefined);
  const spaceId =
    asOptionalTrimmedString(source.currentSpaceId) ||
    asOptionalTrimmedString(getDialogField(dialog, "spaceId", "space"));
  const scopedMessages = filterMessagesForDialog(source.messages, dialogIdForScope);
  const { messageSummary, recentTools, inferredAgentKeys } =
    buildMessageDiagnostics(scopedMessages);

  const primaryAgentKey =
    asOptionalTrimmedString(getDialogField(dialog, "primaryAgentKey")) ||
    undefined;
  const rawAgents = getDialogField(dialog, "agentKeys", "agents", "cybots");
  const fromDialogAgents = Array.isArray(rawAgents)
    ? asTrimmedNonEmptyStringArray(rawAgents)
    : [];
  const mergedAgentKeys = Array.from(
    new Set([
      ...fromDialogAgents,
      ...(primaryAgentKey ? [primaryAgentKey] : []),
      ...inferredAgentKeys,
    ]),
  );

  const pendingToolRuns = (source.toolRuns ?? [])
    .filter((run) => run.status !== "succeeded")
    .slice(-MAX_RECENT_TOOLS)
    .map((run) => ({
      toolName: run.toolName,
      status: run.status,
      interaction: asOptionalTrimmedString(run.interaction),
      ...(run.error ? { hasError: true } : {}),
    }));

  return {
    generatedAt: source.generatedAt || new Date().toISOString(),
    runtime: source.runtime || (getIsDesktopApp() ? "desktop" : "web"),
    serverOrigin: httpOrigin(source.currentServer),
    route: {
      origin: httpOrigin(source.route?.origin),
      pathname: asOptionalTrimmedString(source.route?.pathname),
      search: sanitizeSearchParams(source.route?.search),
    },
    dialogKey,
    pageKey,
    dialogId: explicitDialogId,
    spaceId,
    primaryAgentKey,
    agentKeys: mergedAgentKeys.length ? mergedAgentKeys : undefined,
    status: asOptionalTrimmedString(getDialogField(dialog, "status")),
    createdAt: asStringOrNumber(getDialogField(dialog, "createdAt")),
    updatedAt: asStringOrNumber(getDialogField(dialog, "updatedAt")),
    messageSummary,
    recentTools,
    pendingToolRuns: pendingToolRuns.length ? pendingToolRuns : undefined,
    latestError: sanitizeErrorDiagnostics(source.latestError),
    compressionCount:
      typeof dialog?.compressionCount === "number" && Number.isFinite(dialog.compressionCount)
        ? dialog.compressionCount
        : undefined,
  };
};

export const buildDialogDiagnosticsText = (
  source: DialogDiagnosticsSource,
): string => {
  const payload = buildDialogDiagnosticsPayload(source);
  return ["=== NOLO DIALOG DIAGNOSTICS ===", JSON.stringify(payload, null, 2)].join(
    "\n",
  );
};

/** Selector results are ordered by message id. Re-check identity because legacy
 * selectors can fall back to a shared bucket when the requested bucket is absent. */
export function latestDialogFailure(messages: readonly Message[], dialogId: string) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (inferMessageDialogIdFromDbKey(message.dbKey) !== dialogId) continue;
    const metadata = message.metadata ?? {};
    const errorMeta = message.errorMeta ?? metadata.errorMeta;
    if (errorMeta && typeof errorMeta === "object") {
      const fromMeta = sanitizeErrorDiagnostics(
        (errorMeta as { diagnostics?: unknown }).diagnostics,
      );
      if (fromMeta) return fromMeta;
      if (metadata.providerError && typeof metadata.providerError === "object") {
        return sanitizeErrorDiagnostics(metadata.providerError);
      }
      return undefined;
    }
    if (metadata.providerError && typeof metadata.providerError === "object") {
      return sanitizeErrorDiagnostics(metadata.providerError);
    }
    // A newer failure with no safe fields must not expose an older failure.
    if (metadata.error === true) return undefined;
  }
  return undefined;
}
