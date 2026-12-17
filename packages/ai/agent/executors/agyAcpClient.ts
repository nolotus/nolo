/**
 * Antigravity ACP Client
 *
 * `agy acp` 是一个 Agent Client Protocol（ACP）stdio server：newline-delimited
 * JSON-RPC 2.0，客户端（本文件）负责 initialize / session/new / session/prompt，
 * 并处理 agent 反向发来的权限、fs、terminal 请求。
 *
 * 与 `cliExecutor.ts` 的 `agy --print` 分工：
 * - `--print`（一次性、无头）留给 subagent 与后台委托，语义不变。
 * - ACP（常驻、多轮）留给主 Agent 交互会话：同一 session 内上下文由 agent 自己持有，
 *   不需要每轮把 transcript 重新塞进 prompt。
 *
 * 生命周期契约（全部有测试覆盖）：
 * - 空闲回收：无在途 turn 超过 AGY_ACP_IDLE_TIMEOUT_MS 即关闭子进程。
 * - 异常退出：pending 请求全部 reject，监听器与 timer 清理干净，下一次 turn 自动重启。
 * - 上下文重建：进程被回收/崩溃后，下一次 turn 会把本客户端记录的历史作为
 *   “上下文前导”重新发送一次（与旧的 transcript 重放行为等价，不是静默丢上下文）。
 * - 取消：AbortSignal → `session/cancel`，宽限期内未结束则终止进程组并抛 AbortError。
 */

import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { AgentRuntimeCompleteOptions } from "../../../agent-runtime/hostAdapter";
import { REASONING_EFFORT_OPTIONS } from "../createAgentSchema";
import { hasReasoningEffortSuffix } from "../defaultReasoningEffort";
import type { RawUsage } from "../../token/types";
import {
  AgyAcpToolEventTracker,
  parseAcpPlanUpdate,
  type AcpPlanEntry,
  type AcpRecordedToolCall,
} from "./agyAcpToolEvents";
import {
  assertAcpToolAllowedByFence,
  resolveAcpPermissionDecision,
  resolveAcpSandboxPath,
  type AcpPermissionHandler,
  type AcpToolFencePolicy,
} from "./agyAcpPermission";
import {
  buildAcpPromptContentBlocks,
  parseAcpImageCapability,
  type AcpImageInputLike,
  type AcpPromptContentBlock,
} from "./agyAcpImages";
import {
  buildAcpResourcePromptBlocks,
  supportsAcpEmbeddedContext,
  type AcpResourceContentBlock,
  type AcpResourceInput,
} from "./agyAcpResources";
import {
  loadPersistedAcpSession,
  savePersistedAcpSession,
} from "./acpSessionStore";
import {
  attachExecutionStoppedPromise,
  buildCliProcessEnv,
  CliProviderQuotaError,
  detectCliProviderQuotaLimit,
  terminateCliProcessGroupEscalating,
} from "../cliExecutor";

/** ACP 协议版本（`initialize` 的 protocolVersion）。实测 agy 1.5.21 返回 1。 */
const ACP_PROTOCOL_VERSION = 1;
/** 无在途 turn 多久后回收常驻进程。 */
const DEFAULT_IDLE_TIMEOUT_MS = 10 * 60_000;
/** 握手类请求（initialize / session/new / set_config_option / session/load）的超时。 */
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 60_000;
/** `session/cancel` 之后等待 agent 自行收尾的宽限期；超时即终止进程组。 */
const CANCEL_GRACE_MS = 800;
/**
 * turn 进行中「多久没有任何 ACP 有效帧 / 托管终端输出」判定为卡死。
 *
 * 与 `DEFAULT_IDLE_TIMEOUT_MS`（无在途 turn 时的进程回收）语义不同，别混用：
 * 那个管的是「会话空着」，这个管的是「turn 在跑但 agent 已经不再吐任何东西」。
 * 绝对值不能再小：`cliExecutor` 里 terminal/wait_for_exit 等子请求自带 120s 上限，
 * 阈值低于那个量级会和它们互相竞速。
 */
export const AGY_ACP_NO_OUTPUT_TIMEOUT_MS = 180_000;
/** terminal 输出缓冲上限（超出后截断并标记 truncated）。 */
const MAX_TERMINAL_OUTPUT_CHARS = 200_000;
/** stderr 只保留尾部用于诊断。 */
const STDERR_TAIL_CHARS = 4_000;

export interface AgyAcpModelOption {
  value: string;
  name: string;
  description?: string;
}

export const ACP_CLI_PROVIDERS = [
  "agy",
  "gemini",
  "opencode",
  "kimi",
  "copilot",
  "qoder",
  "grok",
] as const;

export type AcpCliProvider = (typeof ACP_CLI_PROVIDERS)[number];

export function isAcpCliProvider(value: unknown): value is AcpCliProvider {
  return typeof value === "string" && (ACP_CLI_PROVIDERS as readonly string[]).includes(value);
}

export interface AgyAcpFallbackImageBlock {
  promptPrefix: string;
  warning?: string | null;
  cleanup?: () => void;
}

export interface AgyAcpPromptOptions {
  signal?: AbortSignal;
  /** 轮次超时（含流式输出）。默认 10 分钟，与 `agy --print` 的口径一致。 */
  timeoutMs?: number;
  /**
   * turn 内「无任何 ACP 有效帧 / 托管终端输出」多久判死。默认 {@link AGY_ACP_NO_OUTPUT_TIMEOUT_MS}。
   * 与 `AgyAcpSessionConfig.idleTimeoutMs`（无在途 turn 的进程回收）不是一个东西。
   */
  noOutputTimeoutMs?: number;
  /** 图片输入：服务端支持 `promptCapabilities.image` 时直传原生 `{ type: "image" }` 块。 */
  imageInputs?: readonly AcpImageInputLike[];
  /** 非图片资源输入：按服务端 `embeddedContext` 能力自动转为 `resource` 或 `resource_link` 块。 */
  resourceInputs?: readonly AcpResourceInput[];
  /** 服务端不支持原生图片块或包含远程 HTTP URL 时的降级文本引用构造器。 */
  buildFallbackImageBlock?: (inputs: readonly AcpImageInputLike[]) => AgyAcpFallbackImageBlock;
  onChunk?: (text: string) => void;
  onThoughtChunk?: (text: string) => void;
  onToolEvent?: AgentRuntimeCompleteOptions["onToolEvent"];
  onPlanUpdate?: (entries: AcpPlanEntry[]) => void;
  onPermissionRequest?: AcpPermissionHandler;
  toolEventRound?: number;
}

export interface AgyAcpMcpServerEnvVar {
  name: string;
  value: string;
}

export interface AgyAcpMcpServerHeader {
  name: string;
  value: string;
}

/**
 * ACP v1 `session/new` / `session/load` 的 `mcpServers` 条目。
 * - stdio 模式：`{ name, command, args?, env? }`
 * - http / sse 模式：`{ type: "http" | "sse", name, url, headers? }`（agy 要求搭配 `--process-per-session`）
 */
export type AgyAcpMcpServerConfig =
  | {
      name: string;
      command: string;
      args?: string[];
      env?: AgyAcpMcpServerEnvVar[];
    }
  | {
      type: "http" | "sse";
      name: string;
      url: string;
      headers?: AgyAcpMcpServerHeader[];
    };

export interface AgyAcpSessionConfig {
  /** 底层 ACP provider：默认 `"agy"`（`agy acp`），也支持官方 `"gemini"`（`gemini --experimental-acp`）。 */
  acpProvider?: AcpCliProvider;
  cwd?: string;
  env?: Record<string, string | undefined>;
  /** 目标模型。匹配 `configOptions` 里的值；匹配不到只告警、不阻塞。 */
  model?: string;
  /** 自动从 ACP 动态 `configOptions` 挑选最便宜模型，并在未传更高 `reasoningEffort` 时降到 `"low"` 推理档。 */
  preferCheapModel?: boolean;
  /**
   * 本次 turn 的目标推理档（`low|medium|high|xhigh|max|ultra`）。
   * ACP 侧走 `session/set_config_option {configId: "thought_level"}`：只下发服务端
   * **广告过**的值，超出广告集时单调向下钳位并告警；缺失该选项则不阻塞 turn。
   */
  reasoningEffort?: string;
  /**
   * ACP 的 `session/new` 没有 systemPrompt 字段，这里在冷启动首个 prompt 前
   * 追加一次（与 `buildCliPrompt` 对无原生 systemPrompt provider 的处理一致）。
   */
  systemPrompt?: string;
  /**
   * 沿用 `CliExecuteOptions.yolo` 语义：
   * - `true`/未设置：把 ACP 的 `session/request_permission` 自动批准为 allow；
   * - `false`：若提供 `onPermissionRequest` 则交互询问，否则自动拒绝并加 `--sandbox`。
   */
  yolo?: boolean;
  /** 即使 `yolo !== false` 也强制把 `session/request_permission` 转发给 `onPermissionRequest` 交互审批。 */
  interactiveApproval?: boolean;
  /** 宿主交互式权限审批回调（对接 TUI / Desktop / Web ActionGate）。 */
  onPermissionRequest?: AcpPermissionHandler;
  /** 工具白黑名单与纯文本零工具围栏（高于 `yolo`）。 */
  toolFence?: AcpToolFencePolicy;
  /** 显式指定待通过 `session/load` 恢复的服务端 `acpSessionId`（缺省时自动查询本地持久会话索引）。 */
  resumeAcpSessionId?: string;
  /** 额外允许目录（`--add-dir` / `--include-directories`），同时作为 fs/terminal 沙箱边界。 */
  addDirs?: string[];
  /** ACP `session/new` & `session/load` 注入的 MCP servers（标准 ACP 扩展）。 */
  mcpServers?: AgyAcpMcpServerConfig[];
  /**
   * 启用 `agy acp --process-per-session`（agy 1.5.25+）：每个会话由独立 worker 进程服务，
   * 支持 HTTP MCP server 隔离以及多会话并发。默认开启，可通过 `false` 或 `NOLO_AGY_ACP_PROCESS_PER_SESSION=0` 关闭。
   */
  processPerSession?: boolean;
  /** 测试与自定义安装用：覆盖可执行文件路径及前置参数（如 `node gemini.js`）。 */
  binPath?: string;
  binArgs?: string[];
  idleTimeoutMs?: number;
}

export interface AgyAcpTurnResult {
  text: string;
  raw: string;
  elapsed: number;
  usage?: RawUsage;
  warnings?: string[];
  acpSessionId?: string;
  sessionLoaded?: boolean;
  reasoningText?: string;
  toolTrace?: AcpRecordedToolCall[];
  plan?: AcpPlanEntry[];
}

export interface BuildAcpProviderSpawnSpecOptions {
  binPath?: string;
  cwd?: string;
  addDirs?: readonly string[];
  processPerSession?: boolean;
  env?: NodeJS.ProcessEnv;
}

export interface AcpProviderSpawnSpec {
  bin: string;
  args: string[];
  envOverrideVar: string;
}

const SCRIPT_BIN_EXT_RE = /\.(?:[cm]?js|tsx?|mts|cts)$/i;

export function buildAcpProviderSpawnSpec(
  provider: AcpCliProvider,
  opts: BuildAcpProviderSpawnSpecOptions = {},
): AcpProviderSpawnSpec {
  const envOverrideVar = `${provider.toUpperCase()}_BIN`;
  const envBin = (opts.env?.[envOverrideVar] ?? process.env[envOverrideVar])?.trim();
  const bin = opts.binPath?.trim() || envBin || provider;
  const addDirs = (opts.addDirs ?? []).filter((d) => typeof d === "string" && d.length > 0);

  switch (provider) {
    case "agy":
      return {
        bin,
        args: [
          "acp",
          ...(opts.processPerSession !== false ? ["--process-per-session"] : []),
          ...addDirs.flatMap((d) => ["--add-dir", d]),
        ],
        envOverrideVar,
      };
    case "gemini":
      return {
        bin,
        args: [
          "--experimental-acp",
          ...addDirs.flatMap((d) => ["--include-directories", d]),
        ],
        envOverrideVar,
      };
    case "opencode":
      return {
        bin,
        args: ["acp", ...(opts.cwd ? ["--cwd", opts.cwd] : [])],
        envOverrideVar,
      };
    case "kimi":
      // Live kimi 0.39.1 accepts `--add-dir <dir>` BEFORE `acp`, not after `acp`.
      return {
        bin,
        args: [...addDirs.flatMap((d) => ["--add-dir", d]), "acp"],
        envOverrideVar,
      };
    case "copilot":
      return {
        bin,
        args: ["--acp", ...addDirs.flatMap((d) => ["--add-dir", d])],
        envOverrideVar,
      };
    case "qoder":
      return {
        bin,
        args: ["acp"],
        envOverrideVar,
      };
    case "grok":
      return {
        bin,
        args: ["agent", "stdio"],
        envOverrideVar,
      };
  }
}

export function resolveAcpSpawnInvocation(
  spec: AcpProviderSpawnSpec,
  extraPrefixArgs: readonly string[] = [],
  extraSuffixArgs: readonly string[] = [],
): { command: string; args: string[] } {
  if (SCRIPT_BIN_EXT_RE.test(spec.bin)) {
    return {
      command: process.execPath,
      args: [...extraPrefixArgs, spec.bin, ...spec.args, ...extraSuffixArgs],
    };
  }
  return {
    command: spec.bin,
    args: [...extraPrefixArgs, ...spec.args, ...extraSuffixArgs],
  };
}

export function buildAcpSpawnCommand(
  config: Pick<
    AgyAcpSessionConfig,
    "acpProvider" | "binPath" | "binArgs" | "cwd" | "yolo" | "addDirs" | "model" | "env"
  >,
  useProcessPerSession: boolean,
): { command: string; args: string[]; provider: AcpCliProvider } {
  const provider: AcpCliProvider = config.acpProvider ?? "agy";
  const spec = buildAcpProviderSpawnSpec(provider, {
    binPath: config.binPath,
    cwd: config.cwd,
    addDirs: config.addDirs,
    processPerSession: useProcessPerSession,
    env: config.env,
  });
  const prefixArgs = [...(config.binArgs ?? [])];

  if (provider === "gemini") {
    const extraGeminiArgs: string[] = [
      config.yolo === false ? "--sandbox" : "--yolo",
    ];
    if (config.model?.trim()) {
      extraGeminiArgs.push("-m", config.model.trim());
    }
    const [head, ...tail] = spec.args;
    const resolved = resolveAcpSpawnInvocation(
      { ...spec, args: [head, ...extraGeminiArgs, ...tail] },
      prefixArgs,
    );
    return { ...resolved, provider };
  }

  if (provider === "agy" && config.yolo === false) {
    const firstAddDirIdx = spec.args.indexOf("--add-dir");
    const adjustedArgs =
      firstAddDirIdx === -1
        ? [...spec.args, "--sandbox"]
        : [...spec.args.slice(0, firstAddDirIdx), "--sandbox", ...spec.args.slice(firstAddDirIdx)];
    const resolved = resolveAcpSpawnInvocation({ ...spec, args: adjustedArgs }, prefixArgs);
    return { ...resolved, provider };
  }

  const resolved = resolveAcpSpawnInvocation(spec, prefixArgs);
  return { ...resolved, provider };
}

// ── 小工具 ────────────────────────────────────────────────────────────────────

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function createAbortError(message = "agy ACP execution aborted"): DOMException {
  return new DOMException(message, "AbortError");
}

/**
 * `session/prompt` 超时原因：
 * - `no_output`：turn 在跑，但 agent 已经 `AGY_ACP_NO_OUTPUT_TIMEOUT_MS` 没吐任何帧 → 真卡死；
 * - `total`：墙钟上限先到（agent 可能一直在慢慢干活）→ 只是「这次没跑完」。
 *
 * 文案是分类契约的一部分：`no_output` 必须命中 `runFailureClass` 的 STALLED_PATTERN
 * （`stalled (no output for Ns)`），`total` 里绝不能出现 stall 字样（墙钟超时 ≠ 无进展）。
 */
export type AgyAcpTimeoutKind = "no_output" | "total";

export interface AgyAcpTimeoutDetail {
  kind: AgyAcpTimeoutKind;
  /** 最后一个有效事件（`session/update:<kind>` / `rpc-response` / `terminal-output` …）。 */
  lastEventKind: string;
  /** 距最后一个有效事件过去了多久。 */
  idleMs: number;
}

/** `request` 超时：单独一个类型，好让上层决定要不要回收子进程。 */
export class AgyAcpRequestTimeoutError extends Error {
  readonly kind: AgyAcpTimeoutKind | "unspecified";
  readonly lastEventKind: string;
  readonly idleMs: number;

  constructor(
    readonly timedOutMethod: string,
    detail?: AgyAcpTimeoutDetail,
  ) {
    super(
      detail === undefined
        ? `agy ACP request timed out: ${timedOutMethod}`
        : detail.kind === "no_output"
          ? `agy ACP request timed out: ${timedOutMethod} stalled (no output for ${Math.round(detail.idleMs / 1000)}s, ` +
            `lastEvent=${detail.lastEventKind}; 长静默活可用 NOLO_AGY_NO_OUTPUT_TIMEOUT_MS 放宽或设 0 关闭看门狗)`
          : `agy ACP request timed out: ${timedOutMethod} total timeout (lastEvent=${detail.lastEventKind}, ` +
            `idle=${detail.idleMs}ms)`,
    );
    this.name = "AgyAcpRequestTimeoutError";
    this.kind = detail?.kind ?? "unspecified";
    this.lastEventKind = detail?.lastEventKind ?? "unspecified";
    this.idleMs = detail?.idleMs ?? 0;
  }
}

/**
 * turn 级看门狗：两路计时共用一份「最后活跃」时间。
 *
 * 活跃判据只认 ACP 有效帧（解析成功的通知 / 响应 / 反向请求）与托管终端输出，
 * 不用原始 stdout/stderr 字节数——stderr 诊断、agent 的死循环日志都会造成「假活」，
 * 那种假活正是卡死检测要杀掉的东西。
 */
interface TurnWatchdog {
  readonly promise: Promise<never>;
  /** 记一次有效活跃事件；同时刷新 idle 计时。 */
  noteActivity(eventKind: string): void;
  dispose(): void;
}

/**
 * `setTimeout` 的延迟是 32 位有符号整数：超过 `2^31-1` 会被 Node/Bun 钳到 1ms，并打一条
 * TimeoutOverflowWarning。运维想「基本等于关掉」时自然会写 `9999999999`，那会让每一轮 turn
 * 立刻以 no_output 失败。钳制放在这里，覆盖所有调用方（不只 env 旋钮那条路径）。
 */
const MAX_TIMER_DELAY_MS = 2_147_483_647;
const clampTimerDelay = (ms: number): number => Math.min(ms, MAX_TIMER_DELAY_MS);

function createTurnWatchdog(options: { totalMs: number; noOutputMs: number }): TurnWatchdog {
  let lastEventKind = "turn-start";
  let lastActivityAt = Date.now();
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let totalTimer: ReturnType<typeof setTimeout> | null = null;
  let settled = false;
  let rejectPromise: (error: Error) => void = () => {};
  const promise = new Promise<never>((_resolve, reject) => {
    rejectPromise = reject;
  });
  // 计时器可能先于 race 注册就触发（noOutputMs 极小时）：先挂一个空 catch，避免 unhandled rejection。
  promise.catch(() => {});

  const clearIdle = () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };
  const clearTotal = () => {
    if (totalTimer) {
      clearTimeout(totalTimer);
      totalTimer = null;
    }
  };
  const dispose = () => {
    clearIdle();
    clearTotal();
  };
  const fire = (kind: AgyAcpTimeoutKind) => {
    if (settled) return;
    settled = true;
    dispose();
    rejectPromise(
      new AgyAcpRequestTimeoutError("session/prompt", {
        kind,
        lastEventKind,
        idleMs: Date.now() - lastActivityAt,
      }),
    );
  };
  const armIdle = () => {
    clearIdle();
    if (options.noOutputMs <= 0) return;
    idleTimer = setTimeout(() => fire("no_output"), clampTimerDelay(options.noOutputMs));
    (idleTimer as { unref?: () => void }).unref?.();
  };

  armIdle();
  if (options.totalMs > 0) {
    totalTimer = setTimeout(() => fire("total"), clampTimerDelay(options.totalMs));
    (totalTimer as { unref?: () => void }).unref?.();
  }

  return {
    promise,
    noteActivity(eventKind: string) {
      if (settled) return;
      lastEventKind = eventKind;
      lastActivityAt = Date.now();
      armIdle();
    },
    dispose,
  };
}

interface JsonRpcErrorShape {
  code: number;
  message: string;
}

function toRpcError(value: unknown): JsonRpcErrorShape | null {
  const record = asRecord(value);
  if (!record) return null;
  const code = asNumber(record.code);
  const message = asString(record.message);
  if (code === undefined && message === undefined) return null;
  return { code: code ?? -32000, message: message ?? "unknown JSON-RPC error" };
}

/** ACP 的 usage 字段是 camelCase，agy 的 print 输出是 snake_case，两种都吃。 */
export function normalizeAcpUsage(value: unknown): RawUsage | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const pick = (...keys: string[]): number | undefined => {
    for (const key of keys) {
      const found = asNumber(record[key]);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const input = pick("inputTokens", "input_tokens", "prompt_tokens");
  const output = pick("outputTokens", "output_tokens", "completion_tokens");
  const total = pick("totalTokens", "total_tokens");
  const cacheRead = pick("cachedReadTokens", "cache_read_tokens", "cache_read_input_tokens");
  if (input === undefined && output === undefined && total === undefined && cacheRead === undefined) {
    return undefined;
  }
  return {
    ...(input !== undefined ? { input_tokens: input } : {}),
    ...(output !== undefined ? { output_tokens: output } : {}),
    ...(total !== undefined ? { total_tokens: total } : {}),
    ...(cacheRead !== undefined ? { cache_read_input_tokens: cacheRead } : {}),
  } as RawUsage;
}

// ── JSON-RPC over stdio ───────────────────────────────────────────────────────

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * 单条管道的 JSON-RPC peer：负责按行拆包、按 id 配对、反向请求分发。
 * 不持有子进程生命周期（由 AgyAcpSession 负责）。
 */
class AcpRpcPeer {
  private buffer = "";
  private readonly decoder = new StringDecoder("utf8");
  private readonly pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private disposed = false;
  /** 消费方（onChunk/onToolEvent）抛错被兜住的次数：交给上层转成 warning，别静默丢帧。 */
  private droppedNotifications = 0;

  constructor(
    private readonly writeLine: (line: string) => void,
    private readonly onRequest: (method: string, params: unknown) => Promise<unknown>,
    private readonly onNotification: (method: string, params: unknown) => void,
    /** 每解析成功一条 ACP 有效帧就回调一次（卡死看门狗的活跃判据）。 */
    private readonly onFrame?: (frame: Record<string, unknown>) => void,
  ) {}

  /** 喂入 stdout 字节流。 */
  feed(chunk: Buffer | string): void {
    this.buffer += typeof chunk === "string" ? chunk : this.decoder.write(chunk);
    while (true) {
      const newlineIndex = this.buffer.indexOf("\n");
      if (newlineIndex < 0) return;
      const line = this.buffer.slice(0, newlineIndex).trim();
      this.buffer = this.buffer.slice(newlineIndex + 1);
      if (line) this.handleLine(line);
    }
  }

  private handleLine(line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      // 诊断行/被截断的行不该让整条管道死掉。
      return;
    }
    const message = asRecord(parsed);
    if (!message) return;

    // 有效 ACP 帧 = 活跃证据（通知 / 响应 / 反向请求都算）。
    try {
      this.onFrame?.(message);
    } catch {
      // 活跃打点不能污染管道：它的失败绝不该让这一帧丢掉。
    }

    const id = asNumber(message.id);
    const method = asString(message.method);

    if (method === undefined) {
      // response
      if (id === undefined) return;
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      if (pending.timer) clearTimeout(pending.timer);
      const error = toRpcError(message.error);
      if (error) {
        pending.reject(new Error(`${error.message} (code ${error.code})`));
        return;
      }
      pending.resolve(message.result);
      return;
    }

    if (id === undefined) {
      // 通知处理（session/update → 上层 onChunk/onToolEvent）在 stdout 的 data 监听器里同步执行：
      // 让消费方的 throw 冒出去就是宿主级 uncaught exception，还会把缓冲区卡在半帧。
      // 通知没有回错误帧的地方，只能就地兜住。
      try {
        this.onNotification(method, message.params);
      } catch {
        // 丢弃这一条通知，管道继续可用；计数交给上层转成 warning，避免静默丢掉流式片段。
        this.droppedNotifications += 1;
      }
      return;
    }

    // agent → client 请求（Promise.resolve().then 兜住 handler 的同步 throw）
    void Promise.resolve()
      .then(() => this.onRequest(method, message.params))
      .then(
      (result) => this.send({ jsonrpc: "2.0", id, result: result ?? null }),
      (error: unknown) =>
        this.send({
          jsonrpc: "2.0",
          id,
          error: {
            code: -32603,
            message: error instanceof Error ? error.message : String(error),
          },
        }),
    );
  }

  /** 发请求并等回复；`timeoutMs <= 0` 表示不设超时。 */
  request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (this.disposed) {
      return Promise.reject(new Error(`agy ACP peer is closed (request ${method})`));
    }
    const id = this.nextId++;
    return new Promise<unknown>((resolvePromise, rejectPromise) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              this.pending.delete(id);
              rejectPromise(new AgyAcpRequestTimeoutError(method));
            }, timeoutMs)
          : null;
      (timer as { unref?: () => void } | null)?.unref?.();
      this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  /** 发通知（无回复）。 */
  notify(method: string, params: unknown): void {
    if (this.disposed) return;
    this.send({ jsonrpc: "2.0", method, params });
  }

  /** 取走并清零「被兜住的消费方异常」计数。 */
  takeDroppedNotifications(): number {
    const dropped = this.droppedNotifications;
    this.droppedNotifications = 0;
    return dropped;
  }

  private send(payload: Record<string, unknown>): void {
    try {
      this.writeLine(`${JSON.stringify(payload)}\n`);
    } catch {
      // 管道已关闭：由 exit 处理统一收尾。
    }
  }

  /** 关闭：所有在途请求立刻失败，避免悬挂的 await。 */
  dispose(reason: Error): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(reason);
    }
    this.buffer = "";
  }
}

// ── 会话实现 ──────────────────────────────────────────────────────────────────

const ACP_MODEL_EFFORT_SUFFIX_RE = /^(.+)-(low|medium|high|xhigh|max)$/i;

export interface ResolvedAcpModelAndEffort {
  /** 解析后应下发给 ACP `model` configOption 的值；未匹配到时为 null。 */
  model: string | null;
  /** 从带后缀模型名（如 `gemini-4-hydrogen-low`）拆分出的推理档位；精确命中或无后缀时为 undefined。 */
  derivedEffort?: string;
}

/**
 * `agy models`（--print 口径）列出的是带档位后缀的模型名（如 `gemini-4-hydrogen-low`、
 * `claude-sonnet-5-5-medium`），而 `agy acp` 的 `session/new` 广告的是不带后缀的基名
 * （`gemini-4-hydrogen`、`claude-sonnet-5-5`）+ 独立的 `thought_level` 选项。
 *
 * 精确匹配优先；若未命中且末尾带 `-(low|medium|high|xhigh|max)` 后缀，尝试按基名匹配并
 * 拆出 `derivedEffort` 交给 `thought_level`，避免所有现有 `agy` agent 静默退回默认慢模型。
 */
export function resolveAcpModelAndEffort(
  modelOption: AgyAcpConfigOption | null,
  requestedModel: string | undefined,
): ResolvedAcpModelAndEffort {
  const trimmed = requestedModel?.trim();
  if (!trimmed || !modelOption) return { model: null };
  if (modelOption.options.some((option) => option.value === trimmed)) {
    return { model: trimmed };
  }
  const match = ACP_MODEL_EFFORT_SUFFIX_RE.exec(trimmed);
  if (!match) return { model: null };
  const [, base, suffix] = match;
  const baseHit = modelOption.options.find((option) => option.value === base);
  if (!baseHit) return { model: null };
  return { model: baseHit.value, derivedEffort: suffix.toLowerCase() };
}

const ACP_EXPENSIVE_MODEL_RE = /(?:^|[-/_])(?:neon|orchestrator|opus|ultra|pro)(?:$|[-/_])/i;
const ACP_CHEAP_TIER0_RE = /(?:^|[-/_])(?:flash|lite|mini|haiku|luna|highspeed)(?:$|[-/_])/i;
const ACP_CHEAP_HYDROGEN_RE = /(?:^|[-/_])hydrogen(?:$|[-/_])/i;
const ACP_CHEAP_SONNET_RE = /(?:^|[-/_])(?:argon|sonnet|sol)(?:$|[-/_])/i;

/**
 * 从 ACP 动态 `configOptions` 的模型列表中按成本从低到高挑选最便宜的模型：
 * - 显式重型词（`neon|orchestrator|opus|ultra|pro`）降到旗舰档，防止 `gemini-pro-orchestrator-argon` 误命中便宜档
 * - Tier 0: `flash|lite|mini|haiku|luna|highspeed`（带 `-low` 更优先）
 * - Tier 1: `hydrogen`（`-low` > `-medium` > 无后缀 > `-high`）
 * - Tier 2: `sonnet|argon|sol`（`-low` > `-medium` > 无后缀 > `-high`）
 * - Tier 3: 其他非旗舰模型（如 `carbon`）
 * - Tier 4: 旗舰/重型模型（`-low` 优先，其次 `currentValue`）
 */
export function pickCheapestAcpModel(modelOption: AgyAcpConfigOption | null): string | null {
  if (!modelOption || modelOption.options.length === 0) return null;

  const tier0SuffixRank = (value: string): number => {
    if (/-low$/i.test(value)) return 0;
    if (!ACP_MODEL_EFFORT_SUFFIX_RE.test(value)) return 1;
    if (/-medium$/i.test(value)) return 2;
    if (/-high$/i.test(value)) return 3;
    return 4;
  };

  const tier1SuffixRank = (value: string): number => {
    if (/-low$/i.test(value)) return 0;
    if (/-medium$/i.test(value)) return 1;
    if (!ACP_MODEL_EFFORT_SUFFIX_RE.test(value)) return 2;
    if (/-high$/i.test(value)) return 3;
    return 4;
  };

  const scoreOption = (value: string): number => {
    if (ACP_EXPENSIVE_MODEL_RE.test(value)) {
      if (/-low$/i.test(value)) return 40;
      if (/-medium$/i.test(value)) return 41;
      if (modelOption.currentValue && value === modelOption.currentValue) return 50;
      return 51 + tier1SuffixRank(value);
    }
    if (ACP_CHEAP_TIER0_RE.test(value)) {
      return tier0SuffixRank(value);
    }
    if (ACP_CHEAP_HYDROGEN_RE.test(value)) {
      return 10 + tier1SuffixRank(value);
    }
    if (ACP_CHEAP_SONNET_RE.test(value)) {
      return 20 + tier1SuffixRank(value);
    }
    return 30 + tier1SuffixRank(value);
  };

  let best = modelOption.options[0];
  let bestScore = scoreOption(best.value);
  for (let i = 1; i < modelOption.options.length; i++) {
    const candidate = modelOption.options[i];
    const candidateScore = scoreOption(candidate.value);
    if (candidateScore < bestScore) {
      best = candidate;
      bestScore = candidateScore;
    }
  }
  return best.value;
}

export interface AgyAcpConfigOption {
  id: string;
  name: string;
  category: string | null;
  currentValue: string | null;
  options: AgyAcpModelOption[];
}

function parseModelOptions(raw: unknown): AgyAcpModelOption[] {
  if (!Array.isArray(raw)) return [];
  const result: AgyAcpModelOption[] = [];
  for (const item of raw) {
    const record = asRecord(item);
    if (!record) continue;
    const value = asString(record.value) ?? asString(record.modelId) ?? asString(record.id);
    if (!value) continue;
    result.push({
      value,
      name: asString(record.name) ?? value,
      ...(asString(record.description) ? { description: asString(record.description) as string } : {}),
    });
  }
  return result;
}

/**
 * 解析 `session/new` / `session/set_config_option` 返回的配置项。
 * 同时兼容较新的 `models: { currentModelId, availableModels }` 形状。
 */
export function parseConfigOptions(result: unknown): AgyAcpConfigOption[] {
  const record = asRecord(result);
  if (!record) return [];
  const options: AgyAcpConfigOption[] = [];

  for (const raw of Array.isArray(record.configOptions) ? record.configOptions : []) {
    const item = asRecord(raw);
    if (!item) continue;
    const id = asString(item.id);
    if (!id) continue;
    options.push({
      id,
      name: asString(item.name) ?? id,
      category: asString(item.category) ?? null,
      currentValue: asString(item.currentValue) ?? null,
      options: parseModelOptions(item.options),
    });
  }

  const models = asRecord(record.models);
  if (models && options.every((option) => !isModelOption(option))) {
    const available = parseModelOptions(models.availableModels);
    if (available.length > 0) {
      options.push({
        id: "model",
        name: "Model",
        category: "model",
        currentValue: asString(models.currentModelId) ?? null,
        options: available,
      });
    }
  }

  return options;
}

function isModelOption(option: AgyAcpConfigOption): boolean {
  const haystack = `${option.id} ${option.name} ${option.category ?? ""}`.toLowerCase();
  return haystack.includes("model");
}

export function pickModelOption(options: AgyAcpConfigOption[]): AgyAcpConfigOption | null {
  const byCategory = options.find((option) => {
    const category = (option.category ?? "").toLowerCase();
    return category === "model" || category === "model_config";
  });
  if (byCategory) return byCategory;
  return options.find(isModelOption) ?? null;
}

/** agy 广告的推理档 configOption 标识（category 与 id 实测都是 `thought_level`）。 */
const THOUGHT_LEVEL_ID = "thought_level";

/**
 * 找出承载推理档的 configOption：优先 `category === "thought_level"`，回退 `id === "thought_level"`。
 * 缺失 = 服务端不广告档位（老版本 / 别的 agent），调用方跳过并告警，**不阻塞 turn**。
 */
export function pickThoughtLevelOption(options: AgyAcpConfigOption[]): AgyAcpConfigOption | null {
  const byCategory = options.find(
    (option) => (option.category ?? "").toLowerCase() === THOUGHT_LEVEL_ID,
  );
  if (byCategory) return byCategory;
  return options.find((option) => option.id.toLowerCase() === THOUGHT_LEVEL_ID) ?? null;
}

/**
 * 档位的单调序（复用 `REASONING_EFFORT_OPTIONS` 的顺序作为单一真值，不另造一套枚举）。
 * 未知值（服务端自造的字面量）返回 -1：只可能被「精确命中」用上，不参与钳位比较。
 */
function effortRank(value: string): number {
  return REASONING_EFFORT_OPTIONS.indexOf(
    value.trim().toLowerCase() as (typeof REASONING_EFFORT_OPTIONS)[number],
  );
}

export type ThoughtLevelResolution =
  | { kind: "exact"; option: AgyAcpConfigOption; value: string }
  | { kind: "clamped"; option: AgyAcpConfigOption; value: string; requested: string }
  | { kind: "no-match"; option: AgyAcpConfigOption; requested: string };

/**
 * 把请求档位落到服务端**广告过**的值上：精确命中优先；否则单调向下钳到广告列表里
 * 不高于请求档的最高档。绝不硬编码未广告的值——agy 对未广告档位是 -32602 硬拒绝
 * （实测：`Thinking level "max" is not offered for model "Gemini 4 Neon"`）。
 */
export function resolveThoughtLevel(
  configOptions: AgyAcpConfigOption[],
  requestedEffort: string,
): ThoughtLevelResolution | { kind: "missing" } {
  const option = pickThoughtLevelOption(configOptions);
  if (!option) return { kind: "missing" };
  const requested = requestedEffort.trim();
  const normalized = requested.toLowerCase();
  const exact = option.options.find((candidate) => candidate.value.toLowerCase() === normalized);
  if (exact) return { kind: "exact", option, value: exact.value };

  const requestedRank = effortRank(normalized);
  if (requestedRank >= 0) {
    let best: { value: string; rank: number } | null = null;
    for (const candidate of option.options) {
      const rank = effortRank(candidate.value);
      if (rank < 0 || rank > requestedRank) continue;
      if (!best || rank > best.rank) best = { value: candidate.value, rank };
    }
    if (best) return { kind: "clamped", option, value: best.value, requested };
  }
  return { kind: "no-match", option, requested };
}

interface TerminalState {
  child: ChildProcess;
  output: string;
  truncated: boolean;
  exitCode: number | null;
  signal: string | null;
  exited: boolean;
  waiters: Array<() => void>;
}

class AgyAcpSession {
  private peer: AcpRpcPeer | null = null;
  private proc: ChildProcess | null = null;
  private acpSessionId: string | null = null;
  private configOptions: AgyAcpConfigOption[] = [];
  private appliedModel: string | null = null;
  /**
   * 已下发过的 `thought_level` 令牌（`configId=value`）。任何让 `configOptions` 可能变旧的
   * 节点（session/new、session/load、applyModel 刷新、进程重启）都必须清掉，否则陈旧缓存
   * 会让新模型/新会话跳过下发。
   */
  private appliedThoughtLevel: string | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private turnQueue: Promise<unknown> = Promise.resolve();
  private history: Array<{ role: "user" | "assistant"; content: string }> = [];
  private stderrTail = "";
  private systemPromptSent = false;
  /** 进程被回收/崩溃后置位：下一轮需要把历史作为上下文前导重发。 */
  private needsContextReplay = false;
  /**
   * 显式状态：并发门只认 occupied（starting|warm），不能用 isWarm() 充当「是否占槽」——
   * 握手窗口内 acpSessionId 还没回来，用 isWarm() 会让本机同时起两个 agy。
   */
  private state: "starting" | "warm" | "closed" = "starting";
  /** 进程组终止（含升级 kill）进行中：这段时间仍算占槽，否则新旧 agy 进程会并存。 */
  private terminating = false;
  /**
   * 注册表已关闭：会话不可复生。否则排在 turnQueue 里的 turn 会在 ensureReady 里看到
   * proc/peer 都空就 start() 拉起一个新进程，而它不在注册表里（liveSessionCount 数不到），
   * 本机就能再起第二个 agy。
   */
  private retired = false;
  private terminatePromise: Promise<void> | null = null;
  private loadSessionSupported = false;
  private imagePromptSupported = false;
  private embeddedContextSupported = false;
  private agentCapabilities: Record<string, unknown> | null = null;
  private sessionLoadedInLastHandshake = false;
  private readonly sessionApprovedTools = new Set<string>();
  private toolSummaries: string[] = [];
  private activeTurnPermissionHandler: AcpPermissionHandler | undefined;
  private readonly terminals = new Map<string, TerminalState>();
  private readonly warnings: string[] = [];
  /** 当前 turn 的卡死看门狗（只在 `session/prompt` 期间存在）。 */
  private turnWatchdog: TurnWatchdog | null = null;
  /** 最后一个有效事件，用于崩溃/超时的诊断文案。 */
  private lastEventKind = "none";

  constructor(
    private key: string,
    private config: AgyAcpSessionConfig,
  ) {}

  isWarm(): boolean {
    return this.state === "warm" && this.proc !== null && this.acpSessionId !== null;
  }

  /** 是否已经历过至少一轮对话（调用方据此决定后续是否只发增量 user 消息）。 */
  hasHistory(): boolean {
    return this.history.length > 0;
  }

  /** 最近一次冷启动握手是否已通过 `session/load` 成功接回服务端会话，或已有本地历史。 */
  didLoadSession(): boolean {
    return this.sessionLoadedInLastHandshake || this.history.length > 0;
  }

  /** 是否启用了 `--process-per-session` 隔离模式。 */
  usesProcessPerSession(): boolean {
    return configUsesProcessPerSession(this.config);
  }

  providerName(): AcpCliProvider {
    return this.config.acpProvider ?? "agy";
  }

  /**
   * 后台预热：提前完成 spawn + initialize + session/new + applyModel + applyThoughtLevel。
   * 串行挂在 turnQueue 上：如果用户在预热未完时直接回车发消息，prompt 会无缝衔接而不会重复拉起进程。
   */
  prewarm(): Promise<void> {
    if (this.isWarm()) return Promise.resolve();
    const run = async () => {
      if (this.retired || this.isWarm()) return;
      this.clearIdleTimer();
      try {
        const peer = await this.ensureReady({});
        const sessionId = this.acpSessionId;
        if (sessionId) {
          const derivedEffort = await this.applyModel(peer, sessionId);
          await this.applyThoughtLevel(peer, sessionId, derivedEffort);
        }
      } finally {
        if (this.proc) this.touchIdleTimer();
      }
    };
    const next = this.turnQueue.then(run, run);
    this.turnQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /** 是否占着本机唯一的 agy 委托槽（含握手窗口与终止中的窗口）。 */
  isOccupyingSlot(): boolean {
    return this.state !== "closed" || this.terminating;
  }

  /** 注册表关闭时调用：此后任何 turn 都不许再拉起新进程。 */
  retire(): void {
    this.retired = true;
  }

  private assertNotRetired(): void {
    if (this.retired) {
      throw new Error(
        `agy ACP session "${this.key}" was closed; refusing to start a new agent process. ` +
          "Start a new cli session instead.",
      );
    }
  }

  updateConfig(config: AgyAcpSessionConfig): void {
    this.config = config;
  }

  adoptKey(newKey: string): void {
    this.key = newKey;
    if (this.acpSessionId && !newKey.includes(":pending:")) {
      savePersistedAcpSession(
        newKey,
        {
          acpSessionId: this.acpSessionId,
          provider: this.providerName(),
          cwd: this.config.cwd || process.cwd(),
          newToolSummaries: this.toolSummaries,
        },
        this.config.env,
      );
    }
  }

  getModelOptions(): AgyAcpModelOption[] {
    const modelOption = pickModelOption(this.configOptions);
    return modelOption ? [...modelOption.options] : [];
  }

  getWarnings(): string[] {
    return [...this.warnings];
  }

  /** 串行化同一 session 的 turn：ACP 一个会话同时只能跑一个 prompt。 */
  prompt(input: string, options: AgyAcpPromptOptions): Promise<AgyAcpTurnResult> {
    const run = () => this.runTurn(input, options);
    const next = this.turnQueue.then(run, run);
    this.turnQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async runTurn(input: string, options: AgyAcpPromptOptions): Promise<AgyAcpTurnResult> {
    this.assertNotRetired();
    if (options.signal?.aborted) {
      // 从没启动过进程时不能把 state 留在 starting：那会让本机唯一的 agy 槽被永久占用
      // （isOccupyingSlot → assertAgyPrintAllowed 一直挡住 subagent），而且没有 timer 来回收。
      if (!this.proc && !this.peer) this.state = "closed";
      throw createAbortError("agy ACP execution was aborted before start");
    }

    const start = Date.now();
    const warningsBefore = this.warnings.length;
    // turn 进行中绝不允许空闲回收把进程杀掉（默认 idle 10 分钟 == 默认 turn 超时 10 分钟，两者会竞速）。
    this.clearIdleTimer();
    try {
      return await this.runTurnInner(input, options, start, warningsBefore);
    } finally {
      // 统一收口：成功 / 失败 / 超时 / 取消都必须恢复空闲计时。漏掉任一条，warm 会话
      // 就再没有回收器，槽被永久占用（之后所有 `agy --print` 都被门挡死）。
      if (this.proc) this.touchIdleTimer();
    }
  }

  private async runTurnInner(
    input: string,
    options: AgyAcpPromptOptions,
    start: number,
    warningsBefore: number,
  ): Promise<AgyAcpTurnResult> {
    const peer = await this.ensureReady(options);
    // 握手窗口（spawn/initialize/session/new，最长 120s）内进来的 abort 必须在这里生效：
    // 此时 signal 早已 abort，addEventListener 不会再触发，只能显式判一次。
    this.throwIfAborted(options.signal);
    const sessionId = this.acpSessionId;
    if (!sessionId) {
      throw new Error("agy ACP session is not initialised");
    }

    const derivedEffort = await this.applyModel(peer, sessionId);
    // 顺序绑定：applyModel 可能已刷新 configOptions，档位广告集以刷新后的为准。
    await this.applyThoughtLevel(peer, sessionId, derivedEffort);

    let promptText = this.buildPromptText(input);
    const cwd = this.config.cwd || process.cwd();
    const imageBuild = buildAcpPromptContentBlocks({
      promptText,
      imageInputs: options.imageInputs,
      cwd,
      imagePromptSupported: this.imagePromptSupported,
    });
    const resourceBlocks =
      options.resourceInputs && options.resourceInputs.length > 0
        ? buildAcpResourcePromptBlocks(options.resourceInputs, {
            cwd,
            allowNativeEmbeddedResource: this.embeddedContextSupported,
          })
        : [];
    let fallbackCleanup: (() => void) | undefined;
    let promptBlocks: Array<AcpPromptContentBlock | AcpResourceContentBlock> = [
      ...imageBuild.blocks.filter((b) => b.type !== "text"),
      ...resourceBlocks,
      { type: "text", text: promptText },
    ];
    if (imageBuild.fallbackInputs.length > 0 && options.buildFallbackImageBlock) {
      const fb = options.buildFallbackImageBlock(imageBuild.fallbackInputs);
      fallbackCleanup = fb.cleanup;
      if (fb.warning) this.warnings.push(fb.warning);
      if (fb.promptPrefix) {
        promptText = fb.promptPrefix + promptText;
        promptBlocks = [
          ...promptBlocks.slice(0, -1),
          { type: "text", text: promptText },
        ];
      }
    }

    const collected: string[] = [];
    const thoughtChunks: string[] = [];
    let latestPlan: AcpPlanEntry[] | undefined;
    let usage: RawUsage | undefined;
    let stopReason = "end_turn";
    const toolEvents = new AgyAcpToolEventTracker(() => Date.now(), this.providerName());

    const onUpdate = (params: unknown) => {
      const record = asRecord(params);
      if (!record) return;
      const update = asRecord(record.update) ?? record;
      if (!update) return;
      const kind = asString(update.sessionUpdate) ?? asString(update.type);
      if (kind === "agent_message_chunk") {
        const content = asRecord(update.content);
        const text = asString(content?.text);
        if (text) {
          collected.push(text);
          options.onChunk?.(text);
        }
        return;
      }
      if (kind === "agent_thought_chunk") {
        const content = asRecord(update.content);
        const text = asString(content?.text);
        if (text) {
          thoughtChunks.push(text);
          options.onThoughtChunk?.(text);
        }
        return;
      }
      if (kind === "plan") {
        const parsedPlan = parseAcpPlanUpdate(update);
        if (parsedPlan) {
          latestPlan = parsedPlan;
          options.onPlanUpdate?.(parsedPlan);
        }
        return;
      }
      if (kind === "tool_call" || kind === "tool_call_update") {
        const event = toolEvents.handleUpdate(update, options.toolEventRound ?? 1);
        if (event) options.onToolEvent?.(event);
        return;
      }
    };

    this.updateHandlers = { onUpdate };
    this.activeTurnPermissionHandler = options.onPermissionRequest ?? this.config.onPermissionRequest;

    const timeoutMs = options.timeoutMs ?? 0;
    const noOutputTimeoutMs = options.noOutputTimeoutMs ?? AGY_ACP_NO_OUTPUT_TIMEOUT_MS;
    // 超时判定不再交给 peer 自己的计时器：那个计时器只看得到墙钟，拿不到「上一次有效事件」，
    // 也就没法区分「卡死」与「在慢慢干活」。
    const watchdog = createTurnWatchdog({ totalMs: timeoutMs, noOutputMs: noOutputTimeoutMs });
    this.turnWatchdog = watchdog;
    this.lastEventKind = "turn-start";
    const turnPromise = peer.request(
      "session/prompt",
      { sessionId, prompt: promptBlocks },
      0,
    );

    let abortHandler: (() => void) | null = null;
    const abortPromise = new Promise<never>((_, rejectPromise) => {
      if (!options.signal) return;
      abortHandler = () => rejectPromise(createAbortError());
      options.signal.addEventListener("abort", abortHandler, { once: true });
    });

    let promptResult: unknown;
    try {
      const races: Array<Promise<unknown>> = [turnPromise, watchdog.promise];
      if (options.signal) races.push(abortPromise);
      promptResult = await Promise.race(races);
    } catch (error) {
      this.updateHandlers = null;
      this.turnWatchdog = null;
      watchdog.dispose();
      if (options.signal?.aborted) {
        // 先礼貌取消；agent 确认取消就保留会话（下一轮不用付全量历史重放），
        // 只有宽限期内不结束才终止进程组（保证不残留 agent 进程）。
        const outcome = await this.cancelTurn(sessionId, turnPromise);
        if (outcome === "timeout") {
          throw attachExecutionStoppedPromise(
            createAbortError("agy ACP execution was aborted (cancel not acknowledged)"),
            this.terminate("aborted"),
          );
        }
        throw createAbortError("agy ACP execution was aborted");
      }
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof AgyAcpRequestTimeoutError) {
        // 超时不等于 agent 停下：先补一个 cancel；宽限期内不结束就终止进程组。
        // 旧实现对超时是「发个通知就跑」，卡死的 agent 会一直占住本机唯一的 agy 槽。
        const outcome = await this.cancelTurn(sessionId, turnPromise);
        if (outcome === "timeout") {
          await this.terminate("timeout");
        }
        throw error;
      }
      // 运行期命中配额/限流必须上抛：只记 warning 会让上层当成普通失败重试，
      // 白白再烧一轮（保留原始 402/429 文本，别让上游只能看到加工后的分类）。
      const quota = detectCliProviderQuotaLimit("agy", "", `${message}\n${this.stderrTail}`, null);
      if (quota.limited) {
        throw new CliProviderQuotaError("agy", `${quota.message ?? "Agy reported quota/limit"}: ${message}`);
      }
      if (/Authentication required/i.test(message)) {
        // session/prompt 阶段也可能报认证：与握手期共用同一句可操作提示，别把裸错误码丢给用户。
        throw new Error(
          `${message} — agy ACP requires an interactive sign-in. Run \`agy acp --login\` once in a terminal, then retry.`,
        );
      }
      throw error;
    } finally {
      if (abortHandler && options.signal) options.signal.removeEventListener("abort", abortHandler);
      this.updateHandlers = null;
      this.activeTurnPermissionHandler = undefined;
      this.turnWatchdog = null;
      watchdog.dispose();
      fallbackCleanup?.();
    }

    // 竞速结束再判一次：被用户停止的 turn 不得写回历史，也不得当成正常结果返回。
    if (options.signal?.aborted) {
      throw createAbortError("agy ACP execution was aborted");
    }

    const resultRecord = asRecord(promptResult);
    stopReason = asString(resultRecord?.stopReason) ?? "end_turn";
    usage = normalizeAcpUsage(resultRecord?.usage);

    // 消费方异常被 peer 兜住后，计数在这里转成 turn 级 warning（放在 cancelled/refusal 判定之前，
    // 保证被取消的回合也能看到丢帧告警）。
    const droppedNotifications = this.peer?.takeDroppedNotifications() ?? 0;
    if (droppedNotifications > 0) {
      this.warnings.push(
        `agy ACP dropped ${droppedNotifications} session/update notification(s): a stream handler threw`,
      );
    }

    const text = collected.join("");
    const reasoningText = thoughtChunks.join("");
    const toolTrace = toolEvents.getRecordedTrace();
    const compactTools = toolEvents.getCompactSummaries();
    if (compactTools.length > 0) {
      this.toolSummaries = [...this.toolSummaries, ...compactTools].slice(-40);
    }
    this.history.push(
      { role: "user", content: input },
      { role: "assistant", content: text },
    );
    savePersistedAcpSession(
      this.key,
      {
        acpSessionId: sessionId,
        provider: this.providerName(),
        cwd,
        newToolSummaries: compactTools,
      },
      this.config.env,
    );

    if (stopReason === "cancelled") {
      throw createAbortError("agy ACP turn was cancelled by the agent");
    }
    if (stopReason === "refusal") {
      this.warnings.push("agy ACP turn ended with stopReason=refusal");
    }

    // 只返回本轮新增的告警，不把历史告警每轮重复灌回去。
    const turnWarnings = this.warnings.slice(warningsBefore);
    const sessionLoaded = this.sessionLoadedInLastHandshake;
    this.sessionLoadedInLastHandshake = false;
    return {
      text,
      raw: text,
      elapsed: Date.now() - start,
      acpSessionId: sessionId,
      ...(sessionLoaded ? { sessionLoaded: true } : {}),
      ...(usage ? { usage } : {}),
      ...(reasoningText ? { reasoningText } : {}),
      ...(toolTrace.length > 0 ? { toolTrace } : {}),
      ...(latestPlan && latestPlan.length > 0 ? { plan: latestPlan } : {}),
      ...(turnWarnings.length > 0 ? { warnings: turnWarnings } : {}),
    };
  }

  private updateHandlers: { onUpdate: (params: unknown) => void } | null = null;

  private throwIfAborted(signal: AbortSignal | undefined): void {
    if (!signal?.aborted) return;
    throw createAbortError("agy ACP execution was aborted during handshake");
  }

  /** 一条 ACP 有效帧算一次 turn 活跃：通知、响应、反向请求都说明 agent 还活着。 */
  private noteAcpFrame(frame: Record<string, unknown>): void {
    const method = asString(frame.method);
    if (method === undefined) {
      this.noteTurnActivity("rpc-response");
      return;
    }
    if (method === "session/update") {
      const record = asRecord(frame.params);
      const update = asRecord(record?.update) ?? record;
      const kind = asString(update?.sessionUpdate) ?? asString(update?.type) ?? "update";
      this.noteTurnActivity(`session/update:${kind}`);
      return;
    }
    this.noteTurnActivity(`agent-request:${method}`);
  }

  private noteTurnActivity(eventKind: string): void {
    this.lastEventKind = eventKind;
    this.turnWatchdog?.noteActivity(eventKind);
  }

  /** 冷启动时把历史拼成上下文前导；系统提示只在首个 prompt 前注入一次。 */
  private buildPromptText(input: string): string {
    const parts: string[] = [];
    const systemPrompt = this.config.systemPrompt?.trim();
    if (systemPrompt && !this.systemPromptSent) {
      parts.push(systemPrompt);
      this.systemPromptSent = true;
    }
    if (this.needsContextReplay && (this.history.length > 0 || this.toolSummaries.length > 0)) {
      const replayBlocks: string[] = [];
      if (this.toolSummaries.length > 0) {
        replayBlocks.push(
          `[此会话此前已执行过的工具操作摘要]\n${this.toolSummaries.map((s) => `- ${s}`).join("\n")}`,
        );
      }
      if (this.history.length > 0) {
        const transcript = this.history
          .map((entry, index) => `[${index + 1}] ${entry.role === "user" ? "用户" : "助手"}\n${entry.content.trim()}`)
          .join("\n\n");
        replayBlocks.push(transcript);
      }
      parts.push(
        ["以下是同一会话此前已发生的对话（进程重启后重建上下文），请延续它继续回答最后一条用户消息。", ...replayBlocks].join(
          "\n\n",
        ),
      );
      this.needsContextReplay = false;
    }
    parts.push(input);
    return parts.join("\n\n");
  }

  private async ensureReady(options: AgyAcpPromptOptions): Promise<AcpRpcPeer> {
    this.assertNotRetired();
    if (this.terminatePromise) {
      // 上一次收尾还在等进程组确认（最长 12s）就先别起新进程：否则本机同时有两个 agy。
      await this.terminatePromise;
    }
    if (this.peer && this.proc && this.acpSessionId) {
      return this.peer;
    }
    if (this.peer || this.proc) {
      // 半死状态：先彻底收尾，避免两套管道并存。
      await this.terminate("restart");
    }
    return this.start();
  }

  private async start(): Promise<AcpRpcPeer> {
    this.assertNotRetired();
    if (this.providerName() === "agy" && !this.usesProcessPerSession()) assertAgyAcpAllowed();
    const cwd = this.config.cwd || process.cwd();
    const { command: binPath, args } = buildAcpSpawnCommand(this.config, this.usesProcessPerSession());

    this.state = "starting";
    this.sessionLoadedInLastHandshake = false;
    const proc = spawn(binPath, args, {
      cwd,
      env: buildCliProcessEnv(this.config.env),
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    this.proc = proc;
    this.stderrTail = "";

    const decoder = new StringDecoder("utf8");
    const peer = new AcpRpcPeer(
      (line) => {
        if (proc.stdin && !proc.stdin.destroyed) proc.stdin.write(line);
      },
      (method, params) => this.handleAgentRequest(method, params),
      (method, params) => {
        if (method === "session/update") this.updateHandlers?.onUpdate(params);
      },
      (frame) => this.noteAcpFrame(frame),
    );
    this.peer = peer;

    let settledExit = false;
    const handleExit = (code: number | null, signal: NodeJS.Signals | null) => {
      if (settledExit) return;
      settledExit = true;
      this.handleProcessGone(code, signal);
    };
    proc.on("exit", handleExit);
    proc.on("error", (error) => {
      this.stderrTail += `\n${error.message}`;
      handleExit(null, null);
    });
    proc.stdout?.on("data", (chunk: Buffer) => peer.feed(chunk));
    proc.stderr?.on("data", (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + decoder.write(chunk)).slice(-STDERR_TAIL_CHARS);
    });

    try {
      const initResult = asRecord(
        await peer.request(
          "initialize",
          {
            protocolVersion: ACP_PROTOCOL_VERSION,
            clientInfo: { name: "nolo", version: "1.0.0" },
            clientCapabilities: {
              fs: { readTextFile: true, writeTextFile: true },
              terminal: true,
            },
          },
          DEFAULT_HANDSHAKE_TIMEOUT_MS,
        ),
      );
      const capabilities = asRecord(initResult?.agentCapabilities);
      this.agentCapabilities = capabilities;
      this.loadSessionSupported = capabilities?.loadSession === true || capabilities?.load_session === true;
      this.imagePromptSupported = parseAcpImageCapability(capabilities);
      this.embeddedContextSupported = supportsAcpEmbeddedContext(capabilities);
    } catch (error) {
      await this.terminate("initialize-failed");
      throw this.describeStartupFailure(error, "initialize");
    }

    if (!this.acpSessionId) {
      const persisted = this.config.resumeAcpSessionId
        ? { acpSessionId: this.config.resumeAcpSessionId, toolSummaryHistory: undefined }
        : loadPersistedAcpSession(this.key, this.config.env);
      if (persisted?.acpSessionId) {
        this.acpSessionId = persisted.acpSessionId;
        this.needsContextReplay = true;
        if (persisted.toolSummaryHistory && this.toolSummaries.length === 0) {
          this.toolSummaries = [...persisted.toolSummaryHistory];
        }
      }
    }

    const mcpServers = this.config.toolFence?.disallowAllTools ? [] : (this.config.mcpServers ?? []);
    const additionalDirs = this.resolveSessionAdditionalDirs();
    const reused = await this.tryLoadSession(peer, cwd, mcpServers, additionalDirs);
    if (reused) {
      this.sessionLoadedInLastHandshake = true;
      this.systemPromptSent = true;
    } else {
      this.acpSessionId = null;
      try {
        const newSession = await peer.request(
          "session/new",
          {
            cwd,
            mcpServers,
            ...(additionalDirs ? { additionalDirectories: additionalDirs } : {}),
          },
          DEFAULT_HANDSHAKE_TIMEOUT_MS,
        );
        const record = asRecord(newSession);
        const sessionId = asString(record?.sessionId);
        if (!sessionId) {
          throw new Error(`${this.providerName()} ACP session/new returned no sessionId`);
        }
        this.acpSessionId = sessionId;
        this.configOptions = parseConfigOptions(record);
        this.appliedModel = pickModelOption(this.configOptions)?.currentValue ?? null;
        // 新会话：档位缓存一律失效（不同模型可能广告不同的 thought_level 列表）。
        this.appliedThoughtLevel = null;
      } catch (error) {
        await this.terminate("session-new-failed");
        throw this.describeStartupFailure(error, "session/new");
      }
    }

    this.state = "warm";
    // 不在这里 touchIdleTimer：runTurn 在结束时统一刷新，避免 turn 进行中被 idle 回收。
    return peer;
  }

  private resolveSessionAdditionalDirs(): string[] | undefined {
    const sessionCaps = asRecord(this.agentCapabilities?.sessionCapabilities);
    if (!sessionCaps?.additionalDirectories) return undefined;
    const dirs = (this.config.addDirs ?? []).filter((d) => typeof d === "string" && d.length > 0);
    return dirs.length > 0 ? [...dirs] : undefined;
  }

  /** 进程重启后尝试用 `session/load` 接回原会话；不支持或失败则退回 session/new。 */
  private async tryLoadSession(
    peer: AcpRpcPeer,
    cwd: string,
    mcpServers: AgyAcpMcpServerConfig[],
    additionalDirs?: string[],
  ): Promise<boolean> {
    if (!this.loadSessionSupported || !this.needsContextReplay || !this.acpSessionId) return false;
    try {
      const loaded = await peer.request(
        "session/load",
        {
          sessionId: this.acpSessionId,
          cwd,
          mcpServers,
          ...(additionalDirs ? { additionalDirectories: additionalDirs } : {}),
        },
        DEFAULT_HANDSHAKE_TIMEOUT_MS,
      );
      const record = asRecord(loaded);
      if (record && record.configOptions) this.configOptions = parseConfigOptions(record);
      // session/load 回来的 configOptions 可能与之前的会话状态不同 → 档位缓存失效。
      this.appliedThoughtLevel = null;
      this.needsContextReplay = false;
      return true;
    } catch {
      // 会话已不存在（进程重启/服务端过期）：退回新建 + 历史重放。
      return false;
    }
  }

  private async applyModel(peer: AcpRpcPeer, sessionId: string): Promise<string | undefined> {
    const requested = this.config.model?.trim();
    const preferCheap = this.config.preferCheapModel === true;
    if (!requested && !preferCheap) return undefined;
    const modelOption = pickModelOption(this.configOptions);
    if (!modelOption) {
      if (requested && !this.warnings.includes("agy ACP exposes no model configOptions; model selection skipped.")) {
        this.warnings.push("agy ACP exposes no model configOptions; model selection skipped.");
      }
      return undefined;
    }
    const cheapest = preferCheap ? pickCheapestAcpModel(modelOption) : null;
    let targetModel: string | null = cheapest;
    let derivedEffort: string | undefined;
    if (!targetModel && requested) {
      const resolved = resolveAcpModelAndEffort(modelOption, requested);
      targetModel = resolved.model;
      derivedEffort = resolved.derivedEffort;
      if (!targetModel) {
        const message = `agy ACP model "${requested}" is not in the session's advertised model list; keeping current model.`;
        if (!this.warnings.includes(message)) this.warnings.push(message);
        return undefined;
      }
    }
    if (!targetModel) return undefined;
    if (this.appliedModel === targetModel) return derivedEffort;
    try {
      const response = await peer.request(
        "session/set_config_option",
        { sessionId, configId: modelOption.id, value: targetModel },
        DEFAULT_HANDSHAKE_TIMEOUT_MS,
      );
      const updated = parseConfigOptions(response);
      if (updated.length > 0) this.configOptions = updated;
      this.appliedModel = targetModel;
      // 模型切换会刷新 configOptions（不同模型可能广告不同的 thought_level 列表）：
      // 档位缓存必须一起失效，否则会用旧模型的档位/缓存跳过下发。
      this.appliedThoughtLevel = null;
    } catch (error) {
      const message = `agy ACP session/set_config_option failed: ${error instanceof Error ? error.message : String(error)}`;
      if (!this.warnings.includes(message)) this.warnings.push(message);
    }
    return derivedEffort;
  }

  private pushWarningOnce(message: string): void {
    if (!this.warnings.includes(message)) this.warnings.push(message);
  }

  /**
   * 下发推理档（ACP 的档位通道：`session/set_config_option { configId: "thought_level" }`）。
   *
   * 必须在 {@link applyModel} **之后**调用：模型切换会刷新 `configOptions`，档位广告集随之变化。
   * 契约：
   * - 只下发服务端广告过的值（未广告 → -32602 硬拒绝，实测）；
   * - 无精确命中时单调向下钳到广告里最高的可用档，并告警（不静默改档）；
   * - 广告里没有该选项 / 无可用匹配 / RPC 失败 → 各一条 warning，**都不阻塞 turn**；
   * - 正常命中零 warning。
   */
  private async applyThoughtLevel(
    peer: AcpRpcPeer,
    sessionId: string,
    derivedEffort?: string,
  ): Promise<void> {
    const explicit = this.config.reasoningEffort?.trim();
    // 仅检查调用方显式请求的模型名是否带推理档后缀（不查服务端默认 currentValue，避免无 model 请求被误拦截）。
    if (!derivedEffort && !this.config.preferCheapModel && hasReasoningEffortSuffix(this.config.model)) return;
    const requested =
      explicit ||
      derivedEffort ||
      (this.config.preferCheapModel === true ? "low" : undefined);
    if (!requested) return;

    const resolution = resolveThoughtLevel(this.configOptions, requested);
    if (resolution.kind === "missing") {
      this.pushWarningOnce(
        `agy ACP exposes no thought_level configOption; reasoning effort "${requested}" not applied this turn.`,
      );
      return;
    }
    if (resolution.kind === "no-match") {
      const advertised = resolution.option.options.map((option) => option.value).join(", ");
      this.pushWarningOnce(
        `agy ACP thought_level "${resolution.option.id}" offers no option at or below ` +
          `"${resolution.requested}" (advertised: ${advertised || "none"}); reasoning effort not applied this turn.`,
      );
      return;
    }
    if (resolution.kind === "clamped") {
      this.pushWarningOnce(
        `agy ACP thought_level clamped "${resolution.requested}" to "${resolution.value}"`,
      );
    }

    const token = `${resolution.option.id}=${resolution.value}`;
    if (this.appliedThoughtLevel === token) return;
    try {
      const response = await peer.request(
        "session/set_config_option",
        { sessionId, configId: resolution.option.id, value: resolution.value },
        DEFAULT_HANDSHAKE_TIMEOUT_MS,
      );
      const updated = parseConfigOptions(response);
      if (updated.length > 0) this.configOptions = updated;
      this.appliedThoughtLevel = token;
    } catch (error) {
      this.pushWarningOnce(
        `agy ACP session/set_config_option (thought_level "${resolution.value}") failed: ` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async cancelTurn(
    sessionId: string,
    turnPromise: Promise<unknown>,
  ): Promise<"settled" | "timeout"> {
    this.peer?.notify("session/cancel", { sessionId });
    const settled = await Promise.race([
      turnPromise.then(
        () => true,
        () => true,
      ),
      new Promise<boolean>((resolvePromise) => {
        const timer = setTimeout(() => resolvePromise(false), CANCEL_GRACE_MS);
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
    return settled ? "settled" : "timeout";
  }

  private handleProcessGone(code: number | null, signal: NodeJS.Signals | null): void {
    const provider = this.providerName();
    const reason =
      `${provider} acp process exited (code: ${code ?? "null"}, signal: ${signal ?? "none"}, ` +
      `lastEvent=${this.lastEventKind})` +
      (this.stderrTail.trim() ? `\nstderr: ${this.stderrTail.trim()}` : "");
    this.peer?.dispose(new Error(reason));
    this.peer = null;
    this.proc = null;
    this.agentCapabilities = null;
    // 保留上次拿到的 acpSessionId 供下一次冷启动尝试 `session/load`；若 load 失败会自动清空并走 session/new。
    this.state = "closed";
    // 进程重启后是全新会话：档位缓存不能跨进程复用。
    this.appliedThoughtLevel = null;
    this.needsContextReplay = this.history.length > 0 || Boolean(this.acpSessionId);
    this.clearTerminals();
    this.clearIdleTimer();
    this.noteQuotaSignal(this.stderrTail);
  }

  private noteQuotaSignal(text: string): void {
    if (!text.trim()) return;
    const provider = this.providerName();
    const quota = detectCliProviderQuotaLimit(provider, "", text, null);
    if (quota.limited) {
      this.warnings.push(quota.message ?? `${provider} quota/rate limit signal`);
    }
  }

  private describeStartupFailure(error: unknown, method: string): Error {
    const provider = this.providerName();
    const message = error instanceof Error ? error.message : String(error);
    const quota = detectCliProviderQuotaLimit(provider, "", `${message}\n${this.stderrTail}`, null);
    if (quota.limited) {
      return new CliProviderQuotaError(provider, quota.message ?? `${provider} reported quota/limit`);
    }
    if (message.includes("Authentication required")) {
      return new Error(
        `${provider} ACP requires an interactive sign-in. Run \`${provider} acp --login\` (or \`${provider} --login\`) once in a terminal, ` +
          `then retry. (${method} failed: ${message})`,
      );
    }
    return new Error(`${provider} ACP ${method} failed: ${message}`);
  }

  /**
   * 处理 agent 的反向请求。必须是 async：沙箱拒绝等是同步 throw，
   * 直接返回 `Promise.resolve(fn())` 会让异常冒到 stdout 的 data 监听器（宿主级未捕获异常）。
   */
  private async handleAgentRequest(method: string, params: unknown): Promise<unknown> {
    const record = asRecord(params);
    switch (method) {
      case "session/request_permission":
        return this.resolvePermission(record);
      case "fs/read_text_file":
        return this.readTextFile(record);
      case "fs/write_text_file":
        return this.writeTextFile(record);
      case "terminal/create":
        return this.createTerminal(record);
      case "terminal/output":
        return this.readTerminalOutput(record);
      case "terminal/wait_for_exit":
        return this.waitForTerminalExit(record);
      case "terminal/kill":
        return this.killTerminal(record);
      case "terminal/release":
        return this.releaseTerminal(record);
      default:
        throw new Error(`Unsupported ACP method: ${method}`);
    }
  }

  private resolvePermission(params: Record<string, unknown> | null): Promise<unknown> {
    return resolveAcpPermissionDecision({
      params,
      yolo: this.config.yolo,
      interactiveApproval: this.config.interactiveApproval,
      fence: this.config.toolFence,
      onPermissionRequest: this.activeTurnPermissionHandler ?? this.config.onPermissionRequest,
      sessionApprovedTools: this.sessionApprovedTools,
      touchWatchdog: () => this.noteTurnActivity("permission-wait"),
    });
  }

  private resolveSandboxPath(target: string, forWrite: boolean): string {
    return resolveAcpSandboxPath(
      target,
      this.config.cwd || process.cwd(),
      this.config.addDirs,
      forWrite,
    );
  }

  private readTextFile(params: Record<string, unknown> | null): unknown {
    assertAcpToolAllowedByFence("readFile", this.config.toolFence, "read");
    const path = asString(params?.path);
    if (!path) throw new Error("fs/read_text_file requires a path");
    let content = readFileSync(this.resolveSandboxPath(path, false), "utf8");
    const line = asNumber(params?.line);
    const limit = asNumber(params?.limit);
    if (line !== undefined || limit !== undefined) {
      const lines = content.split("\n");
      const startIndex = Math.max(0, (line ?? 1) - 1);
      const endIndex = limit !== undefined ? startIndex + limit : lines.length;
      content = lines.slice(startIndex, endIndex).join("\n");
    }
    return { content };
  }

  private writeTextFile(params: Record<string, unknown> | null): unknown {
    assertAcpToolAllowedByFence("writeFile", this.config.toolFence, "edit");
    const path = asString(params?.path);
    const content = asString(params?.content);
    if (!path || content === undefined) throw new Error("fs/write_text_file requires path and content");
    const realPath = this.resolveSandboxPath(path, true);
    mkdirSync(dirname(realPath), { recursive: true });
    writeFileSync(realPath, content, "utf8");
    return null;
  }

  private createTerminal(params: Record<string, unknown> | null): unknown {
    assertAcpToolAllowedByFence("execShell", this.config.toolFence, "execute");
    const command = asString(params?.command);
    if (!command) throw new Error("terminal/create requires a command");
    if (this.config.yolo === false) {
      // 非 yolo = 只读/受限语义：命令内容无法被 cwd 约束，直接拒绝执行（fail-closed）。
      throw new Error("terminal/create is denied in non-yolo agy ACP sessions");
    }
    const requestedCwd = asString(params?.cwd) ?? this.config.cwd ?? process.cwd();
    const realCwd = this.resolveSandboxPath(requestedCwd, false);
    const args = Array.isArray(params?.args)
      ? params.args.filter((value): value is string => typeof value === "string")
      : [];
    const envRecord = asRecord(params?.env);
    const env: NodeJS.ProcessEnv = { ...buildCliProcessEnv(this.config.env) };
    if (envRecord) {
      for (const [key, value] of Object.entries(envRecord)) {
        const resolved = asString(value);
        if (resolved !== undefined) env[key] = resolved;
      }
    }
    const child = spawn(command, args, {
      cwd: realCwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const terminalId = `term_${this.terminals.size + 1}_${Date.now().toString(36)}`;
    const state: TerminalState = {
      child,
      output: "",
      truncated: false,
      exitCode: null,
      signal: null,
      exited: false,
      waiters: [],
    };
    this.terminals.set(terminalId, state);
    const append = (chunk: Buffer) => {
      state.output += chunk.toString("utf8");
      // 托管终端的输出也算活跃：agent 在跑长命令（测试/构建）时不会有 ACP 帧，
      // 只看帧会把正在干活的 agent 杀掉。
      this.noteTurnActivity("terminal-output");
      if (state.output.length > MAX_TERMINAL_OUTPUT_CHARS) {
        state.output = state.output.slice(-MAX_TERMINAL_OUTPUT_CHARS);
        state.truncated = true;
      }
    };
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      state.exited = true;
      state.exitCode = code;
      state.signal = signal;
      for (const waiter of state.waiters.splice(0)) waiter();
    };
    child.on("exit", finish);
    child.on("error", (error) => {
      append(Buffer.from(`\n${error.message}`));
      finish(null, null);
    });
    return { terminalId };
  }

  private readTerminalOutput(params: Record<string, unknown> | null): unknown {
    const state = this.requireTerminal(params);
    return {
      output: state.output,
      truncated: state.truncated,
      ...(state.exited ? { exitStatus: { exitCode: state.exitCode, signal: state.signal } } : {}),
    };
  }

  private async waitForTerminalExit(params: Record<string, unknown> | null): Promise<unknown> {
    const state = this.requireTerminal(params);
    if (!state.exited) {
      await new Promise<void>((resolvePromise) => {
        const timer = setTimeout(resolvePromise, 120_000);
        (timer as { unref?: () => void }).unref?.();
        state.waiters.push(() => {
          clearTimeout(timer);
          resolvePromise();
        });
      });
    }
    return { exitCode: state.exitCode, signal: state.signal };
  }

  private killTerminal(params: Record<string, unknown> | null): unknown {
    const state = this.requireTerminal(params);
    if (!state.exited) {
      try {
        state.child.kill("SIGTERM");
      } catch {
        // best effort
      }
    }
    return null;
  }

  private releaseTerminal(params: Record<string, unknown> | null): unknown {
    const terminalId = asString(params?.terminalId);
    if (!terminalId) throw new Error("terminal/release requires terminalId");
    const state = this.terminals.get(terminalId);
    if (state) {
      if (!state.exited) {
        try {
          state.child.kill("SIGKILL");
        } catch {
          // best effort
        }
      }
      this.terminals.delete(terminalId);
    }
    return null;
  }

  private requireTerminal(params: Record<string, unknown> | null): TerminalState {
    const terminalId = asString(params?.terminalId);
    if (!terminalId) throw new Error("terminal request requires terminalId");
    const state = this.terminals.get(terminalId);
    if (!state) throw new Error(`Unknown terminal: ${terminalId}`);
    return state;
  }

  private clearTerminals(): void {
    for (const [, state] of this.terminals) {
      if (state.exited) continue;
      try {
        state.child.kill("SIGTERM");
      } catch {
        // best effort
      }
      const escalate = setTimeout(() => {
        if (state.exited) return;
        try {
          state.child.kill("SIGKILL");
        } catch {
          // best effort
        }
      }, 100);
      (escalate as { unref?: () => void }).unref?.();
    }
    this.terminals.clear();
  }

  private touchIdleTimer(): void {
    this.clearIdleTimer();
    const idleMs = this.config.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    if (idleMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      void this.terminate("idle");
    }, idleMs);
    (this.idleTimer as { unref?: () => void }).unref?.();
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  /**
   * 收尾：清 timer / 终止进程组 / 判定是否需要历史重放。
   * 幂等（并发调用复用同一次收尾），且绝不残留监听器（peer.dispose 会先让所有 pending 请求失败）。
   */
  async terminate(reason: string): Promise<void> {
    const inFlight = this.terminatePromise;
    if (inFlight) return inFlight;
    const running = this.doTerminate(reason).finally(() => {
      this.terminatePromise = null;
    });
    this.terminatePromise = running;
    return running;
  }

  private async doTerminate(reason: string): Promise<void> {
    this.terminating = true;
    try {
      await this.terminateProcess(reason);
    } finally {
      this.terminating = false;
    }
  }

  private async terminateProcess(reason: string): Promise<void> {
    this.clearIdleTimer();
    this.clearTerminals();
    const proc = this.proc;
    const peer = this.peer;
    this.proc = null;
    this.peer = null;
    this.acpSessionId = null;
    this.state = "closed";
    this.needsContextReplay = this.history.length > 0;
    this.updateHandlers = null;
    peer?.dispose(new Error(`agy ACP session closed (${reason})`));
    if (proc) {
      proc.removeAllListeners("exit");
      proc.removeAllListeners("error");
      proc.stdout?.removeAllListeners("data");
      proc.stderr?.removeAllListeners("data");
      // 摘空 error 监听后必须留一个兜底：ChildProcess 再发一次 error 会变成宿主级 uncaught exception。
      proc.on("error", () => {});
      const stopped = terminateCliProcessGroupEscalating(proc).catch(() => undefined);
      // terminateCliProcessGroupEscalating 在「10s 后仍未确认组退出」时只 warn、永不 resolve；
      // 这里加硬上限，避免 close/restart 路径把 turn 永久挂住。
      await Promise.race([
        stopped,
        new Promise<void>((resolvePromise) => {
          const timer = setTimeout(resolvePromise, 12_000);
          (timer as { unref?: () => void }).unref?.();
        }),
      ]);
    }
  }
}

// ── 注册表与并发门 ────────────────────────────────────────────────────────────

const agyAcpSessions = new Map<string, AgyAcpSession>();
let activeAgyPrintCount = 0;

const UNSUPPORTED_ACP_FLAG_OR_CMD_RE =
  /(?:unknown|unrecognized|invalid|unexpected)\s+(?:option|flag|argument|command|subcommand)s?|\bunrecognized\b|\bno\s+such\s+command\b|\bdid\s+you\s+mean\b/i;
const UNSUPPORTED_ACP_TOKEN_RE = /--experimental-acp|--acp|\bagent\s+stdio\b/i;
const UNSUPPORTED_ACP_PRE_INIT_EXIT2_RE =
  /(?:initialize\s+failed:.*\(code:\s*2\b.*lastEvent=none|daemon\s+exited\s*\(code=2\b.*phase=initialize|exit(?:ed)?(?:\s+with)?\s+code[:=\s]+2\b.*before\s+(?:ACP\s+)?initialize)/i;

/**
 * 识别旧版 CLI 二进制尚未支持 ACP（flag/subcommand 报错或在 `initialize` 完成前以 exit code 2 退出），
 * 供 `cliExecutor` 透明回落到传统 one-shot CLI 执行。
 */
export function isUnsupportedProviderAcpError(
  _provider: AcpCliProvider,
  err: unknown,
): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  if (!msg) return false;
  return (
    UNSUPPORTED_ACP_FLAG_OR_CMD_RE.test(msg) ||
    UNSUPPORTED_ACP_TOKEN_RE.test(msg) ||
    UNSUPPORTED_ACP_PRE_INIT_EXIT2_RE.test(msg)
  );
}

/** 通用 ACP provider 开关：检查 `NOLO_${PROVIDER}_ACP`（默认开启，设为 `0|false|off|no` 时退回单轮 CLI）。 */
export function isProviderAcpEnabled(
  provider: AcpCliProvider,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const envKey = `NOLO_${provider.toUpperCase()}_ACP`;
  const raw = (
    provider === "agy"
      ? (env?.NOLO_AGY_ACP ?? "")
      : (env?.[envKey] ?? process.env[envKey] ?? "")
  )
    .trim()
    .toLowerCase();
  return !(raw === "0" || raw === "false" || raw === "off" || raw === "no");
}

/** 主 Agent 会话默认走 ACP；`NOLO_AGY_ACP=0|false|off` 可退回 transcript 重放。 */
export function isAgyAcpEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return isProviderAcpEnabled("agy", env);
}

/** 官方 `gemini` CLI 会话默认走 ACP（`gemini --experimental-acp`）；`NOLO_GEMINI_ACP=0|false|off` 退回单轮 `-p`。 */
export function isGeminiAcpEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return isProviderAcpEnabled("gemini", env);
}

/**
 * 是否开启 `agy acp --process-per-session`（agy 1.5.25+ 隔离 worker 模式，支持多会话并发与 HTTP MCP）。
 * 默认开启；可通过 `NOLO_AGY_ACP_PROCESS_PER_SESSION=0|false|off|no` 退回单进程单槽模式。
 */
export function isAgyAcpProcessPerSessionEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = (env?.NOLO_AGY_ACP_PROCESS_PER_SESSION ?? process.env.NOLO_AGY_ACP_PROCESS_PER_SESSION ?? "")
    .trim()
    .toLowerCase();
  return !(raw === "0" || raw === "false" || raw === "off" || raw === "no");
}

function configUsesProcessPerSession(config: AgyAcpSessionConfig): boolean {
  if ((config.acpProvider ?? "agy") !== "agy") return false;
  if (config.processPerSession === false) return false;
  if (config.processPerSession === true) return true;
  if (isAgyAcpProcessPerSessionEnabled(config.env)) return true;
  return (config.mcpServers ?? []).some(
    (server) => "type" in server && (server.type === "http" || server.type === "sse"),
  );
}

function liveSessionCount(provider: AcpCliProvider = "agy"): number {
  let count = 0;
  for (const session of agyAcpSessions.values()) {
    // 只数 occupied（starting | warm）：握手窗口内也必须算占用，否则本机同时起两个 agy。
    if (session.providerName() === provider && session.isOccupyingSlot()) count += 1;
  }
  return count;
}

function liveNonIsolatedSessionCount(): number {
  let count = 0;
  for (const session of agyAcpSessions.values()) {
    if (
      session.providerName() === "agy" &&
      session.isOccupyingSlot() &&
      !session.usesProcessPerSession()
    ) {
      count += 1;
    }
  }
  return count;
}

export function hasActiveAgyAcpSession(): boolean {
  return liveSessionCount() > 0;
}

export function hasActiveAgyPrintRun(): boolean {
  return activeAgyPrintCount > 0;
}

/**
 * 本机 agy 同时只能跑一个稳定委托会话（见 cli-providers.md「并发」）。
 * 常驻 ACP 会话活跃期间，一次性 `agy --print`（subagent 路径）必须先撞到这扇门，
 * 用与 CliProviderQuotaError 一致的语义快速失败——而不是静默卡死。
 */
export function assertAgyPrintAllowed(label: string): void {
  if (liveNonIsolatedSessionCount() <= 0) return;
  throw new CliProviderQuotaError(
    "agy",
    `${label} blocked: an agy ACP session is active on this machine. ` +
      "Local agy runs only one stable delegated session at a time; wait for the interactive session to finish " +
      "(or close that dialog) and retry, or dispatch to another provider.",
  );
}

/** 反向并发门：`agy --print` 正在跑时阻止启动/重启 ACP 会话。 */
export function assertAgyAcpAllowed(): void {
  if (activeAgyPrintCount <= 0) return;
  throw new CliProviderQuotaError(
    "agy",
    "agy ACP blocked: an agy --print run is active on this machine. " +
      "Local agy runs only one stable delegated session at a time; wait for the print run to finish " +
      "and retry, or dispatch to another provider.",
  );
}

/**
 * 为一次 `agy --print` 调用登记并发槽位并返回幂等释放函数。
 * ACP 活跃时立即抛 CliProviderQuotaError。
 */
export function acquireAgyPrintSlot(label: string): () => void {
  assertAgyPrintAllowed(label);
  activeAgyPrintCount += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeAgyPrintCount = Math.max(0, activeAgyPrintCount - 1);
  };
}

/**
 * 取（或创建）某个 cli 会话对应的 ACP 会话。
 * 同一 key 复用同一常驻进程；不同 key 同时存活或 `agy --print` 在途视为并发 agy —— 直接快速失败。
 */
export function getAgyAcpSession(key: string, config: AgyAcpSessionConfig): AgyAcpSession {
  const isAgy = (config.acpProvider ?? "agy") === "agy";
  const isolated = !isAgy || configUsesProcessPerSession(config);
  const existing = agyAcpSessions.get(key);
  if (existing) {
    if (!isolated && !existing.isOccupyingSlot()) assertAgyAcpAllowed();
    existing.updateConfig(config);
    return existing;
  }
  if (!isolated) {
    assertAgyAcpAllowed();
    if (liveSessionCount("agy") > 0) {
      throw new CliProviderQuotaError(
        "agy",
        "another agy ACP session is already active on this machine. " +
          "Local agy runs only one stable delegated session at a time; finish or close it first, or use another provider.",
      );
    }
  }
  const created = new AgyAcpSession(key, config);
  agyAcpSessions.set(key, created);
  return created;
}

/**
 * 后台预热指定 key 的 ACP 会话（例如在 TUI / Desktop 切换选中 agy agent 时调用）。
 * 永不抛异常：失败时安全回收未启动的占位会话，留给真正发消息时再报错。
 */
export async function prewarmAgyAcpSession(
  key: string,
  config: AgyAcpSessionConfig,
): Promise<{ ok: true; warm: boolean } | { ok: false; error: string }> {
  const provider = config.acpProvider ?? "agy";
  if (!isProviderAcpEnabled(provider, config.env)) {
    return { ok: false, error: `${provider} ACP is disabled` };
  }
  let session: AgyAcpSession;
  try {
    session = getAgyAcpSession(key, config);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  if (session.isWarm()) {
    return { ok: true, warm: true };
  }
  try {
    await session.prewarm();
    return { ok: true, warm: session.isWarm() };
  } catch (error) {
    // 预热失败时释放占位，避免空会话占住单槽。
    if (!session.isWarm()) {
      await closeAgyAcpSession(key).catch(() => {});
    }
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * 冷启动前尝试通过持久化的 `acpSessionId` 预恢复单会话 ACP 进程（`session/load`），
 * 供上层判断是否只需发本轮增量消息。失败时安全释放占位并退回 `false`。
 */
export async function tryResumeAgyAcpSession(
  key: string,
  config: AgyAcpSessionConfig,
): Promise<boolean> {
  if (agyAcpSessions.get(key)?.hasHistory()) return true;
  const persisted =
    config.resumeAcpSessionId ?? loadPersistedAcpSession(key, config.env)?.acpSessionId;
  if (!persisted) return false;
  if (!isProviderAcpEnabled(config.acpProvider ?? "agy", config.env)) return false;
  let session: AgyAcpSession | undefined;
  try {
    session = getAgyAcpSession(key, { ...config, resumeAcpSessionId: persisted });
    await session.prewarm();
    return session.didLoadSession();
  } catch {
    if (session && !session.isWarm()) {
      await closeAgyAcpSession(key).catch(() => {});
    }
    return false;
  }
}

/** 用完即释放（一次性 ACP 调用场景）；返回终止 Promise 便于测试/收尾确认。 */
export function closeAgyAcpSession(key?: string): Promise<void> {
  // 关键顺序：**先终止、后摘表**。反过来的话，进程组还在升级 kill（最长 12s）时槽已被判空，
  // 新会话就能起来与本机唯一允许的 agy 并存。terminating 期间 isOccupyingSlot 仍为 true。
  const entries = key === undefined ? [...agyAcpSessions] : [[key, agyAcpSessions.get(key)] as const];
  const closing: Promise<void>[] = [];
  for (const [sessionKey, session] of entries) {
    if (!session) continue;
    // 先置 retired 再 terminate：终止窗口（最长 12s）里排队的 turn 也不许拉起新进程。
    session.retire();
    closing.push(
      session.terminate(key === undefined ? "registry-close-all" : "registry-close").finally(() => {
        if (agyAcpSessions.get(sessionKey) === session) agyAcpSessions.delete(sessionKey);
      }),
    );
  }
  return Promise.all(closing).then(() => undefined);
}

/** 当前会话声明的动态模型列表（`configOptions`）。 */
export function getAgyAcpModelOptions(key: string): AgyAcpModelOption[] {
  return agyAcpSessions.get(key)?.getModelOptions() ?? [];
}

/**
 * 将已预热或首轮未分配 dialogId 的占位会话无缝迁移到正式 dialog key，
 * 避免新对话第 1 轮（无 dialogId）→ 第 2 轮（有 dialogId）之间丢失常驻进程与上下文。
 */
export function adoptAgyAcpSession(fromKey: string, toKey: string): boolean {
  if (!fromKey || !toKey || fromKey === toKey) return false;
  if (agyAcpSessions.has(toKey)) return false;
  const existing = agyAcpSessions.get(fromKey);
  if (!existing) return false;
  agyAcpSessions.delete(fromKey);
  existing.adoptKey(toKey);
  agyAcpSessions.set(toKey, existing);
  return true;
}
