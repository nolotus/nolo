import { createToolLoadingState, mcpDiscoveryEntry, type AuthorizedMcpDiscoveryTool } from "./toolDiscovery";
import { permitsMcpTool } from "./mcpReadPolicy";
import { createHash } from "node:crypto";
import { clonePlainValue } from "core/clonePlainValue";
import { createOneShotApproval } from "./oneShotApproval";
import {
  parseMcpCallToolInput, parseMcpListToolsInput, sameMcpPlacement,
  type McpClientAdapter, type McpConnection, type McpExecutionContext,
  type McpCallOutput, type McpInvocationBinding, type McpPlacement, type McpResult, type McpToolCatalog,
} from "./mcpConnectionSpecs";

const fail = (code: "forbidden" | "cancelled" | "timeout" | "catalog_stale" | "invalid_input" | "transport_error" | "placement_unavailable" | "approval_unavailable"): McpResult<never> => ({ ok: false, error: { code } });
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
  return JSON.stringify(value);
}
/** Trusted digest of validated JSON arguments for exact, order-independent approval binding. */
export function hashMcpArguments(args: Record<string, unknown>): string {
  return createHash("sha256").update(canonical(args)).digest("hex");
}
export type McpExecutionBridgeDependencies = {
  identity: Pick<McpExecutionContext, "authenticatedUserId" | "agentKey" | "dialogId">;
  placement: McpPlacement;
  signal: AbortSignal;
  /** Same execution plane, authenticated live load with use/enabled/revision checks. */
  load(connectionId: string, expectedRevision: number): Promise<McpResult<McpConnection>>;
  adapter: McpClientAdapter;
  /**
   * Trusted UI only. Must never be implemented from model arguments or text matching.
   * `unavailable` means the host has no way to ask a human at all (headless/background run,
   * no registered renderer, renderer failure) — it is reported apart from a human `deny` so the
   * caller is not told "forbidden" (an authorization decision) when no decision was ever asked for.
   * Both are terminal: neither dispatch nor auto-approve may follow.
   */
  confirm(preview: { binding: McpInvocationBinding; arguments: Record<string, unknown>; expiresAt: number }, signal: AbortSignal): Promise<"approve" | "deny" | "unavailable">;
};
/** One bridge per live run. No pending records or credentials are transferred between planes. */
export function createMcpExecutionBridge(deps: McpExecutionBridgeDependencies) {
  const identity = { ...deps.identity }, placement = { ...deps.placement };
  let revoked = false;
  const lifetime = new AbortController();
  const runSignal = AbortSignal.any([deps.signal, lifetime.signal]);
  // Flat immutable serialization prevents nested preview mutation changing the stored binding.
  // Identity stays valid after an abort once the request already exists: decide()/consume()
  // must still be able to settle an approval the human already gave (see the race note at the
  // post-confirm cancelled check). Revocation still invalidates everything; expiry is enforced
  // by the state machine's own timeout sweep, so dropping the aborted check here cannot resurrect
  // a stale approval.
  const approvals = createOneShotApproval<{ binding: string }>({
    validIdentity: () => !revoked && !lifetime.signal.aborted,
    validCall: call => !!call.binding,
    matches: (a, b) => a.binding === b.binding,
    project: call => ({ binding: call.binding }),
  });
  async function context(id: string, revision: number, opts?: { allowAborted?: boolean }): Promise<McpResult<McpExecutionContext>> {
    if (revoked || (!opts?.allowAborted && runSignal.aborted)) return fail("cancelled");
    const result = await deps.load(id, revision);
    if (!opts?.allowAborted && runSignal.aborted) return fail("cancelled");
    if (!result.ok) return result;
    const c = result.value;
    if (!sameMcpPlacement(c.placement, placement)) return fail("placement_unavailable");
    if (c.ownerUserId !== identity.authenticatedUserId || c.id !== id) return fail("forbidden");
    if (!c.enabled) return { ok: false, error: { code: "disabled" } };
    if (c.revision !== revision) return { ok: false, error: { code: "revision_conflict" } };
    // The context signal handed to adapters must stay usable for an
    // already-approved dispatch even when the umbrella already aborted:
    // remote clients gate on context.signal.aborted at session() entry and
    // throwIfAborted before the SDK call. Hand adapters the lifetime signal
    // only (revoke still cancels in-flight work); the pre-approval gates
    // above already enforced the turn-level abort.
    return { ok: true, value: { ...identity, connection: c, signal: lifetime.signal } };
  }
  async function authorizedCatalog(ctx: McpExecutionContext): Promise<McpResult<McpToolCatalog>> {
    const { connection } = ctx;
    const input = { connectionId: connection.id, expectedRevision: connection.revision };
    let cursor: string | undefined;
    let catalog: McpToolCatalog | undefined;
    const seenCursors = new Set<string>();
    const tools: McpToolCatalog["tools"] = [];
    do {
      const page = await deps.adapter.listTools(ctx, { ...input, ...(cursor ? { cursor } : {}) });
      if (!page.ok) return page;
      if (page.value.connectionId !== connection.id || page.value.connectionRevision !== connection.revision ||
        (catalog && page.value.catalogRevision !== catalog.catalogRevision)) return fail("catalog_stale");
      catalog = page.value;
      for (const tool of catalog.tools) {
        if (permitsMcpTool(connection, tool.name)) tools.push(tool);
      }
      cursor = catalog.nextCursor;
      if (cursor) {
        if (seenCursors.has(cursor) || seenCursors.size >= 64) return { ok: false, error: { code: "limit_exceeded" } };
        seenCursors.add(cursor);
      }
    } while (cursor);
    const live = await context(connection.id, connection.revision);
    if (!live.ok) return live;
    const { nextCursor: _cursor, ...snapshot } = catalog;
    return { ok: true, value: { ...snapshot, tools: tools.filter((tool) => permitsMcpTool(live.value.connection, tool.name)) } };
  }
  const metadata = (catalog: McpToolCatalog, label: string): AuthorizedMcpDiscoveryTool[] => catalog.tools.map((tool) => ({
    connectionId: catalog.connectionId,
    connectionRevision: catalog.connectionRevision,
    toolName: tool.name,
    schemaVersion: catalog.catalogRevision,
    description: tool.description,
    keywords: [label],
  }));
  return {
    /** Host only. Refresh before each projection; omit failed connections. */
    async loadDiscoveryTools(connectionId: string, revision: number): Promise<McpResult<AuthorizedMcpDiscoveryTool[]>> {
      try {
        const ctx = await context(connectionId, revision);
        if (!ctx.ok) return ctx;
        const catalog = await authorizedCatalog(ctx.value);
        return catalog.ok ? { ok: true, value: metadata(catalog.value, ctx.value.connection.label) } : catalog;
      } catch {
        return fail(runSignal.aborted ? "cancelled" : "transport_error");
      }
    },
    async execute(name: "listMcpTools" | "callMcpTool", raw: unknown): Promise<McpResult<McpToolCatalog | McpCallOutput>> {
      try {
        if (name === "listMcpTools") {
          const input = parseMcpListToolsInput(raw); if (!input.ok) return input;
          const ctx = await context(input.value.connectionId, input.value.expectedRevision);
          if (!ctx.ok) return ctx;
          if (input.value.query !== undefined) {
            if (input.value.cursor !== undefined) return fail("invalid_input");
            const catalog = await authorizedCatalog(ctx.value);
            if (!catalog.ok) return catalog;
            const entries = metadata(catalog.value, ctx.value.connection.label).map((item, index) => ({
              ...mcpDiscoveryEntry(item), tool: catalog.value.tools[index],
            }));
            const tools = createToolLoadingState(entries).search(input.value.query).map(({ tool, source, connectionId, schemaVersion }) =>
              ({ ...tool, source, connectionId, schemaVersion }));
            return { ok: true, value: { ...catalog.value, tools } };
          }
          return await deps.adapter.listTools(ctx.value, input.value);
        }
        if (name !== "callMcpTool") return fail("invalid_input");
        const parsed = parseMcpCallToolInput(raw); if (!parsed.ok) return parsed;
        const input = parsed.value;
        let ctx = await context(input.connectionId, input.expectedRevision); if (!ctx.ok) return ctx;
        if (!permitsMcpTool(ctx.value.connection, input.toolName, input.arguments)) return fail("forbidden");
        const binding: McpInvocationBinding = { ...identity, placement, connectionId: input.connectionId,
          connectionRevision: input.expectedRevision, catalogRevision: input.catalogRevision,
          toolName: input.toolName, argumentsDigest: hashMcpArguments(input.arguments) };
        const call = { binding: canonical(binding) };
        // A run cancelled before the card is even requested is a cancellation, not a refusal: the
        // one-shot state machine rejects aborted identities with a generic failure, which used to
        // surface as "forbidden" (a decision nobody made).
        if (runSignal.aborted) return fail("cancelled");
        const requested = approvals.request(call); if (!requested.ok) return fail("forbidden");
        // Wait-signal = bridge lifetime + turn signal + 60s wall window.
        // The turn signal aborts the wait as before, BUT an approve that
        // settles in the same tick as the abort must still win: the race
        // below settles on whichever lands first, and the post-decision
        // check reinterprets only non-approve outcomes as cancelled.
        const signal = AbortSignal.any([lifetime.signal, deps.signal, AbortSignal.timeout(60_000)]);
        const decision = await new Promise<"approve" | "deny" | "unavailable">((resolve, reject) => {
          let settled = false;
          const settle = (d: "approve" | "deny" | "unavailable") => { if (!settled) { settled = true; signal.removeEventListener("abort", onAbort); resolve(d); } };
          const failRequest = (e: unknown) => { if (!settled) { settled = true; signal.removeEventListener("abort", onAbort); reject(e); } };
          // Any abort on the composed signal (lifetime revoke, turn abort,
          // or the 60s wall timeout) immediately cancels the wait and revokes
          // the pending approval — measured behavior: a never-settling
          // confirm is interrupted by turn abort just like by revoke. The
          // "点允许后对话停住" protection is NOT here: it comes from the
          // settle-wins race (an approve queued before the abort event
          // dispatch settles first and detaches this listener) plus the
          // post-decision check below, which reinterprets only non-approve
          // outcomes as cancelled. An approve that settles first therefore
          // dispatches even if the umbrella aborts right after.
          const onAbort = () => {
            if (settled) return;
            settled = true;
            signal.removeEventListener("abort", onAbort);
            approvals.revoke();
            reject(new Error("cancelled"));
          };
          signal.addEventListener("abort", onAbort, { once: true });
          if (signal.aborted) { onAbort(); return; }
          Promise.resolve().then(() => deps.confirm({ binding: clonePlainValue(binding), arguments: clonePlainValue(input.arguments), expiresAt: requested.request.expiresAt }, signal))
            .then(settle, failRequest);
        });
        // A cancelled run must report cancellation even when the host answered "deny" *because* of that
        // same abort: abort propagation through the composed signals can land after the host's promise
        // has already settled, which would otherwise surface as "forbidden" (a refusal nobody made).
        // But an explicit human "approve" that already settled must win over a late abort signal:
        // signal composition races mean the abort can land in the same tick as (or just after) the
        // approval, and the previous blanket cancelled-return silently dropped the approved call
        // ("点允许后对话停住"). Only a non-approve outcome is reinterpreted as cancellation here;
        // an approve proceeds to the decide/consume gates below, which still enforce expiry,
        // revocation and identity (a revoked bridge fails decide()).
        if (decision !== "approve" && (deps.signal.aborted || lifetime.signal.aborted)) { approvals.revoke(); return fail("cancelled"); }
        // Terminal in every branch: the one-shot token is closed before any code is returned, so an
        // "unavailable" host cannot leave an approved request behind. Only a human deny is "forbidden".
        if (!approvals.decide(requested.request.requestId, call, decision === "approve" ? "approve" : "deny").ok) return fail("forbidden");
        if (decision === "unavailable") return fail("approval_unavailable");
        if (decision !== "approve") return fail("forbidden");
        // Catalog refresh is not authority. Adapter call also validates the catalog immediately before SDK dispatch.
        // Post-approve revalidation tolerates a late abort on the signal umbrella: the human
        // already settled this exact invocation in time, and the load/policy/revision/catalog
        // gates below remain the authority — an aborted umbrella must not silently drop it.
        ctx = await context(input.connectionId, input.expectedRevision, { allowAborted: true }); if (!ctx.ok) return ctx;
        const catalogInput = { connectionId: input.connectionId, expectedRevision: input.expectedRevision };
        const catalog = await (deps.adapter.listToolsForCall ? deps.adapter.listToolsForCall(ctx.value, catalogInput) : deps.adapter.listTools(ctx.value, catalogInput));
        if (!catalog.ok) return catalog;
        if (catalog.value.catalogRevision !== input.catalogRevision) return fail("catalog_stale");
        ctx = await context(input.connectionId, input.expectedRevision, { allowAborted: true }); if (!ctx.ok) return ctx;
        if (!permitsMcpTool(ctx.value.connection, input.toolName, input.arguments)) return fail("forbidden");
        if (!approvals.consume(requested.request.requestId, call).ok) return fail("forbidden");
        return await deps.adapter.callTool(ctx.value, input);
      } catch {
        approvals.revoke();
        return fail(runSignal.aborted ? "cancelled" : "transport_error");
      }
    },
    revoke() { revoked = true; lifetime.abort(); approvals.revoke(); },
  };
}
