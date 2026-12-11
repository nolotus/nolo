import { TOOL_HAD_IMAGES, hadToolImages } from "./toolImages";
import { asOptionalTrimmedString } from "core/optionalString";
import { asRecordOrEmpty } from "core/recordOrEmpty";
import type {
  AgentRuntimeChatMessage,
  AgentRuntimeHost,
  AgentRuntimeResult,
} from "./types";
import type { AgentRuntimeSaveTurnInput } from "./hostAdapter";
import { dialogMessageKey } from "../database/keys";
import { isInternalNoticeMessage } from "../ai/agent/dispatchIntent";
import { buildDialogFallbackTitleFromUserInput } from "../chat/dialog/dialogTitle";

type DialogRecord = Record<string, any>;
type DialogWriteOp = {
  type: "put";
  key: string;
  value: DialogRecord;
};
type DialogSubjectRef = {
  kind: string;
  id: string;
  role?: string;
};

/**
 * Source ("origin") evidence recorded on a dialog: WHERE the turn was produced.
 *
 * Persisted as `dialog.localRuntime` — that field name is kept because every
 * existing reader/test already keys on it; the typed contract lives here and is
 * the single source of truth for both the TUI/CLI writer and the desktop writer.
 *
 * This is *evidence*, never an execution binding:
 *  - `dialog.runtimeBinding.target` stays the only truth for where a dialog must
 *    run; it is never derived from these fields and never overwritten by them;
 *  - recording an origin grants no machine/workspace authority — server-side
 *    `authorizeMachineUse` and Connector workspace authorization still decide.
 */
export type DialogOriginMetadata = {
  /** Host that produced the turn. */
  host: AgentRuntimeHost;
  /**
   * Existing local machine identity (`NOLO_HOME/machine-id`, read-only).
   * Absent when the device is unregistered or the id is unreadable — never
   * synthesized from the hostname.
   */
  machineId?: string;
  /** Working directory / worktree the turn ran in. */
  worktreePath?: string;
  /** Epoch ms at which this origin was observed (the turn timestamp). */
  observedAt?: number;
};

/** Origin fields plus host-owned extras (`app`, `workspaceKind`, `workspaceAccess`, …). */
export type DialogLocalRuntimeMetadata = DialogOriginMetadata & Record<string, unknown>;

/** Keys `buildDialogLocalRuntimeMetadata` derives itself — never passed through raw. */
const DIALOG_ORIGIN_KEYS = new Set(["host", "machineId", "worktreePath", "observedAt"]);

/**
 * Normalize the origin half of `localRuntime`: keep trimmed non-empty
 * `machineId`/`worktreePath`, keep a finite `observedAt`, drop everything else
 * (so a blank/malformed id can never masquerade as a real device). Unknown
 * host extras pass through unchanged.
 */
export function buildDialogLocalRuntimeMetadata(args: {
  host: AgentRuntimeHost;
  /** Fallback observation time (the turn timestamp). */
  observedAt?: number;
  metadata?: Record<string, unknown> | null;
}): DialogLocalRuntimeMetadata {
  const raw = asRecordOrEmpty(args.metadata);
  // The origin keys are re-derived below, so a raw (un-normalized) copy — or a
  // caller-supplied `host` — can never win over the normalized values.
  const rest = Object.fromEntries(
    Object.entries(raw).filter(([key]) => !DIALOG_ORIGIN_KEYS.has(key)),
  );
  const machineId = asOptionalTrimmedString(raw.machineId);
  const worktreePath = asOptionalTrimmedString(raw.worktreePath);
  const observedAt =
    typeof raw.observedAt === "number" && Number.isFinite(raw.observedAt)
      ? raw.observedAt
      : args.observedAt;
  return {
    host: args.host,
    ...(machineId ? { machineId } : {}),
    ...(worktreePath ? { worktreePath } : {}),
    ...(typeof observedAt === "number" && Number.isFinite(observedAt)
      ? { observedAt }
      : {}),
    ...rest,
  };
}

/**
 * Read a dialog's origin metadata through one tolerant accessor, so later
 * consumers (P4/P5) never hand-roll field parsing. Returns `null` when the
 * record carries no usable origin (legacy/foreign records).
 */
export function readDialogOriginMetadata(dialog: unknown): DialogOriginMetadata | null {
  const localRuntime = asRecordOrEmpty(asRecordOrEmpty(dialog).localRuntime);
  const host = asOptionalTrimmedString(localRuntime.host);
  if (!host) return null;
  const machineId = asOptionalTrimmedString(localRuntime.machineId);
  const worktreePath = asOptionalTrimmedString(localRuntime.worktreePath);
  const observedAt =
    typeof localRuntime.observedAt === "number" && Number.isFinite(localRuntime.observedAt)
      ? localRuntime.observedAt
      : undefined;
  return {
    host: host as AgentRuntimeHost,
    ...(machineId ? { machineId } : {}),
    ...(worktreePath ? { worktreePath } : {}),
    ...(observedAt === undefined ? {} : { observedAt }),
  };
}

export function extractLastUserText(messages: readonly AgentRuntimeChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message?.role !== "user" || isInternalNoticeMessage(message)) continue;
    if (typeof message.content === "string") return message.content;
    if (Array.isArray(message.content)) {
      let text = "";
      for (let j = 0; j < message.content.length; j += 1) {
        const part = message.content[j];
        if (part?.type === "text" && typeof part.text === "string" && part.text) {
          text = text ? `${text} ${part.text}` : part.text;
        }
      }
      return text;
    }
    return "";
  }
  return "";
}

export function resolveFallbackDialogTitle(messages: readonly AgentRuntimeChatMessage[]): string {
  const lastUserText = extractLastUserText(messages).trim();
  return buildDialogFallbackTitleFromUserInput(lastUserText) || "Local agent run";
}

/**
 * Final dialog title for a write plan, by priority:
 *   1. caller-supplied titleOverride (e.g. LLM-generated / periodic update)
 *      — UNLESS the existing title is manual (titleSource:"manual"), which is
 *      never overwritten by a generated override.
 *   2. existing dialog title (if not being overridden)
 *   3. resolveDialogTitle fallback (last user message / "Local agent run")
 * Named pickDialogTitle to avoid a name clash with the fallback-only
 * resolveDialogTitle above.
 *
 * MEDIUM-1: titleSource "manual" protects a user-set title from being
 * overwritten by LLM-generated overrides. Returns the chosen title plus the
 * titleSource that should be persisted alongside it.
 */
function pickDialogTitle(args: {
  existingDialog?: DialogRecord | null;
  titleOverride?: string;
  messages: AgentRuntimeChatMessage[];
}): { title: string; titleSource: "generated" | "manual" } {
  const existingSource = args.existingDialog?.titleSource;
  const existingIsManual = existingSource === "manual";
  const override = args.titleOverride?.trim();
  if (override && !existingIsManual) {
    return { title: override, titleSource: "generated" };
  }
  const existing = args.existingDialog?.title;
  if (typeof existing === "string" && existing.trim()) {
    // Preserve an existing manual source; otherwise default to "generated"
    // (existing non-manual titles were produced by the generation pipeline).
    return {
      title: existing.trim(),
      titleSource: existingIsManual ? "manual" : "generated",
    };
  }
  // No existing title: a generated override still wins over the fallback.
  if (override) {
    return { title: override, titleSource: "generated" };
  }
  return {
    title: resolveFallbackDialogTitle(args.messages),
    titleSource: "generated",
  };
}

function normalizeSubjectRef(ref: unknown): DialogSubjectRef | null {
  if (!ref || typeof ref !== "object") return null;
  const raw = ref as Record<string, unknown>;
  const kind = asOptionalTrimmedString(raw.kind);
  const id = asOptionalTrimmedString(raw.id);
  if (!kind || !id) return null;
  const role = asOptionalTrimmedString(raw.role);
  return {
    kind,
    id,
    ...(role ? { role } : {}),
  };
}

/**
 * MEDIUM-1: parse the titleUpdatedAt timestamp (ms epoch) from an existing
 * dialog record. Accepts either a number or an ISO string. Returns 0 when
 * absent or unparseable — callers treat 0 as "never generated" and apply the
 * conservative throttle rule (don't regenerate when a non-empty title exists).
 */
function parseTitleUpdatedAtMs(existingDialog?: DialogRecord | null): number {
  const raw = existingDialog?.titleUpdatedAt;
  if (typeof raw === "number" && !Number.isNaN(raw)) return raw;
  if (typeof raw === "string" && raw.trim()) {
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return 0;
}

function mergeSubjectRefs(...groups: unknown[]): DialogSubjectRef[] | undefined {
  const refs: DialogSubjectRef[] = [];
  const seen = new Set<string>();
  for (const group of groups) {
    if (!Array.isArray(group)) continue;
    for (const item of group) {
      const ref = normalizeSubjectRef(item);
      if (!ref) continue;
      const key = `${ref.kind}:${ref.id}:${ref.role ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      refs.push(ref);
    }
  }
  return refs.length ? refs : undefined;
}

function buildRuntimeSubjectRefs(runtimeContext?: Record<string, any> | null): DialogSubjectRef[] | undefined {
  return mergeSubjectRefs(runtimeContext?.subjectRefs);
}

/**
 * 既有记录展开前剔除自引用血缘字段（历史脏数据：parentDialogId/rootDialogId
 * 等于自身 id）。只剔除自引用值，真实父值原样保留；不修改存储中的旧记录，
 * 仅保证本次写出的新版本不再携带自引用。
 *
 * 为什么「自引用归一」只做在这里（本文件的本地 runtime 写入路径）：
 * 本地 runtime 写入是自引用脏数据的来源——CLI TUI 续聊等场景会把调用方的
 * parentDialogId 设成该对话自身 id，直接落库。服务端
 * packages/server/handlers/agentRun/saveDialog.ts 另有一份独立的 async
 * buildDialogLineageFields，它不会产生自引用（create 路径只对新对话生效、
 * 新对话尚无自身 id 可引用；update 路径保留既有值而不重新派生），因此本次
 * 不对齐、不修改服务端文件（不在本次 diff 内，保持改动面收敛）。
 * 若将来服务端也会写入自引用，需要在本文件与 saveDialog.ts 同步归一，
 * 否则两端口径会分叉。
 */
function withoutSelfLineage(record: DialogRecord, dialogId: string): DialogRecord {
  const next = { ...record };
  for (const field of ["parentDialogId", "rootDialogId"] as const) {
    if (asOptionalTrimmedString(next[field]) === dialogId) delete next[field];
  }
  return next;
}

/**
 * 血缘字段（parentDialogId / rootDialogId）的写入口径。
 *
 * - 保存「某对话自己的 turn」时，调用方常把 parentDialogId 设成该对话自身 id
 *   （CLI TUI 续聊：deps.parentDialogId = state.dialogId）。这不是父引用，写出去
 *   就是 parentDialogId === 自身 id 的自引用脏数据，必须丢弃。
 * - root 回退链同样不得回落到自身：existing 上残留的自引用值视为无效。
 * - 自引用归一只在本地 runtime 写入路径（本文件）执行，理由与服务端对齐策略见
 *   withoutSelfLineage 注释；服务端 saveDialog.ts 的 buildDialogLineageFields
 *   不产生自引用，未同步此处逻辑。
 */
function buildDialogLineageFields(args: {
  input: AgentRuntimeSaveTurnInput;
  existingDialog?: DialogRecord | null;
  dialogId: string;
}) {
  const selfDialogId = asOptionalTrimmedString(args.dialogId);
  const inheritedFromDialogKey = asOptionalTrimmedString(args.input.inheritedFromDialogKey);
  const rawParentDialogId = asOptionalTrimmedString(args.input.parentDialogId);
  const parentDialogId =
    rawParentDialogId && rawParentDialogId !== selfDialogId ? rawParentDialogId : undefined;
  if (!inheritedFromDialogKey && !parentDialogId) return {};
  const existingParentDialogId = asOptionalTrimmedString(args.existingDialog?.parentDialogId);
  const existingRootDialogId = asOptionalTrimmedString(args.existingDialog?.rootDialogId);
  const rootDialogId =
    [existingRootDialogId, existingParentDialogId, parentDialogId].find(
      (id) => id && id !== selfDialogId,
    ) ?? undefined;
  return {
    ...(inheritedFromDialogKey ? { inheritedFromDialogKey } : {}),
    ...(parentDialogId ? { parentDialogId } : {}),
    ...(rootDialogId ? { rootDialogId } : {}),
  };
}

function buildDialogMessageWriteOps(args: {
  dialogId: string;
  input: AgentRuntimeSaveTurnInput;
  userId: string;
  now: number;
  nowIso: string;
}): DialogWriteOp[] {
  return args.input.messages
    .filter((message) => message.role !== "system")
    .map((message, index) => {
      // Keep timestamp-prefix ordering for LevelDB range scans. Do not switch
      // to opaque ids until dialog query/continuation callers are reviewed.
      const id = `${args.now}-${String(index + 1).padStart(3, "0")}`;
      const key = dialogMessageKey(args.dialogId, id);
      // 工具名是 tool 行的语义字段：桌面端折叠头、CLI toolsUsed 统计都读它。
      // 缺它时 UI 只能兜底成「工具」，故在落库层强制持久化。
      const toolName = asOptionalTrimmedString(message.toolName);
      return {
        type: "put" as const,
        key,
        value: {
          id,
          dbKey: key,
          dialogId: args.dialogId,
          role: message.role,
          content: message.content ?? "",
          ...(message.internalNotice === true ? { internalNotice: true } : {}),
          ...(message.context_reference !== undefined
            ? { contextReference: message.context_reference }
            : {}),
          // 持久化思维链(reasoning):空轮/异常排查的关键证据,
          // 回读由 dialogMessageRecordToAgentRuntimeMessage 还原。
          ...(typeof message.reasoning_content === "string"
            ? { reasoning_content: message.reasoning_content }
            : {}),
          ...(Array.isArray(message.reasoning_items) && message.reasoning_items.length > 0
            ? { reasoning_items: message.reasoning_items }
            : {}),
          // web 思考折叠可读的截断 reasoning 尾部（带 marker）。仅在截断
          // 兜底/告警轮由 localLoop 附加，正常轮无此字段。
          ...(typeof message.thinkContent === "string"
            ? { thinkContent: message.thinkContent }
            : {}),
          ...(message.role === "user" ? { userId: args.userId } : {}),
          ...(message.role === "assistant" ? {
            agentKey: args.input.agentKey,
          } : {}),
          ...(message.tool_call_id ? { toolCallId: message.tool_call_id } : {}),
          ...(toolName ? { toolName } : {}),
          ...(Array.isArray(message.tool_calls) ? { tool_calls: message.tool_calls } : {}),
          ...((message.tool_result_metadata || hadToolImages(message)) ? { metadata: {
            ...message.tool_result_metadata,
            ...(hadToolImages(message) ? { [TOOL_HAD_IMAGES]: true } : {}),
          } } : {}),
          createdAt: args.nowIso,
        },
      };
    });
}

/**
 * 空轮/截断兜底的结构化伤情字段（CLI local 落盘）。
 *
 * done 但带伤：status 语义保持不变（是否改 failed 由 review 裁决），但
 * dialog 记录带上 fallbackReason / repairUsed / errorMessage，监控与报表
 * 无需比对积分即可发现兜底轮。健康轮不带字段；仅当旧记录留有伤情字段
 * （上一轮兜底过）且本轮健康时显式清空，避免旧值污染新结论。
 */
function buildEmptyAssistantWoundFields(
  result: AgentRuntimeResult,
  existingDialog?: DialogRecord | null,
): Record<string, unknown> {
  const reason = result.emptyAssistantFallbackReason;
  if (reason) {
    return {
      ...(result.errorMessage ? { errorMessage: result.errorMessage } : {}),
      fallbackReason: reason,
      ...(typeof result.emptyAssistantRepairUsed === "boolean"
        ? { repairUsed: result.emptyAssistantRepairUsed }
        : {}),
    };
  }
  if (existingDialog?.fallbackReason || existingDialog?.errorMessage) {
    return { errorMessage: null, fallbackReason: null, repairUsed: null };
  }
  return {};
}

/**
 * Build the runtimeCheckpoint field for the dialog record.
 *
 * Ensures a legacy `availableToolNames` on any existing checkpoint is always
 * pruned, even when this turn's result carries no runtimeToolSurface (i.e. the
 * existing checkpoint would otherwise be spread through unchanged).
 *
 * Behavior preserved:
 *  - no existing runtimeCheckpoint and no runtimeToolSurface → no runtimeCheckpoint
 *  - runtimeToolSurface present → merged in as `toolSurface`
 *  - all other checkpoint fields preserved as-is
 */
function buildRuntimeCheckpointField(args: {
  hasExistingCheckpoint: boolean;
  cleanExistingCheckpoint: Record<string, any>;
  runtimeToolSurface?: unknown;
}): {} | { runtimeCheckpoint: Record<string, any> } {
  if (args.runtimeToolSurface) {
    return {
      runtimeCheckpoint: {
        ...args.cleanExistingCheckpoint,
        toolSurface: args.runtimeToolSurface,
      },
    };
  }
  if (args.hasExistingCheckpoint) {
    // The dialog originally carried a runtimeCheckpoint (even if every field was
    // pruned away). Write it explicitly — an empty object still matters, because
    // `...asRecordOrEmpty(existingDialog)` at the record head would otherwise
    // re-spread the stale legacy checkpoint (e.g. availableToolNames).
    return { runtimeCheckpoint: args.cleanExistingCheckpoint };
  }
  return {};
}

export function buildAgentRuntimeDialogWritePlan(args: {
  input: AgentRuntimeSaveTurnInput;
  userId: string;
  now: number;
  createId: () => string;
  runtimeHost: AgentRuntimeHost;
  /**
   * Origin evidence merged into `dialog.localRuntime` (see
   * {@link DialogOriginMetadata}): `machineId` / `worktreePath` / `observedAt`
   * are normalized, host extras (`app`, `workspaceKind`, …) pass through.
   * Never an execution binding — `dialog.runtimeBinding.target` is untouched.
   */
  runtimeMetadata?: Record<string, unknown>;
  existingDialog?: DialogRecord | null;
  /**
   * Pre-computed dialog title (e.g. from an async LLM title generator).
   * When provided, takes precedence over existingDialog.title and fallback titles.
   */
  titleOverride?: string;
}): { dialogId: string; title: string; ops: DialogWriteOp[] } {
  const dialogId = args.input.continueDialogId || args.createId();
  const nowIso = new Date(args.now).toISOString();
  const dialogKey = `dialog-${args.userId}-${dialogId}`;
  const subjectRefs = buildRuntimeSubjectRefs(args.input.runtimeContext);
  const requestedAgentMode =
    args.input.runtimeContext?.dialogAgentMode === "auto" ||
    args.input.runtimeContext?.dialogAgentMode === "fixed"
      ? args.input.runtimeContext.dialogAgentMode
      : undefined;
  const agentMode =
    requestedAgentMode ??
    (args.existingDialog?.agentMode === "auto" ? "auto" : "fixed");
  const dialogAgentFields =
    agentMode === "auto"
      ? {
          agentMode: "auto" as const,
          agentKeys: [] as string[],
          primaryAgentKey: undefined,
        }
      : {
          agentMode: "fixed" as const,
          agentKeys: [args.input.agentKey],
          primaryAgentKey: args.input.agentKey,
        };
  const pickedTitle = pickDialogTitle({
    existingDialog: args.existingDialog,
    titleOverride: args.titleOverride,
    messages: args.input.messages,
  });
  const existingTitleUpdatedAtMs = parseTitleUpdatedAtMs(args.existingDialog);
  // titleUpdatedAt tracks the last time the title content was actually
  // (re)generated or manually set — distinct from updatedAt (any field
  // change). Used by writeDialog's throttle. When the title changes this
  // turn (override applied, or first-time generation), refresh it to now.
  const titleChanged =
    typeof args.titleOverride === "string" && args.titleOverride.trim().length > 0;
  const titleUpdatedAtIso = titleChanged
    ? nowIso
    : existingTitleUpdatedAtMs > 0
      ? new Date(existingTitleUpdatedAtMs).toISOString()
      : (args.existingDialog?.createdAt ?? nowIso);
  const { availableToolNames: _deprecatedAvailableToolNames, ...cleanExistingCheckpoint } =
    asRecordOrEmpty(args.existingDialog?.runtimeCheckpoint);
  // 空轮/截断兜底的结构化伤情字段（可观测，不改 status 语义）：
  // done 但带伤——监控/报表按 fallbackReason 即可筛出这类轮次。
  const woundFields = buildEmptyAssistantWoundFields(
    args.input.result,
    args.existingDialog,
  );
  const dialogRecord = {
    ...withoutSelfLineage(asRecordOrEmpty(args.existingDialog), dialogId),
    id: dialogId,
    dbKey: dialogKey,
    type: "dialog",
    userId: args.userId,
    ...dialogAgentFields,
    title: pickedTitle.title,
    titleSource: pickedTitle.titleSource,
    titleUpdatedAt: titleUpdatedAtIso,
    status: args.input.result.error === true ? "failed" : "done",
    ...woundFields,
    triggerType: `${args.runtimeHost}-local`,
    executionMode: args.existingDialog?.executionMode ?? "foreground",
    createdAt: args.existingDialog?.createdAt ?? nowIso,
    updatedAt: nowIso,
    finishedAt: args.now,
    usage: args.input.result.usage,
    ...(asOptionalTrimmedString(args.input.spaceId)
      ? { spaceId: asOptionalTrimmedString(args.input.spaceId) }
      : {}),
    ...(asOptionalTrimmedString(args.input.category)
      ? { category: asOptionalTrimmedString(args.input.category) }
      : {}),
    ...(subjectRefs ? { subjectRefs } : {}),
    ...buildDialogLineageFields({
      input: args.input,
      existingDialog: args.existingDialog,
      dialogId,
    }),
    ...(typeof args.input.result.toolCallCount === "number"
      ? { toolCallCount: args.input.result.toolCallCount }
      : {}),
    localRuntime: buildDialogLocalRuntimeMetadata({
      host: args.runtimeHost,
      observedAt: args.now,
      metadata: args.runtimeMetadata,
    }),
    ...buildRuntimeCheckpointField({
      hasExistingCheckpoint: args.existingDialog?.runtimeCheckpoint != null,
      cleanExistingCheckpoint,
      runtimeToolSurface: args.input.result.runtimeToolSurface,
    }),
  };
  return {
    dialogId,
    title: dialogRecord.title,
    ops: [
      {
        type: "put",
        key: dialogKey,
        value: dialogRecord,
      },
      ...buildDialogMessageWriteOps({
        dialogId,
        input: args.input,
        userId: args.userId,
        now: args.now,
        nowIso,
      }),
    ],
  };
}
