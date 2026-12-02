/**
 * Shared Valibot API procedure contracts for Usage & Budget routes
 * (`/api/v1/usage/*`).
 */
import * as v from "valibot";
import { defineApiContract } from "desktop-runtime/apiContract";

export const USAGE_API_PATHS = Object.freeze({
  stats: "/api/v1/usage/stats",
  records: "/api/v1/usage/records",
  budget: "/api/v1/usage/budget",
} as const);

const LooseRecord = v.record(v.string(), v.unknown());
const OptionalRecord = v.optional(LooseRecord);

export const usageStatsContract = defineApiContract({
  method: "GET",
  path: USAGE_API_PATHS.stats,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const usageRecordsContract = defineApiContract({
  method: "GET",
  path: USAGE_API_PATHS.records,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const usageBudgetGetContract = defineApiContract({
  method: "GET",
  path: USAGE_API_PATHS.budget,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const usageBudgetPutContract = defineApiContract({
  method: "PUT",
  path: USAGE_API_PATHS.budget,
  auth: "required",
  input: LooseRecord,
  output: LooseRecord,
});

export const USAGE_API_CONTRACTS = Object.freeze([
  usageStatsContract,
  usageRecordsContract,
  usageBudgetGetContract,
  usageBudgetPutContract,
] as const);
