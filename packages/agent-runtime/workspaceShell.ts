import { AsyncLocalStorage } from "node:async_hooks";
const confidentialShell = new AsyncLocalStorage<{
  bwrapArgs: Buffer;
  redact: (text: string) => string;
}>();

/** Bind a confidential bwrap argument descriptor and output retention policy to one spawn. */
export function withConfidentialBwrapShell<T>(options: NonNullable<ReturnType<typeof confidentialShell.getStore>>, run: () => T): T {
  return confidentialShell.run(options, run);
}

const shellChildEnvironment = new AsyncLocalStorage<Record<string, string>>();
/** Host-only per-call child environment; never mutates process.env. */
export function withShellChildEnvironment<T>(env: Record<string, string>, run: () => T): T {
  return shellChildEnvironment.run(env, run);
}
export function getShellChildEnvironment(): Record<string, string> | undefined {
  return shellChildEnvironment.getStore();
}
const STRIPPED_WORKSPACE_CHILD_ENV_KEYS = [
  "NOLO_AGENT_RUN_ID",
  "NOLO_AGENT_RUN_PROTOCOL",
  "NOLO_AGENT_RUN_CONTENT_IDENTITY",
  "NOLO_WRITER_LAUNCH_ATTEMPT",
] as const;

const STRIPPED_WORKSPACE_CHILD_ENV_UPPER = new Set<string>(STRIPPED_WORKSPACE_CHILD_ENV_KEYS);

/** A tool process may inherit subtask policy, but never ownership of the host run. */
export function workspaceChildEnv(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  deniedEnvVars?: readonly string[],
): NodeJS.ProcessEnv {
  const child = { ...env };
  const extraDenied =
    deniedEnvVars?.filter(
      (k) => typeof k === "string" && k.trim().length > 0 && !isProtectedOsEnvVar(k),
    ) ?? [];
  if (platform === "win32") {
    // Windows environment variable names are case-insensitive; spreading process.env
    // into a plain object loses its case-insensitive proxy, so filter by uppercase key.
    // Only fold ASCII A–Z: `String.prototype.toUpperCase` applies Unicode case
    // mapping, so a non-ASCII key (e.g. Turkish dotless i) could fold into an
    // unrelated name and be deleted by mistake. Env keys are ASCII in practice;
    // folding only ASCII keeps Windows' case-insensitivity without that risk.
    const asciiUpper = (value: string) => value.replace(/[a-z]/g, (ch) => ch.toUpperCase());
    const deniedUpper = new Set<string>(STRIPPED_WORKSPACE_CHILD_ENV_UPPER);
    for (const extra of extraDenied) deniedUpper.add(asciiUpper(extra.trim()));
    for (const key of Object.keys(child)) {
      if (deniedUpper.has(asciiUpper(key))) {
        delete child[key];
      }
    }
  } else {
    for (const key of STRIPPED_WORKSPACE_CHILD_ENV_KEYS) {
      delete child[key];
    }
    for (const extra of extraDenied) {
      delete child[extra.trim()];
    }
  }
  return child;
}
// packages/agent-runtime/workspaceShell.ts
//
// Neutral low-level primitives for workspace shell execution, command building,
// escape checking, interactive command handoff, timeout resolution, and process tracking.
//
// Extracted to avoid circular dependencies between execShellCapability and workspace adapters.

import { createWriteStream, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { spawn as spawnChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";

import { toErrorMessage } from "core/errorMessage";
import { isRecord } from "core/isRecord";
import { asOptionalFiniteNumber } from "core/optionalNumber";
import { asOptionalPositiveFiniteNumber } from "core/optionalPositiveNumber";
import { asOptionalTrimmedString } from "core/optionalString";
import type { AgentRuntimeToolResult } from "./hostAdapter";
import { resolveExecutableOnPath } from "./runtimeCompat";
import {
  findWindowsPowerShellAlias,
  isWindowsStoreAliasPath,
  resolveWindowsPowerShellAliasTarget,
} from "./windowsPowerShellAlias";
import { getProcessRegistry } from "./processRegistry";
import type { ProcessOwner } from "./processOwnership";
import { buildProcessTaskResultCapsule, type ProcessTaskResultCapsule } from "./processTaskResult";
import { formatSpilledToolOutput, TOOL_OUTPUT_SPILL_BYTES, TOOL_OUTPUT_SPILL_LINES, isSpilledToolOutput } from "./toolOutputSpillProjection";
import {
  getActiveRedLineTargets,
  getDialogRedLineTargets,
  isProtectedOsEnvVar,
} from "../ai/context/redLineLedger";
import "./redLineScope.node";
import { promoteToolSpillFile, spillToolOutput } from "./toolSpillStore";

export const EXEC_SHELL_TIMEOUT_ENV = "NOLO_EXEC_SHELL_TIMEOUT_MS";
export const EXEC_SHELL_DETACH_ENV = "NOLO_EXEC_SHELL_DETACH_MS";
export const DEFAULT_EXEC_SHELL_DETACH_MS = 120000;

export type ActivityRef =
  | { type: "file"; path: string }
  | { type: "terminal"; id?: string; label?: string }
  | { type: "url"; url: string; label?: string };

export type ToolActivityAction = {
  title: string;
  kind?: string;
  detail?: string;
  refs?: ActivityRef[];
};

export type ToolActivityPhase = {
  id: string;
  title: string;
  index?: number;
  total?: number;
  status?: "pending" | "running" | "success" | "failed";
};

export type ActivityPlan = {
  title?: string;
  phases: Array<{
    id: string;
    title: string;
    index?: number;
    status?: "pending" | "running" | "success" | "failed";
  }>;
};

export type ToolActivity = Partial<ToolActivityAction> & {
  phase?: ToolActivityPhase;
  action?: ToolActivityAction;
  plan?: ActivityPlan;
};

function readTrimmedString(value: unknown): string | undefined {
  return asOptionalTrimmedString(value);
}

function extractActivityRefs(rawRefs: unknown): ActivityRef[] | undefined {
  if (!Array.isArray(rawRefs)) return undefined;
  const refs = rawRefs.flatMap((entry): ActivityRef[] => {
    if (typeof entry === "string" && entry.trim()) {
      return [{ type: "file", path: entry.trim() }];
    }
    if (!isRecord(entry)) return [];
    const path = readTrimmedString(entry.path);
    if (path) return [{ type: "file", path }];
    const terminalId = readTrimmedString(entry.id);
    const terminalLabel = readTrimmedString(entry.label);
    if (entry.type === "terminal" || terminalId || terminalLabel) {
      return [{
        type: "terminal",
        ...(terminalId ? { id: terminalId } : {}),
        ...(terminalLabel ? { label: terminalLabel } : {}),
      }];
    }
    if (entry.type === "url" || typeof entry.url === "string") {
      const url = readTrimmedString(entry.url);
      const label = readTrimmedString(entry.label);
      return url ? [{ type: "url", url, ...(label ? { label } : {}) }] : [];
    }
    return [];
  });
  return refs.length ? refs : undefined;
}

function extractActivityAction(rawAction: unknown): ToolActivityAction | undefined {
  if (!isRecord(rawAction)) return undefined;
  const title = readTrimmedString(rawAction.title);
  if (!title) return undefined;
  const kind = readTrimmedString(rawAction.kind);
  const detail = readTrimmedString(rawAction.detail);
  const refs = extractActivityRefs(rawAction.refs);
  return {
    title,
    ...(kind ? { kind } : {}),
    ...(detail ? { detail } : {}),
    ...(refs ? { refs } : {}),
  };
}

function extractActivityPhase(rawPhase: unknown): ToolActivityPhase | undefined {
  if (!isRecord(rawPhase)) return undefined;
  const title = readTrimmedString(rawPhase.title);
  if (!title) return undefined;
  const id = readTrimmedString(rawPhase.id) || title.toLowerCase().replace(/\s+/g, "-");
  const index = asOptionalFiniteNumber(rawPhase.index);
  const total = asOptionalFiniteNumber(rawPhase.total);
  const status =
    rawPhase.status === "pending" ||
    rawPhase.status === "running" ||
    rawPhase.status === "success" ||
    rawPhase.status === "failed"
      ? rawPhase.status
      : undefined;
  return {
    id,
    title,
    ...(index !== undefined ? { index } : {}),
    ...(total !== undefined ? { total } : {}),
    ...(status ? { status } : {}),
  };
}

function extractActivityPlan(rawPlan: unknown): ActivityPlan | undefined {
  if (!isRecord(rawPlan)) return undefined;
  if (!Array.isArray(rawPlan.phases)) return undefined;
  const phases = rawPlan.phases.flatMap((entry, index): ActivityPlan["phases"] => {
    const phase = extractActivityPhase(entry);
    if (!phase) return [];
    return [{
      id: phase.id,
      title: phase.title,
      index: phase.index ?? index + 1,
      ...(phase.status ? { status: phase.status } : {}),
    }];
  });
  if (phases.length === 0) return undefined;
  const title = readTrimmedString(rawPlan.title);
  return {
    ...(title ? { title } : {}),
    phases,
  };
}

export function extractActivity(parsed: Record<string, unknown>): ToolActivity | undefined {
  const raw = parsed._activity;
  if (!isRecord(raw)) return undefined;
  const nestedAction = extractActivityAction(raw.action);
  const legacyAction = extractActivityAction(raw);
  const action = nestedAction || legacyAction;
  const phase = extractActivityPhase(raw.phase);
  const plan = extractActivityPlan(raw.plan);
  if (!action && !plan) return undefined;
  return {
    ...(action ? action : {}),
    ...(phase ? { phase } : {}),
    ...(nestedAction ? { action: nestedAction } : {}),
    ...(plan ? { plan } : {}),
  };
}

export function tokenizeShellPrefix(command: string): string[] {
  const tokens: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|([^\s"'|;&<>]+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(command))) {
    tokens.push(match[1] ?? match[2] ?? match[3] ?? "");
  }
  return tokens;
}

/**
 * Windows PowerShell variant of the resolved executable:
 * - "pwsh"        → PowerShell 7+ (supports `&&`/`||`, `$PSStyle`)
 * - "powershell5" → Windows PowerShell 5.1 (no `&&`/`||`; `$PSStyle` throws
 *   PropertyNotFound and spams stderr on every command)
 */
export type PowerShellShellKind = "pwsh" | "powershell5";

/** Candidate order is single-sourced here: pwsh (7+) wins over 5.1 when both exist. */
export const POWERSHELL_CANDIDATES: readonly string[] = ["pwsh", "powershell.exe", "powershell"];

export function resolvePowerShellShellKind(executable: string): PowerShellShellKind {
  const base = (executable.split(/[\\/]/).pop() ?? "").toLowerCase();
  return base === "pwsh" || base === "pwsh.exe" ? "pwsh" : "powershell5";
}

export function wrapPowerShellCommand(command: string, shellKind: PowerShellShellKind = "pwsh"): string {
  return [
    "[Console]::InputEncoding=[System.Text.Encoding]::UTF8",
    "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8",
    "$OutputEncoding=[System.Text.Encoding]::UTF8",
    // $PSStyle only exists on PowerShell 7+; injecting it on 5.1 makes every
    // command emit a PropertyNotFound error on stderr.
    ...(shellKind === "pwsh" ? ["$PSStyle.OutputRendering='PlainText'"] : []),
    command,
  ].join("; ");
}

let cachedPowerShellExecutable: string | null | undefined;
let cachedPowerShellCheckedAt = 0;
let cachedBashExecutable: string | null | undefined;

/** Re-probe the cached PowerShell path at most every 5 minutes (picks up a
 * mid-session pwsh install without paying a PATH scan per command). */
export const POWERSHELL_EXECUTABLE_CACHE_TTL_MS = 5 * 60 * 1000;

export type PowerShellExecutableSelectionDeps = {
  platform?: string;
  env?: NodeJS.ProcessEnv;
  resolveOnPath?: (name: string) => string | null;
  resolveAliasTarget?: (path: string) => string | null;
  isAliasPath?: (path: string) => boolean;
  findAlias?: () => string | null;
};

/**
 * 选择要启动的 PowerShell 可执行文件。
 *
 * 关键点：PATH 命中的 `pwsh` 可能就是 Store 别名本身（WindowsApps\pwsh.exe）。
 * 别名无法被 Bun spawn，所以命中别名时必须换成别名指向的真实 target；
 * 解析失败也不能退回别名本身，只能走别名扫描，最后回退 PowerShell 5.1。
 */
export function selectPowerShellExecutable(
  deps: PowerShellExecutableSelectionDeps = {},
): string | null {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const resolveOnPath = deps.resolveOnPath ?? resolveExecutableOnPath;
  const resolveAliasTarget = deps.resolveAliasTarget
    ?? ((path: string) => resolveWindowsPowerShellAliasTarget(path, { platform, env }));
  const isAliasPath = deps.isAliasPath
    ?? ((path: string) => isWindowsStoreAliasPath(path, { platform, env }));
  const pathHit = resolveOnPath("pwsh");
  const aliasTarget = pathHit ? resolveAliasTarget(pathHit) : null;
  if (aliasTarget) return aliasTarget;
  if (pathHit && !isAliasPath(pathHit)) return pathHit;
  const alias = (deps.findAlias ?? (() => findWindowsPowerShellAlias({ platform, env })))();
  if (alias) return alias;
  return resolveOnPath("powershell.exe") ?? resolveOnPath("powershell");
}

export function findPowerShellExecutable(
  select: () => string | null = selectPowerShellExecutable,
  now: number = Date.now(),
): string | null {
  if (
    cachedPowerShellExecutable !== undefined &&
    now - cachedPowerShellCheckedAt < POWERSHELL_EXECUTABLE_CACHE_TTL_MS
  ) {
    return cachedPowerShellExecutable;
  }
  cachedPowerShellExecutable = select();
  cachedPowerShellCheckedAt = now;
  return cachedPowerShellExecutable;
}

export function buildPowerShellSpawnArgs(args: {
  executable: string;
  command: string;
}): string[] {
  return [
    args.executable,
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-Command",
    wrapPowerShellCommand(args.command, resolvePowerShellShellKind(args.executable)),
  ];
}

export function buildPowerShellCommand(command: string): string[] {
  const executable = findPowerShellExecutable();
  if (!executable) throw new Error("PowerShell is not available on this machine.");
  return buildPowerShellSpawnArgs({ executable, command });
}

export type ShellLoginMode = "fast" | "login";

export function resolveShellLoginMode(): ShellLoginMode {
  if (process.env.NOLO_SHELL_LOGIN_MODE === "login" || process.env.NOLO_LOGIN_SHELL === "1") {
    return "login";
  }
  return "fast";
}

export function buildBashCommand(command: string, options?: { login?: boolean }): string[] {
  if (cachedBashExecutable === undefined) {
    cachedBashExecutable =
      resolveExecutableOnPath("bash") || resolveExecutableOnPath("sh");
  }
  if (!cachedBashExecutable) throw new Error("bash/sh is not available on this machine.");
  const isLogin = options?.login ?? (resolveShellLoginMode() === "login");
  return [cachedBashExecutable, isLogin ? "-lc" : "-c", command];
}

export function resetCachedShellExecutablesForTests(): void {
  cachedPowerShellExecutable = undefined;
  cachedPowerShellCheckedAt = 0;
  cachedBashExecutable = undefined;
}

export type WorkspaceShellPlan = {
  argv: string[];
  resolvedShell: "bash" | "powershell";
  executable: string;
  shellKind?: PowerShellShellKind;
};

export function buildWorkspaceShellPlan(args: {
  toolName: string;
  command: string;
  shell?: unknown;
  login?: boolean;
}): WorkspaceShellPlan {
  if (args.shell === "bash") {
    const argv = buildBashCommand(args.command, { login: args.login });
    return { argv, resolvedShell: "bash", executable: argv[0] ?? "bash" };
  }
  if (args.shell === "powershell" || process.platform === "win32") {
    const executable = findPowerShellExecutable();
    if (!executable) throw new Error("PowerShell is not available on this machine.");
    return {
      argv: buildPowerShellSpawnArgs({ executable, command: args.command }),
      resolvedShell: "powershell",
      executable,
      shellKind: resolvePowerShellShellKind(executable),
    };
  }
  const argv = buildBashCommand(args.command, { login: args.login });
  return { argv, resolvedShell: "bash", executable: argv[0] ?? "bash" };
}

export function buildWorkspaceShellCommand(args: {
  toolName: string;
  command: string;
  shell?: unknown;
  login?: boolean;
}): string[] {
  return buildWorkspaceShellPlan(args).argv;
}

export function findWorkspaceShellEscapeToken(command: string): string | null {
  const tokens = tokenizeShellPrefix(command);
  for (const token of tokens) {
    if (
      token === ".." ||
      token.startsWith("../") ||
      token.startsWith("..\\") ||
      token.includes("/../") ||
      token.includes("\\..\\")
    ) {
      return token;
    }
    if (token === "~" || token.startsWith("~/") || token.startsWith("~\\")) {
      return token;
    }
    if (
      token === "/" ||
      token.startsWith("/") ||
      /^[A-Za-z]:[\\/]/.test(token) ||
      token.startsWith("\\\\")
    ) {
      return token;
    }
  }
  return null;
}

export function buildWorkspaceShellEscapeBlockedResult(args: {
  command: string;
  token: string;
}): AgentRuntimeToolResult {
  return {
    content: [
      "workspace_shell_escape_blocked",
      `blockedToken: ${args.token}`,
      `command: ${args.command}`,
      "Use paths relative to the authorized folder only.",
      "exitCode: 126",
    ].join("\n"),
    metadata: {
      exitCode: 126,
      workspaceShellEscapeBlocked: true,
      blockedToken: args.token,
    },
  };
}

export function extractInteractiveGhAuthCommand(command: string): string | null {
  const tokens = tokenizeShellPrefix(command);
  if (tokens[0] !== "gh" || tokens[1] !== "auth") return null;
  const subcommand = tokens[2];
  if (subcommand !== "login" && subcommand !== "refresh") return null;
  if (tokens.includes("--help")) return null;

  const result = ["gh", "auth", subcommand];
  for (let index = 3; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token) continue;
    if (token === "-h" || token === "--hostname" || token === "-s" || token === "--scopes" || token === "--remove-scopes" || token === "-r") {
      const value = tokens[index + 1];
      if (value) {
        result.push(token, value);
        index += 1;
      }
      continue;
    }
    if (token === "--clipboard" || token === "-c" || token === "--insecure-storage" || token === "--reset-scopes") {
      result.push(token);
      continue;
    }
    if (token.startsWith("--hostname=") || token.startsWith("--scopes=") || token.startsWith("--remove-scopes=")) {
      result.push(token);
      continue;
    }
  }
  return result.join(" ");
}

export function buildInteractiveCommandBlockedResult(command: string): AgentRuntimeToolResult {
  const argv = tokenizeShellPrefix(command);
  return {
    content: [
      "action_gate: handoff",
      `command: ${command}`,
      "Run this in the current TUI terminal, then resume the agent turn.",
      "exitCode: 130",
    ].join("\n"),
    metadata: {
      exitCode: 130,
      timedOut: false,
      actionGate: {
        id: `gate-${Date.now().toString(36)}-terminal-handoff`,
        kind: "handoff",
        title: "This command requires an interactive terminal.",
        body: "Complete it in the terminal, then nolo will continue.",
        payload: {
          command: argv,
          displayCommand: command,
        },
      },
      reason: "interactive-command-requires-terminal",
    },
  };
}

export function resolveExecShellTimeoutMs(override: number | undefined): number | undefined {
  const fromOverride = asOptionalPositiveFiniteNumber(override);
  if (fromOverride !== undefined) return fromOverride;
  const raw = process.env[EXEC_SHELL_TIMEOUT_ENV];
  if (raw === undefined) return undefined;
  return asOptionalPositiveFiniteNumber(Number(raw));
}

/** Always returns a concrete threshold: override >= 0 (0 = detach immediately,
 * the smart-detach path) wins, otherwise env NOLO_EXEC_SHELL_DETACH_MS,
 * otherwise the default. */
export function resolveDetachMs(override: number | undefined): number {
  if (typeof override === "number" && Number.isFinite(override) && override >= 0) {
    return override;
  }
  const raw = process.env[EXEC_SHELL_DETACH_ENV];
  if (raw === undefined) return DEFAULT_EXEC_SHELL_DETACH_MS;
  const parsed = asOptionalPositiveFiniteNumber(Number(raw));
  return parsed === undefined ? DEFAULT_EXEC_SHELL_DETACH_MS : parsed;
}

export function truncateToolOutput(
  value: string,
  limit = 20_000,
  options?: { toolName?: string; workspaceRoot?: string },
): string {
  if (isSpilledToolOutput(value)) return value;
  if (value.length <= limit) return value;
  let spillNote = "";
  let spillPathOnly = "";
  try {
    const spill = spillToolOutput({
      content: value,
      toolName: options?.toolName ?? "execShell",
      workspaceRoot: options?.workspaceRoot,
    });
    spillNote = `; spillFile=${spill.displayPath}; totalLines=${spill.totalLines}; hint=read a range, not the whole spill (readFile lines=A-B or sed -n 'A,Bp'); a full read re-injects ${spill.totalChars} chars`;
    spillPathOnly = `; spillFile=${spill.displayPath}`;
  } catch {
    // Fail-open: ignore spill errors to prevent breaking execution
  }
  const approxMarkerLen = 40 + spillNote.length;
  if (limit <= approxMarkerLen) {
    // limit 装不下「标记 + 正文」时，**不允许静默截断**：旧实现直接
    // `value.slice(0, limit)` 返回原文前缀，调用方看到的内容像是完整的，
    // 无从判断已被砍掉（2026-11-10 实测：desktop runtimeToolPolicy 的
    // shell.maxOutputBytes=120 正好落进这个分支）。
    //
    // 该分支按信息重要性从高到低填预算，容量不足时宁可舍弃次要信息：
    //   1) 「已被截断 + 省略了多少」——必须保住，否则等于静默截断；
    //   2) spill 路径——只在放得下时附加；放不下时明确说标记本身也被压缩了，
    //      不假装给出了可用的全文位置。
    const notice = `[... truncated ${value.length} chars]`;
    const withFullNote = `[... truncated ${value.length} chars${spillNote} ...]`;
    if (withFullNote.length <= limit) return withFullNote;
    // 完整标记放不下，但路径本身通常放得下：保留路径比保留 hint 更有用。
    const withPath = `[... truncated ${value.length} chars${spillPathOnly} ...]`;
    if (withPath.length <= limit) return withPath;
    if (notice.length <= limit) {
      // 放得下告知、放不下路径：保留告知并标注路径省略，避免误以为没有更多内容。
      const pathOmitted = " [... path omitted]";
      return notice.length + pathOmitted.length <= limit ? notice + pathOmitted : notice;
    }
    // 连告知都放不下：这是极小预算（limit < notice.length，约 25 字符）。
    //
    // 契约在这里**必须收窄**，因为字符串预算存在数学上的固有限制：任何固定长度的
    // 前缀（包括标记、省略号）都必然与某一段原文的前缀相同，无法在纯字符串返回值里
    // 构造出「永不与原文碰撞」的标记。审查已用 `"…"+"x".repeat(600)` 与
    // `"[".repeat(600)` 两种原文分别击穿 `"…"` 与 `"["` 方案。
    //
    // 因此该分支只承诺：**不返回原文内容**（不泄漏被截断的正文），使用省略号占位。
    // 调用方若需要区分，应提高 limit 至 >= notice.length（约 25 字符），
    // 此时一定会得到带 `truncated N chars` 的显式标记。
    return limit <= 0 ? "" : "…";
  }
  const remaining = limit - approxMarkerLen;
  const headSize = Math.floor(remaining * 0.3);
  const tailSize = remaining - headSize;
  const head = value.slice(0, headSize);
  const tail = value.slice(-tailSize);
  const actualRemoved = value.length - headSize - tailSize;
  return `${head}\n\n[... truncated ${actualRemoved} chars${spillNote} ...]\n\n${tail}`;
}

export const DEFAULT_MAX_STREAM_BUFFER_BYTES = 5 * 1024 * 1024; // 5MB 流式内存防爆硬上限

/** Delete a spill file, ignoring "not there" and permission noise. */
function removeSpillFile(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    // best effort: a leftover temp file must never fail the command
  }
}

export interface ReadNodeStreamOptions {
  /** Never expose a truncated fragment from a confidential stream. */
  suppressIncomplete?: boolean;
  /** Source-level line threshold; enabled for command output capture. */
  maxLines?: number;
  /** In-memory retention cap (default DEFAULT_MAX_STREAM_BUFFER_BYTES). */
  maxBytes?: number;
  /** When set, the complete output (retained head + every later chunk) is
   *  written to this file once the cap is exceeded. */
  spillPath?: string;
  /** Test seam: builds the writable used for spillPath. Defaults to
   *  fs.createWriteStream — injectable so slow/failing sinks stay testable. */
  spillSinkFactory?: (path: string) => NodeJS.WritableStream;
  /**
   * Lifecycle of the spill file once the stream settles.
   *
   * "keep" (default): the file stays where it was written — the caller owns
   * it. "promote": a *complete* spill is moved into the managed spill store
   * (quota + TTL cleaned) and the "full output:" note points at the new
   * location; an incomplete one is deleted. "discard": the file is deleted.
   *
   * Every terminal path (normal end, source error, timeout, abort) settles
   * the file, so a spill never outlives the stream that produced it.
   */
  spillRetention?: "keep" | "promote" | "discard";
  /** Workspace root used to resolve the managed spill directory ("promote"). */
  spillWorkspaceRoot?: string;
}

/** Spill lifecycle: "disabled" (no path), "idle" (path given, not yet opened),
 *  "open" (writable live), "ok" (flushed + closed cleanly), "failed". */
type SpillState = "disabled" | "idle" | "open" | "ok" | "failed";

/** Drain a child stream with a bounded in-memory buffer.
 *
 * The buffer cap is a *memory* bound, not a *pipe* bound: once the cap is
 * exceeded we keep consuming (and discarding) the remaining bytes until
 * end/close. Destroying the stream early would close the OS pipe and make the
 * child die of SIGPIPE (exit code 141) — a verbose-but-successful command then
 * looks like a failure to the agent.
 *
 * Memory stays bounded in the spill case too: bytes past the cap are handed to
 * the spill writable, and when that writable applies backpressure the source is
 * paused until "drain" (slow disk makes the child wait — it never inflates the
 * write queue). If the spill writable fails, the source is resumed again and
 * the note reports "spill failed ... output incomplete" instead of claiming a
 * complete file. */
export function readNodeStream(
  stream: NodeJS.ReadableStream | null,
  maxBytesOrOptions: number | ReadNodeStreamOptions = DEFAULT_MAX_STREAM_BUFFER_BYTES,
  /** Internal capture cutoff: leave the source flowing, freeze only retention. */
  capture?: {
    stopSignal: AbortSignal;
    onIncomplete: (reason: string) => void;
    /** Internal test seam for a controllably delayed retention operation. */
    promoteSpill?: typeof promoteToolSpillFile;
  },
): Promise<string> {
  if (!stream) return Promise.resolve("");
  const options: ReadNodeStreamOptions =
    typeof maxBytesOrOptions === "number"
      ? { maxBytes: maxBytesOrOptions }
      : (maxBytesOrOptions ?? {});
  const maxBytes =
    typeof options.maxBytes === "number" && Number.isFinite(options.maxBytes) && options.maxBytes >= 0
      ? options.maxBytes
      : DEFAULT_MAX_STREAM_BUFFER_BYTES;
  const spillPath = asOptionalTrimmedString(options.spillPath);
  const spillRetention = options.spillRetention ?? "keep";
  const createSink =
    options.spillSinkFactory ?? ((path: string) => createWriteStream(path));

  return new Promise<string>((resolveStream, rejectStream) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let observedBytes = 0;
    let observedLines = 1;
    let tail = Buffer.alloc(0);
    let settled = false;
    let captureResolved = false;
    const resolveCapture = (text: string) => {
      if (captureResolved) return;
      captureResolved = true;
      capture?.stopSignal.removeEventListener("abort", stopCapture);
      resolveStream(text);
    };
    let truncated = false;

    let spillState: SpillState = spillPath ? "idle" : "disabled";
    let spillError: string | null = null;
    /** Path the user can actually read the full output from (set only when the
     *  spill file survived the settle). */
    let spillRetainedPath: string | null = null;
    /** 只有 source 读到 end 才算完整捕获；close 先到不代表读完。 */
    let sourceEnded = false;
    let spillSink: NodeJS.WritableStream | null = null;
    let sourcePausedForSpill = false;
    let sinkFinished = false;
    // Once retention owns the file, no cutoff or late sink event may mutate
    // its state or start another cleanup while promotion is reading it.
    let spillSettlement: Promise<void> | undefined;

    const formatLimit =
      maxBytes >= 1024 * 1024
        ? `${Math.round(maxBytes / (1024 * 1024))}MB`
        : `${Math.round(maxBytes / 1024)}KB`;

    const resumeSourceIfPaused = () => {
      if (!sourcePausedForSpill) return;
      sourcePausedForSpill = false;
      try {
        (stream as any).resume?.();
      } catch {
        // fail-open
      }
    };

    /** Single idempotent failure path for the spill writable: record why, drop
     *  the sink (closing its fd) and let the source flow again so a broken
     *  spill can never stall the capture. */
    const markSpillFailed = (error: unknown) => {
      if (spillSettlement || spillState === "failed") return;
      spillState = "failed";
      if (!spillError) {
        spillError = toErrorMessage(error);
      }
      const sink = spillSink;
      spillSink = null;
      if (sink) {
        try {
          (sink as any).destroy?.();
        } catch {
          // fail-open
        }
      }
      resumeSourceIfPaused();
    };

    const writeToSink = (buf: Buffer) => {
      const sink = spillSink;
      if (!sink || spillState !== "open") return;
      if ((sink as any).destroyed === true) {
        // Closed underneath us without finish and without error.
        markSpillFailed(new Error("spill writable closed before finish"));
        return;
      }
      let accepted = true;
      try {
        accepted = (sink as any).write(buf) !== false;
      } catch (error) {
        markSpillFailed(error);
        return;
      }
      if (!accepted && !sourcePausedForSpill) {
        // Backpressure: bounded memory wins over throughput. The child waits on
        // the pipe instead of queueing unbounded bytes in the writable.
        sourcePausedForSpill = true;
        try {
          (stream as any).pause?.();
        } catch {
          sourcePausedForSpill = false;
        }
      }
    };

    /** Lazily open the spill file the first time the cap is crossed, seeding it
     *  with the already-retained head so the file holds the complete output. */
    const openSpill = (headChunks: Buffer[], crossingChunk: Buffer) => {
      if (!spillPath || spillState !== "idle") return;
      let sink: NodeJS.WritableStream;
      try {
        mkdirSync(dirname(spillPath), { recursive: true });
        sink = createSink(spillPath);
        sink.on("error", (error: unknown) => markSpillFailed(error));
        sink.on("drain", () => {
          if (settled) return;
          resumeSourceIfPaused();
        });
        sink.on("finish", () => {
          sinkFinished = true;
        });
        // Lifecycle close, registered at creation: a writable that dies without
        // "finish" while the source is paused for backpressure would otherwise
        // never get a drain, never reach finalize, and park the source (and the
        // promise) forever — markSpillFailed resumes the source.
        sink.on("close", () => {
          if (sinkFinished || spillState !== "open") return;
          markSpillFailed(new Error("spill writable closed before finish"));
        });
      } catch (error) {
        spillState = "failed";
        spillError = toErrorMessage(error);
        spillSink = null;
        return;
      }
      spillSink = sink;
      spillState = "open";
      for (const head of headChunks) writeToSink(head);
      writeToSink(crossingChunk);
    };

    /** Settle the spill file's lifecycle once the stream is done with it.
     *  "keep" leaves it to the caller, "promote" moves a complete spill into
     *  the managed spill store (and drops an incomplete one), "discard"
     *  deletes it. Runs on every terminal path — normal end, source error,
     *  timeout, abort — so a spill file never outlives the command that
     *  produced it. */
    const settleSpillRetention = (): Promise<void> => {
      if (spillSettlement) return spillSettlement;
      // Publish ownership before running any retention side effect.
      spillSettlement = Promise.resolve().then(async () => {
        if (!spillPath || spillRetention === "keep") {
          if (spillPath && spillRetention === "keep" && spillState === "ok") {
            spillRetainedPath = spillPath;
          }
          return;
        }
        // 只有「source 真读到 end」才可能宣称完整：close 可能在没有 end 的情况下
        // 先到（下游提前关闭），此时文件里只是已收到的字节，不能当完整输出搬运出去。
        if (spillRetention === "promote" && spillState === "ok" && sourceEnded) {
          const promoted = await (capture?.promoteSpill ?? promoteToolSpillFile)(spillPath, {
            workspaceRoot: options.spillWorkspaceRoot,
          });
          if (promoted.ok) {
            spillRetainedPath = promoted.displayPath;
            return;
          }
          if (promoted.preservedPath) {
            // 完整内容还在磁盘上（发布失败）：不许删，也不要对外宣称完整输出。
            return;
          }
        }
        // Nothing worth keeping (never opened, incomplete, or promotion
        // failed): drop the temp file instead of leaking it.
        removeSpillFile(spillPath);
      });
      return spillSettlement;
    };

    const finalize = (wasTruncated: boolean) => {
      if (settled) return;
      settled = true;
      const truncatedNow = wasTruncated || truncated;
      const baseText = Buffer.concat(chunks).toString("utf8");

      const done = async () => {
        if (captureResolved) return;
        await settleSpillRetention();
        if (captureResolved) return;
        if (options.suppressIncomplete && (!sourceEnded || truncatedNow)) {
          resolveCapture("[incomplete confidential output withheld]");
          return;
        }
        let text = baseText;
        if (truncatedNow && spillRetainedPath && sourceEnded && options.maxLines !== undefined) {
          resolveCapture(formatSpilledToolOutput({
            head: baseText, tail: tail.toString("utf8"), totalLines: observedLines,
            byteLength: observedBytes, displayPath: spillRetainedPath,
          }));
          return;
        }
        if (truncatedNow) {
          const notes = [`output exceeded ${formatLimit} buffer limit`];
          if (spillRetainedPath && sourceEnded) {
            notes.push(`full output: ${spillRetainedPath}`);
          } else if (spillPath) {
            // Never advertise a file we did not finish writing (or one we
            // already dropped).
            notes.push(
              spillState === "failed"
                ? `spill failed${spillError ? ` (${spillError})` : ""}; output incomplete`
                : `spill output not retained; output incomplete`,
            );
          }
          text += `\n\n[stream pipe truncated: ${notes.join("; ")}]`;
        }
        chunks.length = 0;
        resolveCapture(text);
      };

      const sink = spillSink;
      if (!sink || spillState !== "open") {
        void done();
        return;
      }

      let closed = false;
      const settleSink = (failed: boolean, error?: unknown) => {
        if (closed) return;
        closed = true;
        if (failed) {
          markSpillFailed(error ?? new Error("spill write failed"));
        } else if (spillState === "open") {
          spillState = "ok";
        }
        void done();
      };
      if ((sink as any).destroyed === true) {
        // Already closed before we could flush: "finish" will never arrive.
        settleSink(true, new Error("spill writable closed before finish"));
        return;
      }
      sink.once("error", (error: unknown) => settleSink(true, error));
      sink.once("finish", () => settleSink(false));
      // "close" alone proves only that the resource is gone, not that the bytes
      // landed: a writable destroyed before "finish" must not report success.
      sink.once("close", () => {
        settleSink(!sinkFinished, new Error("spill writable closed before finish"));
      });
      try {
        (sink as any).end?.();
      } catch (error) {
        settleSink(true, error);
      }
    };

    const stopCapture = () => {
      if (captureResolved) return;
      // Never close/pause the source: descendants may still be writing to it.
      // Keep the data listener in flowing discard mode until their pipes close.
      settled = true;
      const reason = "capture incomplete: post-exit drain grace exceeded";
      const snapshot = Buffer.concat(chunks).toString("utf8");
      chunks.length = 0;
      capture?.onIncomplete(reason);
      // If retention already owns a finished spill, let it save that complete
      // file. The bounded return must not invalidate/delete its only source.
      if (!spillSettlement) {
        markSpillFailed(new Error(reason));
        void settleSpillRetention();
      }
      resolveCapture(
        options.suppressIncomplete
          ? "[incomplete confidential output withheld]"
          : `${snapshot}\n\n[${reason}]`,
      );
    };
    capture?.stopSignal.addEventListener("abort", stopCapture, { once: true });
    if (capture?.stopSignal.aborted) stopCapture();

    stream.on("data", (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      observedBytes += buf.length;
      for (const byte of buf) if (byte === 10) observedLines++;
      // Keep enough bytes for the final 50 ordinary log lines; pathological
      // lines are independently bounded by the preview formatter.
      if (options.maxLines !== undefined) {
        tail = Buffer.concat([tail, buf.subarray(Math.max(0, buf.length - maxBytes))]).subarray(-maxBytes);
      }
      if (truncated) {
        // Over the memory cap: drop from memory, but keep draining so the
        // child never blocks on a full pipe / dies of SIGPIPE.
        writeToSink(buf);
        return;
      }
      if (totalBytes + buf.length >= maxBytes || observedLines > (options.maxLines ?? Infinity)) {
        const remaining = Math.max(0, maxBytes - totalBytes);
        const headChunks = chunks.slice();
        if (remaining > 0) {
          chunks.push(buf.subarray(0, remaining));
        }
        totalBytes += buf.length;
        truncated = true;
        openSpill(headChunks, buf);
        return;
      }
      totalBytes += buf.length;
      chunks.push(buf);
    });

    stream.on("error", (error) => {
      if (settled) return;
      settled = true;
      // The spill fd must not outlive a failed source; the caller still sees the
      // original source error, not a spill error.
      const sink = spillSink;
      spillSink = null;
      if (!spillError) spillError = toErrorMessage(error);
      // Terminal spill failure: a source that dies mid-capture can never be
      // reported as a complete spill file.
      if (spillState !== "failed" && spillState !== "disabled") {
        spillState = "failed";
      }
      if (sink) {
        try {
          (sink as any).destroy?.();
        } catch {
          // fail-open
        }
      }
      // A source paused for spill backpressure must be released here: the drain
      // handler early-returns once `settled`, so nothing else would resume it.
      resumeSourceIfPaused();
      // The spill never completed: settle it here too, otherwise a partial
      // file would stay behind in the temp dir.
      void settleSpillRetention();
      captureResolved = true;
      capture?.stopSignal.removeEventListener("abort", stopCapture);
      chunks.length = 0;
      rejectStream(error);
    });

    stream.on("end", () => {
      // 只有 end 证明 source 真读完；close 可能先到且没有 end。
      sourceEnded = true;
      finalize(false);
    });
    stream.on("close", () => finalize(false));
  });
}

export function waitForNodeProcessExit(proc: ReturnType<typeof spawnChildProcess>): Promise<number> {
  return new Promise<number>((resolveExit, rejectExit) => {
    proc.on("error", rejectExit);
    proc.on("close", (code) => {
      resolveExit(code ?? 0);
    });
  });
}

export function deriveLabel(command: string): string {
  const trimmed = command.trim();
  if (!trimmed) return "process";
  // Label from the first command segment ("nolo machine status …" → "nolo machine"),
  // never the last token ("--help", "-25", "30") which reads meaningless in task
  // lists and completion notices. Explicit labels still win upstream; this is
  // only the fallback. A bare-word second token is kept as a subcommand hint
  // ("nolo machine", "git status"); flags, numbers and paths are skipped.
  const segment = trimmed.split(/\|{1,2}|&&|;|>>?/)[0] ?? trimmed;
  const tokens = segment.trim().split(/\s+/).filter(Boolean);
  const words = tokens.filter(
    (token) => !token.startsWith("-") && !/^\d+$/.test(token) && !token.includes("="),
  );
  const firstRaw = words[0] ?? tokens[0] ?? trimmed;
  const first = firstRaw.split(/[/\\]/).pop() || firstRaw;
  const second = words[1];
  if (
    second &&
    /^[A-Za-z]/.test(second) &&
    !second.includes("/") &&
    !second.includes("\\") &&
    second.length <= 32
  ) {
    return `${first} ${second}`;
  }
  return first || trimmed;
}

export function isSpawnFailureError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as NodeJS.ErrnoException;
  if (err.code === "ENOENT") return true;
  const message = toErrorMessage(error).toLowerCase();
  return (
    message.includes("enoent")
    || message.includes("executable not found")
    || (message.includes("spawn") && message.includes("not found"))
  );
}

export function spawnFailedCommandResult(error: unknown, outputLimit?: number) {
  const stderr = `spawn failed: ${toErrorMessage(error)}\n`;
  return {
    stdout: "",
    stderr,
    exitCode: 127,
    timedOut: false as const,
    spawnFailed: true as const,
    content: truncateToolOutput(
      [`stderr:\n${stderr.trim()}`, "exitCode: 127"].filter(Boolean).join("\n\n"),
      outputLimit,
    ),
  };
}

type CapturedStream = { value: string; error?: string };

function stdoutPromiseResult(promise: Promise<string>): Promise<CapturedStream> {
  return promise.then(
    (value) => ({ value }),
    (error: unknown) => ({
      value: "",
      error: error instanceof Error ? error.message : String(error),
    }),
  );
}

export type WorkspaceExecResult =
  | {
      stdout: string;
      stderr: string;
      exitCode: number;
      timedOut: false;
      spawnFailed: true;
      content: string;
      aborted?: undefined;
      detached?: undefined;
      pid?: undefined;
      label?: undefined;
      taskId?: undefined;
    }
  | {
      stdout: string;
      stderr: string;
      exitCode: number;
      timedOut: false;
      detached: true;
      pid: number;
      label: string;
      taskId: string;
      content: string;
      spawnFailed?: undefined;
      aborted?: undefined;
    }
  | {
      stdout: string;
      stderr: string;
      exitCode: number;
      timedOut: boolean;
      aborted: boolean;
      content: string;
      spawnFailed?: undefined;
      detached?: undefined;
      pid?: undefined;
      label?: undefined;
      taskId?: undefined;
    };

export async function runWorkspaceCommand(args: {
  workspaceRoot: string;
  command: string[];
  stdin?: string;
  timeoutMs?: number;
  outputLimit?: number;
  commandPrefix?: string[];
  abortSignal?: AbortSignal;
  detachMs?: number;
  /**
   * Parent dialog/turn that asked for this command (captured before spawn, see
   * processOwnership.ts). It rides along on the pre-registered envelope, so an
   * auto-detached command stays attributable to the conversation that launched
   * it even after the user has moved on.
   */
  owner?: ProcessOwner | null;
  /**
   * Explicit task label. Falls back to deriveLabel(command) — the first
   * command word (plus a bare subcommand word) — which stays readable for
   * piped commands (`... | tail -25` → first command).
   */
  label?: string;
  /** User/policy red-line environment variables scrubbed from the spawned child process. */
  deniedEnvVars?: readonly string[];
}): Promise<WorkspaceExecResult> {
  const timeoutMs = asOptionalPositiveFiniteNumber(args.timeoutMs);
  const detached = process.platform !== "win32";
  const command = [
    ...(args.commandPrefix ?? []),
    ...args.command,
  ];
  const spawnedAt = Date.now();
  const confidential = confidentialShell.getStore();
  const proc = spawnChildProcess(command[0] ?? "", command.slice(1), {
    cwd: resolve(args.workspaceRoot),
    env: workspaceChildEnv(
      { ...process.env, ...shellChildEnvironment.getStore() },
      process.platform,
      [
        ...(args.deniedEnvVars ?? []),
        ...(getActiveRedLineTargets()?.deniedEnvVars ?? []),
        ...(getDialogRedLineTargets(args.owner?.dialogId)?.deniedEnvVars ?? []),
      ],
    ),
    stdio: [
      args.stdin === undefined ? "ignore" : "pipe",
      "pipe",
      "pipe",
      ...(confidential ? ["pipe" as const] : []),
    ],
    detached,
    // Windows: a child spawned from a console-less parent (e.g. a detached run) would
    // otherwise get its own flashing console window per command.
    windowsHide: true,
  });
  if (args.stdin !== undefined && proc.stdin) {
    // Guard against EPIPE when the child exits or fails to spawn before consuming stdin.
    proc.stdin.on("error", () => {});
    proc.stdin.write(args.stdin);
    proc.stdin.end();
  }
  if (confidential) {
    const fd = proc.stdio[3] as import("node:stream").Writable;
    fd.on("error", () => { proc.kill(); });
    fd.end(confidential.bwrapArgs);
  }
  // Envelope pre-registration (Phase 0, §12.1 item 2): the moment the spawn
  // succeeded we already hold a stable taskId for this command. If the command
  // finishes before the detach threshold, completeTransient() drops the
  // envelope again ("不留痕是结果"); if the threshold fires first, promote()
  // reuses this very envelope — same taskId, no re-execution, no second record.
  const label = args.label?.trim() || deriveLabel(args.command.join(" "));
  const registry = getProcessRegistry();
  if (typeof proc.pid === "number") {
    registry.add({
      pid: proc.pid,
      pgid: proc.pid,
      command: args.command.join(" "),
      label,
      // Foreground grace-period envelope: not a user-visible background task
      // until promote() flips the marker on timeout detach (see
      // listBackground). Keeps the status line / /procs / /stop semantics
      // identical to pre-Phase-0. Ownership rides along so the promoted record
      // stays attributable without any terminal-time inference.
      transient: true,
      owner: args.owner ?? null,
    });
  }
  // Real process exit is independent of descendants retaining inherited stdio.
  const processExitPromise = new Promise<number>((resolveExit, rejectExit) => {
    proc.once("exit", (code) => resolveExit(code ?? 0));
    proc.once("error", rejectExit);
  });
  const cleanupChildOnHostSignal: NodeJS.SignalsListener = (signal) => {
    if (typeof proc.pid === "number") {
      try { process.kill(-proc.pid, signal); } catch { /* already exited */ }
    }
  };
  if (detached) {
    process.once("SIGHUP", cleanupChildOnHostSignal);
    process.once("SIGTERM", cleanupChildOnHostSignal);
    process.once("SIGINT", cleanupChildOnHostSignal);
  }
  const detachSignalCleanup = () => {
    if (!detached) return;
    (process as any).removeListener("SIGHUP", cleanupChildOnHostSignal);
    (process as any).removeListener("SIGTERM", cleanupChildOnHostSignal);
    (process as any).removeListener("SIGINT", cleanupChildOnHostSignal);
  };
  // Attach rejection handlers immediately: detached streams may reject before
  // the process close event, and Node otherwise reports an unhandled rejection.
  // A spill path keeps the full output inspectable when it exceeds the 5MB
  // in-memory cap (the stream is drained, not destroyed, so no SIGPIPE).
  // The spill file itself is a temp artifact: it is promoted into the managed
  // spill store (quota + TTL cleaned) as soon as the stream settles, and
  // dropped when it is incomplete — the system temp dir must not accumulate
  // one file per command.
  const captureCutoff = new AbortController();
  const captureOptions = (suffix: string) => ({
    maxBytes: TOOL_OUTPUT_SPILL_BYTES,
    maxLines: TOOL_OUTPUT_SPILL_LINES,
    ...(confidential ? { suppressIncomplete: true } : {
      spillPath: join(tmpdir(), `nolo-stream-${randomUUID()}${suffix}.log`),
      spillRetention: "promote" as const,
      spillWorkspaceRoot: args.workspaceRoot,
    }),
  });
  let stdoutIncomplete: string | undefined;
  let stderrIncomplete: string | undefined;
  const stdoutCapture = stdoutPromiseResult(
    readNodeStream(proc.stdout, captureOptions(""), {
      stopSignal: captureCutoff.signal,
      onIncomplete: (reason) => { stdoutIncomplete = reason; },
    }),
  ).then((result) => ({ ...result, value: confidential ? confidential.redact(result.value) : result.value, error: result.error || stdoutIncomplete }));
  const stderrCapture = stdoutPromiseResult(
    readNodeStream(proc.stderr, captureOptions("-stderr"), {
      stopSignal: captureCutoff.signal,
      onIncomplete: (reason) => { stderrIncomplete = reason; },
    }),
  ).then((result) => ({ ...result, value: confidential ? confidential.redact(result.value) : result.value, error: result.error || stderrIncomplete }));
  // A fixed post-exit grace preserves short inherited-pipe drains (including
  // the 600ms regression) without imposing a runtime limit on a live process.
  // This is the single completion gate for foreground and detached results.
  const exitPromise = processExitPromise.then(async (code) => {
    const drainTimer = setTimeout(() => captureCutoff.abort(), 2000);
    try {
      await Promise.all([stdoutCapture, stderrCapture]);
      return code;
    } finally {
      clearTimeout(drainTimer);
    }
  });
  let processExited = false;
  let terminationReason: "timeout" | "abort" | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let forceKillTimer: ReturnType<typeof setTimeout> | undefined;
  const cleanupTerminationTimers = () => {
    if (timeout) clearTimeout(timeout);
    if (forceKillTimer) clearTimeout(forceKillTimer);
  };
  const killChild = (signal: NodeJS.Signals) => {
    if (detached && typeof proc.pid === "number") {
      try {
        process.kill(-proc.pid, signal);
        return;
      } catch {
        // Fall through to killing the immediate child.
      }
    }
    try {
      proc.kill(signal);
    } catch {
      // The command may have exited after the race winner was decided.
    }
  };
  // Clear execution timers on real exit, not on capture/drain completion.
  // A descendant holding a pipe open must not turn a natural exit into a timeout.
  const onProcessExit = () => {
    processExited = true;
    cleanupTerminationTimers();
    detachSignalCleanup();
  };
  proc.once("exit", onProcessExit);
  proc.once("error", onProcessExit);
  const terminate = (reason: "timeout" | "abort") => {
    if (processExited || terminationReason) return;
    terminationReason = reason;
    if (timeout) clearTimeout(timeout);
    killChild("SIGTERM");
    forceKillTimer = setTimeout(() => {
      if (!processExited) killChild("SIGKILL");
    }, 500);
  };
  let detachTimer: ReturnType<typeof setTimeout> | undefined;
  const timeoutResult = Symbol("timeout");
  const abortResult = Symbol("abort");
  const detachResult = Symbol("detach");

  let abortListener: (() => void) | undefined;
  const abortPromise = args.abortSignal
    ? new Promise<typeof abortResult>((resolveAbort) => {
        if (args.abortSignal!.aborted) {
          resolveAbort(abortResult);
          return;
        }
        abortListener = () => {
          terminate("abort");
          resolveAbort(abortResult);
        };
        args.abortSignal!.addEventListener("abort", abortListener, { once: true });
      })
    : null;

  const effectiveDetachMs = resolveDetachMs(args.detachMs);
  const detachPromise = new Promise<typeof detachResult>((resolveDetach) => {
    detachTimer = setTimeout(() => resolveDetach(detachResult), effectiveDetachMs);
  });

  // One deadline from spawn, retained across detach. It owns termination;
  // the foreground race only selects the return shape, never sends a second TERM.
  const exitOrTimeoutPromise = timeoutMs
    ? Promise.race([
        exitPromise,
        new Promise<typeof timeoutResult | typeof abortResult>((resolveTimeout) => {
          timeout = setTimeout(() => {
            if (processExited) return;
            const aborted = args.abortSignal?.aborted === true;
            terminate(aborted ? "abort" : "timeout");
            resolveTimeout(aborted ? abortResult : timeoutResult);
          }, Math.max(0, timeoutMs - (Date.now() - spawnedAt)));
        }),
      ])
    : exitPromise;

  const raceCandidates: Promise<number | typeof timeoutResult | typeof abortResult | typeof detachResult>[] = [
    exitOrTimeoutPromise,
    detachPromise,
  ];
  if (abortPromise) {
    raceCandidates.push(abortPromise);
  }

  let raceWinner: number | typeof timeoutResult | typeof abortResult | typeof detachResult;
  try {
    raceWinner = await Promise.race(raceCandidates);
  } catch (error) {
    cleanupTerminationTimers();
    if (detachTimer) clearTimeout(detachTimer);
    if (abortListener && args.abortSignal) {
      args.abortSignal.removeEventListener("abort", abortListener);
    }
    // Spawn/mid-run error: a pre-registered envelope must not outlive a
    // command that never became a background task. No-op when registration
    // was skipped (pid-less spawn failure).
    if (typeof proc.pid === "number") {
      registry.remove(proc.pid);
    }
    if (isSpawnFailureError(error)) {
      return spawnFailedCommandResult(error, args.outputLimit);
    }
    throw error;
  }
  if (detachTimer) clearTimeout(detachTimer);
  if (abortListener && args.abortSignal) {
    args.abortSignal.removeEventListener("abort", abortListener);
  }

  const aborted = raceWinner === abortResult || (
    raceWinner === timeoutResult && args.abortSignal?.aborted === true
  );
  const timedOut = raceWinner === timeoutResult && !aborted;
  const detachedProcess = raceWinner === detachResult;

  if (timedOut || aborted) {
    terminate(aborted ? "abort" : "timeout");
    try {
      await exitPromise;
    } catch {
      // The error is handled via the timedOut / aborted return shape.
    } finally {
      cleanupTerminationTimers();
    }
  }

  if (detachedProcess) {
    exitPromise.catch(() => {});
    const pid = typeof proc.pid === "number" ? proc.pid : 0;
    const pgid = pid;
    // Same-process promotion (§12.1 item 2): reuse the envelope pre-registered
    // at spawn time — same taskId, same record, never a re-execution. The
    // add() fallback preserves the old "a record always exists after detach"
    // guarantee only for the pid-less-spawn path where pre-registration was
    // skipped; it cannot duplicate an existing record because promote()
    // already returned in that case.
    const promoted = registry.promote(pid);
    const envelope = promoted
      ?? registry.add({
        pid,
        pgid,
        command: args.command.join(" "),
        label,
        promoted: true,
        owner: args.owner ?? null,
      });
    const taskId = envelope.taskId;
    // Capture completes on EOF or the post-exit grace cutoff. Late close cannot
    // publish again or mutate the frozen capsule; the gate settles exactly once.
    void exitPromise.then(() => {
      detachSignalCleanup();
      const exitCode = terminationReason === "abort" ? 130
        : terminationReason === "timeout" ? 124 : (proc.exitCode ?? 1);
      void (async () => {
        const [stdoutResult, stderrResult] = await Promise.all([
          stdoutCapture,
          stderrCapture,
        ]);
        const stdout = stdoutResult.value;
        const stderr = stderrResult.value;
        let capsule: ProcessTaskResultCapsule | undefined;
        const terminalStderr = terminationReason === "abort"
          ? `${stderr.trim() ? `${stderr.trim()}\n` : ""}command aborted by signal\n`
          : terminationReason === "timeout"
            ? `${stderr.trim() ? `${stderr.trim()}\n` : ""}command timed out after ${timeoutMs}ms\n`
            : stderr;
        try {
          capsule = buildProcessTaskResultCapsule({
            stdout,
            stderr: terminalStderr,
            exitCode,
            // Duration is measured from the registry envelope's startedAt
            // (spawn moment), not from the detach moment.
            startedAt: envelope.startedAt,
            workspaceRoot: args.workspaceRoot,
            captureError: [stdoutResult.error, stderrResult.error]
              .filter(Boolean)
              .join("; "),
          });
        } catch {
          // Fail-open: a missing capsule beats a missed terminal event.
        }
        registry.markExited(pid, exitCode, capsule, taskId);
      })();
    }, () => {});
    const immediate = effectiveDetachMs === 0;
    const reason = immediate
      ? `command looks long-running; moved to background immediately (pid=${pid}, label=${label})`
      : `command detached to background after ${effectiveDetachMs}ms (pid=${pid}, label=${label})`;
    return {
      stdout: "",
      stderr: `${reason}\nUse listProcesses to inspect or stop it.`,
      exitCode: 0,
      timedOut: false,
      detached: true,
      pid,
      label,
      taskId,
      content: JSON.stringify({
        detached: true,
        pid,
        label,
        taskId,
        status: "running",
        ...(immediate ? { reason: "long-running-command" } : {}),
        // 近场行动约束：这条回执正好出现在模型决定「继续还是收尾」的位置。
        // 同类规则在静态提示词里已重复 5 处（并行块/工具描述/工具指引/回复准则），
        // 但都沉在数万 token 之前，容易被「回执已收到、先汇报」的局部惯性盖过。
        turnAction:
          "This task is tracked. Do NOT end this turn to wait if any other independent authorized work remains — invoke tools for it now. End the turn only when no independent work is left.",
      }),
    };
  }

  const [stdoutCaptureResult, stderrCaptureResult] = await Promise.all([
    stdoutCapture,
    stderrCapture,
  ]);
  const stdout = stdoutCaptureResult.value;
  const streamCaptureError = [stdoutCaptureResult.error, stderrCaptureResult.error]
    .filter(Boolean)
    .join("; ");
  const rawStderr = streamCaptureError
    ? `${stderrCaptureResult.value}\n[${streamCaptureError}]\n`
    : stderrCaptureResult.value;
  const exitCode = aborted ? 130 : timedOut ? 124 : Number(raceWinner);
  // Grace GC: the command ended before detach promotion, so drop the
  // pre-registered envelope ("不留痕是结果"). No-op after promotion; the
  // foreground return shape below is unchanged (hard requirement).
  if (typeof proc.pid === "number") {
    registry.completeTransient(proc.pid, exitCode);
  }
  const stderr = aborted
    ? `${rawStderr.trim() ? `${rawStderr.trim()}\n` : ""}command aborted by signal\n`
    : timedOut
      ? `${rawStderr.trim() ? `${rawStderr.trim()}\n` : ""}command timed out after ${timeoutMs ?? "unknown"}ms\n`
      : rawStderr;
  return {
    stdout,
    stderr,
    exitCode,
    timedOut,
    aborted,
    content: truncateToolOutput(
      [
        stdout.trim() ? `stdout:\n${stdout.trim()}` : "",
        stderr.trim() ? `stderr:\n${stderr.trim()}` : "",
        `exitCode: ${exitCode}`,
      ].filter(Boolean).join("\n\n"),
      args.outputLimit,
      {
        toolName: "execShell",
        workspaceRoot: args.workspaceRoot,
      },
    ),
  };
}
