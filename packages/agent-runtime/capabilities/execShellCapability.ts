import { createHash } from "node:crypto";
import type { AgentRuntimeToolResult } from "../hostAdapter";
import {
  IMMEDIATE_DETACH_SLEEP_THRESHOLD_SECONDS,
  isImmediateDetachShellCommand,
  pureWaitSleepSeconds,
  resolveShellCommandArg,
} from "../shellCommandPolicy";
import { detectExecShellSynchronousWarnings } from "../execShellCompletionWarnings";
import {
  buildWorkspaceShellPlan,
  findWorkspaceShellEscapeToken,
  buildWorkspaceShellEscapeBlockedResult,
  extractActivity,
  extractInteractiveGhAuthCommand,
  buildInteractiveCommandBlockedResult,
  resolveExecShellTimeoutMs,
  runWorkspaceCommand,
} from "../workspaceShell";
import type { CapabilityExecutionContext, ExecutableCapability, OpenAiCompatibleTool } from "./capability";
import type { ProcessOwner } from "../processOwnership";

export interface ExecShellInput {
  command: string;
  shell?: unknown;
  login?: boolean;
  activity?: unknown;
  input?: unknown;
  /**
   * Immediately detach into a tracked background task (P1 reliable async
   * entry): no 120s synchronous wait, returns {detached: true, taskId}, and
   * the terminal transition resumes the parent conversation with a bounded
   * result capsule. Default false.
   */
  background?: boolean;
  /**
   * Human-readable label for the background task (task list + completion
   * notice). Defaults to deriveLabel(command) — the first command word
   * (plus a bare subcommand word), e.g. `nolo machine status …` → "nolo machine".
   * Pass an explicit label for long combined commands.
   */
  label?: string;
  /**
   * Optional model-chosen command timeout in seconds (clamped to the host
   * ceiling). When set without `background: true`, the command waits
   * synchronously up to this duration instead of detaching early.
   */
  timeout_s?: number;
  [key: string]: unknown;
}

/** Windows 专属说明只在 win32 注入：Linux/macOS 上这段不可执行，每轮都在为用不上的环境付费。
 *  平台是会话期常量，不会破坏前缀缓存的逐字节稳定性。 */
const WINDOWS_SHELL_NOTE = process.platform === "win32"
  ? ` On Windows the runtime prefers pwsh (PowerShell 7+): it is resolved first (PATH, then the WindowsApps alias), and powershell.exe 5.1 is only a fallback when pwsh is absent. Before the first shell call on a new host, use only syntax common to pwsh (7), powershell5 and cmd (no %VAR%, no &&/|| unless pwsh is confirmed); then read metadata.shellKind from each result — "pwsh" supports '&&'/'||' and $PSStyle, "powershell5" does not (join with ';' or split calls). Match the syntax to the kind you actually got; never assume the version. Avoid nested powershell -Command / cmd /c quote-escaping, pass -Encoding UTF8 when reading UTF-8 files on powershell5, and batch independent read-only checks into one script or parallel calls instead of serial 1-command turns.`
  : "";

export function buildExecShellToolDefinition(toolName = "execShell"): OpenAiCompatibleTool {
  return {
    type: "function",
    function: {
      name: toolName,
      description:
        `Execute a shell command from the workspace root. Chain with '&&'; never cd guessed paths.${WINDOWS_SHELL_NOTE} ` +
        `Sync waits <=120s (exitCode=done). Long jobs (sleep over ${IMMEDIATE_DETACH_SLEEP_THRESHOLD_SECONDS}s) auto-detach; use launchProcess for servers, background:true for finite jobs (no bare sleep — pure sleep+echo waits are REFUSED outright; agent runs/tasks auto-resume this conversation on terminal, so end the turn instead of polling). Only detached:true+taskId auto-resumes (taskId!=path; readFile only for overflow; never rerun for output; &/nohup/disown untracked).`,
      parameters: {
        type: "object",
        properties: {
          command: {
            type: "string",
            description: "Non-empty shell command.",
          },
          cmd: {
            type: "string",
            description: "Alias for command.",
          },
          background: {
            type: "boolean",
            description:
              "Detach finite job into tracked task (resumes on exit; default false; servers use launchProcess).",
          },
          label: {
            type: "string",
            description: "Background task label.",
          },
          timeout_s: {
            type: "number",
            description:
              "Sync timeout in seconds (host-capped; ignored if detached).",
          },
        },
      },
    },
  };
}

export function normalizeExecShellInput(input: unknown): ExecShellInput {
  if (input === null || input === undefined) {
    throw new Error("execShell requires a non-empty command.");
  }

  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) {
      throw new Error("execShell requires a non-empty command.");
    }
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (parsed && typeof parsed === "object") {
          return normalizeExecShellInput(parsed);
        }
      } catch {
        // Not valid JSON, treat as raw command string
      }
    }
    return { command: trimmed };
  }

  if (typeof input === "object") {
    const record = input as Record<string, unknown>;
    let rawCommand = resolveShellCommandArg(record);
    if (typeof rawCommand !== "string" || !rawCommand.trim()) {
      const fallback = record.command ?? record.cmd;
      if (typeof fallback === "string" && fallback.trim()) {
        rawCommand = fallback;
      }
    }
    const command = typeof rawCommand === "string" ? rawCommand.trim() : "";
    if (!command) {
      throw new Error("execShell requires a non-empty command.");
    }
    const activity = extractActivity(record);
    const background = record.background === true
      || (typeof record.background === "string" && record.background.trim().toLowerCase() === "true");
    const login = typeof record.login === "boolean"
      ? record.login
      : typeof record.login === "string"
        ? record.login.trim().toLowerCase() === "true"
        : undefined;
    const rawTimeoutS = typeof record.timeout_s === "number"
      ? record.timeout_s
      : typeof record.timeout_s === "string" && record.timeout_s.trim() !== ""
        ? Number(record.timeout_s)
        : undefined;
    const timeout_s = typeof rawTimeoutS === "number" && Number.isFinite(rawTimeoutS) && rawTimeoutS > 0
      ? rawTimeoutS
      : undefined;
    return {
      command,
      ...(record.shell !== undefined ? { shell: record.shell } : {}),
      ...(login !== undefined ? { login } : {}),
      ...(activity ? { activity } : {}),
      ...(record.input !== undefined ? { input: record.input } : {}),
      ...(background ? { background: true } : {}),
      ...(typeof record.label === "string" && record.label.trim()
        ? { label: record.label.trim() }
        : {}),
      ...(timeout_s !== undefined ? { timeout_s } : {}),
    };
  }

  throw new Error("execShell requires a non-empty command.");
}

/** Exact normalized execution binding. Environment values stay host-local (digest only). */

export const DEFAULT_MAX_EXEC_SHELL_TIMEOUT_MS = 30 * 60 * 1000;
export const MAX_SAFE_TIMEOUT_MS = 2_147_483_647;

/**
 * Resolves the effective command timeout when the model optionally passes
 * `timeout_s`, enforcing the host ceiling so untrusted requests cannot exceed
 * host or ephemeral-sandbox bounds.
 */
export function resolveModelRequestedExecShellTimeoutMs(args: {
  requestedTimeoutS?: number;
  baseTimeoutMs?: number;
  maxCommandTimeoutMs?: number;
  disableBackgroundDetach?: boolean;
}): number | undefined {
  if (
    typeof args.requestedTimeoutS !== "number" ||
    !Number.isFinite(args.requestedTimeoutS) ||
    args.requestedTimeoutS <= 0
  ) {
    return args.baseTimeoutMs;
  }
  const requestedMs = Math.min(
    MAX_SAFE_TIMEOUT_MS,
    Math.max(1, Math.round(args.requestedTimeoutS * 1000)),
  );
  const explicitCeiling =
    typeof args.maxCommandTimeoutMs === "number" &&
    Number.isFinite(args.maxCommandTimeoutMs) &&
    args.maxCommandTimeoutMs > 0
      ? Math.min(MAX_SAFE_TIMEOUT_MS, Math.round(args.maxCommandTimeoutMs))
      : undefined;
  const safeBaseMs =
    typeof args.baseTimeoutMs === "number" &&
    Number.isFinite(args.baseTimeoutMs) &&
    args.baseTimeoutMs > 0
      ? Math.min(MAX_SAFE_TIMEOUT_MS, Math.round(args.baseTimeoutMs))
      : undefined;
  const ceilingMs = explicitCeiling !== undefined
    ? explicitCeiling
    : args.disableBackgroundDetach && safeBaseMs !== undefined
      ? safeBaseMs
      : Math.min(MAX_SAFE_TIMEOUT_MS, Math.max(DEFAULT_MAX_EXEC_SHELL_TIMEOUT_MS, safeBaseMs ?? 0));
  return Math.min(requestedMs, ceilingMs);
}

export function execShellExecutionBinding(input: unknown, ctx: CapabilityExecutionContext): string {
  return JSON.stringify({ input, workspaceRoot: ctx.workspaceRoot || process.cwd(),
    commandTimeoutMs: ctx.commandTimeoutMs, maxCommandTimeoutMs: ctx.maxCommandTimeoutMs, commandOutputLimit: ctx.commandOutputLimit,
    commandPrefix: ctx.commandPrefix, restrictToWorkspace: ctx.restrictToWorkspace,
    detachMs: ctx.detachMs, disableBackgroundDetach: ctx.disableBackgroundDetach, owner: ctx.owner, confirmed: ctx.confirmed,
    enableDestructiveShellGuard: ctx.enableDestructiveShellGuard,
    blockDestructiveWithoutConfirmation: ctx.blockDestructiveWithoutConfirmation,
    ...(ctx.deniedEnvVars && ctx.deniedEnvVars.length > 0
      ? { deniedEnvVars: [...new Set(ctx.deniedEnvVars)].sort() }
      : {}),
    envDigest: createHash("sha256").update(JSON.stringify(process.env)).digest("hex") });
}

export const execShellCapability: ExecutableCapability<ExecShellInput, AgentRuntimeToolResult> = {
  name: "execShell",

  getToolDefinition(toolName = "execShell"): OpenAiCompatibleTool {
    return buildExecShellToolDefinition(toolName);
  },

  normalizeInput(input: unknown): ExecShellInput {
    return normalizeExecShellInput(input);
  },

  async invoke(
    ctx: CapabilityExecutionContext,
    normalized: ExecShellInput,
  ): Promise<AgentRuntimeToolResult> {
    const workspaceRoot = ctx.workspaceRoot || process.cwd();
    const command = normalized.command;

    if (ctx.restrictToWorkspace) {
      const escapeToken = findWorkspaceShellEscapeToken(command);
      if (escapeToken) {
        return buildWorkspaceShellEscapeBlockedResult({ command, token: escapeToken });
      }
    }

    const interactiveAuthCommand = extractInteractiveGhAuthCommand(command);
    if (interactiveAuthCommand) {
      const blocked = buildInteractiveCommandBlockedResult(interactiveAuthCommand);
      return {
        ...blocked,
        metadata: {
          ...blocked.metadata,
          ...(normalized.activity ? { activity: normalized.activity } : {}),
        },
      };
    }

    // Pure wait loops (`sleep 90`, `sleep 90; echo waited`) are refused:
    // they only manufacture a detached completion per poll and taught the
    // model to wait-review9, 10, ... forever. Agent runs and tracked tasks
    // already resume this conversation on terminal; other work should use
    // `background: true` probes, never a bare sleep. Short pacing sleeps
    // (<= threshold) and sleeps chained with real work stay allowed.
    const pureWaitSeconds = pureWaitSleepSeconds({ command });
    if (
      pureWaitSeconds !== null &&
      (pureWaitSeconds === Number.POSITIVE_INFINITY ||
        pureWaitSeconds > IMMEDIATE_DETACH_SLEEP_THRESHOLD_SECONDS) &&
      ctx.disableBackgroundDetach !== true
    ) {
      return {
        content:
          `Refused pure-wait command \`${command}\`: sleeping does not wait for anything. ` +
          `Agent runs and tracked background tasks wake this conversation automatically on completion — ` +
          `end the turn and let the terminal wake resume it. For external waits use \`execShell(background: true)\` probes ` +
          `and continue independent work; never poll with sleep.`,
        metadata: {
          command,
          exitCode: 1,
          timedOut: false,
          resolvedShell: "unknown" as const,
          pureWaitRefused: true,
        },
      };
    }

    const shellPlan = buildWorkspaceShellPlan({
      toolName: "execShell",
      command,
      shell: normalized.shell,
      ...(typeof normalized.login === "boolean" ? { login: normalized.login } : {}),
    });

    // P1 reliable async entry: background:true skips the synchronous wait
    // entirely (detachMs 0 → immediate promotion through the existing
    // registry.add → promote() → terminal completion-turn path). Explicit
    // request wins over the smart-detach heuristic.
    // Ephemeral web-hosted sandboxes opt out (`disableBackgroundDetach: true`)
    // so long-running commands cannot escape timeout/abort into orphaned background jobs.
    const background = ctx.disableBackgroundDetach === true ? false : normalized.background === true;
    const baseTimeoutMs = resolveExecShellTimeoutMs(ctx.commandTimeoutMs);
    const effectiveTimeoutMs = resolveModelRequestedExecShellTimeoutMs({
      requestedTimeoutS: normalized.timeout_s,
      baseTimeoutMs,
      maxCommandTimeoutMs: ctx.maxCommandTimeoutMs,
      disableBackgroundDetach: ctx.disableBackgroundDetach === true,
    });
    const hasModelTimeout = normalized.timeout_s !== undefined && effectiveTimeoutMs !== undefined;

    const executionArgs = {
      workspaceRoot,
      command: shellPlan.argv,
      timeoutMs: effectiveTimeoutMs,
      outputLimit: ctx.commandOutputLimit,
      commandPrefix: ctx.commandPrefix,
      abortSignal: ctx.abortSignal,
      detachMs: ctx.disableBackgroundDetach === true
        ? Math.min(MAX_SAFE_TIMEOUT_MS, Math.max((effectiveTimeoutMs ?? 30_000) + 60_000, 120_000))
        : background
          ? 0
          : isImmediateDetachShellCommand({ command })
            ? 0
            : hasModelTimeout
              ? Math.min(MAX_SAFE_TIMEOUT_MS, effectiveTimeoutMs + 60_000)
              : ctx.detachMs,
      stdin: typeof normalized.input === "string" ? normalized.input : undefined,
      label: typeof normalized.label === "string" ? normalized.label : undefined,
      // Ownership of the turn that invoked this command: an auto-detached
      // command keeps its parent dialog so its terminal can resume that
      // conversation (see processOwnership.ts). Absent ctx.owner = unowned.
      owner: (ctx.owner as ProcessOwner | null | undefined) ?? null,
      ...(ctx.deniedEnvVars && ctx.deniedEnvVars.length > 0
        ? { deniedEnvVars: ctx.deniedEnvVars }
        : {}),
    };
    const authority = ctx.execShellApproval;
    if (authority) {
      const binding = execShellExecutionBinding(normalized, ctx);
      const payload = JSON.stringify({ binding, executionArgs });
      const signal = ctx.abortSignal;
      const consume = authority.consume;
      const ticket = await authority.request(payload);
      if (ctx.execShellApproval !== authority || ctx.abortSignal !== signal || signal?.aborted ||
          execShellExecutionBinding(normalized, ctx) !== binding ||
          JSON.stringify({ binding, executionArgs }) !== payload) {
        throw new Error("Shell approval final input changed");
      }
      // No await or mutable hook between synchronous consume/revocation check and spawn.
      if (authority.consume !== consume) throw new Error("Shell approval authority changed");
      consume.call(authority, ticket, payload);
    }
    const result = await runWorkspaceCommand(executionArgs);

    // P0 same-shape warnings: only for synchronous completions (a detached or
    // spawn-failed call never reached the "looks async but is not" confusion
    // this guardrail exists for). Warn-only: the command is never rewritten.
    // The resolved shell is passed through so shell-specific operators are
    // read correctly (PowerShell's lone `&` is a call operator, not
    // backgrounding).
    const warnings = result.detached || result.spawnFailed
      ? []
      : detectExecShellSynchronousWarnings(command, {
          resolvedShell: shellPlan.resolvedShell,
        });

    return {
      content: warnings.length > 0
        ? [result.content, ...warnings.map((warning) => warning.message)].join("\n\n")
        : result.content,
      metadata: {
        command,
        exitCode: result.exitCode,
        timedOut: result.timedOut,
        resolvedShell: shellPlan.resolvedShell,
        ...(shellPlan.shellKind ? { shellKind: shellPlan.shellKind } : {}),
        ...(result.aborted ? { aborted: true } : {}),
        ...(result.detached
          ? {
              detached: true,
              pid: result.pid,
              label: result.label,
              // Phase 0: stable taskId from the pre-registered Execution
              // Envelope (additive; existing detached fields untouched).
              taskId: result.taskId,
              status: "running" as const,
              // P0 machine-readable execution state: an explicit positive
              // signal instead of requiring the model to infer "not detached"
              // from absence. Mirrors the real lifecycle contract.
              executionState: "detached" as const,
              trackedBackgroundTask: true,
              completionNotification: "terminal-resume" as const,
            }
          : {
              // P0 machine-readable execution state: the command already
              // finished inside the synchronous window; no background task
              // exists, so no completion notification will ever arrive.
              executionState: "synchronous-complete" as const,
              trackedBackgroundTask: false,
              completionNotification: "none" as const,
            }),
        ...(normalized.activity ? { activity: normalized.activity } : {}),
      },
    };
  },
};
