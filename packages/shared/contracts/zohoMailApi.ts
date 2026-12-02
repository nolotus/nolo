/**
 * Shared Valibot API procedure contracts for Zoho Mail integration routes
 * (`/api/zoho-mail/*`).
 */
import * as v from "valibot";
import { defineApiContract } from "desktop-runtime/apiContract";

export const ZOHO_MAIL_API_PATHS = Object.freeze({
  status: "/api/zoho-mail/status",
  oauthStart: "/api/zoho-mail/oauth/start",
  oauthCallback: "/api/zoho-mail/oauth/callback",
  oauthComplete: "/api/zoho-mail/oauth/complete",
  verify: "/api/zoho-mail/verify",
  enabled: "/api/zoho-mail/enabled",
  connection: "/api/zoho-mail/connection",
} as const);

const LooseRecord = v.record(v.string(), v.unknown());
const OptionalRecord = v.optional(LooseRecord);
const NonEmptyString = v.pipe(v.string(), v.minLength(1));

export const ZohoMailOAuthStartInputSchema = v.object({
  datacenter: v.optional(v.string()),
  capabilities: v.optional(v.array(v.string())),
  replaceAccount: v.optional(v.boolean()),
  returnPath: v.optional(v.string()),
});

export const ZohoMailOAuthCompleteInputSchema = v.object({
  claimToken: NonEmptyString,
});

export const ZohoMailSetEnabledInputSchema = v.object({
  enabled: v.boolean(),
});

export const zohoMailStatusContract = defineApiContract({
  method: "GET",
  path: ZOHO_MAIL_API_PATHS.status,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const zohoMailOAuthStartContract = defineApiContract({
  method: "POST",
  path: ZOHO_MAIL_API_PATHS.oauthStart,
  auth: "required",
  input: ZohoMailOAuthStartInputSchema,
  output: LooseRecord,
});

export const zohoMailOAuthCallbackContract = defineApiContract({
  method: "GET",
  path: ZOHO_MAIL_API_PATHS.oauthCallback,
  auth: "none",
  input: OptionalRecord,
  output: v.unknown(),
});

export const zohoMailOAuthCompleteContract = defineApiContract({
  method: "POST",
  path: ZOHO_MAIL_API_PATHS.oauthComplete,
  auth: "required",
  input: ZohoMailOAuthCompleteInputSchema,
  output: LooseRecord,
});

export const zohoMailVerifyContract = defineApiContract({
  method: "POST",
  path: ZOHO_MAIL_API_PATHS.verify,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const zohoMailSetEnabledContract = defineApiContract({
  method: "PATCH",
  path: ZOHO_MAIL_API_PATHS.enabled,
  auth: "required",
  input: ZohoMailSetEnabledInputSchema,
  output: LooseRecord,
});

export const zohoMailDeleteConnectionContract = defineApiContract({
  method: "DELETE",
  path: ZOHO_MAIL_API_PATHS.connection,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const ZOHO_MAIL_API_CONTRACTS = Object.freeze([
  zohoMailStatusContract,
  zohoMailOAuthStartContract,
  zohoMailOAuthCallbackContract,
  zohoMailOAuthCompleteContract,
  zohoMailVerifyContract,
  zohoMailSetEnabledContract,
  zohoMailDeleteConnectionContract,
] as const);
