import type { AgentAutomationConfig, AgentAutomationMisfirePolicy, AgentAutomationPreflightCheck, AgentAutomationStopPolicy, AgentAutomationTrigger } from "app/types";
import { computeNextScheduledAt } from "chat/dialog/schedule";
import { isRecord } from "core/isRecord";
import type { AuthorityConditionalPutResult, AuthorityStore } from "../../database-engine/authorityStoreTypes";
import { createCliLocalAutomationRevisionWriter, getDefaultCliLocalRuntimeAuthority } from "../localRuntimeAuthority";
import { resolveLocalUserId } from "../client/cliAgentConfigHelpers";

export type LocalAutomationRecord = {
  id: string;
  revision: number;
  ownerUserId: string;
  title: string;
  ownerAgentKey: string;
  instruction: string;
  status: AgentAutomationConfig["status"];
  runStatus: NonNullable<AgentAutomationConfig["runStatus"]>;
  trigger: AgentAutomationTrigger;
  executionTarget: { kind: "local" };
  misfirePolicy: AgentAutomationMisfirePolicy;
  stopPolicy?: AgentAutomationStopPolicy;
  preflight?: AgentAutomationPreflightCheck;
  runCount: number;
  lastRunAt?: number;
  lastRunDialogId?: string;
  lastRunError?: string;
  lastPreflightAt?: number;
  lastPreflightStatus?: AgentAutomationConfig["lastPreflightStatus"];
  createdAt: number;
  updatedAt: number;
};

type SweepPatch = Partial<Pick<LocalAutomationRecord, "status" | "runStatus" | "trigger" | "runCount" |
  "lastRunAt" | "lastRunDialogId" | "lastRunError" | "lastPreflightAt" | "lastPreflightStatus">>;

type CreateInput = { title: unknown; ownerAgentKey: unknown; instruction: unknown; trigger: unknown;
  misfirePolicy?: unknown; stopPolicy?: unknown; preflight?: unknown; status?: unknown };

const invalid = (field: string): never => { throw new Error(`Invalid local automation ${field}`); };
const requiredText = (value: unknown, field: string) => {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) return invalid(field);
  return value.trim();
};
const hasOnly = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).every(key => keys.includes(key));
const integerIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;

function normalizeTrigger(value: unknown, now: number): AgentAutomationTrigger {
  if (!isRecord(value)) return invalid("trigger");
  if (value.type === "cron" && hasOnly(value, ["type", "expression"])) {
    const expression = requiredText(value.expression, "cron expression");
    const nextWakeAt = computeNextScheduledAt(expression, now);
    if (nextWakeAt === null) return invalid("cron expression (no future occurrence)");
    return { type: "cron", expression, nextWakeAt };
  }
  if (value.type === "once" && hasOnly(value, ["type", "runAt"])) {
    const raw = value.runAt;
    let runAt = typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : raw;
    if (typeof runAt === "string") {
      const iso = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i.exec(runAt);
      const date = iso ? new Date(`${iso[1]}T00:00:00Z`) : null;
      if (!iso || !date || !Number.isFinite(date.getTime()) || !date.toISOString().startsWith(`${iso[1]}T`)) return invalid("once.runAt");
      runAt = Date.parse(runAt);
    }
    if (!integerIn(runAt, 1, 8.64e15)) return invalid("once.runAt");
    return { type: "once", runAt };
  }
  return invalid("trigger");
}

function normalizeStopPolicy(value: unknown): AgentAutomationStopPolicy | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || !hasOnly(value, ["maxRuns", "stopOnSuccess"])) return invalid("stopPolicy");
  const { maxRuns, stopOnSuccess } = value;
  if (maxRuns !== undefined && !integerIn(maxRuns, 1, 10000)) return invalid("stopPolicy.maxRuns");
  if (stopOnSuccess !== undefined && typeof stopOnSuccess !== "boolean") return invalid("stopPolicy.stopOnSuccess");
  return { maxRuns, stopOnSuccess };
}

function normalizePreflight(value: unknown): AgentAutomationPreflightCheck | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || value.kind !== "command" || !hasOnly(value, ["kind", "command", "args", "cwd", "timeoutMs"])) return invalid("preflight");
  const { command, args, cwd, timeoutMs } = value;
  if (typeof command !== "string" || !command.trim() || command.length > 512 || /[\u0000-\u001f\u007f-\u009f]/.test(command)) return invalid("preflight.command");
  if (args !== undefined && (!Array.isArray(args) || args.length > 64 ||
    !Array.from(args).every(arg => typeof arg === "string" && arg.length <= 2048 && !arg.includes("\0")))) return invalid("preflight.args");
  if (cwd !== undefined && (typeof cwd !== "string" || !cwd.trim() || cwd.length > 1024 || cwd.includes("\0"))) return invalid("preflight.cwd");
  if (timeoutMs !== undefined && !integerIn(timeoutMs, 1000, 60000)) return invalid("preflight.timeoutMs");
  return { kind: "command", command, args: args === undefined ? undefined : [...args], cwd, timeoutMs };
}

export class LocalAutomationConflictError extends Error {
  constructor() { super("revision_conflict"); }
}

function requireUpdated(result: AuthorityConditionalPutResult) {
  if (result.status !== "updated") throw new LocalAutomationConflictError();
}

export function createLocalAutomationRepository({ authority, authenticatedUserId, now = Date.now }: {
  authority: AuthorityStore; authenticatedUserId: string; now?: () => number;
}) {
  const writer = createCliLocalAutomationRevisionWriter(authority, authenticatedUserId);
  const assertLocal = (row: unknown, key: string): LocalAutomationRecord => {
    if (
      !isRecord(row) ||
      typeof row.id !== "string" ||
      !integerIn(row.revision, 1, Number.MAX_SAFE_INTEGER) ||
      row.ownerUserId !== authenticatedUserId ||
      !isRecord(row.executionTarget) ||
      row.executionTarget.kind !== "local" ||
      writer.key(row.id) !== key
    ) {
      throw new Error("Invalid local automation record identity");
    }
    return row as LocalAutomationRecord;
  };
  const get = async (id: string): Promise<LocalAutomationRecord | null> => {
    const key = writer.key(id);
    // Broker get() surfaces missing keys as a generic protocol error. An
    // exact-range iterator distinguishes absence from a failed broker read.
    for await (const [, row] of authority.iterator({ gte: key, lte: key })) {
      return assertLocal(row, key);
    }
    return null;
  };
  const readExpected = async (id: string, revision: number) => {
    const row = await get(id);
    if (!row || row.revision !== revision) throw new LocalAutomationConflictError();
    return row;
  };
  const update = async (row: LocalAutomationRecord, patch: SweepPatch) => {
    const updated = { ...row, ...patch, revision: row.revision + 1, updatedAt: now() };
    requireUpdated(await writer.update(row.id, row.revision, updated));
    return updated;
  };
  return {
    get,
    async list(): Promise<LocalAutomationRecord[]> {
      const rows: LocalAutomationRecord[] = [];
      for await (const [key, row] of authority.iterator({ gte: writer.prefix, lt: writer.prefix + "\uffff" })) {
        rows.push(assertLocal(row, key));
      }
      return rows;
    },
    async create(input: CreateInput): Promise<LocalAutomationRecord> {
      const timestamp = now();
      const status = input.status === undefined ? "active" : input.status;
      if (status !== "active" && status !== "paused") return invalid("status");
      const misfirePolicy = input.misfirePolicy === undefined ? "coalesce" : input.misfirePolicy;
      if (misfirePolicy !== "coalesce" && misfirePolicy !== "skip") return invalid("misfirePolicy");
      const value: Omit<LocalAutomationRecord, "id" | "revision"> = {
        ownerUserId: authenticatedUserId,
        title: requiredText(input.title, "title"),
        ownerAgentKey: requiredText(input.ownerAgentKey, "ownerAgentKey"),
        instruction: requiredText(input.instruction, "instruction"),
        trigger: normalizeTrigger(input.trigger, timestamp),
        executionTarget: { kind: "local" }, misfirePolicy, status, runStatus: "idle", runCount: 0,
        stopPolicy: normalizeStopPolicy(input.stopPolicy), preflight: normalizePreflight(input.preflight),
        createdAt: timestamp, updatedAt: timestamp,
      };
      const { row, result } = await writer.create(value);
      requireUpdated(result);
      return row;
    },
    async setStatus(id: string, revision: number, status: "active" | "paused") {
      if (status !== "active" && status !== "paused") return invalid("status");
      const row = await readExpected(id, revision);
      if (row.runStatus === "running") throw new Error("automation_running");
      if (row.status !== "active" && row.status !== "paused") throw new Error("automation_terminal");
      return update(row, { status });
    },
    async remove(id: string, revision: number) {
      const row = await readExpected(id, revision);
      if (row.runStatus === "running") throw new Error("automation_running");
      requireUpdated(await writer.remove(id, revision));
    },
    async updateAfterSweep(id: string, revision: number, patch: SweepPatch) {
      return update(await readExpected(id, revision), patch);
    },
  };
}

export type LocalAutomationRepository = ReturnType<typeof createLocalAutomationRepository>;

export async function openLocalAutomationRepository(env: NodeJS.ProcessEnv) {
  const authority = await getDefaultCliLocalRuntimeAuthority({ env });
  return createLocalAutomationRepository({ authority, authenticatedUserId: resolveLocalUserId(env) });
}
