/**
 * Shared Valibot API procedure contracts for Developer & Debug Tool routes
 * (`packages/server/devToolRoutes.ts`).
 */
import * as v from "valibot";
import { defineApiContract } from "desktop-runtime/apiContract";

export const DEV_TOOL_API_PATHS = Object.freeze({
  writeFile: "/api/write-file",
  readFile: "/api/read-file",
  execShell: "/api/exec-shell",
  codeSearch: "/api/code-search",
  applyEdit: "/api/apply-edit",
  applyLineEdits: "/api/apply-line-edits",
  checkEnv: "/api/check-env",
  activityStats: "/api/admin/activity-stats",
  debugKv: "/api/admin/debug-kv",
  dialogSearch: "/api/dialog-search",
} as const);

const LooseRecord = v.record(v.string(), v.unknown());
const OptionalRecord = v.optional(LooseRecord);

export const devWriteFileContract = defineApiContract({
  method: "POST",
  path: DEV_TOOL_API_PATHS.writeFile,
  auth: "required",
  input: LooseRecord,
  output: LooseRecord,
});

export const devReadFileContract = defineApiContract({
  method: "POST",
  path: DEV_TOOL_API_PATHS.readFile,
  auth: "required",
  input: LooseRecord,
  output: LooseRecord,
});

export const devExecShellContract = defineApiContract({
  method: "POST",
  path: DEV_TOOL_API_PATHS.execShell,
  auth: "required",
  input: LooseRecord,
  output: LooseRecord,
});

export const devCodeSearchContract = defineApiContract({
  method: "POST",
  path: DEV_TOOL_API_PATHS.codeSearch,
  auth: "required",
  input: LooseRecord,
  output: LooseRecord,
});

export const devApplyEditContract = defineApiContract({
  method: "POST",
  path: DEV_TOOL_API_PATHS.applyEdit,
  auth: "required",
  input: LooseRecord,
  output: LooseRecord,
});

export const devApplyLineEditsContract = defineApiContract({
  method: "POST",
  path: DEV_TOOL_API_PATHS.applyLineEdits,
  auth: "required",
  input: LooseRecord,
  output: LooseRecord,
});

export const devCheckEnvContract = defineApiContract({
  method: "POST",
  path: DEV_TOOL_API_PATHS.checkEnv,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const devActivityStatsContract = defineApiContract({
  method: "GET",
  path: DEV_TOOL_API_PATHS.activityStats,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const devDebugKvContract = defineApiContract({
  method: "GET",
  path: DEV_TOOL_API_PATHS.debugKv,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const devDialogSearchContract = defineApiContract({
  method: "GET",
  path: DEV_TOOL_API_PATHS.dialogSearch,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const DEV_TOOL_API_CONTRACTS = Object.freeze([
  devWriteFileContract,
  devReadFileContract,
  devExecShellContract,
  devCodeSearchContract,
  devApplyEditContract,
  devApplyLineEditsContract,
  devCheckEnvContract,
  devActivityStatsContract,
  devDebugKvContract,
  devDialogSearchContract,
] as const);
