/**
 * Shared Valibot API procedure contracts for Core Runtime routes
 * (`packages/server/coreRoutes.ts`).
 */
import * as v from "valibot";
import { defineApiContract } from "./apiContract";

export const CORE_API_PATHS = Object.freeze({
  pluginsManage: "/api/plugins/manage",
  cloudPluginConnections: "/api/cloud-plugins/connections",
  dataSourcePlugins: "/api/plugins/data-sources",
  dataSourcePluginPreferences: "/api/plugins/data-sources/preferences",
  coreMeta: "/api/core/meta",
  agentSecretRequest: "/api/agent/secret-request/:gateId",
  dialogsUnreadSummary: "/api/dialogs/unread-summary",
  instaboxReadiness: "/api/instabox/readiness",
  appDomainAllow: "/api/app/domain/allow",
  internalInlineFile: "/api/v1/internal/file/inline-content/:id",
  internalChatCallPlan: "/api/internal/chat/call-plan",
  internalChatAvailability: "/api/internal/chat/availability",
  internalWorkersPromote: "/api/internal/workers/promote",
  internalWorkersDemote: "/api/internal/workers/demote",
  internalDrain: "/api/internal/drain",
  ciDeployAlert: "/api/ci/deploy-alert",
} as const);

const NonEmptyString = v.pipe(v.string(), v.minLength(1));
const LooseRecord = v.record(v.string(), v.unknown());
const OptionalRecord = v.optional(LooseRecord);

export const PluginsManageInputSchema = v.object({
  tool: NonEmptyString,
  input: v.optional(LooseRecord),
  dialogId: v.optional(v.string()),
});

export const DataSourcePluginPreferenceInputSchema = v.object({
  pluginId: NonEmptyString,
  enabled: v.boolean(),
});

export const AgentSecretRequestInputSchema = v.object({
  decision: v.picklist(["approve", "cancel"]),
  value: v.optional(v.string()),
});

export const CiDeployAlertInputSchema = v.looseObject({
  kind: v.optional(v.string()),
  sha: v.optional(v.string()),
  exitCode: v.optional(v.union([v.number(), v.string()])),
  jobId: v.optional(v.string()),
  summary: v.optional(v.string()),
  ref: v.optional(v.string()),
  text: v.optional(v.string()),
  blocked: v.optional(v.boolean()),
  title: v.optional(v.string()),
  target: v.optional(v.string()),
  status: v.optional(v.string()),
});

export const pluginsManageContract = defineApiContract({
  method: "POST",
  path: CORE_API_PATHS.pluginsManage,
  auth: "required",
  input: PluginsManageInputSchema,
  output: LooseRecord,
});

export const cloudPluginConnectionsListContract = defineApiContract({
  method: "GET",
  path: CORE_API_PATHS.cloudPluginConnections,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const cloudPluginConnectionsCreateContract = defineApiContract({
  method: "POST",
  path: CORE_API_PATHS.cloudPluginConnections,
  auth: "required",
  input: LooseRecord,
  output: LooseRecord,
});

export const dataSourcePluginsListContract = defineApiContract({
  method: "GET",
  path: CORE_API_PATHS.dataSourcePlugins,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const dataSourcePluginPreferencesContract = defineApiContract({
  method: "POST",
  path: CORE_API_PATHS.dataSourcePluginPreferences,
  auth: "required",
  input: DataSourcePluginPreferenceInputSchema,
  output: LooseRecord,
});

export const coreMetaContract = defineApiContract({
  method: "GET",
  path: CORE_API_PATHS.coreMeta,
  auth: "none",
  input: OptionalRecord,
  output: LooseRecord,
});

export const agentSecretRequestContract = defineApiContract({
  method: "POST",
  path: CORE_API_PATHS.agentSecretRequest,
  auth: "required",
  input: AgentSecretRequestInputSchema,
  output: LooseRecord,
});

export const dialogsUnreadSummaryContract = defineApiContract({
  method: "GET",
  path: CORE_API_PATHS.dialogsUnreadSummary,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const instaboxReadinessContract = defineApiContract({
  method: "POST",
  path: CORE_API_PATHS.instaboxReadiness,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const appDomainAllowContract = defineApiContract({
  method: "GET",
  path: CORE_API_PATHS.appDomainAllow,
  auth: "none",
  input: OptionalRecord,
  output: v.unknown(),
});

export const internalInlineFileContract = defineApiContract({
  method: "GET",
  path: CORE_API_PATHS.internalInlineFile,
  auth: "required",
  input: OptionalRecord,
  output: v.unknown(),
});

export const internalChatCallPlanContract = defineApiContract({
  method: "POST",
  path: CORE_API_PATHS.internalChatCallPlan,
  auth: "required",
  input: LooseRecord,
  output: LooseRecord,
});

export const internalChatAvailabilityContract = defineApiContract({
  method: "POST",
  path: CORE_API_PATHS.internalChatAvailability,
  auth: "required",
  input: LooseRecord,
  output: LooseRecord,
});

export const internalWorkersPromoteContract = defineApiContract({
  method: "POST",
  path: CORE_API_PATHS.internalWorkersPromote,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const internalWorkersDemoteContract = defineApiContract({
  method: "POST",
  path: CORE_API_PATHS.internalWorkersDemote,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const internalDrainContract = defineApiContract({
  method: "POST",
  path: CORE_API_PATHS.internalDrain,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const ciDeployAlertContract = defineApiContract({
  method: "POST",
  path: CORE_API_PATHS.ciDeployAlert,
  auth: "required",
  input: CiDeployAlertInputSchema,
  output: LooseRecord,
});

export const CORE_API_CONTRACTS = Object.freeze([
  pluginsManageContract,
  cloudPluginConnectionsListContract,
  cloudPluginConnectionsCreateContract,
  dataSourcePluginsListContract,
  dataSourcePluginPreferencesContract,
  coreMetaContract,
  agentSecretRequestContract,
  dialogsUnreadSummaryContract,
  instaboxReadinessContract,
  appDomainAllowContract,
  internalInlineFileContract,
  internalChatCallPlanContract,
  internalChatAvailabilityContract,
  internalWorkersPromoteContract,
  internalWorkersDemoteContract,
  internalDrainContract,
  ciDeployAlertContract,
] as const);
