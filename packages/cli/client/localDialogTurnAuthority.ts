import { createDialogTurnAuthority } from "../../database-engine/dialogTurnAuthority";
import type {
  AuthorityBatchOperation,
  AuthorityStore,
} from "../../database-engine/authorityStoreTypes";
import {
  DIALOG_TURN_DEFAULT_TTL_MS,
  type DialogActiveTurn,
  type DialogActiveTurnSummary,
  type DialogTurnAuthority,
  type DialogTurnHolderKind,
  type DialogTurnRef,
  type DialogTurnResult,
} from "shared/contracts/dialogTurnAuthority";
import type { HybridRecordStore } from "./hybridRecordStore";
import type { CliLocalRuntimeDb } from "./localRuntimeAdapterTypes";

type TurnStore = Parameters<typeof createDialogTurnAuthority>[0];

export type DialogTurnLease = {
  dialogRef: DialogTurnRef;
  runId: string;
  runToken: string;
  holder: string;
  holderKind: DialogTurnHolderKind;
  baseRevision: number;
  commandId: string;
  authority?: DialogTurnAuthority;
  keepTurnActive?: boolean;
};

export class DialogTurnBusyError extends Error {
  readonly errorCode = "dialog_busy" as const;
  readonly dialogRef: DialogTurnRef;
  readonly dialogRevision: number;
  readonly activeTurn: DialogActiveTurnSummary;

  constructor(args: {
    dialogRef: DialogTurnRef;
    dialogRevision: number;
    activeTurn: DialogActiveTurnSummary;
  }) {
    super(`Dialog is busy (activeRunId=${args.activeTurn.runId}, holder=${args.activeTurn.holder})`);
    this.name = "DialogTurnBusyError";
    this.dialogRef = args.dialogRef;
    this.dialogRevision = args.dialogRevision;
    this.activeTurn = args.activeTurn;
  }
}

export class DialogTurnCommitError extends Error {
  readonly status: string;
  readonly dialogRef: DialogTurnRef;
  readonly activeTurn?: DialogActiveTurnSummary | null;
  readonly expectedRevision?: number;
  readonly actualRevision?: number;

  constructor(args: {
    status: string;
    dialogRef: DialogTurnRef;
    message?: string;
    activeTurn?: DialogActiveTurnSummary | null;
    expectedRevision?: number;
    actualRevision?: number;
  }) {
    super(args.message ?? `Dialog turn commit rejected (${args.status})`);
    this.name = "DialogTurnCommitError";
    this.status = args.status;
    this.dialogRef = args.dialogRef;
    if (args.activeTurn !== undefined) this.activeTurn = args.activeTurn;
    if (args.expectedRevision !== undefined) this.expectedRevision = args.expectedRevision;
    if (args.actualRevision !== undefined) this.actualRevision = args.actualRevision;
  }
}

const attachedDialogTurnAuthorityMap = new WeakMap<object, DialogTurnAuthority>();
const embeddedDialogTurnAuthorityMap = new WeakMap<object, DialogTurnAuthority>();
const hybridStoreUnderlyingDbMap = new WeakMap<object, unknown>();
const fallbackDeletedKeysMap = new WeakMap<object, Set<string>>();

export function attachLocalDialogTurnAuthority<T extends object>(
  target: T,
  authority: DialogTurnAuthority,
): T {
  attachedDialogTurnAuthorityMap.set(target, authority);
  return target;
}

export function isDialogAuthorityProtectedStore(storeOrAuthority: unknown): boolean {
  if (!storeOrAuthority || typeof storeOrAuthority !== "object") return false;
  if (attachedDialogTurnAuthorityMap.has(storeOrAuthority)) return true;
  if (isAuthorityStoreLike(storeOrAuthority)) return true;
  const underlyingDb = hybridStoreUnderlyingDbMap.get(storeOrAuthority);
  if (underlyingDb && typeof underlyingDb === "object") {
    return (
      attachedDialogTurnAuthorityMap.has(underlyingDb) ||
      isAuthorityStoreLike(underlyingDb) ||
      (isCliLocalRuntimeDbLike(underlyingDb) &&
        typeof (underlyingDb as { status?: unknown }).status === "string")
    );
  }
  return false;
}

export function propagateLocalDialogTurnAuthority<T extends object>(
  source: unknown,
  target: T,
): T {
  if (source && typeof source === "object") {
    const attached = attachedDialogTurnAuthorityMap.get(source);
    if (attached) {
      attachedDialogTurnAuthorityMap.set(target, attached);
    }
  }
  return target;
}

export function registerHybridStoreUnderlyingDb<T extends object>(
  hybridStore: T,
  db: unknown,
): T {
  if (db !== undefined && db !== null) {
    hybridStoreUnderlyingDbMap.set(hybridStore, db);
  }
  return hybridStore;
}

export function isDialogTurnAuthority(value: unknown): value is DialogTurnAuthority {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.getDialogTurnState === "function" &&
    typeof candidate.beginDialogTurn === "function" &&
    typeof candidate.heartbeatDialogTurn === "function" &&
    typeof candidate.endDialogTurn === "function" &&
    typeof candidate.commitDialogTurn === "function" &&
    typeof candidate.patchDialogMetadata === "function"
  );
}

function createNotFoundError(): Error {
  return Object.assign(new Error("NotFound"), {
    notFound: true,
    name: "NotFoundError",
    code: "LEVEL_NOT_FOUND",
  });
}

function isAuthorityStoreLike(value: unknown): value is AuthorityStore {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.get === "function" &&
    typeof v.put === "function" &&
    typeof v.del === "function" &&
    typeof v.batchWrite === "function"
  );
}

function isCliLocalRuntimeDbLike(value: unknown): value is CliLocalRuntimeDb {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.get === "function" &&
    typeof v.put === "function" &&
    typeof v.del === "function" &&
    typeof v.batch === "function"
  );
}

function isHybridRecordStoreLike(value: unknown): value is HybridRecordStore & { del?: (key: string) => Promise<unknown> } {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.read === "function" &&
    typeof v.write === "function"
  );
}

function getDeletedKeys(store: object): Set<string> {
  let set = fallbackDeletedKeysMap.get(store);
  if (!set) {
    set = new Set<string>();
    fallbackDeletedKeysMap.set(store, set);
  }
  return set;
}

function adaptCliLocalRuntimeDbToTurnStore(db: CliLocalRuntimeDb): TurnStore {
  return {
    get: (key: string) => db.get(key),
    put: async (key: string, value: unknown) => {
      await db.put(key, value);
    },
    del: async (key: string) => {
      await db.del(key);
    },
    batchWrite: async (ops: AuthorityBatchOperation[]) => {
      const puts: Array<{ type: "put"; key: string; value: any }> = [];
      const dels: string[] = [];
      for (const op of ops) {
        if (op.type === "put") puts.push({ type: "put", key: op.key, value: op.value });
        else if (op.type === "del") dels.push(op.key);
      }
      if (puts.length > 0) await db.batch(puts);
      for (const key of dels) await db.del(key);
    },
  };
}

function adaptHybridRecordStoreToTurnStore(
  store: HybridRecordStore & { del?: (key: string) => Promise<unknown> },
): TurnStore {
  const deletedKeys = getDeletedKeys(store);
  const underlyingDb = hybridStoreUnderlyingDbMap.get(store) as
    | { del?: (key: string) => Promise<unknown> }
    | undefined;
  const deleteKey = async (key: string) => {
    deletedKeys.add(key);
    if (typeof store.del === "function") {
      await store.del(key);
    } else if (typeof underlyingDb?.del === "function") {
      await underlyingDb.del(key);
    }
  };
  return {
    get: async (key: string) => {
      if (deletedKeys.has(key)) throw createNotFoundError();
      const value = await store.read(key, { remote: false });
      if (value === null || value === undefined) {
        throw createNotFoundError();
      }
      return value;
    },
    put: async (key: string, value: unknown) => {
      deletedKeys.delete(key);
      await store.write(key, value);
    },
    del: deleteKey,
    batchWrite: async (ops: AuthorityBatchOperation[]) => {
      const putOps: Array<{ type: "put"; key: string; value: any }> = [];
      const delKeys: string[] = [];
      for (const op of ops) {
        if (op.type === "put") {
          putOps.push({ type: "put", key: op.key, value: op.value });
        } else if (op.type === "del") {
          delKeys.push(op.key);
        }
      }
      if (putOps.length > 0) {
        if (typeof store.batch === "function") {
          await store.batch(putOps);
        } else {
          for (const op of putOps) {
            await store.write(op.key, op.value);
          }
        }
        // Only clear deletedKeys after putOps succeed.
        for (const op of putOps) deletedKeys.delete(op.key);
      }
      for (const key of delKeys) {
        await deleteKey(key);
      }
    },
  };
}

/**
 * Resolve a `DialogTurnAuthority` from either:
 * 1) an already-constructed `DialogTurnAuthority`,
 * 2) a broker-backed `AuthorityStore` / `CliLocalRuntimeDb` / `HybridRecordStore`, or
 * 3) an embedded single-process `AuthorityStore` / `CliLocalRuntimeDb` / `HybridRecordStore`.
 */
export function resolveLocalDialogTurnAuthority(
  storeOrAuthority: unknown,
): DialogTurnAuthority {
  if (isDialogTurnAuthority(storeOrAuthority)) {
    return storeOrAuthority;
  }
  if (!storeOrAuthority || typeof storeOrAuthority !== "object") {
    throw new Error("Local dialog turn authority requires a store or authority instance");
  }
  const attached = attachedDialogTurnAuthorityMap.get(storeOrAuthority);
  if (attached) return attached;

  const cached = embeddedDialogTurnAuthorityMap.get(storeOrAuthority);
  if (cached) return cached;

  let authority: DialogTurnAuthority;
  if (isAuthorityStoreLike(storeOrAuthority)) {
    authority = createDialogTurnAuthority(storeOrAuthority);
  } else if (isCliLocalRuntimeDbLike(storeOrAuthority)) {
    authority = createDialogTurnAuthority(adaptCliLocalRuntimeDbToTurnStore(storeOrAuthority));
  } else if (isHybridRecordStoreLike(storeOrAuthority)) {
    authority = createDialogTurnAuthority(adaptHybridRecordStoreToTurnStore(storeOrAuthority));
  } else {
    throw new Error("Unsupported store type for local dialog turn authority");
  }
  embeddedDialogTurnAuthorityMap.set(storeOrAuthority, authority);
  return authority;
}

export function sanitizeDialogTurnIdentifier(raw: string, fallbackPrefix = "id"): string {
  const cleaned = raw.replace(/[\s\p{C}\uFEFF:/\\?#]+/gu, "-").replace(/^-+|-+$/g, "");
  const candidate = cleaned || fallbackPrefix;
  return candidate.length <= 256 ? candidate : candidate.slice(0, 256);
}

export async function acquireLocalDialogTurnLease(args: {
  authority: DialogTurnAuthority;
  dialogRef: DialogTurnRef;
  runId: string;
  holder: string;
  holderKind: DialogTurnHolderKind;
  commandId?: string;
  ttlMs?: number;
}): Promise<
  | {
      ok: true;
      lease: DialogTurnLease;
      replayed: boolean;
      dialogRevision: number;
      activeTurn: DialogActiveTurn;
    }
  | {
      ok: false;
      status: "busy";
      dialogRevision: number;
      activeTurn: DialogActiveTurnSummary;
    }
  | {
      ok: false;
      status: Exclude<DialogTurnResult<"beginDialogTurn">["status"], "acquired" | "busy">;
      result: DialogTurnResult<"beginDialogTurn">;
    }
> {
  const runId = sanitizeDialogTurnIdentifier(args.runId, "run");
  const commandId = sanitizeDialogTurnIdentifier(args.commandId ?? `commit-${runId}`, "cmd");
  const res = await args.authority.beginDialogTurn({
    dialogRef: args.dialogRef,
    runId,
    holder: args.holder,
    holderKind: args.holderKind,
    ...(args.ttlMs !== undefined ? { ttlMs: args.ttlMs } : {}),
  });
  if (res.status === "acquired") {
    return {
      ok: true,
      replayed: res.replayed,
      dialogRevision: res.dialogRevision,
      activeTurn: res.activeTurn,
      lease: {
        dialogRef: args.dialogRef,
        runId,
        runToken: res.activeTurn.runToken,
        holder: args.holder,
        holderKind: args.holderKind,
        baseRevision: res.dialogRevision,
        commandId,
        authority: args.authority,
      },
    };
  }
  if (res.status === "busy") {
    return {
      ok: false,
      status: "busy",
      dialogRevision: res.dialogRevision,
      activeTurn: res.activeTurn,
    };
  }
  return {
    ok: false,
    status: res.status,
    result: res,
  };
}

export function startDialogTurnHeartbeat(args: {
  authority: DialogTurnAuthority;
  dialogRef: DialogTurnRef;
  runToken: string;
  intervalMs?: number;
  ttlMs?: number;
  onLeaseLost?: () => void;
}): { stop: () => void } {
  const ttlMs = args.ttlMs ?? DIALOG_TURN_DEFAULT_TTL_MS;
  const intervalMs = args.intervalMs ?? Math.max(1_000, Math.floor(ttlMs / 3));
  let stopped = false;
  const timer = setInterval(() => {
    if (stopped) return;
    void args.authority
      .heartbeatDialogTurn({
        dialogRef: args.dialogRef,
        runToken: args.runToken,
        ttlMs,
      })
      .then(result => {
        if (result.status !== "token_mismatch" || !args.onLeaseLost || stopped) return;
        stopped = true;
        clearInterval(timer);
        args.onLeaseLost();
      })
      .catch(() => {});
  }, intervalMs);
  (timer as { unref?: () => void }).unref?.();
  return {
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
    },
  };
}
