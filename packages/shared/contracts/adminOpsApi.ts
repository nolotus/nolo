/**
 * Shared Valibot API procedure contracts for Admin Operations, Audits,
 * and Provider Health routes.
 */
import * as v from "valibot";
import { defineApiContract } from "desktop-runtime/apiContract";

export const ADMIN_OPS_API_PATHS = Object.freeze({
  payments: "/api/admin/payments",
  ssrSelfcheck: "/api/admin/ssr-selfcheck",
  appRuntimeAudit: "/api/admin/app-runtime/audit",
  providerHealth: "/api/admin/provider-health",
} as const);

const LooseRecord = v.record(v.string(), v.unknown());
const OptionalRecord = v.optional(LooseRecord);

export const adminPaymentsContract = defineApiContract({
  method: "GET",
  path: ADMIN_OPS_API_PATHS.payments,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const adminSsrSelfcheckContract = defineApiContract({
  method: "GET",
  path: ADMIN_OPS_API_PATHS.ssrSelfcheck,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const adminAppRuntimeAuditContract = defineApiContract({
  method: "GET",
  path: ADMIN_OPS_API_PATHS.appRuntimeAudit,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const adminProviderHealthContract = defineApiContract({
  method: "GET",
  path: ADMIN_OPS_API_PATHS.providerHealth,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const ADMIN_OPS_API_CONTRACTS = Object.freeze([
  adminPaymentsContract,
  adminSsrSelfcheckContract,
  adminAppRuntimeAuditContract,
  adminProviderHealthContract,
] as const);
