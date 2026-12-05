import { isLevelNotFoundError } from "database/levelNotFoundError";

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
  iterator?: (options: {
    gte: string;
    lte: string;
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
  for await (const [key, value] of store.iterator({
    gte: MIGRATION_LEDGER_PREFIX,
    lte: `${MIGRATION_LEDGER_PREFIX}\uffff`,
  })) {
    if (!String(key).startsWith(MIGRATION_LEDGER_PREFIX)) continue;
    if (isLedgerRecord(value)) rows.push(value);
  }
  rows.sort((a, b) => a.id.localeCompare(b.id));
  return rows;
}

export async function checkRequiredMigrations(
  store: Pick<MigrationLedgerStore, "get">,
  requiredIds: readonly string[],
): Promise<RequiredMigrationCheckResult> {
  const missing: string[] = [];
  const incomplete: string[] = [];
  const completed: string[] = [];

  for (const id of requiredIds) {
    const rec = await readMigrationRecord(store, id);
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
