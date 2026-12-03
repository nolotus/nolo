/**
 * Shared Valibot API procedure contracts for the Automation Zoho read-grant
 * owner-consent route (`/api/automation/zoho-read-grant`).
 *
 * This route is a browser-session-only consent surface, not an agent/MCP
 * capability:
 * - the caller must hold the owner's same-origin auth cookie session (no
 *   `Authorization` header, no cross-site `sec-fetch-site`),
 * - every mutation must carry the explicit browser confirmation header and the
 *   task-bound `confirmationVersion`, so a stale/replayed confirmation cannot
 *   re-approve or revoke access (the store compares it and answers 409).
 *
 * Owner-consent wire contract (single truth for path + methods):
 *
 *   GET    /api/automation/zoho-read-grant?automationKey=…  → status projection
 *   POST   /api/automation/zoho-read-grant?automationKey=…  → { confirmationVersion, operations, expiresAt }
 *   DELETE /api/automation/zoho-read-grant?automationKey=…  → { confirmationVersion }
 *
 * Input schemas mirror the route's real input gate (the 400 surface in
 * `automationZohoReadGrantRoutes.ts`): body keys are closed (unknown key → 400
 * `invalid_grant`), `confirmationVersion` is the `v1.<sha256 hex>` digest,
 * `expiresAt` is a safe integer, and `automationKey` is 1..512 chars.
 * Two deterministic input facts from the store's approve gate are modeled too,
 * because they never produce a usable grant: `operations` must be a non-empty
 * subset of `ZOHO_MAIL_TOOL_NAMES` and `expiresAt` must be positive.
 *
 * Not modeled here (domain conflicts answered as 409/404 by the store, not
 * input shape): stale `confirmationVersion`, `expiresAt <= serverNow`,
 * `expiresAt > serverNow + 30d`, ineligible task / disconnected connection,
 * and unknown automation keys (404).
 *
 * Frozen-snapshot note (alpha 6f4ef1f42): the frozen release snapshot still
 * ships the pre-contract variant of this route (POST/DELETE only, body
 * `{ connectionId, operations, expiresAt }`, boolean accept/reject and no
 * `confirmationVersion`). That shape is NOT portable into the candidate: the
 * candidate store requires the task-bound `confirmationVersion` for compare-and-batch
 * and rejects unknown body keys, and `GET` status has no frozen counterpart.
 * The two implementations therefore are mutually exclusive owners of this
 * path — the frozen one is superseded, and the only safe port is a caller-side
 * upgrade to the contract below (drop `connectionId`, add `confirmationVersion`).
 */
import * as v from "valibot";
import { defineApiContract } from "desktop-runtime/apiContract";

import { ZOHO_MAIL_TOOL_NAMES } from "../../agent-runtime/zohoMailSpecs";

export const AUTOMATION_ZOHO_READ_GRANT_API_PATHS = Object.freeze({
  grant: "/api/automation/zoho-read-grant",
} as const);

const AUTOMATION_KEY_MAX_LENGTH = 512;

const AutomationKey = v.pipe(
  v.string(),
  v.minLength(1),
  v.maxLength(AUTOMATION_KEY_MAX_LENGTH),
);

const ConfirmationVersion = v.pipe(
  v.string(),
  v.regex(/^v1\.[a-f0-9]{64}$/),
);

const GrantOperations = v.pipe(
  v.array(v.picklist([...ZOHO_MAIL_TOOL_NAMES])),
  v.minLength(1),
  v.maxLength(ZOHO_MAIL_TOOL_NAMES.length),
);

const GrantExpiresAt = v.pipe(
  v.number(),
  v.integer(),
  v.minValue(1),
  v.maxValue(Number.MAX_SAFE_INTEGER),
);

/** GET query. The route only reads `automationKey`, so unrelated query params stay legal. */
export const AutomationZohoReadGrantStatusQuerySchema = v.object({
  automationKey: AutomationKey,
});

export const AutomationZohoReadGrantApproveInputSchema = v.strictObject({
  confirmationVersion: ConfirmationVersion,
  operations: GrantOperations,
  expiresAt: GrantExpiresAt,
});

export const AutomationZohoReadGrantRevokeInputSchema = v.strictObject({
  confirmationVersion: ConfirmationVersion,
});

export const AutomationZohoReadGrantStatusSchema = v.object({
  schemaVersion: v.literal(1),
  automationKey: v.string(),
  serverNow: v.number(),
  status: v.picklist([
    "active",
    "stale",
    "not_granted",
    "expired",
    "revoked",
    "ineligible",
  ]),
  reason: v.nullable(v.string()),
  operations: v.array(v.string()),
  issuedAt: v.nullable(v.number()),
  expiresAt: v.nullable(v.number()),
  connection: v.object({
    status: v.string(),
    emailMasked: v.optional(v.string()),
  }),
  allowedOperations: v.array(v.string()),
  maxExpiresAt: v.number(),
  confirmationVersion: ConfirmationVersion,
  links: v.object({ connection: v.string() }),
});

export const AutomationZohoReadGrantOkSchema = v.object({ ok: v.literal(true) });

export const automationZohoReadGrantStatusContract = defineApiContract({
  method: "GET",
  path: AUTOMATION_ZOHO_READ_GRANT_API_PATHS.grant,
  // Contract-level auth only means "the browser session must resolve"; the
  // cookie/same-origin/confirmation requirements live in the route guard.
  auth: "required",
  input: AutomationZohoReadGrantStatusQuerySchema,
  output: AutomationZohoReadGrantStatusSchema,
});

export const automationZohoReadGrantApproveContract = defineApiContract({
  method: "POST",
  path: AUTOMATION_ZOHO_READ_GRANT_API_PATHS.grant,
  auth: "required",
  input: AutomationZohoReadGrantApproveInputSchema,
  output: AutomationZohoReadGrantOkSchema,
});

export const automationZohoReadGrantRevokeContract = defineApiContract({
  method: "DELETE",
  path: AUTOMATION_ZOHO_READ_GRANT_API_PATHS.grant,
  auth: "required",
  input: AutomationZohoReadGrantRevokeInputSchema,
  output: AutomationZohoReadGrantOkSchema,
});

export const AUTOMATION_ZOHO_READ_GRANT_API_CONTRACTS = Object.freeze([
  automationZohoReadGrantStatusContract,
  automationZohoReadGrantApproveContract,
  automationZohoReadGrantRevokeContract,
] as const);
