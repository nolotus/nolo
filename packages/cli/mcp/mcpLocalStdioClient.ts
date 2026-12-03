import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { parseMcpCallToolInput, parseMcpListToolsInput, type McpClientAdapter, type McpConnection,
  type McpErrorCode, type McpExecutionContext, type McpListToolsInput, type McpResult, type McpToolCatalog } from "../../agent-runtime/mcpConnectionSpecs";
import { permitsMcpTool } from "../../agent-runtime/mcpReadPolicy";
import { createMcpRemoteSchemaValidator, invokeMcpCatalogTool, MCP_CLIENT_LIMITS, pageMcpToolCatalog,
  readMcpToolCatalog } from "../../agent-runtime/mcpRemoteClient";

import { localSubprocessEnvironment } from "../localSubprocessEnvironment";

const fail = (code: McpErrorCode): McpResult<never> => ({ ok: false, error: { code } });
const safeErrors = new Set<McpErrorCode>(["catalog_stale", "invalid_tool_arguments", "limit_exceeded", "untrusted_schema"]);
type Session = { client: Client; ready: Promise<void>; stop?: Promise<void>; epoch: number; nonce: string };

/** Trusted local host only. All model calls must go through the execution bridge. */
export function createMcpLocalStdioClient({ signal, revalidateBeforeCall }: {
  signal: AbortSignal;
  revalidateBeforeCall?: (context: McpExecutionContext) => Promise<McpResult<McpConnection>>;
}): McpClientAdapter & { close(): Promise<void>; listToolsForCall: McpClientAdapter["listTools"] } {
  const limits = MCP_CLIENT_LIMITS;
  const validator = createMcpRemoteSchemaValidator({ fastMcpResultAnnotation: true });
  const sessions = new Map<string, Session>();
  const closing = new Set<Promise<void>>();
  let closed: Promise<void> | undefined;
  function retire(key: string, session: Session): Promise<void> {
    if (sessions.get(key) === session) sessions.delete(key);
    if (session.stop) return session.stop;
    const stopped = Promise.resolve().then(() => session.client.close()).catch(() => {});
    session.stop = stopped;
    closing.add(stopped);
    void stopped.finally(() => closing.delete(stopped));
    return stopped;
  }
  function close() {
    if (closed) return closed;
    signal.removeEventListener("abort", close);
    for (const [key, value] of sessions) void retire(key, value);
    closed = Promise.all(closing).then(() => {});
    return closed;
  }
  if (signal.aborted) void close();
  else signal.addEventListener("abort", close, { once: true });

  function start(key: string, spec: Extract<McpConnection["transport"], { kind: "stdio" }>): Session {
    const transport = new StdioClientTransport({ command: spec.command, args: spec.args, cwd: spec.cwd,
      env: localSubprocessEnvironment(), stderr: "ignore", maxBufferSize: limits.maxResponseBytes });
    const client = new Client({ name: "nolo-mcp", version: "1.0.0" }, { capabilities: {},
      jsonSchemaValidator: validator, inputRequired: { autoFulfill: false }, listMaxPages: limits.maxPages });
    // Legacy initialize supports the FastMCP servers used by the Colab preset. No negotiation sibling.
    const session: Session = { client, epoch: 0, nonce: randomUUID(), ready: Promise.resolve() };
    sessions.set(key, session);
    client.onclose = client.onerror = () => { void retire(key, session); };
    // Increment inside transport message delivery, before any pending list/call continuation.
    transport.onmessage = message => {
      if ("method" in message && message.method === "notifications/tools/list_changed" && !("id" in message)) session.epoch++;
    };
    client.setNotificationHandler("notifications/tools/list_changed", () => {});
    const connected = client.connect(transport, { signal, timeout: limits.timeoutMs });
    session.ready = connected.catch(async error => { await retire(key, session); throw error; });
    return session;
  }
  async function run<T>(context: McpExecutionContext, input: McpListToolsInput, mayStart: boolean,
      operation: (session: Session, context: McpExecutionContext) => Promise<T>): Promise<McpResult<T>> {
    const c = context.connection;
    if (c.id !== input.connectionId) return fail("not_found");
    if (c.revision !== input.expectedRevision) return fail("revision_conflict");
    if (c.placement.kind !== "local" || c.transport.kind !== "stdio") return fail("placement_unavailable");
    if (c.ownerUserId !== context.authenticatedUserId || c.auth.kind !== "none") return fail("forbidden");
    if (!c.enabled) return fail("disabled");
    if (closed || signal.aborted || context.signal.aborted) return fail("cancelled");
    const key = `${c.id}:${c.revision}`;
    const deadline = AbortSignal.timeout(limits.timeoutMs);
    const requestSignal = AbortSignal.any([context.signal, signal, deadline]);
    try {
      for (const [other, entry] of sessions) if (other !== key && other.startsWith(`${c.id}:`)) void retire(other, entry);
      const session = sessions.get(key) ?? (mayStart ? start(key, c.transport) : undefined);
      if (!session) return fail("transport_error");
      await session.ready;
      requestSignal.throwIfAborted();
      if (session.stop) return fail("transport_error");
      return { ok: true, value: await operation(session, { ...context, signal: requestSignal }) };
    } catch (error) {
      if (closed || context.signal.aborted || signal.aborted) return fail("cancelled");
      if (deadline.aborted) return fail("timeout");
      if (error instanceof Error && safeErrors.has(error.message as McpErrorCode)) return fail(error.message as McpErrorCode);
      return fail("transport_error");
    }
  }
  const catalog = (session: Session, context: McpExecutionContext, epoch: number) =>
    readMcpToolCatalog(session.client, context, { limits, validator, changed: () => session.epoch !== epoch,
      allows: name => permitsMcpTool(context.connection, name), sessionStamp: `${session.nonce}:${epoch}` });
  async function list(context: McpExecutionContext, input: McpListToolsInput, mayStart: boolean): Promise<McpResult<McpToolCatalog>> {
    const parsed = parseMcpListToolsInput(input); if (!parsed.ok) return parsed;
    return run(context, parsed.value, mayStart, async (session, ctx) => {
      const epoch = session.epoch;
      const result = await catalog(session, ctx, epoch);
      if (session.stop) throw new Error("transport_error");
      if (epoch !== session.epoch) throw new Error("catalog_stale");
      return pageMcpToolCatalog(result, parsed.value.cursor);
    });
  }
  return {
    listTools: (ctx, input) => list(ctx, input, true),
    listToolsForCall: (ctx, input) => list(ctx, input, false),
    async callTool(context, raw) {
      const parsed = parseMcpCallToolInput(raw); if (!parsed.ok) return parsed;
      const input = parsed.value;
      if (!revalidateBeforeCall || !permitsMcpTool(context.connection, input.toolName, input.arguments)) return fail("forbidden");
      const result = await run(context, input, false, async (session, ctx) => {
        const epoch = session.epoch;
        const snapshot = await catalog(session, ctx, epoch);
        if (snapshot.catalogRevision !== input.catalogRevision) return fail("catalog_stale");
        const current = await revalidateBeforeCall(ctx);
        if (!current.ok) return current;
        if (!permitsMcpTool(current.value, input.toolName, input.arguments)) return fail("forbidden");
        if (session.stop) return fail("transport_error");
        ctx.signal.throwIfAborted();
        return { ok: true as const, value: await invokeMcpCatalogTool(session.client, ctx, input, snapshot,
          { limits, validator, changed: () => session.epoch !== epoch }) };
      });
      return result.ok ? result.value : result;
    },
    close,
  };
}
