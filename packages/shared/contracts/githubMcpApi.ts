/**
 * Shared Valibot API procedure contracts for hosted GitHub MCP integration routes
 * (`/api/github-mcp/*`).
 */
import * as v from "valibot";
import { defineApiContract } from "desktop-runtime/apiContract";
import { GITHUB_MCP_ACCESS_LEVELS } from "../../agent-runtime/githubMcpSpecs";

export const GITHUB_MCP_API_PATHS = Object.freeze({
  status: "/api/github-mcp/status",
  oauthStart: "/api/github-mcp/oauth/start",
  oauthCallback: "/api/github-mcp/oauth/callback",
  oauthComplete: "/api/github-mcp/oauth/complete",
  verify: "/api/github-mcp/verify",
  enabled: "/api/github-mcp/enabled",
  connection: "/api/github-mcp/connection",
} as const);

const LooseRecord = v.record(v.string(), v.unknown());
const OptionalRecord = v.optional(LooseRecord);
const NonEmptyString = v.pipe(v.string(), v.minLength(1));

export const GitHubMcpOAuthStartInputSchema = v.strictObject({
  accessLevel: v.optional(v.picklist(GITHUB_MCP_ACCESS_LEVELS)),
  replaceAccount: v.optional(v.boolean()),
  returnPath: v.optional(v.string()),
});

export const GitHubMcpOAuthCompleteInputSchema = v.strictObject({
  claimToken: NonEmptyString,
});

export const GitHubMcpSetEnabledInputSchema = v.strictObject({
  enabled: v.boolean(),
});

export const githubMcpStatusContract = defineApiContract({
  method: "GET",
  path: GITHUB_MCP_API_PATHS.status,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const githubMcpOAuthStartContract = defineApiContract({
  method: "POST",
  path: GITHUB_MCP_API_PATHS.oauthStart,
  auth: "required",
  input: GitHubMcpOAuthStartInputSchema,
  output: LooseRecord,
});

export const githubMcpOAuthCallbackContract = defineApiContract({
  method: "GET",
  path: GITHUB_MCP_API_PATHS.oauthCallback,
  auth: "none",
  input: OptionalRecord,
  output: v.unknown(),
});

export const githubMcpOAuthCompleteContract = defineApiContract({
  method: "POST",
  path: GITHUB_MCP_API_PATHS.oauthComplete,
  auth: "required",
  input: GitHubMcpOAuthCompleteInputSchema,
  output: LooseRecord,
});

export const githubMcpVerifyContract = defineApiContract({
  method: "POST",
  path: GITHUB_MCP_API_PATHS.verify,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const githubMcpSetEnabledContract = defineApiContract({
  method: "PATCH",
  path: GITHUB_MCP_API_PATHS.enabled,
  auth: "required",
  input: GitHubMcpSetEnabledInputSchema,
  output: LooseRecord,
});

export const githubMcpDeleteConnectionContract = defineApiContract({
  method: "DELETE",
  path: GITHUB_MCP_API_PATHS.connection,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const GITHUB_MCP_API_CONTRACTS = Object.freeze([
  githubMcpStatusContract,
  githubMcpOAuthStartContract,
  githubMcpOAuthCallbackContract,
  githubMcpOAuthCompleteContract,
  githubMcpVerifyContract,
  githubMcpSetEnabledContract,
  githubMcpDeleteConnectionContract,
] as const);
