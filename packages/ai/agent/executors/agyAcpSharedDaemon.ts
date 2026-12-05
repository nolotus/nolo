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
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { AgentRuntimeCompleteOptions } from "../../../agent-runtime/hostAdapter";
import type { RawUsage } from "../../token/types";
import { hasReasoningEffortSuffix } from "../defaultReasoningEffort";
import {
  attachExecutionStoppedPromise,
  buildCliProcessEnv,
  CliProviderQuotaError,
  detectCliProviderQuotaLimit,
  terminateCliProcessGroupEscalating,
} from "../cliExecutor";
import {
  AGY_ACP_NO_OUTPUT_TIMEOUT_MS,
  isAgyAcpEnabled,
  isAgyAcpProcessPerSessionEnabled,
  pickThoughtLevelOption,
  resolveAcpModelAndEffort,
  resolveThoughtLevel,
  type AgyAcpConfigOption,
  type AgyAcpMcpServerConfig,
  type AgyAcpPromptOptions,
  type AgyAcpTurnResult,
} from "./agyAcpClient";
import { AgyAcpToolEventTracker } from "./agyAcpToolEvents";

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

function isWithin(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function createAbortError(message = "agy ACP execution aborted"): DOMException {
  return new DOMException(message, "AbortError");
}

function normalizeUsage(value: unknown): RawUsage | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const pick = (...keys: string[]): number | undefined => {
    for (const key of keys) {
      const n = asNumber(record[key]);
      if (n !== undefined) return n;
    }
    return undefined;
  };
  const inputTokens = pick("inputTokens", "input_tokens");
  const outputTokens = pick("outputTokens", "output_tokens");
  const totalTokens = pick("totalTokens", "total_tokens");
  const cachedReadTokens = pick("cachedReadTokens", "cache_read_input_tokens");
  if (inputTokens === undefined && outputTokens === undefined && totalTokens === undefined) {
    return undefined;
  }
  return {
    ...(inputTokens !== undefined ? { input_tokens: inputTokens } : {}),
    ...(outputTokens !== undefined ? { output_tokens: outputTokens } : {}),
    ...(totalTokens !== undefined ? { total_tokens: totalTokens } : {}),
    ...(cachedReadTokens !== undefined ? { cache_read_input_tokens: cachedReadTokens } : {}),
  };
}

function parseConfigOptions(result: unknown): AgyAcpConfigOption[] {
  const record = asRecord(result);
  if (!record) return [];
  const rawList = Array.isArray(record.configOptions) ? record.configOptions : [];
  const out: AgyAcpConfigOption[] = [];
  for (const item of rawList) {
    const rec = asRecord(item);
    if (!rec) continue;
    const id = asString(rec.id);
    if (!id) continue;
    const optionsRaw = Array.isArray(rec.options) ? rec.options : [];
    const options = optionsRaw
      .map((o) => asRecord(o))
      .filter((o): o is Record<string, unknown> => o !== null)
      .map((o) => ({
        value: asString(o.value) ?? "",
        name: asString(o.name) ?? asString(o.value) ?? "",
        description: asString(o.description),
      }))
      .filter((o) => o.value !== "");
    out.push({
      id,
      name: asString(rec.name) ?? id,
      category: asString(rec.category) ?? null,
      currentValue: asString(rec.currentValue) ?? null,
      options,
    });
  }
  return out;
}

function pickModelOption(options: AgyAcpConfigOption[]): AgyAcpConfigOption | null {
  return (
    options.find((o) => o.category === "model") ??
    options.find((o) => o.id === "model") ??
    null
  );
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

interface SharedSessionEntry {
  key: string;
  acpSessionId: string | null;
  cwd: string;
  configOptions: AgyAcpConfigOption[];
  appliedModel: string | null;
  appliedThoughtLevel: string | null;
  appliedMode: string | null;
  systemPromptSent: boolean;
  history: Array<{ role: "user" | "assistant"; content: string }>;
  needsContextReplay: boolean;
  turnQueue: Promise<unknown>;
  mcpServers: AgyAcpMcpServerConfig[];
  yolo: boolean;
}

export interface SharedAgyTurnConfig {
  cwd?: string;
  env?: Record<string, string | undefined>;
  model?: string;
  reasoningEffort?: string;
  systemPrompt?: string;
  yolo?: boolean;
  mcpServers?: AgyAcpMcpServerConfig[];
  processPerSession?: boolean;
  binPath?: string;
}

/** 是否启用共享 `agy acp` 守护进程多路复用（默认开启，`NOLO_AGY_ACP_SHARED_DAEMON=0|false|off` 可关闭）。 */
export function isAgyAcpSharedDaemonEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (!isAgyAcpEnabled(env)) return false;
  const raw = (env?.NOLO_AGY_ACP_SHARED_DAEMON ?? process.env.NOLO_AGY_ACP_SHARED_DAEMON ?? "")
    .trim()
    .toLowerCase();
  return !(raw === "0" || raw === "false" || raw === "off" || raw === "no");
}

class SharedAgyDaemon {
  private proc: ChildProcess | null = null;
  private startPromise: Promise<void> | null = null;
  private initialized = false;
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

  hasSessionHistory(key: string): boolean {
    return (this.sessions.get(key)?.history.length ?? 0) > 0;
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
        const reqSid = asString(asRecord(frame.params)?.sessionId);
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
    const sid = asString(params?.sessionId);
    if (!sid) return undefined;
    const key = this.sessionIdToKey.get(sid);
    return key ? this.sessions.get(key) : undefined;
  }

  private resolveSandboxPath(target: string, rootDir: string, forWrite: boolean): string {
    const absolute = resolve(target);
    let realRoot = resolve(rootDir);
    try {
      realRoot = realpathSync(realRoot);
    } catch {
      // keep lexical root if non-existent
    }
    let realTarget: string;
    if (!forWrite) {
      realTarget = realpathSync(absolute);
    } else {
      let existing = absolute;
      const tail: string[] = [];
      while (!existsSync(existing)) {
        const parent = dirname(existing);
        if (parent === existing) break;
        tail.unshift(basename(existing));
        existing = parent;
      }
      if (tail.length > 0) {
        const firstMissing = resolve(existing, tail[0]);
        let stat: ReturnType<typeof lstatSync> | null = null;
        try {
          stat = lstatSync(firstMissing);
        } catch {
          stat = null;
        }
        if (stat?.isSymbolicLink()) {
          throw new Error(`agy ACP refuses to write through symlink: ${firstMissing}`);
        }
      }
      const realExisting = realpathSync(existing);
      realTarget = tail.length > 0 ? resolve(realExisting, ...tail) : realExisting;
    }
    if (!isWithin(realRoot, realTarget)) {
      throw new Error(`agy ACP path outside allowed sandbox: ${absolute}`);
    }
    return realTarget;
  }

  private async handleAgentRequest(method: string, params: unknown): Promise<unknown> {
    const record = asRecord(params);
    const session = this.resolveSessionForParams(record);
    const rootCwd = session?.cwd ?? this.daemonCwd;
    const yolo = session?.yolo ?? this.daemonYolo;

    if (method === "session/request_permission") {
      const options = Array.isArray(record?.options) ? record.options : [];
      const candidates = options
        .map((o) => asRecord(o))
        .filter((o): o is Record<string, unknown> => o !== null)
        .map((o) => ({
          optionId: asString(o.optionId) ?? asString(o.option_id) ?? "",
          kind: (asString(o.kind) ?? "").toLowerCase(),
        }))
        .filter((o) => o.optionId !== "");
      const allow = candidates.find((o) => o.kind.startsWith("allow"));
      const reject = candidates.find((o) => o.kind.startsWith("reject"));
      if (!yolo && !reject) return { outcome: { outcome: "cancelled" } };
      const chosen = yolo ? (allow ?? reject) : reject;
      if (!chosen) return { outcome: { outcome: "cancelled" } };
      return { outcome: { outcome: "selected", optionId: chosen.optionId }, optionId: chosen.optionId };
    }

    if (method === "fs/read_text_file") {
      const path = asString(record?.path);
      if (!path) throw new Error("fs/read_text_file requires path");
      let content = readFileSync(this.resolveSandboxPath(path, rootCwd, false), "utf8");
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
      const path = asString(record?.path);
      const content = asString(record?.content);
      if (!path || content === undefined) throw new Error("fs/write_text_file requires path and content");
      const realPath = this.resolveSandboxPath(path, rootCwd, true);
      mkdirSync(dirname(realPath), { recursive: true });
      writeFileSync(realPath, content, "utf8");
      return null;
    }

    throw new Error(`Unsupported shared ACP method: ${method}`);
  }

  private handleProcessExit(code: number | null, signal: NodeJS.Signals | null): void {
    const err = new Error(
      `shared agy acp daemon exited (code=${code ?? "null"}, signal=${signal ?? "none"})` +
        (this.stderrTail.trim() ? `\nstderr: ${this.stderrTail.trim()}` : ""),
    );
    for (const [, waiter] of this.pending) {
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.reject(err);
    }
    this.pending.clear();
    this.proc = null;
    this.initialized = false;
    this.startPromise = null;
    this.lineBuf = "";
    this.sessionIdToKey.clear();
    this.updateHandlers.clear();
    this.activityTouchers.clear();
    for (const entry of this.sessions.values()) {
      entry.acpSessionId = null;
      entry.appliedModel = null;
      entry.appliedThoughtLevel = null;
      entry.appliedMode = null;
      entry.systemPromptSent = false;
      if (entry.history.length > 0) entry.needsContextReplay = true;
    }
    this.clearIdleTimer();
  }

  private invalidateSession(entry: SharedSessionEntry): void {
    if (entry.acpSessionId) {
      this.sessionIdToKey.delete(entry.acpSessionId);
      this.updateHandlers.delete(entry.acpSessionId);
      this.activityTouchers.delete(entry.acpSessionId);
    }
    entry.acpSessionId = null;
    entry.appliedModel = null;
    entry.appliedThoughtLevel = null;
    entry.appliedMode = null;
    entry.systemPromptSent = false;
    if (entry.history.length > 0) entry.needsContextReplay = true;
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
      config.processPerSession === true ||
      isAgyAcpProcessPerSessionEnabled(config.env) ||
      (config.mcpServers ?? []).some((s) => "type" in s && (s.type === "http" || s.type === "sse"));

    this.daemonCwd = config.cwd || process.cwd();
    this.daemonYolo = config.yolo !== false;
    this.daemonProcessPerSession = wantProcessPerSession;

    const start = (async () => {
      const binPath = config.binPath || process.env.AGY_BIN || "agy";
      const args = ["acp", "--disable-telemetry"];
      if (wantProcessPerSession) args.push("--process-per-session");
      if (config.yolo === false) args.push("--sandbox");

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

      await this.request("initialize", {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: true, writeTextFile: true },
          terminal: false,
        },
      });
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
      entry = {
        key,
        acpSessionId: null,
        cwd: config.cwd || process.cwd(),
        configOptions: [],
        appliedModel: null,
        appliedThoughtLevel: null,
        appliedMode: null,
        systemPromptSent: false,
        history: [],
        needsContextReplay: false,
        turnQueue: Promise.resolve(),
        mcpServers: config.mcpServers ?? [],
        yolo: config.yolo !== false,
      };
      this.sessions.set(key, entry);
    } else {
      if (config.cwd) entry.cwd = config.cwd;
      if (config.mcpServers) entry.mcpServers = config.mcpServers;
      if (config.yolo !== undefined) entry.yolo = config.yolo;
    }

    if (!entry.acpSessionId) {
      const res = await this.request("session/new", {
        cwd: entry.cwd,
        mcpServers: entry.mcpServers,
      });
      const rec = asRecord(res);
      const sid = asString(rec?.sessionId);
      if (!sid) throw new Error("shared agy ACP session/new returned no sessionId");
      entry.acpSessionId = sid;
      entry.configOptions = parseConfigOptions(rec);
      entry.appliedModel = pickModelOption(entry.configOptions)?.currentValue ?? null;
      const thoughtOpt = pickThoughtLevelOption(entry.configOptions);
      entry.appliedThoughtLevel =
        thoughtOpt?.currentValue ? `${thoughtOpt.id}=${thoughtOpt.currentValue}` : null;
      const modeOpt = entry.configOptions.find((o) => o.category === "mode" || o.id === "mode");
      entry.appliedMode = modeOpt?.currentValue ?? null;
      this.sessionIdToKey.set(sid, key);
    }

    return entry;
  }

  private async applyModelAndThought(entry: SharedSessionEntry, config: SharedAgyTurnConfig): Promise<string[]> {
    const warnings: string[] = [];
    const sid = entry.acpSessionId;
    if (!sid) return warnings;

    let derivedEffort: string | undefined;
    const requestedModel = config.model?.trim();
    if (requestedModel) {
      const modelOpt = pickModelOption(entry.configOptions);
      if (modelOpt) {
        const resolved = resolveAcpModelAndEffort(modelOpt, requestedModel);
        derivedEffort = resolved.derivedEffort;
        if (!resolved.model) {
          warnings.push(`agy ACP model "${requestedModel}" is not in advertised model list; keeping current model.`);
        } else if (entry.appliedModel !== resolved.model) {
          const resp = await this.request("session/set_config_option", {
            sessionId: sid,
            configId: modelOpt.id,
            value: resolved.model,
          });
          const updated = parseConfigOptions(resp);
          if (updated.length > 0) entry.configOptions = updated;
          entry.appliedModel = resolved.model;
          const thoughtOpt = pickThoughtLevelOption(entry.configOptions);
          entry.appliedThoughtLevel =
            thoughtOpt?.currentValue ? `${thoughtOpt.id}=${thoughtOpt.currentValue}` : null;
        }
      }
    }

    // 并行下发 thought_level 与 mode="auto"，减少首轮串行 RPC 往返。
    const parallelConfigCalls: Array<Promise<void>> = [];

    const explicitEffort = config.reasoningEffort?.trim();
    const requestedEffort =
      !derivedEffort && hasReasoningEffortSuffix(config.model) ? undefined : (explicitEffort || derivedEffort);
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
            }).then((resp) => {
              const updated = parseConfigOptions(resp);
              if (updated.length > 0) entry.configOptions = updated;
              entry.appliedThoughtLevel = token;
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
    if (entry.needsContextReplay && entry.history.length > 0) {
      const transcript = entry.history
        .map((h, i) => `[${i + 1}] ${h.role === "user" ? "用户" : "助手"}\n${h.content.trim()}`)
        .join("\n\n");
      parts.push(`以下是同一会话此前已发生的对话（进程重启后重建上下文），请延续它继续回答最后一条用户消息。\n\n${transcript}`);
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
        const { promptText, sentSystemPrompt, replayedContext } = this.buildPromptText(
          refreshed,
          input,
          config.systemPrompt,
        );
        const collected: string[] = [];
        const toolEvents = new AgyAcpToolEventTracker();
        let lastActivity = Date.now();
        const touchActivity = () => {
          lastActivity = Date.now();
        };
        this.activityTouchers.set(sid, touchActivity);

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
            if (text) options.onThoughtChunk?.(text);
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
          { sessionId: sid, prompt: [{ type: "text", text: promptText }] },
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
          const quota = detectCliProviderQuotaLimit("agy", "", `${msg}\n${this.stderrTail}`, null);
          if (quota.limited) {
            throw new CliProviderQuotaError("agy", `${quota.message ?? "Agy quota limit"}: ${msg}`);
          }
          throw err;
        } finally {
          if (watchdogTimer) clearInterval(watchdogTimer);
          if (abortHandler && options.signal) options.signal.removeEventListener("abort", abortHandler);
          this.updateHandlers.delete(sid);
          this.activityTouchers.delete(sid);
        }

        const resRec = asRecord(resultRaw);
        const stopReason = asString(resRec?.stopReason) ?? "end_turn";
        const usage = normalizeUsage(resRec?.usage);
        const text = collected.join("");

        if (stopReason === "cancelled") {
          throw createAbortError("agy ACP turn was cancelled by agent");
        }

        if (sentSystemPrompt) refreshed.systemPromptSent = true;
        if (replayedContext) refreshed.needsContextReplay = false;

        if (!options.ephemeral) {
          refreshed.history.push(
            { role: "user", content: input },
            { role: "assistant", content: text },
          );
        } else {
          this.sessions.delete(key);
          this.sessionIdToKey.delete(sid);
        }

        return {
          text,
          raw: text,
          elapsed: Date.now() - start,
          ...(usage ? { usage } : {}),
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

const sharedDaemon = new SharedAgyDaemon();

export function prewarmSharedAgyDaemon(config: SharedAgyTurnConfig = {}) {
  return sharedDaemon.prewarmDaemon(config);
}

export function prewarmSharedAgySession(key: string, config: SharedAgyTurnConfig = {}) {
  return sharedDaemon.prewarmSession(key, config);
}

export function hasSharedAgySessionHistory(key: string): boolean {
  return sharedDaemon.hasSessionHistory(key);
}

export function adoptSharedAgySession(fromKey: string, toKey: string): boolean {
  return sharedDaemon.adoptSession(fromKey, toKey);
}

export function promptSharedAgySession(
  key: string,
  input: string,
  config: SharedAgyTurnConfig,
  options: AgyAcpPromptOptions = {},
): Promise<AgyAcpTurnResult> {
  return sharedDaemon.promptSession(key, input, config, options);
}

export function runOneShotSharedAgyPrompt(
  input: string,
  config: SharedAgyTurnConfig,
  options: AgyAcpPromptOptions = {},
): Promise<AgyAcpTurnResult> {
  const ephemeralKey = `oneshot:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 8)}`;
  return sharedDaemon.promptSession(ephemeralKey, input, config, { ...options, ephemeral: true });
}

export function closeSharedAgySession(key?: string): Promise<void> {
  if (key === undefined) return sharedDaemon.closeAll();
  sharedDaemon.closeSession(key);
  return Promise.resolve();
}

export function isSharedAgyDaemonWarm(): boolean {
  return sharedDaemon.isDaemonWarm();
}
