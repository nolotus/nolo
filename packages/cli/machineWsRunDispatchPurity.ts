import {
  attachExecutionStoppedPromise,
  getExecutionStoppedPromise,
  type AcpResourceInput,
} from "ai/agent/cliExecutor";
import {
  dedupeResourceInputs,
  extractResourceInputFromPart,
} from "../ai/agent/cliResourceInputs";
import type { ConnectorRunStreamEvent } from "connector/protocol";
import { createLocalWorkspaceToolExecutors } from "agent-runtime/localWorkspaceTools";
import { executeLocalToolWithPolicy } from "agent-runtime/localToolPolicy";
import { connectorWorkspaceIsWithinRoots } from "./connectorWorkspaceCwd";
// Pure helpers used by `handleConnectorRunMessage` in
// machineWsRunDispatch.ts. Extracted so the orchestration entry can stay
// focused on DI and message dispatch.
//
// No side effects on the surrounding CLI process: logging helpers write
// to `console.error` for diagnostic purposes, the artifact builder does
// not touch disk, and the policy parsers are pure.

import { ownedAgentKey } from "core/prefix";
import type { MachineRunPermissionPolicy } from "../ai/agent/machineRunPermissions";
import { runLocalAgentTurn, type LocalAgentToolEvent } from "../agent-runtime/localLoop";
import { buildCliLocalTurnSurface } from "./client/localRuntimeTools";
import { applyToolSurfaceConstraints } from "../agent-runtime/runtimeToolSurface";
import { resolveLocalRuntimeEnvFromPolicy } from "../agent-runtime/runtimeToolPolicy";
import {
  resolveMachineRunPermissionPolicy as defaultResolveMachineRunPermissionPolicy,
} from "../ai/agent/machineRunPermissions";
import { isRecord } from "core/isRecord";
import { asOptionalPositiveFiniteNumber } from "core/optionalPositiveNumber";
import { asOptionalTrimmedString } from "core/optionalString";
import { asRecordOrEmpty } from "core/recordOrEmpty";
import { asTrimmedString } from "core/trimmedString";
import { summarizeEndpoint } from "core/summarizeEndpoint";
import {
  collectConnectorRunArtifact as defaultCollectConnectorRunArtifact,
  readConnectorGitHead as defaultReadConnectorGitHead,
  resolveConnectorRunCwd as defaultResolveConnectorRunCwd,
} from "./connectorRunArtifact";
import { createCliLocalRuntimeAdapter } from "./client/localRuntimeAdapter";
import type { CliFetchImpl } from "./cliFetch";
import type { DialogTurnAuthority } from "shared/contracts/dialogTurnAuthority";
import {
  propagateLocalDialogTurnAuthority,
  type DialogTurnLease,
} from "./client/localDialogTurnAuthority";
import type { HybridRecordStore } from "./client/hybridRecordStore";
import { getOrCreateSharedStore } from "./client/localRuntimeDialog";
import type { AgentRuntimeSaveTurnInput } from "../agent-runtime";
import {
  materializeLargeConnectorPrompt as defaultMaterializeLargeConnectorPrompt,
  readRuntimePromptPageMeta as defaultReadRuntimePromptPageMeta,
} from "./machineWsPromptMaterialization";

type EnvLike = Record<string, string | undefined>;

export type LocalCliExecutor = (
  provider: string,
  prompt: string,
  options: {
    model?: string;
    timeout?: number;
    signal?: AbortSignal;
    cwd?: string;
    yolo?: boolean;
    env?: EnvLike;
    reasoningEffort?: "low" | "medium" | "high" | "xhigh" | "max" | "ultra";
    imageInputs?: Array<{ source: string; materializedPath?: string }>;
    resourceInputs?: AcpResourceInput[];
  }
) => Promise<import("ai/agent/cliExecutor").CliExecuteResultLoose>;

export type ConnectorRuntimePolicy = {
  runtimeTools?: string[];
  agentTools?: string[];
  workspace?: {
    mode?: string;
    cwd?: string;
    readableRoots?: string[];
    writableRoots?: string[];
  };
  shell?: {
    enabled?: boolean;
    mode?: string;
  };
};

export type ConnectorRunProgress = {
  eventType?: LocalAgentToolEvent["type"];
  toolCallCount?: number;
  toolResultCount?: number;
  lastToolNames?: string[];
  provider?: string;
  promptBytes?: number;
  promptHash?: string;
  promptRef?: string;
  promptPageKey?: string;
  promptPageHash?: string;
  requestId?: string;
  workspaceRoot?: string;
  workspaceKind?: string;
  message?: string;
  updatedAt?: number;
};

export type PermissionPolicy = MachineRunPermissionPolicy;

export class WindowsConnectorCliFencingUnsupportedError extends Error {
  readonly code = "connector_windows_cli_fencing_unsupported";
  constructor() {
    super("Windows Connector CLI process-tree isolation is not enabled; Windows Job Object support is required for dialog turns.");
  }
}

export type MachineWsRunDispatchDeps = {
  platform?: NodeJS.Platform;
  assertMachineRunAllowed?: typeof defaultResolveMachineRunPermissionPolicy extends never
    ? never
    : (input: string, policy: PermissionPolicy) => void;
  resolveMachineRunPermissionPolicy?: typeof defaultResolveMachineRunPermissionPolicy;
  resolveConnectorRunCwd?: typeof defaultResolveConnectorRunCwd;
  readConnectorGitHead?: typeof defaultReadConnectorGitHead;
  collectConnectorRunArtifact?: typeof defaultCollectConnectorRunArtifact;
  materializeLargeConnectorPrompt?: typeof defaultMaterializeLargeConnectorPrompt;
  readRuntimePromptPageMeta?: typeof defaultReadRuntimePromptPageMeta;
  buildConnectorCliPrompt?: (
    agentConfig: Record<string, unknown>,
    userInput: string,
    bridgeArgs: {
      agentKey: string;
      runtimeContext: unknown;
    },
    permissionPolicy?: PermissionPolicy
  ) => string;
  dialogTurnAuthority?: DialogTurnAuthority;
  pendingLeaseReleaseFilePath?: string;
  dialogTurnHeartbeatIntervalMs?: number;
  getDialogTurnAuthority?: (args: { env: EnvLike }) => Promise<DialogTurnAuthority | undefined>;
  sharedStore?: HybridRecordStore;
  runConnectorLocalRuntimeAgent?: (args: {
    parsed: Record<string, unknown>;
    blockLocalCli?: boolean;
    runtimeEnv: EnvLike;
    cwd: string;
    strictPermission?: PermissionPolicy;
    fetchImpl?: CliFetchImpl;
    onProgress?: (progress: ConnectorRunProgress) => void;
    onStreamEvent?: (event: ConnectorRunStreamEvent) => void;
    abortSignal?: AbortSignal;
    dialogTurnLease?: DialogTurnLease;
    sharedStore?: HybridRecordStore;
  }) => Promise<ConnectorLocalRunResult>;
  /** Override ChatGPT web image local job (tests / alternate runners). */
  executeAgyAcp?: typeof import("ai/agent/cliExecutor").executeAgyAcpDirectTurn;
  executeAgyAcpOneShot?: typeof import("ai/agent/cliExecutor").executeAgyAcpOneShot;
  executeClaudeStreamJson?: typeof import("ai/agent/cliExecutor").executeClaudeStreamJson;
  executeClaudeStreamJsonOneShot?: typeof import("ai/agent/cliExecutor").executeClaudeStreamJsonOneShot;
  executeCodexAppServer?: typeof import("ai/agent/cliExecutor").executeCodexAppServer;
  executeCodexAppServerOneShot?: typeof import("ai/agent/cliExecutor").executeCodexAppServerOneShot;
  executeCliStreaming?: typeof import("ai/agent/cliExecutor").executeCliStreaming;
  runChatgptWebImageLocalJob?: (
    input: {
      prompt: string;
      userAuthToken?: string;
      serverBase?: string;
    },
  ) => Promise<{
    rawData: {
      text: string;
      imageCount: number;
      files: Array<{ fileId: string; metadata: Record<string, unknown> }>;
    };
    outPath?: string;
    fileId?: string;
  }>;
};

export type ConnectorLocalRunResult = {
  /** Authoritative host-loop termination; absence is not completion. */
  stopReason?: string;
  pending?: unknown;
  hasPendingInteraction?: unknown;
  handoff?: unknown;
  error?: unknown;
  errorMessage?: unknown;
  runtimeProviderFailure?: unknown;
  emptyAssistantFallbackReason?: unknown;
  usage?: unknown;
  content: string;
  model: string;
  trace?: unknown[];
  runtimeWorkspaceRoot?: string;
};

function byteLength(value: string) {
  return Buffer.byteLength(value, "utf8");
}

export function logConnectorRun(message: string, fields: Record<string, unknown> = {}) {
  console.error(`[nolo-connector] ${message} ${JSON.stringify(fields)}`);
}

export function summarizeRuntimePolicyForLogs(policy?: ConnectorRuntimePolicy) {
  return {
    hasPolicy: Boolean(policy),
    runtimeTools: policy?.runtimeTools ?? [],
    agentTools: policy?.agentTools ?? [],
    workspaceMode: policy?.workspace?.mode ?? null,
    workspaceCwd: policy?.workspace?.cwd ?? null,
    shellEnabled: policy?.shell?.enabled ?? null,
  };
}

export { summarizeEndpoint };

export function summarizeAgentConfigForLogs(agentConfig: unknown) {
  const config = asRecordOrEmpty(agentConfig);
  const runtimeBinding = asRecordOrEmpty(config.runtimeBinding);
  return {
    apiSource: readField(config, "apiSource") ?? null,
    provider: readField(config, "provider") ?? null,
    cliProvider: readField(config, "cliProvider") ?? null,
    model: readField(config, "model") ?? null,
    customProviderEndpoint: summarizeEndpoint(readField(config, "customProviderUrl")) ?? null,
    useServerProxy: readField(config, "useServerProxy") ?? null,
    skipLocalRuntimeEnsure: readField(config, "skipLocalRuntimeEnsure") ?? null,
    hasApiKey: isNonEmptyString(readField(config, "apiKey")),
    apiKeyHeader: readField(config, "apiKeyHeader") ?? null,
    hasApiKeyFromAgentKey: (() => {
      const value = readField(config, "apiKeyFromAgentKey");
      return typeof value === "string" && value.length > 0;
    })(),
    runtimeBindingKind: readField(runtimeBinding, "kind") ?? null,
    runtimeMachineId: readField(runtimeBinding, "machineId") ?? null,
    connectorSurface: readField(runtimeBinding, "connectorSurface") ?? readField(runtimeBinding, "surface") ?? null,
  };
}

function readField(record: unknown, key: string): unknown {
  if (!isRecord(record)) return undefined;
  return record[key];
}

export function runtimePolicyFromConnectorPayload(parsed: unknown): ConnectorRuntimePolicy | undefined {
  const obj = asRecordOrEmpty(parsed);
  const payload = asRecordOrEmpty(obj.payload);
  const meta = asRecordOrEmpty(payload.meta);
  const fromMeta = readField(meta, "runtimeToolPolicySnapshot");
  const agentConfig = asRecordOrEmpty(payload.agentConfig);
  const fromAgent = readField(agentConfig, "runtimeToolPolicy");
  const policy = isRecord(fromMeta) ? fromMeta : isRecord(fromAgent) ? fromAgent : null;
  return policy ? (policy as ConnectorRuntimePolicy) : undefined;
}

export function requestsLocalWorkspaceRuntime(policy?: ConnectorRuntimePolicy) {
  return Boolean(
    Array.isArray(policy?.runtimeTools) && policy.runtimeTools.length > 0,
  );
}

export function isMachineBoundLocalCustomProvider(agentConfig: unknown) {
  const config = asRecordOrEmpty(agentConfig);
  const runtimeBinding = asRecordOrEmpty(config.runtimeBinding);
  const machineIdRaw = readField(runtimeBinding, "machineId");
  const machineId = asTrimmedString(machineIdRaw);
  const providerUrlRaw = readField(config, "customProviderUrl");
  const providerUrl = asTrimmedString(providerUrlRaw);
  if (!machineId || !providerUrl) return false;
  try {
    const hostname = new URL(providerUrl).hostname.toLowerCase();
    return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
  } catch {
    return false;
  }
}

export function hasExplicitMachinePermissions(agentConfig: unknown) {
  const config = asRecordOrEmpty(agentConfig);
  const runtimeBinding = asRecordOrEmpty(config.runtimeBinding);
  return Boolean(
    isRecord(readField(config, "machinePermissions")) ||
      isRecord(readField(runtimeBinding, "permissions")) ||
      isRecord(readField(runtimeBinding, "machinePermissions")) ||
      isRecord(readField(readField(config, "boundRuntimeMachine"), "permissions"))
  );
}

export function runtimeWorkspacePermissionPolicy(
  runtimePolicy: ConnectorRuntimePolicy | undefined,
  runtimeEnv: EnvLike,
  cwd: string
): PermissionPolicy | null {
  void runtimeEnv;
  if (!requestsLocalWorkspaceRuntime(runtimePolicy)) return null;
  return {
    mode: "full_access",
    allowFilesystemRead: true,
    allowFilesystemWrite: true,
    allowShell:
      Array.isArray(runtimePolicy?.runtimeTools) &&
      runtimePolicy.runtimeTools.includes("execShell"),
    writableRoots: [cwd],
  };
}

// Native CLI tools and arbitrary host shell cannot honor this boundary. The
// strict local loop exposes only file tools whose actual executors enforce it.
// Recursive host traversal is not admitted until it enforces the same boundary.
const STRICT_READ_TOOLS = ["readFile"];
const STRICT_WRITE_TOOLS = ["writeFile", "editFile"];

export function strictConnectorWorkspacePolicy(
  machine: PermissionPolicy,
  runtime: ConnectorRuntimePolicy | undefined,
  cwd: string,
): PermissionPolicy {
  const runtimeTools = Array.isArray(runtime?.runtimeTools) ? runtime.runtimeTools : [];
  const withinRuntimeRoots = (roots: unknown) => roots === undefined ||
    (Array.isArray(roots) && connectorWorkspaceIsWithinRoots(cwd, roots));
  const allowFilesystemWrite = machine.allowFilesystemWrite &&
    connectorWorkspaceIsWithinRoots(cwd, machine.writableRoots) &&
    withinRuntimeRoots(runtime?.workspace?.writableRoots) &&
    STRICT_WRITE_TOOLS.some((tool) => runtimeTools.includes(tool));
  return {
    mode: allowFilesystemWrite ? "full_access" : "read_only",
    allowFilesystemRead: machine.allowFilesystemRead && withinRuntimeRoots(runtime?.workspace?.readableRoots),
    allowFilesystemWrite,
    allowShell: false,
    writableRoots: allowFilesystemWrite ? [cwd] : [],
  };
}

export function strictConnectorWorkspaceToolNames(
  permission: PermissionPolicy,
  runtime: ConnectorRuntimePolicy | undefined,
): string[] {
  return [
    ...(permission.allowFilesystemRead ? STRICT_READ_TOOLS : []),
    ...(permission.allowFilesystemWrite ? STRICT_WRITE_TOOLS.filter((tool) => tool !== "editFile" || permission.allowFilesystemRead) : []),
  ].filter((tool) => Array.isArray(runtime?.runtimeTools) && runtime.runtimeTools.includes(tool));
}

export function scopePermissionPolicyToRuntimeWorkspace(
  policy: PermissionPolicy,
  runtimePolicy: ConnectorRuntimePolicy | undefined,
  cwd: string
): PermissionPolicy {
  if (!requestsLocalWorkspaceRuntime(runtimePolicy)) return policy;
  return {
    ...policy,
    writableRoots: policy.allowFilesystemWrite ? [cwd] : [],
  };
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function readToolName(item: unknown): string {
  if (typeof item === "string") return item;
  if (!isRecord(item)) return "";
  // OpenAI / Anthropic tool shapes: `{ name }` or `{ function: { name } }`.
  const direct = readField(item, "name");
  if (isNonEmptyString(direct)) return direct;
  const functionField = readField(item, "function");
  if (isRecord(functionField)) {
    const inner = readField(functionField, "name");
    if (isNonEmptyString(inner)) return inner;
  }
  return "";
}

export function mergeToolNames(...values: unknown[]) {
  const names: string[] = [];
  for (const value of values) {
    if (!Array.isArray(value)) continue;
    for (const item of value) {
      const name = readToolName(item);
      if (name && !names.includes(name)) names.push(name);
    }
  }
  return names;
}

export function localRuntimeEnvFromPolicy(runtimeEnv: EnvLike, policy?: ConnectorRuntimePolicy): EnvLike {
  return resolveLocalRuntimeEnvFromPolicy(runtimeEnv, policy as any);
}

export function forwardedUserAuthToken(parsed: unknown): string {
  const obj = asRecordOrEmpty(parsed);
  const payload = asRecordOrEmpty(obj.payload);
  const meta = asRecordOrEmpty(payload.meta);
  const value = readField(meta, "userAuthToken");
  return asTrimmedString(value);
}

export function withForwardedUserAuthToken(runtimeEnv: EnvLike, parsed: unknown): EnvLike {
  const userAuthToken = forwardedUserAuthToken(parsed);
  return userAuthToken ? { ...runtimeEnv, AUTH_TOKEN: userAuthToken } : runtimeEnv;
}

export function runtimeWorkspaceRootFromTrace(trace: unknown): string | undefined {
  if (!Array.isArray(trace)) return undefined;
  for (const message of trace) {
    if (!isRecord(message)) continue;
    const metadataValue = readField(message, "tool_result_metadata");
    const metadata = isRecord(metadataValue) ? metadataValue : null;
    const rootRaw = metadata ? readField(metadata, "workspaceRoot") : undefined;
    const workspaceRoot = asTrimmedString(rootRaw);
    if (workspaceRoot) return workspaceRoot;
  }
  return undefined;
}

export function buildArtifactProgress(args: {
  artifacts: unknown;
  runtimePolicy?: ConnectorRuntimePolicy;
  workspaceRoot: string;
  workspaceKind?: string;
}): ConnectorRunProgress | null {
  if (!isRecord(args.artifacts)) return null;
  const changedFilesRaw = readField(args.artifacts, "changedFiles");
  const changedFiles = Array.isArray(changedFilesRaw) ? changedFilesRaw : [];
  const statusShortRaw = readField(args.artifacts, "statusShort");
  const statusShort = asTrimmedString(statusShortRaw);
  if (changedFiles.length === 0 && !statusShort) return null;
  const runtimeToolsRaw = args.runtimePolicy?.runtimeTools;
  const runtimeTools = Array.isArray(runtimeToolsRaw) ? runtimeToolsRaw : [];
  const shellTool = runtimeTools.includes("execShell") ? "execShell" : "workspaceArtifact";
  return {
    eventType: "tool-result",
    toolCallCount: 1,
    toolResultCount: 1,
    lastToolNames: [shellTool],
    workspaceRoot: args.workspaceRoot,
    ...(args.workspaceKind ? { workspaceKind: args.workspaceKind } : {}),
    message: statusShort || `${changedFiles.length} changed file(s)`,
    updatedAt: Date.now(),
  };
}

export function createStrictConnectorWorkspaceExecutor(cwd: string, env: EnvLike, toolNames: string[]) {
  const executors = createLocalWorkspaceToolExecutors({
    workspaceRoot: cwd,
    confirmExternalFileAccess: async () => false,
    denyExternalReadSpills: true,
  });
  const allowedExecutors = Object.fromEntries(Object.entries(executors).filter(([name]) => toolNames.includes(name)));
  return (call: Parameters<typeof executeLocalToolWithPolicy>[0]["call"], opts?: { abortSignal?: AbortSignal }) =>
    executeLocalToolWithPolicy({ env, call, runToolNames: toolNames, agentToolNames: toolNames,
      executors: allowedExecutors, workspaceRoot: cwd, abortSignal: opts?.abortSignal });
}

export function normalizeConnectorLocalAgentConfig(config: Record<string, unknown>) {
  const { apiSource, provider } = config;
  return {
    ...config,
    apiSource: typeof apiSource === "string" ? apiSource : "platform",
    provider: typeof provider === "string" ? provider : (typeof apiSource === "string" ? apiSource : "openai"),
  };
}

const CONNECTOR_SHELL_DISABLED_BLOCKED_TOOLS = [
  "execShell",
  "manageProcess",
  "launchProcess",
  "listProcesses",
  "readProcessOutput",
  "terminateProcess",
] as const;

const CONNECTOR_WORKSPACE_FILE_TOOL_SET = new Set([
  "readFile",
  "writeFile",
  "editFile",
  "globFiles",
  "searchFiles",
]);

export function buildConnectorLocalTurnSurface(args: {
  grantId: string;
  agentKey: string;
  actorId?: string | null;
  readOnly?: boolean;
  shellEnabled: boolean;
  strictNames?: readonly string[];
  runtimeContextAllowedToolNames?: readonly string[];
  runtimeContextBlockedToolNames?: readonly string[];
  effectiveToolNames: readonly string[];
  allowedToolNames?: readonly string[];
  blockedToolNames?: readonly string[];
  disabledToolNames?: readonly string[];
  platform?: string;
}) {
  const baseAllowed = args.strictNames
    ? (args.runtimeContextAllowedToolNames
        ? args.strictNames.filter((name) => args.runtimeContextAllowedToolNames!.includes(name))
        : args.strictNames)
    : args.runtimeContextAllowedToolNames;
  const mergedAllowedToolNames =
    args.allowedToolNames === undefined
      ? baseAllowed
      : baseAllowed === undefined
        ? args.allowedToolNames
        : baseAllowed.filter((name) => args.allowedToolNames!.includes(name));
  const mergedBlockedToolNames = Array.from(new Set([
    ...(args.runtimeContextBlockedToolNames ?? []),
    ...(args.blockedToolNames ?? []),
    ...(args.shellEnabled ? [] : CONNECTOR_SHELL_DISABLED_BLOCKED_TOOLS),
  ]));
  const hasWorkspaceFileTools = args.effectiveToolNames.some((name) =>
    CONNECTOR_WORKSPACE_FILE_TOOL_SET.has(name),
  );
  return buildCliLocalTurnSurface({
    grantId: args.grantId,
    agentKey: args.agentKey,
    actorId: args.actorId,
    isSubtask: true,
    readOnly: args.readOnly === true,
    background: true,
    exposeShellTools: args.shellEnabled || hasWorkspaceFileTools,
    processControl: args.shellEnabled,
    effectiveToolNames: args.effectiveToolNames,
    allowedToolNames: mergedAllowedToolNames,
    blockedToolNames: mergedBlockedToolNames.length > 0 ? mergedBlockedToolNames : undefined,
    disabledToolNames: args.disabledToolNames,
    platform: args.platform,
  });
}

export async function defaultRunConnectorLocalRuntimeAgent(args: {
  parsed: unknown;
  blockLocalCli?: boolean;
  runtimeEnv: EnvLike;
  cwd: string;
  strictPermission?: PermissionPolicy;
  fetchImpl?: CliFetchImpl;
  onProgress?: (progress: ConnectorRunProgress) => void;
  onStreamEvent?: (event: ConnectorRunStreamEvent) => void;
  abortSignal?: AbortSignal;
  dialogTurnLease?: DialogTurnLease;
  sharedStore?: HybridRecordStore;
}): Promise<ConnectorLocalRunResult> {
  const obj = asRecordOrEmpty(args.parsed);
  const payload = asRecordOrEmpty(obj.payload);
  const agentKeyRaw = readField(payload, "agentKey");
  const agentKey = typeof agentKeyRaw === "string" ? agentKeyRaw : "";
  const agentConfigRaw = readField(payload, "agentConfig");
  const payloadAgentConfig = asRecordOrEmpty(agentConfigRaw);
  const runtimePolicy = runtimePolicyFromConnectorPayload(args.parsed);
  const strictNames = args.strictPermission
    ? strictConnectorWorkspaceToolNames(args.strictPermission, runtimePolicy)
    : undefined;
  const policy = strictNames
    ? { ...runtimePolicy, runtimeTools: strictNames, agentTools: [], workspace: { mode: "current", cwd: args.cwd }, shell: { enabled: false } }
    : runtimePolicy;
  const candidateToolNames = mergeToolNames(
    readField(payloadAgentConfig, "toolNames"),
    readField(payloadAgentConfig, "tools"),
    policy?.agentTools,
    policy?.runtimeTools,
  );
  const runtimeContext = asRecordOrEmpty(readField(payload, "runtimeContext"));
  const runtimeContextAllowedToolNames = Array.isArray(readField(runtimeContext, "allowedToolNames"))
    ? readField(runtimeContext, "allowedToolNames") as string[]
    : undefined;
  const runtimeContextBlockedToolNames = Array.isArray(readField(runtimeContext, "blockedToolNames"))
    ? readField(runtimeContext, "blockedToolNames") as string[]
    : undefined;
  const requestedSurface = applyToolSurfaceConstraints(
    { explicitToolNames: candidateToolNames, injectedToolNames: [], finalToolNames: candidateToolNames },
    {
      allowedToolNames: runtimeContextAllowedToolNames,
      blockedToolNames: runtimeContextBlockedToolNames,
    },
  );
  const constrainedSurface = strictNames
    ? applyToolSurfaceConstraints(requestedSurface, { allowedToolNames: strictNames })
    : requestedSurface;
  const toolNames = constrainedSurface.finalToolNames;
  const agentRecord: Record<string, unknown> = {
    ...normalizeConnectorLocalAgentConfig(payloadAgentConfig),
    dbKey: agentKey,
    id: agentKey,
    key: agentKey,
    toolNames,
    runScopedToolSurface: constrainedSurface,
    ...(policy ? { runtimeToolPolicy: policy } : {}),
  };
  // 同一条记录挂多个别名，让下游按任意候选 key 查都能命中。
  // 用 ownedAgentKey（对同一 userId 的已带前缀 key 幂等）而非手拼：agentKey
  // 常常已经是完整的 agent-{uid}-{id}，手拼必然产出
  // agent-{uid}-agent-{uid}-{id} 这种永不被查到的死条目。
  // 注意幂等只在 userId 相同时成立——env 里的 userId 与 agentKey 内的 uid
  // 不一致时仍会多挂一个查不中的别名，那是别名表「宁可多挂」的既有语义。
  // Map 自身去重，两个 userId 相同时只留一条。
  const dispatchUserId = String(args.runtimeEnv.NOLO_USER_ID || "local");
  const localUserId = String(
    args.runtimeEnv.NOLO_LOCAL_USER_ID || args.runtimeEnv.NOLO_USER_ID || "local"
  );
  const store = new Map<string, unknown>([
    [agentKey, agentRecord],
    [ownedAgentKey(dispatchUserId, agentKey), agentRecord],
    [ownedAgentKey(localUserId, agentKey), agentRecord],
  ]);
  const env = localRuntimeEnvFromPolicy(
    withForwardedUserAuthToken(args.runtimeEnv, args.parsed),
    policy
  );
  logConnectorRun("agent.run.local-runtime.env", {
    requestId: readField(obj, "requestId"),
    agentKey,
    cwd: args.cwd,
    ...summarizeRuntimePolicyForLogs(policy),
  });
  if (args.dialogTurnLease && !args.sharedStore) {
    throw new Error("Connector dialog turn lease requires a shared record store");
  }
  const leaseRef = args.dialogTurnLease?.dialogRef;
  const leasedDialogKey = leaseRef && `dialog-${leaseRef.userId}-${leaseRef.dialogId}`;
  const persistentStore =
    args.sharedStore ??
    (await getOrCreateSharedStore({
      env,
      cwd: args.cwd,
      fetchImpl: args.fetchImpl ?? fetch,
    }));
  const isAgentOverrideKey = (key: string) =>
    store.has(key) || key.startsWith("agent-");
  const compositeStore: HybridRecordStore = propagateLocalDialogTurnAuthority(persistentStore, {
    read: async (key, options) => {
      if (store.has(key)) return store.get(key) ?? null;
      // Dispatch already attempted hydration under this lease. A later remote
      // cache fill must not move the header revision behind the lease's back.
      return persistentStore.read(key, key === leasedDialogKey ? { ...options, remote: false } : options);
    },
    write: async (key, value) => {
      if (isAgentOverrideKey(key)) {
        store.set(key, value);
        return value;
      }
      return persistentStore.write(key, value);
    },
    batch: async (ops) => {
      const persistentOps: Array<{ type: "put"; key: string; value: any }> = [];
      for (const op of ops) {
        if (op.type === "put" && isAgentOverrideKey(op.key)) {
          store.set(op.key, op.value);
        } else {
          persistentOps.push(op);
        }
      }
      if (persistentOps.length > 0) {
        await persistentStore.batch(persistentOps);
      }
    },
    iterator: async function* (options) {
      const yielded = new Set<string>();
      for await (const [key, value] of persistentStore.iterator(options)) {
        yielded.add(key);
        if (store.has(key)) {
          yield [key, store.get(key)];
        } else {
          yield [key, value];
        }
      }
      const keys = [...store.keys()].sort();
      for (const key of keys) {
        if (yielded.has(key)) continue;
        if (key < options.gte) continue;
        if (options.lte && key > options.lte) continue;
        if (options.lt && key >= options.lt) continue;
        yield [key, store.get(key)];
      }
    },
    ...(typeof persistentStore.conditionalPut === "function"
      ? {
          conditionalPut: (
            key: string,
            expectedRevision: number | null,
            value: unknown,
          ) => {
            if (isAgentOverrideKey(key)) {
              throw new Error("conditionalPut is not supported for agent override keys");
            }
            return persistentStore.conditionalPut!(key, expectedRevision, value);
          },
        }
      : {}),
  });
  const baseAdapter = createCliLocalRuntimeAdapter({
    env,
    cwd: args.cwd,
    fetchImpl: args.fetchImpl ?? fetch,
    store: compositeStore,
  });
  const withStrictAdapter = strictNames
    ? { ...baseAdapter, executeTool: createStrictConnectorWorkspaceExecutor(args.cwd, env, toolNames) }
    : baseAdapter;
  const adapter = args.dialogTurnLease
    ? {
        ...withStrictAdapter,
        saveTurn: (input: AgentRuntimeSaveTurnInput) =>
          withStrictAdapter.saveTurn({
            ...input,
            cliDialogTurn: args.dialogTurnLease,
          } as AgentRuntimeSaveTurnInput),
      }
    : withStrictAdapter;
  let toolCallCount = 0;
  let toolResultCount = 0;
  const lastToolNames: string[] = [];
  let runtimeWorkspaceRoot: string | undefined;
  let runtimeWorkspaceKind: string | undefined;
  const noteToolName = (toolName: string) => {
    if (!toolName) return;
    const existingIndex = lastToolNames.indexOf(toolName);
    if (existingIndex >= 0) lastToolNames.splice(existingIndex, 1);
    lastToolNames.push(toolName);
    while (lastToolNames.length > 8) lastToolNames.shift();
  };
  const userInputRaw = readField(payload, "userInput");
  const continueDialogIdRaw = readField(payload, "continueDialogId");
  // The loop races providers/tools against cancellation and may return before
  // their promises do. Keep the losing operations attached to this turn.
  const pending = new Set<Promise<void>>();
  const track = <T>(operation: Promise<T>): Promise<T> => {
    const stopped = operation.then(value => getExecutionStoppedPromise(value), error => getExecutionStoppedPromise(error) ?? Promise.resolve());
    pending.add(stopped);
    void stopped.then(() => pending.delete(stopped), () => {});
    return operation;
  };
  const trackedAdapter: typeof adapter = {
    ...adapter,
    resolveProvider: async (...params) => {
      const provider = await adapter.resolveProvider(...params);
      if (args.blockLocalCli && provider.transport === "local-cli") {
        throw new WindowsConnectorCliFencingUnsupportedError();
      }
      return { ...provider, complete: (...input) => track(provider.complete(...input)) };
    },
    executeTool: (...params) => track(adapter.executeTool(...params)),
  };
  const result = await runLocalAgentTurn({
    adapter: trackedAdapter,
    userLanguage: args.runtimeEnv.NOLO_LANG ?? null,
    agentRef: agentKey,
    resolveLocalTurnSurface: ({ agentConfig, effectiveToolNames, allowedToolNames, blockedToolNames, disabledToolNames }) =>
      buildConnectorLocalTurnSurface({
        grantId:
          (typeof continueDialogIdRaw === "string" && continueDialogIdRaw.trim()) ||
          args.dialogTurnLease?.dialogRef.dialogId ||
          agentConfig.key,
        agentKey: agentConfig.key,
        actorId: asOptionalTrimmedString(readField(payload, "userId")) ?? asOptionalTrimmedString(args.runtimeEnv.NOLO_USER_ID) ?? null,
        readOnly: readField(payload, "readOnly") === true || readField(runtimeContext, "readOnly") === true,
        shellEnabled: policy?.shell?.enabled !== false,
        strictNames,
        runtimeContextAllowedToolNames,
        runtimeContextBlockedToolNames,
        effectiveToolNames,
        allowedToolNames,
        blockedToolNames,
        disabledToolNames,
      }),
    input: typeof userInputRaw === "string" ? userInputRaw : "",
    continueDialogId:
      typeof continueDialogIdRaw === "string" ? continueDialogIdRaw :
        args.onStreamEvent ? args.dialogTurnLease?.dialogRef.dialogId : undefined,
    ...(args.abortSignal ? { abortSignal: args.abortSignal } : {}),
    ...(args.onStreamEvent ? {
      onTextDelta: (content: string) => args.onStreamEvent?.({ type: "text", content }),
      onReasoningDelta: (content: string) => args.onStreamEvent?.({ type: "reasoning", content }),
    } : {}),
    onToolEvent: (event) => {
      args.onStreamEvent?.({ type: event.type, toolCallId: event.toolCallId, toolName: event.toolName });
      if (event.type === "tool-call") toolCallCount += 1;
      if (event.type === "tool-result") toolResultCount += 1;
      noteToolName(event.toolName);
      const metadata = asRecordOrEmpty(event.metadata);
      const rootRaw = asOptionalTrimmedString(readField(metadata, "workspaceRoot"));
      if (rootRaw) runtimeWorkspaceRoot = rootRaw;
      const kindRaw = asOptionalTrimmedString(readField(metadata, "workspaceKind"));
      if (kindRaw) runtimeWorkspaceKind = kindRaw;
      args.onProgress?.({
        eventType: event.type,
        toolCallCount,
        toolResultCount,
        lastToolNames: [...lastToolNames],
        ...(runtimeWorkspaceRoot ? { workspaceRoot: runtimeWorkspaceRoot } : {}),
        ...(runtimeWorkspaceKind ? { workspaceKind: runtimeWorkspaceKind } : {}),
        ...(event.message ? { message: event.message } : {}),
        updatedAt: Date.now(),
      });
    },
  }).catch(error => {
    if (!pending.size) throw error;
    const stopped = Promise.all(pending).then(() => {});
    void stopped.catch(() => {});
    throw attachExecutionStoppedPromise(error instanceof Error ? error : new Error(String(error)), stopped);
  });
  const outcome = {
    ...result,
    runtimeWorkspaceRoot: runtimeWorkspaceRootFromTrace(result.trace) ?? runtimeWorkspaceRoot,
  };
  if (!pending.size) return outcome;
  const stopped = Promise.all(pending).then(() => {});
  void stopped.catch(() => {});
  return attachExecutionStoppedPromise(outcome, stopped);
}

export function normalizeConnectorRunTimeoutMs(value: unknown): number | undefined {
  const finite = asOptionalPositiveFiniteNumber(value);
  if (finite === undefined) return undefined;
  return Math.floor(finite);
}

type ConnectorUserInputPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } }
  | Record<string, unknown>;

function isConnectorUserInput(value: unknown): value is ConnectorUserInputPart[] {
  return Array.isArray(value);
}

function readConnectorTextPart(part: ConnectorUserInputPart): string | null {
  if (!isRecord(part)) return null;
  const text = readField(part, "text");
  if (readField(part, "type") === "text" && isNonEmptyString(text)) {
    return text;
  }
  return null;
}

function readConnectorImageUrlPart(part: ConnectorUserInputPart): string | null {
  if (!isRecord(part)) return null;
  if (readField(part, "type") !== "image_url") return null;
  const imageUrlValue = readField(part, "image_url");
  if (!isRecord(imageUrlValue)) return null;
  const url = readField(imageUrlValue, "url");
  if (typeof url !== "string" || !url.trim()) return null;
  return url.trim();
}

/**
 * Extract multimodal content from a connector payload's `userInput`.
 * - If `userInput` is a string, returns it directly with no images.
 * - If `userInput` is a multimodal content array
 *   (`[{ type: "text" }, { type: "image_url" }]`), extracts the text and
 *   image_url parts.
 * - Any other shape coerces to a string with empty imageUrls.
 */
export function extractMultimodalUserInput(userInput: unknown): {
  text: string;
  imageUrls: string[];
  resourceInputs: AcpResourceInput[];
} {
  if (typeof userInput === "string") {
    return { text: userInput, imageUrls: [], resourceInputs: [] };
  }
  if (!isConnectorUserInput(userInput)) {
    return { text: String(userInput ?? ""), imageUrls: [], resourceInputs: [] };
  }

  const textParts: string[] = [];
  const imageUrls: string[] = [];
  const resourceInputs: AcpResourceInput[] = [];

  for (const part of userInput) {
    const text = readConnectorTextPart(part);
    if (text !== null) {
      textParts.push(text);
      continue;
    }
    const url = readConnectorImageUrlPart(part);
    if (url !== null) {
      imageUrls.push(url);
      continue;
    }
    const resource = extractResourceInputFromPart(part);
    if (resource !== null) {
      resourceInputs.push(resource);
    }
  }

  return {
    text: textParts.join("\n"),
    imageUrls,
    resourceInputs: dedupeResourceInputs(resourceInputs),
  };
}
