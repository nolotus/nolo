import { isSupportedDialogId } from "core/dialogKeyIdentity";

export type DialogTurnRef = { userId: string; dialogId: string };
export type DialogTurnRecord = Record<string, unknown>;
export const DIALOG_TURN_HOLDER_KINDS = ["tui", "desktop", "server", "connector", "rn", "cli"] as const;
export type DialogTurnHolderKind = typeof DIALOG_TURN_HOLDER_KINDS[number];
export const DIALOG_TURN_COMMIT_MAX_OPS = 500;
export const DIALOG_TURN_MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;
export const DIALOG_TURN_DEFAULT_TTL_MS = 60_000;
export const DIALOG_TURN_MAX_TTL_MS = 24 * 60 * 60 * 1000;

export type DialogActiveTurnSummary = {
  runId: string;
  holder: string;
  holderKind: DialogTurnHolderKind;
  startedAt: number;
  heartbeatAt: number;
  expiresAt: number;
};

export type DialogActiveTurn = DialogActiveTurnSummary & { runToken: string };

export type DialogMemoryCaptureResult = {
  capture: "captured" | "skipped" | "failed";
  formation: "applied" | "no_op" | "deferred" | "failed";
  evidenceId?: string;
  reason?: string;
};
export type DialogMemoryEvent = {
  type: "memory.saved";
  sourceKind: string;
  content: string;
  visibility?: string;
  kind?: string;
};
export type DialogMetadataPatch = Partial<Record<
  "title" | "titleSource" | "titleUpdatedAt" | "lastNotifyAt" | "lastNotifySummary", string | null
>> & {
  memoryCaptureResult?: DialogMemoryCaptureResult;
  /** Deduplicated append, never a replacement of existing events. */
  memoryEvents?: DialogMemoryEvent[];
};
type WithRef = { dialogRef: DialogTurnRef };
export type CommitDialogTurnInput = WithRef & {
  baseRevision: number; commandId: string; dialogRecord: DialogTurnRecord;
  messageRecords: { key: string; value: DialogTurnRecord }[];
} & (
  | { mode?: "active_turn"; runToken: string; keepTurnActive?: boolean }
  | { mode: "idle_sync"; runToken?: ""; keepTurnActive?: false }
);
export type DialogTurnRequests = {
  getDialogTurnState: WithRef;
  beginDialogTurn: WithRef & { runId: string; holder: string; holderKind: DialogTurnHolderKind; ttlMs?: number };
  heartbeatDialogTurn: WithRef & { runToken: string; ttlMs?: number };
  endDialogTurn: WithRef & { runToken?: string; expectedRunId?: string; reason: string; force?: boolean };
  commitDialogTurn: CommitDialogTurnInput;
  patchDialogMetadata: WithRef & { commandId?: string; patch: DialogMetadataPatch; expectedTitleUpdatedAt?: string | null };
};
export type DialogTurnMethod = keyof DialogTurnRequests;
export type DialogTurnValidationFailure = { status: "invalid_request" | "invalid_message_key" | "invalid_metadata_field" | "payload_too_large"; field: string };
type Denied = { status: "forbidden" };
type Mismatch = { status: "token_mismatch"; activeTurn: DialogActiveTurnSummary | null };
type Unsupported = { status: "atomic_batch_unsupported" };
type IdempotencyConflict = { status: "idempotency_conflict"; commandId: string };
type State = { dialogRevision: number; activeTurn: DialogActiveTurnSummary | null };
type CommitDialogTurnResponse =
  | { status: "committed"; replayed: boolean; dialogRevision: number; commandId: string; committedAt: number }
  | { ok: true; status: "busy"; dialogKey: string; dialogRevision: number; activeTurn: DialogActiveTurnSummary }
  | { status: "fenced" } & State
  | { status: "revision_conflict"; expectedRevision: number; actualRevision: number }
  | Unsupported | IdempotencyConflict;
export type DialogTurnResponses = {
  getDialogTurnState: { ok: true; dialogKey: string } & State;
  /** An exact runId/holder/holderKind retry recovers the token; expiry is diagnostic only. */
  beginDialogTurn:
    | { status: "acquired"; replayed: boolean; dialogRevision: number; activeTurn: DialogActiveTurn }
    | { status: "busy"; dialogRevision: number; activeTurn: DialogActiveTurnSummary }
    | Unsupported;
  heartbeatDialogTurn: { status: "renewed"; activeTurn: DialogActiveTurn } | Mismatch;
  /** force does not bypass either identity check; expectedRunId is an authenticated exact Stop. */
  endDialogTurn: { status: "ended" | "already_idle" } | Mismatch;
  commitDialogTurn: CommitDialogTurnResponse;
  patchDialogMetadata:
    | { status: "patched"; dialogRevision: number; replayed: boolean }
    | { status: "title_conflict" | "manual_title_protected" | "not_found" }
    | Unsupported | IdempotencyConflict;
};
export type DialogTurnResult<M extends DialogTurnMethod> = DialogTurnResponses[M] | DialogTurnValidationFailure | Denied;
export type DialogTurnAuthority = { [M in DialogTurnMethod]: (input: DialogTurnRequests[M]) => Promise<DialogTurnResult<M>> };

export function isDialogTurnRecord(value: unknown): value is DialogTurnRecord {
  return value !== null && typeof value === "object" &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}
// Colon separates private key components. The reserved message marker may not
// appear in identity components: a main record must never be a message key.
const identifier = (value: unknown): value is string => typeof value === "string" &&
  value.length > 0 && value.length <= 256 && !/[\p{White_Space}\p{C}\uFEFF:/\\?#]/u.test(value);
export function isDialogTurnRef(value: unknown): value is DialogTurnRef {
  if (!isDialogTurnRecord(value) || !identifier(value.userId) || !identifier(value.dialogId) ||
    value.userId.startsWith("-") || `-${value.userId}-${value.dialogId}-`.includes("-msg-")) return false;
  if (isSupportedDialogId(value.dialogId)) return true;
  // Legacy simple ids may not alias the UUID/ULID suffix of another owner's key.
  const suffix = `${value.userId}-${value.dialogId}`;
  return !value.dialogId.includes("-") && !isSupportedDialogId(suffix) &&
    ![26, 36].some(length => suffix.at(-length - 1) === "-" && isSupportedDialogId(suffix.slice(-length)));
}
const nonempty = (value: unknown): value is string => typeof value === "string" &&
  value.length <= 256 && value.trim().length > 0 && !/[\p{Cc}\p{Cs}]/u.test(value);
const ttl = (value: unknown) => value === undefined ||
  (typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= DIALOG_TURN_MAX_TTL_MS);
const optionalBoolean = (value: unknown) => value === undefined || typeof value === "boolean";
const optionalText = (value: unknown) => value === undefined || value === null || typeof value === "string";
const metadataFields = new Set(["title", "titleSource", "titleUpdatedAt", "lastNotifyAt", "lastNotifySummary"]);

function isMemoryCaptureResult(value: unknown): boolean {
  return isDialogTurnRecord(value) && Object.keys(value).every(key =>
    ["capture", "formation", "evidenceId", "reason"].includes(key)) &&
    ["captured", "skipped", "failed"].some(item => item === value.capture) &&
    ["applied", "no_op", "deferred", "failed"].some(item => item === value.formation) &&
    (value.evidenceId === undefined || typeof value.evidenceId === "string") &&
    (value.reason === undefined || typeof value.reason === "string");
}
function isMemoryEvent(value: unknown): boolean {
  return isDialogTurnRecord(value) && Object.keys(value).every(key =>
    ["type", "sourceKind", "content", "visibility", "kind"].includes(key)) &&
    value.type === "memory.saved" && typeof value.sourceKind === "string" &&
    typeof value.content === "string" &&
    (value.visibility === undefined || typeof value.visibility === "string") &&
    (value.kind === undefined || typeof value.kind === "string");
}

export function validateDialogTurnRequest<M extends DialogTurnMethod>(method: M, input: unknown):
  { ok: true; input: DialogTurnRequests[M] } | { ok: false; error: DialogTurnValidationFailure } {
  const fail = (field: string, status: DialogTurnValidationFailure["status"] = "invalid_request") =>
    ({ ok: false as const, error: { status, field } });
  if (!isDialogTurnRecord(input) || !isDialogTurnRef(input.dialogRef)) return fail("dialogRef");
  switch (method) {
    case "beginDialogTurn":
      if (!identifier(input.runId)) return fail("runId");
      if (!nonempty(input.holder)) return fail("holder");
      if (!DIALOG_TURN_HOLDER_KINDS.some(kind => kind === input.holderKind)) return fail("holderKind");
      if (!ttl(input.ttlMs)) return fail("ttlMs");
      break;
    case "heartbeatDialogTurn":
      if (!identifier(input.runToken)) return fail("runToken");
      if (!ttl(input.ttlMs)) return fail("ttlMs");
      break;
    case "endDialogTurn":
      if (input.runToken !== undefined && !identifier(input.runToken)) return fail("runToken");
      if (input.expectedRunId !== undefined && !identifier(input.expectedRunId)) return fail("expectedRunId");
      if (!nonempty(input.reason)) return fail("reason");
      if (!optionalBoolean(input.force)) return fail("force");
      break;
    case "commitDialogTurn": {
      const { mode } = input;
      if (mode !== undefined && mode !== "active_turn" && mode !== "idle_sync") return fail("mode");
      if (mode === "idle_sync" ? input.runToken !== undefined && input.runToken !== "" : !identifier(input.runToken)) {
        return fail("runToken");
      }
      if (typeof input.baseRevision !== "number" || !Number.isSafeInteger(input.baseRevision) ||
        input.baseRevision < 0 || input.baseRevision >= Number.MAX_SAFE_INTEGER) return fail("baseRevision");
      if (!identifier(input.commandId)) return fail("commandId");
      if (!isDialogTurnRecord(input.dialogRecord)) return fail("dialogRecord");
      if (!optionalBoolean(input.keepTurnActive) || (mode === "idle_sync" && input.keepTurnActive === true)) return fail("keepTurnActive");
      if (!Array.isArray(input.messageRecords)) return fail("messageRecords");
      if (input.messageRecords.length + (input.keepTurnActive === true ? 2 : 3) > DIALOG_TURN_COMMIT_MAX_OPS) {
        return fail("messageRecords", "payload_too_large");
      }
      for (const item of input.messageRecords) {
        if (!isDialogTurnRecord(item) || typeof item.key !== "string" || !isDialogTurnRecord(item.value)) return fail("messageRecords");
      }
      break;
    }
    case "patchDialogMetadata":
      if (input.commandId !== undefined && !identifier(input.commandId)) return fail("commandId");
      if (!optionalText(input.expectedTitleUpdatedAt)) return fail("expectedTitleUpdatedAt");
      if (!isDialogTurnRecord(input.patch)) return fail("patch");
      for (const [field, value] of Object.entries(input.patch)) {
        if (field === "memoryCaptureResult") {
          if (!isMemoryCaptureResult(value)) return fail(field);
          continue;
        }
        if (field === "memoryEvents") {
          if (!Array.isArray(value) || !value.every(isMemoryEvent)) return fail(field);
          continue;
        }
        if (!metadataFields.has(field)) return fail(field, "invalid_metadata_field");
        if (typeof value !== "string" && value !== null) return fail(field);
      }
      break;
  }
  return { ok: true, input: input as DialogTurnRequests[M] };
}

/** Validate the suffix after building the prefix from the explicit dialog id. */
export const isDialogTurnMessageId = (value: unknown): value is string =>
  identifier(value) && !`-${value}-`.includes("-msg-") && !value.startsWith("-");
