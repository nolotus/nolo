/**
 * Shared Antigravity ACP Daemon Multiplexer
 *
 * 实测 `agy 1.5.25`：
 * - 第 1 次启动 `agy acp` + `session/new` 需要拉起 Antigravity Language Server（~2091ms）；
 * - 同一常驻 `agy acp` 进程上的第 2..N 次 `session/new` 仅需 **~14ms**（150x 提速），
 *   `session/set_config_option` 仅需 **~1ms**。
 *
 * 本模块维护一个按 `(binPath, yolo, processPerSession)` 复用的常驻 `agy acp` 守护进程，
 * 通过 `params.sessionId` 多路复用多个对话会话与一次性任务：
 * - TUI / Connector 启动后后台 `prewarmSharedAgyDaemon()` 完成 LS 热身；
 * - 切 agent / 开新对话 / 跑一次性任务全部走 14ms `session/new` 快通道，彻底告别 2s~7s 冷启动。
 */

import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { AgentRuntimeCompleteOptions } from "../../../agent-runtime/hostAdapter";
import { hasReasoningEffortSuffix } from "../defaultReasoningEffort";
import {
  attachExecutionStoppedPromise,
  buildCliProcessEnv,
  CliProviderQuotaError,
  detectCliProviderQuotaLimit,
  terminateCliProcessGroupEscalating,
} from "../cliExecutor";
import {
  ACP_CLI_PROVIDERS,
  AGY_ACP_NO_OUTPUT_TIMEOUT_MS,
  buildAcpSpawnCommand,
  isAcpCliProvider,
  isAgyAcpProcessPerSessionEnabled,
  isProviderAcpEnabled,
  normalizeAcpUsage,
  parseConfigOptions,
  pickCheapestAcpModel,
  pickModelOption,
  pickThoughtLevelOption,
  resolveAcpModelAndEffort,
  resolveThoughtLevel,
  type AcpCliProvider,
  type AgyAcpConfigOption,
  type AgyAcpMcpServerConfig,
  type AgyAcpPromptOptions,
  type AgyAcpTurnResult,
} from "./agyAcpClient";

export { ACP_CLI_PROVIDERS, isAcpCliProvider, type AcpCliProvider };
import {
  AgyAcpToolEventTracker,
  parseAcpPlanUpdate,
  type AcpPlanEntry,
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
  type AcpPromptContentBlock,
} from "./agyAcpImages";
import {
  buildAcpResourcePromptBlocks,
  supportsAcpEmbeddedContext,
  type AcpResourceContentBlock,
} from "./agyAcpResources";
import {
  loadPersistedAcpSession,
  savePersistedAcpSession,
} from "./acpSessionStore";

const ACP_PROTOCOL_VERSION = 1;
const HANDSHAKE_TIMEOUT_MS = 60_000;
const CANCEL_GRACE_MS = 800;
const DEFAULT_DAEMON_IDLE_TIMEOUT_MS = 15 * 60_000;
const STDERR_TAIL_CHARS = 4_000;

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

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

interface SharedSessionEntry {
  key: string;
  acpSessionId: string | null;
  resumeCandidateId: string | null;
  sessionLoaded: boolean;
  cwd: string;
  addDirs: string[];
  configOptions: AgyAcpConfigOption[];
  appliedModel: string | null;
  appliedThoughtLevel: string | null;
  appliedMode: string | null;
  systemPromptSent: boolean;
  history: Array<{ role: "user" | "assistant"; content: string }>;
  toolSummaries: string[];
  needsContextReplay: boolean;
  turnQueue: Promise<unknown>;
  mcpServers: AgyAcpMcpServerConfig[];
  yolo: boolean;
  interactiveApproval?: boolean;
  onPermissionRequest?: AcpPermissionHandler;
  activeTurnPermissionHandler?: AcpPermissionHandler;
  toolFence?: AcpToolFencePolicy;
  sessionApprovedTools: Set<string>;
}

export interface SharedAgyTurnConfig {
  acpProvider?: AcpCliProvider;
  cwd?: string;
  addDirs?: string[];
  env?: Record<string, string | undefined>;
  model?: string;
  preferCheapModel?: boolean;
  reasoningEffort?: string;
  systemPrompt?: string;
  yolo?: boolean;
  interactiveApproval?: boolean;
  onPermissionRequest?: AcpPermissionHandler;
  toolFence?: AcpToolFencePolicy;
  resumeAcpSessionId?: string;
  mcpServers?: AgyAcpMcpServerConfig[];
  processPerSession?: boolean;
  binPath?: string;
  binArgs?: string[];
}

/** 是否启用共享 ACP 守护进程多路复用（默认开启，`NOLO_AGY_ACP_SHARED_DAEMON=0|false|off` 可关闭）。 */
export function isAgyAcpSharedDaemonEnabled(
  env: Record<string, string | undefined> = process.env,
  provider: AcpCliProvider = "agy",
): boolean {
  if (!isProviderAcpEnabled(provider, env)) return false;
  const raw = (env?.NOLO_AGY_ACP_SHARED_DAEMON ?? process.env.NOLO_AGY_ACP_SHARED_DAEMON ?? "")
    .trim()
    .toLowerCase();
  return !(raw === "0" || raw === "false" || raw === "off" || raw === "no");
}

class SharedAgyDaemon {
  private proc: ChildProcess | null = null;
  private startPromise: Promise<void> | null = null;
  private initialized = false;
  private agentCapabilities: Record<string, unknown> | null = null;
  private loadSessionSupported = false;
  private imagePromptSupported = false;
  private embeddedContextSupported = false;
  private nextId = 1;
  private lineBuf = "";
  private stderrTail = "";
  private readonly pending = new Map<number, PendingRpc>();
  private readonly sessions = new Map<string, SharedSessionEntry>();
  private readonly sessionIdToKey = new Map<string, string>();
  private readonly updateHandlers = new Map<string, (update: Record<string, unknown>) => void>();
  private readonly activityTouchers = new Map<string, () => void>();
  private activeTurns = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private daemonCwd = process.cwd();
  private daemonYolo = true;
  private daemonProcessPerSession = false;

  constructor(private readonly acpProvider: AcpCliProvider = "agy") {}

  providerName(): AcpCliProvider {
    return this.acpProvider;
  }

  hasSessionHistory(key: string): boolean {
    const entry = this.sessions.get(key);
    if (!entry) return false;
    return entry.history.length > 0 || entry.sessionLoaded;
  }

  adoptSession(fromKey: string, toKey: string): boolean {
    if (!fromKey || !toKey || fromKey === toKey) return false;
    if (this.sessions.has(toKey)) return false;
    const entry = this.sessions.get(fromKey);
    if (!entry) return false;
    this.sessions.delete(fromKey);
    entry.key = toKey;
    this.sessions.set(toKey, entry);
    if (entry.acpSessionId) {
      this.sessionIdToKey.set(entry.acpSessionId, toKey);
    }
    return true;
  }

  isDaemonWarm(): boolean {
    return this.initialized && this.proc !== null;
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private touchIdleTimer(): void {
    this.clearIdleTimer();
    if (this.activeTurns > 0) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.activeTurns === 0) void this.closeAll();
    }, DEFAULT_DAEMON_IDLE_TIMEOUT_MS);
    (this.idleTimer as { unref?: () => void }).unref?.();
  }

  private sendLine(payload: Record<string, unknown>): void {
    if (!this.proc?.stdin || this.proc.stdin.destroyed) {
      throw new Error("shared agy ACP daemon stdin is closed");
    }
    this.proc.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  private requestWithId(
    method: string,
    params: unknown,
    timeoutMs = HANDSHAKE_TIMEOUT_MS,
  ): { id: number; promise: Promise<unknown> } {
    const id = this.nextId++;
    const promise = new Promise((resolvePromise, rejectPromise) => {
      const entry: PendingRpc = { resolve: resolvePromise, reject: rejectPromise };
      if (timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          this.pending.delete(id);
          rejectPromise(new Error(`shared agy ACP request timed out: ${method}`));
        }, timeoutMs);
        (entry.timer as { unref?: () => void }).unref?.();
      }
      this.pending.set(id, entry);
      try {
        this.sendLine({ jsonrpc: "2.0", id, method, params });
      } catch (err) {
        if (entry.timer) clearTimeout(entry.timer);
        this.pending.delete(id);
        rejectPromise(err instanceof Error ? err : new Error(String(err)));
      }
    });
    return { id, promise };
  }

  private request(method: string, params: unknown, timeoutMs = HANDSHAKE_TIMEOUT_MS): Promise<unknown> {
    return this.requestWithId(method, params, timeoutMs).promise;
  }

  private notify(method: string, params: unknown): void {
    try {
      this.sendLine({ jsonrpc: "2.0", method, params });
    } catch {
      // best effort
    }
  }

  private handleStdoutChunk(chunk: Buffer): void {
    this.lineBuf += chunk.toString("utf8");
    const lines = this.lineBuf.split("\n");
    this.lineBuf = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      let frame: Record<string, unknown> | null = null;
      try {
        frame = asRecord(JSON.parse(line));
      } catch {
        continue;
      }
      if (!frame) continue;

      const id = asNumber(frame.id);
      const method = asString(frame.method);

      // Response to our request
      if (id !== undefined && method === undefined) {
        const waiter = this.pending.get(id);
        if (!waiter) continue;
        this.pending.delete(id);
        if (waiter.timer) clearTimeout(waiter.timer);
        const errObj = asRecord(frame.error);
        if (errObj) {
          const msg = asString(errObj.message) ?? "JSON-RPC error";
          const code = asNumber(errObj.code);
          waiter.reject(new Error(code !== undefined ? `${msg} (code ${code})` : msg));
        } else {
          waiter.resolve(frame.result);
        }
        continue;
      }

      // Notification from agent
      if (method === "session/update" && id === undefined) {
        const params = asRecord(frame.params);
        const sid = asString(params?.sessionId);
        const update = asRecord(params?.update) ?? params;
        if (sid && update) {
          const handler = this.updateHandlers.get(sid);
          try {
            handler?.(update);
          } catch {
            // keep stream alive
          }
        }
        continue;
      }

      // Reverse request from agent (permission / fs)
      if (id !== undefined && method !== undefined) {
        const reqParams = asRecord(frame.params);
        const reqSid = asString(reqParams?.sessionId) ?? asString(reqParams?.session_id);
        if (reqSid) {
          this.activityTouchers.get(reqSid)?.();
        } else if (this.activityTouchers.size === 1) {
          for (const touch of this.activityTouchers.values()) touch();
        }
        void this.handleAgentRequest(method, frame.params)
          .then((result) => {
            this.sendLine({ jsonrpc: "2.0", id, result });
          })
          .catch((error: unknown) => {
            this.sendLine({
              jsonrpc: "2.0",
              id,
              error: {
                code: -32000,
                message: error instanceof Error ? error.message : String(error),
              },
            });
          });
      }
    }
  }

  private resolveSessionForParams(params: Record<string, unknown> | null): SharedSessionEntry | undefined {
    const sid = asString(params?.sessionId) ?? asString(params?.session_id);
    if (!sid) return undefined;
    const key = this.sessionIdToKey.get(sid);
    return key ? this.sessions.get(key) : undefined;
  }

  private async handleAgentRequest(method: string, params: unknown): Promise<unknown> {
    const record = asRecord(params);
    const session = this.resolveSessionForParams(record);
    const sid = asString(record?.sessionId) ?? asString(record?.session_id);

    if (method === "session/request_permission") {
      if (!session) {
        // 未匹配到已知会话时必须严格 fail-closed，绝不回退 this.daemonYolo。
        return resolveAcpPermissionDecision({
          params: record,
          yolo: false,
          fence: { disallowAllTools: true },
        });
      }
      return resolveAcpPermissionDecision({
        params: record,
        yolo: session.yolo,
        interactiveApproval: session.interactiveApproval,
        fence: session.toolFence,
        onPermissionRequest: session.activeTurnPermissionHandler ?? session.onPermissionRequest,
        sessionApprovedTools: session.sessionApprovedTools,
        touchWatchdog: sid ? () => this.activityTouchers.get(sid)?.() : undefined,
      });
    }

    if (method === "fs/read_text_file") {
      if (!session) {
        throw new Error(`agy ACP ${method} denied: unknown or missing sessionId`);
      }
      assertAcpToolAllowedByFence("readFile", session.toolFence, "read");
      const path = asString(record?.path);
      if (!path) throw new Error("fs/read_text_file requires path");
      let content = readFileSync(
        resolveAcpSandboxPath(path, session.cwd, session.addDirs, false),
        "utf8",
      );
      const line = asNumber(record?.line);
      const limit = asNumber(record?.limit);
      if (line !== undefined || limit !== undefined) {
        const lines = content.split("\n");
        const startIndex = Math.max(0, (line ?? 1) - 1);
        const endIndex = limit !== undefined ? startIndex + limit : lines.length;
        content = lines.slice(startIndex, endIndex).join("\n");
      }
      return { content };
    }

    if (method === "fs/write_text_file") {
      if (!session) {
        throw new Error(`agy ACP ${method} denied: unknown or missing sessionId`);
      }
      assertAcpToolAllowedByFence("writeFile", session.toolFence, "edit");
      const path = asString(record?.path);
      const content = asString(record?.content);
      if (!path || content === undefined) throw new Error("fs/write_text_file requires path and content");
      const realPath = resolveAcpSandboxPath(path, session.cwd, session.addDirs, true);
      mkdirSync(dirname(realPath), { recursive: true });
      writeFileSync(realPath, content, "utf8");
      return null;
    }

    throw new Error(`Unsupported shared ACP method: ${method}`);
  }

  private handleProcessExit(code: number | null, signal: NodeJS.Signals | null): void {
    const err = new Error(
      `shared ${this.acpProvider} acp daemon exited (code=${code ?? "null"}, signal=${signal ?? "none"}${
        this.initialized ? "" : ", phase=initialize"
      })` + (this.stderrTail.trim() ? `\nstderr: ${this.stderrTail.trim()}` : ""),
    );
    for (const [, waiter] of this.pending) {
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.reject(err);
    }
    this.pending.clear();
    this.proc = null;
    this.initialized = false;
    this.agentCapabilities = null;
    this.startPromise = null;
    this.lineBuf = "";
    this.sessionIdToKey.clear();
    this.updateHandlers.clear();
    this.activityTouchers.clear();
    for (const entry of this.sessions.values()) {
      if (entry.acpSessionId) entry.resumeCandidateId = entry.acpSessionId;
      entry.acpSessionId = null;
      entry.sessionLoaded = false;
      entry.appliedModel = null;
      entry.appliedThoughtLevel = null;
      entry.appliedMode = null;
      entry.systemPromptSent = false;
      if (entry.history.length > 0 || entry.resumeCandidateId) entry.needsContextReplay = true;
    }
    this.clearIdleTimer();
  }

  private invalidateSession(entry: SharedSessionEntry): void {
    if (entry.acpSessionId) {
      entry.resumeCandidateId = entry.acpSessionId;
      this.sessionIdToKey.delete(entry.acpSessionId);
      this.updateHandlers.delete(entry.acpSessionId);
      this.activityTouchers.delete(entry.acpSessionId);
    }
    entry.acpSessionId = null;
    entry.sessionLoaded = false;
    entry.appliedModel = null;
    entry.appliedThoughtLevel = null;
    entry.appliedMode = null;
    entry.systemPromptSent = false;
    if (entry.history.length > 0 || entry.resumeCandidateId) entry.needsContextReplay = true;
  }

  /**
   * 回收卡死的共享 daemon 进程，但保留各会话的历史与元信息并标记重放，
   * 避免单次 stall / unacked cancel 让后续回合反复复用同一堵死的进程与 sessionId。
   */
  private async recycleDaemon(): Promise<void> {
    this.clearIdleTimer();
    const proc = this.proc;
    this.proc = null;
    this.initialized = false;
    this.agentCapabilities = null;
    this.startPromise = null;
    this.lineBuf = "";
    this.sessionIdToKey.clear();
    this.updateHandlers.clear();
    this.activityTouchers.clear();
    for (const entry of this.sessions.values()) {
      this.invalidateSession(entry);
    }
    for (const [, waiter] of this.pending) {
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.reject(new Error("shared agy ACP daemon recycled after stall"));
    }
    this.pending.clear();
    if (proc) {
      proc.removeAllListeners("exit");
      proc.removeAllListeners("error");
      proc.stdout?.removeAllListeners("data");
      proc.stderr?.removeAllListeners("data");
      proc.on("error", () => {});
      await Promise.race([
        terminateCliProcessGroupEscalating(proc).catch(() => undefined),
        new Promise<void>((r) => {
          const t = setTimeout(r, 5_000);
          (t as { unref?: () => void }).unref?.();
        }),
      ]);
    }
  }

  async ensureDaemon(config: SharedAgyTurnConfig = {}): Promise<void> {
    if (this.initialized && this.proc) return;
    if (this.startPromise) return this.startPromise;

    const wantProcessPerSession =
      this.acpProvider === "agy" &&
      config.processPerSession !== false &&
      (config.processPerSession === true ||
        isAgyAcpProcessPerSessionEnabled(config.env) ||
        (config.mcpServers ?? []).some((s) => "type" in s && (s.type === "http" || s.type === "sse")));

    this.daemonCwd = config.cwd || process.cwd();
    this.daemonYolo = config.yolo !== false;
    this.daemonProcessPerSession = wantProcessPerSession;

    const start = (async () => {
      const { command: binPath, args: baseArgs } = buildAcpSpawnCommand(
        { ...config, cwd: this.daemonCwd, acpProvider: this.acpProvider },
        wantProcessPerSession,
      );
      const args =
        this.acpProvider === "agy"
          ? [...baseArgs, "--disable-telemetry"]
          : baseArgs;

      const proc = spawn(binPath, args, {
        cwd: this.daemonCwd,
        env: buildCliProcessEnv(config.env),
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
      this.proc = proc;
      this.stderrTail = "";
      const decoder = new StringDecoder("utf8");

      let exited = false;
      const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        if (exited) return;
        exited = true;
        this.handleProcessExit(code, signal);
      };
      proc.on("exit", onExit);
      proc.on("error", (e) => {
        this.stderrTail += `\n${e.message}`;
        onExit(null, null);
      });
      proc.stdout?.on("data", (chunk: Buffer) => this.handleStdoutChunk(chunk));
      proc.stderr?.on("data", (chunk: Buffer) => {
        this.stderrTail = (this.stderrTail + decoder.write(chunk)).slice(-STDERR_TAIL_CHARS);
      });

      const initRes = asRecord(
        await this.request("initialize", {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientInfo: { name: "nolo", version: "1.0.0" },
          clientCapabilities: {
            fs: { readTextFile: true, writeTextFile: true },
            terminal: false,
          },
        }),
      );
      const capabilities = asRecord(initRes?.agentCapabilities);
      this.agentCapabilities = capabilities;
      this.loadSessionSupported =
        capabilities?.loadSession === true || capabilities?.load_session === true;
      this.imagePromptSupported = parseAcpImageCapability(capabilities);
      this.embeddedContextSupported = supportsAcpEmbeddedContext(capabilities);
      this.initialized = true;
      this.touchIdleTimer();
    })();

    this.startPromise = start.catch((err) => {
      this.startPromise = null;
      throw err;
    });
    return this.startPromise;
  }

  /**
   * 后台暖机：启动共享 `agy acp` 进程并触发一次 `session/new` 拉起 Antigravity Language Server。
   * 完成后，后续任何新对话 / 切 Agent / 一次性任务的 `session/new` 仅需 ~14ms。
   */
  async prewarmDaemon(config: SharedAgyTurnConfig = {}): Promise<{ ok: true; warm: boolean } | { ok: false; error: string }> {
    try {
      await this.ensureDaemon(config);
      if (this.sessions.size === 0) {
        await this.ensureSession("__daemon_warmup__", config);
      }
      return { ok: true, warm: this.isDaemonWarm() };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * 精准预热指定 `key` 的会话：提前完成 `session/new` + `model` + `thought_level` + `mode="auto"`，
   * 让用户按下回车发首条消息时本地 RPC 开销降到 0ms。
   */
  async prewarmSession(
    key: string,
    config: SharedAgyTurnConfig = {},
  ): Promise<{ ok: true; warm: boolean } | { ok: false; error: string }> {
    try {
      const entry = await this.ensureSession(key, config);
      await this.applyModelAndThought(entry, config);
      return { ok: true, warm: Boolean(entry.acpSessionId) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  private async ensureSession(key: string, config: SharedAgyTurnConfig): Promise<SharedSessionEntry> {
    await this.ensureDaemon(config);
    let entry = this.sessions.get(key);
    if (!entry) {
      const persisted = !key.startsWith("oneshot:")
        ? loadPersistedAcpSession(key, config.env)
        : null;
      entry = {
        key,
        acpSessionId: null,
        resumeCandidateId: config.resumeAcpSessionId ?? persisted?.acpSessionId ?? null,
        sessionLoaded: false,
        cwd: config.cwd || process.cwd(),
        addDirs: [...(config.addDirs ?? [])],
        configOptions: [],
        appliedModel: null,
        appliedThoughtLevel: null,
        appliedMode: null,
        systemPromptSent: false,
        history: [],
        toolSummaries: [...(persisted?.toolSummaryHistory ?? [])],
        needsContextReplay: false,
        turnQueue: Promise.resolve(),
        mcpServers: config.toolFence?.disallowAllTools ? [] : [...(config.mcpServers ?? [])],
        yolo: config.yolo !== false,
        interactiveApproval: config.interactiveApproval,
        onPermissionRequest: config.onPermissionRequest,
        toolFence: config.toolFence,
        sessionApprovedTools: new Set(),
      };
      this.sessions.set(key, entry);
    } else {
      if (config.cwd) entry.cwd = config.cwd;
      if (config.addDirs) entry.addDirs = [...config.addDirs];
      if (config.yolo !== undefined) entry.yolo = config.yolo;
      if (config.interactiveApproval !== undefined) entry.interactiveApproval = config.interactiveApproval;
      if (config.onPermissionRequest !== undefined) entry.onPermissionRequest = config.onPermissionRequest;
      if (config.toolFence !== undefined) entry.toolFence = config.toolFence;
      if (entry.toolFence?.disallowAllTools) {
        entry.mcpServers = [];
      } else if (config.mcpServers !== undefined) {
        entry.mcpServers = [...config.mcpServers];
      }
      if (config.resumeAcpSessionId && !entry.acpSessionId && !entry.resumeCandidateId) {
        entry.resumeCandidateId = config.resumeAcpSessionId;
      }
    }

    if (!entry.acpSessionId) {
      const effectiveMcpServers = entry.toolFence?.disallowAllTools ? [] : entry.mcpServers;
      const supportsAdditionalDirs = Boolean(
        asRecord(this.agentCapabilities?.sessionCapabilities)?.additionalDirectories,
      );
      const additionalDirs =
        supportsAdditionalDirs && entry.addDirs.length > 0 ? [...entry.addDirs] : undefined;
      let loaded = false;
      if (this.loadSessionSupported && entry.resumeCandidateId) {
        try {
          const loadRes = await this.request("session/load", {
            sessionId: entry.resumeCandidateId,
            cwd: entry.cwd,
            mcpServers: effectiveMcpServers,
            ...(additionalDirs ? { additionalDirectories: additionalDirs } : {}),
          });
          const rec = asRecord(loadRes);
          entry.acpSessionId = entry.resumeCandidateId;
          entry.sessionLoaded = true;
          entry.systemPromptSent = true;
          entry.needsContextReplay = false;
          if (rec && rec.configOptions) {
            entry.configOptions = parseConfigOptions(rec);
          }
          entry.appliedThoughtLevel = null;
          this.sessionIdToKey.set(entry.acpSessionId, key);
          loaded = true;
        } catch {
          entry.resumeCandidateId = null;
        }
      }

      if (!loaded) {
        const res = await this.request("session/new", {
          cwd: entry.cwd,
          mcpServers: effectiveMcpServers,
          ...(additionalDirs ? { additionalDirectories: additionalDirs } : {}),
        });
        const rec = asRecord(res);
        const sid = asString(rec?.sessionId);
        if (!sid) throw new Error(`shared ${this.acpProvider} ACP session/new returned no sessionId`);
        entry.acpSessionId = sid;
        entry.sessionLoaded = false;
        entry.configOptions = parseConfigOptions(rec);
        entry.appliedModel = pickModelOption(entry.configOptions)?.currentValue ?? null;
        const thoughtOpt = pickThoughtLevelOption(entry.configOptions);
        entry.appliedThoughtLevel =
          thoughtOpt?.currentValue ? `${thoughtOpt.id}=${thoughtOpt.currentValue}` : null;
        const modeOpt = entry.configOptions.find((o) => o.category === "mode" || o.id === "mode");
        entry.appliedMode = modeOpt?.currentValue ?? null;
        this.sessionIdToKey.set(sid, key);
      }
    }

    return entry;
  }

  /**
   * 尝试在发消息前通过持久化的 `acpSessionId` 预恢复会话，供上层判断是否只需发本轮增量消息。
   */
  async tryResumeSession(key: string, config: SharedAgyTurnConfig): Promise<boolean> {
    if (this.hasSessionHistory(key)) return true;
    const persisted = config.resumeAcpSessionId ?? loadPersistedAcpSession(key, config.env)?.acpSessionId;
    if (!persisted) return false;
    try {
      const entry = await this.ensureSession(key, { ...config, resumeAcpSessionId: persisted });
      return entry.sessionLoaded || entry.history.length > 0;
    } catch {
      return false;
    }
  }

  private async applyModelAndThought(entry: SharedSessionEntry, config: SharedAgyTurnConfig): Promise<string[]> {
    const warnings: string[] = [];
    const sid = entry.acpSessionId;
    if (!sid) return warnings;

    let derivedEffort: string | undefined;
    const requestedModel = config.model?.trim();
    const preferCheap = config.preferCheapModel === true;
    if (requestedModel || preferCheap) {
      const modelOpt = pickModelOption(entry.configOptions);
      if (modelOpt) {
        const cheapest = preferCheap ? pickCheapestAcpModel(modelOpt) : null;
        let targetModel: string | null = cheapest;
        if (!targetModel && requestedModel) {
          const resolved = resolveAcpModelAndEffort(modelOpt, requestedModel);
          derivedEffort = resolved.derivedEffort;
          targetModel = resolved.model;
          if (!targetModel) {
            warnings.push(`agy ACP model "${requestedModel}" is not in advertised model list; keeping current model.`);
          }
        }
        if (targetModel && entry.appliedModel !== targetModel) {
          const resp = await this.request("session/set_config_option", {
            sessionId: sid,
            configId: modelOpt.id,
            value: targetModel,
          });
          const updated = parseConfigOptions(resp);
          if (updated.length > 0) entry.configOptions = updated;
          entry.appliedModel = targetModel;
          const thoughtOpt = pickThoughtLevelOption(entry.configOptions);
          entry.appliedThoughtLevel =
            thoughtOpt?.currentValue ? `${thoughtOpt.id}=${thoughtOpt.currentValue}` : null;
        }
      }
    }

    // 并行下发 thought_level 与 mode="auto"，减少首轮串行 RPC 往返。
    const parallelConfigCalls: Array<Promise<void>> = [];

    const explicitEffort = config.reasoningEffort?.trim();
    const skipForModelSuffix = !derivedEffort && !preferCheap && hasReasoningEffortSuffix(config.model);
    const requestedEffort = skipForModelSuffix
      ? undefined
      : explicitEffort || derivedEffort || (preferCheap ? "low" : undefined);
    if (requestedEffort) {
      const resolution = resolveThoughtLevel(entry.configOptions, requestedEffort);
      if (resolution.kind === "exact" || resolution.kind === "clamped") {
        if (resolution.kind === "clamped") {
          warnings.push(`agy ACP thought_level clamped "${resolution.requested}" to "${resolution.value}"`);
        }
        const token = `${resolution.option.id}=${resolution.value}`;
        if (entry.appliedThoughtLevel !== token) {
          parallelConfigCalls.push(
            this.request("session/set_config_option", {
              sessionId: sid,
              configId: resolution.option.id,
              value: resolution.value,
            })
              .then((resp) => {
                const updated = parseConfigOptions(resp);
                if (updated.length > 0) entry.configOptions = updated;
                entry.appliedThoughtLevel = token;
              })
              .catch((err) => {
                warnings.push(
                  `agy ACP session/set_config_option (thought_level "${resolution.value}") failed: ` +
                    `${err instanceof Error ? err.message : String(err)}`,
                );
              }),
          );
        }
      }
    }

    // yolo 会话下自动切到 mode="auto"，减少 agent 对安全文件/命令发起多余的 request_permission 往返。
    if (config.yolo !== false) {
      const modeOpt = entry.configOptions.find((o) => o.category === "mode" || o.id === "mode");
      if (
        modeOpt &&
        entry.appliedMode !== "auto" &&
        modeOpt.options.some((o) => o.value === "auto")
      ) {
        parallelConfigCalls.push(
          this.request("session/set_config_option", {
            sessionId: sid,
            configId: modeOpt.id,
            value: "auto",
          })
            .then(() => {
              entry.appliedMode = "auto";
            })
            .catch(() => {
              // best effort
            }),
        );
      }
    }

    if (parallelConfigCalls.length > 0) {
      await Promise.all(parallelConfigCalls);
    }

    return warnings;
  }

  private buildPromptText(
    entry: SharedSessionEntry,
    input: string,
    systemPrompt?: string,
  ): { promptText: string; sentSystemPrompt: boolean; replayedContext: boolean } {
    const parts: string[] = [];
    const sys = systemPrompt?.trim();
    let sentSystemPrompt = false;
    let replayedContext = false;
    if (sys && !entry.systemPromptSent) {
      parts.push(sys);
      sentSystemPrompt = true;
    }
    if (entry.needsContextReplay && (entry.history.length > 0 || entry.toolSummaries.length > 0)) {
      const replayBlocks: string[] = [];
      if (entry.toolSummaries.length > 0) {
        replayBlocks.push(
          `[此会话此前已执行过的工具操作摘要]\n${entry.toolSummaries.map((s) => `- ${s}`).join("\n")}`,
        );
      }
      if (entry.history.length > 0) {
        const transcript = entry.history
          .map((h, i) => `[${i + 1}] ${h.role === "user" ? "用户" : "助手"}\n${h.content.trim()}`)
          .join("\n\n");
        replayBlocks.push(transcript);
      }
      parts.push(
        `以下是同一会话此前已发生的对话（进程重启后重建上下文），请延续它继续回答最后一条用户消息。\n\n${replayBlocks.join("\n\n")}`,
      );
      replayedContext = true;
    }
    parts.push(input);
    return { promptText: parts.join("\n\n"), sentSystemPrompt, replayedContext };
  }

  async promptSession(
    key: string,
    input: string,
    config: SharedAgyTurnConfig,
    options: AgyAcpPromptOptions & { ephemeral?: boolean } = {},
  ): Promise<AgyAcpTurnResult> {
    const entry = await this.ensureSession(key, config);
    const run = async (): Promise<AgyAcpTurnResult> => {
      if (options.signal?.aborted) throw createAbortError();
      const start = Date.now();
      this.activeTurns += 1;
      this.clearIdleTimer();
      try {
        const refreshed = await this.ensureSession(key, config);
        const sid = refreshed.acpSessionId;
        if (!sid) throw new Error("shared agy ACP session failed to initialize");

        const warnings = await this.applyModelAndThought(refreshed, config);
        const builtPrompt = this.buildPromptText(
          refreshed,
          input,
          config.systemPrompt,
        );
        let promptText = builtPrompt.promptText;
        const { sentSystemPrompt, replayedContext } = builtPrompt;
        const imageBuild = buildAcpPromptContentBlocks({
          promptText,
          imageInputs: options.imageInputs,
          cwd: refreshed.cwd,
          imagePromptSupported: this.imagePromptSupported,
        });
        const resourceBlocks =
          options.resourceInputs && options.resourceInputs.length > 0
            ? buildAcpResourcePromptBlocks(options.resourceInputs, {
                cwd: refreshed.cwd,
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
          if (fb.warning) warnings.push(fb.warning);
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
        const toolEvents = new AgyAcpToolEventTracker(() => Date.now(), this.acpProvider);
        let lastActivity = Date.now();
        const touchActivity = () => {
          lastActivity = Date.now();
        };
        this.activityTouchers.set(sid, touchActivity);
        refreshed.activeTurnPermissionHandler = options.onPermissionRequest ?? config.onPermissionRequest;

        this.updateHandlers.set(sid, (update) => {
          touchActivity();
          const kind = asString(update.sessionUpdate) ?? asString(update.type);
          if (kind === "agent_message_chunk") {
            const text = asString(asRecord(update.content)?.text);
            if (text) {
              collected.push(text);
              options.onChunk?.(text);
            }
            return;
          }
          if (kind === "agent_thought_chunk") {
            const text = asString(asRecord(update.content)?.text);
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
          }
        });

        const totalMs = options.timeoutMs ?? 0;
        const noOutputMs = options.noOutputTimeoutMs ?? AGY_ACP_NO_OUTPUT_TIMEOUT_MS;
        let watchdogTimer: ReturnType<typeof setInterval> | null = null;
        let abortHandler: (() => void) | null = null;

        const { id: promptReqId, promise: promptPromise } = this.requestWithId(
          "session/prompt",
          { sessionId: sid, prompt: promptBlocks },
          0,
        );

        const racePromises: Array<Promise<unknown>> = [promptPromise];
        if (options.signal) {
          racePromises.push(
            new Promise<never>((_, rejectPromise) => {
              abortHandler = () => rejectPromise(createAbortError());
              options.signal?.addEventListener("abort", abortHandler, { once: true });
            }),
          );
        }
        if (totalMs > 0 || noOutputMs > 0) {
          const pollIntervalMs = Math.min(1000, Math.max(50, Math.floor((noOutputMs > 0 ? noOutputMs : totalMs) / 4)));
          racePromises.push(
            new Promise<never>((_, rejectPromise) => {
              watchdogTimer = setInterval(() => {
                const now = Date.now();
                if (totalMs > 0 && now - start > totalMs) {
                  rejectPromise(new Error(`agy ACP session/prompt total timeout after ${totalMs}ms`));
                } else if (
                  noOutputMs > 0 &&
                  toolEvents.inFlightCount === 0 &&
                  now - lastActivity > noOutputMs
                ) {
                  rejectPromise(new Error(`agy ACP session/prompt stalled (no output for ${Math.round((now - lastActivity) / 1000)}s)`));
                }
              }, pollIntervalMs);
              (watchdogTimer as { unref?: () => void }).unref?.();
            }),
          );
        }

        let resultRaw: unknown;
        try {
          resultRaw = await Promise.race(racePromises);
        } catch (err) {
          let cancelAcked = false;
          try {
            this.notify("session/cancel", { sessionId: sid });
          } catch {
            // daemon stdin may already be closed
          }
          await Promise.race([
            promptPromise.then(
              () => {
                cancelAcked = true;
              },
              () => {
                cancelAcked = true;
              },
            ),
            new Promise<void>((r) => {
              const t = setTimeout(r, CANCEL_GRACE_MS);
              (t as { unref?: () => void }).unref?.();
            }),
          ]);
          if (!cancelAcked) {
            this.pending.delete(promptReqId);
            this.invalidateSession(refreshed);
            if (this.activeTurns <= 1) {
              await this.recycleDaemon();
            }
          }
          const msg = err instanceof Error ? err.message : String(err);
          const quota = detectCliProviderQuotaLimit(this.acpProvider, "", `${msg}\n${this.stderrTail}`, null);
          if (quota.limited) {
            throw new CliProviderQuotaError(this.acpProvider, `${quota.message ?? `${this.acpProvider} quota limit`}: ${msg}`);
          }
          throw err;
        } finally {
          if (watchdogTimer) clearInterval(watchdogTimer);
          if (abortHandler && options.signal) options.signal.removeEventListener("abort", abortHandler);
          refreshed.activeTurnPermissionHandler = undefined;
          this.updateHandlers.delete(sid);
          this.activityTouchers.delete(sid);
          fallbackCleanup?.();
        }

        const resRec = asRecord(resultRaw);
        const stopReason = asString(resRec?.stopReason) ?? "end_turn";
        const usage = normalizeAcpUsage(resRec?.usage);
        const text = collected.join("");
        const reasoningText = thoughtChunks.join("");
        const toolTrace = toolEvents.getRecordedTrace();
        const compactTools = toolEvents.getCompactSummaries();

        if (stopReason === "cancelled") {
          throw createAbortError("agy ACP turn was cancelled by agent");
        }

        if (sentSystemPrompt) refreshed.systemPromptSent = true;
        if (replayedContext) refreshed.needsContextReplay = false;
        const sessionLoaded = refreshed.sessionLoaded;

        if (!options.ephemeral) {
          if (compactTools.length > 0) {
            refreshed.toolSummaries = [...refreshed.toolSummaries, ...compactTools].slice(-40);
          }
          refreshed.history.push(
            { role: "user", content: input },
            { role: "assistant", content: text },
          );
          savePersistedAcpSession(
            key,
            {
              acpSessionId: sid,
              provider: this.acpProvider,
              cwd: refreshed.cwd,
              newToolSummaries: compactTools,
            },
            config.env,
          );
        } else {
          this.sessions.delete(key);
          this.sessionIdToKey.delete(sid);
        }

        return {
          text,
          raw: text,
          elapsed: Date.now() - start,
          acpSessionId: sid,
          ...(sessionLoaded ? { sessionLoaded: true } : {}),
          ...(usage ? { usage } : {}),
          ...(reasoningText ? { reasoningText } : {}),
          ...(toolTrace.length > 0 ? { toolTrace } : {}),
          ...(latestPlan && latestPlan.length > 0 ? { plan: latestPlan } : {}),
          ...(warnings.length > 0 ? { warnings } : {}),
        };
      } finally {
        this.activeTurns = Math.max(0, this.activeTurns - 1);
        this.touchIdleTimer();
      }
    };

    const next = entry.turnQueue.then(run, run);
    entry.turnQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  closeSession(key: string): void {
    const entry = this.sessions.get(key);
    if (!entry) return;
    this.sessions.delete(key);
    if (entry.acpSessionId) {
      this.sessionIdToKey.delete(entry.acpSessionId);
      this.updateHandlers.delete(entry.acpSessionId);
      this.activityTouchers.delete(entry.acpSessionId);
    }
  }

  async closeAll(): Promise<void> {
    this.clearIdleTimer();
    const proc = this.proc;
    this.proc = null;
    this.initialized = false;
    this.agentCapabilities = null;
    this.startPromise = null;
    this.sessions.clear();
    this.sessionIdToKey.clear();
    this.updateHandlers.clear();
    this.activityTouchers.clear();
    for (const [, waiter] of this.pending) {
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.reject(new Error("shared agy ACP daemon closed"));
    }
    this.pending.clear();
    if (proc) {
      proc.removeAllListeners("exit");
      proc.removeAllListeners("error");
      proc.stdout?.removeAllListeners("data");
      proc.stderr?.removeAllListeners("data");
      proc.on("error", () => {});
      await Promise.race([
        terminateCliProcessGroupEscalating(proc).catch(() => undefined),
        new Promise<void>((r) => {
          const t = setTimeout(r, 5_000);
          (t as { unref?: () => void }).unref?.();
        }),
      ]);
    }
  }
}

const sharedDaemons = new Map<string, SharedAgyDaemon>();

function normalizeDaemonAddDirs(addDirs?: readonly string[]): string[] {
  return [...new Set((addDirs ?? []).map((d) => d.trim()).filter(Boolean))].sort();
}

export function buildSharedAcpDaemonPoolKey(config: SharedAgyTurnConfig = {}): string {
  const provider: AcpCliProvider = config.acpProvider ?? "agy";
  const addDirs = normalizeDaemonAddDirs(config.addDirs);
  const parts: string[] = [provider];
  if (addDirs.length > 0) {
    parts.push(`dirs=${addDirs.join("\0")}`);
  }
  if (provider === "opencode" && config.cwd?.trim()) {
    parts.push(`cwd=${config.cwd.trim()}`);
  }
  return parts.join("|");
}

function getSharedDaemon(config: SharedAgyTurnConfig = {}): SharedAgyDaemon {
  const provider: AcpCliProvider = config.acpProvider ?? "agy";
  const poolKey = buildSharedAcpDaemonPoolKey(config);
  let daemon = sharedDaemons.get(poolKey);
  if (!daemon) {
    daemon = new SharedAgyDaemon(provider);
    sharedDaemons.set(poolKey, daemon);
  }
  return daemon;
}

export function prewarmSharedAgyDaemon(config: SharedAgyTurnConfig = {}) {
  return getSharedDaemon(config).prewarmDaemon(config);
}

export function prewarmSharedAgySession(key: string, config: SharedAgyTurnConfig = {}) {
  return getSharedDaemon(config).prewarmSession(key, config);
}

export function hasSharedAgySessionHistory(key: string, provider: AcpCliProvider = "agy"): boolean {
  for (const daemon of sharedDaemons.values()) {
    if (daemon.providerName() === provider && daemon.hasSessionHistory(key)) {
      return true;
    }
  }
  return false;
}

export function tryResumeSharedAgySession(
  key: string,
  config: SharedAgyTurnConfig = {},
): Promise<boolean> {
  return getSharedDaemon(config).tryResumeSession(key, config);
}

export function adoptSharedAgySession(
  fromKey: string,
  toKey: string,
  provider: AcpCliProvider = "agy",
): boolean {
  for (const daemon of sharedDaemons.values()) {
    if (daemon.providerName() === provider && daemon.adoptSession(fromKey, toKey)) {
      return true;
    }
  }
  return false;
}

export function promptSharedAgySession(
  key: string,
  input: string,
  config: SharedAgyTurnConfig,
  options: AgyAcpPromptOptions = {},
): Promise<AgyAcpTurnResult> {
  return getSharedDaemon(config).promptSession(key, input, config, options);
}

export function runOneShotSharedAgyPrompt(
  input: string,
  config: SharedAgyTurnConfig,
  options: AgyAcpPromptOptions = {},
): Promise<AgyAcpTurnResult> {
  const ephemeralKey = `oneshot:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 8)}`;
  return getSharedDaemon(config).promptSession(ephemeralKey, input, config, {
    ...options,
    ephemeral: true,
  });
}

export async function closeSharedAgySession(key?: string, provider?: AcpCliProvider): Promise<void> {
  const matching = [...sharedDaemons.values()].filter(
    (d) => !provider || d.providerName() === provider,
  );
  if (key === undefined) {
    await Promise.all(matching.map((d) => d.closeAll()));
    return;
  }
  for (const d of matching) {
    d.closeSession(key);
  }
}

export function isSharedAgyDaemonWarm(provider: AcpCliProvider = "agy"): boolean {
  for (const d of sharedDaemons.values()) {
    if (d.providerName() === provider && d.isDaemonWarm()) return true;
  }
  return false;
}
