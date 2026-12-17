import { write as writeFd } from "node:fs";
import { Writable } from "node:stream";
import type { AgentCommandDeps } from "./agentCommandSupport";
import type { CliFetchImpl } from "./cliFetch";
import { fetchWithTransientRetry } from "./client/localRuntimeFetchRetry";
import { DRAIN_EXHAUSTED_USER_MESSAGE, isDrainExhaustedResponse } from "core/drainReason";
import { buildSpaceLookup, getSpaceContentKeys } from "./cliSpaceHelpers";
import {
  parseUserIdFromAuthToken,
  readOption,
  resolveAuthToken,
  resolveDeleteServerCandidates,
  resolveServerCandidates,
  resolveServerUrl,
} from "./cliEnvHelpers";
import {
  deleteDbRecordOnServers,
  listUserRecordsFromServers,
  readDbRecordFromServers,
  readLiveDbRecordAfterTombstoneMerge,
} from "./globalRecordOperations";
import {
  deleteDialogAttachmentCandidates,
  planDialogAttachmentCleanup,
} from "./dialogAttachmentCleanup";
import { createClientLogger } from "core/clientLogger";
import { toErrorMessage } from "core/errorMessage";
import { isRecord } from "core/isRecord";
import {
  dialogIdFromKey,
  isSupportedDialogId,
  parseDialogPathIdentity,
  splitDialogKeyIdentity,
} from "core/dialogKeyIdentity";
import { asOptionalTrimmedString } from "core/optionalString";
import { DEFAULT_LOCAL_API_ORIGIN, isLoopbackHostname } from "../core/localOrigins";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { getDefaultCliLocalRuntimeDb } from "./localRuntimeAuthority";
import { resolveLocalDialogDbCandidates, resolveNoloHome, resolveServerDbPath } from "../database-engine/dbPath";
import { parsePositiveFiniteNumberOrFallback } from "core/positiveFiniteNumberOrFallback";
import { parsePositiveIntegerOrFallback } from "core/positiveIntegerOrFallback";
import { asRecordOrEmpty } from "core/recordOrEmpty";
import {
  asNonEmptyStringArray,
  asTrimmedNonEmptyStringArray,
} from "core/stringArray";
import { asTrimmedString } from "core/trimmedString";
import { isLevelNotFoundError } from "database/levelNotFoundError";
import { isLevelLockError } from "database/levelLockError";
import {
  boundSummaryText,
  buildDialogReadEnvelope,
  projectDialogReadForAgent,
} from "../agent-runtime/dialogReadProjection";

import { loadLocalRunChildDialogIds } from "./tui/localRunChildDialogIds";
import { t } from "./tui/i18n";

const logger = createClientLogger("cli:dialog");

type ReadSource = "http" | "local-db-fallback";

type HttpAttempt = {
  base: string;
  ok: boolean;
  status?: number;
  message?: string;
};

export type ListedDialog = {
  id: string;
  dbKey: string;
  title: string;
  status: string | null;
  updatedAt: string | number | null;
  createdAt: string | number | null;
  spaceId: string | null;
  triggerType: string | null;
  executionMode?: string | null;
  parentDialogId: string | null;
  primaryAgentKey: string | null;
  agentKeys: string[];
};

const DEFAULT_DIALOG_LIST_LIMIT = 50;
const DEFAULT_DIALOG_QUERY_LIMIT = 50;
const UNBOUNDED_DIALOG_CAP = 100_000;
const VALUE_FLAGS = new Set([
  "--limit",
  "--offset",
  "--exclude-dialog",
  "--row-dbkey",
  "--server",
  "--server-url",
  "--space",
  "--space-id",
  "--subject-id",
  "--subject-kind",
  "--subject-role",
  "--token",
  "--machine-key",
  "--user",
  "--max-response-chars",
  "--per-dialog",
]);

type ResultLimit = {
  limit: number | null;
  unlimited: boolean;
  fromDefault: boolean;
};

function hasFlag(args: string[], flag: string) {
  return args.includes(flag);
}

function readFirstPositional(args: string[]) {
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    if (VALUE_FLAGS.has(value)) {
      index += 1;
      continue;
    }
    if (!value.startsWith("-")) return value;
  }
  return undefined;
}

function readAllPositional(args: string[]) {
  const positionals: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    if (VALUE_FLAGS.has(value)) {
      index += 1;
      continue;
    }
    if (!value.startsWith("-")) {
      positionals.push(value);
    }
  }
  return positionals;
}

/**
 * Resolve list/query result limit.
 * - default: fallback
 * - --all or --limit 0: unlimited
 * - --limit N (N>0): N
 */
function resolveResultLimit(args: string[], fallback: number): ResultLimit {
  if (hasFlag(args, "--all")) {
    return { limit: null, unlimited: true, fromDefault: false };
  }
  const raw = readOption(args, "--limit");
  if (!raw) {
    return { limit: fallback, unlimited: false, fromDefault: true };
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return { limit: fallback, unlimited: false, fromDefault: true };
  }
  if (parsed === 0) {
    return { limit: null, unlimited: true, fromDefault: false };
  }
  return { limit: Math.max(1, Math.floor(parsed)), unlimited: false, fromDefault: false };
}

function readOffset(args: string[]) {
  const raw = readOption(args, "--offset");
  if (!raw) return 0;
  return Math.floor(parsePositiveFiniteNumberOrFallback(raw, 0));
}

/** Stream pretty JSON without one intermediate stringify of huge nested arrays when possible. */
function writeJsonStream(output: { write(chunk: string): unknown }, value: unknown): void {
  if (Array.isArray(value)) {
    output.write("[\n");
    for (let i = 0; i < value.length; i++) {
      const pretty = JSON.stringify(value[i], null, 2);
      const indented = pretty
        .split("\n")
        .map((line) => `  ${line}`)
        .join("\n");
      output.write(i === 0 ? indented : `,\n${indented}`);
    }
    output.write("\n]\n");
    return;
  }
  if (isRecord(value)) {
    const record = value;
    // Stream large dialogs/items arrays field-by-field to avoid one giant intermediate string.
    const largeArrayKey = ["dialogs", "items", "messages"].find((key) => Array.isArray(record[key]));
    if (largeArrayKey && Array.isArray(record[largeArrayKey]) && (record[largeArrayKey] as unknown[]).length > 32) {
      const items = record[largeArrayKey] as unknown[];
      output.write("{\n");
      let wrote = false;
      for (const [key, fieldValue] of Object.entries(record)) {
        if (key === largeArrayKey) continue;
        const pretty = JSON.stringify(fieldValue, null, 2)
          .split("\n")
          .map((line, idx) => (idx === 0 ? line : `  ${line}`))
          .join("\n");
        output.write(`${wrote ? ",\n" : ""}  ${JSON.stringify(key)}: ${pretty}`);
        wrote = true;
      }
      output.write(`${wrote ? ",\n" : ""}  ${JSON.stringify(largeArrayKey)}: [\n`);
      for (let i = 0; i < items.length; i++) {
        const pretty = JSON.stringify(items[i], null, 2);
        const indented = pretty
          .split("\n")
          .map((line) => `    ${line}`)
          .join("\n");
        output.write(i === 0 ? indented : `,\n${indented}`);
      }
      output.write("\n  ]\n}\n");
      return;
    }
  }
  output.write(`${JSON.stringify(value, null, 2)}\n`);
}

/** Bun's process.stdout callback/end can hide EPIPE; await native writes for machine exports. */
async function writeDialogReadJson(output: { write(chunk: string): unknown }, json: string): Promise<void> {
  const text = `${json}\n`;
  if (output === process.stdout) {
    const bytes = Buffer.from(text, "utf8");
    let offset = 0;
    while (offset < bytes.length) {
      const written = await new Promise<number>((resolve, reject) => {
        const attempt = () => writeFd(1, bytes, offset, Math.min(16_384, bytes.length - offset), null, (error, count) => {
          // stdout is nonblocking in Bun. A full pipe is backpressure, not a failed export.
          if (error?.code === "EAGAIN" || error?.code === "EWOULDBLOCK") {
            setTimeout(attempt, 1);
          } else if (error) reject(error);
          else resolve(count);
        });
        attempt();
      });
      if (written <= 0) throw new Error("stdout write made no progress");
      offset += written;
    }
  } else if (output instanceof Writable) {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let writeStarted = false;
      let stateCheck: ReturnType<typeof setInterval> | undefined;
      const cleanup = () => {
        clearInterval(stateCheck);
        output.off("error", onError);
        output.off("close", checkState);
        output.off("finish", checkState);
      };
      const settle = (error?: Error | null) => {
        if (settled) return;
        settled = true;
        // A failed write callback precedes Writable's error event. Keep its listener
        // through that turn, then remove every listener before returning failure.
        if (error) setTimeout(() => { cleanup(); reject(error); }, 0);
        else { cleanup(); resolve(); }
      };
      const onError = (error: Error) => settle(error);
      const checkState = () => {
        if (output.errored) settle(output.errored);
        else if (output.destroyed || output.closed || output.writableFinished || (!writeStarted && output.writableEnded)) {
          settle(new Error("stdout Writable closed before write completion"));
        }
      };
      output.on("error", onError);
      output.on("close", checkState);
      output.on("finish", checkState);
      checkState();
      if (settled) return;
      // emitClose:false permits asynchronous destroy with no event or write callback.
      stateCheck = setInterval(checkState, 10);
      try {
        // end() after this point still flushes the accepted write; await its callback.
        writeStarted = true;
        output.write(text, (error) => settle(error));
        checkState();
      } catch (error) {
        settle(error instanceof Error ? error : new Error(String(error)));
      }
    });
  } else {
    // OutputLike only promises write(chunk), e.g. synchronous capture collectors.
    output.write(text);
  }
}

function writeJsonlStream(output: { write(chunk: string): unknown }, items: unknown[]): void {
  for (const item of items) {
    output.write(`${JSON.stringify(item)}\n`);
  }
}

function getDialogIdFromKey(dbKey: string) {
  return dialogIdFromKey(dbKey);
}

function resolveDialogInput(rawInput: string, userId: string) {
  const raw = rawInput.trim();
  if (raw.startsWith("http://") || raw.startsWith("https://")) {
    const url = new URL(raw);
    const identity = parseDialogPathIdentity(url.pathname);
    if (!identity) {
      throw new Error(`Unsupported dialog URL path: ${url.pathname}`);
    }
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

export function normalizeDialogRecord(record: any, fallbackDbKey?: string): ListedDialog | null {
  const dbKey = asOptionalTrimmedString(record?.dbKey) ?? fallbackDbKey ?? "";
  const id =
    asOptionalTrimmedString(record?.id) ??
    (dbKey ? getDialogIdFromKey(dbKey) : "");
  if (!dbKey || !id) return null;

  return {
    id,
    dbKey,
    title:
      asOptionalTrimmedString(record?.title) ??
      asOptionalTrimmedString(record?.taskLabel) ??
      "(untitled)",
    status: typeof record?.status === "string" ? record.status : null,
    updatedAt:
      typeof record?.updatedAt === "string" || typeof record?.updatedAt === "number"
        ? record.updatedAt
        : typeof record?.updated_at === "string" || typeof record?.updated_at === "number"
          ? record.updated_at
          : null,
    createdAt:
      typeof record?.createdAt === "string" || typeof record?.createdAt === "number"
        ? record.createdAt
        : typeof record?.created === "string" || typeof record?.created === "number"
          ? record.created
          : null,
    spaceId: typeof record?.spaceId === "string" && record.spaceId.trim() ? record.spaceId : null,
    triggerType: typeof record?.triggerType === "string" ? record.triggerType : null,
    executionMode:
      asOptionalTrimmedString(record?.executionMode) ??
      asOptionalTrimmedString(record?.runtimeBinding?.executionMode) ??
      null,
    parentDialogId: asOptionalTrimmedString(record?.parentDialogId) ?? null,
    primaryAgentKey:
      typeof record?.primaryAgentKey === "string" && record.primaryAgentKey.trim()
        ? record.primaryAgentKey
        : null,
    agentKeys: Array.isArray(record?.agentKeys)
      ? record.agentKeys.filter((agent: unknown): agent is string => typeof agent === "string")
      : [],
  };
}

export function sortDialogs(dialogs: ListedDialog[]) {
  return dialogs.sort((a, b) => {
    const ta = a.updatedAt ?? a.createdAt ?? 0;
    const tb = b.updatedAt ?? b.createdAt ?? 0;
    const left = typeof ta === "number" ? ta : Date.parse(String(ta)) || 0;
    const right = typeof tb === "number" ? tb : Date.parse(String(tb)) || 0;
    return right - left;
  });
}

export function isScheduledDialog(record: ListedDialog) {
  return (
    record.triggerType === "automation_run" ||
    record.triggerType === "scheduled_run" ||
    Boolean((record as { parentAutomationKey?: unknown }).parentAutomationKey) ||
    Boolean((record as { parentTaskKey?: unknown }).parentTaskKey)
  );
}

/**
 * 服务端后台派发/历史无执行模式标注的 run 子对话判据。依据 saveDialog 的写入：
 * `callerType === "localhost" ? "localhost" : runtimeAutomationKey ? "automation_run" : "api"`。
 * - `executionMode === "foreground"`（如用户主动发起的 `nolo chat --server` / 前台 `nolo agent run --server`）
 *   属于用户前台交互对话，不视为后台派发子对话（若带 `parentDialogId`，仍由 `isChildDialogByField` 识别为子对话）。
 * - `executionMode === "background"` 或缺省（历史未落盘 executionMode 的后台/API run）仍命中；
 *   用户自己开的 `none` / `cli-local` 对话不命中。
 * 注意：app 端创建的 run 子对话没有 triggerType，本判据识别不到（已知残留限制）。
 */
export function isRunSpawnedDialog(record: ListedDialog) {
  if (record.triggerType !== "api" && record.triggerType !== "localhost") {
    return false;
  }
  return record.executionMode?.trim().toLowerCase() !== "foreground";
}

/**
 * 子对话判据（依据记录上的 parentDialogId 字段）：parentDialogId 非空且不等于自身 id 才算子对话。
 * 自引用（parentDialogId === id）是历史脏数据，视为非子对话。
 * 无父引用的历史子对话（如 app 端创建的字段最少的那类）识别不到，需配合 isRunSpawnedDialog 与本机 run 记录兜底。
 */
export function isChildDialogByField(record: ListedDialog) {
  return Boolean(record.parentDialogId) && record.parentDialogId !== record.id;
}

/**
 * 子对话（不含 scheduled）：run 派发产生的会话，三者并集——
 * ① triggerType=api/localhost；② 本机 run 记录命中的 dialogId；③ parentDialogId 字段判据。
 */
function isChildDialog(record: ListedDialog, localChildIds: ReadonlySet<string>) {
  return isRunSpawnedDialog(record) || localChildIds.has(record.id) || isChildDialogByField(record);
}

type DialogListVisibilityOptions = {
  /** 放行 scheduled 自动化 run 对话。 */
  includeScheduled?: boolean;
  /** 放行子对话（isChildDialog 命中的全部类别）。 */
  includeChild?: boolean;
};

/**
 * `/history` picker 与 `nolo dialog list` 共用的「默认隐藏」判据（唯一实现，两端不得各自复刻）。
 * 默认隐藏 = isScheduledDialog ∪ isChildDialog。两个开关各自只放行自己那一类、互不影响：
 * includeScheduled 只放行 scheduled；includeChild 只放行子对话。picker 不传开关，即全部隐藏。
 */
export function isHiddenFromDialogList(
  record: ListedDialog,
  localChildIds: ReadonlySet<string>,
  options: DialogListVisibilityOptions = {},
) {
  if (!options.includeScheduled && isScheduledDialog(record)) return true;
  if (!options.includeChild && isChildDialog(record, localChildIds)) return true;
  return false;
}

function printListUsage(output: { write(chunk: string): unknown }) {
  output.write(`Usage:
  nolo dialog list [--space <spaceId|spaceUrl>] [--limit ${DEFAULT_DIALOG_LIST_LIMIT}] [--offset <n>] [--all] [--json] [--jsonl] [--ids-only] [--include-scheduled] [--include-child]

Options:
  --space <space>       List current user's dialogs attached to one space.
  --limit <n>           Maximum dialogs to return. Default: ${DEFAULT_DIALOG_LIST_LIMIT}. Use 0 or --all for full dump.
  --offset <n>          Skip first n dialogs after sort/filter (paging).
  --all                 Full dump (same as --limit 0). Prefer --jsonl for large results.
  --include-scheduled   Include scheduled automation run dialogs (hidden by default). Independent of --include-child.
  --include-child       Include child run dialogs (hidden by default): background/legacy api or localhost runs,
                        dialogs in the local run record set, or with a parentDialogId pointing to another dialog.
                        Independent of --include-scheduled.
  --json                Print machine-readable JSON object.
  --jsonl               Stream one dialog JSON object per line (lowest memory).
  --ids-only            Print only dialog ids.
  --server <url>        Override NOLO_SERVER/BASE_URL.
  --token <jwt>         Override AUTH_TOKEN.

Lists merge global server candidates and ignore newer tombstones.
Human default is a short summary; use --json/--jsonl for automation.
`);
}

function printDeleteUsage(output: { write(chunk: string): unknown }) {
  output.write(`Usage:
  nolo dialog delete <dialogId|dialogKey|dialogUrl...> [--yes] [--include-attachments] [--include-referenced-attachments] [--json]

Options:
  --yes                  Actually delete. Without this, the command is a dry-run.
  --include-attachments  Also delete files explicitly owned by this dialog/messages.
  --include-referenced-attachments
                         Also delete same-account user-owned files referenced by this dialog.
  --json                 Print machine-readable JSON.
  --server <url>         Prefer this server and include it in global deletion.
  --token <jwt>          Override AUTH_TOKEN.

Deletes are global across the selected/profile server plus known Nolo cluster peers.
Attachment cleanup is conservative by default. Use --include-referenced-attachments only
when you intentionally want to remove user-owned files referenced by the dialog too.
`);
}

function printReadUsage(output: { write(chunk: string): unknown }) {
  output.write(`Usage:
  nolo dialog read <dialogId|dialogKey|dialogUrl> [limit]

Options:
  --server <url>  Prefer this server when reading by raw dialog id.
  --token <jwt>   Override AUTH_TOKEN.
  --user <userId> Override dialog owner for raw dialog ids.
  --max-response-chars <n>
                  Cap the serialized response for agent/automation callers
                  (shared budget projection; oversized fields are head-truncated
                  with projection stats). Omit for the default full human export.

Reads dialog metadata and messages as JSON.
`);
}

function printStatusUsage(output: { write(chunk: string): unknown }) {
  output.write(`Usage:
  nolo dialog status <dialogId|dialogKey|dialogUrl>

Options:
  --server <url>  Prefer this server when reading by raw dialog id.
  --token <jwt>   Override AUTH_TOKEN.
  --user <userId> Override dialog owner for raw dialog ids.

Prints compact dialog run status and next-step hints.
`);
}

function printQueryUsage(output: { write(chunk: string): unknown }) {
  output.write(`Usage:
  nolo dialog query --subject-kind <kind> --subject-id <id> [--subject-role <role>]
  nolo dialog query --row-dbkey <rowDbKey>

Options:
  --row-dbkey <dbKey>       Convenience target for table-row task subject refs.
  --subject-kind <kind>     Generic subject ref kind. Defaults to table-row with --row-dbkey.
  --subject-id <id>         Generic subject ref id. Defaults to --row-dbkey.
  --subject-role <role>     Optional role included in the query payload.
  --limit <n>               Query limit. Default: ${DEFAULT_DIALOG_QUERY_LIMIT}. Use 0 or --all for full dump.
  --all                     Full dump (same as --limit 0). Prefer --jsonl for large results.
  --exclude-dialog <id>     Exclude one dialog id or dbKey from evidence results.
  --allow-empty             Exit 0 when no dialogs match.
  --json                    Print machine-readable JSON object.
  --jsonl                   Stream one dialog JSON object per line.
  --server <url>            Target server. Defaults to NOLO_SERVER/BASE_URL/profile.
  --token <jwt>             Override AUTH_TOKEN.

Reads dialog evidence by dialog.subjectRefs through the server query endpoint.
It is read-only and does not write task rows, row-side evidence caches, or retired orchestration metadata.
`);
}

function isHelpArg(value?: string) {
  return value === "-h" || value === "--help";
}

function readDialogLimitArg(args: string[], fallback: number) {
  const explicit = readOption(args, "--limit");
  const positional = args.find((value, index) =>
    index > 0 && /^\d+$/.test(value) && args[index - 1] !== "--limit"
  );
  const raw = explicit ?? positional;
  if (!raw) return fallback;
  return parsePositiveIntegerOrFallback(raw, fallback);
}

/**
 * Agent bridge 专用预算 flag（--max-response-chars <n>）。
 * 人工 `nolo dialog read` 不带它 → 返回 null，走完整导出路径，
 * 与 Agent bridge 显式分离；带它时在子进程内、打印前应用共享
 * dialogReadProjection seam，父进程不先收全量 stdout 再截。
 */
function readDialogMaxResponseCharsArg(args: string[]): number | null {
  const raw = readOption(args, "--max-response-chars");
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 1 ? Math.floor(parsed) : null;
}

function readDialogOwnerId(args: string[], env: Record<string, string | undefined>, authToken: string) {
  return readOption(args, "--user") ??
    env.USER_ID ??
    parseUserIdFromAuthToken(authToken) ??
    "";
}

/**
 * 解析 dialog 读取目标，并**同时**给出最终选中地址的来源（`baseSource`）。
 *
 * 来源必须精确到「最终生效的那个值」：`--server/--server-url` 优先，其次
 * `READ_DIALOG_BASE`，最后是 URL 自身的 origin / env 默认值。这样
 * `http://127.0.0.1/<key>` 配远端 `READ_DIALOG_BASE` 会判成 `env`（而非显式
 * 远端目标），不会因为输入形态就强制远端读取。
 *
 * `dialog read` / `dialog status` / `dialog trace` 共用这一份解析。
 */
export function resolveDialogReadTarget(
  args: string[],
  env: Record<string, string | undefined>,
  authToken: string,
): {
  base: string;
  dialogId: string;
  dialogKey: string;
  userId: string;
  spaceId?: string;
  baseSource: DialogReadBaseSource;
} | null {
  const rawInput = readFirstPositional(args);
  if (!rawInput) return null;
  const explicitServer = asOptionalTrimmedString(
    readOption(args, "--server") ?? readOption(args, "--server-url"),
  );
  const envServer = asOptionalTrimmedString(env.READ_DIALOG_BASE);
  const ownerFallback = readDialogOwnerId(args, env, authToken);

  /**
   * 来源判定：显式 flag > `READ_DIALOG_BASE` > 输入自身/环境默认值。
   * 每个分支都带自己的 fallback 来源，绝不靠猜测。
   */
  const resolveBase = (fallback: string, fallbackSource: DialogReadBaseSource) =>
    explicitServer
      ? { base: explicitServer, baseSource: "server-flag" as DialogReadBaseSource }
      : envServer
        ? { base: envServer, baseSource: "env" as DialogReadBaseSource }
        : { base: fallback, baseSource: fallbackSource };

  const raw = rawInput.trim();
  if (raw.startsWith("http://") || raw.startsWith("https://")) {
    const url = new URL(raw);
    const identity = parseDialogPathIdentity(url.pathname);
    if (!identity) throw new Error(`Unsupported dialog URL path: ${url.pathname}`);
    const { base, baseSource } = resolveBase(url.origin, "url");
    return {
      base,
      baseSource,
      dialogId: identity.dialogId,
      dialogKey: `dialog-${identity.ownerId}-${identity.dialogId}`,
      userId: identity.ownerId,
      spaceId: identity.spaceId ?? undefined,
    };
  }

  if (raw.startsWith("dialog-")) {
    const identity = splitDialogKeyIdentity(raw);
    if (!identity) throw new Error(`Unsupported dialog key: ${raw}`);
    return {
      ...resolveBase(resolveServerUrl(args, env), "env"),
      dialogId: identity.dialogId,
      dialogKey: raw,
      userId: identity.userId,
    };
  }

  if (!isSupportedDialogId(raw)) {
    throw new Error(`Unsupported dialog id: ${raw}`);
  }

  if (!ownerFallback) {
    throw new Error("raw dialog ids require an auth token userId or --user");
  }
  return {
    ...resolveBase(resolveServerUrl(args, env), "env"),
    dialogId: raw,
    dialogKey: `dialog-${ownerFallback}-${raw}`,
    userId: ownerFallback,
  };
}

function toToolName(value: unknown) {
  return asTrimmedString(value);
}

function countByName(values: string[]) {
  const counts = new Map<string, number>();
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  const out: Record<string, number> = {};
  for (const [key, count] of counts) {
    if (key === "__proto__") continue;
    Object.defineProperty(out, key, { value: count, enumerable: true, writable: true, configurable: true });
  }
  return out;
}

function uniq(values: string[]) {
  return [...new Set(values.filter(Boolean))];
}

function parseJsonObject(raw: unknown): Record<string, any> | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function deriveWrittenFiles(toolMessages: any[]) {
  const writeToolNames = new Set(["applyEdit", "applyLineEdits", "writeFile", "createDoc", "updateDoc"]);
  const files: string[] = [];
  for (const message of toolMessages) {
    const toolName = toToolName(message?.toolName ?? message?.name);
    if (!writeToolNames.has(toolName)) continue;
    const payload = message?.toolPayload ?? {};
    const content = parseJsonObject(message?.content);
    for (const candidate of [payload?.input?.filePath, payload?.response?.filePath, content?.filePath]) {
      const normalized = asTrimmedString(candidate);
      if (normalized) files.push(normalized);
    }
  }
  return uniq(files);
}

function deriveToolErrors(toolMessages: any[]) {
  const errors: string[] = [];
  for (const message of toolMessages) {
    const toolName = toToolName(message?.toolName ?? message?.name);
    const payload = message?.toolPayload ?? {};
    const content = parseJsonObject(message?.content);
    if (
      payload?.status === "failed" ||
      (typeof payload?.exitCode === "number" && payload.exitCode !== 0) ||
      (typeof content?.exitCode === "number" && content.exitCode !== 0) ||
      content?.ok === false ||
      content?.applied === false ||
      content?.success === false
    ) {
      errors.push(toolName || "unknown-tool");
    }
  }
  return uniq(errors);
}

function isLocalBaseUrl(base: string) {
  try {
    const url = new URL(base);
    return url.hostname === "127.0.0.1" || url.hostname === "localhost";
  } catch {
    return false;
  }
}

/**
 * 共享重试层在 `503 core_draining` 长预算耗尽后，会把 raw JSON body 替换成
 * `DRAIN_EXHAUSTED_USER_MESSAGE`（仍为 503）。用共享 predicate（与
 * createDrainExhaustedResponse 同源）识别该响应并把友好文案透传进错误消息，
 * 用户看到的是「服务正在重启中」而不是干巴巴的 HTTP 503；其余 503 一律不读取
 * body，防止把 raw JSON 或网关错误页糊进用户可见消息。
 */
async function describeReadFailureStatus(res: Response): Promise<string> {
  if (res.status !== 503) return `HTTP ${res.status}`;
  if (await isDrainExhaustedResponse(res)) {
    return `HTTP 503（${DRAIN_EXHAUSTED_USER_MESSAGE}）`;
  }
  return "HTTP 503";
}

async function readDialogOverHttp(args: {
  base: string;
  dialogKey: string;
  dialogId: string;
  limit: number;
  authToken: string;
  fetchImpl: CliFetchImpl;
  /** When true, only fetch messages (skip the meta GET). Restoring history for
   *  display already knows the dialog title from the picker, and the meta hop is
   *  by far the slowest (~900ms), so it is redundant here. */
  messagesOnly?: boolean;
}) {
  const authHeaders = {
    Authorization: `Bearer ${args.authToken}`,
    "Content-Type": "application/json",
  };
  const buildGetConvMsgsBody = () =>
    JSON.stringify({ dialogId: args.dialogId, dialogKey: args.dialogKey, limit: args.limit });
  const readViaBridge = async () => {
    // 读操作（POST 仅携带查询体；服务端聚合读取 meta+msgs，无副作用）：
    // 重放安全，保持共享层默认 retryNetworkErrors: true，drain 窗口内自动重试。
    const bridgeRes = await fetchWithTransientRetry(
      args.fetchImpl,
      `${args.base}/api/dialog-read`,
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          dialogKey: args.dialogKey,
          dialogId: args.dialogId,
          limit: args.limit,
        }),
      },
    );
    if (!bridgeRes.ok) {
      throw Object.assign(new Error(`dialog read bridge failed: ${await describeReadFailureStatus(bridgeRes)}`), {
        status: bridgeRes.status,
        base: args.base,
      });
    }
    const payload = await bridgeRes.json();
    if (!payload?.ok) {
      throw Object.assign(new Error(`dialog read bridge failed: ${payload?.error ?? "unknown error"}`), {
        status: 500,
        base: args.base,
      });
    }
    if (!Array.isArray(payload.msgs)) {
      throw Object.assign(
        new Error(
          `dialog read bridge messages response is not an array (got ${payload.msgs === null ? "null" : typeof payload.msgs})`,
        ),
        { code: "unexpected-messages-payload", status: 502, base: args.base },
      );
    }
    return {
      meta: payload.meta,
      msgs: payload.msgs,
      source: "http" as ReadSource,
    };
  };

  // messagesOnly fast path: skip the redundant meta GET and fetch messages directly.
  if (args.messagesOnly) {
    // 读操作：/rpc/getConvMsgs 虽是 POST，但语义为查询历史消息，无副作用，
    // 重放安全 → 保持共享层默认 retryNetworkErrors: true。
    const msgsOnlyRes = await fetchWithTransientRetry(
      args.fetchImpl,
      `${args.base}/rpc/getConvMsgs`,
      {
        method: "POST",
        headers: authHeaders,
        body: buildGetConvMsgsBody(),
      },
    );
    if (!msgsOnlyRes.ok) {
      if (msgsOnlyRes.status === 401 || msgsOnlyRes.status === 403) return readViaBridge();
      throw Object.assign(new Error(`read dialog messages failed: ${await describeReadFailureStatus(msgsOnlyRes)}`), {
        status: msgsOnlyRes.status,
        base: args.base,
      });
    }
    return { meta: null, msgs: await readDialogMessagesPayload(msgsOnlyRes), source: "http" as ReadSource };
  }

  // GET 读操作，天然幂等：保持共享层默认 retryNetworkErrors: true。
  const metaRes = await fetchWithTransientRetry(
    args.fetchImpl,
    `${args.base}/api/v1/db/read/${encodeURIComponent(args.dialogKey)}`,
    { headers: { Authorization: `Bearer ${args.authToken}` } },
  );
  if (!metaRes.ok) {
    if (metaRes.status === 401 || metaRes.status === 403) return readViaBridge();
    throw Object.assign(new Error(`read dialog meta failed: ${await describeReadFailureStatus(metaRes)}`), {
      status: metaRes.status,
      base: args.base,
    });
  }
  const meta = await metaRes.json();

  // 读操作：与 messagesOnly 快路径同一端点，POST 仅为携带查询体，无副作用，
  // 重放安全 → 保持共享层默认 retryNetworkErrors: true。
  const msgsRes = await fetchWithTransientRetry(args.fetchImpl, `${args.base}/rpc/getConvMsgs`, {
    method: "POST",
    headers: authHeaders,
    body: buildGetConvMsgsBody(),
  });
  if (!msgsRes.ok) {
    if (msgsRes.status === 401 || msgsRes.status === 403) return readViaBridge();
    throw Object.assign(new Error(`read dialog messages failed: ${await describeReadFailureStatus(msgsRes)}`), {
      status: msgsRes.status,
      base: args.base,
    });
  }
  return {
    meta,
    msgs: await readDialogMessagesPayload(msgsRes),
    source: "http" as ReadSource,
  };
}

/**
 * 读取 `/rpc/getConvMsgs` 的 body 并校验形态：200 也可能是对象/错误包装，
 * 非数组不得当成「合法空消息」（否则空对话与传输故障无法区分）。
 */
async function readDialogMessagesPayload(res: Response) {
  const payload: unknown = await res.json();
  if (!Array.isArray(payload)) {
    throw Object.assign(
      new Error(
        `dialog messages response is not an array (got ${payload === null ? "null" : typeof payload})`,
      ),
      { code: "unexpected-messages-payload" },
    );
  }
  return payload;
}

async function tryHttpDialogCandidates(args: {
  bases: string[];
  dialogKey: string;
  dialogId: string;
  limit: number;
  authToken: string;
  fetchImpl: CliFetchImpl;
  messagesOnly?: boolean;
  /**
   * 消息优先模式（meta-only stub 补读用）：首选候选返回 200 + `[]` 时不立刻收口
   * ——空 200 未必权威（首选候选可能只是空壳），继续查其余可信候选；
   * 全部候选都空但至少一台可达时，返回第一台可达候选的空结果。
   */
  preferNonEmptyMessages?: boolean;
}) {
  const { preferNonEmptyMessages, ...readArgs } = args;
  const attempts: HttpAttempt[] = [];
  let emptyHit: { base: string; result: Awaited<ReturnType<typeof readDialogOverHttp>> } | null = null;
  for (const base of args.bases) {
    try {
      const result = await readDialogOverHttp({ ...readArgs, base });
      attempts.push({ base, ok: true });
      const msgs = Array.isArray(result.msgs) ? result.msgs : [];
      if (preferNonEmptyMessages && msgs.length === 0) {
        emptyHit ??= { base, result };
        continue;
      }
      return { ...result, resolvedBase: base, attempts };
    } catch (error) {
      attempts.push({
        base,
        ok: false,
        status:
          typeof error === "object" && error !== null && "status" in error
            ? Number((error as any).status)
            : undefined,
        message: toErrorMessage(error),
      });
    }
  }
  if (emptyHit) {
    return { ...emptyHit.result, resolvedBase: emptyHit.base, attempts };
  }
  throw Object.assign(new Error("All HTTP dialog reads failed"), { attempts });
}

type LocalDialogRead = (args: {
  dialogKey: string;
  dialogId: string;
  limit: number;
}) => Promise<{ meta: any; msgs: any[] }>;

type LocalDialogReadAtDbPath = (args: {
  dbPath: string;
  dialogKey: string;
  dialogId: string;
  limit: number;
}) => Promise<{ meta: any; msgs: any[] }>;

type LocalDialogAttemptStatus = "miss" | "locked" | "missing" | "error";

type LocalDialogAttempt = {
  path: string;
  status: LocalDialogAttemptStatus;
  reason: string;
};

type LocalDialogFailure = {
  attempted: true;
  reason: string;
  path: string;
  /** 实际尝试过的候选数据目录（含 NOLO_HOME 回退）。 */
  paths?: string[];
  /** 每个候选目录的尝试结果明细。 */
  attempts?: LocalDialogAttempt[];
  /** 任一候选库被宿主进程锁住打不开。 */
  locked?: boolean;
};

function localDialogDbPath() {
  return resolveServerDbPath();
}

function localDialogDbCandidates() {
  const [primary, ...rest] = resolveLocalDialogDbCandidates();
  const noloHomeSqlite = path.join(resolveNoloHome(), "data", "authority.sqlite");
  const result: string[] = [];
  if (primary) result.push(primary);
  if (!result.includes(noloHomeSqlite)) result.push(noloHomeSqlite);
  for (const candidate of rest) {
    if (!result.includes(candidate)) result.push(candidate);
  }
  return result;
}

/**
 * LevelDB 进程锁是排他的：宿主进程持锁时本地只读打不开。这类「打不开/被锁」
 * 必须与「库不存在」「key 不存在」区分，不得伪装成 not found。
 */
export function isLevelDbOpenUnavailableError(error: unknown) {
  if (isLevelLockError(error)) return true;
  // LEVEL_DATABASE_NOT_OPEN 是「open 失败」的宽泛 code：空库/损坏/权限等非锁
  // 失败也会带它。只有 cause 链上带真锁特征（LEVEL_LOCKED / EAGAIN / /LOCK）
  // 才判 locked，避免把非锁 open 失败误导成「关闭宿主进程」提示。
  let current: unknown = error;
  for (let depth = 0; current != null && depth < 5; depth += 1) {
    if (isLevelLockError(current)) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

function describeLocalDialogFailure(error: unknown): LocalDialogFailure {
  const attempts =
    typeof error === "object" &&
    error !== null &&
    Array.isArray((error as { localAttempts?: unknown }).localAttempts)
      ? ((error as { localAttempts: LocalDialogAttempt[] }).localAttempts)
      : undefined;
  const failure: LocalDialogFailure = {
    attempted: true,
    reason: toErrorMessage(error),
    path: localDialogDbPath(),
  };
  if (attempts && attempts.length > 0) {
    failure.attempts = attempts;
    failure.paths = [...new Set(attempts.map((attempt) => attempt.path))];
    failure.locked = attempts.some((attempt) => attempt.status === "locked");
  }
  return failure;
}

function isExplicitDialogIdMismatch(meta: unknown, dialogId: string) {
  return (
    meta && typeof meta === "object" &&
    "id" in meta &&
    (meta as { id?: unknown }).id != null &&
    String((meta as { id: unknown }).id) !== dialogId
  );
}

async function readDialogFromLocalDb(
  dialogKey: string,
  dialogId: string,
  limit: number,
  readLocalDialog?: LocalDialogRead,
) {
  const reader = readLocalDialog ?? (await import("../agent-runtime/localDialogRead")).readDialogFromLocalDb;
  const result = await reader({ dialogKey, dialogId, limit });
  return {
    ...result,
    source: "local-db-fallback" as ReadSource,
  };
}

/** CLI-home reads share the authority broker; never open or close another native handle. */
async function readLocalDialogAtDbPathDefault(args: {
  dbPath: string;
  dialogKey: string;
  dialogId: string;
  limit: number;
}): Promise<{ meta: any; msgs: any[] }> {
  const isSqlite = args.dbPath.endsWith(".sqlite") ||
    (existsSync(args.dbPath) && realpathSync(args.dbPath).endsWith(".sqlite"));
  const exists = isSqlite
    ? existsSync(args.dbPath)
    : existsSync(path.join(args.dbPath, "CURRENT"));
  if (!exists) {
    throw Object.assign(
      new Error(`local database does not exist: ${args.dbPath}`),
      { code: "LEVEL_NOT_FOUND" },
    );
  }
  const db = await getDefaultCliLocalRuntimeDb();
  const { readDialogFromLocalDb: reader } = await import("../agent-runtime/localDialogRead");
  return reader({ ...args, db });
}

/**
 * 本地读取回退链：按候选目录顺序尝试（<cwd>/data/leveldb → NOLO_HOME/data/leveldb），
 * 前一候选读不到目标 key 且下一候选库存在时继续；任一候选命中即返回。
 *
 * 错误分类（不得让锁错误伪装成 not found）：
 * - 主候选：非 not-found / 非锁的真实本地库错误直接抛出（沿用既有语义，不落入 HTTP）；
 * - 回退候选：仅 not-found / 锁错误可继续；真实本地库错误直接抛出；
 * - 全部未命中时按「锁 > not found」收口，并携带 attempts 明细。
 */
async function readDialogFromLocalDbWithFallback(args: {
  dialogKey: string;
  dialogId: string;
  limit: number;
  readLocalDialog?: LocalDialogRead;
  readLocalDialogAtDbPath?: LocalDialogReadAtDbPath;
}): Promise<{
  meta: any;
  msgs: any[];
  source: ReadSource;
  dbPath: string;
  /** 回退链逐候选明细（与快照自身的 HTTP attempts 字段区分）。 */
  localAttempts: LocalDialogAttempt[];
}> {
  const candidates = localDialogDbCandidates();
  const attempts: LocalDialogAttempt[] = [];
  let missMessage = "local dialog not found";
  let lockedError: unknown;

  // A primary path can itself be CLI-home (including a symlink alias).
  // Resolve it before importing serverDb: constructing that singleton auto-opens LevelDB.
  const primaryPath = candidates[0];
  const homeSqlitePath = path.join(resolveNoloHome(), "data", "authority.sqlite");
  const homeLevelPath = path.join(resolveNoloHome(), "data", "leveldb");
  const isHomePath = existsSync(primaryPath) && (
    (existsSync(homeSqlitePath) && realpathSync(primaryPath) === realpathSync(homeSqlitePath)) ||
    (existsSync(homeLevelPath) && realpathSync(primaryPath) === realpathSync(homeLevelPath))
  );
  try {
    if (!args.readLocalDialog && !existsSync(primaryPath)) {
      throw Object.assign(new Error(`local database directory does not exist: ${primaryPath}`), {
        code: "LEVEL_NOT_FOUND",
      });
    }
    const local = !args.readLocalDialog && isHomePath
      ? await readLocalDialogAtDbPathDefault({ ...args, dbPath: primaryPath })
      : await readDialogFromLocalDb(
        args.dialogKey, args.dialogId, args.limit, args.readLocalDialog,
      );
    const localMeta = local.meta;
    if (!localMeta) {
      attempts.push({ path: primaryPath, status: "miss", reason: missMessage });
    } else if (isExplicitDialogIdMismatch(localMeta, args.dialogId)) {
      missMessage = "local dialog id does not match requested dialog";
      attempts.push({ path: primaryPath, status: "miss", reason: missMessage });
    } else {
      return { ...local, source: "local-db-fallback" as ReadSource, dbPath: primaryPath, localAttempts: attempts };
    }
  } catch (error) {
    if (!isLevelNotFoundError(error) && !isLevelDbOpenUnavailableError(error)) throw error;
    const locked = isLevelDbOpenUnavailableError(error);
    attempts.push({
      path: primaryPath,
      status: locked ? "locked" : "miss",
      reason: toErrorMessage(error),
    });
    if (locked && !lockedError) lockedError = error;
  }

  // 候选 2+：NOLO_HOME 回退（只读、不建库）。
  for (const dbPath of candidates.slice(1)) {
    if (!existsSync(dbPath)) {
      attempts.push({
        path: dbPath,
        status: "missing",
        reason: `database directory does not exist: ${dbPath}`,
      });
      continue;
    }
    try {
      const readAt = args.readLocalDialogAtDbPath ?? readLocalDialogAtDbPathDefault;
      const result = await readAt({
        dbPath,
        dialogKey: args.dialogKey,
        dialogId: args.dialogId,
        limit: args.limit,
      });
      if (!result?.meta) {
        attempts.push({ path: dbPath, status: "miss", reason: missMessage });
      } else if (isExplicitDialogIdMismatch(result.meta, args.dialogId)) {
        missMessage = "local dialog id does not match requested dialog";
        attempts.push({ path: dbPath, status: "miss", reason: missMessage });
      } else {
        return { ...result, source: "local-db-fallback" as ReadSource, dbPath, localAttempts: attempts };
      }
    } catch (error) {
      const locked = isLevelDbOpenUnavailableError(error);
      attempts.push({
        path: dbPath,
        status: locked ? "locked" : isLevelNotFoundError(error) ? "miss" : "error",
        reason: toErrorMessage(error),
      });
      if (!locked && !isLevelNotFoundError(error)) {
        const failure = error instanceof Error ? error : new Error(toErrorMessage(error));
        Object.assign(failure, { localAttempts: attempts });
        throw failure;
      }
      if (locked && !lockedError) lockedError = error;
    }
  }

  const aggregate = (error: unknown, code?: string) => {
    const err = error instanceof Error ? error : new Error(toErrorMessage(error));
    Object.assign(err, { localAttempts: attempts });
    if (code) (err as Error & { code?: string }).code = code;
    return err;
  };

  if (lockedError) throw aggregate(lockedError);
  throw aggregate(new Error(missMessage), "LEVEL_NOT_FOUND");
}

/** 本地 meta 里能证明「这条 dialog 在远端产生过」的用量字段。 */
const REMOTE_USAGE_META_FIELDS = [
  "inputTokens",
  "outputTokens",
  "totalCost",
  "toolCallCount",
] as const;

/**
 * 读取目标 base 的来源：精确区分「调用方显式指定」与「环境变量 / 默认值」。
 * `resolveDialogReadTarget` 返回它，`dialog read` / `status` / `trace` 三处复用。
 */
type DialogReadBaseSource = "url" | "server-flag" | "env";

/** 是否属于显式指定（`--server` / `--server-url` 或 URL 输入）的来源。 */
export function isExplicitDialogReadBaseSource(source: DialogReadBaseSource) {
  return source === "url" || source === "server-flag";
}

/**
 * 环回判定只看 `URL.hostname`，不受原始字符串格式影响：
 * `http://127.0.0.1/`、`http://127.0.0.1:38123`、`http://[::1]:8080` 一致命中。
 */
function isLoopbackOrigin(value: string) {
  const raw = asOptionalTrimmedString(value);
  if (!raw) return false;
  try {
    return isLoopbackHostname(new URL(raw).hostname);
  } catch {
    return false;
  }
}

/**
 * 解析 http(s) origin（`origin` 归一，含协议/主机/端口）。
 * 非 http(s)（含 `javascript:` / `file:` 这类 origin 为 `"null"` 的形态）一律无效。
 */
function parseHttpOrigin(value: unknown) {
  const raw = asOptionalTrimmedString(value);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin && url.origin !== "null" ? url.origin : null;
  } catch {
    return null;
  }
}

function originOf(value: string) {
  return parseHttpOrigin(value) ?? "";
}

/**
 * `meta.serverOrigin` 纳不纳入候选（是否可携带 authToken）：
 * origin 必须已在本轮可信候选内（显式目标 / env / 集群默认值），或是本机环回。
 * 否则一律忽略——本地脏数据不得把凭据引流到任意域名。
 */
export function trustedServerOriginBase(meta: unknown, trustedBases: string[]) {
  if (!isRecord(meta)) return "";
  const target = parseHttpOrigin((meta as { serverOrigin?: unknown }).serverOrigin);
  if (!target) return "";
  // 只放行「已配置可信候选」的精确 origin（protocol + host + port）。
  // 环回不是放行理由：`http://127.0.0.1:9988` 这类未配置端口不得收到
  // Authorization。默认本机端口 `http://127.0.0.1:38123` 本来就在候选里，
  // 因此仍会被放行。
  return trustedBases.some((base) => originOf(base) === target) ? target : "";
}

/**
 * 候选顺序：首选/显式目标保持第一，可信 `serverOrigin` 紧随其后，
 * 其余候选按原顺序。仅按 origin 去重。
 */
function buildStubHttpDialogBases(candidateBases: string[], serverOriginBase: string) {
  const [primary, ...rest] = candidateBases;
  const primaryOrigin = originOf(primary ?? "");
  const trustedOrigin = originOf(serverOriginBase);
  // 顺序契约：[primary, trustedOrigin, ...rest]，**先重排再去重**：
  // 已在候选列表里的可信 `serverOrigin`（例如集群里的 us.nolo.chat）也必须被
  // 提到首选之后、其余候选之前，否则会先拿别的集群白试一轮。
  const ordered =
    trustedOrigin && trustedOrigin !== primaryOrigin
      ? [primary, serverOriginBase, ...rest]
      : candidateBases;
  const seen = new Set<string>();
  return ordered.filter((base) => {
    if (!base) return false;
    const key = originOf(base) || base;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * 本地命中但 0 条消息（meta-only stub）时，判断消息是否还可能在远端。
 *
 * 背景：本地 LevelDB 可能只同步了 dialog 的 meta（远端 stub / 用量残留），
 * 此时 `local.meta` 存在而 `msgs` 为空。若沿用「本地命中即返回」，调用方会拿到
 * 0 条消息的「空对话」，即使消息就在远端。只有存在明确远端线索才追加 HTTP：
 * - `meta.serverOrigin` 非空：记录本就是从某台服务器同步下来的；
 * - 用量字段 > 0：远端跑过的 dialog 必有 token/cost/tool 计数；
 * - 调用方显式指定了远端 URL / `--server`（`explicitServer`），且 base 的
 *   hostname 不是环回地址（`http://127.0.0.1/` 这类也按环回处理）。
 * 无 authToken 时无法远端读取，保持本地语义（离线降级）。
 */
function hasRemoteDialogReadSignals(args: {
  meta: unknown;
  base: string;
  authToken: string;
  /** 本轮可信候选（`serverOrigin` 必须落在其中或为环回才算线索）。 */
  trustedBases: string[];
  explicitServer?: boolean;
}) {
  if (!asOptionalTrimmedString(args.authToken)) return false;
  if (!isRecord(args.meta)) return false;
  // serverOrigin 既是「有远端来源」的线索，也是「能不能带 token 去读」的凭据边界：
  // 不可信域名既不进候选，也不单独构成补读理由。
  if (trustedServerOriginBase(args.meta, args.trustedBases)) return true;
  const meta = args.meta as Record<string, unknown>;
  for (const field of REMOTE_USAGE_META_FIELDS) {
    const value = Number(meta[field]);
    if (Number.isFinite(value) && value > 0) return true;
  }
  return Boolean(args.explicitServer && !isLoopbackOrigin(args.base));
}

/**
 * meta-only stub 的补充读取：本地命中但 0 条消息时补读远端。
 *
 * 契约：
 * - 远端拿到消息 → 返回 `source: "http"` 结果，`resolvedBase` 是**实际命中**
 *   的候选（不是失败的首选 `args.base`）；
 * - 首选候选 200 + `[]` 时继续查其余可信候选（空 200 未必权威）；
 * - 全部候选都没有消息但至少一台可达 → 返回该可达候选的远端结果（0 条消息）；
 * - 全部候选失败（网络/离线/404）→ 不吞成「空对话」：返回本地回退结果 + `attempts`。
 */
async function readDialogAfterMetaOnlyStub(args: {
  local: { meta: any; msgs: any[]; source: ReadSource };
  base: string;
  candidateBases: string[];
  dialogKey: string;
  dialogId: string;
  limit: number;
  authToken: string;
  fetchImpl: CliFetchImpl;
  messagesOnly?: boolean;
}) {
  const serverOriginBase = trustedServerOriginBase(args.local.meta, args.candidateBases);
  const bases = buildStubHttpDialogBases(args.candidateBases, serverOriginBase);
  try {
    const remote = await tryHttpDialogCandidates({
      bases,
      dialogKey: args.dialogKey,
      dialogId: args.dialogId,
      limit: args.limit,
      authToken: args.authToken,
      fetchImpl: args.fetchImpl,
      messagesOnly: args.messagesOnly,
      preferNonEmptyMessages: true,
    });
    return {
      ...remote,
      msgs: Array.isArray(remote.msgs) ? remote.msgs : [],
      resolvedBase: remote.resolvedBase ?? args.base,
      candidateBases: args.candidateBases,
    };
  } catch (error) {
    const attempts = Array.isArray((error as { attempts?: HttpAttempt[] }).attempts)
      ? (error as { attempts: HttpAttempt[] }).attempts
      : [];
    logger.debug(
      { dialogKey: args.dialogKey, dialogId: args.dialogId, attempts, error: toErrorMessage(error) },
      "local dialog stub has remote read signals but HTTP read failed; keeping local fallback",
    );
    return {
      ...args.local,
      resolvedBase: args.base,
      attempts,
      candidateBases: args.candidateBases,
    };
  }
}

export async function readDialogSnapshot(args: {
  authToken: string;
  base: string;
  dialogId: string;
  dialogKey: string;
  fetchImpl: CliFetchImpl;
  limit: number;
  readLocalDialog?: LocalDialogRead;
  /** 注入指定路径库的读取器（回退候选 NOLO_HOME 用），默认复用 CLI authority broker。 */
  readLocalDialogAtDbPath?: LocalDialogReadAtDbPath;
  /** Skip the meta fetch and only return messages. */
  messagesOnly?: boolean;
  /**
   * 调用方显式指定了远端 URL / `--server`（不是 env 默认值）。
   * 本地只读到 meta-only stub 时据此优先尝试远端 HTTP。
   */
  explicitServer?: boolean;
}) {
  const candidateBases = [
    ...resolveServerCandidates({ NOLO_SERVER: args.base }, args.base),
    DEFAULT_LOCAL_API_ORIGIN,
  ].filter((value, index, all) => all.indexOf(value) === index);

  // Local-first is intentional: local TUI/CLI runs persist beside the process,
  // while server runs persist remotely. A dialogId does not identify the store.
  // Only fall through on a local miss; a real local DB error must not be hidden.
  let localFailure: LocalDialogFailure | undefined;
  try {
    const local = await readDialogFromLocalDbWithFallback({
      dialogKey: args.dialogKey,
      dialogId: args.dialogId,
      limit: args.limit,
      readLocalDialog: args.readLocalDialog,
      readLocalDialogAtDbPath: args.readLocalDialogAtDbPath,
    });
    // The storage key is authoritative: the record was fetched by args.dialogKey.
    // dbKey/contentKey are redundant copies and may be stale after migration.
    // （meta 校验已在回退链内逐候选完成，走到这里即命中有效记录。）
    const localMeta = local.meta;
    const localKey =
      localMeta && typeof localMeta === "object"
        ? String(localMeta.dbKey ?? localMeta.contentKey ?? "")
        : "";
    if (localKey && localKey !== args.dialogKey) {
      logger.debug({ dialogKey: args.dialogKey, recordDbKey: localKey }, "local dialog record dbKey differs from storage key");
    }
    // 本地只有 meta、没有消息（meta-only stub）时不能就此收口：消息可能还在远端。
    const localMsgs = Array.isArray(local.msgs) ? local.msgs : [];
    if (
      localMsgs.length === 0 &&
      hasRemoteDialogReadSignals({
        meta: localMeta,
        base: args.base,
        authToken: args.authToken,
        trustedBases: candidateBases,
        explicitServer: args.explicitServer,
      })
    ) {
      return await readDialogAfterMetaOnlyStub({
        local: { ...local, msgs: localMsgs },
        base: args.base,
        candidateBases,
        dialogKey: args.dialogKey,
        dialogId: args.dialogId,
        limit: args.limit,
        authToken: args.authToken,
        fetchImpl: args.fetchImpl,
        messagesOnly: args.messagesOnly,
      });
    }
    return {
      ...local,
      resolvedBase: args.base,
      attempts: [],
      candidateBases,
    };
  } catch (error) {
    localFailure = describeLocalDialogFailure(error);
    // Only a confirmed missing key means "try the server". Lock/IO errors are
    // expected local-runtime fallbacks and are retained as diagnostics.
    if (!isLevelNotFoundError(error) && !isLevelDbOpenUnavailableError(error)) {
      // 真实本地 IO 错误原样抛出（不走 HTTP 回退），但把本地尝试明细与
      // dialogId 附到错误上：formatDialogReadFailure / isCleanDialogNotFoundFailure
      // 需要它们区分「真故障」（完整诊断）与「干净的 not found」（单行降噪）。
      const enriched = error as Error & {
        local?: LocalDialogFailure;
        dialogId?: string;
      };
      enriched.dialogId = args.dialogId;
      if (localFailure) enriched.local = localFailure;
      throw enriched;
    }
  }

  try {
    const result = await tryHttpDialogCandidates({
      bases: candidateBases,
      dialogKey: args.dialogKey,
      dialogId: args.dialogId,
      limit: args.limit,
      authToken: args.authToken,
      fetchImpl: args.fetchImpl,
      messagesOnly: args.messagesOnly,
    });
    return { ...result, candidateBases };
  } catch (error) {
    const enriched = error as Error & {
      local?: LocalDialogFailure;
      dialogId?: string;
    };
    enriched.dialogId = args.dialogId;
    if (localFailure) {
      enriched.local = localFailure;
      const attemptedPaths = localFailure.paths ?? [localFailure.path];
      enriched.message = `${enriched.message}; local read attempted (${attemptedPaths.join(" → ")}): ${localFailure.reason}`;
    }
    throw error;
  }
}

function compact(value: unknown, max = 180) {
  const text = asTrimmedString(value);
  if (!text) return "";
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

function normalizeNonEmptyString(value: unknown) {
  return asOptionalTrimmedString(value) ?? null;
}

type DialogSubjectRef = {
  kind: string;
  id: string;
  role?: string;
};

function normalizeSubjectKind(kind: string) {
  return kind === "tableRow" ? "table-row" : kind;
}

function normalizeDialogSubjectRef(value: unknown): DialogSubjectRef | null {
  if (!isRecord(value)) return null;
  const kindRaw = asOptionalTrimmedString(value.kind);
  const kind = kindRaw ? normalizeSubjectKind(kindRaw) : "";
  const id = asOptionalTrimmedString(value.id) ?? "";
  if (!kind || !id) return null;
  const role = asOptionalTrimmedString(value.role) ?? "";
  return {
    kind,
    id,
    ...(role ? { role } : {}),
  };
}

function extractDialogSubjectRefs(dialog: unknown): DialogSubjectRef[] {
  if (!isRecord(dialog) || !Array.isArray(dialog.subjectRefs)) return [];
  return dialog.subjectRefs
    .map(normalizeDialogSubjectRef)
    .filter((ref): ref is DialogSubjectRef => Boolean(ref));
}

function dialogMatchesSubjectRef(dialog: unknown, target: DialogSubjectRef) {
  const normalizedTarget = normalizeDialogSubjectRef(target);
  if (!normalizedTarget) return false;
  return extractDialogSubjectRefs(dialog).some(
    (ref) => ref.kind === normalizedTarget.kind && ref.id === normalizedTarget.id
  );
}

function hasArtifactEvidence(value: unknown) {
  if (Array.isArray(value)) return value.length > 0;
  if (isRecord(value)) return Object.keys(value).length > 0;
  return Boolean(value);
}

function artifactEvidenceCount(value: unknown) {
  if (Array.isArray(value)) return value.length;
  if (isRecord(value)) return Object.keys(value).length > 0 ? 1 : 0;
  return value ? 1 : 0;
}

function summarizeDialogEvidence(dialog: any, target: DialogSubjectRef) {
  const dialogKey = asOptionalTrimmedString(dialog?.dbKey) ?? "";
  const checkpoint = asRecordOrEmpty(dialog?.runtimeCheckpoint);
  const matchedSubjectRefs = extractDialogSubjectRefs(dialog).filter(
    (ref) => ref.kind === normalizeSubjectKind(target.kind) && ref.id === target.id
  );
  const lastToolNames = asNonEmptyStringArray(checkpoint.lastToolNames);

  return {
    dialogId:
      asOptionalTrimmedString(dialog?.dialogId) ??
      asOptionalTrimmedString(dialog?.id) ??
      (dialogKey ? getDialogIdFromKey(dialogKey) : null),
    dialogKey: dialogKey || null,
    title: asOptionalTrimmedString(dialog?.title) ?? null,
    status: asOptionalTrimmedString(dialog?.status) ?? null,
    checkpointStatus: asOptionalTrimmedString(checkpoint.status) ?? null,
    updatedAt:
      typeof dialog?.updatedAt === "string" || typeof dialog?.updatedAt === "number"
        ? dialog.updatedAt
        : null,
    hasArtifacts: hasArtifactEvidence(dialog?.artifacts),
    artifactCount: artifactEvidenceCount(dialog?.artifacts),
    subjectRefs: matchedSubjectRefs,
    lastToolNames,
  };
}

function verifyDialogSubjectQuery(dialogs: any[], target: DialogSubjectRef, allowEmpty: boolean) {
  const unmatchedDialogs = dialogs
    .filter((dialog) => !dialogMatchesSubjectRef(dialog, target))
    .map((dialog) => ({
      dialogId:
        asOptionalTrimmedString(dialog?.dialogId) ??
        asOptionalTrimmedString(dialog?.id) ??
        (typeof dialog?.dbKey === "string"
          ? getDialogIdFromKey(dialog.dbKey)
          : null),
      dialogKey: asOptionalTrimmedString(dialog?.dbKey) ?? null,
      subjectRefs: extractDialogSubjectRefs(dialog),
    }));
  const reason =
    unmatchedDialogs.length > 0
      ? "unmatched_results"
      : dialogs.length === 0 && !allowEmpty
        ? "empty_results"
        : "ok";
  return {
    ok: reason === "ok",
    reason,
    target,
    returnedCount: dialogs.length,
    matchedCount: dialogs.length - unmatchedDialogs.length,
    unmatchedCount: unmatchedDialogs.length,
    unmatchedDialogs,
  };
}

function normalizeExcludedDialogIds(value: unknown) {
  const rawValues = Array.isArray(value) ? value : [value];
  const ids = new Set<string>();
  for (const rawValue of rawValues) {
    if (typeof rawValue !== "string") continue;
    const trimmed = rawValue.trim();
    if (!trimmed) continue;
    ids.add(trimmed);
    if (trimmed.startsWith("dialog-")) {
      ids.add(getDialogIdFromKey(trimmed));
    }
  }
  return [...ids];
}

function getDialogIdentityValues(dialog: unknown) {
  if (!isRecord(dialog)) return [];
  const values = new Set<string>();
  for (const rawValue of [dialog.dialogId, dialog.id, dialog.dbKey]) {
    if (typeof rawValue !== "string") continue;
    const trimmed = rawValue.trim();
    if (!trimmed) continue;
    values.add(trimmed);
    if (trimmed.startsWith("dialog-")) {
      values.add(getDialogIdFromKey(trimmed));
    }
  }
  return [...values];
}

function excludeDialogsById(dialogs: any[], excludeDialogIds: string[]) {
  if (excludeDialogIds.length === 0) return dialogs;
  const excluded = new Set(excludeDialogIds);
  return dialogs.filter((dialog) =>
    getDialogIdentityValues(dialog).every((value) => !excluded.has(value))
  );
}

async function queryDialogEvidenceBySubjectRef(args: {
  authToken: string;
  fetchImpl: CliFetchImpl;
  limit: number;
  serverUrl: string;
  subjectRef: DialogSubjectRef;
  userId: string;
}) {
  const res = await args.fetchImpl(
    `${args.serverUrl}/api/v1/db/query/${encodeURIComponent(args.userId)}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${args.authToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        type: "dialog",
        limit: args.limit,
        subjectRef: args.subjectRef,
      }),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`dialog subject query failed: HTTP ${res.status} ${JSON.stringify(data)}`);
  }
  return Array.isArray(data?.data?.data)
    ? data.data.data
    : Array.isArray(data?.data)
      ? data.data
      : [];
}

function renderCompactDialogStatus(snapshot: any) {
  const checkpoint = snapshot.runtimeCheckpoint ?? {};
  const checkpointStatus = typeof checkpoint.status === "string" ? checkpoint.status : null;
  const status = snapshot.status ?? checkpointStatus ?? "unknown";
  const state =
    checkpointStatus === "done" || checkpointStatus === "completed" || status === "done" || status === "completed"
      ? "done"
      : checkpointStatus === "failed" || checkpointStatus === "error" || status === "failed" || status === "error"
        ? "failed"
        : status === "running" || status === "pending" || status === "queued"
          ? "active"
          : "unknown";
  const tools = (
    Array.isArray(snapshot.toolsUsed)
      ? asNonEmptyStringArray(snapshot.toolsUsed)
      : asNonEmptyStringArray(checkpoint.lastToolNames)
  ).slice(0, 8);
  const artifactFiles =
    snapshot.artifacts && typeof snapshot.artifacts === "object"
      ? (snapshot.artifacts.changedFiles ??
        snapshot.artifacts.writtenFiles ??
        snapshot.artifacts.files)
      : undefined;
  const files = (
    Array.isArray(snapshot.writtenFiles) && snapshot.writtenFiles.length
      ? asNonEmptyStringArray(snapshot.writtenFiles)
      : asNonEmptyStringArray(artifactFiles)
  ).slice(0, 8);
  const subjectRefs = Array.isArray(snapshot.subjectRefs)
    ? snapshot.subjectRefs
      .map((ref: any) => {
        const kind = asTrimmedString(ref?.kind);
        const id = asTrimmedString(ref?.id);
        if (!kind || !id) return "";
        const rolePart = asOptionalTrimmedString(ref?.role);
        const role = rolePart ? `#${rolePart}` : "";
        return `${kind}:${id}${role}`;
      })
      .filter(Boolean)
      .slice(0, 8)
    : [];
  const runtimeContext = asRecordOrEmpty(snapshot.runtimeContext);
  const runtimeFieldLines = [
    ["triggerType", snapshot.triggerType],
    ["executionMode", snapshot.executionMode],
    ["threadKind", snapshot.threadKind],
    ["presentationIntent", snapshot.presentationIntent],
    ["parentThreadId", snapshot.parentThreadId],
    ["rootThreadId", snapshot.rootThreadId],
    ["runtimeEntrypoint", runtimeContext.entrypoint ?? checkpoint.runtimeContext?.entrypoint],
    ["parentWakeStatus", snapshot.parentWake?.terminalStatus],
    ["parentWakeAt", snapshot.parentWake?.terminalNotifiedAt],
  ]
    .map(([label, value]) => {
      const normalized = typeof value === "number" ? String(value) : normalizeNonEmptyString(value);
      return normalized ? `${label}: ${normalized}` : "";
    })
    .filter(Boolean);
  const toolErrors = asNonEmptyStringArray(snapshot.toolErrors).slice(0, 8);
  const checkpointUpdatedAt = typeof checkpoint.updatedAt === "number" || typeof checkpoint.updatedAt === "string"
    ? Date.parse(String(checkpoint.updatedAt))
    : NaN;
  const activeHealth = state !== "active"
    ? ""
    : !snapshot.runtimeCheckpoint
      ? "no-checkpoint"
      : !Number.isFinite(checkpointUpdatedAt)
        ? "checkpoint-without-updatedAt"
        : Date.now() - checkpointUpdatedAt > 5 * 60_000
          ? "stale-running"
          : "running";
  const errorMessage = compact(checkpoint.errorMessage ?? snapshot.errorMessage);
  const lines = [
    `dialog: ${snapshot.dialogId}`,
    ...(snapshot.base ? [`base: ${snapshot.base}`] : []),
    ...(snapshot.title ? [`title: ${snapshot.title}`] : []),
    ...(snapshot.parentDialogId ? [`parentDialogId: ${snapshot.parentDialogId}`] : []),
    ...(snapshot.rootDialogId ? [`rootDialogId: ${snapshot.rootDialogId}`] : []),
    ...runtimeFieldLines,
    `status: ${status}`,
    ...(checkpointStatus ? [`checkpoint: ${checkpointStatus}`] : []),
    `state: ${state}`,
    ...(activeHealth ? [`activeHealth: ${activeHealth}`] : []),
    ...(typeof snapshot.durationMs === "number" ? [`durationMs: ${snapshot.durationMs}`] : []),
    ...(snapshot.updatedAt ? [`updatedAt: ${snapshot.updatedAt}`] : []),
    ...(snapshot.finishedAt ? [`finishedAt: ${snapshot.finishedAt}`] : []),
    ...(compact(checkpoint.lastUserInput) ? [`lastUserInput: ${compact(checkpoint.lastUserInput)}`] : []),
    ...(compact(checkpoint.lastAssistantText) ? [`lastAssistantText: ${compact(checkpoint.lastAssistantText)}`] : []),
    ...(errorMessage ? [`error: ${errorMessage}`] : []),
    ...(tools.length ? [`tools: ${tools.join(", ")}`] : []),
    ...(files.length ? [`files: ${files.join(", ")}`] : []),
    ...(subjectRefs.length ? [`subjects: ${subjectRefs.join(", ")}`] : []),
    ...(toolErrors.length ? [`toolErrors: ${toolErrors.join(", ")}`] : []),
    "",
    "next:",
    `- read full dialog: nolo dialog read ${snapshot.dialogId} 120`,
  ];
  if (state === "active") lines.push(`- poll again: nolo dialog status ${snapshot.dialogId}`);
  else if (state === "failed") lines.push(`- inspect failure and rerun/continue with: nolo agent run <agent> --continue ${snapshot.dialogId} --msg "..."`);
  else if (state === "done") lines.push("- use artifacts/files above for review, handoff, or alpha integration.");
  else lines.push("- inspect meta/messages before deciding whether to continue or rerun.");
  return `${lines.join("\n")}\n`;
}

async function readSpaceDialogRecords(args: {
  authToken: string;
  fetchImpl: CliFetchImpl;
  fallbackFetchImpl?: CliFetchImpl;
  serverUrls: string[];
  spaceInput: string;
  userId: string;
}) {
  const { spaceId, spaceKey } = buildSpaceLookup(args.spaceInput);
  const spaceRead = await readLiveDbRecordAfterTombstoneMerge({
    authToken: args.authToken,
    dbKey: spaceKey,
    fallbackFetchImpl: args.fallbackFetchImpl,
    fetchImpl: args.fetchImpl,
    label: "space record",
    serverUrls: args.serverUrls,
  });
  const contentKeys = [...getSpaceContentKeys(spaceRead.record)]
    .filter((key) => key.startsWith(`dialog-${args.userId}-`));
  const contentKeySet = new Set(contentKeys);
  const dialogResult = await listUserRecordsFromServers({
    authToken: args.authToken,
    fallbackFetchImpl: args.fallbackFetchImpl,
    fetchImpl: args.fetchImpl,
    label: "dialog query",
    serverUrls: args.serverUrls,
    type: "dialog",
    userId: args.userId,
  });
  const records = dialogResult.records.filter((record) =>
    typeof record?.dbKey === "string" && contentKeySet.has(record.dbKey)
  );
  const failures = [...spaceRead.failures, ...dialogResult.failures];
  return { spaceId, records, failures };
}

const MAX_ATTEMPT_LINES = 5;

/**
 * 判定 dialog 读取失败是否属于「干净的 not found」。
 *
 * 满足条件：
 * - 若有 HTTP 尝试，必须全部返回 HTTP 404（无 500/网络错误/超时）；
 * - 若有 localFailure，必须明确包含结构化的 localAttempts 且全部为 miss / missing / locked；
 * - 无 localAttempts 明细时保守返回 false 走完整诊断，避免松散子串匹配误将真 IO 错误吞为 not found。
 *
 * 【已知设计假设 (L3)】
 * 当另一进程持本地 LevelDB 排他锁、且该 dialog 仅存在于本地库时，本地读取因
 * locked 无法探测 key 是否存在，随后 server 读取若也 404，会被判定为
 * clean not found。这是多进程排他锁下的已知设计权衡。
 */
export function isCleanDialogNotFoundFailure(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const attempts: HttpAttempt[] = Array.isArray((error as any).attempts)
    ? (error as any).attempts
    : [];

  const hasHttp = attempts.length > 0;
  if (hasHttp) {
    const allHttp404 = attempts.every((attempt) => attempt.status === 404);
    if (!allHttp404) return false;
  }

  const localFailure = (error as { local?: LocalDialogFailure }).local;
  if (localFailure) {
    if (localFailure.attempts && localFailure.attempts.length > 0) {
      const allLocalClean = localFailure.attempts.every(
        (a) => a.status === "miss" || a.status === "missing" || a.status === "locked",
      );
      if (!allLocalClean) return false;
    } else {
      // 保守防御（M1）：无 attempts 明细时一律不判为 clean not found，走完整诊断
      return false;
    }
  }

  return hasHttp || Boolean(localFailure);
}

function formatDialogReadFailure(error: unknown, fallbackDialogId?: string): string {
  const targetId =
    (typeof error === "object" &&
      error !== null &&
      typeof (error as any).dialogId === "string" &&
      (error as any).dialogId) ||
    fallbackDialogId;

  if (isCleanDialogNotFoundFailure(error)) {
    // 干净的 not found：单行输出即可，完整候选链诊断降级进 debug 日志。
    logger.debug(
      { error, dialogId: targetId },
      "dialog not found across all local and HTTP candidates",
    );
    return targetId ? `[nolo] dialog ${targetId} not found` : `[nolo] dialog not found`;
  }

  const message = toErrorMessage(error);
  const attempts: HttpAttempt[] =
    typeof error === "object" && error !== null && Array.isArray((error as any).attempts)
      ? (error as any).attempts
      : [];

  const lines: string[] = [`[nolo] dialog read failed: ${message}`];

  const localFailure =
    typeof error === "object" && error !== null && "local" in error
      ? (error as { local?: LocalDialogFailure }).local
      : undefined;
  if (localFailure) {
    lines.push("  local:");
    lines.push(`    - attempted: yes`);
    lines.push(`    - reason: ${localFailure.reason}`);
    if (localFailure.attempts?.length) {
      lines.push(t("dialogCmd.localDbFallbackChain"));
      for (const attempt of localFailure.attempts) {
        lines.push(`      - ${attempt.path} — ${attempt.status}: ${attempt.reason}`);
      }
    } else {
      lines.push(`    - database: ${localFailure.path}`);
    }
    if (localFailure.locked) {
      lines.push(t("dialogCmd.localDbLockedAdvice"));
    }
  }

  if (attempts.length > 0) {
    const seen = new Set<string>();
    const deduped: HttpAttempt[] = [];
    for (const attempt of attempts) {
      const key = `${attempt.base}|${attempt.status ?? ""}|${attempt.message ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(attempt);
      if (deduped.length >= MAX_ATTEMPT_LINES) break;
    }
    lines.push("  attempts:");
    for (const attempt of deduped) {
      const status = attempt.status != null ? ` HTTP ${attempt.status}` : "";
      const detail = attempt.message ? ` — ${attempt.message}` : "";
      lines.push(`    - ${attempt.base}${status}${detail}`);
    }
    if (attempts.length > deduped.length) {
      lines.push(`    … and ${attempts.length - deduped.length} more`);
    }
  }

  const allNotFound =
    attempts.length > 0 &&
    attempts.every((attempt) => attempt.status === 404);
  const hasConnRefusedOrTimeout = attempts.some((attempt) => {
    const text = `${attempt.status ?? ""} ${attempt.message ?? ""}`.toLowerCase();
    return (
      text.includes("connection refused") ||
      text.includes("econnrefused") ||
      text.includes("enotfound") ||
      text.includes("getaddrinfo") ||
      text.includes("timeout") ||
      text.includes("timed out") ||
      text.includes("fetch failed") ||
      // bun fetch 对连接失败的真实文案（无 refused/timeout 关键词）。
      text.includes("unable to connect")
    );
  });

  if (allNotFound) {
    const triedPaths = localFailure?.paths?.length
      ? t("dialogCmd.notFoundTriedPaths", localFailure.paths.join(" → "))
      : "";
    lines.push(t("dialogCmd.notFoundNextStep", triedPaths));
  } else if (hasConnRefusedOrTimeout) {
    lines.push(t("dialogCmd.connectivityNextStep"));
  }

  return lines.join("\n");
}

export async function runDialogReadCommand(
  args: string[],
  deps: AgentCommandDeps = {}
) {
  const env = deps.env ?? process.env;
  const output = deps.output ?? process.stdout;
  if (isHelpArg(args[0])) {
    printReadUsage(output);
    return 0;
  }

  const authToken = resolveAuthToken(args, env);
  if (!authToken) {
    output.write("[nolo] dialog read requires an auth token. Run `nolo login` or set AUTH_TOKEN.\n");
    return 1;
  }

  let target: ReturnType<typeof resolveDialogReadTarget>;
  try {
    target = resolveDialogReadTarget(args, env, authToken);
  } catch (error) {
    output.write(`${formatDialogReadFailure(error)}\n`);
    return 1;
  }
  if (!target) {
    printReadUsage(output);
    return 1;
  }

  try {
    // Default full message dump so multi-turn tool dialogs are not truncated.
    const limit = readDialogLimitArg(args, 0);
    const read = await readDialogSnapshot({
      authToken,
      base: target.base,
      dialogId: target.dialogId,
      dialogKey: target.dialogKey,
      fetchImpl: deps.fetchImpl ?? fetch,
      limit,
      readLocalDialog: deps.readLocalDialog,
      readLocalDialogAtDbPath: deps.readLocalDialogAtDbPath,
      explicitServer: isExplicitDialogReadBaseSource(target.baseSource),
    });
    const orderedMsgs = Array.isArray(read.msgs) ? [...read.msgs].reverse() : read.msgs;
    // Agent bridge 预算：带 --max-response-chars 时在子进程内、打印前应用共享
    // projection seam；人工调用不带该 flag，保留完整导出（显式分离）。
    // 顺序契约（防二次 reverse 事故）：fetchMessages/read.msgs 返回「从新到旧」，
    // orderedMsgs 已经是升序（旧→新），直接作为 seam 输入；seam 超限时保留
    // 最新（尾部），输出保持升序 —— 任何一侧都不得再做 reverse。
    const agentMaxResponseChars = readDialogMaxResponseCharsArg(args);
    const agentProjection = agentMaxResponseChars && Array.isArray(orderedMsgs)
      ? projectDialogReadForAgent({
          meta: read.meta,
          messages: orderedMsgs,
          options: { maxResponseChars: agentMaxResponseChars },
        })
      : null;
    // 输出统一使用投影后的 meta/messages，保证 bridge 输出完整、自洽、可解析：
    // lastAssistantMessage/toolMessages/派生摘要均来自投影数组，
    // messagesCount 与实际输出数组一致，原始数放 responseProjection.stats。
    const outputMeta = (agentProjection ? agentProjection.meta : read.meta) as any;
    const outputMsgs = (agentProjection ? agentProjection.messages : orderedMsgs) as any[];
    const lastAssistantMessage = Array.isArray(outputMsgs)
      ? [...outputMsgs].reverse().find((message) => message?.role === "assistant" || message?.authorRole === "assistant")
      : null;
    const toolMessages = Array.isArray(outputMsgs)
      ? outputMsgs.filter((message) => message?.role === "tool" || message?.authorRole === "tool")
      : [];
    const toolNamesFromMessages = toolMessages
      .map((message) => toToolName(message?.toolName ?? message?.name))
      .filter(Boolean);
    const toolsUsed = Array.isArray(outputMeta?.toolsUsed) && outputMeta.toolsUsed.length > 0
      ? outputMeta.toolsUsed.map((tool: unknown) => toToolName(tool)).filter(Boolean)
      : uniq(toolNamesFromMessages);
    const writtenFiles = Array.isArray(outputMeta?.writtenFiles) && outputMeta.writtenFiles.length > 0
      ? uniq(asTrimmedNonEmptyStringArray(outputMeta.writtenFiles))
      : deriveWrittenFiles(toolMessages);
    const toolErrors = Array.isArray(outputMeta?.toolErrors) && outputMeta.toolErrors.length > 0
      ? uniq(asTrimmedNonEmptyStringArray(outputMeta.toolErrors))
      : deriveToolErrors(toolMessages);
    const toolSummary = {
      metaToolsCount: toolsUsed.length,
      metaToolsUnique: [...new Set(toolsUsed)],
      toolMessageCount: toolMessages.length,
      toolNamesFromMessages: [...new Set(toolNamesFromMessages)],
      toolMessageCountsByName: countByName(toolNamesFromMessages),
    };

    if (agentProjection && agentMaxResponseChars) {
      // Agent bridge：统一最终 envelope builder（唯一拥有预算，serialized 自证
      // <= --max-response-chars，完整合法 JSON，含 stats/summary/envelope 全部
      // 开销）。lastAssistantMessage 只留小摘要（messages 尾部已含最新消息）；
      // 预算不足时 summary 最先被 builder 丢弃。
      const newestAssistant = Array.isArray(outputMsgs)
        ? [...outputMsgs]
            .reverse()
            .find(
              (message) =>
                message?.role === "assistant" || message?.authorRole === "assistant",
            )
        : null;
      const lastAssistantSummary = newestAssistant
        ? {
            role:
              (newestAssistant as any)?.role ??
              (newestAssistant as any)?.authorRole ??
              null,
            contentHead: boundSummaryText(
              typeof (newestAssistant as any)?.content === "string"
                ? (newestAssistant as any).content
                : (newestAssistant as any)?.content
                  ? JSON.stringify((newestAssistant as any).content)
                  : "",
              200,
            ),
          }
        : null;
      const built = buildDialogReadEnvelope({
        meta: read.meta,
        messages: agentProjection.messages,
        stats: agentProjection.stats,
        envelope: {
          source: read.source as ReadSource,
          base: read.resolvedBase,
          triedBases: read.candidateBases,
          httpAttempts: read.attempts,
          spaceId: target.spaceId ?? null,
          dialogId: target.dialogId,
          dialogKey: target.dialogKey,
          userId: target.userId ?? null,
          messagesCount: agentProjection.stats.messagesReturned,
        },
        summary: {
          writtenFiles,
          toolsUsed,
          toolErrors,
          toolSummary,
          lastAssistantMessage: lastAssistantSummary,
        },
        options: { maxResponseChars: agentMaxResponseChars },
      });
      await writeDialogReadJson(output, built.serialized);
      return 0;
    }

    await writeDialogReadJson(output, JSON.stringify({
      source: read.source as ReadSource,
      base: read.resolvedBase,
      triedBases: read.candidateBases,
      httpAttempts: read.attempts,
      spaceId: target.spaceId,
      dialogId: target.dialogId,
      dialogKey: target.dialogKey,
      userId: target.userId,
      title: outputMeta?.title ?? null,
      agentKeys: Array.isArray(outputMeta?.agentKeys) ? outputMeta.agentKeys : [],
      category: outputMeta?.category ?? null,
      inheritedFromDialogKey: outputMeta?.inheritedFromDialogKey ?? null,
      inheritedFromDialogTitle: outputMeta?.inheritedFromDialogTitle ?? null,
      parentDialogId: outputMeta?.parentDialogId ?? null,
      rootDialogId: outputMeta?.rootDialogId ?? null,
      triggerType: outputMeta?.triggerType ?? null,
      executionMode: outputMeta?.executionMode ?? null,
      threadKind: outputMeta?.threadKind ?? null,
      presentationIntent: outputMeta?.presentationIntent ?? null,
      parentThreadId: outputMeta?.parentThreadId ?? null,
      rootThreadId: outputMeta?.rootThreadId ?? null,
      runtimeBinding: outputMeta?.runtimeBinding ?? null,
      runtimeContext: outputMeta?.runtimeContext ?? null,
      parentWake: outputMeta?.parentWake ?? null,
      subjectRefs: Array.isArray(outputMeta?.subjectRefs) ? outputMeta.subjectRefs : [],
      status: outputMeta?.status,
      errorMessage: outputMeta?.errorMessage ?? null,
      runtimeCheckpoint: outputMeta?.runtimeCheckpoint ?? null,
      durationMs: outputMeta?.durationMs,
      finishedAt: outputMeta?.finishedAt,
      createdAt: outputMeta?.createdAt,
      updatedAt: outputMeta?.updatedAt,
      artifacts: outputMeta?.artifacts ?? null,
      writtenFiles,
      toolsUsed,
      toolErrors,
      toolSummary: {
        metaToolsCount: toolsUsed.length,
        metaToolsUnique: [...new Set(toolsUsed)],
        toolMessageCount: toolMessages.length,
        toolNamesFromMessages: [...new Set(toolNamesFromMessages)],
        toolMessageCountsByName: countByName(toolNamesFromMessages),
      },
      agentReply: outputMeta?.agentReply ?? null,
      messagesCount: Array.isArray(outputMsgs) ? outputMsgs.length : 0,
      lastAssistantMessage,
      messages: outputMsgs,
    }, null, 2));
    return 0;
  } catch (error) {
    const diagnostic = `${formatDialogReadFailure(error, target.dialogId)}\n`;
    // Do not write a failure back into the same broken Writable.
    (deps.error ?? (output instanceof Writable ? process.stderr : output)).write(diagnostic);
    return 1;
  }
}

export async function runDialogStatusCommand(
  args: string[],
  deps: AgentCommandDeps = {}
) {
  const env = deps.env ?? process.env;
  const output = deps.output ?? process.stdout;
  if (isHelpArg(args[0])) {
    printStatusUsage(output);
    return 0;
  }

  const authToken = resolveAuthToken(args, env);
  if (!authToken) {
    output.write("[nolo] dialog status requires an auth token. Run `nolo login` or set AUTH_TOKEN.\n");
    return 1;
  }

  let target: ReturnType<typeof resolveDialogReadTarget>;
  try {
    target = resolveDialogReadTarget(args, env, authToken);
  } catch (error) {
    output.write(`[nolo] dialog status failed: ${toErrorMessage(error)}\n`);
    return 1;
  }
  if (!target) {
    printStatusUsage(output);
    return 1;
  }

  try {
    const read = await readDialogSnapshot({
      authToken,
      base: target.base,
      dialogId: target.dialogId,
      dialogKey: target.dialogKey,
      fetchImpl: deps.fetchImpl ?? fetch,
      limit: 1,
      readLocalDialog: deps.readLocalDialog,
      readLocalDialogAtDbPath: deps.readLocalDialogAtDbPath,
      explicitServer: isExplicitDialogReadBaseSource(target.baseSource),
    });
    output.write(renderCompactDialogStatus({
      ...(read.meta ?? {}),
      dialogId: target.dialogId,
      dialogKey: target.dialogKey,
      base: read.resolvedBase,
    }));
    return 0;
  } catch (error) {
    output.write(`[nolo] dialog status failed: ${toErrorMessage(error)}\n`);
    return 1;
  }
}

export async function runDialogQueryCommand(
  args: string[],
  deps: AgentCommandDeps = {}
) {
  const env = deps.env ?? process.env;
  const output = deps.output ?? process.stdout;
  if (hasFlag(args, "--help") || hasFlag(args, "-h")) {
    printQueryUsage(output);
    return 0;
  }

  const authToken = resolveAuthToken(args, env);
  if (!authToken) {
    output.write("[nolo] dialog query requires an auth token. Run `nolo login` or set AUTH_TOKEN.\n");
    return 1;
  }
  const userId = parseUserIdFromAuthToken(authToken);
  if (!userId) {
    output.write("[nolo] dialog query could not read userId from AUTH_TOKEN.\n");
    return 1;
  }

  const rowDbKey = readOption(args, "--row-dbkey") ?? env.TASK_ROW_DBKEY;
  const subjectKind = readOption(args, "--subject-kind") ?? (rowDbKey ? "table-row" : "");
  const subjectId = readOption(args, "--subject-id") ?? rowDbKey ?? "";
  const subjectRole = readOption(args, "--subject-role") ?? (rowDbKey ? "task" : "");
  if (!subjectKind || !subjectId) {
    printQueryUsage(output);
    return 1;
  }

  const subjectRef: DialogSubjectRef = {
    kind: normalizeSubjectKind(subjectKind),
    id: subjectId,
    ...(subjectRole ? { role: subjectRole } : {}),
  };
  const serverUrl = resolveServerUrl(args, env);
  const resultLimit = resolveResultLimit(args, DEFAULT_DIALOG_QUERY_LIMIT);
  const limit = resultLimit.unlimited
    ? UNBOUNDED_DIALOG_CAP
    : Math.max(1, resultLimit.limit ?? DEFAULT_DIALOG_QUERY_LIMIT);
  const fetchImpl = deps.fetchImpl ?? fetch;
  const excludeDialogIds = normalizeExcludedDialogIds(readOption(args, "--exclude-dialog"));

  try {
    const rawRecords = await queryDialogEvidenceBySubjectRef({
      authToken,
      fetchImpl,
      limit,
      serverUrl,
      subjectRef,
      userId,
    });
    const records = excludeDialogsById(rawRecords, excludeDialogIds);
    const strict = verifyDialogSubjectQuery(records, subjectRef, hasFlag(args, "--allow-empty"));
    const allDialogs = records
      .filter((record) => dialogMatchesSubjectRef(record, subjectRef))
      .map((record) => summarizeDialogEvidence(record, subjectRef));
    // Client-side cap if server over-returns.
    const hitLimit = !resultLimit.unlimited && allDialogs.length > limit;
    const dialogs = hitLimit ? allDialogs.slice(0, limit) : allDialogs;

    if (hasFlag(args, "--jsonl")) {
      writeJsonlStream(output, dialogs);
    } else if (hasFlag(args, "--json")) {
      writeJsonStream(output, {
        source: "db.query.subjectRef",
        readOnly: true,
        server: serverUrl,
        userId,
        ...(rowDbKey ? { rowDbKey } : {}),
        target: subjectRef,
        ...(excludeDialogIds.length ? { excludedDialogIds: excludeDialogIds } : {}),
        strict,
        total: dialogs.length,
        ...(hitLimit
          ? { limit, truncated: true, nextOffset: dialogs.length }
          : {}),
        dialogs,
      });
    } else {
      output.write(`source: db.query.subjectRef\n`);
      output.write(`server: ${serverUrl}\n`);
      output.write(`subject: ${subjectRef.kind}:${subjectRef.id}${subjectRef.role ? `#${subjectRef.role}` : ""}\n`);
      if (excludeDialogIds.length) output.write(`excluded dialogs: ${excludeDialogIds.join(", ")}\n`);
      output.write(`strict: ${strict.ok ? "ok" : strict.reason}\n`);
      output.write(`total dialogs: ${dialogs.length}\n`);
      if (hitLimit) {
        output.write(
          `truncated: showing ${dialogs.length}; use --all or --limit 0 for full dump\n`
        );
      }
      for (const dialog of dialogs) {
        output.write(
          `\n${dialog.title ?? "(untitled)"}\nid=${dialog.dialogId ?? "-"}\nstatus=${dialog.status ?? "-"}\ncheckpoint=${dialog.checkpointStatus ?? "-"}\nartifacts=${dialog.artifactCount}\nupdatedAt=${dialog.updatedAt ?? "-"}\ndbKey=${dialog.dialogKey ?? "-"}\n`
        );
      }
    }

    return strict.ok ? 0 : 1;
  } catch (error) {
    output.write(`[nolo] dialog query failed: ${toErrorMessage(error)}\n`);
    return 1;
  }
}

export async function runDialogListCommand(
  args: string[],
  deps: AgentCommandDeps & {
    /** 本机 run 子对话 id 集合；缺省读取真实 ~/.nolo/runs（测试应注入）。 */
    localChildDialogIds?: ReadonlySet<string>;
  } = {}
) {
  const env = deps.env ?? process.env;
  const output = deps.output ?? process.stdout;
  if (hasFlag(args, "--help") || hasFlag(args, "-h")) {
    printListUsage(output);
    return 0;
  }

  const authToken = resolveAuthToken(args, env);
  if (!authToken) {
    output.write("[nolo] dialog list requires an auth token. Run `nolo login` or set AUTH_TOKEN.\n");
    return 1;
  }
  const userId = parseUserIdFromAuthToken(authToken);
  if (!userId) {
    output.write("[nolo] dialog list could not read userId from AUTH_TOKEN.\n");
    return 1;
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const fallbackFetchImpl = deps.fallbackFetchImpl;
  const serverUrl = resolveServerUrl(args, env);
  const serverUrls = resolveServerCandidates(args, env, serverUrl);
  const resultLimit = resolveResultLimit(args, DEFAULT_DIALOG_LIST_LIMIT);
  const limit = resultLimit.unlimited
    ? UNBOUNDED_DIALOG_CAP
    : Math.max(1, resultLimit.limit ?? DEFAULT_DIALOG_LIST_LIMIT);
  const offset = readOffset(args);
  const spaceInput = readOption(args, "--space") ?? readOption(args, "--space-id");
  // 两个开关独立：--include-scheduled 只放行 scheduled，--include-child 只放行子对话。
  const includeScheduled = hasFlag(args, "--include-scheduled");
  const includeChild = hasFlag(args, "--include-child");
  const localChildIds = deps.localChildDialogIds ?? loadLocalRunChildDialogIds({ env });

  try {
    let source: "user-data" | "space" = "user-data";
    let resolvedSpaceId: string | null = null;
    let queryFailures: Array<{ serverUrl: string; error: string }> = [];
    let records: any[];
    if (spaceInput) {
      source = "space";
      const result = await readSpaceDialogRecords({
        authToken,
        fallbackFetchImpl,
        fetchImpl,
        serverUrls,
        spaceInput,
        userId,
      });
      resolvedSpaceId = result.spaceId;
      records = result.records;
      queryFailures = result.failures;
    } else {
      const result = await listUserRecordsFromServers({
        authToken,
        fallbackFetchImpl,
        fetchImpl,
        label: "dialog query",
        serverUrls,
        type: "dialog",
        userId,
      });
      records = result.records;
      queryFailures = result.failures;
    }

    const sorted = sortDialogs(
      records
        .map((record) => normalizeDialogRecord(record))
        .filter((dialog): dialog is ListedDialog => dialog != null)
        .filter(
          (dialog) =>
            !isHiddenFromDialogList(dialog, localChildIds, { includeScheduled, includeChild }),
        )
    );
    const window = resultLimit.unlimited
      ? sorted.slice(offset, offset + UNBOUNDED_DIALOG_CAP)
      : sorted.slice(offset, offset + limit);
    const hitLimit = !resultLimit.unlimited && sorted.length > offset + window.length;
    const dialogs = window;

    if (hasFlag(args, "--ids-only")) {
      output.write(`${dialogs.map((dialog) => dialog.id).join("\n")}\n`);
      return 0;
    }

    if (hasFlag(args, "--jsonl")) {
      writeJsonlStream(output, dialogs);
      return 0;
    }

    if (hasFlag(args, "--json")) {
      writeJsonStream(output, {
        userId,
        ...(resolvedSpaceId ? { spaceId: resolvedSpaceId } : {}),
        source,
        targetServers: serverUrls,
        ...(queryFailures.length ? { serverFailures: queryFailures } : {}),
        total: dialogs.length,
        ...(hitLimit
          ? {
              limit,
              offset,
              truncated: true,
              nextOffset: offset + dialogs.length,
            }
          : {}),
        dialogs,
      });
      return 0;
    }

    output.write(`userId: ${userId}\n`);
    if (resolvedSpaceId) output.write(`spaceId: ${resolvedSpaceId}\n`);
    output.write(`source: ${source}\n`);
    output.write(`targetServers: ${serverUrls.join(", ")}\n`);
    if (queryFailures.length) {
      output.write(`serverFailures: ${queryFailures.length}\n`);
    }
    output.write(`total dialogs: ${dialogs.length}\n`);
    if (hitLimit) {
      output.write(
        `truncated: showing ${dialogs.length} (offset ${offset}); use --offset ${offset + dialogs.length} --limit ${limit}, or --all / --limit 0 for full dump\n`
      );
    }
    for (const dialog of dialogs) {
      output.write(
        `\n${dialog.title}\nid=${dialog.id}\nstatus=${dialog.status ?? "-"}\nupdatedAt=${dialog.updatedAt ?? "-"}\ndbKey=${dialog.dbKey}\n`
      );
    }
    return 0;
  } catch (error) {
    output.write(
      `[nolo] dialog list failed: ${
        toErrorMessage(error)
      }\n`
    );
    return 1;
  }
}

export async function runDialogDeleteCommand(
  args: string[],
  deps: AgentCommandDeps = {}
) {
  const env = deps.env ?? process.env;
  const output = deps.output ?? process.stdout;
  if (hasFlag(args, "--help") || hasFlag(args, "-h")) {
    printDeleteUsage(output);
    return 0;
  }

  const rawDialogs = readAllPositional(args);
  if (rawDialogs.length === 0) {
    printDeleteUsage(output);
    return 1;
  }

  const authToken = resolveAuthToken(args, env);
  if (!authToken) {
    output.write("[nolo] dialog delete requires an auth token. Run `nolo login` or set AUTH_TOKEN.\n");
    return 1;
  }
  const userId = parseUserIdFromAuthToken(authToken);
  if (!userId) {
    output.write("[nolo] dialog delete could not read userId from AUTH_TOKEN.\n");
    return 1;
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const fallbackFetchImpl = deps.fallbackFetchImpl;
  const serverUrl = resolveServerUrl(args, env);
  const serverUrls = resolveDeleteServerCandidates(args, env, serverUrl);
  const shouldDelete = hasFlag(args, "--yes");
  const includeReferencedAttachments = hasFlag(args, "--include-referenced-attachments");
  const includeAttachments = hasFlag(args, "--include-attachments") || includeReferencedAttachments;

  let hasErrors = false;
  const payloads: any[] = [];

  for (const rawDialog of rawDialogs) {
    try {
      const resolved = resolveDialogInput(rawDialog, userId);
      const readResult = await readDbRecordFromServers({
        authToken,
        dbKey: resolved.dbKey,
        fallbackFetchImpl,
        fetchImpl,
        label: "dialog record",
        serverUrls,
      });
      const dialog = normalizeDialogRecord(readResult.record, resolved.dbKey);
      if (!dialog) {
        throw new Error(`dialog record is unreadable: ${resolved.dbKey}`);
      }

      const attachmentPlan = includeAttachments
        ? await planDialogAttachmentCleanup({
            authToken,
            dialogId: resolved.dialogId,
            ownerId: resolved.ownerId,
            includeUserOwnedReferenced: includeReferencedAttachments,
            fallbackFetchImpl,
            fetchImpl,
            serverUrl: readResult.serverUrl,
            serverUrls,
          })
        : null;

      const attachmentDeleteResults =
        includeAttachments && shouldDelete && attachmentPlan
          ? await deleteDialogAttachmentCandidates({
              authToken,
              candidates: attachmentPlan.deleteCandidates,
              fallbackFetchImpl,
              fetchImpl,
              serverUrls,
            })
          : [];

      let deleteResults: Awaited<ReturnType<typeof deleteDbRecordOnServers>> = [];
      if (shouldDelete) {
        deleteResults = await deleteDbRecordOnServers({
          authToken,
          dbKey: resolved.dbKey,
          fallbackFetchImpl,
          fetchImpl,
          serverUrls,
        });
      }
      const failedDeletes = deleteResults.filter((result) => !result.ok);
      const failedAttachmentDeletes = attachmentDeleteResults.flatMap((result) =>
        result.deleteResults
          .filter((deleteResult) => !deleteResult.ok)
          .map((deleteResult) => ({
            fileId: result.fileId,
            fileDbKey: result.fileDbKey,
            ...deleteResult,
          }))
      );

      if (failedDeletes.length > 0 || failedAttachmentDeletes.length > 0) {
        hasErrors = true;
      }

      const payload = {
        dbKey: resolved.dbKey,
        dialogId: resolved.dialogId,
        title: dialog.title,
        readServerUrl: readResult.serverUrl,
        targetServers: serverUrls,
        dryRun: !shouldDelete,
        deleted: shouldDelete,
        includeAttachments,
        includeReferencedAttachments,
        ...(attachmentPlan ? { attachmentPlan } : {}),
        ...(readResult.failures.length ? { readFailures: readResult.failures } : {}),
        ...(shouldDelete ? { deleteResults } : {}),
        ...(attachmentDeleteResults.length ? { attachmentDeleteResults } : {}),
      };
      payloads.push(payload);

      if (!hasFlag(args, "--json")) {
        output.write(`dialog: ${dialog.title}\n`);
        output.write(`dbKey: ${resolved.dbKey}\n`);
        output.write(`readServer: ${readResult.serverUrl}\n`);
        output.write(`targetServers: ${serverUrls.join(", ")}\n`);
        if (attachmentPlan) {
          output.write(
            `attachments: ${attachmentPlan.deleteCandidates.length} delete candidates, ${attachmentPlan.retainedCandidates.length} retained, ${attachmentPlan.bytesToDelete} bytes planned\n`
          );
          for (const candidate of attachmentPlan.retainedCandidates) {
            output.write(`retained attachment: ${candidate.fileId} (${candidate.reason})\n`);
          }
        }
        output.write(
          shouldDelete
            ? failedDeletes.length > 0
              ? `Deleted dialog on ${deleteResults.length - failedDeletes.length}/${deleteResults.length} servers. Failed: ${failedDeletes.map((result) => `${result.serverUrl} (${result.error})`).join(", ")}\n`
              : "Deleted dialog on all target servers. Server-side delete cascades dialog messages.\n"
            : includeAttachments
              ? "Dry-run only. Add --yes to delete this dialog, its messages, and delete-candidate attachments.\n"
              : "Dry-run only. Add --yes to delete this dialog and its messages.\n"
        );
        if (failedAttachmentDeletes.length > 0) {
          output.write(
            `Attachment delete failures: ${failedAttachmentDeletes.map((result) => `${result.fileDbKey}@${result.serverUrl} (${result.error})`).join(", ")}\n`
          );
        }
        if (rawDialogs.length > 1) {
          output.write("\n");
        }
      }
    } catch (error) {
      hasErrors = true;
      const errorMsg = toErrorMessage(error);
      if (hasFlag(args, "--json")) {
        payloads.push({
          rawDialog,
          error: errorMsg,
        });
      } else {
        output.write(`[nolo] dialog delete failed for ${rawDialog}: ${errorMsg}\n`);
        if (rawDialogs.length > 1) {
          output.write("\n");
        }
      }
    }
  }

  if (hasFlag(args, "--json")) {
    const finalPayload = rawDialogs.length === 1 ? payloads[0] : payloads;
    output.write(JSON.stringify(finalPayload, null, 2));
    output.write("\n");
  }

  return hasErrors ? 1 : 0;
}

function printSearchUsage(output: { write(chunk: string): unknown }) {
  output.write(`Usage:
  nolo dialog search <query> [--limit <n>] [--per-dialog <n>] [--json]

Options:
  --limit <n>       Max dialogs to return (default 20, max 50).
  --per-dialog <n>  Max match snippets per dialog (default 3, max 10).
  --json            Print machine-readable JSON.
  --server <url>    Override NOLO_SERVER/BASE_URL.
  --token <jwt>     Override AUTH_TOKEN.

Searches messages across the current user's dialogs via the server endpoint.
Server requires NOLO_DIALOG_SEARCH=1 to be enabled.
`);
}

export async function runDialogSearchCommand(
  args: string[],
  deps: AgentCommandDeps = {}
) {
  const env = deps.env ?? process.env;
  const output = deps.output ?? process.stdout;
  if (hasFlag(args, "--help") || hasFlag(args, "-h")) {
    printSearchUsage(output);
    return 0;
  }

  const query = readFirstPositional(args);
  if (!query) {
    output.write("[nolo] dialog search requires a search query.\n\n");
    printSearchUsage(output);
    return 1;
  }

  const authToken = resolveAuthToken(args, env);
  if (!authToken) {
    output.write("[nolo] dialog search requires an auth token. Run `nolo login` or set AUTH_TOKEN.\n");
    return 1;
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const serverUrl = resolveServerUrl(args, env);
  const serverUrls = resolveServerCandidates(args, env, serverUrl);

  const limitRaw = readOption(args, "--limit");
  const perDialogRaw = readOption(args, "--per-dialog");

  const queryParams = new URLSearchParams({ q: query });
  if (limitRaw) queryParams.set("limit", limitRaw);
  if (perDialogRaw) queryParams.set("perDialog", perDialogRaw);

  const isJson = hasFlag(args, "--json");

  let lastError: Error | null = null;
  let lastStatus: number | null = null;
  let searchResult: any = null;

  for (const candidateBase of serverUrls) {
    const trimmedBase = candidateBase.replace(/\/+$/, "");
    const targetUrl = `${trimmedBase}/api/dialog-search?${queryParams.toString()}`;
    try {
      const res = await fetchImpl(targetUrl, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${authToken}`,
        },
      });

      lastStatus = res.status;

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        if (res.status === 403) {
          const hint = errorData?.hint ? ` (${errorData.hint})` : "";
          const msg = errorData?.message ? `: ${errorData.message}` : "";
          throw new Error(`Server returned 403 Forbidden${hint}${msg}. Please ensure NOLO_DIALOG_SEARCH=1 is enabled on the server.`);
        }
        if (res.status === 401) {
          throw new Error(`Server returned 401 Unauthorized. Please check your AUTH_TOKEN.`);
        }
        throw new Error(`HTTP ${res.status}: ${JSON.stringify(errorData)}`);
      }

      searchResult = await res.json();
      break;
    } catch (err: any) {
      lastError = err;
    }
  }

  if (!searchResult) {
    const errorMsg = lastError ? toErrorMessage(lastError) : "Failed to connect to candidate servers";
    if (isJson) {
      output.write(JSON.stringify({ error: errorMsg, status: lastStatus }, null, 2) + "\n");
    } else {
      output.write(`[nolo] dialog search failed: ${errorMsg}\n`);
    }
    return 1;
  }

  if (isJson) {
    output.write(JSON.stringify(searchResult, null, 2) + "\n");
    return 0;
  }

  const { dialogs, totalMatches, scannedDialogs, scannedMessages, elapsedMs, truncated } = searchResult;
  output.write(`query: ${query}\n`);
  output.write(`scanned: ${scannedDialogs} dialogs, ${scannedMessages} messages (${elapsedMs}ms)\n`);
  output.write(`matches: ${totalMatches} total match(es) across ${dialogs?.length ?? 0} dialog(s)`);
  if (truncated) {
    output.write(" [truncated]");
  }
  output.write("\n");

  if (!Array.isArray(dialogs) || dialogs.length === 0) {
    output.write("\nNo matching dialog messages found.\n");
    return 0;
  }

  for (const d of dialogs) {
    output.write(`\n${d.title}\n`);
    output.write(`id=${d.dialogId}\n`);
    output.write(`updatedAt=${d.updatedAt ?? "-"}\n`);
    output.write(`matches=${d.matchCount}\n`);
    if (Array.isArray(d.matches) && d.matches.length > 0) {
      for (const m of d.matches) {
        const role = m.role ? `[${m.role}]` : "";
        const snippet = String(m.snippet ?? "").replace(/\r?\n/g, " ");
        output.write(`  - ${role} ${snippet}\n`);
      }
    }
  }

  return 0;
}

