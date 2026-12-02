/**
 * Shared Valibot API procedure contracts for Gmail integration routes
 * (`/api/gmail/*`).
 */
import * as v from "valibot";
import { defineApiContract } from "desktop-runtime/apiContract";

export const GMAIL_API_PATHS = Object.freeze({
  status: "/api/gmail/status",
  oauthStart: "/api/gmail/oauth/start",
  oauthCallback: "/api/gmail/oauth/callback",
  oauthComplete: "/api/gmail/oauth/complete",
  verify: "/api/gmail/verify",
  enabled: "/api/gmail/enabled",
  connection: "/api/gmail/connection",
} as const);

const LooseRecord = v.record(v.string(), v.unknown());
const OptionalRecord = v.optional(LooseRecord);
const NonEmptyString = v.pipe(v.string(), v.minLength(1));

export const GmailOAuthStartInputSchema = v.strictObject({
  capabilities: v.optional(v.array(v.string())),
  replaceAccount: v.optional(v.boolean()),
  returnPath: v.optional(v.string()),
});

export const GmailOAuthCompleteInputSchema = v.strictObject({
  claimToken: NonEmptyString,
});

export const GmailSetEnabledInputSchema = v.strictObject({
  enabled: v.boolean(),
});

export const gmailStatusContract = defineApiContract({
  method: "GET",
  path: GMAIL_API_PATHS.status,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const gmailOAuthStartContract = defineApiContract({
  method: "POST",
  path: GMAIL_API_PATHS.oauthStart,
  auth: "required",
  input: GmailOAuthStartInputSchema,
  output: LooseRecord,
});

export const gmailOAuthCallbackContract = defineApiContract({
  method: "GET",
  path: GMAIL_API_PATHS.oauthCallback,
  auth: "none",
  input: OptionalRecord,
  output: v.unknown(),
});

export const gmailOAuthCompleteContract = defineApiContract({
  method: "POST",
  path: GMAIL_API_PATHS.oauthComplete,
  auth: "required",
  input: GmailOAuthCompleteInputSchema,
  output: LooseRecord,
});

export const gmailVerifyContract = defineApiContract({
  method: "POST",
  path: GMAIL_API_PATHS.verify,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const gmailSetEnabledContract = defineApiContract({
  method: "PATCH",
  path: GMAIL_API_PATHS.enabled,
  auth: "required",
  input: GmailSetEnabledInputSchema,
  output: LooseRecord,
});

export const gmailDeleteConnectionContract = defineApiContract({
  method: "DELETE",
  path: GMAIL_API_PATHS.connection,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const GMAIL_API_CONTRACTS = Object.freeze([
  gmailStatusContract,
  gmailOAuthStartContract,
  gmailOAuthCallbackContract,
  gmailOAuthCompleteContract,
  gmailVerifyContract,
  gmailSetEnabledContract,
  gmailDeleteConnectionContract,
] as const);
