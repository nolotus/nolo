export const AGENT_RUNTIME_PACKAGE_ID = "agent-runtime";

// 429 可用性逻辑的单一事实来源是 `ai/agent/agentAvailabilityShared`（本包曾有一份
// 平行实现，已删除）。此处转发，保持 agent-runtime 的既有导出面。
export {
  DEFAULT_PROVIDER_RETRY_MS,
  isAgentUnavailableNow,
  mergeAvailabilityDeadline,
  resolveAvailabilityAction,
  resolveNextAvailableAt,
} from "../ai/agent/agentAvailabilityShared";

export {
  AUTO_EXECUTION_PROFILES,
  DEFAULT_AUTO_EXECUTION_PROFILE,
  DEFAULT_AUTO_EXECUTION_TIER,
  resolveAutoExecutionProfile,
} from "./autoExecutionProfiles";
export type {
  AutoExecutionProfile,
  AutoExecutionTier,
} from "./autoExecutionProfiles";

export type {
  ActionGate,
  ActionGateKind,
  ActionGateResult,
  CommandActionGatePayload,
  PermissionDecision,
  PermissionRequest,
} from "./actionGate";
export {
  readActionGate,
  readCommandActionGatePayload,
} from "./actionGate";
export { createRuntimeHostDescriptor } from "./hostAdapter";
export type {
  AgentExecutionContextMetrics,
  AgentExecutionObservationEvent,
} from "./executionObservation";
export {
  createThinkParserState,
  extractThinkContent,
  flushThinkParser,
  processThinkChunk,
} from "./thinkTagParser";
export type { ThinkParseState } from "./thinkTagParser";
export {
  createToolCallTextParserState,
  processToolCallTextChunk,
  flushToolCallTextParser,
  tryParseToolCallText,
  processContentChunkWithToolCallStripping,
  flushToolCallTextParserIntoCallback,
} from "./toolCallTextParser";
export type { ToolCallTextParseState } from "./toolCallTextParser";
export {
  accumulateToolCallDelta,
  createToolCallAccumulator,
  finalizeAccumulatedToolCalls,
} from "./toolCallAccumulator";
export type { AccumulatedToolCall, ToolCallAccumulator } from "./toolCallAccumulator";
export { applyChatCompletionDelta, flushChatCompletionStream } from "./processChatCompletionDelta";
export type { ChatCompletionStreamState } from "./processChatCompletionDelta";
export { runLocalAgentTurn } from "./localLoop";
export { evaluateFileWritePolicy } from "./fileWritePolicy";
export type { FileWritePolicyResult } from "./fileWritePolicy";
export {
  EMPTY_ASSISTANT_REPAIR_PROMPT,
  HOLLOW_TOOL_INTENT_REPAIR_PROMPT,
  isHollowToolIntentNarration,
  EMPTY_ASSISTANT_FALLBACK_MESSAGE,
  LENGTH_TRUNCATED_FALLBACK_MESSAGE,
  STREAM_TRUNCATED_FALLBACK_MESSAGE,
  REPETITION_LOOP_FALLBACK_MESSAGE,
  STAGNANT_TOOL_CALLS_FALLBACK_MESSAGE,
  LENGTH_TRUNCATED_REASONING_MARKER,
  STREAM_TRUNCATED_REASONING_MARKER,
  MAX_TRUNCATED_REASONING_CHARS,
  type EmptyAssistantFallbackReason,
  resolveEmptyAssistantOutcome,
  resolveEmptyAssistantFallbackMessage,
  formatLengthTruncatedReasoningTail,
  formatStreamTruncatedReasoningTail,
  resolveTruncatedReasoningTailLog,
  hasAssistantVisibleOutput,
} from "./emptyAssistantRepair";
export {
  LocalLoopProgressGuard,
  createLocalLoopProgressGuard,
  resolveProgressGuardConfig,
  type ProgressGuardConfig,
  type ProgressGuardVerdict,
} from "./progressGuard";
export {
  pickAgentRuntimeInferenceOptions,
} from "./agentConfigOptions";
export {
  buildOpenAiCompatibleChatCompletionRequest,
  executeOpenAiCompatibleChatCompletion,
  parseOpenAiCompatibleChatCompletionResponse,
  parseOpenAiCompatibleResponsesResponse,
  readOpenAiCompatibleSseCompletion,
  readResponsesSseCompletion,
} from "./openAiCompatibleProvider";
export { resolveOpenAiCompatibleProviderConfig } from "./openAiCompatibleProviderConfig";
export {
  buildProviderAuthHeaders,
  buildProviderExecutionPlan,
  createBrokerApiKeyRefResolver,
  resolveAgentProviderMode,
  resolveAgentRuntimeLocation,
  resolveCredentialFromBroker,
  resolveProviderTransportDecision,
} from "./providerResolution";
export type { CredentialBroker, CredentialRef } from "./credentialBroker";
export { assertCredentialRef } from "./credentialBroker";
export {
  createFileCredentialBroker,
  getApiKeyCredentialPath,
  getApiKeyCredentialsDir,
} from "./fileCredentialBroker";
export {
  createDefaultSecurityRunner,
  createMacOsKeychainCredentialBroker,
  credentialRefToMacOsKeychainService,
  MACOS_KEYCHAIN_ACCOUNT,
  MACOS_KEYCHAIN_SERVICE_PREFIX,
  SECURITY_ITEM_NOT_FOUND_EXIT,
} from "./macOsKeychainCredentialBroker";
export type {
  CreateMacOsKeychainCredentialBrokerOptions,
  SecurityRunner,
  SecurityRunnerResult,
} from "./macOsKeychainCredentialBroker";
export {
  buildWindowsCredentialPowerShellArgs,
  createDefaultWindowsCredentialRunner,
  createWindowsCredentialManagerBroker,
  credentialRefToWindowsCredentialTarget,
  WIN_ERROR_NOT_FOUND,
  WINDOWS_CREDENTIAL_MANAGER_SCRIPT,
  WINDOWS_CREDENTIAL_TARGET_PREFIX,
  WINDOWS_CREDENTIAL_USERNAME,
} from "./windowsCredentialManagerBroker";
export type {
  CreateWindowsCredentialManagerBrokerOptions,
  WindowsCredentialRunner,
  WindowsCredentialRunnerResult,
} from "./windowsCredentialManagerBroker";
export {
  createDesktopHostCredentialBroker,
  createDesktopProviderCredentialBroker,
} from "./desktopHostCredentialBroker";
export type {
  CreateDesktopHostCredentialBrokerOptions,
  DesktopCredentialStoreMode,
} from "./desktopHostCredentialBroker";
export {
  createFileSourceRegistry,
  getSourceRegistryPath,
} from "./sourceRegistry";
export type {
  SourceKind,
  SourceRecord,
  SourceRegistry,
  SourceStatus,
} from "./sourceRegistry";
export {
  applyAgentSecretMigrationUpdates,
  buildAgentApiKeyCredentialRef,
  migrateAgentSecrets,
} from "./migrateAgentSecrets";
export type {
  AgentSecretFields,
  AgentSecretMigrationResult,
  AgentSecretMigrationUpdates,
  CredentialMigrationStatus,
} from "./migrateAgentSecrets";
export {
  buildPlatformChatCompletionRequest,
  canUsePlatformChatProvider,
  executePlatformChatCompletion,
  executePlatformChatCompletionWithFallback,
  hasDirectOpenAiCompatibleProvider,
  parsePlatformChatCompletionData,
  parsePlatformChatCompletionResponse,
  readPlatformChatSseCompletion,
  resolvePlatformChatProviderConfig,
  shouldUsePlatformChatProvider,
} from "./platformChatProvider";
export { resolveAgentRuntimeDecision } from "./runtimeDecision";
export { buildAgentRuntimeDecisionInput } from "./runtimeFacts";
export {
  buildAgentRuntimeAgentLookupKeys,
  shouldFetchAgentRuntimeRecordRemotely,
} from "./agentRecordKeys";
export {
  DEFAULT_AGENT_THREAD_MAX_CONCURRENT,
  decideAgentThreadAdmission,
  normalizeAgentThreadMaxConcurrent,
  resolveAgentThreadMaxConcurrent,
} from "./agentThreadAdmission";
export {
  AGENT_THREAD_ACTIVE_STATUSES,
  AGENT_THREAD_INDEX_PREFIX,
  AGENT_THREAD_KINDS,
  AGENT_THREAD_PRESENTATION_INTENTS,
  AGENT_THREAD_RECORD_PREFIX,
  AGENT_THREAD_STATUSES,
  AGENT_THREAD_TERMINAL_STATUSES,
  buildAgentThreadByAgentStatusIndexKey,
  buildAgentThreadByAgentStatusRange,
  buildAgentThreadKey,
  buildAgentThreadUserRange,
  buildChildAgentThreadRelations,
  getAgentThreadListSection,
  getAgentThreadRootId,
  isAgentThreadActiveStatus,
  isAgentThreadTerminalStatus,
  isFutureAgentThread,
} from "./agentThread";
export { resolveAgentRuntimeConfigFromRecord } from "./agentRecordConfig";
export {
  agentRuntimeConfigFromDesktopSnapshot,
  assertDesktopAgentRuntimeTurnBodyHasNoRawSecrets,
  buildDesktopAgentRuntimeAgentConfigSnapshot,
  buildDesktopAgentRuntimeDialogHistorySnapshot,
  isDesktopSnapshotSensitivePropertyName,
  parseDesktopAgentRuntimeAgentConfigSnapshot,
  parseDesktopAgentRuntimeDialogHistorySnapshot,
  redactSensitiveJsonTree,
  sanitizeToolCallArguments,
  DESKTOP_AGENT_CONFIG_SNAPSHOT_FORBIDDEN_KEYS,
  DESKTOP_AGENT_CONFIG_SNAPSHOT_STRING_FIELDS,
  DESKTOP_TOOL_CALL_ARGUMENTS_MAX_CHARS,
} from "./desktopRequestSnapshot";
export type {
  DesktopAgentRuntimeAgentConfigSnapshot,
  DesktopAgentRuntimeDialogHistorySnapshot,
} from "./desktopRequestSnapshot";
export { dialogMessageRecordToAgentRuntimeMessage } from "./dialogMessageRecord";
export {
  buildAgentRuntimeDialogWritePlan,
  extractLastUserText,
  resolveFallbackDialogTitle,
} from "./dialogWritePlan";
export {
  buildDialogLocalRuntimeMetadata,
  readDialogOriginMetadata,
  type DialogLocalRuntimeMetadata,
  type DialogOriginMetadata,
} from "./dialogWritePlan";
export {
  createHybridRecordStore,
  shouldCacheHybridRemoteRecord,
  DEFAULT_HYBRID_READ_TIMEOUT_MS,
} from "./hybridRecordStore";
export {
  executeLocalToolWithPolicy,
  resolveLocalToolPolicy,
  runExecShellGates,
} from "./localToolPolicy";
export {
  buildToolParametersIndex,
  getAgentRuntimeToolParametersIndex,
  validateToolArguments,
  type ToolArgumentGateResult,
} from "./toolArgumentGate";
export {
  evaluateShellCommandPolicy,
  isDestructiveShellCommand,
} from "./shellCommandPolicy";
export {
  mergeAgentRuntimeToolPolicies,
  normalizeAgentRuntimeToolPolicy,
  normalizeRuntimeToolPolicyOverride,
  resolveCurrentRunRuntimeToolPolicy,
  resolveRequestedRuntimeToolNames,
  resolveEffectiveRuntimeToolPolicy,
  resolveLocalRuntimeEnvFromPolicy,
  resolveLocalWorkspaceExecutorOptionsFromPolicy,
} from "./runtimeToolPolicy";
export {
  DEFAULT_PRIVATE_NOLO_WORKSPACE_TOOLS,
  DEFAULT_SUBTASK_REFERENCE_NOLO_WORKSPACE_TOOLS,
  applyToolSurfaceConstraints,
  inferOwnerIdFromRuntimeAgentKey,
  isPublicRuntimeAgentRef,
  redactAgentRecordForWorkspaceTool,
  resolveRuntimeToolSurfaceForAgent,
  resolveRuntimeToolSurface,
} from "./runtimeToolSurface";
export {
  buildLocalWorkspaceOpenAiTools,
  buildLocalWorkspacePolicyToolNames,
  collapseLegacyProcessToolNames,
  LEGACY_PROCESS_SCHEMA_TOOL_NAMES,
  buildLocalWorkspaceToolset,
  createLocalWorkspaceToolExecutors,
} from "./localWorkspaceTools";
export {
  BWRAP_PROBE_TTL_MS,
  DEFAULT_HOSTED_SANDBOX_RESOURCE_LIMITS,
  DEFAULT_SANDBOX_TMPFS_SIZE_BYTES,
  SANDBOX_PATH,
  SANDBOX_RUNTIME_BIN_DIR,
  SANDBOX_SYSTEM_RO_BINDS,
  SANDBOX_TMP_DIR,
  SHELL_SANDBOX_ENV,
  SANDBOX_EGRESS_SOCKET,
  buildBwrapArgs,
  buildBwrapCommandPrefix,
  invalidateBwrapProbeCache,
  isShellSandboxEnabled,
  isShellSandboxExplicitlyDisabled,
  noteBwrapSpawnFailure,
  probeBwrap,
  probeBwrapCached,
  redactHostPaths,
  resetBwrapProbeCacheForTests,
  resetSandboxWarningsForTests,
  resolveHostRuntimeBinary,
  resolvePrlimitPath,
  resolveSandboxShadowTargets,
  resolveShellSandboxCommandPrefix,
  resolveShellSandboxPlan,
} from "./sandboxCommandPrefix";
export type {
  BwrapPrefixArgs,
  BwrapProbeResult,
  BwrapResourceLimits,
  BwrapRuntimeBinary,
  BwrapShadowTarget,
  BuildBwrapCommandPrefixArgs,
  ResolveShellSandboxPrefixArgs,
  SandboxProbe,
  SandboxShadowPlan,
  SandboxShadowResolver,
  ShellSandboxPlan,
} from "./sandboxCommandPrefix";
export {
  buildNoloWorkspaceCommandArgs,
  buildNoloWorkspaceOpenAiTools,
  buildNoloTableQueryRequest,
  clampNoloPositiveInteger,
  filterNoloWorkspaceToolNames,
  getNoloComparableUpdatedAt,
  getNoloDialogIdFromKey,
  getNoloSpaceContentKeys,
  isNoloWorkspaceToolName,
  noloPositiveIntegerString,
  noloStringArg,
  normalizeNoloDocReadArgs,
  normalizeNoloSpaceInput,
  NOLO_WORKSPACE_TOOL_NAMES,
  NOLO_WORKSPACE_TOOL_PROMPT,
  parseNoloWorkspaceToolArguments,
  resolveNoloDialogInput,
} from "./noloWorkspaceTools";
export type {
  NoloWorkspaceToolName,
} from "./noloWorkspaceTools";
export {
  buildLoadSkillExecutor,
  buildNoloWorkspaceCliToolExecutors,
  runNoloWorkspaceCliTool,
} from "./noloWorkspaceTools.node";
export {
  REMOTE_SKILL_LAYER_PATH,
  buildRemoteSkillLayerResolvers,
  parseRemoteSkillLayerHit,
} from "./remoteSkillLayerClient";
export type {
  RemoteSkillLayerName,
  RemoteSkillLayerPost,
  RemoteSkillLayerResolvers,
} from "./remoteSkillLayerClient";
export type {
  RemoteSkillLayerResolver,
  RemoteSkillLayers,
  RemoteSkillPreciseRef,
  RemoteSkillPreciseResolver,
} from "./noloWorkspaceTools.node";
export type {
  AgentRuntimeAgentConfig,
  AgentRuntimeDialogHistoryLoadResult,
  AgentRuntimeDialogHistorySource,
  AgentRuntimeDialogSummary,
  AgentRuntimeHostAdapter,
  AgentRuntimeCompleteOptions,
  AgentRuntimeProvider,
  AgentRuntimeProviderResolveOptions,
  AgentRuntimeSaveTurnInput,
  AgentRuntimeToolCallInput,
  AgentRuntimeToolResult,
} from "./hostAdapter";
export type {
  LocalAgentTurnInput,
  LocalAgentTurnResult,
} from "./localLoop";
export type {
  HybridRecordKvDb,
  HybridRecordStore,
} from "./hybridRecordStore";
export type {
  LocalToolPolicyDecision,
} from "./localToolPolicy";
export type {
  OpenAiCompatibleProviderConfig,
} from "./openAiCompatibleProvider";
export type {
  PlatformChatProviderConfig,
} from "./platformChatProvider";
export type {
  RuntimeToolSurfaceHost,
  RuntimeToolSurfaceNames,
  ToolSurfaceConstraints,
  RuntimeToolSurfaceForAgentInput,
  RuntimeToolSurfaceInput,
  RuntimeToolSurfaceResult,
  RuntimeToolSurfaceVisibility,
} from "./runtimeToolSurface";
export type {
  AgentThreadAdmissionAgentConfig,
  AgentThreadAdmissionConfig,
  AgentThreadAdmissionDecision,
} from "./agentThreadAdmission";
export type {
  AgentThread,
  AgentThreadActiveStatus,
  AgentThreadEvidence,
  AgentThreadKind,
  AgentThreadListSection,
  AgentThreadPresentationIntent,
  AgentThreadRuntimeCheckpoint,
  PinnedSkillRef,
  AgentThreadSchedule,
  AgentThreadStatus,
  AgentThreadSubjectRef,
  AgentThreadTerminalStatus,
} from "./agentThread";
export type {
  AgentRuntimeChatMessage,
  AgentRuntimeDecision,
  AgentRuntimeDecisionInput,
  AgentRuntimeHost,
  AgentRuntimeMessageContent,
  AgentRuntimeMode,
  AgentRuntimeRequestedMode,
  AgentRuntimeResult,
  AgentRuntimeOutputBlock,
  AgentRuntimeToolPolicy,
  AgentRuntimeToolCall,
  AgentRuntimeWorkspaceMode,
  LocalTurnInjection,
  RuntimeProviderFailure,
} from "./types";
export {
  assertCloudGrantAllowed,
  createCloudCredentialGrant,
  uploadCloudCredentialGrant,
} from "./cloudCredentialGrant";
export type {
  ContextBlockCacheScope,
  ContextBlockScope,
} from "./contextBlockScope";
export { normalizeContextBlockScopes } from "./contextBlockScope";
export type {
  CloudCredentialGrant,
  CloudCredentialGrantStatus,
  AssertCloudGrantAllowedInput,
  CreateCloudCredentialGrantInput,
} from "./cloudCredentialGrant";

export type {
  CapabilityExecutionContext,
  ExecutableCapability,
  OpenAiCompatibleTool,
  ExecShellInput,
} from "./capabilities";
export {
  buildExecShellToolDefinition,
  normalizeExecShellInput,
  invokeCapability,
  BUILTIN_CAPABILITIES,
} from "./capabilities";

export { createDevinProvider } from "./devin/devinProvider";
export { readDevinUpstreamFailure, type DevinUpstreamFailure } from "./devin/devinProvider";
export { isDevinOAuthAgent } from "./devinOAuth";


// Protocol-only RunGrant API. Runtime enforcement is intentionally not wired here.
export { normalizeAgentRunGrant } from "./runGrant";
export type {
  AgentRunGrant,
  AgentRunGrantMachinePermissionPolicy,
  AgentRunGrantTargetSource,
  AgentRunGrantTriggerOrigin,
  AgentRunGrantWorkspaceScope,
} from "./runGrant";

// Backend-neutral execution contract; no runtime route changes.
export {
  OWNER_ORIGIN_EXECUTION_VERSION,
  validateOwnerOriginExecution,
  validateOwnerOriginServerCapability,
  validateOwnerOriginBinding,
  projectOwnerModelChannelSummary,
  projectToolExecutionLocation,
  OWNER_ROUTE_VERSION_HEADER,
  OWNER_ROUTE_REQUEST_ID_HEADER,
  verifyOwnerRouteAck,
} from "./ownerOriginExecution";
export type {
  OwnerOriginIdentity,
  OwnerRequiredModelRoute,
  OwnerOriginExecution,
  OwnerOriginErrorCode,
  OwnerOriginValidation,
  OwnerOriginServerCapability,
  ToolExecutionLocation,
  OwnerModelChannelSummary,
  OwnerOriginExecutionSummary,
  OwnerRouteAck,
} from "./ownerOriginExecution";
export { EXECUTION_BACKEND_KINDS, buildExecutionTicket, executionBackendCanSatisfy } from "./executionBackend";
export type { ExecutionBackend, ExecutionTicket, ExecutionLease, ExecutionRequest, ExecutionEvent, ExecutionResult, ExecutionBackendDescriptor, ExecutionBackendCapabilities, ExecutionCapabilityRealization, ExecutionClass, ExecutionReleaseReason } from "./executionBackend";

export {
  DEFAULT_SUBTASK_SOFT_BUDGET_MILESTONE_1_TOOL_CALLS,
  DEFAULT_SUBTASK_SOFT_BUDGET_MILESTONE_2_TOOL_CALLS,
  SUBTASK_SOFT_BUDGET_MILESTONE_1_PREFIX,
  SUBTASK_SOFT_BUDGET_MILESTONE_2_PREFIX,
  buildSubtaskSoftBudgetMilestone1Prompt,
  buildSubtaskSoftBudgetMilestone2Prompt,
  createSubtaskSoftBudgetAdvisor,
  resolveDispatchedSubtaskBudget,
  resolveSubtaskBudgetLimits,
  type SoftBudgetAdvisor,
  type SubtaskBudgetLimits,
  type SubtaskSoftBudgetAdvisorOptions,
  type SubtaskSoftBudgetAdvisorState,
  type SubtaskSoftBudgetAdvisory,
  type SubtaskSoftBudgetConfig,
  type SubtaskSoftBudgetMilestoneLevel,
} from "./subtaskBudget";

export { withConfidentialBwrapShell } from "./workspaceShell";
