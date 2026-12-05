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
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { AgentRuntimeCompleteOptions } from "../../../agent-runtime/hostAdapter";
import { REASONING_EFFORT_OPTIONS } from "../createAgentSchema";
import { hasReasoningEffortSuffix } from "../defaultReasoningEffort";
import type { RawUsage } from "../../token/types";
import { AgyAcpToolEventTracker } from "./agyAcpToolEvents";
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

export interface AgyAcpPromptOptions {
  signal?: AbortSignal;
  /** 轮次超时（含流式输出）。默认 10 分钟，与 `agy --print` 的口径一致。 */
  timeoutMs?: number;
  /**
   * turn 内「无任何 ACP 有效帧 / 托管终端输出」多久判死。默认 {@link AGY_ACP_NO_OUTPUT_TIMEOUT_MS}。
   * 与 `AgyAcpSessionConfig.idleTimeoutMs`（无在途 turn 的进程回收）不是一个东西。
   */
  noOutputTimeoutMs?: number;
  onChunk?: (text: string) => void;
  onThoughtChunk?: (text: string) => void;
  onToolEvent?: AgentRuntimeCompleteOptions["onToolEvent"];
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
  cwd?: string;
  env?: Record<string, string | undefined>;
  /** 目标模型。匹配 `configOptions` 里的值；匹配不到只告警、不阻塞。 */
  model?: string;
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
   * - `false`：自动拒绝，并给 `agy acp` 加 `--sandbox`（不用 --dangerously-skip-permissions）。
   */
  yolo?: boolean;
  /** 额外允许目录（`--add-dir`），同时作为 fs/terminal 沙箱边界。 */
  addDirs?: string[];
  /** ACP `session/new` & `session/load` 注入的 MCP servers（标准 ACP 扩展）。 */
  mcpServers?: AgyAcpMcpServerConfig[];
  /**
   * 启用 `agy acp --process-per-session`（agy 1.5.25+）：每个会话由独立 worker 进程服务，
   * 支持 HTTP MCP server 隔离以及多会话并发。也可由 `NOLO_AGY_ACP_PROCESS_PER_SESSION=1` 开启。
   */
  processPerSession?: boolean;
  /** 测试与自定义安装用：覆盖 agy 可执行文件路径。 */
  binPath?: string;
  idleTimeoutMs?: number;
}

export interface AgyAcpTurnResult {
  text: string;
  raw: string;
  elapsed: number;
  usage?: RawUsage;
  warnings?: string[];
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

/** `target` 是否落在 `root` 之内（含相等）。用于 fs/terminal 的沙箱边界。 */
function isWithin(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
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
function normalizeAcpUsage(value: unknown): RawUsage | undefined {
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
function parseConfigOptions(result: unknown): AgyAcpConfigOption[] {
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

function pickModelOption(options: AgyAcpConfigOption[]): AgyAcpConfigOption | null {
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
  private readonly terminals = new Map<string, TerminalState>();
  private readonly warnings: string[] = [];
  /** 当前 turn 的卡死看门狗（只在 `session/prompt` 期间存在）。 */
  private turnWatchdog: TurnWatchdog | null = null;
  /** 最后一个有效事件，用于崩溃/超时的诊断文案。 */
  private lastEventKind = "none";

  constructor(
    readonly key: string,
    private config: AgyAcpSessionConfig,
  ) {}

  isWarm(): boolean {
    return this.state === "warm" && this.proc !== null && this.acpSessionId !== null;
  }

  /** 是否已经历过至少一轮对话（调用方据此决定后续是否只发增量 user 消息）。 */
  hasHistory(): boolean {
    return this.history.length > 0;
  }

  /** 是否启用了 `--process-per-session` 隔离模式。 */
  usesProcessPerSession(): boolean {
    if (this.config.processPerSession === true) return true;
    if (isAgyAcpProcessPerSessionEnabled(this.config.env)) return true;
    return (this.config.mcpServers ?? []).some(
      (server) => "type" in server && (server.type === "http" || server.type === "sse"),
    );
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

    const promptText = this.buildPromptText(input);
    const collected: string[] = [];
    let usage: RawUsage | undefined;
    let stopReason = "end_turn";
    const toolEvents = new AgyAcpToolEventTracker();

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
        if (text) options.onThoughtChunk?.(text);
        return;
      }
      if (kind === "tool_call" || kind === "tool_call_update") {
        const event = toolEvents.handleUpdate(update, options.toolEventRound ?? 1);
        if (event) options.onToolEvent?.(event);
        return;
      }
    };

    this.updateHandlers = { onUpdate };

    const timeoutMs = options.timeoutMs ?? 0;
    const noOutputTimeoutMs = options.noOutputTimeoutMs ?? AGY_ACP_NO_OUTPUT_TIMEOUT_MS;
    // 超时判定不再交给 peer 自己的计时器：那个计时器只看得到墙钟，拿不到「上一次有效事件」，
    // 也就没法区分「卡死」与「在慢慢干活」。
    const watchdog = createTurnWatchdog({ totalMs: timeoutMs, noOutputMs: noOutputTimeoutMs });
    this.turnWatchdog = watchdog;
    this.lastEventKind = "turn-start";
    const turnPromise = peer.request(
      "session/prompt",
      { sessionId, prompt: [{ type: "text", text: promptText }] },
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
      this.turnWatchdog = null;
      watchdog.dispose();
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
    this.history.push(
      { role: "user", content: input },
      { role: "assistant", content: text },
    );

    if (stopReason === "cancelled") {
      throw createAbortError("agy ACP turn was cancelled by the agent");
    }
    if (stopReason === "refusal") {
      this.warnings.push("agy ACP turn ended with stopReason=refusal");
    }

    // 只返回本轮新增的告警，不把历史告警每轮重复灌回去。
    const turnWarnings = this.warnings.slice(warningsBefore);
    return {
      text,
      raw: text,
      elapsed: Date.now() - start,
      ...(usage ? { usage } : {}),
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
    if (this.needsContextReplay && this.history.length > 0) {
      const transcript = this.history
        .map((entry, index) => `[${index + 1}] ${entry.role === "user" ? "用户" : "助手"}\n${entry.content.trim()}`)
        .join("\n\n");
      parts.push(
        ["以下是同一会话此前已发生的对话（进程重启后重建上下文），请延续它继续回答最后一条用户消息。", transcript].join(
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
    if (!this.usesProcessPerSession()) assertAgyAcpAllowed();
    const binPath = this.config.binPath || process.env.AGY_BIN || "agy";
    const cwd = this.config.cwd || process.cwd();
    const args = ["acp"];
    if (this.usesProcessPerSession()) args.push("--process-per-session");
    // 默认不传 --dangerously-skip-permissions：权限走 ACP 的 request_permission 回调。
    if (this.config.yolo === false) args.push("--sandbox");
    for (const dir of this.config.addDirs ?? []) {
      args.push("--add-dir", dir);
    }

    this.state = "starting";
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
            clientCapabilities: {
              fs: { readTextFile: true, writeTextFile: true },
              terminal: true,
            },
          },
          DEFAULT_HANDSHAKE_TIMEOUT_MS,
        ),
      );
      const capabilities = asRecord(initResult?.agentCapabilities);
      this.loadSessionSupported = capabilities?.loadSession === true || capabilities?.load_session === true;
    } catch (error) {
      await this.terminate("initialize-failed");
      throw this.describeStartupFailure(error, "initialize");
    }

    const mcpServers = this.config.mcpServers ?? [];
    const reused = await this.tryLoadSession(peer, cwd, mcpServers);
    if (!reused) {
      try {
        const newSession = await peer.request(
          "session/new",
          { cwd, mcpServers },
          DEFAULT_HANDSHAKE_TIMEOUT_MS,
        );
        const record = asRecord(newSession);
        const sessionId = asString(record?.sessionId);
        if (!sessionId) {
          throw new Error("agy ACP session/new returned no sessionId");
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

  /** 进程重启后尝试用 `session/load` 接回原会话；不支持或失败则退回 session/new。 */
  private async tryLoadSession(
    peer: AcpRpcPeer,
    cwd: string,
    mcpServers: AgyAcpMcpServerConfig[],
  ): Promise<boolean> {
    if (!this.loadSessionSupported || !this.needsContextReplay || !this.acpSessionId) return false;
    try {
      const loaded = await peer.request(
        "session/load",
        { sessionId: this.acpSessionId, cwd, mcpServers },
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
    if (!requested) return undefined;
    const modelOption = pickModelOption(this.configOptions);
    if (!modelOption) {
      if (!this.warnings.includes("agy ACP exposes no model configOptions; model selection skipped.")) {
        this.warnings.push("agy ACP exposes no model configOptions; model selection skipped.");
      }
      return undefined;
    }
    const resolved = resolveAcpModelAndEffort(modelOption, requested);
    if (!resolved.model) {
      const message = `agy ACP model "${requested}" is not in the session's advertised model list; keeping current model.`;
      if (!this.warnings.includes(message)) this.warnings.push(message);
      return undefined;
    }
    if (this.appliedModel === resolved.model) return resolved.derivedEffort;
    try {
      const response = await peer.request(
        "session/set_config_option",
        { sessionId, configId: modelOption.id, value: resolved.model },
        DEFAULT_HANDSHAKE_TIMEOUT_MS,
      );
      const updated = parseConfigOptions(response);
      if (updated.length > 0) this.configOptions = updated;
      this.appliedModel = resolved.model;
      // 模型切换会刷新 configOptions（不同模型可能广告不同的 thought_level 列表）：
      // 档位缓存必须一起失效，否则会用旧模型的档位/缓存跳过下发。
      this.appliedThoughtLevel = null;
    } catch (error) {
      const message = `agy ACP session/set_config_option failed: ${error instanceof Error ? error.message : String(error)}`;
      if (!this.warnings.includes(message)) this.warnings.push(message);
    }
    return resolved.derivedEffort;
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
    // 模型名本身就是带后缀且被服务端精确广告（非拆出 derivedEffort）时，档位已由模型身份固定。
    if (!derivedEffort && hasReasoningEffortSuffix(this.config.model)) return;
    const requested = explicit || derivedEffort;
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
    const reason =
      `agy acp process exited (code: ${code ?? "null"}, signal: ${signal ?? "none"}, ` +
      `lastEvent=${this.lastEventKind})` +
      (this.stderrTail.trim() ? `\nstderr: ${this.stderrTail.trim()}` : "");
    this.peer?.dispose(new Error(reason));
    this.peer = null;
    this.proc = null;
    this.acpSessionId = null;
    this.state = "closed";
    // 进程重启后是全新会话：档位缓存不能跨进程复用。
    this.appliedThoughtLevel = null;
    this.needsContextReplay = this.history.length > 0;
    this.clearTerminals();
    this.clearIdleTimer();
    this.noteQuotaSignal(this.stderrTail);
  }

  private noteQuotaSignal(text: string): void {
    if (!text.trim()) return;
    const quota = detectCliProviderQuotaLimit("agy", "", text, null);
    if (quota.limited) {
      this.warnings.push(quota.message ?? "agy quota/rate limit signal");
    }
  }

  private describeStartupFailure(error: unknown, method: string): Error {
    const message = error instanceof Error ? error.message : String(error);
    const quota = detectCliProviderQuotaLimit("agy", "", `${message}\n${this.stderrTail}`, null);
    if (quota.limited) {
      return new CliProviderQuotaError("agy", quota.message ?? "Agy reported quota/limit");
    }
    if (message.includes("Authentication required")) {
      return new Error(
        "agy ACP requires an interactive sign-in. Run `agy acp --login` (or `agy --login`) once in a terminal, " +
          `then retry. (${method} failed: ${message})`,
      );
    }
    return new Error(`agy ACP ${method} failed: ${message}`);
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

  /** yolo → 自动 allow；非 yolo → 自动 reject（没人能在线点确认）。 */
  private resolvePermission(params: Record<string, unknown> | null): unknown {
    const options = Array.isArray(params?.options) ? params.options : [];
    const candidates = options
      .map((raw) => asRecord(raw))
      .filter((raw): raw is Record<string, unknown> => raw !== null)
      .map((raw) => ({
        optionId: asString(raw.optionId) ?? asString(raw.option_id) ?? "",
        kind: (asString(raw.kind) ?? "").toLowerCase(),
      }))
      .filter((raw) => raw.optionId !== "");
    const allow = candidates.find((option) => option.kind.startsWith("allow"));
    const reject = candidates.find((option) => option.kind.startsWith("reject"));
    const wantAllow = this.config.yolo !== false;
    // fail-closed：非 yolo 且 agent 只给了 allow 选项时，不能退回「自动批准」，只能取消。
    if (!wantAllow && !reject) {
      return { outcome: { outcome: "cancelled" } };
    }
    const chosen = wantAllow ? (allow ?? reject) : reject;
    if (!chosen) {
      return { outcome: { outcome: "cancelled" } };
    }
    return { outcome: { outcome: "selected", optionId: chosen.optionId }, optionId: chosen.optionId };
  }

  /** 沙箱根的真身（realpath）：词法比较会被 `cwd` 内的符号链接绕过。 */
  private realSandboxRoots(): string[] {
    const roots = [this.config.cwd || process.cwd(), ...(this.config.addDirs ?? [])];
    return roots.map((root) => {
      const absolute = resolve(root);
      try {
        return realpathSync(absolute);
      } catch {
        // 根目录不存在时退回词法路径：它是用户自己配置的边界，不是攻击面
        return absolute;
      }
    });
  }

  /**
   * 把请求路径解析成真身并判定是否在沙箱内；越界/无法解析一律拒绝（fail-closed）。
   * - 读：目标必须存在，`realpathSync` 直接解掉所有中间符号链接；
   * - 写：取最近的已存在祖先的真身，再拼回尚未创建的后缀。
   */
  private resolveSandboxPath(target: string, forWrite: boolean): string {
    const absolute = resolve(target);
    // 读：realpathSync 直接解掉所有中间符号链接（目标不存在即抛错 → 拒绝）。
    // 写：取最近已存在祖先的真身再拼后缀，避免「先建目录再被链接带偏」。
    const real = forWrite ? this.realpathForWrite(absolute) : realpathSync(absolute);
    const roots = this.realSandboxRoots();
    if (!roots.some((root) => isWithin(root, real))) {
      throw new Error(`agy ACP requested a path outside the allowed sandbox: ${absolute}`);
    }
    return real;
  }

  private realpathForWrite(absolute: string): string {
    let existing = absolute;
    const tail: string[] = [];
    while (!existsSync(existing)) {
      const parent = dirname(existing);
      if (parent === existing) break;
      tail.unshift(basename(existing));
      existing = parent;
    }
    if (tail.length > 0) {
      // `existsSync` 会跟随链接：悬空符号链接被当成「不存在」，但后面的 writeFileSync 仍会
      // 跟随它写到链接目标（沙箱外）。所以链上第一个缺失的组件是符号链接时一律拒绝。
      const firstMissing = resolve(existing, tail[0]);
      let stat: ReturnType<typeof lstatSync> | null = null;
      try {
        stat = lstatSync(firstMissing);
      } catch {
        stat = null;
      }
      if (stat?.isSymbolicLink()) {
        throw new Error(`agy ACP refuses to write through a symbolic link: ${firstMissing}`);
      }
    }
    const realExisting = realpathSync(existing);
    return tail.length > 0 ? resolve(realExisting, ...tail) : realExisting;
  }

  private readTextFile(params: Record<string, unknown> | null): unknown {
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
    const path = asString(params?.path);
    const content = asString(params?.content);
    if (!path || content === undefined) throw new Error("fs/write_text_file requires path and content");
    const realPath = this.resolveSandboxPath(path, true);
    mkdirSync(dirname(realPath), { recursive: true });
    writeFileSync(realPath, content, "utf8");
    return null;
  }

  private createTerminal(params: Record<string, unknown> | null): unknown {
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

/** 主 Agent 会话默认走 ACP；`NOLO_AGY_ACP=0|false|off` 可退回 transcript 重放。 */
export function isAgyAcpEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const raw = (env.NOLO_AGY_ACP ?? "").trim().toLowerCase();
  return !(raw === "0" || raw === "false" || raw === "off" || raw === "no");
}

/**
 * 是否开启 `agy acp --process-per-session`（agy 1.5.25+ 隔离 worker 模式，支持多会话并发与 HTTP MCP）。
 * 通过 `NOLO_AGY_ACP_PROCESS_PER_SESSION=1|true|on|yes` 开启；默认关闭以保持既有单槽并发语义。
 */
export function isAgyAcpProcessPerSessionEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = (env?.NOLO_AGY_ACP_PROCESS_PER_SESSION ?? process.env.NOLO_AGY_ACP_PROCESS_PER_SESSION ?? "")
    .trim()
    .toLowerCase();
  return raw === "1" || raw === "true" || raw === "on" || raw === "yes";
}

function configUsesProcessPerSession(config: AgyAcpSessionConfig): boolean {
  if (config.processPerSession === true) return true;
  if (isAgyAcpProcessPerSessionEnabled(config.env)) return true;
  return (config.mcpServers ?? []).some(
    (server) => "type" in server && (server.type === "http" || server.type === "sse"),
  );
}

function liveSessionCount(): number {
  let count = 0;
  for (const session of agyAcpSessions.values()) {
    // 只数 occupied（starting | warm）：握手窗口内也必须算占用，否则本机同时起两个 agy。
    if (session.isOccupyingSlot()) count += 1;
  }
  return count;
}

function liveNonIsolatedSessionCount(): number {
  let count = 0;
  for (const session of agyAcpSessions.values()) {
    if (session.isOccupyingSlot() && !session.usesProcessPerSession()) count += 1;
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
  const isolated = configUsesProcessPerSession(config);
  const existing = agyAcpSessions.get(key);
  if (existing) {
    if (!isolated && !existing.isOccupyingSlot()) assertAgyAcpAllowed();
    existing.updateConfig(config);
    return existing;
  }
  if (!isolated) {
    assertAgyAcpAllowed();
    if (liveSessionCount() > 0) {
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
  if (!isAgyAcpEnabled(config.env)) {
    return { ok: false, error: "agy ACP is disabled" };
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
  agyAcpSessions.set(toKey, existing);
  return true;
}
