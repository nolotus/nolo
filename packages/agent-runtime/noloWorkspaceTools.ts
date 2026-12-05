import { LIST_AGENTS_KEYS_SCHEMA, normalizeListAgentsKeys } from "core/listAgentsKeys";
import { isEmptyListAgentsFragmentRequest } from "core/listAgentsFragment";
import { MCP_LIST_TOOLS_INPUT_SCHEMA, MCP_CALL_TOOL_INPUT_SCHEMA } from "./mcpConnectionSpecs";
import { isRecord } from "core/isRecord";
import { asOptionalFiniteNumber } from "core/optionalNumber";
import { asOptionalTrimmedString } from "core/optionalString";
import { asRecordOrEmpty } from "core/recordOrEmpty";
import { asNonEmptyStringArray } from "core/stringArray";
import {
  dialogIdFromKey,
  isSupportedDialogId,
  parseDialogPathIdentity,
  splitDialogKeyIdentity,
} from "core/dialogKeyIdentity";
import { DEFAULT_READ_DIALOG_MAX_RESPONSE_CHARS } from "./dialogReadProjection";

export const NOLO_WORKSPACE_TOOL_NAMES = [
  "listMcpConnections", "listMcpTools", "callMcpTool",
  "listDialogs",
  "readDialog",
  "queryDialogsBySubjectRef",
  "deleteDialogs",
  "listAgents",
  "readAgent",
  "listSpaces",
  "readSpace",
  "readDoc",
  "readSkillDoc",
  "loadSkill",
  "listTables",
  "agentResource",
  "queryTableRows",
  "cliWhoami",
  "cliDoctor",
  "list_cloud_resources",
  "cloud_probe",
  "cloud_exec",
] as const;

export const SERVER_ONLY_NOLO_WORKSPACE_TOOL_NAMES = [
  "list_cloud_resources",
  "cloud_probe",
  "cloud_exec",
] as const;
export type ServerOnlyNoloWorkspaceToolName = typeof SERVER_ONLY_NOLO_WORKSPACE_TOOL_NAMES[number];

const SERVER_ONLY_NOLO_WORKSPACE_TOOL_NAME_SET = new Set<string>(SERVER_ONLY_NOLO_WORKSPACE_TOOL_NAMES);

export function isServerOnlyNoloWorkspaceTool(name: string): boolean {
  return SERVER_ONLY_NOLO_WORKSPACE_TOOL_NAME_SET.has(name);
}

// Cloud tools require server authority/persistence; never advertise or execute via CLI or desktop.
export const CLI_NOLO_WORKSPACE_TOOL_NAMES = NOLO_WORKSPACE_TOOL_NAMES.filter(
  name => !isServerOnlyNoloWorkspaceTool(name),
);

/**
 * Filter tool names for client/local runtimes (CLI and Desktop).
 * Excludes server-only tools so client runtimes never declare schemas for tools without local executors.
 */
export function filterClientNoloWorkspaceToolNames(toolNames?: string[]): string[] {
  if (!toolNames) return CLI_NOLO_WORKSPACE_TOOL_NAMES.filter(name => !["listMcpConnections", "listMcpTools", "callMcpTool"].includes(name));
  return toolNames.filter(name => !isServerOnlyNoloWorkspaceTool(name));
}

export type NoloWorkspaceToolName = typeof NOLO_WORKSPACE_TOOL_NAMES[number];

export const NOLO_WORKSPACE_TOOL_PROMPT =
  "Nolo workspace tools: listDialogs/readDialog/queryDialogsBySubjectRef for dialogs; listAgents/readAgent for agent config and delegation with runnable agentKey; listSpaces/readSpace for spaces; readDoc for docs; loadSkill to activate skills; listTables/queryTableRows for tables; cliWhoami/cliDoctor for CLI status; list_cloud_resources/cloud_probe for cloud resources and readiness; cloud_exec for audited execution of a task on an owned cloud resource. deleteDialogs requires confirmation.";

const NOLO_WORKSPACE_TOOL_NAME_SET = new Set<string>(NOLO_WORKSPACE_TOOL_NAMES);
/**
 * Cloud tools declare closed object schemas: unknown or credential-shaped fields
 * are rejected by the schema itself, never parsed and discarded downstream.
 */
const CLOSED_OBJECT_SCHEMA_TOOL_NAMES = new Set<string>([
  "list_cloud_resources",
  "cloud_probe",
  "cloud_exec",
]);
function stringToolParam(description: string) {
  return { type: "string", description };
}

export function isNoloWorkspaceToolName(toolName: unknown): toolName is NoloWorkspaceToolName {
  return typeof toolName === "string" && NOLO_WORKSPACE_TOOL_NAME_SET.has(toolName);
}

export function filterNoloWorkspaceToolNames(toolNames?: string[]) {
  return (toolNames ?? []).filter(isNoloWorkspaceToolName);
}

/**
 * readDialog / listAgents 的 description 与 `packages/ai/tools/noloWorkspaceReadTools.ts`
 * 中的同名 schema 保持逐字同步（R-005 对齐）。两处不抽共享常量：ai 与 agent-runtime
 * 已互相 import，再为一段字符串新增跨包依赖会把重图（app/identity 等）拖进本包的
 * 运行时模块，得不偿失；措辞改动必须同时改两处。
 */
export const READ_DIALOG_TOOL_DESCRIPTION =
  "Read a persisted dialog (meta + messages) by full dbKey (dialog-<userId>-<id>) or dialog URL; use listDialogs when unclear. A bare id only resolves for the currently logged-in user — pass user/server. For runs, do not poll a running dialog's full transcript: prefer controlAgentRun, else mode=\"status\" for a compact snapshot; read the transcript only after done/failed/cancelled. Responses are budgeted: reasoning_content, tool_calls, tool results and metadata are head-truncated (truncated, messagesTotal/messagesReturned, omittedChars). For review or verification take diffs from the worktree instead of the full transcript.";

/** 与 `packages/ai/tools/noloWorkspaceReadTools.ts` 的 listAgents description 逐字同步，见上。 */
export const LIST_AGENTS_TOOL_DESCRIPTION =
  "Default scope='all': dedupe own/favorites + marketplace. scope='public': shared/marketplace only; check billingSource for credits. Copy runnable agentKey verbatim into startAgentRun, never infer from display name. planningRecommendation incl. requiresPaidApproval advises, never authorizes. availabilityStatus/availabilityReason/nextAvailableAt advisory, not gates (unavailableCount). Same-batch unknown-credential fan-out is guarded; sharing a credential alone is not a dependency. allowUnknownCredential only if credentials are confirmed independent. Use agentKeys only to recheck known candidates; never instead of the initial full-pool scan.";

export function buildNoloWorkspaceOpenAiTools(args: { toolNames?: string[] }) {
  const toolNames = new Set(args.toolNames ?? []);
  const tools: Array<Record<string, unknown>> = [];
  function add(name: NoloWorkspaceToolName, description: string, properties: Record<string, unknown>, required: string[] = []) {
    if (!toolNames.has(name)) return;
    tools.push({
      type: "function",
      function: {
        name,
        description,
        // Responses otherwise normalizes optional selectors into required fields.
        ...(name === "loadSkill" ? { strict: false } : {}),
        parameters: {
          type: "object",
          properties,
          ...(CLOSED_OBJECT_SCHEMA_TOOL_NAMES.has(name) ? { additionalProperties: false } : {}),
          ...(required.length ? { required } : {}),
        },
      },
    });
  }

  add("listDialogs", "List the current user's dialogs in the Nolo workspace.", {
    limit: { type: "integer", description: "Maximum dialogs to return." },
    space: stringToolParam("Optional space id or URL."),
  });
  add("readDialog", READ_DIALOG_TOOL_DESCRIPTION, {
    dialog: stringToolParam("Dialog dbKey (dialog-<userId>-<id>), dialog URL, or bare id (resolved against user/current account)."),
    mode: {
      type: "string",
      enum: ["full", "status"],
      description: "full (default) returns meta + messages; status returns a compact run snapshot (status/checkpoint/tools/files/error) without the transcript — prefer it when you only need to know whether an agent run is still active or how it ended.",
    },
    limit: { type: "integer", description: "Max messages to return in mode=full, newest first. Omit for the complete transcript; a small limit can hide earlier tool calls. Ignored in mode=status." },
    user: stringToolParam("Owner userId for a bare dialog id (e.g. a child run started by another account). Ignored when dialog is a dbKey or URL."),
    server: stringToolParam("Optional server base URL to read from, e.g. when the dialog lives on another machine's nolo server."),
  }, ["dialog"]);
  add("queryDialogsBySubjectRef", "Query persisted dialog evidence by a generic dialog.subjectRefs target.", {
    rowDbKey: stringToolParam("Optional alias for subjectKind=table-row, subjectId=<rowDbKey>, subjectRole=task."),
    subjectKind: stringToolParam("Subject ref kind (e.g. table-row, page, file, commit, artifact)."),
    subjectId: stringToolParam("Subject ref id."),
    subjectRole: stringToolParam("Optional subject ref role."),
    limit: { type: "integer", description: "Maximum matching dialog summaries to return." },
    status: stringToolParam("Optional dialog status filter (running, done, failed)."),
    checkpointStatus: stringToolParam("Optional runtimeCheckpoint.status filter."),
    hasArtifacts: { type: "boolean", description: "When true, only return dialogs with artifact evidence." },
    excludeDialogId: stringToolParam("Optional dialog id to exclude from results."),
  });
  add("deleteDialogs", "Find and delete dialogs by title/id/dbKey. Preview matches and wait for user confirmation before deleting.", {
    query: stringToolParam("Dialog title/id/dbKey search text."),
    matchMode: {
      type: "string",
      enum: ["contains", "exact", "prefix", "dialogId"],
      description: "Matching mode. Default contains.",
    },
    confirmedDialogIds: {
      type: "array",
      items: { type: "string" },
      description: "Confirmed dialog ids or dbKeys to delete.",
    },
  }, ["query"]);
  add("listAgents", LIST_AGENTS_TOOL_DESCRIPTION, {
    query: stringToolParam("Case-insensitive substring: name/model/provider/handle/agentKey."),
    agentKeys: LIST_AGENTS_KEYS_SCHEMA,
    scope: { type: "string", enum: ["all", "public"], description: "all (default) or public only." },
    verbose: { type: "boolean", description: "Full safe-summary details when supported." },
    compact: { type: "boolean", description: "Compact selection/admission fields; omit verbose text." },
    limit: { type: "number", description: "Page size." },
    offset: { type: "number", description: "Candidate offset." },
    fragmentOffset: { type: "integer", description: "Oversized: 0 then nextFragmentOffset; same offset, filters, fragmentAgentKey and returned fragmentDigest." },
    fragmentAgentKey: stringToolParam("Exact oversized response agentKey."),
    fragmentDigest: stringToolParam("First-fragment SHA-256; required later to detect changes."),
    space: stringToolParam("Space ID or URL."),
  });
  add("readAgent", "Read one agent's full config by exact agentKey returned by listAgents (agent-<userId>-<id> or agent-pub-<id>); do not use the display name.", {
    agent: stringToolParam("Exact agentKey from listAgents (preferred; copy verbatim; plain id or URL are compatibility fallbacks)."),
  }, ["agent"]);
  add("listSpaces", "List joined spaces in the Nolo workspace.", {});
  add("readSpace", "Read one space in the Nolo workspace.", {
    space: stringToolParam("Space id or URL."),
    contentKey: stringToolParam("Optional content key inside the space."),
    brief: { type: "boolean", description: "Return brief output when supported." },
  }, ["space"]);
  add("readDoc", "Read one normal doc/page in the Nolo workspace.", {
    doc: stringToolParam("Doc/page key."),
  }, ["doc"]);
  add("readSkillDoc", "Read one skill doc in the Nolo workspace.", {
    doc: stringToolParam("Skill doc/page key."),
  }, ["doc"]);
  add("loadSkill", "Return full skill instructions inline. Use legacy name alone (lists skills if missing), or one exact source without name: space+dbKey, builtin+slug, project+projectBinding+relativePath. Do not mix selectors. Server: space/builtin; CLI/desktop: builtin/project.", {
    name: stringToolParam("Legacy discovery name only."),
    source: {
      type: "string",
      enum: ["space", "builtin", "project"],
      description: "Exact source; omit name.",
    },
    dbKey: stringToolParam("Space skill document dbKey."),
    slug: stringToolParam("Builtin skill slug."),
    projectBinding: stringToolParam("Project: authorized absolute root matching executor cwd."),
    relativePath: stringToolParam("Project-relative SKILL.md under .agents/skills/."),
    assetPath: stringToolParam("Optional bundled resource path inside the skill dir (e.g. references/guide.md, scripts/check.sh)."),
  });
  add("listTables", "List tables in the current user scope or an optional space scope.", {
    limit: { type: "integer", description: "Maximum tables to return." },
    space: stringToolParam("Optional space id or URL."),
    titleQuery: stringToolParam("Optional case-insensitive title substring."),
    purpose: stringToolParam("Optional purpose value such as agent_eval_workbench."),
  });
  add("agentResource", "Access an authorized Table, Page or Attachment in this server. Updates require a revision and mutation ID. A reference never grants access.", {
    ref: { type: "object", properties: {
      kind: { type: "string", enum: ["table", "table_row", "page", "attachment"] },
      id: { type: "string" }, tenantId: { type: "string" }, tableId: { type: "string" },
      spaceId: { type: "string" }, authorityServer: { type: "string" }, authorityEpoch: { type: "string" },
    }, required: ["kind", "id"], additionalProperties: false },
    operation: { type: "string", enum: ["describe", "get", "query", "insert", "update", "upsert", "read", "append", "replace"] },
    input: { type: "object", description: "Operation arguments (e.g. expectedRevision, mutationId, changes, or markdown)." },
  }, ["ref", "operation"]);
  add("queryTableRows", "Query rows from a Nolo table.", {
    table: stringToolParam("Table id or meta key."),
    limit: { type: "integer", description: "Optional row limit." },
    row: stringToolParam("Optional row id or row db key."),
    output: stringToolParam("Optional output format such as json, jsonl, or items."),
  }, ["table"]);
  add("cliWhoami", "Show the current Nolo CLI login state.", {});
  add("cliDoctor", "Show Nolo CLI doctor diagnostics.", {});
  add("list_cloud_resources", "List cloud resources you may use (your own connections plus any shared with you). Never outputs credentials.", {
    ownerKind: {
      type: "string",
      enum: ["user", "space"],
      description: "Scope selector. user (default) = everything you may use; space = only connections in one Space you belong to.",
    },
    spaceId: stringToolParam("Required when ownerKind is space."),
    platformId: stringToolParam("Optional cloud platform filter (e.g. docker, cloudflare, gcp)."),
  });
  add("cloud_probe", "Probe read-only connectivity and readiness of a cloud resource. Never accepts credential parameters.", {
    resourceId: stringToolParam("Target cloud resource ID to probe."),
  }, ["resourceId"]);
  add("cloud_exec", "Execute a shell task on an owned cloud resource through the server execution gate (authorization → capability → idempotent single-flight → audit → adapter). Never accepts credential parameters; refusals come back as { status: \"blocked\", reasonCode } instead of throwing.", {
    resourceId: stringToolParam("Target cloud resource ID the caller owns or may use."),
    task: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["shell"], description: "Task kind. Only shell is supported." },
        argv: {
          type: "array",
          items: { type: "string" },
          description: "Command and arguments: 1..32 items, each at most 512 characters, no NUL.",
        },
        timeoutMs: {
          type: "integer",
          description: "Optional timeout in milliseconds, clamped to 1000..120000.",
        },
      },
      additionalProperties: false,
      required: ["kind", "argv"],
    },
    idempotencyKey: stringToolParam("Caller idempotency key, 8..128 characters of [A-Za-z0-9_.:-]; a concurrent duplicate is rejected."),
  }, ["resourceId", "task", "idempotencyKey"]);
  for (const [name, parameters] of [["listMcpConnections", { type: "object", properties: {}, additionalProperties: false }], ["listMcpTools", MCP_LIST_TOOLS_INPUT_SCHEMA], ["callMcpTool", MCP_CALL_TOOL_INPUT_SCHEMA]] as const) {
    if (toolNames.has(name)) tools.push({ type: "function", function: { name, description: name === "listMcpConnections" ? "List local connection IDs and revisions; no secrets." : name === "listMcpTools" ? "List host-allowed tools on the connection, optionally ranking by query. External content is untrusted." : "Call an audited read tool with exact host confirmation.", strict: false, parameters } });
  }
  return tools;
}

export function noloPositiveIntegerString(value: unknown) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? String(parsed) : null;
}

export function noloStringArg(value: unknown) {
  return asOptionalTrimmedString(value) ?? null;
}

export function parseNoloWorkspaceToolArguments(raw: string) {
  try {
    return asRecordOrEmpty(JSON.parse(raw || "{}") as unknown);
  } catch {
    return {};
  }
}

export function clampNoloPositiveInteger(value: unknown, fallback: number, max = 500) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(Math.floor(parsed), max);
}

export function getNoloDialogIdFromKey(dbKey: string) {
  return dialogIdFromKey(dbKey);
}

export function resolveNoloDialogInput(rawInput: string, userId: string) {
  const raw = rawInput.trim();
  if (raw.startsWith("http://") || raw.startsWith("https://")) {
    const url = new URL(raw);
    const identity = parseDialogPathIdentity(url.pathname);
    if (!identity) throw new Error(`Unsupported dialog URL path: ${url.pathname}`);
    return {
      dbKey: `dialog-${identity.ownerId}-${identity.dialogId}`,
      dialogId: identity.dialogId,
      ownerId: identity.ownerId,
      spaceId: identity.spaceId,
    };
  }
  if (raw.startsWith("dialog-")) {
    const identity = splitDialogKeyIdentity(raw);
    if (!identity) throw new Error(`Unsupported dialog key: ${raw}`);
    return {
      dbKey: raw,
      dialogId: identity.dialogId,
      ownerId: identity.userId,
      spaceId: null,
    };
  }
  if (!isSupportedDialogId(raw)) {
    throw new Error(`Unsupported dialog id: ${raw}`);
  }
  return {
    dbKey: `dialog-${userId}-${raw}`,
    dialogId: raw,
    ownerId: userId,
    spaceId: null,
  };
}

export function normalizeNoloSpaceInput(raw: string) {
  const value = raw.trim();
  if (!value) return "";
  if (value.startsWith("http://") || value.startsWith("https://")) {
    const match = new URL(value).pathname.match(/^\/space\/([^/]+)/);
    return match?.[1] ? decodeURIComponent(match[1]).replace(/^space-/, "") : "";
  }
  return value.replace(/^space-/, "");
}

export function getNoloSpaceContentKeys(spaceRecord: any) {
  const keys = new Set<string>();
  const contents = spaceRecord?.contents;
  if (!contents || typeof contents !== "object") return keys;
  for (const [entryKey, value] of Object.entries(contents)) {
    keys.add(entryKey);
    if (isRecord(value)) {
      const contentKey = asOptionalTrimmedString(value.contentKey);
      if (contentKey) {
        keys.add(contentKey);
      }
    }
  }
  return keys;
}

export function getNoloComparableUpdatedAt(record: any) {
  const raw = record?.updatedAt ?? record?.updated_at ?? record?.createdAt ?? record?.created;
  const asNumber = asOptionalFiniteNumber(raw);
  if (asNumber !== undefined) return asNumber;
  if (typeof raw === "string") return Date.parse(raw) || 0;
  return 0;
}

export type NoloSubjectRef = {
  kind: string;
  id: string;
  role?: string;
};

function normalizeNoloSubjectKind(kind: string) {
  return kind === "tableRow" ? "table-row" : kind;
}

function normalizeNoloSubjectRef(value: unknown): NoloSubjectRef | null {
  if (!isRecord(value)) return null;
  const kindRaw = asOptionalTrimmedString(value.kind);
  const kind = kindRaw ? normalizeNoloSubjectKind(kindRaw) : "";
  const id = asOptionalTrimmedString(value.id) ?? "";
  if (!kind || !id) return null;
  const role = asOptionalTrimmedString(value.role) ?? "";
  return {
    kind,
    id,
    ...(role ? { role } : {}),
  };
}

export function buildNoloSubjectRefQueryTarget(args: Record<string, any>): NoloSubjectRef | null {
  const rowDbKey = noloStringArg(args.rowDbKey ?? args.row ?? args.taskRowDbKey);
  const subjectKind = noloStringArg(args.subjectKind ?? args.kind) ?? (rowDbKey ? "table-row" : null);
  const subjectId = noloStringArg(args.subjectId ?? args.id) ?? rowDbKey;
  const subjectRole = noloStringArg(args.subjectRole ?? args.role) ?? (rowDbKey ? "task" : null);
  if (!subjectKind || !subjectId) return null;
  return {
    kind: normalizeNoloSubjectKind(subjectKind),
    id: subjectId,
    ...(subjectRole ? { role: subjectRole } : {}),
  };
}
function extractNoloDialogSubjectRefs(dialog: unknown): NoloSubjectRef[] {
  if (!isRecord(dialog) || !Array.isArray(dialog.subjectRefs)) return [];
  return dialog.subjectRefs
    .map(normalizeNoloSubjectRef)
    .filter((ref): ref is NoloSubjectRef => Boolean(ref));
}

function noloDialogMatchesSubjectRef(dialog: unknown, target: NoloSubjectRef) {
  const normalizedTarget = normalizeNoloSubjectRef(target);
  if (!normalizedTarget) return false;
  return extractNoloDialogSubjectRefs(dialog).some(
    (ref) => ref.kind === normalizedTarget.kind && ref.id === normalizedTarget.id
  );
}

function noloArtifactCount(value: unknown) {
  if (Array.isArray(value)) return value.length;
  if (isRecord(value)) return Object.keys(value).length > 0 ? 1 : 0;
  return value ? 1 : 0;
}

function summarizeNoloDialogSubjectRefEvidence(dialog: any, target: NoloSubjectRef) {
  const dialogKey = asOptionalTrimmedString(dialog?.dbKey) ?? "";
  const checkpoint = asRecordOrEmpty(dialog?.runtimeCheckpoint);
  const matchedSubjectRefs = extractNoloDialogSubjectRefs(dialog).filter(
    (ref) => ref.kind === normalizeNoloSubjectKind(target.kind) && ref.id === target.id
  );
  const lastToolNames = asNonEmptyStringArray(checkpoint.lastToolNames);
  const artifactCount = noloArtifactCount(dialog?.artifacts);

  return {
    dialogId:
      asOptionalTrimmedString(dialog?.dialogId) ??
      asOptionalTrimmedString(dialog?.id) ??
      (dialogKey ? getNoloDialogIdFromKey(dialogKey) : null),
    dialogKey: dialogKey || null,
    title: asOptionalTrimmedString(dialog?.title) ?? null,
    status: asOptionalTrimmedString(dialog?.status) ?? null,
    checkpointStatus: asOptionalTrimmedString(checkpoint.status) ?? null,
    updatedAt:
      typeof dialog?.updatedAt === "string" || typeof dialog?.updatedAt === "number"
        ? dialog.updatedAt
        : null,
    hasArtifacts: artifactCount > 0,
    artifactCount,
    subjectRefs: matchedSubjectRefs,
    lastToolNames,
  };
}

export function normalizeNoloExcludeDialogIds(value: unknown) {
  const rawValues = Array.isArray(value) ? value : [value];
  const ids = new Set<string>();
  for (const rawValue of rawValues) {
    if (typeof rawValue !== "string") continue;
    const trimmed = rawValue.trim();
    if (!trimmed) continue;
    ids.add(trimmed);
    if (trimmed.startsWith("dialog-")) {
      ids.add(getNoloDialogIdFromKey(trimmed));
    }
  }
  return [...ids];
}

function getNoloDialogIdentityValues(dialog: unknown) {
  if (!isRecord(dialog)) return [];
  const values = new Set<string>();
  for (const rawValue of [dialog.dialogId, dialog.id, dialog.dbKey]) {
    if (typeof rawValue !== "string") continue;
    const trimmed = rawValue.trim();
    if (!trimmed) continue;
    values.add(trimmed);
    if (trimmed.startsWith("dialog-")) {
      values.add(getNoloDialogIdFromKey(trimmed));
    }
  }
  return [...values];
}

function filterNoloDialogsByExcludedIds(dialogs: any[], excludeDialogIds?: unknown) {
  const excluded = new Set(normalizeNoloExcludeDialogIds(excludeDialogIds));
  if (excluded.size === 0) return dialogs;
  return dialogs.filter((dialog) =>
    getNoloDialogIdentityValues(dialog).every((value) => !excluded.has(value))
  );
}

export function filterNoloDialogSubjectRefEvidence(args: {
  dialogs: any[];
  target: NoloSubjectRef;
  limit: number;
  status?: string | null;
  checkpointStatus?: string | null;
  hasArtifacts?: boolean | null;
  excludeDialogIds?: unknown;
}) {
  // Single pass: filter by excluded ids and subject ref
  const matched: any[] = [];
  for (const dialog of filterNoloDialogsByExcludedIds(args.dialogs, args.excludeDialogIds)) {
    if (noloDialogMatchesSubjectRef(dialog, args.target)) {
      matched.push(dialog);
    }
  }
  // Sort dialogs by updatedAt descending
  matched.sort((left, right) => getNoloComparableUpdatedAt(right) - getNoloComparableUpdatedAt(left));
  // Single pass: map and apply all filters
  const evidence: Array<{
    dialogId: string | null;
    dialogKey: string | null;
    title: string | null;
    status: string | null;
    checkpointStatus: string | null;
    updatedAt: string | number | null;
    hasArtifacts: boolean;
    artifactCount: number;
    subjectRefs: Array<{ kind: string; id: string; role?: string }>;
    lastToolNames: string[];
  }> = [];
  for (const dialog of matched) {
    const entry = summarizeNoloDialogSubjectRefEvidence(dialog, args.target);
    if (args.status && entry.status !== args.status) continue;
    if (args.checkpointStatus && entry.checkpointStatus !== args.checkpointStatus) continue;
    if (args.hasArtifacts != null && entry.hasArtifacts !== args.hasArtifacts) continue;
    evidence.push(entry);
  }
  return evidence.slice(0, args.limit);
}

export function verifyNoloDialogSubjectRefQuery(
  dialogs: any[],
  target: NoloSubjectRef,
  options: { excludeDialogIds?: unknown } = {},
) {
  const checkedDialogs = filterNoloDialogsByExcludedIds(dialogs, options.excludeDialogIds);
  const unmatchedDialogs: Array<{
    dialogId: string | null;
    dialogKey: string | null;
    subjectRefs: NoloSubjectRef[];
  }> = [];
  for (const dialog of checkedDialogs) {
    if (noloDialogMatchesSubjectRef(dialog, target)) continue;
    unmatchedDialogs.push({
      dialogId:
        asOptionalTrimmedString(dialog?.dialogId) ??
        asOptionalTrimmedString(dialog?.id) ??
        (typeof dialog?.dbKey === "string"
          ? getNoloDialogIdFromKey(dialog.dbKey)
          : null),
      dialogKey: asOptionalTrimmedString(dialog?.dbKey) ?? null,
      subjectRefs: extractNoloDialogSubjectRefs(dialog),
    });
  }
  const reason = unmatchedDialogs.length > 0 ? "unmatched_results" : "ok";
  return {
    ok: reason === "ok",
    reason,
    target,
    returnedCount: checkedDialogs.length,
    matchedCount: checkedDialogs.length - unmatchedDialogs.length,
    unmatchedCount: unmatchedDialogs.length,
    unmatchedDialogs,
  };
}

export function normalizeNoloDocReadArgs(args: Record<string, any>) {
  const id = args.id ?? args.doc ?? args.docKey ?? args.pageKey ?? args.key;
  return id == null ? args : { ...args, id };
}

export function buildNoloTableQueryRequest(args: Record<string, any>, currentUserId?: string | null) {
  const tableInput = noloStringArg(args.table ?? args.metaKey);
  if (!tableInput) return null;
  const tableMetaParts = tableInput.startsWith("meta-")
    ? tableInput.split("-")
    : [];
  const tenantId = args.tenantId
    ?? (tableMetaParts.length >= 3 ? tableMetaParts[1] : currentUserId);
  const tableId = args.tableId
    ?? (tableMetaParts.length >= 3 ? tableMetaParts.slice(2).join("-") : tableInput);
  const filters: Record<string, unknown> = {
    ...asRecordOrEmpty(args.filters),
  };
  const row = noloStringArg(args.row ?? args.rowId);
  if (row) {
    if (row.startsWith("row-")) filters.dbKey = row;
    else filters.rowId = row;
  }
  return {
    tenantId,
    tableId,
    filters,
    columns: args.columns,
    limit: args.limit ?? (row ? 1 : 20),
    offset: args.offset,
    includeBaseFields: args.includeBaseFields,
    sortBy: args.sortBy ?? "updatedAt",
    sortOrder: args.sortOrder === "asc" ? "asc" : "desc",
  };
}

export function buildNoloWorkspaceCommandArgs(call: { name: string; arguments: string }) {
  const args = parseNoloWorkspaceToolArguments(call.arguments);
  switch (call.name) {
    case "listDialogs": {
      const cliArgs = ["dialog", "list"];
      const limit = noloPositiveIntegerString(args.limit);
      const space = noloStringArg(args.space);
      if (limit) cliArgs.push("--limit", limit);
      if (space) cliArgs.push("--space", space);
      return cliArgs;
    }
    case "readDialog": {
      const dialog = noloStringArg(args.dialog ?? args.dialogId ?? args.id);
      if (!dialog) throw new Error("readDialog requires dialog.");
      const mode = noloStringArg(args.mode);
      if (mode && mode !== "full" && mode !== "status") {
        throw new Error(`readDialog mode must be "full" or "status", got "${mode}".`);
      }
      const statusMode = mode === "status";
      const cliArgs = ["dialog", statusMode ? "status" : "read", dialog];
      const limit = statusMode ? null : noloPositiveIntegerString(args.limit);
      if (limit) cliArgs.push(limit);
      if (!statusMode) {
        // Agent bridge 必须让子进程在打印前完成预算裁剪（共享 dialogReadProjection
        // seam），父进程不先收全量 stdout 再截；人工 `nolo dialog read` 不带该
        // flag，保留完整导出。
        cliArgs.push("--max-response-chars", String(DEFAULT_READ_DIALOG_MAX_RESPONSE_CHARS));
      }
      const user = noloStringArg(args.user ?? args.userId ?? args.owner);
      if (user) cliArgs.push("--user", user);
      const server = noloStringArg(args.server ?? args.serverBase ?? args.serverUrl);
      if (server) cliArgs.push("--server", server);
      return cliArgs;
    }
    case "queryDialogsBySubjectRef": {
      const target = buildNoloSubjectRefQueryTarget(args);
      if (!target) throw new Error("queryDialogsBySubjectRef requires rowDbKey or subjectKind plus subjectId.");
      const cliArgs = ["dialog", "query"];
      const rowDbKey = noloStringArg(args.rowDbKey ?? args.row ?? args.taskRowDbKey);
      if (rowDbKey && target.kind === "table-row" && target.id === rowDbKey) {
        cliArgs.push("--row-dbkey", rowDbKey);
      } else {
        cliArgs.push("--subject-kind", target.kind, "--subject-id", target.id);
        if (target.role) cliArgs.push("--subject-role", target.role);
      }
      const limit = noloPositiveIntegerString(args.limit);
      if (limit) cliArgs.push("--limit", limit);
      const excludeDialogId = noloStringArg(args.excludeDialogId ?? args.excludeDialog);
      if (excludeDialogId) cliArgs.push("--exclude-dialog", excludeDialogId);
      cliArgs.push("--json");
      return cliArgs;
    }
    case "listAgents": {
      const cliArgs = ["agent", "list"];
      const keys = normalizeListAgentsKeys(args.agentKeys);
      if (keys.length) cliArgs.push("--agent-keys", JSON.stringify(keys));
      const query = noloStringArg(args.query);
      if (query) cliArgs.push("--query", query);
      const space = noloStringArg(args.space);
      if (space) cliArgs.push("--space", space);
      const scope = noloStringArg(args.scope);
      if (scope) cliArgs.push("--scope", scope);
      if (args.publicOnly === true) cliArgs.push("--public-only");
      // showUnavailable 仅保留为兼容入参（见参数描述里的 deprecated no-op），
      // 不再转成 `--show-unavailable`：agent list 恒列出全部 agent（含限流），
      // 转发这个旗标只会让读代码的人以为它还改变结果。

      if (args.verbose === true) cliArgs.push("--verbose");
      if (args.compact === true) cliArgs.push("--compact");
      const limitVal = args.limit;
      if (limitVal !== undefined && limitVal !== null && limitVal !== "") {
        if (typeof limitVal === "boolean") {
          throw new Error(`Invalid limit '${limitVal}': must be a positive integer.`);
        }
        const parsed = Number(limitVal);
        if (!Number.isInteger(parsed) || parsed <= 0) {
          throw new Error(`Invalid limit '${limitVal}': must be a positive integer.`);
        }
        cliArgs.push("--limit", String(parsed));
      }
      const offsetVal = args.offset;
      if (offsetVal !== undefined && offsetVal !== null && offsetVal !== "") {
        if (typeof offsetVal === "boolean") {
          throw new Error(`Invalid offset '${offsetVal}': must be a non-negative integer.`);
        }
        const parsed = Number(offsetVal);
        if (!Number.isInteger(parsed) || parsed < 0) {
          throw new Error(`Invalid offset '${offsetVal}': must be a non-negative integer.`);
        }
        cliArgs.push("--offset", String(parsed));
      }
      if (!isEmptyListAgentsFragmentRequest(args)) {
        if (args.fragmentOffset !== undefined) {
          if (!Number.isSafeInteger(args.fragmentOffset) || (args.fragmentOffset as number) < 0) throw new Error("Invalid fragmentOffset");
          cliArgs.push("--fragment-offset", String(args.fragmentOffset));
        }
        if (args.fragmentAgentKey !== undefined) {
          if (typeof args.fragmentAgentKey !== "string" || !args.fragmentAgentKey.trim()) throw new Error("Invalid fragmentAgentKey");
          cliArgs.push("--fragment-agent-key", args.fragmentAgentKey);
        }
        if (args.fragmentDigest !== undefined) {
          if (typeof args.fragmentDigest !== "string" || !/^[a-f0-9]{64}$/.test(args.fragmentDigest)) throw new Error("Invalid fragmentDigest");
          cliArgs.push("--fragment-digest", args.fragmentDigest);
        }
      }
      cliArgs.push("--json", "--safe");
      return cliArgs;
    }
    case "readAgent": {
      const agent = noloStringArg(args.agent ?? args.agentKey ?? args.id);
      if (!agent) throw new Error("readAgent requires agent.");
      return ["agent", "read", agent];
    }
    case "listSpaces":
      return ["space", "list"];
    case "readSpace": {
      const space = noloStringArg(args.space ?? args.spaceId ?? args.id);
      if (!space) throw new Error("readSpace requires space.");
      const cliArgs = ["space", "read", space];
      const contentKey = noloStringArg(args.contentKey);
      if (contentKey) cliArgs.push("--content-key", contentKey);
      if (args.brief === true) cliArgs.push("--brief");
      return cliArgs;
    }
    case "readDoc": {
      const doc = noloStringArg(args.doc ?? args.docKey ?? args.pageKey ?? args.key);
      if (!doc) throw new Error("readDoc requires doc.");
      // `doc read` 只接受 --id（pageId）或 --key（完整 dbKey page-<userId>-<pageId>）。
      return doc.startsWith("page-") ? ["doc", "read", "--key", doc] : ["doc", "read", "--id", doc];
    }
    case "readSkillDoc": {
      const doc = noloStringArg(args.doc ?? args.docKey ?? args.pageKey ?? args.key);
      if (!doc) throw new Error("readSkillDoc requires doc.");
      // `skill-doc read` 只接受 --id（skillId）或 --key（完整 dbKey page-<userId>-<skillId>）。
      return doc.startsWith("page-") ? ["skill-doc", "read", "--key", doc] : ["skill-doc", "read", "--id", doc];
    }
    case "loadSkill":
      // loadSkill resolves SKILL.md from the agent's workspace cwd and reads
      // it inline — it cannot be implemented as a `nolo` CLI subcommand because
      // the CLI subprocess has no knowledge of the agent's bound workspace.
      // Callers must wire buildLoadSkillExecutor (local fs) into their executor
      // map; the CLI-bridge path is intentionally unsupported here so a miswired
      // host fails loudly instead of silently shelling out.
      throw new Error("loadSkill is a local-fs tool and has no CLI mapping; wire buildLoadSkillExecutor instead.");
    case "listTables": {
      const cliArgs = ["table", "list"];
      const limit = noloPositiveIntegerString(args.limit);
      const space = noloStringArg(args.space ?? args.spaceId);
      const titleQuery = noloStringArg(args.titleQuery);
      const purpose = noloStringArg(args.purpose);
      if (limit) cliArgs.push("--limit", limit);
      if (space) cliArgs.push("--space", space);
      if (titleQuery) cliArgs.push("--title-query", titleQuery);
      if (purpose) cliArgs.push("--purpose", purpose);
      return cliArgs;
    }
    case "queryTableRows": {
      const table = noloStringArg(args.table ?? args.tableId ?? args.metaKey);
      if (!table) throw new Error("queryTableRows requires table.");
      const cliArgs = ["table", "query", "--table", table];
      const limit = noloPositiveIntegerString(args.limit);
      const row = noloStringArg(args.row ?? args.rowId);
      const output = noloStringArg(args.output);
      if (limit) cliArgs.push("--limit", limit);
      if (row) cliArgs.push("--row", row);
      if (output) cliArgs.push("--output", output);
      return cliArgs;
    }
    case "cliWhoami":
      return ["whoami"];
    case "cliDoctor":
      return ["doctor"];
    default:
      throw new Error(`Unsupported Nolo workspace tool: ${call.name}`);
  }
}

const LIST_AGENTS_KEEP_FALSE_KEYS = new Set([
  "requiresPaidApproval",
  "credentialed",
]);

/**
 * Minify & slim model-facing `listAgents` JSON output without changing the
 * human-readable `nolo agent list --json` CLI output.
 *
 * - Strips 2-space pretty-print indentation (~25% smaller immediately).
 * - Drops retired `isFavorite` field.
 * - Omits default `false` booleans, empty arrays (`tools: []`), and null/empty
 *   values while ALWAYS preserving `requiresPaidApproval` and `credentialed`
 *   explicitly (both are security/concurrency gates).
 * - Fail-open: returns `rawContent` untouched on non-JSON or missing `agents`.
 */
export function compactListAgentsPayloadForModel(rawContent: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawContent);
  } catch {
    return rawContent;
  }
  if (!isRecord(parsed)) {
    return rawContent;
  }
  const obj = parsed;
  if (!Array.isArray(obj.agents)) {
    return rawContent;
  }
  const agents = obj.agents.map((entry) => {
    if (!isRecord(entry)) return entry;
    const rec = entry;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
      if (k === "isFavorite") continue;
      if (v === undefined || v === null || v === "") continue;
      if (v === false && !LIST_AGENTS_KEEP_FALSE_KEYS.has(k)) continue;
      if (Array.isArray(v) && v.length === 0) continue;
      out[k] = v;
    }
    return out;
  });
  return JSON.stringify({ ...obj, agents });
}
