import { isLevelNotFoundError } from "core/db/levelNotFoundError";
import type { AuthorityBatchGetItem } from "./authorityStoreTypes";
import { batchGetOptionalMap, readIteratorWindow, type NextvCapableIterator } from "./batchedIterator";

export const MIGRATION_LEDGER_PREFIX = "sys:migration:";

export type MigrationStatus = "completed" | "failed";

export interface MigrationLedgerRecord {
  id: string;
  version: number;
  status: MigrationStatus;
  startedAt: string;
  completedAt: string;
  stats: Record<string, number>;
  notes?: string;
}

export interface MigrationLedgerStore {
  get: (key: string) => Promise<unknown>;
  put: (key: string, value: unknown) => Promise<unknown>;
  batchGet?: (keys: readonly string[]) => Promise<AuthorityBatchGetItem[]>;
  iterator?: (options: {
    gte: string;
    lte: string;
    fillCache?: boolean;
  }) => AsyncIterable<[string, unknown]> | Iterable<[string, unknown]>;
}

export interface RequiredMigrationCheckResult {
  ok: boolean;
  missing: string[];
  incomplete: string[];
  completed: string[];
}

export function migrationLedgerKey(id: string): string {
  const trimmed = id.trim();
  if (!trimmed || /[:/\s\0\uffff]/.test(trimmed)) {
    throw new Error(`Invalid migration id "${id}".`);
  }
  return `${MIGRATION_LEDGER_PREFIX}${trimmed}`;
}

function isLedgerRecord(value: unknown): value is MigrationLedgerRecord {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as MigrationLedgerRecord).id === "string" &&
    typeof (value as MigrationLedgerRecord).status === "string"
  );
}

export async function readMigrationRecord(
  store: Pick<MigrationLedgerStore, "get">,
  id: string,
): Promise<MigrationLedgerRecord | null> {
  try {
    const raw = await store.get(migrationLedgerKey(id));
    return isLedgerRecord(raw) ? raw : null;
  } catch (error) {
    if (isLevelNotFoundError(error)) return null;
    throw error;
  }
}

export async function recordMigrationRun(
  store: Pick<MigrationLedgerStore, "put">,
  record: MigrationLedgerRecord,
): Promise<MigrationLedgerRecord> {
  const key = migrationLedgerKey(record.id);
  await store.put(key, record);
  return record;
}

export async function listMigrationRecords(
  store: Pick<MigrationLedgerStore, "iterator">,
): Promise<MigrationLedgerRecord[]> {
  if (typeof store.iterator !== "function") return [];
  const rows: MigrationLedgerRecord[] = [];
  await readIteratorWindow(
    store.iterator({
      gte: MIGRATION_LEDGER_PREFIX,
      lte: `${MIGRATION_LEDGER_PREFIX}\uffff`,
      fillCache: false,
    }) as NextvCapableIterator,
    {
      batchSize: 256,
      onBatch: (chunk) => {
        for (let i = 0; i < chunk.length; i++) {
          const [key, value] = chunk[i]!;
          if (!String(key).startsWith(MIGRATION_LEDGER_PREFIX)) continue;
          if (isLedgerRecord(value)) rows.push(value);
        }
      },
    },
  );
  rows.sort((a, b) => a.id.localeCompare(b.id));
  return rows;
}

export async function checkRequiredMigrations(
  store: Pick<MigrationLedgerStore, "get"> & Partial<Pick<MigrationLedgerStore, "batchGet">>,
  requiredIds: readonly string[],
): Promise<RequiredMigrationCheckResult> {
  const missing: string[] = [];
  const incomplete: string[] = [];
  const completed: string[] = [];

  const keys = requiredIds.map((id) => migrationLedgerKey(id));
  const byKey = await batchGetOptionalMap(store, keys);

  for (let i = 0; i < requiredIds.length; i++) {
    const id = requiredIds[i]!;
    const raw = byKey.get(keys[i]!);
    const rec = isLedgerRecord(raw) ? raw : null;
    if (!rec) {
      missing.push(id);
    } else if (rec.status !== "completed") {
      incomplete.push(id);
    } else {
      completed.push(id);
    }
  }

  return {
    ok: missing.length === 0 && incomplete.length === 0,
    missing,
    incomplete,
    completed,
  };
}
