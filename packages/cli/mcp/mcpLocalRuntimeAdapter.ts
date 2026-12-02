import { resolveMcpLocalHost } from "./mcpLocalResolver";
import { createDefaultMcpLocalOAuthManager } from "./mcpLocalOAuthHost";
import type { McpExecutionContext } from "../../agent-runtime/mcpConnectionSpecs";
import { getDefaultCliLocalRuntimeAuthority } from "../localRuntimeAuthority";
import type { CredentialBroker } from "../../agent-runtime/credentialBroker";
import { createStrictHostCredentialBroker } from "../../agent-runtime/desktopHostCredentialBroker";
import type { AuthorityStore } from "../../database-engine/authorityStoreTypes";
import { type McpLocalAccessTokenResolver, createMcpLocalConnectionRepository } from "./mcpLocalConnectionRepository";
import { createMcpExecutionBridge } from "../../agent-runtime/mcpExecutionBridge";
import { createMcpRemoteClient } from "../../agent-runtime/mcpRemoteClient";
import { createMcpLocalStdioClient } from "./mcpLocalStdioClient";
import { confirmMcpOnHost } from "./mcpHostConfirmation";

/** Trusted host API, never a model executor. Endpoint bytes stay in the strict OS store. */
export async function openMcpLocalManagement(args: { authenticatedUserId: string; env?: Record<string, string | undefined>; authority?: AuthorityStore; broker?: CredentialBroker; resolveAccessToken?: McpLocalAccessTokenResolver }) {
 const authority = args.authority ?? await getDefaultCliLocalRuntimeAuthority({ env: args.env });
 return createMcpLocalConnectionRepository({ authority, broker: args.broker ?? createStrictHostCredentialBroker({ env: args.env }), authenticatedUserId: args.authenticatedUserId, placement: { kind: "local" }, resolveAccessToken: args.resolveAccessToken });
}
/** Structural API compatible with createMcpLocalOAuth, without importing its implementation. */
export type McpLocalOAuthManagerFactory = (host: {
 authenticatedUserId: string;
 broker: CredentialBroker;
 repository: Awaited<ReturnType<typeof openMcpLocalManagement>>;
}) => { resolveCredential(ctx: Pick<McpExecutionContext, "authenticatedUserId" | "connection" | "signal">): Promise<{ accessToken: string } | undefined> };

/** One repository/manager per CLI adapter lifetime. Token bytes are never cached here. */
export async function openMcpLocalRuntimeManagement(args: Omit<Parameters<typeof openMcpLocalManagement>[0], "resolveAccessToken"> & {
 createOAuthManager?: McpLocalOAuthManagerFactory;
}) {
 const broker = args.broker ?? createStrictHostCredentialBroker({ env: args.env });
 const createOAuthManager = args.createOAuthManager ?? createDefaultMcpLocalOAuthManager;
 let manager: ReturnType<McpLocalOAuthManagerFactory> | undefined;
 const repository: Awaited<ReturnType<typeof openMcpLocalManagement>> = await openMcpLocalManagement({ ...args, broker,
  ...({ resolveAccessToken: async (binding: Parameters<McpLocalAccessTokenResolver>[0]) => {
   const loaded = await repository.loadForUse({ authenticatedUserId: binding.authenticatedUserId,
    connectionId: binding.connectionId, expectedRevision: binding.connectionRevision, placement: binding.placement });
   if (!loaded.ok || binding.signal.aborted || !manager) return undefined;
   return manager.resolveCredential({ authenticatedUserId: binding.authenticatedUserId, connection: loaded.value, signal: binding.signal });
  } }) });
 manager = createOAuthManager({ authenticatedUserId: args.authenticatedUserId, broker, repository });
 return repository;
}

/** Installs from an existing controlled-store reference in-process, never argv JSON or files. */
export async function installMcpLocalFromStore(args: Parameters<typeof openMcpLocalManagement>[0] & {
 endpointSourceRef: string; credentialSourceRef?: string; sourceBroker: CredentialBroker;
 input: Omit<Parameters<Awaited<ReturnType<typeof openMcpLocalManagement>>["save"]>[0], "endpoint" | "credential">;
}) {
 const endpoint = await args.sourceBroker.get(args.endpointSourceRef);
 const credential = args.credentialSourceRef ? await args.sourceBroker.get(args.credentialSourceRef) : undefined;
 if (!endpoint || (args.credentialSourceRef && !credential)) return { ok: false as const, error: { code: "credential_unavailable" as const } };
 const repository = await openMcpLocalManagement(args);
 return repository.save({ ...args.input, endpoint, ...(credential ? { credential } : {}) });
}
type LocalRepository = Awaited<ReturnType<typeof openMcpLocalManagement>>;

function createMcpLocalClient(repository: LocalRepository, signal: AbortSignal) {
 const revalidateBeforeCall = (ctx: McpExecutionContext) => repository.loadForUse({ authenticatedUserId: ctx.authenticatedUserId,
  placement: { kind: "local" }, connectionId: ctx.connection.id, expectedRevision: ctx.connection.revision });
 const http = createMcpRemoteClient({ placement: { kind: "local" }, resolveDns: resolveMcpLocalHost, resolveEndpoint: repository.resolveEndpoint,
  resolveCredential: repository.resolveCredential, revalidateBeforeCall });
 const stdio = createMcpLocalStdioClient({ signal, revalidateBeforeCall });
 return { http, stdio };
}

/** Host-only probe: validates the same catalog as runtime, without exposing a call capability. */
export function createMcpLocalDiscoveryAdapter(repository: LocalRepository, signal: AbortSignal) {
 const { http, stdio } = createMcpLocalClient(repository, signal);
 return { listTools: (ctx: McpExecutionContext, input: import("../../agent-runtime/mcpConnectionSpecs").McpListToolsInput) =>
   (ctx.connection.transport.kind === "stdio" ? stdio : http).listTools(ctx, input), close: stdio.close };
}

export function createMcpLocalRuntimeAdapter(args: { repository: LocalRepository; identity: { authenticatedUserId: string; agentKey: string; dialogId: string }; signal: AbortSignal; confirm?: import("./mcpApprovalTransport").McpConfirmation }) {
 const { repository, identity, signal } = args;
 const { http, stdio } = createMcpLocalClient(repository, signal);
 const adapter: import("../../agent-runtime/mcpConnectionSpecs").McpClientAdapter = {
  listTools: (ctx, input) => (ctx.connection.transport.kind === "stdio" ? stdio : http).listTools(ctx, input),
  listToolsForCall: (ctx, input) => ctx.connection.transport.kind === "stdio" ? stdio.listToolsForCall(ctx, input) : http.listTools(ctx, input),
  callTool: (ctx, input) => (ctx.connection.transport.kind === "stdio" ? stdio : http).callTool(ctx, input),
 };
 const bridge = createMcpExecutionBridge({ identity, placement: { kind: "local" }, signal,
 load: (connectionId, expectedRevision) => repository.loadForUse({ ...identity, placement: { kind: "local" }, connectionId, expectedRevision }),
 confirm: args.confirm ?? confirmMcpOnHost, adapter });
 return { listMcpConnections: async () => signal.aborted ? ({ ok: false, error: { code: "cancelled" } }) : ({ ok: true, value: await repository.summary() }),
 async loadDiscoveryTools() {
  if (signal.aborted) return [];
  const connections = (await repository.summary()).filter(connection => connection.enabled);
  const tools: import("../../agent-runtime/toolDiscovery").AuthorizedMcpDiscoveryTool[] = [];
  // Bound simultaneous connections/process starts; one unavailable connection is not a turn failure.
  for (let offset = 0; offset < connections.length && !signal.aborted; offset += 4) {
   const results = await Promise.all(connections.slice(offset, offset + 4).map(({ id, revision }) => bridge.loadDiscoveryTools(id, revision)));
   for (const result of results) if (result.ok) tools.push(...result.value);
  }
  return signal.aborted ? [] : tools;
 },
 listMcpTools: (input: unknown) => bridge.execute("listMcpTools", input), callMcpTool: (input: unknown) => bridge.execute("callMcpTool", input),
 async close() { bridge.revoke(); await stdio.close(); } };
}
