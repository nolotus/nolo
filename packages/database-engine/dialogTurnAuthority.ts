import { createHash, randomUUID } from "node:crypto";
import { DataType } from "create/types";
import { createKey, dialogMessageKey } from "database/keys";
import { isLevelNotFoundError } from "database/levelNotFoundError";
import {
  DIALOG_TURN_DEFAULT_TTL_MS, DIALOG_TURN_MAX_PAYLOAD_BYTES, isDialogTurnMessageId,
  isDialogTurnRecord, validateDialogTurnRequest,
  type DialogActiveTurn, type DialogActiveTurnSummary, type DialogTurnAuthority, type DialogTurnMethod,
  type DialogTurnRef, type DialogTurnRequests, type DialogTurnResult,
  type DialogTurnValidationFailure,
} from "shared/contracts/dialogTurnAuthority";
import type { AuthorityStore } from "./authorityStoreTypes";

export const DIALOG_TURN_STATE_PREFIX = "dialog-turn-state:";
export const DIALOG_TURN_IDEM_PREFIX = "dialog-turn-idem:";
export const isDialogTurnAuthorityReservedKey = (key: unknown): boolean =>
  typeof key === "string" && (key.startsWith(DIALOG_TURN_STATE_PREFIX) || key.startsWith(DIALOG_TURN_IDEM_PREFIX));

// The empty user segment keeps this key disjoint from all active-turn keys.
export const dialogTurnNamespaceKey = (dialogId: string) => `${DIALOG_TURN_STATE_PREFIX}:owner:${dialogId}`;
export const dialogTurnStateKey = ({ userId, dialogId }: DialogTurnRef) => `${DIALOG_TURN_STATE_PREFIX}${userId}:${dialogId}`;
const keysFor = ({ userId, dialogId }: DialogTurnRef) => ({
  dialogKey: createKey(DataType.DIALOG, userId, dialogId),
  stateKey: dialogTurnStateKey({ userId, dialogId }),
  namespaceKey: dialogTurnNamespaceKey(dialogId),
  idemKey: (commandId: string) => `${DIALOG_TURN_IDEM_PREFIX}${userId}:${dialogId}:${commandId}`,
});

type TurnStore = Pick<AuthorityStore, "get" | "put" | "del" | "runPublicationBatch"> & Partial<Pick<AuthorityStore, "batchWrite">>;
type Options = {
  now?: () => number;
  /** Server only: prove an unclaimed legacy message namespace before first use. */
  verifyNamespace?: (ref: DialogTurnRef, own: unknown) => Promise<boolean>;
};
const queues = new WeakMap<TurnStore, Map<string, Promise<unknown>>>();
function serialize<T>(store: TurnStore, key: string, task: () => Promise<T>): Promise<T> {
  let tails = queues.get(store);
  if (!tails) queues.set(store, tails = new Map());
  const current = (tails.get(key) ?? Promise.resolve()).then(task);
  const settled = current.then(() => undefined, () => undefined);
  tails.set(key, settled);
  void settled.then(() => { if (tails.get(key) === settled) tails.delete(key); });
  return current;
}

async function getOptional(store: Pick<TurnStore, "get">, key: string): Promise<unknown> {
  try { return await store.get(key); }
  catch (error) { if (isLevelNotFoundError(error)) return undefined; throw error; }
}
function summarize(turn: DialogActiveTurn): DialogActiveTurnSummary;
function summarize(turn: DialogActiveTurn | null): DialogActiveTurnSummary | null;
function summarize(turn: DialogActiveTurn | null): DialogActiveTurnSummary | null {
  if (!turn) return null;
  const { runId, holder, holderKind, startedAt, heartbeatAt, expiresAt } = turn;
  return { runId, holder, holderKind, startedAt, heartbeatAt, expiresAt };
}
function revisionOf(row: unknown): number {
  return isDialogTurnRecord(row) && typeof row.dialogRevision === "number" ? row.dialogRevision : 0;
}

/** JSON data only. Normalize object keys recursively; array order is significant. */
function fingerprint(value: unknown): { hash: string } | DialogTurnValidationFailure {
  const hash = createHash("sha256");
  let bytes = 0;
  const tooLarge = Symbol();
  const invalid = Symbol();
  const add = (part: string) => {
    bytes += Buffer.byteLength(part);
    if (bytes > DIALOG_TURN_MAX_PAYLOAD_BYTES) throw tooLarge;
    hash.update(part);
  };
  const visit = (item: unknown, depth: number) => {
    if (depth > 64) throw invalid;
    if (item === null || typeof item === "boolean" || typeof item === "string" ||
      (typeof item === "number" && Number.isFinite(item))) {
      if (typeof item === "string" && item.length > DIALOG_TURN_MAX_PAYLOAD_BYTES) throw tooLarge;
      add(JSON.stringify(item));
    } else if (Array.isArray(item)) {
      add("[");
      for (let i = 0; i < item.length; i++) { if (i) add(","); visit(item[i], depth + 1); }
      add("]");
    } else if (isDialogTurnRecord(item)) {
      add("{");
      for (const [index, key] of Object.keys(item).sort().entries()) {
        if (index) add(",");
        add(JSON.stringify(key)); add(":"); visit(item[key], depth + 1);
      }
      add("}");
    } else throw invalid;
  };
  try { visit(value, 0); return { hash: hash.digest("hex") }; }
  catch (error) {
    if (error !== tooLarge && error !== invalid) throw error;
    return { status: error === tooLarge ? "payload_too_large" : "invalid_request", field: "payload" };
  }
}

type Receipt = { hash: string; dialogRevision: number; committedAt: number };
const titleFields = ["title", "titleSource", "titleUpdatedAt"] as const;

export function createDialogTurnAuthority(store: TurnStore, options: Options = {}): DialogTurnAuthority {
  const now = options.now ?? Date.now;
  const guarded = <T>(task: (access: TurnStore) => Promise<T>) =>
    store.runPublicationBatch && typeof store.batchWrite === "function"
      ? store.runPublicationBatch(access => task({
          ...access,
          put: (key, value) => access.batchWrite([{ type: "put", key, value }]),
          del: key => access.batchWrite([{ type: "del", key }]),
        }))
      : task(store);
  const run = <M extends DialogTurnMethod>(method: M, raw: DialogTurnRequests[M],
    task: (input: DialogTurnRequests[M], keys: ReturnType<typeof keysFor>, access: TurnStore) => Promise<DialogTurnResult<M>>,
  ): Promise<DialogTurnResult<M>> => {
    const parsed = validateDialogTurnRequest(method, raw);
    if (!parsed.ok) return Promise.resolve(parsed.error);
    const keys = keysFor(parsed.input.dialogRef);
    // Messages and namespace ownership are scoped to the dialog ID, not the user.
    return serialize(store, keys.namespaceKey, () => guarded(access => task(parsed.input, keys, access)));
  };
  const active = async (access: TurnStore, key: string) => (await getOptional(access, key) ?? null) as DialogActiveTurn | null;
  const checkNamespace = async (access: TurnStore, { namespaceKey, dialogKey }: Pick<ReturnType<typeof keysFor>, "namespaceKey" | "dialogKey">,
    ref: DialogTurnRef, row: unknown,
  ) => {
    const owner = await getOptional(access, namespaceKey);
    if (owner !== undefined && owner !== dialogKey) return "forbidden";
    if (options.verifyNamespace && (owner === undefined || row !== undefined) &&
      !await options.verifyNamespace(ref, row)) return "forbidden";
    return owner === undefined ? "unclaimed" : "claimed";
  };

  return {
    getDialogTurnState: raw => run("getDialogTurnState", raw, async (_, { dialogKey, stateKey }, access) => ({
      ok: true, dialogKey, dialogRevision: revisionOf(await getOptional(access, dialogKey)), activeTurn: summarize(await active(access, stateKey)),
    })),
    beginDialogTurn: raw => run("beginDialogTurn", raw, async (input, { dialogKey, stateKey, namespaceKey }, access) => {
      const current = await active(access, stateKey);
      const row = await getOptional(access, dialogKey);
      const dialogRevision = revisionOf(row);
      const namespace = options.verifyNamespace ? await checkNamespace(access, { namespaceKey, dialogKey }, input.dialogRef, row) : undefined;
      if (namespace === "forbidden") return { status: "forbidden" };
      const replayed = current !== null;
      if (current && (current.runId !== input.runId || current.holder !== input.holder || current.holderKind !== input.holderKind)) {
        return { status: "busy", dialogRevision, activeTurn: summarize(current) };
      }
      const timestamp = now();
      const turn = current ?? {
        runId: input.runId, runToken: randomUUID(), holder: input.holder, holderKind: input.holderKind,
        startedAt: timestamp, heartbeatAt: timestamp, expiresAt: timestamp + (input.ttlMs ?? DIALOG_TURN_DEFAULT_TTL_MS),
      };
      if (namespace === "unclaimed") {
        if (typeof access.batchWrite !== "function") return { status: "atomic_batch_unsupported" };
        await access.batchWrite([{ type: "put", key: namespaceKey, value: dialogKey }, { type: "put", key: stateKey, value: turn }]);
      } else if (!replayed) await access.put(stateKey, turn);
      return { status: "acquired", replayed, dialogRevision, activeTurn: turn };
    }),
    heartbeatDialogTurn: raw => run("heartbeatDialogTurn", raw, async (input, { stateKey }, access) => {
      const current = await active(access, stateKey);
      if (!current || current.runToken !== input.runToken) return { status: "token_mismatch", activeTurn: summarize(current) };
      const heartbeatAt = Math.max(now(), current.heartbeatAt);
      const turn = { ...current, heartbeatAt, expiresAt: heartbeatAt + (input.ttlMs ?? DIALOG_TURN_DEFAULT_TTL_MS) };
      await access.put(stateKey, turn);
      return { status: "renewed", activeTurn: turn };
    }),
    endDialogTurn: raw => run("endDialogTurn", raw, async (input, { stateKey }, access) => {
      const current = await active(access, stateKey);
      if (!current) return { status: "already_idle" };
      if (input.runToken !== undefined ? current.runToken !== input.runToken : current.runId !== input.expectedRunId) {
        return { status: "token_mismatch", activeTurn: summarize(current) };
      }
      await access.del(stateKey);
      return { status: "ended" };
    }),
    commitDialogTurn: raw => run("commitDialogTurn", raw, async (input, keys, access) => {
      const { dialogKey, stateKey, namespaceKey, idemKey } = keys;
      if (typeof access.batchWrite !== "function") return { status: "atomic_batch_unsupported" };
      const { mode, dialogRef, runToken, commandId, baseRevision, dialogRecord, messageRecords, keepTurnActive } = input;
      const idleSync = mode === "idle_sync";
      const idleStored = idleSync ? await getOptional(access, dialogKey) : undefined;
      const namespace = idleSync ? await checkNamespace(access, keys, dialogRef, idleStored) : undefined;
      if (namespace === "forbidden") return { status: "forbidden" };
      const { userId, dialogId } = dialogRef;
      if ((dialogRecord.id !== undefined && dialogRecord.id !== dialogId) ||
        (dialogRecord.userId !== undefined && dialogRecord.userId !== userId) ||
        (dialogRecord.type !== undefined && dialogRecord.type !== DataType.DIALOG)) {
        return { status: "invalid_request", field: "dialogRecord" };
      }
      const prefix = dialogMessageKey(dialogId, "");
      const seen = new Set<string>();
      for (const { key, value } of messageRecords) {
        const messageId = key.slice(prefix.length);
        if (!key.startsWith(prefix) || !isDialogTurnMessageId(messageId) || seen.has(key) ||
          (value.id !== undefined && value.id !== messageId)) return { status: "invalid_message_key", field: "messageRecords" };
        seen.add(key);
      }
      // Keep the legacy fingerprint for active turns so existing receipts remain replayable.
      const digest = fingerprint({ method: "commit", baseRevision, dialogRecord, messageRecords,
        ...(idleSync ? { mode } : { runToken, keepTurnActive: keepTurnActive === true }),
      });
      if (!("hash" in digest)) return digest;
      const receiptKey = idemKey(commandId);
      const prior = await getOptional(access, receiptKey) as Receipt | undefined;
      if (prior !== undefined) return prior.hash === digest.hash
        ? { status: "committed", replayed: true, dialogRevision: prior.dialogRevision, commandId, committedAt: prior.committedAt }
        : { status: "idempotency_conflict", commandId };
      const current = await active(access, stateKey);
      const stored = idleSync ? idleStored : await getOptional(access, dialogKey);
      const storedRevision = revisionOf(stored);
      if (idleSync) {
        if (current) return { ok: true, status: "busy", dialogKey, dialogRevision: storedRevision, activeTurn: summarize(current) };
      } else if (!current || current.runToken !== runToken) {
        return { status: "fenced", activeTurn: summarize(current), dialogRevision: storedRevision };
      }
      if (storedRevision !== baseRevision) return { status: "revision_conflict", expectedRevision: baseRevision, actualRevision: storedRevision };
      if (!idleSync && options.verifyNamespace && (await getOptional(access, namespaceKey) !== dialogKey ||
        (stored !== undefined && !await options.verifyNamespace(dialogRef, stored)))) return { status: "forbidden" };
      const dialogRevision = baseRevision + 1;
      const committedAt = now();
      await access.batchWrite([
        ...messageRecords.map(({ key, value }) => ({ type: "put" as const, key, value })),
        { type: "put", key: dialogKey, value: { ...dialogRecord,
          // A history writer may have read the header before a narrow memory patch.
          ...(isDialogTurnRecord(stored) && Object.hasOwn(stored, "memoryCaptureResult") ? { memoryCaptureResult: stored.memoryCaptureResult } : {}),
          ...(isDialogTurnRecord(stored) && Object.hasOwn(stored, "memoryEvents") ? { memoryEvents: stored.memoryEvents } : {}),
          id: dialogId, userId, type: DataType.DIALOG, dbKey: dialogKey, dialogRevision } },
        { type: "put", key: receiptKey, value: { ...digest, dialogRevision, committedAt } satisfies Receipt },
        ...(namespace === "unclaimed" ? [{ type: "put" as const, key: namespaceKey, value: dialogKey }] : []),
        ...(!idleSync && keepTurnActive !== true ? [{ type: "del" as const, key: stateKey }] : []),
      ]);
      return { status: "committed", replayed: false, dialogRevision, commandId, committedAt };
    }),
    patchDialogMetadata: raw => run("patchDialogMetadata", raw, async (input, { dialogKey, idemKey }, access) => {
      const { patch, commandId, expectedTitleUpdatedAt } = input;
      const key = commandId === undefined ? undefined : idemKey(commandId);
      if (key && typeof access.batchWrite !== "function") return { status: "atomic_batch_unsupported" };
      const digest = fingerprint({ method: "metadata", patch, ...(expectedTitleUpdatedAt !== undefined ? { expectedTitleUpdatedAt } : {}) });
      if (!("hash" in digest)) return digest;
      const prior = key ? await getOptional(access, key) as Receipt | undefined : undefined;
      if (prior !== undefined) return prior.hash === digest.hash
        ? { status: "patched", replayed: true, dialogRevision: prior.dialogRevision }
        : { status: "idempotency_conflict", commandId: commandId! };
      const row = await getOptional(access, dialogKey);
      if (!isDialogTurnRecord(row) || row.deletedAt) return { status: "not_found" };
      if (expectedTitleUpdatedAt !== undefined && (row.titleUpdatedAt ?? null) !== expectedTitleUpdatedAt) return { status: "title_conflict" };
      if (row.titleSource === "manual" && titleFields.some(field => Object.hasOwn(patch, field)) && patch.titleSource !== "manual") {
        return { status: "manual_title_protected" };
      }
      const dialogRevision = revisionOf(row);
      const { memoryEvents, ...fields } = patch;
      const value: Record<string, unknown> = { ...row, ...fields };
      if (memoryEvents) {
        const events = Array.isArray(row.memoryEvents) ? [...row.memoryEvents] : [];
        const eventKey = (event: unknown) => isDialogTurnRecord(event)
          ? JSON.stringify([event.type, event.sourceKind, event.content]) : undefined;
        const seen = new Set(events.map(eventKey));
        for (const event of memoryEvents) {
          const key = eventKey(event);
          if (!seen.has(key)) { events.push(event); seen.add(key); }
        }
        value.memoryEvents = events;
      }
      if (key) await access.batchWrite!([
        { type: "put", key: dialogKey, value },
        { type: "put", key, value: { ...digest, dialogRevision, committedAt: now() } satisfies Receipt },
      ]);
      else await access.put(dialogKey, value);
      return { status: "patched", dialogRevision, replayed: false };
    }),
  };
}
