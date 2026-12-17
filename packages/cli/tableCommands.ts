import { parseAuthTokenPayloads, parseAuthTokenUserId } from "core/authToken";
import { hasCliFlag as hasFlag, readCliOption as readOption } from "./cliParseArgs";
import {
  extractCliApiErrorMessage,
  getSpaceContentKeys,
  normalizeSpaceIdInput,
} from "./cliSpaceHelpers";
import { DEFAULT_NOLO_SERVER_URL } from "./defaultServer";
import { includeTableActivityColumns } from "core/table/activityColumns";
import type { CliFetchImpl } from "./cliFetch";
import { toErrorMessage } from "core/errorMessage";
import { isRecord } from "core/isRecord";
import { asOptionalFiniteNumber } from "core/optionalNumber";
import { asOptionalTrimmedString } from "core/optionalString";
import { asTrimmedLowercaseString } from "core/trimmedLowercaseString";

type EnvLike = Record<string, string | undefined>;
type OutputLike = { write(chunk: string): unknown };

type TableCommandDeps = {
  env?: EnvLike;
  output?: OutputLike;
  fetchImpl?: CliFetchImpl;
};

type OutputMode = "full" | "raw" | "items" | "jsonl";

type TableQueryRow = Record<string, unknown> & {
  dbKey?: string;
  updatedAt?: string | number;
  updated_at?: string | number;
  createdAt?: string | number;
  created?: string | number;
  deletedAt?: unknown;
};

type ResultLimit = {
  /** null = unlimited (explicit --all or --limit 0) */
  limit: number | null;
  unlimited: boolean;
  fromDefault: boolean;
};

const QUERY_ROWS_PAGE_SIZE = 200;
const DEFAULT_TABLE_LIST_LIMIT = 50;
const DEFAULT_TABLE_QUERY_LIMIT = 20;
/** Safety cap for a single unbounded client-side dump (explicit --all). */
const UNBOUNDED_CLIENT_CAP = 100_000;

function parseJsonFlag(flag: string, raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(`${flag} must be valid JSON: ${toErrorMessage(error)}`);
  }
}

function parseJsonOption<T>(args: string[], flag: string): T | undefined {
  const raw = readOption(args, flag);
  if (!raw) return undefined;
  return parseJsonFlag(flag, raw) as T;
}

function parseJsonOptionAlias<T>(args: string[], primaryFlag: string, aliasFlag: string): T | undefined {
  const primary = readOption(args, primaryFlag);
  const alias = readOption(args, aliasFlag);
  const raw = primary || alias;
  if (!raw) return undefined;
  return parseJsonFlag(primary ? primaryFlag : aliasFlag, raw) as T;
}

function parseOutputMode(raw: string): OutputMode {
  if (!raw) return "full";
  if (raw === "json") return "raw";
  if (raw === "full" || raw === "raw" || raw === "items" || raw === "jsonl") return raw;
  throw new Error(`--output must be one of full, raw, items, json, jsonl; got ${raw}`);
}

function parseNonNegativeInt(flag: string, raw: string): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`invalid ${flag}: ${raw}`);
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`invalid ${flag}: ${raw}`);
  }
  return parsed;
}

/**
 * Resolve list/query result limit.
 * - default: fallback when neither --limit nor --all
 * - --all or --limit 0: unlimited (caller may still apply a safety cap on fetch)
 * - --limit N (N>0): exact N
 */
function resolveResultLimit(args: string[], fallback: number): ResultLimit {
  if (hasFlag(args, "--all")) {
    return { limit: null, unlimited: true, fromDefault: false };
  }
  const raw = readOption(args, "--limit");
  if (!raw) {
    if (hasFlag(args, "--limit")) {
      throw new Error("invalid --limit: expected a non-negative integer");
    }
    return { limit: fallback, unlimited: false, fromDefault: true };
  }
  const parsed = parseNonNegativeInt("--limit", raw);
  if (parsed === 0) {
    return { limit: null, unlimited: true, fromDefault: false };
  }
  return { limit: parsed, unlimited: false, fromDefault: false };
}

function extractOutputItems(rawData: any): unknown[] {
  if (Array.isArray(rawData?.items)) return rawData.items;
  if (Array.isArray(rawData)) return rawData;
  return [];
}

/** Stream a pretty-printed JSON array at the requested indentation without building one whole-array string. */
function writeIndentedJsonArray(output: OutputLike, items: unknown[], itemIndent: string, closeIndent = ""): void {
  output.write("[\n");
  for (let i = 0; i < items.length; i++) {
    const pretty = JSON.stringify(items[i], null, 2);
    const indented = pretty
      .split("\n")
      .map((line) => `${itemIndent}${line}`)
      .join("\n");
    output.write(i === 0 ? indented : `,\n${indented}`);
  }
  output.write(`\n${closeIndent}]`);
}

/** Stream NDJSON lines (one JSON value per line). */
function writeJsonlStream(output: OutputLike, items: unknown[]): void {
  for (const item of items) {
    output.write(`${JSON.stringify(item)}\n`);
  }
}

function writePrettyJsonStream(output: OutputLike, value: unknown): void {
  // Prefer array streaming when the top-level value is a large array.
  if (Array.isArray(value)) {
    writeIndentedJsonArray(output, value, "  ");
    output.write("\n");
    return;
  }
  if (value && typeof value === "object" && Array.isArray((value as { items?: unknown }).items)) {
    const record = value as Record<string, unknown>;
    const items = record.items as unknown[];
    const keys = Object.keys(record);
    output.write("{\n");
    let wroteField = false;
    for (const key of keys) {
      if (key === "items") continue;
      const prefix = wroteField ? ",\n" : "";
      const pretty = JSON.stringify(record[key], null, 2)
        .split("\n")
        .map((line, idx) => (idx === 0 ? line : `  ${line}`))
        .join("\n");
      output.write(`${prefix}  ${JSON.stringify(key)}: ${pretty}`);
      wroteField = true;
    }
    output.write(wroteField ? ',\n  "items": ' : '  "items": ');
    writeIndentedJsonArray(output, items, "    ", "  ");
    output.write("\n}\n");
    return;
  }
  output.write(`${JSON.stringify(value, null, 2)}\n`);
}

function writeTableOutput(output: OutputLike, input: {
  envelope: any;
  rawData: any;
  mode: OutputMode;
}): void {
  if (input.mode === "jsonl") {
    writeJsonlStream(output, extractOutputItems(input.rawData));
    return;
  }
  if (input.mode === "items") {
    writeIndentedJsonArray(output, extractOutputItems(input.rawData), "  ");
    output.write("\n");
    return;
  }
  if (input.mode === "raw") {
    writePrettyJsonStream(output, input.rawData);
    return;
  }
  writePrettyJsonStream(output, input.envelope);
}

function resolveQueryColumns(columns: string[] | undefined, includeActivity: boolean): string[] | undefined {
  if (!includeActivity) return columns;
  return Array.isArray(columns) ? includeTableActivityColumns(columns) : undefined;
}

function parseTableArg(raw: string): { tenantId?: string; tableId?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  if (!trimmed.startsWith("meta-")) return { tableId: trimmed };
  const parts = trimmed.split("-");
  return {
    tenantId: parts[1],
    tableId: parts.slice(2).join("-"),
  };
}

function resolveServerUrl(args: string[], env: EnvLike): string {
  return (
    readOption(args, "--server-url") ||
    readOption(args, "--server") ||
    readOption(args, "--base-url") ||
    env.NOLO_SERVER_URL ||
    env.NOLO_SERVER ||
    env.BASE_URL ||
    DEFAULT_NOLO_SERVER_URL
  ).replace(/\/+$/, "");
}

function extractPayloadError(payload: unknown): string | undefined {
  return extractCliApiErrorMessage(payload);
}

async function fetchPaginatedTableRows(args: {
  serverUrl: string;
  baseRequestBody: Record<string, unknown>;
  authToken: string;
  fetchImpl: CliFetchImpl;
  startOffset: number;
  maxItems: number;
  pageSize?: number;
}): Promise<{
  serverUrl: string;
  ok: boolean;
  firstPayload?: Record<string, unknown>;
  items: TableQueryRow[];
  total?: number;
  error?: string;
}> {
  const pageSize = Math.max(1, Math.min(QUERY_ROWS_PAGE_SIZE, args.pageSize ?? QUERY_ROWS_PAGE_SIZE));
  const collected: TableQueryRow[] = [];
  const seenDbKeys = new Set<string>();
  let offset = Math.max(0, args.startOffset);
  let total: number | undefined;
  let firstPayload: Record<string, unknown> | undefined;

  while (collected.length < args.maxItems) {
    const remaining = args.maxItems - collected.length;
    const requestedPageLimit = Math.min(pageSize, remaining);
    const pageResult = await fetchTableRowsFromServer(
      args.serverUrl,
      {
        ...args.baseRequestBody,
        limit: requestedPageLimit,
        offset,
      },
      args.authToken,
      args.fetchImpl,
    );
    if (!pageResult.ok || !pageResult.payload) {
      return {
        serverUrl: pageResult.serverUrl,
        ok: false,
        items: collected,
        error: pageResult.error ?? "unknown error",
      };
    }
    if (!firstPayload) firstPayload = pageResult.payload;
    const rawData = getTableQueryRawData(pageResult.payload);
    const livePageItems = getTableQueryItems(pageResult.payload).filter((item) => !item.deletedAt);

    for (const item of livePageItems) {
      if (typeof item.dbKey === "string" && item.dbKey) {
        if (seenDbKeys.has(item.dbKey)) continue;
        seenDbKeys.add(item.dbKey);
      }
      collected.push(item);
      if (collected.length >= args.maxItems) break;
    }

    const reportedTotal = Number(rawData?.total);
    if (Number.isFinite(reportedTotal) && reportedTotal >= 0) {
      total = reportedTotal;
    }
    const serverAppliedLimit = Number(rawData?.limit);
    const effectivePageLimit =
      Number.isFinite(serverAppliedLimit) && serverAppliedLimit > 0
        ? Math.min(requestedPageLimit, serverAppliedLimit)
        : requestedPageLimit;

    if (livePageItems.length === 0) break;
    offset += livePageItems.length;
    if (total !== undefined) {
      if (offset >= total) break;
    } else if (livePageItems.length < effectivePageLimit) {
      break;
    }
  }

  return {
    serverUrl: args.serverUrl,
    ok: true,
    firstPayload,
    items: collected,
    total,
  };
}

async function fetchTableRowsFromServer(
  serverUrl: string,
  requestBody: Record<string, unknown>,
  authToken: string,
  fetchImpl: CliFetchImpl
): Promise<{ serverUrl: string; ok: boolean; payload?: Record<string, unknown>; error?: string }> {
  try {
    const response = await fetchImpl(`${serverUrl}/api/table/query-rows`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${authToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(requestBody),
    });
    const text = await response.text();
    let payload: any;
    try {
      payload = text ? JSON.parse(text) : {};
    } catch {
      return {
        serverUrl,
        ok: false,
        error: response.ok ? `Invalid JSON response: ${text.slice(0, 120)}` : (text || response.statusText),
      };
    }
    const payloadError = extractPayloadError(payload);
    if (!response.ok || payloadError) {
      return { serverUrl, ok: false, error: payloadError ?? response.statusText };
    }
    return { serverUrl, ok: true, payload };
  } catch (error) {
    return {
      serverUrl,
      ok: false,
      error: toErrorMessage(error),
    };
  }
}

async function readTableCommandError(response: Response): Promise<string> {
  const text = await response.text();
  if (!text) return response.statusText;
  try {
    const payload = JSON.parse(text);
    const extracted = extractPayloadError(payload);
    if (extracted) return extracted;
  } catch {}
  return text;
}

function resolveAuthToken(args: string[], env: EnvLike): string {
  return (
    readOption(args, "--machine-key") ||
    readOption(args, "--token") ||
    env.AUTH_TOKEN ||
    env.AUTH ||
    env.NOLO_MACHINE_API_KEY ||
    ""
  );
}

function parseJwtTenantId(token: string): string | undefined {
  return parseAuthTokenUserId(token, { allowSub: true }) || undefined;
}

function parseJwtUsername(token: string): string | undefined {
  for (const parsed of parseAuthTokenPayloads(token)) {
    const username = asOptionalTrimmedString(parsed.username);
    if (username) return username;
  }
  return undefined;
}

function resolveUserId(args: string[], env: EnvLike, authToken: string): string | undefined {
  const explicit = readOption(args, "--tenant-id") || env.USER_ID || parseJwtTenantId(authToken);
  if (explicit) return explicit;
  const username = parseJwtUsername(authToken);
  return username && /^[a-z0-9_-]+$/i.test(username) ? username : undefined;
}

function mergeQueryShortcutFilters(args: string[], filters: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  const row = readOption(args, "--row") || readOption(args, "--row-id");
  const rowDbKey = readOption(args, "--row-dbkey");
  const shortcutFilters: Record<string, unknown> = {};
  if (row) {
    if (row.startsWith("row-")) shortcutFilters.dbKey = row;
    else shortcutFilters.rowId = row;
  }
  if (rowDbKey) shortcutFilters.dbKey = rowDbKey;
  if (Object.keys(shortcutFilters).length === 0) return filters;
  return {
    ...(filters ?? {}),
    ...shortcutFilters,
  };
}

function usage(): string {
  return [
    "Usage:",
    "  nolo table query --table <tableId|metaKey> [--tenant-id <userId>] [--filters <json>|--filter <json>] [--row <rowId|rowDbKey>] [--columns <json-array>] [--include-activity] [--no-base-fields] [--limit <n>] [--offset <n>] [--all] [--output full|raw|items|json|jsonl]",
    "",
    "Options:",
    `  --limit <n>   Max rows to return. Default: ${DEFAULT_TABLE_QUERY_LIMIT} (1 with --row). Use 0 with care.`,
    "  --offset <n>  Skip first n rows (paging). Default: 0.",
    "  --all         Full dump (same as --limit 0). Prefer --output jsonl for large results.",
    "  --output      full|raw|items|json|jsonl. jsonl streams one row per line (lowest memory).",
    "",
  ].join("\n");
}

function deleteRowsUsage(): string {
  return [
    "Usage:",
    "  nolo table delete-rows --table <tableId|metaKey> (--row-ids <json-array> | --row-dbkeys <json-array> | --filters <json-object>)",
    "",
  ].join("\n");
}

function listUsage(): string {
  return [
    "Usage:",
    "  nolo table list [--limit <n>] [--all] [--title-query <text>] [--purpose <purpose>] [--output full|raw|items|json|jsonl]",
    "",
    "Options:",
    `  --limit <n>   Max tables to return. Default: ${DEFAULT_TABLE_LIST_LIMIT}. Use --limit 0 or --all for full dump.`,
    "  --all         Full dump (same as --limit 0).",
    "  --output      full|raw|items|json|jsonl. jsonl streams one table per line.",
    "",
  ].join("\n");
}

function tableHasPurpose(table: any, purpose: string): boolean {
  return typeof table?.purpose === "string" && table.purpose.toLowerCase() === purpose.toLowerCase();
}

function getComparableUpdatedAt(record: TableQueryRow): number {
  const raw = record?.updatedAt ?? record?.updated_at ?? record?.createdAt ?? record?.created;
  const asNumber = asOptionalFiniteNumber(raw);
  if (asNumber !== undefined) return asNumber;
  if (typeof raw === "string") return Date.parse(raw) || 0;
  return 0;
}

function getTableQueryRawData(payload: any): any {
  return payload?.rawData ?? payload;
}

function getTableQueryItems(payload: any): TableQueryRow[] {
  const rawData = getTableQueryRawData(payload);
  if (rawData?.tableMeta?.deletedAt) return [];
  const liveItems = Array.isArray(rawData?.items) ? rawData.items : [];
  const deletedItems = Array.isArray(rawData?.deletedItems) ? rawData.deletedItems : [];
  return [...liveItems, ...deletedItems].filter((item) => item && typeof item === "object");
}

export async function runTableListCommand(args: string[], deps: TableCommandDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const output = deps.output ?? process.stdout;
  const fetchImpl = deps.fetchImpl ?? fetch;
  if (hasFlag(args, "--help") || hasFlag(args, "-h")) {
    output.write(listUsage());
    return 0;
  }

  let outputMode: OutputMode;
  let resultLimit: ResultLimit;
  try {
    outputMode = parseOutputMode(readOption(args, "--output") || "items");
    resultLimit = resolveResultLimit(args, DEFAULT_TABLE_LIST_LIMIT);
  } catch (error) {
    output.write(`[nolo] table list failed: ${toErrorMessage(error)}\n`);
    return 1;
  }

  const authToken = resolveAuthToken(args, env);
  const userId = resolveUserId(args, env, authToken);
  if (!userId) {
    output.write("[nolo] table list failed: user id is required. Pass --tenant-id or use a login token.\n");
    return 1;
  }
  if (!authToken) {
    output.write("[nolo] table list failed: AUTH_TOKEN is required.\n");
    return 1;
  }

  const rawSpace = readOption(args, "--space") || readOption(args, "--space-id");
  const spaceId = rawSpace ? normalizeSpaceIdInput(rawSpace) : "";
  if (rawSpace && !spaceId) {
    output.write(`[nolo] table list failed: invalid --space: ${rawSpace}\n`);
    return 1;
  }

  const limit = resultLimit.unlimited
    ? UNBOUNDED_CLIENT_CAP
    : Math.max(1, resultLimit.limit ?? DEFAULT_TABLE_LIST_LIMIT);
  const titleQuery = asTrimmedLowercaseString(readOption(args, "--title-query"));
  const purpose = readOption(args, "--purpose").trim();
  const scanLimit = titleQuery || purpose ? Math.max(limit * 5, 200) : limit;
  const serverUrl = resolveServerUrl(args, env);

  let records: any[];
  try {
    records = spaceId
      ? await fetchSpaceTableRecords({
          authToken,
          fetchImpl,
          serverUrl,
          spaceId,
        })
      : await fetchUserTableRecords({
          authToken,
          fetchImpl,
          limit: Math.min(scanLimit, resultLimit.unlimited ? UNBOUNDED_CLIENT_CAP : 500),
          serverUrl,
          userId,
        });
  } catch (error) {
    output.write(`[nolo] table list failed: ${toErrorMessage(error)}\n`);
    return 1;
  }
  const filtered = records
    .filter((table: any) => table && typeof table === "object" && !table.deletedAt)
    .filter((table: any) => !titleQuery || String(table.displayName ?? table.name ?? table.title ?? "").toLowerCase().includes(titleQuery))
    .filter((table: any) => !purpose || tableHasPurpose(table, purpose))
    .sort((left: any, right: any) => getComparableUpdatedAt(right) - getComparableUpdatedAt(left));
  const hitLimit = !resultLimit.unlimited && filtered.length > limit;
  const tables = filtered.slice(0, limit).map((table: any) => ({
    dbKey: table.dbKey ?? null,
    tableId: table.tableId ?? null,
    displayName: table.displayName ?? table.name ?? table.title ?? "(untitled)",
    spaceId: table.spaceId ?? null,
    tenantId: table.tenantId ?? null,
    columnCount: Array.isArray(table.columns) ? table.columns.length : 0,
    createdAt: table.createdAt ?? null,
    updatedAt: table.updatedAt ?? table.updated_at ?? null,
  }));

  const envelope = {
    success: true,
    userId,
    ...(spaceId ? { space: spaceId } : {}),
    total: tables.length,
    ...(hitLimit ? { limit, truncated: true, nextOffset: limit } : {}),
    tables,
  };
  writeTableOutput(output, {
    mode: outputMode,
    envelope,
    // list raw/items/jsonl historically print the tables array (not { items })
    rawData: tables,
  });
  return 0;
}

async function readJsonResponse(response: Response) {
  const text = await response.text();
  let payload: any;
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    if (!response.ok) throw new Error(text || response.statusText);
    return text;
  }
  const payloadError = extractPayloadError(payload);
  if (!response.ok || payloadError) {
    throw new Error(payloadError ?? response.statusText);
  }
  return payload;
}

async function fetchUserTableRecords(args: {
  authToken: string;
  fetchImpl: CliFetchImpl;
  limit: number;
  serverUrl: string;
  userId: string;
}) {
  const response = await args.fetchImpl(
    `${args.serverUrl}/api/v1/db/query/${encodeURIComponent(args.userId)}?limit=${args.limit}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${args.authToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ type: "table" }),
    }
  );
  const payload = await readJsonResponse(response);
  return Array.isArray(payload?.data?.data)
    ? payload.data.data
    : Array.isArray(payload?.data)
      ? payload.data
      : [];
}

async function fetchSpaceTableRecords(args: {
  authToken: string;
  fetchImpl: CliFetchImpl;
  serverUrl: string;
  spaceId: string;
}) {
  const readRecord = async (dbKey: string) => {
    const response = await args.fetchImpl(
      `${args.serverUrl}/api/v1/db/read/${encodeURIComponent(dbKey)}`,
      { headers: { Authorization: `Bearer ${args.authToken}` } }
    );
    const payload = await readJsonResponse(response);
    return payload?.data ?? payload;
  };
  const space = await readRecord(`space-${args.spaceId}`);
  const tableKeys = [...getSpaceContentKeys(space)].filter((key) => key.startsWith("meta-"));
  const records = await Promise.all(
    tableKeys.map(async (key) => {
      try {
        return await readRecord(key);
      } catch {
        return null;
      }
    })
  );
  return records.filter(Boolean);
}

export async function runTableQueryCommand(args: string[], deps: TableCommandDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const output = deps.output ?? process.stdout;
  const fetchImpl = deps.fetchImpl ?? fetch;
  if (hasFlag(args, "--help") || hasFlag(args, "-h")) {
    output.write(usage());
    return 0;
  }

  const hasSingleRowShortcut = Boolean(readOption(args, "--row") || readOption(args, "--row-id") || readOption(args, "--row-dbkey"));
  const defaultQueryLimit = hasSingleRowShortcut ? 1 : DEFAULT_TABLE_QUERY_LIMIT;

  let outputMode: OutputMode;
  let columns: string[] | undefined;
  let filters: Record<string, unknown> | undefined;
  let resultLimit: ResultLimit;
  let requestedOffset: number;
  try {
    outputMode = parseOutputMode(readOption(args, "--output"));
    const parsedColumns = parseJsonOption<unknown>(args, "--columns");
    if (parsedColumns !== undefined) {
      if (!Array.isArray(parsedColumns) || !parsedColumns.every((c) => typeof c === "string")) {
        throw new Error("--columns must be a JSON array of strings.");
      }
      columns = parsedColumns;
    }
    const parsedFilters = parseJsonOptionAlias<unknown>(args, "--filters", "--filter");
    if (parsedFilters !== undefined && !isRecord(parsedFilters)) {
      throw new Error("--filters must be a JSON object.");
    }
    filters = mergeQueryShortcutFilters(args, parsedFilters as Record<string, unknown> | undefined);
    resultLimit = resolveResultLimit(args, defaultQueryLimit);
    const rawOffset = readOption(args, "--offset");
    if (!rawOffset && hasFlag(args, "--offset")) {
      throw new Error("invalid --offset: expected a non-negative integer");
    }
    requestedOffset = rawOffset ? parseNonNegativeInt("--offset", rawOffset) : 0;
  } catch (error) {
    output.write(`[nolo] table query failed: ${toErrorMessage(error)}\n`);
    return 1;
  }

  const tableArg = parseTableArg(readOption(args, "--table"));
  const authToken = resolveAuthToken(args, env);
  const tenantId = readOption(args, "--tenant-id") || tableArg.tenantId || resolveUserId(args, env, authToken);
  const tableId = tableArg.tableId;
  if (!tenantId || !tableId) {
    output.write(usage());
    return 1;
  }
  if (!authToken) {
    output.write("[nolo] table query failed: AUTH_TOKEN is required.\n");
    return 1;
  }

  const serverUrl = resolveServerUrl(args, env);
  const requestedLimit = resultLimit.unlimited
    ? UNBOUNDED_CLIENT_CAP
    : Math.max(1, resultLimit.limit ?? defaultQueryLimit);
  const sortBy = readOption(args, "--sort-by") || "updatedAt";
  const sortOrderRaw = readOption(args, "--sort-order").trim().toLowerCase();
  if (sortOrderRaw && sortOrderRaw !== "asc" && sortOrderRaw !== "desc") {
    output.write(`[nolo] table query failed: --sort-order must be asc or desc; got ${readOption(args, "--sort-order")}\n`);
    return 1;
  }
  if (!sortOrderRaw && hasFlag(args, "--sort-order")) {
    output.write("[nolo] table query failed: --sort-order must be asc or desc.\n");
    return 1;
  }
  const sortOrder = sortOrderRaw === "asc" ? "asc" : "desc";

  const baseRequestBody: Record<string, unknown> = {
    tenantId,
    tableId,
    filters: filters ?? {},
    columns: resolveQueryColumns(columns, hasFlag(args, "--include-activity")),
    includeBaseFields: !hasFlag(args, "--no-base-fields"),
    sortBy,
    sortOrder,
    includeDeleted: true,
    envelope: "table-sync-v1",
  };

  const paged = await fetchPaginatedTableRows({
    serverUrl,
    baseRequestBody,
    authToken,
    fetchImpl,
    startOffset: requestedOffset,
    maxItems: requestedLimit,
  });
  if (!paged.ok || !paged.firstPayload) {
    output.write(`[nolo] table query failed: ${paged.serverUrl}: ${paged.error ?? "unknown error"}\n`);
    return 1;
  }

  // Client-side cap even if the server over-returns (defense in depth / mock safety).
  const mergedItems = resultLimit.unlimited
    ? paged.items.slice(0, UNBOUNDED_CLIENT_CAP)
    : paged.items.slice(0, requestedLimit);

  // Use authoritative server `total` when present so exact-boundary final pages
  // are not misreported as truncated; otherwise fall back to limit-hit detection.
  const hitLimit =
    !resultLimit.unlimited &&
    (paged.total !== undefined
      ? requestedOffset + mergedItems.length < paged.total
      : mergedItems.length >= requestedLimit && requestedLimit > 0);

  const truncationFields = hitLimit
    ? {
        limit: requestedLimit,
        offset: requestedOffset,
        truncated: true as const,
        nextOffset: requestedOffset + mergedItems.length,
      }
    : {};

  // Strip `deletedItems` before output so tombstones never leak into query output.
  const singleRawData = (() => {
    const raw = getTableQueryRawData(paged.firstPayload);
    if (!raw || typeof raw !== "object") return raw;
    const { deletedItems: _deletedItems, ...rest } = raw as Record<string, unknown>;
    return rest;
  })();
  const rawData =
    singleRawData && typeof singleRawData === "object"
      ? {
          ...singleRawData,
          items: mergedItems,
          ...truncationFields,
        }
      : { items: mergedItems, ...truncationFields };
  const envelope =
    paged.firstPayload && typeof paged.firstPayload === "object"
      ? {
          ...paged.firstPayload,
          rawData,
          ...truncationFields,
        }
      : { rawData, ...truncationFields };

  writeTableOutput(output, {
    envelope,
    rawData,
    mode: outputMode,
  });
  return 0;
}

export async function runTableDeleteRowsCommand(args: string[], deps: TableCommandDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const output = deps.output ?? process.stdout;
  const fetchImpl = deps.fetchImpl ?? fetch;

  if (hasFlag(args, "--help") || hasFlag(args, "-h")) {
    output.write(deleteRowsUsage());
    return 0;
  }

  const tableArg = parseTableArg(readOption(args, "--table"));
  const authToken = resolveAuthToken(args, env);
  const tenantId = readOption(args, "--tenant-id") || tableArg.tenantId || resolveUserId(args, env, authToken);
  const tableId = tableArg.tableId;
  if (!tenantId || !tableId) {
    output.write(deleteRowsUsage());
    return 1;
  }
  if (!authToken) {
    output.write("[nolo] table delete-rows failed: AUTH_TOKEN is required.\n");
    return 1;
  }

  const deletionSources = [
    hasFlag(args, "--row-ids") ? "--row-ids" : undefined,
    hasFlag(args, "--row-dbkeys") ? "--row-dbkeys" : undefined,
    hasFlag(args, "--filters") || hasFlag(args, "--filter") ? "--filters" : undefined,
  ].filter(Boolean) as string[];
  if (deletionSources.length > 1) {
    output.write(`[nolo] table delete-rows failed: only one deletion source allowed; got ${deletionSources.join(", ")}.\n`);
    return 1;
  }

  let deletionSpec: Array<{ dbKey: string; source: string }> | undefined;
  let filtersRaw: Record<string, unknown> | undefined;
  try {
    const rowIds = parseJsonOption<unknown>(args, "--row-ids");
    if (rowIds !== undefined) {
      if (!Array.isArray(rowIds) || rowIds.length === 0 || !rowIds.every((id) => typeof id === "string")) {
        throw new Error("--row-ids must be a non-empty JSON array of strings.");
      }
      deletionSpec = rowIds.map((rowId) => ({
        dbKey: `row-${tenantId}-${tableId}-${rowId}`,
        source: `--row-ids:${rowId}`,
      }));
    } else {
      const rowDbKeys = parseJsonOption<unknown>(args, "--row-dbkeys");
      if (rowDbKeys !== undefined) {
        if (!Array.isArray(rowDbKeys) || rowDbKeys.length === 0 || !rowDbKeys.every((k) => typeof k === "string")) {
          throw new Error("--row-dbkeys must be a non-empty JSON array of strings.");
        }
        deletionSpec = rowDbKeys.map((dbKey) => ({ dbKey, source: "--row-dbkeys" }));
      } else {
        const parsedFilters = parseJsonOptionAlias<unknown>(args, "--filters", "--filter");
        if (parsedFilters !== undefined) {
          if (!isRecord(parsedFilters)) {
            throw new Error("--filters must be a JSON object.");
          }
          filtersRaw = parsedFilters;
        }
      }
    }
  } catch (error) {
    output.write(`[nolo] table delete-rows failed: ${toErrorMessage(error)}\n`);
    return 1;
  }

  const serverUrl = resolveServerUrl(args, env);

  if (!deletionSpec && filtersRaw !== undefined) {
    const paged = await fetchPaginatedTableRows({
      serverUrl,
      baseRequestBody: {
        tenantId,
        tableId,
        filters: filtersRaw,
        includeDeleted: true,
        envelope: "table-sync-v1",
      },
      authToken,
      fetchImpl,
      startOffset: 0,
      maxItems: UNBOUNDED_CLIENT_CAP,
      pageSize: QUERY_ROWS_PAGE_SIZE,
    });
    if (!paged.ok) {
      output.write(`[nolo] table delete-rows failed: query rows failed: ${paged.error ?? "unknown error"}\n`);
      return 1;
    }

    deletionSpec = paged.items
      .filter((item): item is TableQueryRow & { dbKey: string } => typeof item?.dbKey === "string")
      .map((item) => ({ dbKey: item.dbKey, source: "--filters" }));
    if (deletionSpec.length === 0) {
      output.write(`${JSON.stringify({ ok: true, deleted: 0, results: [] })}\n`);
      return 0;
    }
    if (!hasFlag(args, "--yes")) {
      output.write(`${JSON.stringify({ ok: true, dryRun: true, wouldDelete: deletionSpec.length, dbKeys: deletionSpec.map((s) => s.dbKey) })}\n`);
      output.write("Dry-run only. Re-run with --yes to delete these rows.\n");
      return 0;
    }
  }

  if (!deletionSpec || deletionSpec.length === 0) {
    output.write("[nolo] table delete-rows failed: nothing to delete; provide --row-ids, --row-dbkeys, or --filters.\n");
    output.write(deleteRowsUsage());
    return 1;
  }

  const results: Array<{ dbKey: string; ok: boolean; source: string; error?: string }> = [];
  try {
    const response = await fetchImpl(`${serverUrl}/api/table/delete-rows`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({
        tenantId,
        tableId,
        dbKeys: deletionSpec.map((item) => item.dbKey),
      }),
    });
    if (response.ok) {
      const payload = await response.json().catch(() => ({}));
      const responseResults = Array.isArray(payload?.rawData?.results)
        ? payload.rawData.results
        : Array.isArray(payload?.results)
          ? payload.results
          : [];
      if (responseResults.length > 0) {
        const resultByKey = new Map(
          responseResults
            .filter((item: any) => typeof item?.dbKey === "string")
            .map((item: any) => [item.dbKey, item])
        );
        results.push(
          ...deletionSpec.map(({ dbKey, source }) => {
            const result = resultByKey.get(dbKey) as any;
            if (!result) return { dbKey, source, ok: false, error: "missing delete result" };
            return {
              dbKey,
              source,
              ok: result.ok === true,
              ...(result.ok === true ? {} : { error: String(result.error ?? "delete failed") }),
            };
          })
        );
      } else {
        results.push(...deletionSpec.map(({ dbKey, source }) => ({ dbKey, source, ok: true })));
      }
    } else {
      const error = await readTableCommandError(response);
      results.push(...deletionSpec.map(({ dbKey, source }) => ({ dbKey, source, ok: false, error })));
    }
  } catch (error) {
    const message = toErrorMessage(error);
    results.push(...deletionSpec.map(({ dbKey, source }) => ({ dbKey, source, ok: false, error: message })));
  }

  const allOk = results.every((r) => r.ok);
  output.write(`${JSON.stringify({ ok: allOk, deleted: results.filter((r) => r.ok).length, results })}\n`);
  return allOk ? 0 : 1;
}

function parseValuesObject(flag: string, raw: string): Record<string, unknown> {
  const parsed = parseJsonFlag(flag, raw);
  if (!isRecord(parsed)) {
    throw new Error(`${flag} must be a JSON object`);
  }
  return parsed;
}

function parseRowsArray(flag: string, raw: string): Array<Record<string, unknown>> {
  const parsed = parseJsonFlag(flag, raw);
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error(`${flag} must be a non-empty JSON array`);
  }
  if (!parsed.every(isRecord)) {
    throw new Error(`${flag} must be an array of JSON objects`);
  }
  return parsed as Array<Record<string, unknown>>;
}

function parseUpdatesArray(flag: string, raw: string): Array<Record<string, unknown>> {
  const updates = parseRowsArray(flag, raw);
  for (const update of updates) {
    if (typeof update.rowId !== "string" && typeof update.rowDbKey !== "string") {
      throw new Error(`${flag}[*] must include rowId or rowDbKey`);
    }
    if (!isRecord(update.changes)) {
      throw new Error(`${flag}[*].changes must be a JSON object`);
    }
  }
  return updates;
}

function parseNonEmptyStringArray(flag: string, raw: string): string[] {
  const parsed = parseJsonFlag(flag, raw);
  if (
    !Array.isArray(parsed) ||
    parsed.length === 0 ||
    !parsed.every((value) => typeof value === "string" && value.trim().length > 0)
  ) {
    throw new Error(`${flag} must be a non-empty JSON array of strings.`);
  }
  return [...new Set(parsed.map((value) => value.trim()))];
}

function resolveRowTarget(raw: string | undefined): { rowId?: string; rowDbKey?: string } {
  if (!raw) return {};
  const trimmed = raw.trim();
  if (trimmed.startsWith("row-")) return { rowDbKey: trimmed };
  return { rowId: trimmed };
}

type TableContext = {
  authToken: string;
  tenantId: string;
  tableId: string;
  serverUrl: string;
  tableArg: { tenantId?: string; tableId?: string };
};

function resolveTableContext(args: string[], env: EnvLike, output: OutputLike):
  | ({ ok: true } & TableContext)
  | { ok: false } {
  const tableArg = parseTableArg(readOption(args, "--table"));
  const authToken = resolveAuthToken(args, env);
  const tenantId = readOption(args, "--tenant-id") || tableArg.tenantId || resolveUserId(args, env, authToken);
  const tableId = tableArg.tableId;
  if (!tenantId || !tableId) {
    output.write("Usage:\n  nolo table <action> --table <tableId|metaKey> [action-specific flags]\n\n");
    return { ok: false };
  }
  if (!authToken) {
    output.write("[nolo] table failed: AUTH_TOKEN is required.\n");
    return { ok: false };
  }
  return { ok: true, authToken, tenantId, tableId, serverUrl: resolveServerUrl(args, env), tableArg };
}

async function postTableJson(
  deps: TableCommandDeps,
  ctx: { authToken: string; serverUrl: string },
  path: string,
  body: Record<string, unknown>
): Promise<{ ok: true; payload: unknown } | { ok: false; message: string }> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl(`${ctx.serverUrl}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ctx.authToken}`,
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      return { ok: false, message: await readTableCommandError(response) };
    }
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    const payloadError = extractPayloadError(payload);
    if (payloadError) {
      return { ok: false, message: payloadError };
    }
    return { ok: true, payload };
  } catch (error) {
    return { ok: false, message: toErrorMessage(error) };
  }
}

const TABLE_ADD_COLUMN_USAGE = "Usage:\n  nolo table add-column --table <tableId|metaKey> --name <columnName> [--label <label>] [--type <text|number|boolean|date|datetime|select|multi_select>] [--options <json-array>]\n\n";
const TABLE_ADD_ROW_USAGE = "Usage:\n  nolo table add-row --table <tableId|metaKey> --values <json-object>\n\n";
const TABLE_ADD_ROWS_USAGE = "Usage:\n  nolo table add-rows --table <tableId|metaKey> --rows <non-empty-json-array>\n\n";
const TABLE_UPDATE_ROW_USAGE = "Usage:\n  nolo table update-row --table <tableId|metaKey> --row <rowId|rowDbKey> --changes <json-object>\n\n";
const TABLE_UPDATE_ROWS_USAGE = "Usage:\n  nolo table update-rows --table <tableId|metaKey> --updates <non-empty-json-array>\n\n";
const TABLE_DELETE_ROW_USAGE = "Usage:\n  nolo table delete-row --table <tableId|metaKey> --row <rowId|rowDbKey>\n\n";
const TABLE_PURGE_ROWS_USAGE = "Usage:\n  nolo table purge-rows --table <exact-meta-dbKey> --row-dbkeys <non-empty-json-array> [--yes] [--json]\n\n";
const TABLE_REMOVE_ROW_FIELDS_USAGE = "Usage:\n  nolo table remove-row-fields --table <exact-meta-dbKey> --row-dbkeys <non-empty-json-array> --fields <non-empty-json-array> [--yes] [--json]\n\n";

function readAffectedCount(payload: unknown): number {
  if (!isRecord(payload)) return 0;
  const direct = asOptionalFiniteNumber(payload.affectedCount);
  if (direct !== undefined) return direct;
  if (isRecord(payload.rawData)) {
    return asOptionalFiniteNumber(payload.rawData.affectedCount) ?? 0;
  }
  return 0;
}

async function runExactTableMaintenanceCommand(input: {
  args: string[];
  deps: TableCommandDeps;
  action: "purge-rows" | "remove-row-fields";
  path: "/api/table/purge-rows" | "/api/table/remove-row-fields";
  usage: string;
  requireFields: boolean;
}): Promise<number> {
  const env = input.deps.env ?? process.env;
  const output = input.deps.output ?? process.stdout;
  if (hasFlag(input.args, "--help") || hasFlag(input.args, "-h")) {
    output.write(input.usage);
    return 0;
  }

  const outputOpt = readOption(input.args, "--output").trim();
  const wantJson = hasFlag(input.args, "--json") || outputOpt === "json";
  const fail = (message: string, includeUsage = false): number => {
    if (wantJson) {
      output.write(`${JSON.stringify({ ok: false, error: message })}\n`);
    } else {
      output.write(`[nolo] table ${input.action} failed: ${message}\n${includeUsage ? input.usage : ""}`);
    }
    return 1;
  };

  if (outputOpt && outputOpt !== "json" && outputOpt !== "text") {
    return fail(`--output must be json or text; got ${outputOpt}`, true);
  }
  const tableDbKey = readOption(input.args, "--table").trim();
  const parsedMaintTable = parseTableArg(tableDbKey);
  if (!tableDbKey || !tableDbKey.startsWith("meta-") || !parsedMaintTable.tenantId || !parsedMaintTable.tableId) {
    return fail('--table must be an exact table dbKey beginning with "meta-".', true);
  }
  const authToken = resolveAuthToken(input.args, env);
  if (!authToken) {
    return fail("AUTH_TOKEN is required.");
  }

  const rowDbKeysRaw = readOption(input.args, "--row-dbkeys");
  if (!rowDbKeysRaw) {
    return fail("--row-dbkeys is required.", true);
  }

  let rowDbKeys: string[];
  let fields: string[] | undefined;
  try {
    rowDbKeys = parseNonEmptyStringArray("--row-dbkeys", rowDbKeysRaw);
    if (!rowDbKeys.every((dbKey) => dbKey.startsWith("row-"))) {
      throw new Error(
        '--row-dbkeys must contain exact row dbKeys beginning with "row-".'
      );
    }
    if (input.requireFields) {
      const fieldsRaw = readOption(input.args, "--fields");
      if (!fieldsRaw) {
        return fail("--fields is required.", true);
      }
      fields = parseNonEmptyStringArray("--fields", fieldsRaw);
    }
  } catch (error) {
    return fail(toErrorMessage(error), true);
  }

  const execute = hasFlag(input.args, "--yes");
  const body: Record<string, unknown> = {
    tableDbKey,
    rowDbKeys,
    ...(fields ? { fields } : {}),
    dryRun: !execute,
    ...(execute ? { confirmTableDbKey: tableDbKey } : {}),
  };
  const result = await postTableJson(
    input.deps,
    { authToken, serverUrl: resolveServerUrl(input.args, env) },
    input.path,
    body
  );
  if (!result.ok) {
    return fail(result.message);
  }

  if (wantJson) {
    output.write(`${JSON.stringify(result.payload)}\n`);
    return 0;
  }
  const status = execute ? "EXECUTED" : "DRY RUN";
  output.write(`[nolo] table ${input.action} ${status}: affectedCount=${readAffectedCount(result.payload)}\n`);
  return 0;
}

export async function runTablePurgeRowsCommand(args: string[], deps: TableCommandDeps = {}): Promise<number> {
  return runExactTableMaintenanceCommand({
    args,
    deps,
    action: "purge-rows",
    path: "/api/table/purge-rows",
    usage: TABLE_PURGE_ROWS_USAGE,
    requireFields: false,
  });
}

export async function runTableRemoveRowFieldsCommand(args: string[], deps: TableCommandDeps = {}): Promise<number> {
  return runExactTableMaintenanceCommand({
    args,
    deps,
    action: "remove-row-fields",
    path: "/api/table/remove-row-fields",
    usage: TABLE_REMOVE_ROW_FIELDS_USAGE,
    requireFields: true,
  });
}

async function runTableMutationCommand(input: {
  args: string[];
  deps: TableCommandDeps;
  action: string;
  path: string;
  usage: string;
  buildBody: (ctx: TableContext) => Record<string, unknown>;
}): Promise<number> {
  const env = input.deps.env ?? process.env;
  const output = input.deps.output ?? process.stdout;
  if (hasFlag(input.args, "--help") || hasFlag(input.args, "-h")) {
    output.write(input.usage);
    return 0;
  }
  const ctx = resolveTableContext(input.args, env, output);
  if (!ctx.ok) {
    output.write(input.usage);
    return 1;
  }
  let body: Record<string, unknown>;
  try {
    body = input.buildBody(ctx);
  } catch (error) {
    output.write(`[nolo] table ${input.action} failed: ${toErrorMessage(error)}\n${input.usage}`);
    return 1;
  }
  const result = await postTableJson(input.deps, ctx, input.path, body);
  if (!result.ok) {
    output.write(`[nolo] table ${input.action} failed: ${result.message}\n`);
    return 1;
  }
  output.write(`${JSON.stringify({ ok: true, action: input.action, result: result.payload })}\n`);
  return 0;
}

export async function runTableAddColumnCommand(args: string[], deps: TableCommandDeps = {}): Promise<number> {
  return runTableMutationCommand({
    args,
    deps,
    action: "add-column",
    path: "/api/table/add-column",
    usage: TABLE_ADD_COLUMN_USAGE,
    buildBody: (ctx) => {
      const name = readOption(args, "--name").trim();
      if (!name) throw new Error("--name is required.");
      const body: Record<string, unknown> = { tenantId: ctx.tenantId, tableId: ctx.tableId, name };
      const label = readOption(args, "--label").trim();
      if (label) body.label = label;
      const type = readOption(args, "--type").trim();
      if (type) body.type = type;
      const optionsRaw = readOption(args, "--options");
      if (optionsRaw) {
        const optionsParsed = parseJsonFlag("--options", optionsRaw);
        if (!Array.isArray(optionsParsed)) throw new Error("--options must be a JSON array.");
        body.options = optionsParsed;
      }
      return body;
    },
  });
}

export async function runTableAddRowCommand(args: string[], deps: TableCommandDeps = {}): Promise<number> {
  return runTableMutationCommand({
    args,
    deps,
    action: "add-row",
    path: "/api/table/add-row",
    usage: TABLE_ADD_ROW_USAGE,
    buildBody: (ctx) => {
      const valuesRaw = readOption(args, "--values");
      if (!valuesRaw) throw new Error("--values is required.");
      return { tenantId: ctx.tenantId, tableId: ctx.tableId, values: parseValuesObject("--values", valuesRaw) };
    },
  });
}

export async function runTableAddRowsCommand(args: string[], deps: TableCommandDeps = {}): Promise<number> {
  return runTableMutationCommand({
    args,
    deps,
    action: "add-rows",
    path: "/api/table/add-rows",
    usage: TABLE_ADD_ROWS_USAGE,
    buildBody: (ctx) => {
      const rowsRaw = readOption(args, "--rows");
      if (!rowsRaw) throw new Error("--rows is required.");
      return { tenantId: ctx.tenantId, tableId: ctx.tableId, rows: parseRowsArray("--rows", rowsRaw) };
    },
  });
}

export async function runTableUpdateRowCommand(args: string[], deps: TableCommandDeps = {}): Promise<number> {
  return runTableMutationCommand({
    args,
    deps,
    action: "update-row",
    path: "/api/table/update-row",
    usage: TABLE_UPDATE_ROW_USAGE,
    buildBody: (ctx) => {
      const target = resolveRowTarget(readOption(args, "--row"));
      if (!target.rowId && !target.rowDbKey) throw new Error("--row is required (rowId or row dbKey).");
      const changesRaw = readOption(args, "--changes");
      if (!changesRaw) throw new Error("--changes is required.");
      return { tenantId: ctx.tenantId, tableId: ctx.tableId, ...target, changes: parseValuesObject("--changes", changesRaw) };
    },
  });
}

export async function runTableUpdateRowsCommand(args: string[], deps: TableCommandDeps = {}): Promise<number> {
  return runTableMutationCommand({
    args,
    deps,
    action: "update-rows",
    path: "/api/table/update-rows",
    usage: TABLE_UPDATE_ROWS_USAGE,
    buildBody: (ctx) => {
      const updatesRaw = readOption(args, "--updates");
      if (!updatesRaw) throw new Error("--updates is required.");
      return { tenantId: ctx.tenantId, tableId: ctx.tableId, updates: parseUpdatesArray("--updates", updatesRaw) };
    },
  });
}

export async function runTableDeleteRowCommand(args: string[], deps: TableCommandDeps = {}): Promise<number> {
  return runTableMutationCommand({
    args,
    deps,
    action: "delete-row",
    path: "/api/table/delete-row",
    usage: TABLE_DELETE_ROW_USAGE,
    buildBody: (ctx) => {
      const target = resolveRowTarget(readOption(args, "--row"));
      if (!target.rowId && !target.rowDbKey) throw new Error("--row is required (rowId or row dbKey).");
      return { tenantId: ctx.tenantId, tableId: ctx.tableId, ...target };
    },
  });
}
