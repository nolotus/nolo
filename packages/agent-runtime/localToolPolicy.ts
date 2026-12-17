import { invokeCapability } from "./capabilities/capabilitySdk";
import type { ExecShellApprovalAuthority } from "./capabilities/capability";
import type {
  AgentRuntimeToolCallInput,
  AgentRuntimeToolResult,
} from "./hostAdapter";
import type { PermissionRequest } from "./actionGate";
import { canonicalizeToolName } from "../ai/tools/toolNameAliases";
import { evaluateExecShellDestructiveGuard } from "./capabilities/capabilityPolicy";
import {
  evaluateUnattendedWorkspaceWriteCall,
  resolveActiveUnattendedCharter,
} from "./unattendedCharter";
import { validateToolArguments } from "./toolArgumentGate";

/** Host-registered lifecycle wrappers; never read from model arguments or executor properties. */
export type LocalShellLifecycle = (run: () => Promise<AgentRuntimeToolResult>, signal?: AbortSignal) => Promise<AgentRuntimeToolResult>;
const shellLifecycles = new WeakMap<object, LocalShellLifecycle>();
export function registerLocalShellLifecycle(executor: object, lifecycle: LocalShellLifecycle): void {
  shellLifecycles.set(executor, lifecycle);
}
export function getLocalShellLifecycle(executor: object | undefined): LocalShellLifecycle | undefined {
  return executor ? shellLifecycles.get(executor) : undefined;
}

type EnvLike = Record<string, string | undefined>;

export type LocalToolPolicyDecision =
  | { allowed: true; toolName: string }
  | { allowed: false; toolName: string; reason: string };

const NEVER_LOCAL_TOOLS = new Set([
  "deleteSpaces",
  "updateAgent",
  "updateSelf",
  "createAgent",
]);

/**
 * Tools every local agent gets without an allowlist. Exported because tests
 * used to keep their own transcribed copies, which silently fell behind each
 * time a tool was added here — a stale copy makes a passing test meaningless.
 */
export const DEFAULT_LOCAL_TOOLS = new Set([
  "readFile",
  "read_image",
  "writeFile",
  "editFile",
  "globFiles",
  "searchFiles",
  "execShell",
  "launchProcess",
  "listProcesses",
  "readProcessOutput",
  // ProcessTask follow-up tools. Same tier as listProcesses: they observe/stop
  // tasks the agent itself already spawned, so their blast radius is strictly
  // narrower than launchProcess (which is default-enabled). Model-facing
  // follow-ups are taskWait/taskStop only — lifecycle history (taskLogs) stays
  // runtime-internal.
  "taskWait",
  "taskStop",
  "manageProcess",
  // Scheduling tools: forking/observing sub-agents is a declared capability
  // of capable agents, and the blast radius is strictly narrower than
  // execShell (already default-enabled). Requiring an env allowlist for these
  // while execShell is open by default inverted the risk model and forced every
  // new local user to hand-edit .env files before sub-agent tasks worked.
  "startAgentRun",
  "controlAgentRun",
]);

function parseToolAllowlist(value: string | undefined) {
  return (value ?? "")
    .split(",")
    .flatMap((item) => {
      const trimmed = item.trim();
      return trimmed ? [trimmed] : [];
    });
}

/**
 * 把模型侧的写法收敛成派发器认识的工具名。
 *
 * 顺序要紧：**先去空白、再剥 `functions.` 前缀**。反过来（先剥后去空白）时
 * `" functions.launchProcess"` 会整体漏过剥离，归一化结果仍是带前缀的名字；
 * 大小写同理（`FUNCTIONS.`）。两种拼写都不会解析到执行器，但守卫若与派发器
 * 归一化不一致就会留下判断缝隙——统一到这里，二者不可能再分家。
 */
export function normalizeLocalToolName(toolName: string) {
  return canonicalizeToolName(
    String(toolName ?? "").trim().replace(/^functions\./i, ""),
  );
}

/**
 * 执行任意命令的工具（归一化后的规范名）。凭据引用永远不得在它们里面解包：
 * 间接提示注入只要能借自由命令行把 `$nolo_cred:` 展成明文，密钥就被外带走了。
 */
export const COMMAND_EXECUTING_TOOL_NAMES = [
  "execShell",
  "launchProcess",
  "manageProcess",
  "execBash",
] as const;

const COMMAND_EXECUTING_TOOL_SET = new Set<string>(
  COMMAND_EXECUTING_TOOL_NAMES.map((name) => name.toLowerCase()),
);

/**
 * 该工具（无论模型写成什么拼写）会不会执行任意命令。
 *
 * 刻意做成**保守超集**：先按派发器同一套规则归一化，比对具名清单，再用子串
 * 兜底覆盖别名与将来新增的命令类工具。多拦一个不碰凭据的工具只是拒绝一次
 * 解包（fail-closed，无副作用），漏掉一个命令行则是密钥外泄——两边代价不对称，
 * 所以这里宁可宽。
 */
export function isCommandExecutingTool(toolName: string): boolean {
  const normalized = normalizeLocalToolName(toolName).toLowerCase();
  if (COMMAND_EXECUTING_TOOL_SET.has(normalized)) return true;
  // 兜底：别名（bash / execute_command / terminalCommand …）与将来新增的命令类
  // 工具。用原始写法再查一遍，覆盖归一化不到的自定义命名空间。
  return (
    /shell|bash|command|terminal|script|exec/.test(normalized) ||
    /shell|bash|command|terminal|script|exec/.test(
      String(toolName ?? "").toLowerCase(),
    )
  );
}

function isRestrictedLocalToolMode(env: EnvLike) {
  return env.NOLO_LOCAL_TOOL_MODE === "restricted";
}

function isToolDeclaredOrExplicitlyFree(args: {
  env: EnvLike;
  agentToolNames?: string[];
  toolName: string;
}) {
  return (
    new Set(args.agentToolNames ?? []).has(args.toolName) ||
    args.env.NOLO_LOCAL_ALLOW_UNDECLARED_TOOLS === "1"
  );
}

export function resolveLocalToolPolicy(args: {
  env: EnvLike;
  agentToolNames?: string[];
  toolName: string;
}): LocalToolPolicyDecision {
  const toolName = normalizeLocalToolName(args.toolName);
  const restrictedMode = isRestrictedLocalToolMode(args.env);
  if (!toolName) {
    return {
      allowed: false,
      toolName,
      reason: "Tool name is required.",
    };
  }

  if (NEVER_LOCAL_TOOLS.has(toolName)) {
    return {
      allowed: false,
      toolName,
      reason: `${toolName} is blocked by the local runtime safety policy.`,
    };
  }

  const allowedByEnv = new Set(
    parseToolAllowlist(args.env.NOLO_LOCAL_ALLOWED_TOOLS).map(normalizeLocalToolName),
  );
  const agentTools = new Set(
    (args.agentToolNames ?? []).flatMap((item) => {
      const normalized = normalizeLocalToolName(item);
      return normalized ? [normalized] : [];
    }),
  );
  if (!restrictedMode && agentTools.has(toolName)) {
    return { allowed: true, toolName };
  }
  if (DEFAULT_LOCAL_TOOLS.has(toolName) && agentTools.has(toolName)) {
    return { allowed: true, toolName };
  }
  if (allowedByEnv.has(toolName) && agentTools.has(toolName)) {
    return { allowed: true, toolName };
  }

  return {
    allowed: false,
    toolName,
    reason:
      `${toolName} is not enabled for local runtime runs. ` +
      "The agent must declare the tool in its manifest; in restricted mode (NOLO_LOCAL_TOOL_MODE=restricted) non-default tools also require adding to NOLO_LOCAL_ALLOWED_TOOLS (e.g. NOLO_LOCAL_ALLOWED_TOOLS=someCustomTool) and restarting the session so the env var loads.",
  };
}

export type ExecShellGateOutcome =
  | { kind: "pass"; opts: Record<string, unknown> }
  | { kind: "handled"; result: AgentRuntimeToolResult };

/**
 * execShell 两道门（逐次授权 → 破坏性命令确认）的**唯一**实现。
 *
 * 普通路径（`executeLocalToolWithPolicy`）与 CLI 本机 OS 沙盒路径都必须在
 * 执行前跑它：沙盒的 writableRoots 含工作区，`git reset --hard` / `rm -rf`
 * 破坏的正是工作区数据——OS 隔离**不能**替代逐次授权与破坏性确认。任何新增
 * 执行通道都复用它，而不是照抄一份判定（照抄必然漂移）。
 *
 * 语义（与提取前逐字一致）：
 * - 授权命中（`execShellApproval`）：授权票据带精确输入绑定（绑定
 *   workspaceRoot/命令体等，中途变更即拒），只能由 capability 管线自己执行
 *   并消费票据，因此这里直接返回 capability 结果（`handled`）——沙盒通道
 *   不得接管带授权的调用。
 * - 其余 execShell：跑破坏性 guard；被拒时抛原错误（declined →
 *   `destructive_action_requires_confirmation` / 无确认通道 →
 *   `destructive_action_requires_confirmation`），通过则返回 `pass` +
 *   已置 `confirmed: true` 的 opts（调用方不得再弹第二次确认）。
 * - 非 execShell：只返回装配好的 opts（`pass`），不跑 guard。
 */
export async function runExecShellGates(args: {
  env?: EnvLike;
  toolName: string;
  callArguments: unknown;
  shellLifecycle?: LocalShellLifecycle;
  execShellApproval?: ExecShellApprovalAuthority;
  workspaceRoot?: string;
  commandOutputLimit?: number;
  abortSignal?: AbortSignal;
  detachMs?: number;
  confirmed?: boolean;
  enableDestructiveShellGuard?: boolean;
  confirmDestructiveAction?: (request: PermissionRequest) => Promise<import("./actionGate").HostConfirmDecision>;
  blockDestructiveWithoutConfirmation?: boolean;
}): Promise<ExecShellGateOutcome> {
  const activeCharter = resolveActiveUnattendedCharter(args.env);
  const opts: Record<string, unknown> = {
    ...(args.workspaceRoot ? { workspaceRoot: args.workspaceRoot } : {}),
    ...(args.abortSignal ? { abortSignal: args.abortSignal } : {}),
    ...(args.detachMs !== undefined ? { detachMs: args.detachMs } : {}),
    ...(args.confirmed !== undefined ? { confirmed: args.confirmed } : {}),
    ...(args.enableDestructiveShellGuard !== undefined
      ? { enableDestructiveShellGuard: args.enableDestructiveShellGuard }
      : {}),
    ...(args.confirmDestructiveAction
      ? { confirmDestructiveAction: args.confirmDestructiveAction }
      : {}),
    ...(args.blockDestructiveWithoutConfirmation !== undefined
      ? { blockDestructiveWithoutConfirmation: args.blockDestructiveWithoutConfirmation }
      : {}),
  };
  const guardOpts: Record<string, unknown> =
    args.env !== undefined || activeCharter !== null
      ? { ...opts, unattendedCharter: activeCharter }
      : opts;

  const normalizedTool = normalizeLocalToolName(args.toolName);
  if (normalizedTool === "manageProcess") {
    let parsedMp: unknown = args.callArguments;
    if (typeof parsedMp === "string") {
      try {
        parsedMp = JSON.parse(parsedMp);
      } catch {
        parsedMp = {};
      }
    }
    const mpRecord =
      parsedMp && typeof parsedMp === "object" && !Array.isArray(parsedMp)
        ? (parsedMp as Record<string, unknown>)
        : {};
    const mpAction = typeof mpRecord.action === "string" ? mpRecord.action.trim().toLowerCase() : "";
    if (mpAction === "launch") {
      const hostExecutedResult = await evaluateExecShellDestructiveGuard(mpRecord, guardOpts as any);
      if (hostExecutedResult) {
        return { kind: "handled", result: hostExecutedResult };
      }
      opts.confirmed = true;
    }
    return { kind: "pass", opts };
  }
  if (normalizedTool === "launchProcess") {
    let parsedLp: unknown = args.callArguments;
    if (typeof parsedLp === "string") {
      try {
        parsedLp = JSON.parse(parsedLp);
      } catch {
        parsedLp = { command: parsedLp };
      }
    }
    const hostExecutedResult = await evaluateExecShellDestructiveGuard(parsedLp, guardOpts as any);
    if (hostExecutedResult) {
      return { kind: "handled", result: hostExecutedResult };
    }
    opts.confirmed = true;
    return { kind: "pass", opts };
  }
  if (normalizedTool !== "execShell") {
    return { kind: "pass", opts };
  }

  if (args.execShellApproval) {
    // Authority-bearing calls never enter an unverified custom executor.
    const execute = () => invokeCapability("execShell", args.callArguments, {
      ...guardOpts, workspaceRoot: args.workspaceRoot, commandOutputLimit: args.commandOutputLimit,
      execShellApproval: args.execShellApproval,
    });
    const result = await (args.shellLifecycle ? args.shellLifecycle(execute, args.abortSignal) : execute());
    return { kind: "handled", result };
  }

  let parsedInput: unknown = args.callArguments;
  if (typeof parsedInput === "string") {
    try {
      parsedInput = JSON.parse(parsedInput);
    } catch {
      parsedInput = { command: parsedInput };
    }
  }
  // 宿主可能在确认阶段代为执行（hostResult）：非空即返回 handled，原命令不再 spawn。
  const hostExecutedResult = await evaluateExecShellDestructiveGuard(parsedInput, guardOpts as any);
  if (hostExecutedResult) {
    return { kind: "handled", result: hostExecutedResult };
  }
  opts.confirmed = true;
  return { kind: "pass", opts };
}

export async function executeLocalToolWithPolicy(args: {
  env: EnvLike;
  agentToolNames?: string[];
  /** Final run-scoped surface; unlike policy declarations, this is a deny ceiling. */
  runToolNames?: string[];
  call: AgentRuntimeToolCallInput;
  executors?: Record<string, (call: AgentRuntimeToolCallInput, opts?: Record<string, unknown>) => Promise<AgentRuntimeToolResult>>;
  confirmed?: boolean;
  /**
   * Optional per-turn AbortSignal propagated from the TUI's activeTurnAbort.
   * Injected into the tool executor call so Esc aborts stuck child process trees.
   */
  execShellApproval?: ExecShellApprovalAuthority;
  workspaceRoot?: string;
  commandOutputLimit?: number;
  abortSignal?: AbortSignal;
  /**
   * Optional override for the execShell auto-detach threshold (ms). When a
   * command runs longer than this it is promoted to a background process.
   */
  detachMs?: number;
  /**
   * Optional confirmation callback for destructive shell commands. When
   * provided, a destructive `rm`/`git reset --hard`/etc. triggers this
   * callback BEFORE execution; the command runs only if it returns true.
   * When absent (non-interactive CLI / machine WS dispatch), destructive
   * commands run without a prompt — blocking them with no confirmation
   * channel only stalled the agent turn for minutes while the model
   * retried the same `rm`.
   */
  confirmDestructiveAction?: (request: PermissionRequest) => Promise<import("./actionGate").HostConfirmDecision>;
  /**
   * Whether to enforce the destructive-shell-command guard. Defaults to true.
   * Kept for callers that still gate the guard via a separate flag; when false,
   * destructive commands always run. Prefer passing `confirmDestructiveAction`
   * instead so the guard runs pre-execution with a real prompt.
   */
  enableDestructiveShellGuard?: boolean;
  /**
   * 破坏性命令命中、但没有 `confirmDestructiveAction` 通道时怎么办。
   *
   * true  = 拒绝执行并抛 destructive_action_requires_confirmation。
   *         用户面前的运行时（desktop turn service）应当选这个：UI 没接上
   *         确认通道不代表用户默许 rm -rf。
   * false = 照常执行（默认）。无头 CLI / machine WS dispatch 是用户自己起的
   *         任务，拦下来只会让模型反复重试同一条 rm 空转数分钟。
   *
   * 之所以要显式声明：「没有回调」这个信号对两种场景含义相反，隐式取其一
   * 必然让另一种出问题——实测就是 desktop 侧破坏性命令直接执行。
   */
  blockDestructiveWithoutConfirmation?: boolean;
  /**
   * 分发前参数闸门（可选）：tool 名 → 该工具的原始 parameters schema。
   * 提供时，在 executor 接手前做必填存在性 + 基础类型检查，失败抛出可纠正
   * 的 tool 错误（local-tools 宿主会转成模型可见的 error 回执）。
   * 缺省 / 查不到 schema 时跳过——渐进采纳，不改变未接入宿主的行为。
   * 索引由 host 侧提供：getAgentRuntimeToolParametersIndex() 覆盖 workspace
   * 与 nolo workspace 工具族，即闸门 v1 的全部范围；ai/tools registry 工具
   * 刻意不接（前置 guard 契约原因，见 toolArgumentGate.ts 文件头「范围」）。
   */
  toolParametersIndex?: ReadonlyMap<string, unknown>;
}): Promise<AgentRuntimeToolResult> {
  if (args.runToolNames !== undefined && !args.runToolNames.map(normalizeLocalToolName).includes(normalizeLocalToolName(args.call.name))) {
    throw new Error(`${args.call.name} is outside the final run tool surface.`);
  }
  const decision = resolveLocalToolPolicy({
    env: args.env,
    agentToolNames: args.agentToolNames,
    toolName: args.call.name,
  });
  if (!decision.allowed) throw new Error(decision.reason);

  const executor = args.executors?.[decision.toolName];
  if (!executor) {
    throw new Error(`${decision.toolName} is allowed by policy but no local executor is registered.`);
  }

  // 参数闸门：在 executor 之前拦下缺必填/类型错的调用，错误经既有 tool-error
  // 路径回执给模型自纠（local-tools 宿主），避免结构错误 args 被静默默认化。
  const parametersSchema = args.toolParametersIndex?.get(decision.toolName);
  if (parametersSchema !== undefined) {
    const gate = validateToolArguments({
      toolName: decision.toolName,
      rawArguments: args.call.arguments,
      parameters: parametersSchema,
    });
    if (!gate.ok) throw new Error(gate.message);
  }
  // 两道门的唯一实现在 runExecShellGates（沙盒路径共用同一份，不复制判定）。
  const gate = await runExecShellGates({
    env: args.env,
    toolName: decision.toolName,
    callArguments: args.call.arguments,
    shellLifecycle: getLocalShellLifecycle(executor),
    execShellApproval: args.execShellApproval,
    workspaceRoot: args.workspaceRoot,
    commandOutputLimit: args.commandOutputLimit,
    abortSignal: args.abortSignal,
    detachMs: args.detachMs,
    confirmed: args.confirmed,
    enableDestructiveShellGuard: args.enableDestructiveShellGuard,
    confirmDestructiveAction: args.confirmDestructiveAction,
    blockDestructiveWithoutConfirmation: args.blockDestructiveWithoutConfirmation,
  });
  if (gate.kind === "handled") return gate.result;

  const activeCharter = resolveActiveUnattendedCharter(args.env);
  if (activeCharter) {
    const writeBlocked = evaluateUnattendedWorkspaceWriteCall({
      toolName: decision.toolName,
      rawArguments: args.call.arguments,
      workspaceRoot: args.workspaceRoot,
      charter: activeCharter,
    });
    if (writeBlocked) return writeBlocked;
  }

  return executor(
    {
      ...args.call,
      name: decision.toolName,
    },
    gate.opts,
  );
}
