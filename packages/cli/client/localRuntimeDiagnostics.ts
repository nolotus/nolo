import type { McpLocalOAuthManagerFactory } from "../mcp/mcpLocalRuntimeAdapter";
import { resolveUserEnabledSkills } from "../../ai/skills/userSkills";
import { normalizeEnabledPromptSkills } from "../../ai/skills/userPromptSkillSlugs";
import {
  resolveAgentSkillConfig,
  type AgentSkillConfigSource,
} from "../../ai/tools/agentSkillConfig";
import type { AgentRuntimeToolResult } from "../../agent-runtime/hostAdapter";
import type { ShellApprovalSession } from "./originShellApprovalTransport";
import type { ExecShellApprovalAuthority } from "../../agent-runtime/capabilities/capability";
import type { AgentRuntimeAgentConfig } from "../agentRuntimeLocal";
import type { HybridRecordStore } from "./hybridRecordStore";
import { getDefaultCliLocalRuntimeDb } from "../localRuntimeDb";
import type { CliLocalRuntimeDb } from "./localRuntimeAdapterTypes";
import { ulid } from "ulid";
import type { EnvLike } from "./localRuntimeHelpers";
import type { CliFetchImpl } from "../cliFetch";
import type { ReadToolFn } from "./cliLocalToolExecutors";
import type { LocalCliExecutor } from "../agentCommandSupport";
import type { CliExecuteOptions, CliExecuteResult } from "../../ai/agent/cliExecutor";
import type { FetchInput, FetchInit } from "./localRuntimeFetchRetry";
import type { buildOpenAiTools } from "./localRuntimeTools";
import type { PermissionRequest } from "../../agent-runtime/actionGate";
import type {
  UserChoiceRequest,
  UserChoiceResult,
} from "./localRuntimeAdapterTypes";
import type { CollapsedPasteStore } from "core/collapsedPaste";
import type { ChromeConnectorClient } from "../../desktop-chrome-connector/chromeConnector";
import type { OriginShellGrant } from "./originShellGrant";
import type { ToolExecutionLocation } from "../../agent-runtime/ownerOriginExecution";

export type LocalCliStreamingExecutor = (
  provider: string,
  prompt: string,
  options: CliExecuteOptions & { onChunk: (chunk: string) => void },
) => Promise<CliExecuteResult>;

export type CliLocalRuntimeAdapterDeps = {
  /** Trusted host-only OAuth lifecycle factory, reused across dialog/run sessions. */
  createMcpOAuthManager?: McpLocalOAuthManagerFactory;
  env: EnvLike;
  db?: CliLocalRuntimeDb;
  store?: HybridRecordStore;
  now?: () => number;
  createId?: () => string;
  fetchImpl?: CliFetchImpl;
  cwd?: string;
  /**
   * 本 run 的 runtimeKey（CLI `--runtime-key`）。缺省 = 本机执行。
   * `docker` / `docker:<id>`：工作区工具走 sbx 云沙盒；其它云后端（gcp /
   * instabox / machine:*）在 run 开始前显式失败，绝不静默落宿主。
   */
  runtimeKey?: string;
  /** Docker 沙盒工作区策略；仅显式选择，缺省沿用仓库 git 投送。 */
  dockerWorkspaceMode?: "git" | "empty";
  /**
   * 测试注入缝：缺省真实 `createLocalDockerWorkload`（复用服务端
   * DockerWorkloadLifecycle + createDockerToolChannel + sbx）。注入假实现即可
   * 确定性覆盖「工具调用确实进 channel / 宿主执行器零调用」。
   */
  createLocalInstaboxWorkload?: (args: { runtimeKey: string; runId: string; authenticatedCaller: string; agentKey: string; env: Record<string, string | undefined> }) => Promise<{ channel: (toolName: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<string>; release: () => Promise<void>; runId?: string; backendId?: string; workspaceRoot?: string | null; fileBridge?: unknown }>;
  createLocalDockerWorkload?: (args: {
    runtimeKey: string;
    runId: string;
    authenticatedCaller: string;
    agentKey: string;
    env: Record<string, string | undefined>;
    /** 投送来源（宿主工作区根）；块K：本地 docker 通道用它打包仓库送进沙盒。 */
    workspaceRoot?: string;
    workspaceMode?: "git" | "empty";
  }) => Promise<{
    channel: (
      toolName: string,
      args: Record<string, unknown>,
      signal?: AbortSignal,
    ) => Promise<string>;
    release: () => Promise<void>;
    runId?: string;
    backendId?: string;
  }>;
  output?: { write(chunk: string): unknown };
  localToolExecutors?: Record<
    string,
    (
      call: any,
    ) => Promise<AgentRuntimeToolResult>
  >;
  readXPost?: ReadToolFn;
  readXhsProfile?: ReadToolFn;
  executeCli?: LocalCliExecutor;
  /** Streaming requests with an injected executeCli must also inject this executor.
   * This prevents partial test/custom injection from spawning a real CLI process. */
  executeCliStreaming?: LocalCliStreamingExecutor;
  sleep?: (ms: number) => Promise<void>;
  loopbackRequest?: (input: FetchInput, init?: FetchInit) => Promise<Response>;
  /** 重试进度上报（TUI 活动行显示「自动重试 N/M」）。透传给 fetchWithTransientRetry.onRetry。 */
  activityReporter?: (label: string | null) => void;
  buildProviderOpenAiTools?: typeof buildOpenAiTools;
  /** Fail closed on destructive shell commands when this host cannot prompt. */
  blockDestructiveWithoutConfirmation?: boolean;
  confirmDestructiveAction?: (request: PermissionRequest) => Promise<import("../../agent-runtime/actionGate").HostConfirmDecision>;
  requestUserChoice?: (request: UserChoiceRequest) => Promise<UserChoiceResult>;
  pastedTextStore?: CollapsedPasteStore;
  /**
   * Nolo Chrome connector client for the CLI's `chrome_*` executors (tests / alternate transports).
   * Absent: the executor table creates a verified client lazily on the first chrome_* call.
   */
  chromeConnectorClient?: ChromeConnectorClient;
  /**
   * Current TUI conversation id. Injected so local `startAgentRun` delegations
   * can stamp the spawned child run with this conversation as its
   * parentDialogId, letting the TUI overlay filter "runs belonging to this
   * dialog" the same way the web adapter filters by parentThreadId.
   */
  parentDialogId?: string;
  /**
   * TUI 显式注入的真实会话/授权上下文。owner-required 契约以它为权威
   * sessionId / workspaceId 来源；parentDialogId 仅作非 TUI 调用方的回退。
   */
  originSession?: {
    sessionId: string;
    workspaceId?: string;
  };
  /**
   * 分享 OAuth agent 的 shell 会话授权（块 D）：仅在 owner-required 场景由
   * TUI 注入；首次 execShell/launchProcess 前弹确认，默认拒绝，可撤销。
   * 非 owner 场景不注入 → 旧行为逐字不变。
   */
  shellGrant?: OriginShellGrant;
  shellApprovalSession?: ShellApprovalSession;
  execShellApproval?: ExecShellApprovalAuthority;
  mcpConfirmation?: import("../mcp/mcpApprovalTransport").McpConfirmation;
  mcpApprovalSignal?: AbortSignal;
  /**
   * owner-required 场景的展示用身份信息（分享 agent 名 / owner / device）。
   * 仅供 shellGrant 确认对话框与运行位置展示渲染，不是授权凭证。
   */
  ownerAgentDisplay?: {
    agentName: string;
    agentKey: string;
    ownerUserId: string;
    deviceId: string;
    deviceName?: string;
  };
  /**
   * 工具执行位置投影的消费者（块 D，运行位置展示）：owner-required 场景
   * adapter 在首次工具调用前把 origin（本机）按 projectToolExecutionLocation
   * 契约投影成 ToolExecutionLocation 并回调一次。宿主（TUI）渲染「工具在
   * <deviceName>(<deviceId>) · <workspaceRoot> 执行 · <status>」。
   * 未知/无法解析 → status: "unknown"（不猜、不静默标 ready）。
   */
  onToolExecutionLocation?: (location: ToolExecutionLocation) => void;
  /**
   * startAgentRun 成功 spawn、但本轮无法盖章 parentDialogId（新会话首轮
   * dialogId 尚未生成、模型也未显式传参）时的回调。TUI 用它收集本轮
   * 「失归属」的 runId，turn 结束拿到 dialogId 后回填记录
   * （backfillRunRecordParentDialog），让 dock 发现与终态唤醒归因生效。
   */
  onBackgroundRunSpawned?: (runId: string) => void;
};

export type PreparedAgentRuntime = {
  /** Non-credential canonical Agent config fingerprint used to prepare this runtime. */
  localAgentConfigFingerprint?: string;
  agentConfig: AgentRuntimeAgentConfig;
  activeAgentToolNames: string[];
  runtimeToolExecutionLimits: Record<string, unknown>;
};

export const PREPARED_AGENT_RUNTIME_CACHE_LIMIT = 128;

/** FIFO bound: refreshing an entry does not grow the cache. */
class PreparedAgentRuntimeCache extends Map<string, PreparedAgentRuntime> {
  override set(key: string, value: PreparedAgentRuntime): this {
    super.set(key, value);
    while (this.size > PREPARED_AGENT_RUNTIME_CACHE_LIMIT) {
      super.delete(this.keys().next().value!);
    }
    return this;
  }
}
export const preparedAgentRuntimeCache = new PreparedAgentRuntimeCache();
export const hybridStoreCache = new Map<string, Promise<HybridRecordStore>>();

export function normalizeRuntimeCacheCwd(cwd?: string) {
  return (cwd?.trim() || process.cwd()).replace(/\/+$/, "") || ".";
}

function readEffectiveStoreEnvValue(env: EnvLike | undefined, key: string): string {
  const fromEnv = env?.[key]?.trim();
  if (fromEnv) return fromEnv;
  if (env && Object.prototype.hasOwnProperty.call(env, key)) return "";
  return process.env[key]?.trim() ?? "";
}

export function hasAuthorityEnvOverride(env?: EnvLike): boolean {
  if (!env) return false;
  return Boolean(
    (env.NOLO_HOME?.trim() && env.NOLO_HOME.trim() !== process.env.NOLO_HOME?.trim()) ||
    (env.NOLO_SERVER_DB_PATH?.trim() && env.NOLO_SERVER_DB_PATH.trim() !== process.env.NOLO_SERVER_DB_PATH?.trim()) ||
    (env.NOLO_CLI_AUTHORITY_BROKER_PORT?.trim() &&
      env.NOLO_CLI_AUTHORITY_BROKER_PORT.trim() !== process.env.NOLO_CLI_AUTHORITY_BROKER_PORT?.trim()) ||
    (env.NOLO_CLI_AUTHORITY_BROKER_ENDPOINT?.trim() &&
      env.NOLO_CLI_AUTHORITY_BROKER_ENDPOINT.trim() !== process.env.NOLO_CLI_AUTHORITY_BROKER_ENDPOINT?.trim()),
  );
}

export function buildSharedStoreCacheKey(deps: { cwd?: string; env?: EnvLike }): string {
  const cwdKey = normalizeRuntimeCacheCwd(deps.cwd);
  const env = deps.env;
  const identity = [
    readEffectiveStoreEnvValue(env, "NOLO_HOME"),
    readEffectiveStoreEnvValue(env, "NOLO_SERVER_DB_PATH"),
    readEffectiveStoreEnvValue(env, "NOLO_CLI_AUTHORITY_BROKER_PORT"),
    readEffectiveStoreEnvValue(env, "NOLO_CLI_AUTHORITY_BROKER_ENDPOINT"),
    readEffectiveStoreEnvValue(env, "NOLO_SERVER") || readEffectiveStoreEnvValue(env, "BASE_URL"),
    readEffectiveStoreEnvValue(env, "NOLO_LOCAL_USER_ID") || readEffectiveStoreEnvValue(env, "NOLO_USER_ID"),
  ];
  return `${cwdKey}\0${JSON.stringify(identity)}`;
}

export function buildPreparedAgentCacheKey(args: {
  userId: string;
  agentRef: string;
  cwd: string;
  systemBuiltinSkills?: Record<string, boolean> | null;
  enabledSkills?: unknown;
  enabledPromptSkills?: unknown;
  wake?: boolean;
  env?: EnvLike;
}) {
  const systemBuiltinSkillsKey = args.systemBuiltinSkills
    ? JSON.stringify(
        Object.keys(args.systemBuiltinSkills)
          .sort()
          .map((key) => [key, args.systemBuiltinSkills?.[key]]),
      )
    : "default";
  // Shared normalization preserves own-field precedence and legacy fallback.
  // Sorting makes equivalent account sets byte-identical across rounds.
  const userSkillsKey = JSON.stringify(resolveUserEnabledSkills(args).sort());
  // Prompt-skill preferences are a separate settings field. When the record
  // carries its own `enabledSkills`, resolveUserEnabledSkills ignores the
  // legacy prompt field — so the prompt preference has to enter the key on
  // its own, otherwise a settings refresh that changes only
  // enabledPromptSkills would keep serving the stale prepared runtime.
  const promptSkillsKey = JSON.stringify(
    normalizeEnabledPromptSkills(args.enabledPromptSkills).sort(),
  );
  const wakeKey = args.wake !== undefined ? (args.wake ? "wake:1" : "wake:0") : "";
  // Include every env selector consumed by profile expansion / local policy.
  // Values, not secrets: only these explicit non-credential policy keys enter it.
  const policyKey = JSON.stringify([
    args.env?.NOLO_LOCAL_WORKSPACE_TOOLSET ?? "",
    args.env?.NOLO_LOCAL_TOOLSET_MODE ?? "",
    args.env?.NOLO_AGENT_RUN_CHILD ?? "",
    args.env?.NOLO_LOCAL_TOOL_MODE ?? "",
    args.env?.NOLO_LOCAL_ALLOWED_TOOLS ?? "",
    args.env?.NOLO_LOCAL_ALLOW_UNDECLARED_TOOLS ?? "",
  ]);
  return `${policyKey}\0${args.userId}\0${args.agentRef}\0${args.cwd}\0${systemBuiltinSkillsKey}\0${userSkillsKey}\0${promptSkillsKey}${wakeKey ? `\0${wakeKey}` : ""}`;
}

export function clearCliLocalRuntimePreparedAgentCache() {
  preparedAgentRuntimeCache.clear();
  hybridStoreCache.clear();
}

const SCALAR_AGENT_CONFIG_FINGERPRINT_FIELDS = [
  "apiSource",
  "customProviderUrl",
  "model",
  "name",
  "prompt",
  "provider",
  "revision",
  "updatedAt",
  "version",
] as const;

const TOOL_LIST_FINGERPRINT_FIELDS = ["toolNames", "tools"] as const;

function extractFingerprintToolNames(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  for (const value of raw) {
    const rawName =
      typeof value === "string"
        ? value
        : value && typeof value === "object" && !Array.isArray(value)
          ? typeof (value as Record<string, unknown>).name === "string"
            ? ((value as Record<string, unknown>).name as string)
            : (value as Record<string, unknown>).function &&
                typeof (value as Record<string, unknown>).function === "object" &&
                !Array.isArray((value as Record<string, unknown>).function) &&
                typeof (
                  (value as Record<string, unknown>).function as Record<string, unknown>
                ).name === "string"
              ? (
                  (
                    (value as Record<string, unknown>).function as Record<
                      string,
                      unknown
                    >
                  ).name as string
                )
              : ""
          : "";
    const trimmed = rawName.trim();
    if (trimmed) seen.add(trimmed);
  }
  return [...seen].sort((a, b) => a.localeCompare(b));
}

/**
 * Compute a deterministic, credential-free fingerprint from whitelisted Agent
 * scalar fields, extracted tool names, and normalized skill policy. Never
 * reads or serializes nested objects, apiKey, token, headers, secret, or the
 * unfiltered rawRecord.
 */
export function buildLocalAgentConfigFingerprint(
  source: (AgentSkillConfigSource & Record<string, unknown>) | null | undefined,
): string {
  const record = source && typeof source === "object" ? source : null;
  const payload: Record<string, unknown> = {
    skillPolicy: Object.entries(resolveAgentSkillConfig(record)).sort(([a], [b]) =>
      a.localeCompare(b),
    ),
  };
  if (record) {
    for (const field of SCALAR_AGENT_CONFIG_FINGERPRINT_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(record, field)) continue;
      const value = record[field];
      if (
        typeof value === "string" ||
        (typeof value === "number" && Number.isFinite(value)) ||
        typeof value === "boolean"
      ) {
        payload[field] = value;
      }
    }
    for (const field of TOOL_LIST_FINGERPRINT_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(record, field)) continue;
      const names = extractFingerprintToolNames(record[field]);
      if (names !== undefined) {
        payload[field] = names;
      }
    }
  }
  const ordered: Record<string, unknown> = {};
  for (const key of Object.keys(payload).sort((a, b) => a.localeCompare(b))) {
    ordered[key] = payload[key];
  }
  return JSON.stringify(ordered);
}

export async function defaultLocalRuntimeDb(env?: EnvLike): Promise<CliLocalRuntimeDb> {
  return getDefaultCliLocalRuntimeDb(env ? { env } : {});
}

export function createFallbackId() {
  return ulid();
}

export function logLocalRuntimeDiagnostic(
  event: string,
  fields: Record<string, unknown>,
) {
  if (
    process.env.NOLO_LOCAL_RUNTIME_DEBUG !== "1" &&
    process.env.NOLO_DEBUG !== "1"
  ) {
    return;
  }
  console.error(`[nolo-local-runtime] ${event} ${JSON.stringify(fields)}`);
}

export function summarizeOpenAiToolNames(tools: Array<Record<string, unknown>>) {
  return tools.reduce<string[]>((acc, tool) => {
    const fn = tool.function;
    const name =
      fn &&
      typeof fn === "object" &&
      "name" in fn &&
      typeof fn.name === "string"
        ? fn.name
        : null;
    if (name) acc.push(name);
    return acc;
  }, []);
}
