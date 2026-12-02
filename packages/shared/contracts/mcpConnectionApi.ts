/**
 * Shared Valibot API procedure contracts for MCP Connections & OAuth management
 * (`/api/mcp/*`).
 *
 * Lives in `shared/contracts/` (public role) so Web, Desktop, CLI, and Server
 * share exact route paths, auth modes, and runtime Valibot validation schemas.
 */
import * as v from "valibot";
import { defineApiContract } from "desktop-runtime/apiContract";

export const MCP_CONNECTION_API_PATHS = Object.freeze({
  connections: "/api/mcp/connections",
  connectionById: "/api/mcp/connections/:connectionId",
  connectionEnabled: "/api/mcp/connections/:connectionId/enabled",
  connectionDiscover: "/api/mcp/connections/:connectionId/discover",
  oauthProbeAndStart: "/api/mcp/oauth/probe-and-start",
  oauthCallback: "/api/mcp/oauth/callback",
  oauthCallbackByIssuer: "/api/mcp/oauth/callback/:issuerHash",
  oauthComplete: "/api/mcp/oauth/complete",
  activeSummary: "/api/mcp/connections/active-summary",
  webTool: "/api/mcp/web-tool",
} as const);

export const McpConnectionIdSchema = v.pipe(
  v.string(),
  v.regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/, "Invalid MCP connectionId"),
);

export const McpRevisionSchema = v.pipe(v.number(), v.safeInteger(), v.minValue(1));

export const McpOAuthClaimTokenSchema = v.pipe(
  v.string(),
  v.regex(/^[A-Za-z0-9_-]{43}$/u, "Invalid OAuth claimToken"),
);

export const McpErrorEnvelopeSchema = v.object({
  ok: v.literal(false),
  error: v.object({
    code: v.string(),
    message: v.optional(v.string()),
  }),
});

export const McpResultEnvelopeSchema = <TValue extends v.GenericSchema>(valueSchema: TValue) =>
  v.union([
    v.object({
      ok: v.literal(true),
      value: valueSchema,
    }),
    McpErrorEnvelopeSchema,
  ]);

export const McpConnectionSetEnabledBodySchema = v.strictObject({
  expectedRevision: McpRevisionSchema,
  enabled: v.boolean(),
});

export const McpOAuthCompleteInputSchema = v.strictObject({
  claimToken: McpOAuthClaimTokenSchema,
});

export const McpOAuthProbeAndStartInputSchema = v.strictObject({
  endpoint: v.optional(v.string()),
  connectionId: v.optional(McpConnectionIdSchema),
  expectedRevision: v.optional(McpRevisionSchema),
  label: v.optional(v.string()),
  presetId: v.optional(v.string()),
  returnPath: v.optional(v.string()),
});

export const McpActiveConnectionSummaryItemSchema = v.object({
  id: v.string(),
  label: v.string(),
  presetId: v.optional(v.string()),
  managed: v.boolean(),
});

export const McpActiveSummaryOutputSchema = McpResultEnvelopeSchema(
  v.object({
    connections: v.array(McpActiveConnectionSummaryItemSchema),
  }),
);

export const McpDiscoveredToolSummarySchema = v.object({
  name: v.string(),
  description: v.optional(v.string()),
  argumentKeys: v.array(v.string()),
  readOnlyHint: v.optional(v.boolean()),
  destructiveHint: v.optional(v.boolean()),
  schemaCompatible: v.boolean(),
});

export const McpDiscoveredToolsOutputSchema = McpResultEnvelopeSchema(
  v.object({
    connectionId: v.string(),
    connectionRevision: McpRevisionSchema,
    tools: v.array(McpDiscoveredToolSummarySchema),
  }),
);

const EmptyInputSchema = v.optional(v.record(v.string(), v.unknown()));
const GenericJsonObjectSchema = v.record(v.string(), v.unknown());
const GenericResultSchema = McpResultEnvelopeSchema(v.unknown());

export const mcpConnectionListContract = defineApiContract({
  method: "GET",
  path: MCP_CONNECTION_API_PATHS.connections,
  auth: "required",
  input: EmptyInputSchema,
  output: GenericResultSchema,
});

export const mcpConnectionCreateContract = defineApiContract({
  method: "POST",
  path: MCP_CONNECTION_API_PATHS.connections,
  auth: "required",
  input: GenericJsonObjectSchema,
  output: GenericResultSchema,
});

export const mcpConnectionReadContract = defineApiContract({
  method: "GET",
  path: MCP_CONNECTION_API_PATHS.connectionById,
  auth: "required",
  input: EmptyInputSchema,
  output: GenericResultSchema,
});

export const mcpConnectionUpdateContract = defineApiContract({
  method: "PATCH",
  path: MCP_CONNECTION_API_PATHS.connectionById,
  auth: "required",
  input: GenericJsonObjectSchema,
  output: GenericResultSchema,
});

export const mcpConnectionDeleteContract = defineApiContract({
  method: "DELETE",
  path: MCP_CONNECTION_API_PATHS.connectionById,
  auth: "required",
  input: GenericJsonObjectSchema,
  output: GenericResultSchema,
});

export const mcpConnectionSetEnabledContract = defineApiContract({
  method: "PATCH",
  path: MCP_CONNECTION_API_PATHS.connectionEnabled,
  auth: "required",
  input: McpConnectionSetEnabledBodySchema,
  output: GenericResultSchema,
});

export const mcpConnectionDiscoverContract = defineApiContract({
  method: "POST",
  path: MCP_CONNECTION_API_PATHS.connectionDiscover,
  auth: "required",
  input: EmptyInputSchema,
  output: McpDiscoveredToolsOutputSchema,
});

export const mcpOAuthProbeAndStartContract = defineApiContract({
  method: "POST",
  path: MCP_CONNECTION_API_PATHS.oauthProbeAndStart,
  auth: "required",
  input: McpOAuthProbeAndStartInputSchema,
  output: GenericResultSchema,
});

export const mcpOAuthCallbackContract = defineApiContract({
  method: "GET",
  path: MCP_CONNECTION_API_PATHS.oauthCallback,
  auth: "none",
  input: EmptyInputSchema,
  output: v.unknown(),
});

export const mcpOAuthCallbackByIssuerContract = defineApiContract({
  method: "GET",
  path: MCP_CONNECTION_API_PATHS.oauthCallbackByIssuer,
  auth: "none",
  input: EmptyInputSchema,
  output: v.unknown(),
});

export const mcpOAuthCompleteContract = defineApiContract({
  method: "POST",
  path: MCP_CONNECTION_API_PATHS.oauthComplete,
  auth: "required",
  input: McpOAuthCompleteInputSchema,
  output: GenericResultSchema,
});

export const mcpActiveSummaryContract = defineApiContract({
  method: "GET",
  path: MCP_CONNECTION_API_PATHS.activeSummary,
  auth: "required",
  input: EmptyInputSchema,
  output: McpActiveSummaryOutputSchema,
});

export const mcpWebToolContract = defineApiContract({
  method: "POST",
  path: MCP_CONNECTION_API_PATHS.webTool,
  auth: "required",
  input: GenericJsonObjectSchema,
  output: GenericResultSchema,
});

export const MCP_CONNECTION_API_CONTRACTS = Object.freeze([
  mcpConnectionListContract,
  mcpConnectionCreateContract,
  mcpConnectionReadContract,
  mcpConnectionUpdateContract,
  mcpConnectionDeleteContract,
  mcpConnectionSetEnabledContract,
  mcpConnectionDiscoverContract,
  mcpOAuthProbeAndStartContract,
  mcpOAuthCallbackContract,
  mcpOAuthCallbackByIssuerContract,
  mcpOAuthCompleteContract,
  mcpActiveSummaryContract,
  mcpWebToolContract,
] as const);

export type McpConnectionSetEnabledBody = v.InferOutput<typeof McpConnectionSetEnabledBodySchema>;
export type McpOAuthCompleteInput = v.InferOutput<typeof McpOAuthCompleteInputSchema>;
export type McpOAuthProbeAndStartInput = v.InferOutput<typeof McpOAuthProbeAndStartInputSchema>;
export type McpActiveSummaryOutput = v.InferOutput<typeof McpActiveSummaryOutputSchema>;
export type McpDiscoveredToolsOutput = v.InferOutput<typeof McpDiscoveredToolsOutputSchema>;
