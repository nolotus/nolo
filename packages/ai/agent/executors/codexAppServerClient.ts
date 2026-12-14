/**
 * OpenAI-License & Auth-Compliant Codex `codex app-server` Bidirectional JSON-RPC 2.0 Native Client.
 *
 * Legal & Compliance Invariants:
 * 1. Nolo MUST ONLY invoke the end-user's unmodified local `codex` binary (`codex app-server`)
 *    over `stdio` newline-delimited JSON-RPC.
 * 2. Nolo MUST NEVER read, parse, extract, harvest, or modify `~/.codex/auth.json` or any OAuth
 *    tokens. The unmodified `codex` subprocess handles its own authentication directly.
 */

import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { basename, isAbsolute, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { AgentRuntimeCompleteOptions } from "../../../agent-runtime/hostAdapter";
import type { LocalAgentToolEvent } from "../../../agent-runtime/localLoopContract";
import type { RawUsage } from "../../token/types";
import {
  attachExecutionStoppedPromise,
  buildCliProcessEnv,
  CliProviderQuotaError,
  detectCliProviderQuotaLimit,
  terminateCliProcessGroupEscalating,
} from "../cliExecutor";
import {
  deletePersistedAcpSession,
  loadPersistedAcpSession,
  savePersistedAcpSession,
} from "./acpSessionStore";
import type { AgyAcpMcpServerConfig } from "./agyAcpClient";
import type { AcpImageInputLike } from "./agyAcpImages";
import { resolveAgyAcpMcpServers, type AutoNoloAcpMcpContext } from "./agyAcpMcpConfig";
import {
  isAcpToolAllowedByFence,
  resolveAcpPermissionDecision,
  resolveAcpSandboxPath,
  type AcpPermissionHandler,
  type AcpToolFencePolicy,
} from "./agyAcpPermission";
import type { AcpResourceInput } from "./agyAcpResources";
import {
  serializeBoundedToolOutput,
  type AcpPlanEntry,
  type AcpRecordedToolCall,
} from "./agyAcpToolEvents";

export const CODEX_APP_SERVER_NO_OUTPUT_TIMEOUT_MS = 180_000;
const DEFAULT_IDLE_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 60_000;
const CANCEL_GRACE_MS = 800;
const STDERR_TAIL_CHARS = 4_000;
const MAX_TIMER_DELAY_MS = 2_147_483_647;

export type CodexAppServerTimeoutKind = "no_output" | "total";

export interface CodexAppServerTimeoutDetail {
  kind: CodexAppServerTimeoutKind;
  lastEventKind: string;
  idleMs: number;
}

export class CodexAppServerTimeoutError extends Error {
  readonly kind: CodexAppServerTimeoutKind | "unspecified";
  readonly lastEventKind: string;
  readonly idleMs: number;

  constructor(detail?: CodexAppServerTimeoutDetail) {
    super(
      detail === undefined
        ? "Codex app-server turn timed out"
        : detail.kind === "no_output"
          ? `Codex app-server turn stalled (no output for ${Math.round(detail.idleMs / 1000)}s, ` +
            `lastEvent=${detail.lastEventKind})`
          : `Codex app-server turn total timeout (lastEvent=${detail.lastEventKind}, idle=${detail.idleMs}ms)`,
    );
    this.name = "CodexAppServerTimeoutError";
    this.kind = detail?.kind ?? "unspecified";
    this.lastEventKind = detail?.lastEventKind ?? "unspecified";
    this.idleMs = detail?.idleMs ?? 0;
  }
}

export type CodexNormalizedUsage = RawUsage & {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  input_tokens: number;
  output_tokens: number;
  cached_tokens: number;
};

export interface CodexAppServerConfig {
  cwd?: string;
  env?: Record<string, string | undefined>;
  /** Override executable path (or `.ts`/`.js` script path for test mock servers). */
  binPath?: string;
  binArgs?: string[];
  model?: string;
  reasoningEffort?: string;
  systemPrompt?: string;
  yolo?: boolean;
  interactiveApproval?: boolean;
  onPermissionRequest?: AcpPermissionHandler;
  toolFence?: AcpToolFencePolicy;
  resumeSessionId?: string;
  addDirs?: string[];
  mcpServers?: AgyAcpMcpServerConfig[];
  autoNoloMcp?: AutoNoloAcpMcpContext;
  idleTimeoutMs?: number;
  handshakeTimeoutMs?: number;
  /** Ephemeral one-shot run: skips reading/writing `acpSessionStore`. */
  ephemeral?: boolean;
}

export interface CodexAppServerPromptOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  noOutputTimeoutMs?: number;
  imageInputs?: readonly AcpImageInputLike[];
  resourceInputs?: readonly AcpResourceInput[];
  onChunk?: (text: string) => void;
  onThoughtChunk?: (text: string) => void;
  onToolEvent?: AgentRuntimeCompleteOptions["onToolEvent"];
  onPlanUpdate?: (entries: AcpPlanEntry[]) => void;
  onPermissionRequest?: AcpPermissionHandler;
  toolEventRound?: number;
}

export interface CodexAppServerTurnResult {
  text: string;
  raw: string;
  elapsed: number;
  usage?: CodexNormalizedUsage;
  warnings?: string[];
  acpSessionId?: string;
  threadId?: string;
  sessionLoaded?: boolean;
  reasoningText?: string;
  toolTrace?: AcpRecordedToolCall[];
  plan?: AcpPlanEntry[];
}

export type CodexUserInputItem =
  | { type: "text"; text: string; text_elements: unknown[] }
  | { type: "image"; url: string }
  | { type: "localImage"; path: string }
  | { type: "mention"; name: string; path: string };

type CodexApprovalDecision = "accept" | "acceptForSession" | "decline" | "cancel";

// ── Feature Flag & Unsupported Error Detection ────────────────────────────────

export function isCodexAppServerEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.NOLO_CODEX_APP_SERVER ?? "").trim().toLowerCase();
  return !(raw === "0" || raw === "false" || raw === "off" || raw === "no");
}

export function isUnsupportedCodexAppServerError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  if (!msg) return false;
  return (
    /(?:unrecognized|unknown|invalid)\s+(?:subcommand|command)/i.test(msg) ||
    /unexpected\s+argument[^\n]*app-server/i.test(msg) ||
    /(?:unknown|unrecognized|invalid)\s+(?:option|flag|argument)[^\n]*app-server/i.test(msg) ||
    /app-server[^\n]*(?:not\s+supported|unsupported|unrecognized|unknown|invalid)/i.test(msg)
  );
}

// ── Small Pure Helpers ────────────────────────────────────────────────────────

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function createAbortError(message = "Codex app-server execution aborted"): DOMException {
  return new DOMException(message, "AbortError");
}

function mapCodexEffort(raw: string | undefined): string | undefined {
  const normalized = raw?.trim().toLowerCase();
  if (!normalized) return undefined;
  if (normalized === "xhigh" || normalized === "max" || normalized === "ultra") return "xhigh";
  if (
    normalized === "none" ||
    normalized === "minimal" ||
    normalized === "low" ||
    normalized === "medium" ||
    normalized === "high"
  ) {
    return normalized;
  }
  return undefined;
}

function resolveCodexSpawnExecutable(config: CodexAppServerConfig): {
  command: string;
  args: string[];
} {
  const envBin = config.env?.CODEX_BIN?.trim() || process.env.CODEX_BIN?.trim();
  const rawBin = config.binPath?.trim() || envBin || "codex";
  if (/\.(ts|tsx|mts|js|mjs|cjs)$/i.test(rawBin)) {
    return {
      command: process.execPath,
      args: [...(config.binArgs ?? []), rawBin, "app-server"],
    };
  }
  return {
    command: rawBin,
    args: [...(config.binArgs ?? []), "app-server"],
  };
}

function resolveLocalPath(source: string, cwd: string, materializedPath?: string): string | null {
  if (materializedPath?.trim()) {
    const trimmed = materializedPath.trim();
    return isAbsolute(trimmed) ? trimmed : resolve(cwd, trimmed);
  }
  const trimmed = source.trim();
  if (!trimmed || /^https?:\/\//i.test(trimmed) || /^data:/i.test(trimmed)) {
    return null;
  }
  const fileMatch = /^file:\/\/(.+)$/i.exec(trimmed);
  if (fileMatch) {
    let decoded = fileMatch[1]!;
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      // Keep raw slice if malformed.
    }
    return isAbsolute(decoded) ? decoded : resolve(cwd, decoded);
  }
  return isAbsolute(trimmed) ? trimmed : resolve(cwd, trimmed);
}

function escapeXmlAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function buildCodexUserInput(
  userText: string,
  options: Pick<CodexAppServerPromptOptions, "imageInputs" | "resourceInputs">,
  cwd: string,
): CodexUserInputItem[] {
  const items: CodexUserInputItem[] = [];

  for (const img of options.imageInputs ?? []) {
    const src = img.source?.trim() ?? "";
    if (!src && !img.materializedPath?.trim()) continue;
    const localPath = resolveLocalPath(src, cwd, img.materializedPath);
    if (localPath) {
      items.push({ type: "localImage", path: localPath });
      continue;
    }
    if (/^https?:\/\//i.test(src) || /^data:/i.test(src)) {
      items.push({ type: "image", url: src });
      continue;
    }
    items.push({ type: "text", text: `[Attached image: ${src}]`, text_elements: [] });
  }

  for (const res of options.resourceInputs ?? []) {
    const src = res.source?.trim() ?? "";
    if (!src) continue;
    const explicitName = res.name?.trim();
    if (/^https?:\/\//i.test(src)) {
      const label = explicitName ? `${explicitName} (${src})` : src;
      items.push({ type: "text", text: `[Attached resource: ${label}]`, text_elements: [] });
      if (res.text !== undefined) {
        const attrName = explicitName || "resource";
        items.push({
          type: "text",
          text: `<resource uri="${escapeXmlAttr(src)}" name="${escapeXmlAttr(attrName)}">\n${res.text}\n</resource>`,
          text_elements: [],
        });
      }
      continue;
    }
    const localPath = resolveLocalPath(src, cwd);
    if (localPath) {
      items.push({
        type: "mention",
        name: explicitName || basename(localPath),
        path: localPath,
      });
      if (res.text !== undefined) {
        const attrName = explicitName || basename(localPath);
        items.push({
          type: "text",
          text: `<resource uri="${escapeXmlAttr(src)}" name="${escapeXmlAttr(attrName)}">\n${res.text}\n</resource>`,
          text_elements: [],
        });
      }
      continue;
    }
    if (res.text !== undefined) {
      const attrName = explicitName || "resource";
      items.push({
        type: "text",
        text: `<resource uri="${escapeXmlAttr(src)}" name="${escapeXmlAttr(attrName)}">\n${res.text}\n</resource>`,
        text_elements: [],
      });
    } else {
      items.push({
        type: "text",
        text: `[Attached resource: ${explicitName || src}]`,
        text_elements: [],
      });
    }
  }

  items.push({ type: "text", text: userText, text_elements: [] });
  return items;
}

export function normalizeCodexTokenUsage(tokenUsage: unknown): CodexNormalizedUsage | undefined {
  const outer = asRecord(tokenUsage);
  if (!outer) return undefined;
  const breakdown = asRecord(outer.last) ?? asRecord(outer.total);
  if (!breakdown) return undefined;

  const inputRaw =
    asFiniteNumber(breakdown.inputTokens) ?? asFiniteNumber(breakdown.input_tokens);
  const outputRaw =
    asFiniteNumber(breakdown.outputTokens) ?? asFiniteNumber(breakdown.output_tokens);
  const cachedRaw =
    asFiniteNumber(breakdown.cachedInputTokens) ?? asFiniteNumber(breakdown.cached_input_tokens);
  const totalRaw =
    asFiniteNumber(breakdown.totalTokens) ?? asFiniteNumber(breakdown.total_tokens);

  if (
    inputRaw === undefined &&
    outputRaw === undefined &&
    cachedRaw === undefined &&
    totalRaw === undefined
  ) {
    return undefined;
  }

  const inputTokens = Math.max(0, Math.floor(inputRaw ?? 0));
  const outputTokens = Math.max(0, Math.floor(outputRaw ?? 0));
  const cachedInputTokens = Math.max(0, Math.floor(cachedRaw ?? 0));
  const totalTokens = Math.max(0, Math.floor(totalRaw ?? inputTokens + outputTokens));

  return {
    prompt_tokens: inputTokens,
    completion_tokens: outputTokens,
    total_tokens: totalTokens,
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    cached_tokens: cachedInputTokens,
  };
}

function parseCodexPlanUpdate(params: Record<string, unknown>): AcpPlanEntry[] | null {
  const rawList = Array.isArray(params.plan)
    ? params.plan
    : Array.isArray(params.steps)
      ? params.steps
      : Array.isArray(params.entries)
        ? params.entries
        : null;
  if (!rawList) return null;

  const entries: AcpPlanEntry[] = [];
  for (const item of rawList) {
    const rec = asRecord(item);
    if (!rec) continue;
    const content =
      asNonEmptyString(rec.step) ??
      asNonEmptyString(rec.content) ??
      asNonEmptyString(rec.title);
    if (!content) continue;
    const rawStatus = (asNonEmptyString(rec.status) ?? "pending").toLowerCase();
    const status: AcpPlanEntry["status"] =
      rawStatus === "completed" || rawStatus === "done"
        ? "completed"
        : rawStatus === "inprogress" ||
            rawStatus === "in_progress" ||
            rawStatus === "active" ||
            rawStatus === "running"
          ? "in_progress"
          : "pending";
    const priority = asNonEmptyString(rec.priority);
    entries.push({
      content,
      status,
      ...(priority ? { priority } : {}),
    });
  }
  return entries;
}

function formatCommandValue(rawCommand: unknown): string | undefined {
  if (typeof rawCommand === "string") {
    return rawCommand.trim() || undefined;
  }
  if (Array.isArray(rawCommand)) {
    const parts = rawCommand.filter((p): p is string => typeof p === "string" && p.length > 0);
    return parts.length > 0 ? parts.join(" ") : undefined;
  }
  return undefined;
}

function extractApprovalFilePaths(params: Record<string, unknown>): string[] {
  const paths: string[] = [];
  const addPath = (val: unknown) => {
    const s = asNonEmptyString(val);
    if (s) paths.push(s);
  };

  addPath(params.grantRoot);
  addPath(params.path);
  addPath(params.filePath);
  addPath(params.file_path);

  const inspectChanges = (rawChanges: unknown) => {
    if (Array.isArray(rawChanges)) {
      for (const entry of rawChanges) {
        const rec = asRecord(entry);
        if (!rec) continue;
        addPath(rec.path ?? rec.filePath ?? rec.file_path ?? rec.newPath ?? rec.oldPath);
      }
      return;
    }
    const rec = asRecord(rawChanges);
    if (rec) {
      for (const key of Object.keys(rec)) {
        addPath(key);
      }
    }
  };

  inspectChanges(params.changes);
  inspectChanges(params.fileChanges);
  return [...new Set(paths)];
}

function isCodexToolAllowedByFence(
  candidateNames: readonly string[],
  fence: AcpToolFencePolicy | undefined,
  acpKind: string,
): { allowed: boolean; reason?: string } {
  if (!fence) return { allowed: true };
  if (fence.disallowAllTools) {
    return isAcpToolAllowedByFence(candidateNames[0] ?? "tool", fence, acpKind);
  }
  if (fence.blockedToolNames && fence.blockedToolNames.length > 0) {
    for (const name of candidateNames) {
      const verdict = isAcpToolAllowedByFence(
        name,
        { blockedToolNames: fence.blockedToolNames },
        acpKind,
      );
      if (!verdict.allowed) return verdict;
    }
  }
  if (fence.allowedToolNames && fence.allowedToolNames.length > 0) {
    let anyAllowed = false;
    let lastReason: string | undefined;
    for (const name of candidateNames) {
      const verdict = isAcpToolAllowedByFence(
        name,
        { allowedToolNames: fence.allowedToolNames },
        acpKind,
      );
      if (verdict.allowed) {
        anyAllowed = true;
        break;
      }
      lastReason = verdict.reason;
    }
    if (!anyAllowed) {
      return { allowed: false, reason: lastReason };
    }
  }
  return { allowed: true };
}

function extractFileChangeSummaryPath(changes: unknown): string | undefined {
  if (Array.isArray(changes)) {
    for (const entry of changes) {
      const rec = asRecord(entry);
      const p = asNonEmptyString(rec?.path ?? rec?.filePath ?? rec?.file_path);
      if (p) return p;
    }
    return undefined;
  }
  const rec = asRecord(changes);
  if (rec) {
    return Object.keys(rec)[0];
  }
  return undefined;
}

function buildCompactToolSummary(
  toolName: string,
  detail: string | undefined,
  status: "completed" | "failed",
): string {
  const suffix = detail ? ` (${detail.slice(0, 120)})` : "";
  return `${toolName}${suffix} [${status}]`;
}

// ── Watchdog ──────────────────────────────────────────────────────────────────

interface TurnWatchdog {
  readonly promise: Promise<never>;
  noteActivity(eventKind: string): void;
  dispose(): void;
}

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
  const fire = (kind: CodexAppServerTimeoutKind) => {
    if (settled) return;
    settled = true;
    dispose();
    rejectPromise(
      new CodexAppServerTimeoutError({
        kind,
        lastEventKind,
        idleMs: Date.now() - lastActivityAt,
      }),
    );
  };
  const armIdle = () => {
    clearIdle();
    if (options.noOutputMs <= 0) return;
    idleTimer = setTimeout(() => fire("no_output"), Math.min(options.noOutputMs, MAX_TIMER_DELAY_MS));
    (idleTimer as { unref?: () => void }).unref?.();
  };

  armIdle();
  if (options.totalMs > 0) {
    totalTimer = setTimeout(() => fire("total"), Math.min(options.totalMs, MAX_TIMER_DELAY_MS));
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

// ── Active Turn & Pending RPC State ───────────────────────────────────────────

interface PendingRpcRequest {
  method: string;
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

interface ActiveTurnContext {
  options: CodexAppServerPromptOptions;
  round: number;
  cwd: string;
  watchdog: TurnWatchdog;
  activeTurnId: string | null;
  streamedText: string[];
  finalMessageText: string;
  reasoningText: string[];
  toolStartedAt: Map<string, number>;
  toolMeta: Map<string, { toolName: string; path?: string; command?: string; query?: string }>;
  emittedToolCalls: Set<string>;
  emittedToolResults: Set<string>;
  recordedTools: Map<string, AcpRecordedToolCall>;
  compactSummaries: string[];
  latestPlan?: AcpPlanEntry[];
  usage?: CodexNormalizedUsage;
  droppedCallbacks: number;
  interrupted: boolean;
  settled: boolean;
  rawLines: string[];
  resolveTurn: (value: {
    text: string;
    rawLines: string[];
    usage?: CodexNormalizedUsage;
    reasoningText: string;
    toolTrace: AcpRecordedToolCall[];
    compactSummaries: string[];
    plan?: AcpPlanEntry[];
  }) => void;
  rejectTurn: (err: Error) => void;
}

// ── Client Class ──────────────────────────────────────────────────────────────

export class CodexAppServerClient {
  private proc: ChildProcess | null = null;
  private stdoutBuffer = "";
  private readonly stdoutDecoder = new StringDecoder("utf8");
  private stderrTail = "";
  private threadId: string | null = null;
  private state: "idle" | "starting" | "warm" | "closed" = "idle";
  private terminating = false;
  private retired = false;
  private terminatePromise: Promise<void> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private turnQueue: Promise<unknown> = Promise.resolve();
  private startupPromise: Promise<void> | null = null;
  private nextRequestId = 1;
  private readonly pendingRequests = new Map<string, PendingRpcRequest>();
  private history: Array<{ role: "user" | "assistant"; content: string }> = [];
  private toolSummaries: string[] = [];
  private readonly sessionAllowedTools = new Set<string>();
  private activeTurn: ActiveTurnContext | null = null;
  private explicitResumeConsumed = false;
  private sessionLoadedOnConnect = false;
  private lastEventKind = "none";
  private readonly warnings: string[] = [];

  constructor(
    public key: string,
    private config: CodexAppServerConfig,
  ) {}

  isWarm(): boolean {
    return this.state === "warm" && this.proc !== null && this.threadId !== null;
  }

  hasHistory(): boolean {
    return this.history.length > 0;
  }

  getThreadId(): string | null {
    return this.threadId;
  }

  getSessionId(): string | null {
    return this.threadId;
  }

  didResumeSession(): boolean {
    return this.sessionLoadedOnConnect || this.history.length > 0;
  }

  getWarnings(): string[] {
    return [...this.warnings];
  }

  updateConfig(config: CodexAppServerConfig): void {
    this.config = config;
  }

  adoptKey(newKey: string): void {
    this.key = newKey;
    if (this.threadId && !this.config.ephemeral) {
      savePersistedAcpSession(
        newKey,
        {
          acpSessionId: this.threadId,
          provider: "codex" as any,
          cwd: this.effectiveCwd(),
          newToolSummaries: this.toolSummaries,
        },
        this.storeEnv(),
      );
    }
  }

  retire(): void {
    this.retired = true;
  }

  private effectiveCwd(): string {
    return this.config.cwd || process.cwd();
  }

  private storeEnv(): Record<string, string | undefined> | undefined {
    if (this.config.ephemeral) {
      return { ...(this.config.env ?? {}), NOLO_ACP_SESSION_STORE_PATH: "off" };
    }
    const hasExplicitStore = Boolean(
      this.config.env?.NOLO_ACP_SESSION_STORE_PATH ?? process.env.NOLO_ACP_SESSION_STORE_PATH,
    );
    if (this.config.binPath && !hasExplicitStore) {
      return { ...(this.config.env ?? {}), NOLO_ACP_SESSION_STORE_PATH: "off" };
    }
    return this.config.env;
  }

  private assertNotRetired(): void {
    if (this.retired) {
      throw new Error(
        `Codex app-server session "${this.key}" was closed; refusing to start a new process.`,
      );
    }
  }

  async prewarm(): Promise<void> {
    this.assertNotRetired();
    this.clearIdleTimer();
    try {
      await this.ensureReady();
    } finally {
      if (this.proc) this.touchIdleTimer();
    }
  }

  prompt(
    userText: string,
    options: CodexAppServerPromptOptions = {},
  ): Promise<CodexAppServerTurnResult> {
    const run = () => this.runTurn(userText, options);
    const next = this.turnQueue.then(run, run);
    this.turnQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async runTurn(
    userText: string,
    options: CodexAppServerPromptOptions,
  ): Promise<CodexAppServerTurnResult> {
    this.assertNotRetired();
    if (options.signal?.aborted) {
      if (!this.proc) this.state = "closed";
      throw createAbortError("Codex app-server execution aborted before start");
    }

    this.clearIdleTimer();
    const start = Date.now();
    try {
      return await this.runTurnInner(userText, options, start);
    } finally {
      if (this.proc) this.touchIdleTimer();
    }
  }

  private async runTurnInner(
    userText: string,
    options: CodexAppServerPromptOptions,
    start: number,
  ): Promise<CodexAppServerTurnResult> {
    const warningsBefore = this.warnings.length;
    await this.ensureReady();
    if (options.signal?.aborted) {
      throw createAbortError("Codex app-server execution aborted during startup");
    }

    const threadId = this.threadId;
    if (!threadId || !this.proc || !this.proc.stdin || this.proc.stdin.destroyed) {
      throw new Error("Codex app-server thread or stdin is unavailable");
    }

    const cwd = this.effectiveCwd();
    const timeoutMs = options.timeoutMs ?? 0;
    const noOutputTimeoutMs =
      options.noOutputTimeoutMs ?? CODEX_APP_SERVER_NO_OUTPUT_TIMEOUT_MS;
    const watchdog = createTurnWatchdog({ totalMs: timeoutMs, noOutputMs: noOutputTimeoutMs });
    this.lastEventKind = "turn-start";

    let resolveTurn!: ActiveTurnContext["resolveTurn"];
    let rejectTurn!: ActiveTurnContext["rejectTurn"];
    const turnPromise = new Promise<Parameters<ActiveTurnContext["resolveTurn"]>[0]>(
      (res, rej) => {
        resolveTurn = res;
        rejectTurn = rej;
      },
    );
    turnPromise.catch(() => {});

    const ctx: ActiveTurnContext = {
      options,
      round: options.toolEventRound ?? 1,
      cwd,
      watchdog,
      activeTurnId: null,
      streamedText: [],
      finalMessageText: "",
      reasoningText: [],
      toolStartedAt: new Map(),
      toolMeta: new Map(),
      emittedToolCalls: new Set(),
      emittedToolResults: new Set(),
      recordedTools: new Map(),
      compactSummaries: [],
      droppedCallbacks: 0,
      interrupted: false,
      settled: false,
      rawLines: [],
      resolveTurn,
      rejectTurn,
    };
    this.activeTurn = ctx;

    let abortHandler: (() => void) | null = null;
    const abortPromise = new Promise<never>((_, rejectPromise) => {
      if (!options.signal) return;
      abortHandler = () => rejectPromise(createAbortError());
      options.signal.addEventListener("abort", abortHandler, { once: true });
    });

    const input = buildCodexUserInput(userText, options, cwd);
    const mappedEffort = mapCodexEffort(this.config.reasoningEffort);
    const turnApprovalPolicy =
      this.config.yolo &&
      !this.config.interactiveApproval &&
      !this.config.onPermissionRequest &&
      !options.onPermissionRequest &&
      !this.config.toolFence
        ? "never"
        : "on-request";

    const turnStartParams: Record<string, unknown> = {
      threadId,
      cwd,
      ...(mappedEffort ? { effort: mappedEffort } : {}),
      approvalPolicy: turnApprovalPolicy,
      input,
    };

    const turnStartReq = this.sendRequest("turn/start", turnStartParams, timeoutMs).then(
      (res) => {
        const rec = asRecord(res);
        const turnRec = asRecord(rec?.turn);
        const startedId = asNonEmptyString(turnRec?.id) ?? asNonEmptyString(rec?.turnId);
        if (startedId && !ctx.activeTurnId) {
          ctx.activeTurnId = startedId;
        }
      },
      (err) => {
        if (!ctx.settled) {
          ctx.settled = true;
          ctx.rejectTurn(err instanceof Error ? err : new Error(String(err)));
        }
      },
    );
    void turnStartReq;

    let outcome: Parameters<ActiveTurnContext["resolveTurn"]>[0];
    try {
      const races: Array<Promise<unknown>> = [turnPromise, watchdog.promise];
      if (options.signal) races.push(abortPromise);
      outcome = (await Promise.race(races)) as Parameters<ActiveTurnContext["resolveTurn"]>[0];
    } catch (error) {
      ctx.interrupted = true;
      watchdog.dispose();

      if (options.signal?.aborted) {
        const acked = await this.sendTurnInterruptAndWait(threadId, ctx.activeTurnId, turnPromise);
        ctx.settled = true;
        if (this.activeTurn === ctx) this.activeTurn = null;
        if (!acked) {
          throw attachExecutionStoppedPromise(
            createAbortError("Codex app-server execution aborted (interrupt not acknowledged)"),
            this.terminate("aborted"),
          );
        }
        throw createAbortError("Codex app-server execution aborted");
      }

      if (error instanceof CodexAppServerTimeoutError) {
        const acked = await this.sendTurnInterruptAndWait(threadId, ctx.activeTurnId, turnPromise);
        ctx.settled = true;
        if (this.activeTurn === ctx) this.activeTurn = null;
        if (!acked) {
          await this.terminate("timeout");
        }
        throw error;
      }

      ctx.settled = true;
      if (this.activeTurn === ctx) this.activeTurn = null;

      if (error instanceof CliProviderQuotaError) {
        throw error;
      }
      const msg = error instanceof Error ? error.message : String(error);
      const quota = detectCliProviderQuotaLimit("codex", "", `${msg}\n${this.stderrTail}`, null);
      if (quota.limited) {
        throw new CliProviderQuotaError(
          "codex",
          `${quota.message ?? "Codex reported quota/limit"}: ${msg}`,
        );
      }
      throw error;
    } finally {
      if (abortHandler && options.signal) {
        options.signal.removeEventListener("abort", abortHandler);
      }
      if (this.activeTurn === ctx) {
        this.activeTurn = null;
      }
      watchdog.dispose();
    }

    if (options.signal?.aborted) {
      throw createAbortError("Codex app-server execution aborted");
    }

    if (ctx.droppedCallbacks > 0) {
      this.warnings.push(
        `Codex app-server dropped ${ctx.droppedCallbacks} stream callback(s): handler threw`,
      );
    }

    if (outcome.compactSummaries.length > 0) {
      this.toolSummaries = [...this.toolSummaries, ...outcome.compactSummaries].slice(-40);
    }

    this.history.push(
      { role: "user", content: userText },
      { role: "assistant", content: outcome.text },
    );

    if (!this.config.ephemeral) {
      savePersistedAcpSession(
        this.key,
        {
          acpSessionId: threadId,
          provider: "codex" as any,
          cwd,
          newToolSummaries: outcome.compactSummaries,
        },
        this.storeEnv(),
      );
    }

    const sessionLoaded = this.sessionLoadedOnConnect;
    this.sessionLoadedOnConnect = false;
    const turnWarnings = this.warnings.slice(warningsBefore);

    return {
      text: outcome.text,
      raw: outcome.rawLines.join("\n"),
      elapsed: Date.now() - start,
      ...(outcome.usage ? { usage: outcome.usage } : {}),
      ...(turnWarnings.length > 0 ? { warnings: turnWarnings } : {}),
      acpSessionId: threadId,
      threadId,
      ...(sessionLoaded ? { sessionLoaded: true } : {}),
      ...(outcome.reasoningText ? { reasoningText: outcome.reasoningText } : {}),
      ...(outcome.toolTrace.length > 0 ? { toolTrace: outcome.toolTrace } : {}),
      ...(outcome.plan && outcome.plan.length > 0 ? { plan: outcome.plan } : {}),
    };
  }

  private async ensureReady(): Promise<void> {
    this.assertNotRetired();
    if (this.terminatePromise) {
      await this.terminatePromise;
    }
    if (
      this.state === "warm" &&
      this.proc &&
      !this.proc.killed &&
      this.proc.exitCode === null &&
      this.threadId
    ) {
      return;
    }
    if (this.startupPromise) {
      return this.startupPromise;
    }
    const run = this.startAndInitialize().finally(() => {
      if (this.startupPromise === run) {
        this.startupPromise = null;
      }
    });
    this.startupPromise = run;
    return run;
  }

  private buildThreadMcpConfig(): Record<string, unknown> | undefined {
    if (this.config.toolFence?.disallowAllTools === true) {
      return undefined;
    }
    const servers = resolveAgyAcpMcpServers(
      this.config.mcpServers,
      this.config.env,
      this.config.autoNoloMcp,
    );
    if (servers.length === 0) {
      return undefined;
    }

    const mcpServers = Object.fromEntries(
      servers.map((server) => {
        if ("url" in server) {
          const headers =
            server.headers && server.headers.length > 0
              ? Object.fromEntries(server.headers.map((h) => [h.name, h.value]))
              : undefined;
          return [
            server.name,
            {
              url: server.url,
              ...(headers ? { http_headers: headers } : {}),
            },
          ];
        }
        const env =
          server.env && server.env.length > 0
            ? Object.fromEntries(server.env.map((e) => [e.name, e.value]))
            : undefined;
        return [
          server.name,
          {
            command: server.command,
            ...(server.args !== undefined ? { args: server.args } : {}),
            ...(env ? { env } : {}),
          },
        ];
      }),
    );

    return { mcp_servers: mcpServers };
  }

  private resolveResumeThreadId(cwd: string): string | null {
    if (this.threadId) {
      return this.threadId;
    }
    if (!this.explicitResumeConsumed && this.config.resumeSessionId?.trim()) {
      return this.config.resumeSessionId.trim();
    }
    if (this.config.ephemeral) {
      return null;
    }
    const entry = loadPersistedAcpSession(this.key, this.storeEnv());
    if (
      entry &&
      entry.provider === "codex" &&
      entry.acpSessionId &&
      resolve(entry.cwd) === resolve(cwd)
    ) {
      if (entry.toolSummaryHistory && this.toolSummaries.length === 0) {
        this.toolSummaries = [...entry.toolSummaryHistory];
      }
      return entry.acpSessionId;
    }
    return null;
  }

  private async startAndInitialize(): Promise<void> {
    this.assertNotRetired();
    if (this.proc) {
      await this.terminate("restart");
    }

    const cwd = this.effectiveCwd();
    const handshakeTimeoutMs = this.config.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
    const { command, args } = resolveCodexSpawnExecutable(this.config);

    this.state = "starting";
    this.stderrTail = "";
    this.stdoutBuffer = "";
    this.sessionLoadedOnConnect = false;

    let proc: ChildProcess;
    try {
      proc = spawn(command, args, {
        cwd,
        env: buildCliProcessEnv(this.config.env),
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
    } catch (error) {
      this.state = "closed";
      throw error;
    }

    this.proc = proc;

    const stderrDecoder = new StringDecoder("utf8");
    let settledExit = false;
    const handleExit = (code: number | null, signal: NodeJS.Signals | null) => {
      if (settledExit) return;
      settledExit = true;
      this.handleProcessGone(code, signal);
    };

    proc.on("exit", handleExit);
    proc.on("error", (error) => {
      this.stderrTail = (this.stderrTail + `\n${error.message}`).slice(-STDERR_TAIL_CHARS);
      handleExit(null, null);
    });
    proc.stdout?.on("data", (chunk: Buffer) => this.feedStdout(chunk));
    proc.stderr?.on("data", (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + stderrDecoder.write(chunk)).slice(-STDERR_TAIL_CHARS);
    });

    try {
      // Step 1: initialize + initialized
      await this.sendRequest(
        "initialize",
        {
          clientInfo: { name: "nolo", version: "1.0.0" },
          capabilities: {},
        },
        handshakeTimeoutMs,
      );
      this.sendNotification("initialized", {});

      // Step 2: optional skills/extraRoots/set
      const addDirs = (this.config.addDirs ?? [])
        .map((d) => d?.trim())
        .filter((d): d is string => Boolean(d));
      if (addDirs.length > 0) {
        try {
          await this.sendRequest(
            "skills/extraRoots/set",
            { extraRoots: addDirs },
            handshakeTimeoutMs,
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.warnings.push(`Codex skills/extraRoots/set skipped: ${msg}`);
        }
      }

      // Step 3 & 4: thread/resume or thread/start
      const threadConfig = this.buildThreadMcpConfig();
      const systemPrompt = this.config.systemPrompt?.trim();
      const model = this.config.model?.trim();
      const approvalPolicy =
        this.config.yolo &&
        !this.config.interactiveApproval &&
        !this.config.onPermissionRequest &&
        !this.config.toolFence
          ? "never"
          : "on-request";

      const resumeId = this.resolveResumeThreadId(cwd);
      let resolvedThreadId: string | undefined;

      if (resumeId) {
        try {
          const resumeRes = asRecord(
            await this.sendRequest(
              "thread/resume",
              {
                threadId: resumeId,
                cwd,
                ...(systemPrompt ? { developerInstructions: systemPrompt } : {}),
                approvalPolicy,
                ...(threadConfig ? { config: threadConfig } : {}),
                excludeTurns: true,
              },
              handshakeTimeoutMs,
            ),
          );
          const threadRec = asRecord(resumeRes?.thread);
          resolvedThreadId =
            asNonEmptyString(threadRec?.id) ??
            asNonEmptyString(resumeRes?.threadId) ??
            resumeId;
          this.sessionLoadedOnConnect = true;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          deletePersistedAcpSession(this.key, this.storeEnv());
          this.threadId = null;
          this.explicitResumeConsumed = true;
          this.sessionLoadedOnConnect = false;
          this.warnings.push(
            `Codex thread/resume failed (${msg}); deleted persisted thread and started fresh.`,
          );
        }
      }

      if (!resolvedThreadId) {
        const startRes = asRecord(
          await this.sendRequest(
            "thread/start",
            {
              cwd,
              ...(model ? { model } : {}),
              ...(systemPrompt ? { developerInstructions: systemPrompt } : {}),
              approvalPolicy,
              ...(threadConfig ? { config: threadConfig } : {}),
            },
            handshakeTimeoutMs,
          ),
        );
        const threadRec = asRecord(startRes?.thread);
        resolvedThreadId =
          asNonEmptyString(threadRec?.id) ?? asNonEmptyString(startRes?.threadId);
        if (!resolvedThreadId) {
          throw new Error("Codex app-server thread/start did not return a thread id");
        }
      }

      this.threadId = resolvedThreadId;
      this.state = "warm";

      if (!this.config.ephemeral) {
        savePersistedAcpSession(
          this.key,
          {
            acpSessionId: resolvedThreadId,
            provider: "codex" as any,
            cwd,
          },
          this.storeEnv(),
        );
      }
    } catch (error) {
      await this.terminate("startup-failed").catch(() => {});
      throw error;
    }
  }

  private writeStdinFrame(frame: Record<string, unknown>): void {
    const proc = this.proc;
    if (!proc || !proc.stdin || proc.stdin.destroyed) return;
    try {
      proc.stdin.write(`${JSON.stringify(frame)}\n`);
    } catch {
      // Closed pipe will be reported by process exit.
    }
  }

  private sendNotification(method: string, params: Record<string, unknown>): void {
    this.writeStdinFrame({ method, params });
  }

  private sendRequest(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = 0,
  ): Promise<unknown> {
    const proc = this.proc;
    if (!proc || !proc.stdin || proc.stdin.destroyed) {
      return Promise.reject(new Error(`Codex app-server stdin unavailable for ${method}`));
    }
    const id = this.nextRequestId++;
    const key = String(id);
    return new Promise((resolvePromise, rejectPromise) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          this.pendingRequests.delete(key);
          rejectPromise(new Error(`Codex app-server RPC "${method}" timed out after ${timeoutMs}ms`));
        }, Math.min(timeoutMs, MAX_TIMER_DELAY_MS));
        (timer as { unref?: () => void }).unref?.();
      }
      this.pendingRequests.set(key, {
        method,
        resolve: resolvePromise,
        reject: rejectPromise,
        timer,
      });
      this.writeStdinFrame({ id, method, params });
    });
  }

  private feedStdout(chunk: Buffer): void {
    this.stdoutBuffer += this.stdoutDecoder.write(chunk);
    while (true) {
      const idx = this.stdoutBuffer.indexOf("\n");
      if (idx < 0) return;
      const line = this.stdoutBuffer.slice(0, idx).replace(/\r$/, "").trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(idx + 1);
      if (line) this.handleStdoutLine(line);
    }
  }

  private handleStdoutLine(line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    const frame = asRecord(parsed);
    if (!frame) return;

    const ctx = this.activeTurn;
    if (ctx) {
      ctx.rawLines.push(line);
    }

    const hasId = frame.id !== undefined && frame.id !== null;
    const method = asString(frame.method);

    // 1. JSON-RPC Response (accepts with or without `"jsonrpc": "2.0"`)
    if (hasId && !method) {
      const key = String(frame.id);
      const pending = this.pendingRequests.get(key);
      if (!pending) return;
      this.pendingRequests.delete(key);
      if (pending.timer) clearTimeout(pending.timer);
      const errRec = asRecord(frame.error);
      if (errRec || frame.error !== undefined) {
        const message =
          asNonEmptyString(errRec?.message) ??
          asNonEmptyString(frame.error) ??
          `Codex RPC error on ${pending.method}`;
        pending.reject(new Error(message));
      } else {
        pending.resolve(frame.result);
      }
      return;
    }

    if (!method) return;
    this.noteActivity(method);

    const params = asRecord(frame.params) ?? {};

    // 2. Server-to-Client Request (has both `id` and `method`)
    if (hasId) {
      void this.handleServerRequest(frame.id as string | number, method, params);
      return;
    }

    // 3. Server Notification
    this.handleNotification(method, params, ctx);
  }

  private noteActivity(eventKind: string): void {
    this.lastEventKind = eventKind;
    this.activeTurn?.watchdog.noteActivity(eventKind);
  }

  private handleNotification(
    method: string,
    params: Record<string, unknown>,
    ctx: ActiveTurnContext | null,
  ): void {
    if (!ctx || ctx.settled || ctx.interrupted) return;

    if (method === "turn/started") {
      const turnRec = asRecord(params.turn);
      const tid = asNonEmptyString(turnRec?.id) ?? asNonEmptyString(params.turnId);
      if (tid) ctx.activeTurnId = tid;
      return;
    }

    if (method === "item/agentMessage/delta") {
      const delta = asString(params.delta);
      if (delta && delta.length > 0) {
        ctx.streamedText.push(delta);
        this.noteActivity("item/agentMessage/delta");
        try {
          ctx.options.onChunk?.(delta);
        } catch {
          ctx.droppedCallbacks += 1;
        }
      }
      return;
    }

    if (
      method === "item/reasoning/textDelta" ||
      method === "item/reasoning/summaryTextDelta"
    ) {
      const delta = asString(params.delta);
      if (delta && delta.length > 0) {
        ctx.reasoningText.push(delta);
        this.noteActivity(method);
        try {
          ctx.options.onThoughtChunk?.(delta);
        } catch {
          ctx.droppedCallbacks += 1;
        }
      }
      return;
    }

    if (method === "turn/plan/updated") {
      const plan = parseCodexPlanUpdate(params);
      if (plan) {
        ctx.latestPlan = plan;
        try {
          ctx.options.onPlanUpdate?.(plan);
        } catch {
          ctx.droppedCallbacks += 1;
        }
      }
      return;
    }

    if (method === "item/started") {
      const item = asRecord(params.item);
      if (item) this.handleItemStarted(item, ctx);
      return;
    }

    if (method === "item/completed") {
      const item = asRecord(params.item);
      if (item) this.handleItemCompleted(item, ctx);
      return;
    }

    if (method === "thread/tokenUsage/updated") {
      const normalized = normalizeCodexTokenUsage(params.tokenUsage);
      if (normalized) {
        ctx.usage = normalized;
      }
      return;
    }

    if (method === "turn/completed") {
      this.handleTurnCompleted(params, ctx);
    }
  }

  private handleItemStarted(item: Record<string, unknown>, ctx: ActiveTurnContext): void {
    const itemType = asString(item.type);
    const toolCallId = asNonEmptyString(item.id) ?? `codex-tool-${ctx.emittedToolCalls.size + 1}`;

    let toolName: string | undefined;
    let rawInput: Record<string, unknown> | undefined;
    let path: string | undefined;
    let command: string | undefined;
    let query: string | undefined;

    if (itemType === "commandExecution") {
      toolName = "exec_command";
      command = formatCommandValue(item.command);
      const itemCwd = asNonEmptyString(item.cwd);
      rawInput = {
        ...(command !== undefined ? { command } : {}),
        ...(itemCwd !== undefined ? { cwd: itemCwd } : {}),
      };
    } else if (itemType === "fileChange") {
      toolName = "apply_patch";
      path = extractFileChangeSummaryPath(item.changes);
      rawInput = item.changes !== undefined ? { changes: item.changes } : {};
    } else if (itemType === "mcpToolCall") {
      const server = asNonEmptyString(item.server) ?? "mcp";
      const tool = asNonEmptyString(item.tool) ?? "call";
      toolName = `${server}__${tool}`;
      const argsRec = asRecord(item.arguments);
      rawInput = argsRec ?? (item.arguments !== undefined ? { arguments: item.arguments } : undefined);
    } else if (itemType === "webSearch") {
      toolName = "web_search";
      query = asNonEmptyString(item.query);
      rawInput = query ? { query } : undefined;
    } else {
      return;
    }

    if (!ctx.toolStartedAt.has(toolCallId)) {
      ctx.toolStartedAt.set(toolCallId, Date.now());
    }
    ctx.toolMeta.set(toolCallId, {
      toolName,
      ...(path ? { path } : {}),
      ...(command ? { command } : {}),
      ...(query ? { query } : {}),
    });

    if (ctx.emittedToolCalls.has(toolCallId)) return;
    ctx.emittedToolCalls.add(toolCallId);

    ctx.recordedTools.set(toolCallId, {
      toolCallId,
      toolName,
      title: toolName,
      status: "in_progress",
      ...(path ? { path } : {}),
      ...(command ? { command } : {}),
      ...(query ? { query } : {}),
    });

    const detail = command ?? path ?? query;
    const event: LocalAgentToolEvent & { rawInput?: Record<string, unknown> } = {
      type: "tool-call",
      round: ctx.round,
      toolCallId,
      toolName,
      summary: detail ? `Tool call: ${toolName} (${detail.slice(0, 120)})` : `Tool call: ${toolName}`,
      metadata: {
        source: "cli-external",
        cliProvider: "codex",
        ...(path ? { path } : {}),
        ...(command ? { command } : {}),
        ...(query ? { query } : {}),
      },
      ...(rawInput ? { rawInput } : {}),
    };
    try {
      ctx.options.onToolEvent?.(event);
    } catch {
      ctx.droppedCallbacks += 1;
    }
  }

  private handleItemCompleted(item: Record<string, unknown>, ctx: ActiveTurnContext): void {
    const itemType = asString(item.type);

    if (itemType === "agentMessage") {
      if (ctx.streamedText.length === 0 && typeof item.text === "string") {
        ctx.finalMessageText = item.text;
      }
      return;
    }

    if (
      itemType !== "commandExecution" &&
      itemType !== "fileChange" &&
      itemType !== "mcpToolCall" &&
      itemType !== "webSearch"
    ) {
      return;
    }

    const toolCallId =
      asNonEmptyString(item.id) ?? `codex-tool-result-${ctx.emittedToolResults.size + 1}`;
    if (ctx.emittedToolResults.has(toolCallId)) return;
    ctx.emittedToolResults.add(toolCallId);

    const prior = ctx.toolMeta.get(toolCallId);
    let toolName = prior?.toolName;
    if (!toolName) {
      if (itemType === "commandExecution") toolName = "exec_command";
      else if (itemType === "fileChange") toolName = "apply_patch";
      else if (itemType === "mcpToolCall") {
        toolName = `${asNonEmptyString(item.server) ?? "mcp"}__${asNonEmptyString(item.tool) ?? "call"}`;
      } else {
        toolName = "web_search";
      }
    }

    const path = prior?.path ?? (itemType === "fileChange" ? extractFileChangeSummaryPath(item.changes) : undefined);
    const command = prior?.command ?? (itemType === "commandExecution" ? formatCommandValue(item.command) : undefined);
    const query = prior?.query ?? (itemType === "webSearch" ? asNonEmptyString(item.query) : undefined);

    const exitCode = asFiniteNumber(item.exitCode);
    const statusStr = asNonEmptyString(item.status)?.toLowerCase();
    const hasErrorField = item.error !== undefined && item.error !== null;
    const isError =
      (exitCode !== undefined && exitCode !== 0) ||
      statusStr === "failed" ||
      statusStr === "declined" ||
      statusStr === "error" ||
      hasErrorField;

    const startedAt = ctx.toolStartedAt.get(toolCallId);
    const elapsedMs = startedAt !== undefined ? Math.max(0, Date.now() - startedAt) : undefined;
    const rawOutput = serializeBoundedToolOutput(
      item.aggregatedOutput ?? item.result ?? item.error ?? item.changes,
    );
    const errRec = asRecord(item.error);
    const errMessage =
      asNonEmptyString(errRec?.message) ??
      asNonEmptyString(item.error) ??
      (isError ? rawOutput ?? `Tool failed: ${toolName}` : undefined);

    const recorded = ctx.recordedTools.get(toolCallId);
    if (recorded) {
      recorded.status = isError ? "failed" : "completed";
      if (elapsedMs !== undefined) recorded.elapsedMs = elapsedMs;
      if (isError && errMessage) recorded.errorMessage = errMessage;
    } else {
      ctx.recordedTools.set(toolCallId, {
        toolCallId,
        toolName,
        title: toolName,
        status: isError ? "failed" : "completed",
        ...(elapsedMs !== undefined ? { elapsedMs } : {}),
        ...(path ? { path } : {}),
        ...(command ? { command } : {}),
        ...(query ? { query } : {}),
        ...(isError && errMessage ? { errorMessage: errMessage } : {}),
      });
    }

    const detail = command ?? path ?? query;
    ctx.compactSummaries.push(
      buildCompactToolSummary(toolName, detail, isError ? "failed" : "completed"),
    );

    const event: LocalAgentToolEvent & { rawOutput?: string } = {
      type: isError ? "tool-error" : "tool-result",
      round: ctx.round,
      toolCallId,
      toolName,
      ...(elapsedMs !== undefined ? { elapsedMs } : {}),
      summary: detail
        ? `${isError ? "Tool error" : "Tool completed"}: ${toolName} (${detail.slice(0, 120)})`
        : `${isError ? "Tool error" : "Tool completed"}: ${toolName}`,
      ...(isError ? { message: errMessage ?? `Tool failed: ${toolName}` } : {}),
      metadata: {
        source: "cli-external",
        cliProvider: "codex",
        ...(path ? { path } : {}),
        ...(command ? { command } : {}),
        ...(query ? { query } : {}),
      },
      ...(rawOutput !== undefined ? { rawOutput } : {}),
    };
    try {
      ctx.options.onToolEvent?.(event);
    } catch {
      ctx.droppedCallbacks += 1;
    }
  }

  private handleTurnCompleted(params: Record<string, unknown>, ctx: ActiveTurnContext): void {
    if (ctx.settled) return;
    ctx.settled = true;

    const turnRec = asRecord(params.turn);
    const status = asNonEmptyString(turnRec?.status)?.toLowerCase();

    if (ctx.interrupted || status === "interrupted") {
      ctx.rejectTurn(createAbortError());
      return;
    }

    const turnError = turnRec?.error;
    if (status === "failed" || (turnError !== undefined && turnError !== null)) {
      const errRec = asRecord(turnError);
      const errMessage =
        asNonEmptyString(errRec?.message) ??
        asNonEmptyString(turnError) ??
        "Codex turn failed";
      const quota = detectCliProviderQuotaLimit(
        "codex",
        errMessage,
        `${errMessage}\n${this.stderrTail}`,
        1,
      );
      if (quota.limited) {
        ctx.rejectTurn(
          new CliProviderQuotaError(
            "codex",
            `${quota.message ?? "Codex reported quota/limit"}: ${errMessage}`,
          ),
        );
        return;
      }
      ctx.rejectTurn(new Error(errMessage));
      return;
    }

    const streamed = ctx.streamedText.join("");
    if (streamed.length === 0 && ctx.finalMessageText.length > 0) {
      try {
        ctx.options.onChunk?.(ctx.finalMessageText);
      } catch {
        ctx.droppedCallbacks += 1;
      }
    }

    const text = streamed.length > 0 ? streamed : ctx.finalMessageText;
    ctx.resolveTurn({
      text,
      rawLines: ctx.rawLines,
      ...(ctx.usage ? { usage: ctx.usage } : {}),
      reasoningText: ctx.reasoningText.join(""),
      toolTrace: [...ctx.recordedTools.values()],
      compactSummaries: ctx.compactSummaries,
      ...(ctx.latestPlan ? { plan: ctx.latestPlan } : {}),
    });
  }

  private async handleServerRequest(
    requestId: string | number,
    method: string,
    params: Record<string, unknown>,
  ): Promise<void> {
    try {
      if (
        method === "item/commandExecution/requestApproval" ||
        method === "execCommandApproval"
      ) {
        const decision = await this.evaluateCommandApproval(requestId, params);
        this.writeStdinFrame({ id: requestId, result: { decision } });
        return;
      }

      if (
        method === "item/fileChange/requestApproval" ||
        method === "applyPatchApproval"
      ) {
        const decision = await this.evaluateFileChangeApproval(requestId, params);
        this.writeStdinFrame({ id: requestId, result: { decision } });
        return;
      }

      this.writeStdinFrame({
        id: requestId,
        error: {
          code: -32601,
          message: `Unsupported Codex server request method: ${method}`,
        },
      });
    } catch (error) {
      this.writeStdinFrame({
        id: requestId,
        error: {
          code: -32603,
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }

  private mapPermissionOutcomeToCodexDecision(outcomeRaw: unknown): CodexApprovalDecision {
    const outcome = asRecord(outcomeRaw);
    const inner = asRecord(outcome?.outcome);
    if (inner?.outcome === "cancelled") {
      return "cancel";
    }
    const selectedId =
      inner?.outcome === "selected" ? asString(inner.optionId) : undefined;
    if (selectedId === "allow_always") return "acceptForSession";
    if (selectedId === "allow_once") return "accept";
    return "decline";
  }

  private async evaluateCommandApproval(
    requestId: string | number,
    params: Record<string, unknown>,
  ): Promise<CodexApprovalDecision> {
    const fenceVerdict = isCodexToolAllowedByFence(
      ["exec_command", "bash"],
      this.config.toolFence,
      "execute",
    );
    if (!fenceVerdict.allowed) {
      return "decline";
    }

    const command = formatCommandValue(params.command);
    const itemCwd = asNonEmptyString(params.cwd) ?? this.effectiveCwd();
    const itemId =
      asNonEmptyString(params.itemId) ??
      asNonEmptyString(params.callId) ??
      String(requestId);
    const handler =
      this.activeTurn?.options.onPermissionRequest ?? this.config.onPermissionRequest;

    const outcome = await resolveAcpPermissionDecision({
      params: {
        sessionId: this.threadId || this.key,
        toolCall: {
          toolCallId: itemId,
          title: command ? `exec_command: ${command}` : "exec_command",
          kind: "execute",
          rawInput: {
            ...(command ? { command } : {}),
            cwd: itemCwd,
          },
        },
        options: [
          { optionId: "allow_once", kind: "allow_once", name: "Allow once" },
          { optionId: "allow_always", kind: "allow_always", name: "Always allow" },
          { optionId: "reject_once", kind: "reject_once", name: "Reject" },
        ],
      },
      yolo: this.config.yolo,
      interactiveApproval: this.config.interactiveApproval,
      fence: this.config.toolFence,
      sessionApprovedTools: this.sessionAllowedTools,
      onPermissionRequest: handler,
      touchWatchdog: () => this.noteActivity("permission-wait"),
    });

    return this.mapPermissionOutcomeToCodexDecision(outcome);
  }

  private async evaluateFileChangeApproval(
    requestId: string | number,
    params: Record<string, unknown>,
  ): Promise<CodexApprovalDecision> {
    const cwd = this.effectiveCwd();
    const targetPaths = extractApprovalFilePaths(params);

    // 1. Sandbox path check FIRST (applies even when yolo=true; fail-closed on escape or symlink).
    for (const target of targetPaths) {
      try {
        resolveAcpSandboxPath(target, cwd, this.config.addDirs, true);
      } catch {
        return "decline";
      }
    }

    // 2. toolFence check (`write_file` / `apply_patch`).
    const fenceVerdict = isCodexToolAllowedByFence(
      ["write_file", "apply_patch"],
      this.config.toolFence,
      "edit",
    );
    if (!fenceVerdict.allowed) {
      return "decline";
    }

    const firstPath = targetPaths[0];
    const itemId =
      asNonEmptyString(params.itemId) ??
      asNonEmptyString(params.callId) ??
      String(requestId);
    const handler =
      this.activeTurn?.options.onPermissionRequest ?? this.config.onPermissionRequest;

    const outcome = await resolveAcpPermissionDecision({
      params: {
        sessionId: this.threadId || this.key,
        toolCall: {
          toolCallId: itemId,
          title: firstPath ? `apply_patch: ${firstPath}` : "apply_patch",
          kind: "edit",
          rawInput: {
            ...(firstPath ? { path: firstPath } : {}),
            ...(params.changes !== undefined ? { changes: params.changes } : {}),
          },
        },
        options: [
          { optionId: "allow_once", kind: "allow_once", name: "Allow once" },
          { optionId: "allow_always", kind: "allow_always", name: "Always allow" },
          { optionId: "reject_once", kind: "reject_once", name: "Reject" },
        ],
      },
      yolo: this.config.yolo,
      interactiveApproval: this.config.interactiveApproval,
      fence: this.config.toolFence,
      sessionApprovedTools: this.sessionAllowedTools,
      onPermissionRequest: handler,
      touchWatchdog: () => this.noteActivity("permission-wait"),
    });

    return this.mapPermissionOutcomeToCodexDecision(outcome);
  }

  private async sendTurnInterruptAndWait(
    threadId: string,
    turnId: string | null,
    turnPromise: Promise<unknown>,
  ): Promise<boolean> {
    this.sendRequest(
      "turn/interrupt",
      {
        threadId,
        ...(turnId ? { turnId } : { turnId: "" }),
      },
      CANCEL_GRACE_MS,
    ).catch(() => {});

    return Promise.race([
      turnPromise.then(
        () => true,
        () => true,
      ),
      new Promise<boolean>((resolvePromise) => {
        const timer = setTimeout(() => resolvePromise(false), CANCEL_GRACE_MS);
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
  }

  private rejectAllPendingRequests(reason: string): void {
    for (const [key, pending] of this.pendingRequests.entries()) {
      this.pendingRequests.delete(key);
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(new Error(reason));
    }
  }

  private handleProcessGone(code: number | null, signal: NodeJS.Signals | null): void {
    const trailing = this.stdoutDecoder.end();
    if (trailing) {
      this.stdoutBuffer += trailing;
    }
    const leftover = this.stdoutBuffer.replace(/\r$/, "").trim();
    if (leftover) {
      this.stdoutBuffer = "";
      this.handleStdoutLine(leftover);
    }

    const ctx = this.activeTurn;
    this.proc = null;
    this.state = "closed";
    this.clearIdleTimer();

    const stderrText = this.stderrTail.trim();
    const exitDetail =
      `Codex app-server process exited (code: ${code ?? "null"}, signal: ${signal ?? "none"}, lastEvent=${this.lastEventKind})` +
      (stderrText ? `\nstderr: ${stderrText}` : "");

    this.rejectAllPendingRequests(exitDetail);

    if (ctx && !ctx.settled) {
      ctx.settled = true;
      this.activeTurn = null;
      const quota = detectCliProviderQuotaLimit("codex", "", stderrText, code);
      if (quota.limited) {
        ctx.rejectTurn(
          new CliProviderQuotaError("codex", quota.message ?? "Codex CLI reported quota/limit"),
        );
        return;
      }
      ctx.rejectTurn(new Error(exitDetail));
    }
  }

  private touchIdleTimer(): void {
    this.clearIdleTimer();
    const idleMs = this.config.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    if (idleMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      void this.terminate("idle");
    }, Math.min(idleMs, MAX_TIMER_DELAY_MS));
    (this.idleTimer as { unref?: () => void }).unref?.();
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  async close(reason = "closed"): Promise<void> {
    this.retire();
    await this.terminate(reason);
  }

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
    const proc = this.proc;
    this.proc = null;
    this.state = "closed";
    this.stdoutBuffer = "";

    this.rejectAllPendingRequests(`Codex app-server session closed (${reason})`);

    const ctx = this.activeTurn;
    if (ctx && !ctx.settled) {
      ctx.settled = true;
      this.activeTurn = null;
      ctx.rejectTurn(new Error(`Codex app-server session closed (${reason})`));
    }

    if (proc) {
      proc.removeAllListeners("exit");
      proc.removeAllListeners("error");
      proc.stdout?.removeAllListeners("data");
      proc.stderr?.removeAllListeners("data");
      proc.on("error", () => {});
      try {
        if (proc.stdin && !proc.stdin.destroyed) {
          proc.stdin.end();
        }
      } catch {
        // Best-effort close.
      }
      const stopped = terminateCliProcessGroupEscalating(proc).catch(() => undefined);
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

// ── Session Pool Registry & One-Shot Helpers ──────────────────────────────────

const codexAppServerSessions = new Map<string, CodexAppServerClient>();

export function getCodexAppServerSession(
  sessionKey: string,
  config: CodexAppServerConfig,
): CodexAppServerClient {
  const existing = codexAppServerSessions.get(sessionKey);
  if (existing) {
    existing.updateConfig(config);
    return existing;
  }
  const created = new CodexAppServerClient(sessionKey, config);
  codexAppServerSessions.set(sessionKey, created);
  return created;
}

export async function tryResumeCodexAppServerSession(
  sessionKey: string,
  config: CodexAppServerConfig,
): Promise<boolean> {
  if (!isCodexAppServerEnabled(config.env)) return false;
  const existing = codexAppServerSessions.get(sessionKey);
  if (existing?.hasHistory()) return true;

  const cwd = config.cwd || process.cwd();
  const explicit = config.resumeSessionId?.trim();
  const hasExplicitStore = Boolean(
    config.env?.NOLO_ACP_SESSION_STORE_PATH ?? process.env.NOLO_ACP_SESSION_STORE_PATH,
  );
  const storeEnv =
    config.binPath && !hasExplicitStore
      ? { ...(config.env ?? {}), NOLO_ACP_SESSION_STORE_PATH: "off" }
      : config.env;
  const persisted = explicit ? null : loadPersistedAcpSession(sessionKey, storeEnv);
  const resumeId =
    explicit ||
    (persisted &&
    persisted.provider === "codex" &&
    persisted.acpSessionId &&
    resolve(persisted.cwd) === resolve(cwd)
      ? persisted.acpSessionId
      : "");
  if (!resumeId) return false;

  let session: CodexAppServerClient | undefined;
  try {
    session = getCodexAppServerSession(sessionKey, { ...config, resumeSessionId: resumeId });
    await session.prewarm();
    return session.didResumeSession();
  } catch {
    if (session && !session.isWarm()) {
      await closeCodexAppServerSession(sessionKey).catch(() => {});
    }
    return false;
  }
}

export function adoptCodexAppServerSession(fromKey: string, toKey: string): boolean {
  if (!fromKey || !toKey || fromKey === toKey) return false;
  if (codexAppServerSessions.has(toKey)) return false;
  const existing = codexAppServerSessions.get(fromKey);
  if (!existing) return false;
  codexAppServerSessions.delete(fromKey);
  existing.adoptKey(toKey);
  codexAppServerSessions.set(toKey, existing);
  return true;
}

export function hasCodexAppServerSessionHistory(sessionKey: string): boolean {
  return codexAppServerSessions.get(sessionKey)?.hasHistory() ?? false;
}

export async function closeCodexAppServerSession(sessionKey: string): Promise<void> {
  const session = codexAppServerSessions.get(sessionKey);
  if (!session) return;
  session.retire();
  try {
    await session.terminate("registry-close");
  } finally {
    if (codexAppServerSessions.get(sessionKey) === session) {
      codexAppServerSessions.delete(sessionKey);
    }
  }
}

export async function closeAllCodexAppServerSessions(): Promise<void> {
  const entries = [...codexAppServerSessions];
  await Promise.all(
    entries.map(async ([sessionKey, session]) => {
      session.retire();
      try {
        await session.terminate("registry-close-all");
      } finally {
        if (codexAppServerSessions.get(sessionKey) === session) {
          codexAppServerSessions.delete(sessionKey);
        }
      }
    }),
  );
}

export async function runOneShotCodexAppServerPrompt(
  userText: string,
  config: CodexAppServerConfig,
  options: CodexAppServerPromptOptions = {},
): Promise<CodexAppServerTurnResult> {
  const client = new CodexAppServerClient(`codex-oneshot:${randomUUID()}`, {
    ...config,
    ephemeral: true,
  });
  try {
    return await client.prompt(userText, options);
  } finally {
    await client.close("one-shot-done").catch(() => {});
  }
}
