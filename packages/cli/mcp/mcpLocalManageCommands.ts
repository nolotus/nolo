import { createInterface } from "node:readline/promises";
import type { McpConnectionWrite, McpResult } from "../../agent-runtime/mcpConnectionSpecs";
import { resolveLocalUserId } from "../client/cliAgentConfigHelpers";
import { openMcpLocalManagement, openMcpLocalRuntimeManagement, createMcpLocalDiscoveryAdapter } from "./mcpLocalRuntimeAdapter";

type Repository = Awaited<ReturnType<typeof openMcpLocalManagement>>;
const COLAB = "git+https://github.com/googlecolab/colab-mcp";
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_TEST_TOOL_PAGES = 32;

function isHelpRequested(action: string, args: string[]): boolean {
  if (action === "--help" || action === "-h" || action === "help") return true;
  for (const arg of args) {
    if (arg === "--") break;
    if (arg === "--help" || arg === "-h") return true;
  }
  return false;
}
const usage = `Usage: nolo mcp local list [--json]
       nolo mcp local add [--disabled] --preset colab-mcp
       nolo mcp local add --label LABEL [--cwd DIR] [--dynamic-confirmed | --allow-tool NAME ...] [--disabled] (--stdio CMD [--arg ARG]... | -- CMD [ARG]...)
       nolo mcp local enable|disable|remove|test ID REV
Install only trusted executables: stdio servers run as your local user. --allow-tool enables an empty-argument policy; --dynamic-confirmed and the Colab preset discover dynamic tools; each call still requires host confirmation.`;
function parseAdd(args: string[]): McpConnectionWrite | undefined {
  let label: string | undefined, command: string | undefined, cwd: string | undefined, preset: string | undefined;
  let enabled = true, dynamicConfirmed = false;
  const commandArgs: string[] = [], names: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === "--") {
      if (command !== undefined || commandArgs.length || i + 1 >= args.length) return;
      command = args[i + 1]; commandArgs.push(...args.slice(i + 2)); break;
    }
    if (flag === "--disabled" && enabled) { enabled = false; continue; }
    if (flag === "--dynamic-confirmed" && !dynamicConfirmed) { dynamicConfirmed = true; continue; }
    const value = args[++i]; if (value === undefined) return;
    if (flag === "--label" && label === undefined) label = value;
    else if (flag === "--stdio" && command === undefined) command = value;
    else if (flag === "--cwd" && cwd === undefined) cwd = value;
    else if (flag === "--preset" && preset === undefined) preset = value;
    else if (flag === "--arg") commandArgs.push(value);
    else if (flag === "--allow-tool") names.push(value);
    else return;
  }
  if (dynamicConfirmed && names.length) return;
  if (preset !== undefined) {
    if (preset !== "colab-mcp" || label !== undefined || command !== undefined || cwd !== undefined || commandArgs.length || names.length || dynamicConfirmed) return;
    label = "Colab MCP"; command = "uvx"; commandArgs.push(COLAB);
  }
  if (!label || !command) return;
  return { schemaVersion: 1, label, enabled, placement: { kind: "local" },
    transport: { kind: "stdio", command, args: commandArgs, ...(cwd === undefined ? {} : { cwd }) }, auth: { kind: "none" },
    toolAccessMode: preset || dynamicConfirmed ? "dynamic-confirmed" : "allowlist", allowedToolNames: names,
    readPolicies: names.map(toolName => ({ toolName, arguments: {} })) };
}

export async function runMcpLocalManageCommand(action: string, args: string[], env: NodeJS.ProcessEnv, deps: {
  repository?: Repository; stdout?: (text: string) => void; stderr?: (text: string) => void;
  confirmRemove?: (summary: Awaited<ReturnType<Repository["summary"]>>[number]) => Promise<boolean>;
} = {}): Promise<number> {
  const stdout = deps.stdout ?? (text => process.stdout.write(text));
  const stderr = deps.stderr ?? (text => process.stderr.write(text));
  const print = (value: unknown) => stdout(`${JSON.stringify(value)}\n`);
  const report = (result: McpResult<unknown>) => {
    if (result.ok) { print(result.value); return 0; }
    stderr(`${result.error.code}\n`); return 1;
  };
  if (isHelpRequested(action, args)) {
    stdout(`${usage}\n`);
    return 0;
  }
  const authenticatedUserId = resolveLocalUserId(env);
  const connection = action === "add" ? parseAdd(args) : undefined;
  const [id, rev] = args;
  const expectedRevision = Number(rev);
  const valid = action === "list" ? args.length === 0 || (args.length === 1 && id === "--json")
    : action === "add" ? !!connection
    : ["enable", "disable", "remove", "test"].includes(action) && args.length === 2 &&
      UUID_V4_RE.test(id!) && /^[1-9][0-9]*$/.test(rev!) && Number.isSafeInteger(expectedRevision);
  if (!valid) { stderr(`${usage}\n`); return 1; }
  try {
    const repository = deps.repository ?? await openMcpLocalRuntimeManagement({ authenticatedUserId, env });
    if (action === "list") {
      const rows = (await repository.summary()).map(({ id, revision, label, enabled, transportKind, toolAccessMode }) =>
        ({ id, revision, label, enabled, transportKind, toolAccessMode: toolAccessMode ?? "allowlist" }));
      if (id === "--json") print(rows);
      else for (const row of rows) stdout(`${row.id}  rev=${row.revision}  ${JSON.stringify(row.label)}  ${row.enabled ? "enabled" : "disabled"}  ${row.transportKind}  ${row.toolAccessMode}\n`);
      return 0;
    }
    if (connection) return report(await repository.save({ connection }));
    if (action === "enable" || action === "disable") return report(await repository.setEnabled(id!, expectedRevision, action === "enable"));
    if (action === "remove") {
      const row = (await repository.summary()).find(row => row.id === id);
      if (!row) return report({ ok: false, error: { code: "forbidden" } });
      if (row.revision !== expectedRevision) return report({ ok: false, error: { code: "revision_conflict" } });
      stderr(`Remove local MCP connection ${JSON.stringify(row.label)} (${row.id}, rev=${row.revision}).\n`);
      const confirmed = deps.confirmRemove ? await deps.confirmRemove(row) : await confirmRemoval();
      if (!confirmed) { stderr("Removal not confirmed.\n"); return 1; }
      return report(await repository.remove(id!, expectedRevision));
    }
    const binding = { authenticatedUserId, connectionId: id!, expectedRevision, placement: { kind: "local" } as const };
    const loaded = await repository.loadForUse(binding);
    if (!loaded.ok) return report(loaded);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    process.once("SIGINT", cancel); process.once("SIGTERM", cancel);
    const adapter = createMcpLocalDiscoveryAdapter(repository, controller.signal);
    try {
      const context = { authenticatedUserId, agentKey: "local-mcp-test", dialogId: "local-mcp-test", connection: loaded.value, signal: controller.signal };
      const names: string[] = [];
      const seenCursors = new Set<string>();
      let cursor: string | undefined;
      let pages = 0;
      do {
        if (++pages > MAX_TEST_TOOL_PAGES) return report({ ok: false, error: { code: "limit_exceeded" } });
        const result = await adapter.listTools(context, { connectionId: id!, expectedRevision, ...(cursor ? { cursor } : {}) });
        if (!result.ok) return report(result);
        names.push(...result.value.tools.map(tool => tool.name));
        cursor = result.value.nextCursor;
        if (cursor) {
          if (seenCursors.has(cursor)) return report({ ok: false, error: { code: "limit_exceeded" } });
          seenCursors.add(cursor);
        }
      } while (cursor);
      print({ toolCount: names.length, toolNames: names });
      return 0;
    } finally {
      await adapter.close();
      process.removeListener("SIGINT", cancel); process.removeListener("SIGTERM", cancel);
    }
  } catch { stderr("local_mcp_management_failed\n"); return 1; }
}

async function confirmRemoval(): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  try { return (await prompt.question('Type "remove" to confirm: ')) === "remove"; }
  finally { prompt.close(); }
}
