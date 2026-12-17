import { selectOptionalEntities } from "database/dbSlice";
import {
  pushGate,
  resolveGate,
} from "app/utils/desktopActionGateChannel";
import {
  resolveDialogAgentMode,
} from "chat/dialog/dialogAgentPolicy";
import { BUILTIN_NOLO_AGENT_KEY } from "core/builtinAgents";
import { isDialogRecordKeyForId, parseDialogKey } from "database/dialogKey";
import { getSessionSnapshotForState } from "identity/sessionSource";
import {
  buildActiveMcpDirectoryPrompt,
  MCP_TOOL_NAMES,
  type ActiveMcpConnectionSummary,
  type McpErrorCode,
} from "../../agent-runtime/mcpConnectionSpecs";
import { isPublicRuntimeAgentRef } from "../../agent-runtime/runtimeToolSurface";
import { applyDisabledTools } from "./toolPacks";
import { canonicalizeToolName } from "./toolNameAliases";
import { getToolRequestContext } from "./toolApiClient";

export type McpWebToolName = (typeof MCP_TOOL_NAMES)[number];

export type { ActiveMcpConnectionSummary };
export { buildActiveMcpDirectoryPrompt };

export type McpWebToolConfirmation = {
  token: string;
  title: string;
  body: string;
  connectionId: string;
  toolName: string;
};

export type WebMcpAgentConfigShape = {
  dbKey?: string;
  agentKey?: string;
  userId?: string;
  isPublic?: boolean;
  sharingLevel?: string;
  tools?: unknown[];
  disabledTools?: string[];
};

export type IsWebMcpTurnAllowedArgs = {
  currentUserId?: string | null;
  agentConfig?: WebMcpAgentConfigShape | null;
  agentKey?: string | null;
  dialogAgentMode?: string | null;
};

export type McpWebToolResponse =
  | { ok: true; value: unknown }
  | {
      ok: false;
      error: { code: McpErrorCode | "user_denied" | "forbidden" | "confirmation_expired" | string };
      userMessage?: string;
      actionUrl?: string;
      confirmation?: McpWebToolConfirmation;
    };

export type FetchActiveMcpConnectionSummaryOptions = {
  baseUrl: string;
  token: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
};

export type McpWebToolDeps = {
  fetchImpl?: typeof fetch;
  pushGate?: typeof pushGate;
  resolveGate?: typeof resolveGate;
  confirmTimeoutMs?: number;
  generateGateId?: () => string;
  dialogId?: string | null;
  dialogKey?: string | null;
  agentKey?: string | null;
  agentConfig?: WebMcpAgentConfigShape | null;
  dialogAgentMode?: string | null;
};

const DEFAULT_SUMMARY_TIMEOUT_MS = 1500;
const DEFAULT_CONFIRM_TIMEOUT_MS = 5 * 60 * 1000;
const USER_DENIED_MESSAGE = "用户取消了本次调用。";
const CONFIRMATION_EXPIRED_MESSAGE = "本次操作确认已过期，请重新发起请求并确认。";

const MCP_WEB_TOOL_NAME_SET = new Set<string>(MCP_TOOL_NAMES);

function trimmedString(value: unknown): string {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function isMcpWebToolName(value: unknown): value is McpWebToolName {
  return typeof value === "string" && MCP_WEB_TOOL_NAME_SET.has(value);
}

/**
 * Single source of truth for browser MCP tool admission:
 * - Authenticated user's own private agent (`agentConfig.userId === currentUserId`,
 *   `isPublic !== true`, not public/shared), OR
 * - Built-in `auto` assistant (`agentKey === BUILTIN_NOLO_AGENT_KEY && dialogAgentMode === "auto"`).
 */
export function isWebMcpTurnAllowed(args: IsWebMcpTurnAllowedArgs): boolean {
  const currentUserId = trimmedString(args.currentUserId);
  if (!currentUserId) return false;

  const agentConfig = args.agentConfig ?? undefined;
  const explicitArgKey = trimmedString(args.agentKey);
  const configAgentKey =
    trimmedString(agentConfig?.dbKey) || trimmedString(agentConfig?.agentKey);
  if (explicitArgKey && configAgentKey && explicitArgKey !== configAgentKey) {
    return false;
  }

  const resolvedAgentKey = explicitArgKey || configAgentKey;
  if (!resolvedAgentKey) return false;

  if (
    resolvedAgentKey === BUILTIN_NOLO_AGENT_KEY &&
    args.dialogAgentMode === "auto"
  ) {
    return agentConfig?.sharingLevel !== "shared";
  }

  if (!agentConfig) return false;

  const isPublicOrShared =
    isPublicRuntimeAgentRef(resolvedAgentKey) ||
    agentConfig.isPublic === true ||
    agentConfig.sharingLevel === "public" ||
    agentConfig.sharingLevel === "shared";

  const explicitOwnerId = trimmedString(agentConfig.userId);
  return !isPublicOrShared && explicitOwnerId === currentUserId;
}

/**
 * Removes all MCP meta-tools from an agent tool list (used when a turn is not
 * eligible for web MCP access, even if the agent explicitly declared them).
 */
export function stripMcpWebTools<T>(tools: readonly T[]): T[] {
  return tools.filter((tool) => {
    if (typeof tool !== "string") return true;
    return (
      !MCP_WEB_TOOL_NAME_SET.has(tool) &&
      !MCP_WEB_TOOL_NAME_SET.has(canonicalizeToolName(tool))
    );
  });
}

/**
 * Whitelist projection for model-visible MCP web tool results:
 * never exposes `confirmation` or `confirmationToken` fields.
 */
export function sanitizeMcpWebResultForModel(
  result: McpWebToolResponse,
): McpWebToolResponse {
  if (result && result.ok === true) {
    return {
      ok: true,
      value: result.value,
    };
  }
  const errorCode =
    result &&
    result.ok === false &&
    result.error &&
    typeof result.error.code === "string" &&
    result.error.code.trim()
      ? result.error.code
      : "transport_error";
  return {
    ok: false,
    error: { code: errorCode },
    ...(result && result.ok === false && typeof result.userMessage === "string"
      ? { userMessage: result.userMessage }
      : {}),
    ...(result && result.ok === false && typeof result.actionUrl === "string"
      ? { actionUrl: result.actionUrl }
      : {}),
  };
}

function formatToolResult(payload: McpWebToolResponse) {
  const sanitized = sanitizeMcpWebResultForModel(payload);
  return {
    rawData: sanitized,
    displayData: JSON.stringify(sanitized),
  };
}

function defaultGateId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `mcp-web-confirm-${crypto.randomUUID()}`;
  }
  return `mcp-web-confirm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Lightweight active MCP connection summary fetch for browser chat turns.
 * Fail-closed: returns [] on any timeout, network error, or non-200 response so it
 * never blocks or interrupts normal chat turns.
 */
export async function fetchActiveMcpConnectionSummary(
  options: FetchActiveMcpConnectionSummaryOptions,
): Promise<ActiveMcpConnectionSummary[]> {
  const baseUrl =
    typeof options?.baseUrl === "string"
      ? options.baseUrl.trim().replace(/\/+$/, "")
      : "";
  const token =
    typeof options?.token === "string" ? options.token.trim() : "";
  if (!baseUrl || !token) return [];
  if (options.signal?.aborted) return [];

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") return [];

  const MAX_SETTIMEOUT_MS = 2_147_483_647;
  const timeoutMs =
    typeof options.timeoutMs === "number" &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? Math.min(Math.round(options.timeoutMs), MAX_SETTIMEOUT_MS)
      : DEFAULT_SUMMARY_TIMEOUT_MS;

  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  if (options.signal) {
    options.signal.addEventListener("abort", onExternalAbort, { once: true });
  }
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(
      `${baseUrl}/api/mcp/connections/active-summary`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
        },
        credentials: "same-origin",
        signal: controller.signal,
      },
    );
    if (!response.ok) return [];

    const payload = (await response.json().catch(() => null)) as {
      ok?: unknown;
      value?: { connections?: unknown };
    } | null;
    if (
      !payload ||
      payload.ok !== true ||
      !Array.isArray(payload.value?.connections)
    ) {
      return [];
    }

    const result: ActiveMcpConnectionSummary[] = [];
    for (const entry of payload.value.connections) {
      if (!entry || typeof entry !== "object") continue;
      const item = entry as Record<string, unknown>;
      if (typeof item.id !== "string" || !item.id.trim()) continue;
      if (typeof item.label !== "string" || !item.label.trim()) continue;
      const presetId =
        typeof item.presetId === "string" && item.presetId.trim()
          ? item.presetId.trim()
          : undefined;
      result.push({
        id: item.id,
        label: item.label,
        ...(presetId ? { presetId } : {}),
        managed: Boolean(item.managed),
      });
    }
    return result;
  } catch {
    return [];
  } finally {
    clearTimeout(timeoutId);
    if (options.signal) {
      options.signal.removeEventListener("abort", onExternalAbort);
    }
  }
}

export type ResolveWebTurnMcpInjectionArgs = {
  userId?: string | null;
  token?: string | null;
  baseUrl?: string | null;
  agentKey?: string | null;
  agentConfig?: WebMcpAgentConfigShape | null;
  dialogAgentMode?: string | null;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

export type ResolveWebTurnMcpInjectionResult = {
  tools?: string[];
  directoryPrompt?: string;
};

/**
 * Resolves O(1) MCP meta-tools and directory prompt injection for a browser chat turn.
 * Only activates for authenticated users on their own private agent or the built-in
 * `auto` assistant (`BUILTIN_NOLO_AGENT_KEY`), respecting `disabledTools`.
 */
export async function resolveWebTurnMcpInjection(
  args: ResolveWebTurnMcpInjectionArgs,
): Promise<ResolveWebTurnMcpInjectionResult> {
  const userId = typeof args.userId === "string" ? args.userId.trim() : "";
  const token = typeof args.token === "string" ? args.token.trim() : "";
  const baseUrl = typeof args.baseUrl === "string" ? args.baseUrl.trim() : "";
  if (!userId || !token || !baseUrl) return {};

  const agentConfig = args.agentConfig ?? undefined;
  if (
    !isWebMcpTurnAllowed({
      currentUserId: userId,
      agentConfig,
      agentKey: args.agentKey,
      dialogAgentMode: args.dialogAgentMode,
    })
  ) {
    return {};
  }

  const disabledTools = Array.isArray(agentConfig?.disabledTools)
    ? agentConfig.disabledTools
    : undefined;
  const enabledMcpTools = applyDisabledTools([...MCP_TOOL_NAMES], disabledTools);
  if (enabledMcpTools.length === 0) {
    return {};
  }

  const connections = await fetchActiveMcpConnectionSummary({
    baseUrl,
    token,
    signal: args.signal,
    timeoutMs: args.timeoutMs,
    fetchImpl: args.fetchImpl,
  });
  if (connections.length === 0) {
    return {};
  }

  const existingTools = Array.isArray(agentConfig?.tools)
    ? agentConfig.tools.filter((t): t is string => typeof t === "string")
    : [];
  const tools = applyDisabledTools(
    Array.from(new Set([...existingTools, ...enabledMcpTools])),
    disabledTools,
  );
  const directoryPrompt = buildActiveMcpDirectoryPrompt(connections);
  return {
    tools,
    ...(directoryPrompt ? { directoryPrompt } : {}),
  };
}

function normalizeWebToolErrorResponse(
  data: unknown,
  status: number,
): McpWebToolResponse {
  if (data && typeof data === "object") {
    const record = data as Record<string, unknown>;
    if (record.ok === true) {
      return { ok: true, value: record.value };
    }
    if (
      record.ok === false &&
      record.error &&
      typeof record.error === "object" &&
      typeof (record.error as { code?: unknown }).code === "string"
    ) {
      return record as McpWebToolResponse;
    }
  }
  return {
    ok: false,
    error: {
      code:
        status === 401 || status === 403
          ? "authentication_required"
          : "transport_error",
    },
  };
}

function isValidConfirmationPayload(
  value: unknown,
): value is McpWebToolConfirmation {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.token === "string" &&
    item.token.length > 0 &&
    typeof item.title === "string" &&
    typeof item.body === "string" &&
    typeof item.connectionId === "string" &&
    typeof item.toolName === "string"
  );
}

const CONTROL_OR_WHITESPACE_RE = /[\u0000-\u001f\u007f\s]/;

type ExplicitDialogContext = {
  dialogId: string;
  dialogKey?: string;
};

function normalizeExplicitDialogId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  const trimmed = value.trim();
  if (!trimmed || CONTROL_OR_WHITESPACE_RE.test(trimmed)) return null;
  if (trimmed.includes("-msg-")) return null;
  if (trimmed.startsWith("dialog-")) {
    const identity = parseDialogKey(trimmed);
    const parsedId = identity?.dialogId?.trim();
    if (
      !parsedId ||
      CONTROL_OR_WHITESPACE_RE.test(parsedId) ||
      parsedId.includes("-msg-")
    ) {
      return null;
    }
    return parsedId;
  }
  return trimmed;
}

function resolveExplicitMcpDialogContext(
  deps: McpWebToolDeps | undefined,
  currentUserId: string,
): ExplicitDialogContext | null {
  const hasRawDialogId =
    deps?.dialogId !== undefined && deps?.dialogId !== null;
  const hasRawDialogKey =
    deps?.dialogKey !== undefined && deps?.dialogKey !== null;

  if (!hasRawDialogId && !hasRawDialogKey) {
    return null;
  }

  let parsedDialogIdFromArg: string | null = null;
  if (hasRawDialogId) {
    parsedDialogIdFromArg = normalizeExplicitDialogId(deps?.dialogId);
    if (!parsedDialogIdFromArg) return null;
    if (
      typeof deps?.dialogId === "string" &&
      deps.dialogId.trim().startsWith("dialog-")
    ) {
      const argKeyIdentity = parseDialogKey(deps.dialogId.trim());
      if (!argKeyIdentity || argKeyIdentity.userId !== currentUserId) {
        return null;
      }
    }
  }

  let validatedDialogKey: string | undefined;
  let parsedDialogIdFromKey: string | null = null;
  if (hasRawDialogKey) {
    const rawKey = trimmedString(deps?.dialogKey);
    if (
      !rawKey ||
      CONTROL_OR_WHITESPACE_RE.test(rawKey) ||
      rawKey.includes("-msg-")
    ) {
      return null;
    }
    const parsedKey = parseDialogKey(rawKey);
    if (!parsedKey || parsedKey.userId !== currentUserId) {
      return null;
    }
    const normalizedKeyDialogId = normalizeExplicitDialogId(parsedKey.dialogId);
    if (!normalizedKeyDialogId) return null;
    validatedDialogKey = rawKey;
    parsedDialogIdFromKey = normalizedKeyDialogId;
  }

  if (
    parsedDialogIdFromArg &&
    parsedDialogIdFromKey &&
    parsedDialogIdFromArg !== parsedDialogIdFromKey
  ) {
    return null;
  }

  const dialogId = parsedDialogIdFromArg ?? parsedDialogIdFromKey;
  if (!dialogId) return null;

  return {
    dialogId,
    ...(validatedDialogKey ? { dialogKey: validatedDialogKey } : {}),
  };
}

function resolveLoadedDialogRecord(
  state: unknown,
  currentUserId: string,
  dialogContext: ExplicitDialogContext,
): { valid: boolean; record: Record<string, unknown> | null } {
  const { dialogId, dialogKey } = dialogContext;
  const entities = selectOptionalEntities(state);
  if (!entities || typeof entities !== "object") {
    return dialogKey ? { valid: true, record: null } : { valid: false, record: null };
  }

  if (dialogKey) {
    const record = (entities as Record<string, unknown>)[dialogKey];
    if (!record || typeof record !== "object") {
      return { valid: true, record: null };
    }
    const recordId = trimmedString((record as { id?: unknown }).id);
    if (recordId && recordId !== dialogId) {
      return { valid: false, record: null };
    }
    const recordDbKey = trimmedString((record as { dbKey?: unknown }).dbKey);
    if (recordDbKey && recordDbKey !== dialogKey) {
      return { valid: false, record: null };
    }
    const recordUserId = trimmedString((record as { userId?: unknown }).userId);
    if (recordUserId && recordUserId !== currentUserId) {
      return { valid: false, record: null };
    }
    return { valid: true, record: record as Record<string, unknown> };
  }

  const matches: Record<string, unknown>[] = [];
  for (const key of Object.keys(entities)) {
    if (!isDialogRecordKeyForId(key, dialogId)) continue;
    const parsedKey = parseDialogKey(key);
    if (
      !parsedKey ||
      parsedKey.userId !== currentUserId ||
      parsedKey.dialogId !== dialogId
    ) {
      continue;
    }
    const record = (entities as Record<string, unknown>)[key];
    if (!record || typeof record !== "object") {
      return { valid: false, record: null };
    }
    const recordId = trimmedString((record as { id?: unknown }).id);
    const recordDbKey = trimmedString((record as { dbKey?: unknown }).dbKey);
    const recordUserId = trimmedString((record as { userId?: unknown }).userId);
    if (recordId && recordId !== dialogId) {
      return { valid: false, record: null };
    }
    if (recordDbKey && recordDbKey !== key) {
      return { valid: false, record: null };
    }
    if (recordUserId && recordUserId !== currentUserId) {
      return { valid: false, record: null };
    }
    if (recordId === dialogId || (!recordId && recordDbKey === key)) {
      matches.push(record as Record<string, unknown>);
    } else {
      return { valid: false, record: null };
    }
  }
  if (matches.length !== 1) {
    return { valid: false, record: null };
  }
  return { valid: true, record: matches[0] };
}

function isMcpTurnAuthorizedForExecution(
  capturedState: unknown,
  currentUserId: string,
  deps: McpWebToolDeps | undefined,
  dialogContext: ExplicitDialogContext | null,
): boolean {
  if (!dialogContext) return false;

  const dialogLookup = resolveLoadedDialogRecord(
    capturedState,
    currentUserId,
    dialogContext,
  );
  if (!dialogLookup.valid) return false;
  const dialogRecord = dialogLookup.record;

  const explicitMode = trimmedString(deps?.dialogAgentMode);
  let resolvedDialogAgentMode: string | null = null;
  if (explicitMode) {
    if (dialogRecord && resolveDialogAgentMode(dialogRecord as any) !== explicitMode) {
      return false;
    }
    resolvedDialogAgentMode = explicitMode;
  } else if (dialogRecord) {
    resolvedDialogAgentMode = resolveDialogAgentMode(dialogRecord as any);
  }

  const explicitAgentKey = trimmedString(deps?.agentKey);
  const depConfigKey =
    trimmedString(deps?.agentConfig?.dbKey) ||
    trimmedString(deps?.agentConfig?.agentKey);
  if (explicitAgentKey && depConfigKey && explicitAgentKey !== depConfigKey) {
    return false;
  }

  const resolvedAgentKey = explicitAgentKey || depConfigKey;
  if (!resolvedAgentKey) {
    return false;
  }

  const entities = selectOptionalEntities(capturedState);
  const stateAgentConfig =
    entities && typeof entities === "object"
      ? ((entities as Record<string, unknown>)[resolvedAgentKey] as
          | WebMcpAgentConfigShape
          | undefined)
      : undefined;

  if (
    deps?.agentConfig &&
    stateAgentConfig &&
    resolvedAgentKey !== BUILTIN_NOLO_AGENT_KEY
  ) {
    const stateOwner = trimmedString(stateAgentConfig.userId);
    const depOwner = trimmedString(deps.agentConfig.userId);
    if (stateOwner && depOwner !== stateOwner) {
      return false;
    }
    if (Boolean(deps.agentConfig.isPublic) !== Boolean(stateAgentConfig.isPublic)) {
      return false;
    }
    if (
      trimmedString(deps.agentConfig.sharingLevel) !==
      trimmedString(stateAgentConfig.sharingLevel)
    ) {
      return false;
    }
  }

  const resolvedAgentConfig = deps?.agentConfig ?? stateAgentConfig ?? null;

  return isWebMcpTurnAllowed({
    currentUserId,
    agentConfig: resolvedAgentConfig,
    agentKey: resolvedAgentKey,
    dialogAgentMode: resolvedDialogAgentMode,
  });
}

/**
 * Browser executor for `listMcpConnections` / `listMcpTools` / `callMcpTool`.
 * Pins the request to the captured login session generation and uses the local
 * DesktopActionGateDialog channel when the backend returns `confirmation_required`.
 */
export async function executeMcpWebTool(
  tool: McpWebToolName | string,
  input: unknown,
  thunkApi: any,
  deps?: McpWebToolDeps,
) {
  if (!isMcpWebToolName(tool)) {
    return formatToolResult({ ok: false, error: { code: "invalid_input" } });
  }

  let capturedState: unknown;
  let before: ReturnType<typeof getSessionSnapshotForState>;
  let request: ReturnType<typeof getToolRequestContext>;
  try {
    capturedState = thunkApi.getState();
    before = getSessionSnapshotForState(capturedState);
    request = getToolRequestContext(thunkApi);
  } catch {
    return formatToolResult({ ok: false, error: { code: "placement_unavailable" } });
  }

  if (!before?.activeAccountId || !before.activeToken || !request.token) {
    return formatToolResult({
      ok: false,
      error: { code: "authentication_required" },
    });
  }

  const dialogContext = resolveExplicitMcpDialogContext(
    deps,
    before.activeAccountId,
  );

  if (
    !dialogContext ||
    !isMcpTurnAuthorizedForExecution(
      capturedState,
      before.activeAccountId,
      deps,
      dialogContext,
    )
  ) {
    return formatToolResult({
      ok: false,
      error: { code: "forbidden" },
    });
  }

  const dialogId = dialogContext.dialogId;

  const baseUrl = request.baseUrl.replace(/\/+$/, "");
  const token = request.token;

  const isCurrent = () => {
    try {
      const after = getSessionSnapshotForState(thunkApi.getState());
      const target = getToolRequestContext(thunkApi);
      return (
        after?.activeAccountId === before.activeAccountId &&
        after.activeToken === before.activeToken &&
        after.sessionGeneration === before.sessionGeneration &&
        target.baseUrl.replace(/\/+$/, "") === baseUrl
      );
    } catch {
      return false;
    }
  };

  const fetchImpl = deps?.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    return formatToolResult({ ok: false, error: { code: "transport_error" } });
  }

  const postWebTool = async (body: Record<string, unknown>) => {
    const response = await fetchImpl(`${baseUrl}/api/mcp/web-tool`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      credentials: "same-origin",
      ...(thunkApi?.signal ? { signal: thunkApi.signal } : {}),
      body: JSON.stringify(body),
    });
    const parsed = await response.json().catch(() => null);
    return normalizeWebToolErrorResponse(parsed, response.status);
  };

  try {
    const firstResult = await postWebTool({
      tool,
      input,
      ...(dialogId ? { dialogId } : {}),
    });

    if (!isCurrent()) {
      return formatToolResult({
        ok: false,
        error: { code: "authentication_required" },
      });
    }

    if (
      firstResult.ok === false &&
      firstResult.error.code === "confirmation_required" &&
      isValidConfirmationPayload(firstResult.confirmation)
    ) {
      const confirmation = firstResult.confirmation;
      const signal: AbortSignal | undefined = thunkApi?.signal;
      if (signal?.aborted) {
        return formatToolResult({
          ok: false,
          error: { code: "user_denied" },
          userMessage: USER_DENIED_MESSAGE,
        });
      }

      const pushGateImpl = deps?.pushGate ?? pushGate;
      const resolveGateImpl = deps?.resolveGate ?? resolveGate;
      const gateId = deps?.generateGateId?.() ?? defaultGateId();
      const confirmTimeoutMs =
        deps?.confirmTimeoutMs ?? DEFAULT_CONFIRM_TIMEOUT_MS;

      const decision = await new Promise<"approve" | "cancel">((resolve) => {
        let settled = false;
        let timeoutId: ReturnType<typeof setTimeout> | undefined;

        const finish = (
          outcome: "approve" | "cancel",
          shouldClearGate: boolean,
        ) => {
          if (settled) return;
          settled = true;
          if (timeoutId !== undefined) clearTimeout(timeoutId);
          if (signal) signal.removeEventListener("abort", onAbort);
          if (shouldClearGate) {
            void Promise.resolve(
              resolveGateImpl(gateId, { decision: "cancel" }),
            ).catch(() => {});
          }
          resolve(outcome);
        };

        const onAbort = () => finish("cancel", true);

        if (signal) {
          signal.addEventListener("abort", onAbort, { once: true });
        }

        if (confirmTimeoutMs > 0 && Number.isFinite(confirmTimeoutMs)) {
          timeoutId = setTimeout(
            () => finish("cancel", true),
            Math.min(Math.round(confirmTimeoutMs), 2_147_483_647),
          );
        }

        pushGateImpl(
          {
            id: gateId,
            kind: "confirm",
            title: confirmation.title,
            body: confirmation.body,
            payload: {
              action: "mcp_web_confirmation",
              connectionId: confirmation.connectionId,
              toolName: confirmation.toolName,
            },
          },
          {
            kind: "local",
            resolve: async (options) => {
              if (settled) return true;
              if (options.decision === "approve" && !isCurrent()) {
                finish("cancel", false);
                return true;
              }
              finish(
                options.decision === "approve" ? "approve" : "cancel",
                false,
              );
              return true;
            },
          },
        );
      });

      if (!isCurrent()) {
        return formatToolResult({
          ok: false,
          error: { code: "authentication_required" },
        });
      }

      if (decision !== "approve") {
        return formatToolResult({
          ok: false,
          error: { code: "user_denied" },
          userMessage: USER_DENIED_MESSAGE,
        });
      }

      const confirmedResult = await postWebTool({
        tool,
        input,
        ...(dialogId ? { dialogId } : {}),
        confirmed: true,
        confirmationToken: confirmation.token,
      });

      if (!isCurrent()) {
        return formatToolResult({
          ok: false,
          error: { code: "authentication_required" },
        });
      }

      if (
        confirmedResult.ok === false &&
        confirmedResult.error.code === "confirmation_required"
      ) {
        void Promise.resolve(
          resolveGateImpl(gateId, { decision: "cancel" }),
        ).catch(() => {});
        return formatToolResult({
          ok: false,
          error: { code: "confirmation_expired" },
          userMessage: CONFIRMATION_EXPIRED_MESSAGE,
        });
      }

      return formatToolResult(confirmedResult);
    }

    return formatToolResult(firstResult);
  } catch {
    if (!isCurrent()) {
      return formatToolResult({
        ok: false,
        error: { code: "authentication_required" },
      });
    }
    if (thunkApi?.signal?.aborted) {
      return formatToolResult({ ok: false, error: { code: "cancelled" } });
    }
    return formatToolResult({ ok: false, error: { code: "transport_error" } });
  }
}
