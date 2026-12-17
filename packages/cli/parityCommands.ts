import { readFileSync } from "node:fs";
import * as v from "valibot";
import {
  CliApiError,
  cliApiRequest,
  formatFields,
  hasFlag,
  hasHelpArg,
  outputResult,
  printCliError,
  resolveCliContext,
  type AppCommandDeps,
} from "./appCommandShared";
import { buildCliClientVersionHeaders } from "./cliApiClient";
import { parseCliInput } from "./cliParseArgs";
const nonEmpty = v.pipe(v.string(), v.trim(), v.minLength(1));
const positiveInt = (max?: number) =>
  max !== undefined
    ? v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(max))
    : v.pipe(v.number(), v.integer(), v.minValue(1));

export type ParityCommandDeps = AppCommandDeps & {
  fetchImpl?: typeof fetch;
  output?: { write(chunk: string): unknown };
};

// ─── Table parity: create / schema / upsert-rows ───

export async function runTableCreateCommand(args: string[], deps: ParityCommandDeps): Promise<number> {
  if (hasHelpArg(args)) {
    process.stdout.write(
      "Usage: nolo table create --title <title> --space <spaceId> --columns <json-array> [--description <d>] [--purpose <p>] [--tags <csv>] [--indexes <json>] [--json]\n",
    );
    return 0;
  }
  try {
    const body = parseCliInput(
      args,
      v.object({
        title: nonEmpty,
        spaceId: nonEmpty,
        columns: v.pipe(v.array(v.record(v.string(), v.unknown())), v.minLength(1)),
        description: v.optional(nonEmpty),
        purpose: v.optional(nonEmpty),
        tags: v.optional(v.array(nonEmpty)),
        indexes: v.optional(v.array(v.record(v.string(), v.unknown()))),
      }),
      {
        title: { flag: "--title", type: "string" },
        spaceId: { flag: "--space", type: "string" },
        columns: { flag: "--columns", type: "json" },
        description: { flag: "--description", type: "string" },
        purpose: { flag: "--purpose", type: "string" },
        tags: { flag: "--tags", type: "csv" },
        indexes: { flag: "--indexes", type: "json" },
      },
    );
    const { serverUrl, authToken } = resolveCliContext(args, deps.env);
    const data = await cliApiRequest({
      serverUrl,
      authToken,
      path: "/api/table/create",
      method: "POST",
      body: { ...body, attachToSpace: true },
      fetchImpl: deps.fetchImpl,
    });
    const meta = (data.rawData as Record<string, unknown>) ?? data;
    outputResult(data, hasFlag(args, "--json"), () => {
      process.stdout.write(
        `${formatFields([
          ["tableId", meta.tableId],
          ["title", meta.displayName ?? body.title],
          ["spaceId", data.attachedToSpace ?? body.spaceId],
        ])}\n`,
      );
    });
    return 0;
  } catch (err) {
    printCliError(err);
    return 1;
  }
}

export async function runTableSchemaCommand(args: string[], deps: ParityCommandDeps): Promise<number> {
  if (hasHelpArg(args)) {
    process.stdout.write("Usage: nolo table schema --table <tableId|metaKey> [--json]\n");
    return 0;
  }
  try {
    const { tableId } = parseCliInput(args, v.object({ tableId: nonEmpty }), { tableId: { flag: "--table", type: "string" } });
    const { serverUrl, authToken } = resolveCliContext(args, deps.env);
    const data = await cliApiRequest({
      serverUrl,
      authToken,
      path: "/api/table/query-rows",
      method: "POST",
      body: { envelope: "table-read-v1", tableRef: tableId, schemaOnly: true },
      fetchImpl: deps.fetchImpl,
    });
    const rawData = (data.rawData as Record<string, unknown>) ?? data;
    const meta = (rawData.tableMeta as Record<string, unknown>) ?? rawData;
    outputResult(rawData, hasFlag(args, "--json"), () => {
      const cols = Array.isArray(meta.columns) ? (meta.columns as any[]) : [];
      process.stdout.write(`Table ${String(meta.displayName ?? tableId)} (${String(meta.tableId ?? tableId)}) — ${cols.length} columns:\n`);
      for (const c of cols) {
        process.stdout.write(`  - ${c.name} (${c.type ?? "text"}${c.required ? ", required" : ""})\n`);
      }
    });
    return 0;
  } catch (err) {
    printCliError(err);
    return 1;
  }
}

export async function runTableUpsertRowsCommand(args: string[], deps: ParityCommandDeps): Promise<number> {
  const out = deps.output ?? process.stdout;
  if (hasHelpArg(args)) {
    out.write(
      "Usage: nolo table upsert-rows --table <tableId> --unique-by <col1,col2> --rows <json-array> [--no-update-existing] [--json]\n",
    );
    return 0;
  }
  try {
    const { noUpdateExisting, ...rest } = parseCliInput(
      args,
      v.object({
        tableId: nonEmpty,
        uniqueBy: v.pipe(
          v.array(nonEmpty),
          v.minLength(1),
          v.maxLength(8),
          v.check((cols) => new Set(cols).size === cols.length, "uniqueBy columns must be distinct"),
        ),
        rows: v.pipe(v.array(v.record(v.string(), v.unknown())), v.minLength(1), v.maxLength(100)),
        noUpdateExisting: v.optional(v.boolean()),
      }),
      {
        tableId: { flag: "--table", type: "string" },
        uniqueBy: { flag: "--unique-by", type: "csv" },
        rows: { flag: "--rows", type: "json" },
        noUpdateExisting: { flag: "--no-update-existing", type: "boolean" },
      },
    );
    const { serverUrl, authToken, userId } = resolveCliContext(args, deps.env);
    const data = await cliApiRequest({
      serverUrl,
      authToken,
      path: "/api/table/upsert-rows",
      method: "POST",
      body: { ...rest, tenantId: userId, updateExisting: !noUpdateExisting },
      fetchImpl: deps.fetchImpl,
    });
    outputResult(
      data,
      hasFlag(args, "--json"),
      () => {
        out.write(`Upserted ${rest.rows.length} row(s) into table ${rest.tableId}\n`);
      },
      out,
    );
    return 0;
  } catch (err) {
    printCliError(err);
    return 1;
  }
}

// ─── Memory parity: query / export / import ───

export async function runMemoryQueryCommand(args: string[], deps: ParityCommandDeps): Promise<number> {
  const out = deps.output ?? process.stdout;
  if (hasHelpArg(args)) {
    out.write("Usage: nolo memory query --query <text> [--agent <agentKey>] [--space <spaceId>] [--source archive] [--limit <n>] [--cursor <c>] [--json]\n");
    return 0;
  }
  try {
    const parsed = parseCliInput(
      args,
      v.object({
        query: nonEmpty,
        agentKey: v.optional(nonEmpty),
        spaceId: v.optional(nonEmpty),
        source: v.optional(v.picklist(["archive"])),
        limit: v.optional(positiveInt(100)),
        cursor: v.optional(nonEmpty),
      }),
      {
        query: { flag: "--query", type: "string", positionalFallback: true },
        agentKey: { flag: "--agent", type: "string" },
        spaceId: { flag: "--space", type: "string" },
        source: { flag: "--source", type: "string" },
        limit: { flag: "--limit", type: "number" },
        cursor: { flag: "--cursor", type: "string" },
      },
    );
    if (parsed.source !== "archive" && (parsed.limit !== undefined || parsed.cursor !== undefined)) {
      throw new Error("--limit and --cursor require --source archive");
    }
    const body: Record<string, unknown> = {
      agentKey: parsed.agentKey ?? "cli-memory-query",
      userInput: parsed.query,
      ...(parsed.spaceId ? { spaceId: parsed.spaceId } : {}),
      ...(parsed.source ? { source: parsed.source } : {}),
      ...(parsed.source === "archive" && parsed.limit !== undefined ? { limit: parsed.limit } : {}),
      ...(parsed.source === "archive" && parsed.cursor ? { cursor: parsed.cursor } : {}),
    };
    const { serverUrl, authToken } = resolveCliContext(args, deps.env);
    const fetchFn = deps.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await fetchFn(`${serverUrl.replace(/\/+$/, "")}/api/memory/query`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
          ...buildCliClientVersionHeaders(),
        },
        body: JSON.stringify(body),
      });
    } catch (error) {
      throw new CliApiError(`Request failed: ${(error as Error).message}`, "NETWORK_ERROR", 0);
    }
    let data: Record<string, unknown>;
    try {
      const parsedJson = await response.json();
      if (!parsedJson || typeof parsedJson !== "object" || Array.isArray(parsedJson)) {
        throw new Error("non-object JSON");
      }
      data = parsedJson as Record<string, unknown>;
    } catch {
      throw new CliApiError(`Invalid non-JSON response (HTTP ${response.status})`, "INVALID_RESPONSE", response.status);
    }
    if (!response.ok || data.error) {
      const errObj = typeof data.error === "object" && data.error !== null ? (data.error as Record<string, unknown>) : {};
      throw new CliApiError(
        (errObj.message as string) || (typeof data.error === "string" ? data.error : "") || `HTTP ${response.status}`,
        (errObj.code as string) || `HTTP_${response.status}`,
        response.status,
      );
    }
    outputResult(
      data,
      hasFlag(args, "--json"),
      () => {
        const items = Array.isArray(data.selectedItems)
          ? (data.selectedItems as any[])
          : Array.isArray(data.items)
            ? (data.items as any[])
            : [];
        if (items.length === 0) {
          out.write("No matching memories.\n");
          return;
        }
        for (const m of items) out.write(`- [${m.id ?? "-"}] ${m.content ?? ""}\n`);
      },
      out,
    );
    return 0;
  } catch (err) {
    printCliError(err);
    return 1;
  }
}

export async function runMemoryExportCommand(args: string[], deps: ParityCommandDeps): Promise<number> {
  if (hasHelpArg(args)) {
    process.stdout.write(
      "Usage: nolo memory export [--category fact|preference|decision|goal|work-context] [--topic <t>] [--status current|historical|all] [--since <iso>] [--until <iso>] [--limit <n>] [--cursor <c>] [--json]\n",
    );
    return 0;
  }
  try {
    const body = parseCliInput(
      args,
      v.object({
        category: v.optional(v.picklist(["fact", "preference", "decision", "goal", "work-context"])),
        topic: v.optional(nonEmpty),
        status: v.optional(v.picklist(["current", "historical", "all"])),
        since: v.optional(nonEmpty),
        until: v.optional(nonEmpty),
        cursor: v.optional(nonEmpty),
        limit: v.optional(positiveInt(200)),
      }),
      {
        category: { flag: "--category", type: "string" },
        topic: { flag: "--topic", type: "string" },
        status: { flag: "--status", type: "string" },
        since: { flag: "--since", type: "string" },
        until: { flag: "--until", type: "string" },
        cursor: { flag: "--cursor", type: "string" },
        limit: { flag: "--limit", type: "number" },
      },
    );
    const { serverUrl, authToken } = resolveCliContext(args, deps.env);
    const data = await cliApiRequest({ serverUrl, authToken, path: "/api/memory/export", method: "POST", body, fetchImpl: deps.fetchImpl });
    const { ok: _ok, ...exchange } = data;
    outputResult(exchange, true, () => {}, deps.output ?? process.stdout);
    return 0;
  } catch (err) {
    printCliError(err);
    return 1;
  }
}

export async function runMemoryImportCommand(args: string[], deps: ParityCommandDeps): Promise<number> {
  if (hasHelpArg(args)) {
    process.stdout.write("Usage: nolo memory import (--file <path> | --items <json>) [--apply --preview-digest <sha256>] [--json]\n");
    return 0;
  }
  try {
    const { file, items, apply, previewDigest } = parseCliInput(
      args,
      v.object({
        file: v.optional(nonEmpty),
        items: v.optional(nonEmpty),
        apply: v.optional(v.boolean()),
        previewDigest: v.optional(nonEmpty),
      }),
      {
        file: { flag: "--file", type: "string" },
        items: { flag: "--items", type: "string" },
        apply: { flag: "--apply", type: "boolean" },
        previewDigest: { flag: "--preview-digest", type: "string" },
      },
    );
    if (file && items) throw new Error("Provide either --file <path> or --items <json>, not both");
    const itemsJson = file ? readFileSync(file, "utf8") : items;
    if (!itemsJson) throw new Error("Provide --file <path> or --items <json>");
    try {
      JSON.parse(itemsJson);
    } catch {
      throw new Error("Invalid JSON in memory import payload");
    }
    if (apply && !previewDigest) throw new Error("--apply requires --preview-digest <sha256> from preview");
    const { serverUrl, authToken } = resolveCliContext(args, deps.env);
    const out = deps.output ?? process.stdout;
    const data = await cliApiRequest({
      serverUrl,
      authToken,
      path: "/api/memory/import",
      method: "POST",
      body: { itemsJson, mode: apply ? "apply" : "preview", ...(previewDigest ? { previewDigest } : {}) },
      fetchImpl: deps.fetchImpl,
    });
    outputResult(
      data,
      hasFlag(args, "--json"),
      () => {
        if (data.mode === "apply") {
          out.write(
            `Applied memory import (batch=${String(data.importBatchId ?? "-")}): saved=${String(data.saved ?? 0)}, duplicates=${String(data.duplicates ?? 0)}, reviewRequired=${String(data.skippedReviewRequired ?? 0)}\n`,
          );
        } else {
          out.write(
            `Memory import preview: previewDigest=${String(data.previewDigest ?? "-")}\nRe-run with --apply --preview-digest ${String(data.previewDigest ?? "")} to commit.\n`,
          );
        }
      },
      out,
    );
    return 0;
  } catch (err) {
    printCliError(err);
    return 1;
  }
}

// ─── Space parity: list / search ───

export type SpaceListCommandDeps = ParityCommandDeps;

async function fetchUserSpaceMembershipsRpc(args: {
  serverUrl: string;
  authToken: string;
  userId: string;
  fetchImpl?: typeof fetch;
}): Promise<Array<Record<string, unknown>>> {
  const baseUrl = args.serverUrl.replace(/\/+$/, "");
  const fetchFn = args.fetchImpl ?? fetch;
  const scanPrefix = `usr:${args.userId}:sp:`;
  const scanUrl = `${baseUrl}/api/v1/db/scan?prefix=${encodeURIComponent(scanPrefix)}&limit=500`;

  let scanResponse: Response;
  try {
    scanResponse = await fetchFn(scanUrl, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${args.authToken}`,
      },
    });
  } catch (error) {
    throw new CliApiError(`Request failed: ${(error as Error).message}`, "NETWORK_ERROR", 0);
  }

  if (scanResponse.ok) {
    let scanPayload: unknown;
    try {
      scanPayload = await scanResponse.json();
    } catch {
      throw new CliApiError(
        `Invalid non-JSON response (HTTP ${scanResponse.status})`,
        "INVALID_RESPONSE",
        scanResponse.status,
      );
    }
    const scanRecord =
      scanPayload && typeof scanPayload === "object" && !Array.isArray(scanPayload)
        ? (scanPayload as Record<string, unknown>)
        : null;
    if (scanRecord && Array.isArray(scanRecord.entries)) {
      const results: Array<Record<string, unknown>> = [];
      for (const entry of scanRecord.entries as Array<Record<string, unknown>>) {
        if (!entry || entry.tombstone === true) continue;
        const val = entry.value;
        if (!val || typeof val !== "object" || Array.isArray(val)) continue;
        const rec = val as Record<string, unknown>;
        if (rec.isDeleted === true || typeof rec.deletedAt === "number") continue;
        results.push(rec);
      }
      return results;
    }
    throw new CliApiError(
      "Unexpected response format from /api/v1/db/scan",
      "INVALID_RESPONSE",
      scanResponse.status,
    );
  } else if (scanResponse.status !== 404) {
    let errPayload: unknown = null;
    try {
      errPayload = await scanResponse.json();
    } catch {
      errPayload = null;
    }
    const record =
      errPayload && typeof errPayload === "object" && !Array.isArray(errPayload)
        ? (errPayload as Record<string, unknown>)
        : null;
    const errorObj =
      record && typeof record.error === "object" && record.error !== null
        ? (record.error as Record<string, unknown>)
        : {};
    const message =
      (typeof errorObj.message === "string" ? errorObj.message : "") ||
      (typeof record?.error === "string" ? record.error : "") ||
      (typeof record?.message === "string" ? record.message : "") ||
      `Request failed (HTTP ${scanResponse.status})`;
    const code =
      (typeof errorObj.code === "string" ? errorObj.code : "") ||
      (typeof record?.code === "string" ? record.code : "") ||
      `HTTP_${scanResponse.status}`;
    throw new CliApiError(message, code, scanResponse.status);
  }

  // Explicit 404-only fallback for older servers without /api/v1/db/scan
  const url = `${baseUrl}/rpc/getUserSpaceMemberships`;
  let response: Response;
  try {
    response = await fetchFn(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${args.authToken}`,
      },
      body: JSON.stringify({ userId: args.userId }),
    });
  } catch (error) {
    throw new CliApiError(`Request failed: ${(error as Error).message}`, "NETWORK_ERROR", 0);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new CliApiError(
      `Invalid non-JSON response (HTTP ${response.status})`,
      "INVALID_RESPONSE",
      response.status,
    );
  }

  const record =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : null;

  if (!response.ok || record?.ok === false || record?.success === false || record?.error) {
    const errorObj =
      record && typeof record.error === "object" && record.error !== null
        ? (record.error as Record<string, unknown>)
        : {};
    const message =
      (errorObj.message as string) ||
      (typeof record?.error === "string" ? record.error : "") ||
      (typeof record?.message === "string" ? record.message : "") ||
      `Request failed (HTTP ${response.status})`;
    const code = (errorObj.code as string) || `HTTP_${response.status}`;
    throw new CliApiError(message, code, response.status);
  }

  if (Array.isArray(payload)) {
    return payload as Array<Record<string, unknown>>;
  }
  if (record) {
    if (Array.isArray(record.data)) return record.data as Array<Record<string, unknown>>;
    if (Array.isArray(record.memberships)) return record.memberships as Array<Record<string, unknown>>;
    if (Array.isArray(record.spaces)) return record.spaces as Array<Record<string, unknown>>;
  }

  throw new CliApiError(
    "Unexpected response format from /rpc/getUserSpaceMemberships",
    "INVALID_RESPONSE",
    response.status,
  );
}

export async function runSpaceListCommand(
  args: string[],
  deps: SpaceListCommandDeps,
): Promise<number> {
  const out = deps.output ?? process.stdout;
  if (hasHelpArg(args)) {
    out.write("Usage: nolo space list [--limit <n>] [--json]\n");
    return 0;
  }
  try {
    const { limit } = parseCliInput(args, v.object({ limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))) }), {
      limit: { flag: "--limit", type: "number" },
    });
    const { serverUrl, authToken, userId } = resolveCliContext(args, deps.env);
    const raw = await fetchUserSpaceMembershipsRpc({
      serverUrl,
      authToken,
      userId,
      fetchImpl: deps.fetchImpl,
    });
    const activeSpaces = raw.filter((s) => s && !s.deletedAt);
    const maxItems = Math.max(0, Math.floor(limit ?? 100));
    const spaces = activeSpaces.slice(0, maxItems);
    outputResult(
      { spaces, count: spaces.length, total: activeSpaces.length },
      hasFlag(args, "--json"),
      () => {
        if (spaces.length === 0) {
          out.write("No spaces found.\n");
          return;
        }
        for (const s of spaces) {
          const id = String(s.spaceId ?? s.id ?? s.dbKey ?? "-");
          const name = String(s.spaceName ?? s.name ?? s.title ?? "Untitled");
          const role = typeof s.role === "string" && s.role ? ` (${s.role})` : "";
          out.write(`- ${id}  ${name}${role}\n`);
        }
      },
      out,
    );
    return 0;
  } catch (err) {
    printCliError(err);
    return 1;
  }
}

export async function runSpaceSearchCommand(args: string[], deps: ParityCommandDeps): Promise<number> {
  if (hasHelpArg(args)) {
    process.stdout.write("Usage: nolo space search --query <q> [--space <spaceId>] [--limit <n>] [--json]\n");
    return 0;
  }
  try {
    const body = parseCliInput(
      args,
      v.object({ query: nonEmpty, spaceId: v.optional(nonEmpty), limit: v.optional(positiveInt(50)) }),
      {
        query: { flag: "--query", type: "string", positionalFallback: true },
        spaceId: { flag: "--space", type: "string" },
        limit: { flag: "--limit", type: "number" },
      },
    );
    const { serverUrl, authToken } = resolveCliContext(args, deps.env);
    const out = deps.output ?? process.stdout;
    const data = await cliApiRequest({
      serverUrl,
      authToken,
      path: "/api/spaces/search",
      method: "POST",
      body,
      fetchImpl: deps.fetchImpl,
    });
    outputResult(
      data,
      hasFlag(args, "--json"),
      () => {
        const results = Array.isArray(data.results) ? (data.results as any[]) : [];
        if (results.length === 0) {
          out.write("No results found.\n");
          return;
        }
        for (const r of results) out.write(`- [${r.id}] ${r.title} (${r.url})\n`);
      },
      out,
    );
    return 0;
  } catch (err) {
    printCliError(err);
    return 1;
  }
}

// ─── Remote Agent Run parity: run-status / run-append (via /api/agent/runs/control) ───

export async function runAgentRemoteRunStatusCommand(args: string[], deps: ParityCommandDeps): Promise<number> {
  if (hasHelpArg(args)) {
    process.stdout.write("Usage: nolo agent run-status --run <runId> [--dialog-key <k>] [--json]\n");
    return 0;
  }
  try {
    const { runId, dialogKey } = parseCliInput(
      args,
      v.object({ runId: nonEmpty, dialogKey: v.optional(nonEmpty) }),
      { runId: { flag: "--run", type: "string" }, dialogKey: { flag: "--dialog-key", type: "string" } },
    );
    const { serverUrl, authToken } = resolveCliContext(args, deps.env);
    const data = await cliApiRequest({
      serverUrl,
      authToken,
      path: "/api/agent/runs/control",
      method: "POST",
      body: { action: "status", runId, ...(dialogKey ? { dialogKey } : {}) },
      fetchImpl: deps.fetchImpl,
    });
    outputResult(data, hasFlag(args, "--json"), () => {
      const run = (data.run as Record<string, unknown>) ?? data;
      process.stdout.write(
        `${formatFields([
          ["runId", runId],
          ["status", run.status ?? data.status],
          ["dialogKey", run.dialogKey ?? data.dialogKey],
          ["agentKey", run.agentKey ?? data.agentKey],
        ])}\n`,
      );
    });
    return 0;
  } catch (err) {
    printCliError(err);
    return 1;
  }
}

export async function runAgentRemoteRunAppendCommand(args: string[], deps: ParityCommandDeps): Promise<number> {
  if (hasHelpArg(args)) {
    process.stdout.write("Usage: nolo agent run-append --run <runId> --input <text> [--command-id <id>] [--dialog-key <k>] [--json]\n");
    return 0;
  }
  try {
    const { runId, input, commandId, dialogKey: explicitDialogKey } = parseCliInput(
      args,
      v.object({
        runId: nonEmpty,
        input: nonEmpty,
        commandId: v.optional(nonEmpty),
        dialogKey: v.optional(nonEmpty),
      }),
      {
        runId: { flag: "--run", type: "string" },
        input: { flag: "--input", type: "string" },
        commandId: { flag: "--command-id", type: "string" },
        dialogKey: { flag: "--dialog-key", type: "string" },
      },
    );
    const { serverUrl, authToken } = resolveCliContext(args, deps.env);
    let dialogKey = explicitDialogKey;
    if (!dialogKey) {
      const statusData = await cliApiRequest({
        serverUrl,
        authToken,
        path: "/api/agent/runs/control",
        method: "POST",
        body: { action: "status", runId },
        fetchImpl: deps.fetchImpl,
      });
      const run = (statusData.run as Record<string, unknown>) ?? statusData;
      dialogKey = typeof run.dialogKey === "string" ? run.dialogKey : typeof statusData.dialogKey === "string" ? statusData.dialogKey : undefined;
      if (!dialogKey) throw new Error(`Could not resolve dialogKey for run ${runId}; pass --dialog-key explicitly`);
    }
    const data = await cliApiRequest({
      serverUrl,
      authToken,
      path: "/api/agent/runs/control",
      method: "POST",
      body: {
        action: "append",
        runId,
        dialogKey,
        userInput: input,
        commandId: commandId ?? crypto.randomUUID(),
      },
      fetchImpl: deps.fetchImpl,
    });
    outputResult(data, hasFlag(args, "--json"), () => {
      process.stdout.write(`Appended instruction to run ${runId} (dialogKey=${dialogKey})\n`);
    });
    return 0;
  } catch (err) {
    printCliError(err);
    return 1;
  }
}
