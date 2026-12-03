/**
 * Shared Valibot API procedure contracts for Admin Billing Ledger & Reporting
 * (`/api/admin/billing-ledger/*`, `/api/admin/billing-usage/*`,
 * `/api/admin/provider-*`, `/api/admin/revenue-share/*`, `/api/admin/creator-*`).
 */
import * as v from "valibot";
import { defineApiContract } from "desktop-runtime/apiContract";

export const BILLING_LEDGER_API_PATHS = Object.freeze({
  audit: "/api/admin/billing-ledger/audit",
  repairDeletedUserProjections: "/api/admin/billing-ledger/repair-deleted-user-projections",
  repairHashChain: "/api/admin/billing-ledger/repair-hash-chain",
  adjust: "/api/admin/billing-ledger/adjust",
  witness: "/api/admin/billing-ledger/witness",
  witnessImport: "/api/admin/billing-ledger/witness/import",
  usageReport: "/api/admin/billing-usage/report",
  providerReconciliationRun: "/api/admin/provider-reconciliation/run",
  providerCallsRecent: "/api/admin/provider-calls/recent",
  revenueShareReport: "/api/admin/revenue-share/report",
  creatorEarningsReport: "/api/admin/creator-earnings/report",
  creatorSettlementReport: "/api/admin/creator-settlement/report",
} as const);

const NonEmptyString = v.pipe(v.string(), v.minLength(1));
const LooseRecord = v.record(v.string(), v.unknown());
const OptionalQuery = v.optional(LooseRecord);

export const BillingLedgerAdjustInputSchema = v.object({
  userId: NonEmptyString,
  referenceTxId: NonEmptyString,
  reason: NonEmptyString,
  amountCredits: v.number(),
  apply: v.optional(v.boolean()),
  platformUserId: v.optional(NonEmptyString),
});

export const BillingReportRangeQuerySchema = v.optional(
  v.looseObject({
    since: v.optional(v.string()),
    until: v.optional(v.string()),
    sinceHours: v.optional(v.union([v.number(), v.string()])),
    userId: v.optional(v.string()),
    dialogId: v.optional(v.string()),
    provider: v.optional(v.string()),
    model: v.optional(v.string()),
    cluster: v.optional(v.string()),
    limit: v.optional(v.union([v.number(), v.string()])),
  }),
);

export const billingLedgerAuditContract = defineApiContract({
  method: "GET",
  path: BILLING_LEDGER_API_PATHS.audit,
  auth: "required",
  input: OptionalQuery,
  output: LooseRecord,
});

export const billingLedgerRepairDeletedUserProjectionsContract = defineApiContract({
  method: "POST",
  path: BILLING_LEDGER_API_PATHS.repairDeletedUserProjections,
  auth: "required",
  input: OptionalQuery,
  output: LooseRecord,
});

export const billingLedgerRepairHashChainContract = defineApiContract({
  method: "POST",
  path: BILLING_LEDGER_API_PATHS.repairHashChain,
  auth: "required",
  input: OptionalQuery,
  output: LooseRecord,
});

export const billingLedgerAdjustContract = defineApiContract({
  method: "POST",
  path: BILLING_LEDGER_API_PATHS.adjust,
  auth: "required",
  input: BillingLedgerAdjustInputSchema,
  output: LooseRecord,
});

export const billingLedgerWitnessGetContract = defineApiContract({
  method: "GET",
  path: BILLING_LEDGER_API_PATHS.witness,
  auth: "required",
  input: OptionalQuery,
  output: LooseRecord,
});

export const billingLedgerWitnessPostContract = defineApiContract({
  method: "POST",
  path: BILLING_LEDGER_API_PATHS.witness,
  auth: "required",
  input: OptionalQuery,
  output: LooseRecord,
});

export const billingLedgerWitnessImportContract = defineApiContract({
  method: "POST",
  path: BILLING_LEDGER_API_PATHS.witnessImport,
  auth: "required",
  input: LooseRecord,
  output: LooseRecord,
});

export const billingUsageReportContract = defineApiContract({
  method: "GET",
  path: BILLING_LEDGER_API_PATHS.usageReport,
  auth: "required",
  input: BillingReportRangeQuerySchema,
  output: LooseRecord,
});

export const providerReconciliationRunContract = defineApiContract({
  method: "POST",
  path: BILLING_LEDGER_API_PATHS.providerReconciliationRun,
  auth: "required",
  input: OptionalQuery,
  output: LooseRecord,
});

export const providerCallsRecentContract = defineApiContract({
  method: "GET",
  path: BILLING_LEDGER_API_PATHS.providerCallsRecent,
  auth: "required",
  input: BillingReportRangeQuerySchema,
  output: LooseRecord,
});

export const revenueShareReportContract = defineApiContract({
  method: "GET",
  path: BILLING_LEDGER_API_PATHS.revenueShareReport,
  auth: "required",
  input: BillingReportRangeQuerySchema,
  output: LooseRecord,
});

export const creatorEarningsReportContract = defineApiContract({
  method: "GET",
  path: BILLING_LEDGER_API_PATHS.creatorEarningsReport,
  auth: "required",
  input: BillingReportRangeQuerySchema,
  output: LooseRecord,
});

export const creatorSettlementReportContract = defineApiContract({
  method: "GET",
  path: BILLING_LEDGER_API_PATHS.creatorSettlementReport,
  auth: "required",
  input: BillingReportRangeQuerySchema,
  output: LooseRecord,
});

export const BILLING_LEDGER_API_CONTRACTS = Object.freeze([
  billingLedgerAuditContract,
  billingLedgerRepairDeletedUserProjectionsContract,
  billingLedgerRepairHashChainContract,
  billingLedgerAdjustContract,
  billingLedgerWitnessGetContract,
  billingLedgerWitnessPostContract,
  billingLedgerWitnessImportContract,
  billingUsageReportContract,
  providerReconciliationRunContract,
  providerCallsRecentContract,
  revenueShareReportContract,
  creatorEarningsReportContract,
  creatorSettlementReportContract,
] as const);
