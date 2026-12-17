/**
 * Shared Valibot API procedure contracts for Runtime Channels & Auxiliary
 * endpoints (CLI chat/scan, dialog runtime/billing, realtime SSE/notifications,
 * inbound email webhook, provider model discovery, and surf tide proxy).
 */
import * as v from "valibot";
import { defineApiContract } from "./apiContract";

export const RUNTIME_CHANNELS_API_PATHS = Object.freeze({
  cliChat: "/api/cli/chat",
  cliScan: "/api/cli/scan",
  dialogRuntimeTarget: "/api/dialog/:dialogId/runtime-target",
  dialogBilling: "/api/dialog/:dialogId/billing",
  emailInboundCloudflare: "/api/email/inbound/cloudflare",
  providerDiscoverModels: "/api/agents/providers/discover-models",
  eventsChannel: "/api/events/:channel",
  notifications: "/api/notifications",
  notificationsBatch: "/api/notifications/batch",
  surfTide: "/api/v1/surf/tide",
} as const);

const LooseRecord = v.record(v.string(), v.unknown());
const OptionalRecord = v.optional(LooseRecord);

export const cliChatContract = defineApiContract({
  method: "POST",
  path: RUNTIME_CHANNELS_API_PATHS.cliChat,
  auth: "required",
  input: LooseRecord,
  output: v.unknown(),
});

export const cliScanContract = defineApiContract({
  method: "POST",
  path: RUNTIME_CHANNELS_API_PATHS.cliScan,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const dialogRuntimeTargetPutContract = defineApiContract({
  method: "PUT",
  path: RUNTIME_CHANNELS_API_PATHS.dialogRuntimeTarget,
  auth: "required",
  input: LooseRecord,
  output: LooseRecord,
});

export const dialogRuntimeTargetDeleteContract = defineApiContract({
  method: "DELETE",
  path: RUNTIME_CHANNELS_API_PATHS.dialogRuntimeTarget,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const dialogBillingContract = defineApiContract({
  method: "GET",
  path: RUNTIME_CHANNELS_API_PATHS.dialogBilling,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const emailInboundCloudflareContract = defineApiContract({
  method: "POST",
  path: RUNTIME_CHANNELS_API_PATHS.emailInboundCloudflare,
  auth: "required",
  input: v.unknown(),
  output: LooseRecord,
});

export const providerDiscoverModelsContract = defineApiContract({
  method: "POST",
  path: RUNTIME_CHANNELS_API_PATHS.providerDiscoverModels,
  auth: "required",
  input: LooseRecord,
  output: LooseRecord,
});

export const eventsChannelContract = defineApiContract({
  method: "GET",
  path: RUNTIME_CHANNELS_API_PATHS.eventsChannel,
  auth: "required",
  input: OptionalRecord,
  output: v.unknown(),
});

export const notificationsContract = defineApiContract({
  method: "GET",
  path: RUNTIME_CHANNELS_API_PATHS.notifications,
  auth: "required",
  input: OptionalRecord,
  output: v.unknown(),
});

export const notificationsBatchContract = defineApiContract({
  method: "POST",
  path: RUNTIME_CHANNELS_API_PATHS.notificationsBatch,
  auth: "required",
  input: LooseRecord,
  output: LooseRecord,
});

export const surfTideContract = defineApiContract({
  method: "GET",
  path: RUNTIME_CHANNELS_API_PATHS.surfTide,
  auth: "required",
  input: OptionalRecord,
  output: LooseRecord,
});

export const RUNTIME_CHANNELS_API_CONTRACTS = Object.freeze([
  cliChatContract,
  cliScanContract,
  dialogRuntimeTargetPutContract,
  dialogRuntimeTargetDeleteContract,
  dialogBillingContract,
  emailInboundCloudflareContract,
  providerDiscoverModelsContract,
  eventsChannelContract,
  notificationsContract,
  notificationsBatchContract,
  surfTideContract,
] as const);
