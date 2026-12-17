import { existsSync } from "node:fs";
import { stripForgedConfirmationArgs } from "./envelopeExecutionGate";
import { createHash } from "node:crypto";
import { AGENTS_MD_CANDIDATES } from "./agentsMd";
import { formatToolMessageContent } from "./providerMessageProjection";
import { sanitizeToolOutputText } from "./toolOutputSanitizer";
import { scrubSecrets } from "./secretScrubber";
import { TOOL_OUTPUT_SPILL_BYTES, TOOL_OUTPUT_SPILL_LINES } from "./toolOutputSpillProjection";
import { countLines } from "./toolSpillStore";
import { formatImageSummary } from "./imageSummary";
import { readLocalImage } from "./readImage";
import { renderVisualPage, visualRendererCapability } from "./visualRenderer.node";
import { captureHostWindow } from "./hostWindowCapture";
import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { spawn as spawnChildProcess } from "node:child_process";

import { toErrorMessage } from "core/errorMessage";
import { projectRunResultRead } from "./runResultReadProjection";
import { isRecord } from "core/isRecord";
import {
  filterRetainedLedgerRecords,
  isLineRangeCovered,
  type LedgerEntry,
} from "core/readRangeLedger";
import { asOptionalFiniteNumber } from "core/optionalNumber";
import { asOptionalTrimmedString } from "core/optionalString";
import { asRecordOrEmpty } from "core/recordOrEmpty";
import { asTrimmedNonEmptyStringArray } from "core/stringArray";
import { asTrimmedString } from "core/trimmedString";
import { PROJECT_INSTRUCTION_MAX_BYTES, PROJECT_INSTRUCTION_MAX_CHARS, resolveHistoricalToolContentCap } from "../ai/agent/toolOutputPolicy";
import type {
  AgentRuntimeToolCallInput,
  AgentRuntimeToolResult,
} from "./hostAdapter";
import type { PermissionRequest } from "./actionGate";
import { createGlob, resolveExecutableOnPath } from "./runtimeCompat";
import { searchFileTextMatches } from "./fileTextSearch";
// Root-.gitignore reader shared with fileTextSearch's JS fallback. The local
// wrappers below keep the historical call sites unchanged; this module is the
// single source of truth for the best-effort ignore subset (see gitignore.ts).
import { hasRootGitignore as readHasRootGitignore, readRootGitignorePatterns as readRootGitignorePatternList } from "./gitignore";

async function hasRootGitignore(workspaceRoot: string): Promise<boolean> {
  return readHasRootGitignore(workspaceRoot);
}

async function readRootGitignorePatterns(workspaceRoot: string): Promise<string[]> {
  return readRootGitignorePatternList(workspaceRoot);
}
import { getProcessRegistry, toProcessTaskView } from "./processRegistry";
import { buildProcessTaskResultCapsule, type ProcessTaskResultCapsule } from "./processTaskResult";
import { readProcessOwner } from "./processOwnership";
import {
  formatTaskLogsContent,
  runTaskLogs,
  runTaskStop,
  runTaskWait,
  runTasks,
} from "./processTaskTools";
import {
  compileProcessOutputPattern,
  createLaunchProcessStreamCapture,
  createProcessLiveOutput,
  LAUNCH_PROCESS_STREAM_CAPTURE_MAX_CHARS,
  LAUNCH_PROCESS_STREAM_RING_CHARS,
  runReadProcessOutput,
  waitForProcessReady,
  type LaunchProcessStreamCapture,
  type LinearRegex,
} from "./processOutput";

type LocalWorkspaceToolArgs = {
  workspaceRoot: string;
  commandTimeoutMs?: number;
  maxCommandTimeoutMs?: number;
  commandOutputLimit?: number;
  commandPrefix?: string[];
  /**
   * Prefix applied to `execShell` ONLY (e.g. the bwrap sandbox argv from
   * sandboxCommandPrefix.ts). Kept separate from `commandPrefix` on purpose:
   * `commandPrefix` also feeds `launchProcess`, and a long-running dev server
   * must NOT inherit a prefix that unshares the network namespace.
   *
   * Composed as [...execShellCommandPrefix, ...commandPrefix] so the sandbox
   * wrapper stays outermost.
   */
  execShellCommandPrefix?: string[];
  deniedEnvVars?: readonly string[];
  restrictShellToWorkspace?: boolean;
  /**
   * Optional confirmation callback for file tools that resolve to a path
   * OUTSIDE the workspace root (e.g. a macOS screenshot under /var/folders).
   *
   * When provided (interactive TUI), an external-path read/edit/write/glob/
   * list/search triggers this callback BEFORE execution; the action runs only
   * if it returns true. When absent (non-interactive CLI / machine dispatch),
   * external paths are ALLOWED to proceed — hard-blocking them with no
   * confirmation channel only stalls the agent turn while the model retries
   * the same path. This mirrors the destructive-shell guard's contract.
   *
   * Reuses the PermissionRequest shape; the confirm dialog renders title,
   * body and command (the exact external path) verbatim.
   */
  confirmExternalFileAccess?: (request: PermissionRequest) => Promise<boolean>;
  /**
   * Opt out of the readFile dedup ledger (M3 isolation for the machine
   * tool-invocation route): a long-lived daemon must not dedup reads across
   * server sessions. Omit (default) for the TUI/host path — the ledger is
   * created internally per executor map.
   */
  readFileNoLedger?: boolean;
  /** Strict workspace consumers do not inherit the runtime-owned external spill exception. */
  denyExternalReadSpills?: boolean;
  abortSignal?: AbortSignal;
  detachMs?: number;
  disableBackgroundDetach?: boolean;
  /** Optional override for rg resolution (tests / hosts without PATH binaries). */
  resolveRipgrepBinary?: () => string | null;
  /** Optional override for grep resolution (tests / hosts without PATH binaries). */
  resolveGrepBinary?: () => string | null;
};

const DEFAULT_LOCAL_API_ORIGIN = "http://127.0.0.1:38123";

/**
 * Globs that the local/Cursor search primitive ALWAYS excludes from search
 * results, even when `includeIgnored: true`: runtime/VC infrastructure
 * (.git/.nolo/node_modules — the historical primitive-level defaults) plus
 * build/generated artifacts. internalSearchWorkspace passes this list as its
 * explicit caller policy (the generic primitive ships no defaults of its
 * own), so these exclusions survive empty .gitignore files and
 * includeIgnored.
 *
 * Internal: only consumed by the Cursor `internalSearchWorkspace` primitive.
 * Not part of any public tool schema.
 */
import { ALWAYS_EXCLUDED_GLOBS } from "./workspaceSearchPolicy";
export { ALWAYS_EXCLUDED_GLOBS } from "./workspaceSearchPolicy";


import {
  type ActivityRef,
  type ToolActivityAction,
  type ToolActivityPhase,
  type ActivityPlan,
  type ToolActivity,
  extractActivity,
  tokenizeShellPrefix,
  buildWorkspaceShellCommand,
  findWorkspaceShellEscapeToken,
  buildWorkspaceShellEscapeBlockedResult,
  extractInteractiveGhAuthCommand,
  buildInteractiveCommandBlockedResult,
  resolveExecShellTimeoutMs,
  resolveDetachMs,
  truncateToolOutput,
  readNodeStream,
  waitForNodeProcessExit,
  deriveLabel,
  isSpawnFailureError,
  spawnFailedCommandResult,
  type WorkspaceExecResult,
  runWorkspaceCommand,
  getShellChildEnvironment,
  workspaceChildEnv,
} from "./workspaceShell";
import {
  getActiveRedLineTargets,
  getDialogRedLineTargets,
} from "../ai/context/redLineLedger";
import "./redLineScope.node";

export {
  type ActivityRef,
  type ToolActivityAction,
  type ToolActivityPhase,
  type ActivityPlan,
  type ToolActivity,
  extractActivity,
  extractInteractiveGhAuthCommand,
  buildInteractiveCommandBlockedResult,
  resolveExecShellTimeoutMs,
  resolveDetachMs,
  type WorkspaceExecResult,
  runWorkspaceCommand,
};

type WorkspaceFileArgs = {
  action?: unknown;
  raw?: unknown;
  files?: unknown;
  force?: unknown;
  path?: unknown;
  file_path?: unknown;
  filePath?: unknown;
  filename?: unknown;
  file?: unknown;
  content?: unknown;
  oldText?: unknown;
  newText?: unknown;
  expectedReplacements?: unknown;
  maxDepth?: unknown;
  entryType?: unknown;
  lines?: unknown;
  query?: unknown;
  pattern?: unknown;
  glob?: unknown;
  exclude?: unknown;
  maxResults?: unknown;
  includeIgnored?: unknown;
  literal?: unknown;
  caseSensitive?: unknown;
  contextLines?: unknown;
  command?: unknown;
  cmd?: unknown;
  branch?: unknown;
  paths?: unknown;
  message?: unknown;
  staged?: unknown;
  baseUrl?: unknown;
  base?: unknown;
  waitSelector?: unknown;
  scrollSelector?: unknown;
  focusSelector?: unknown;
  expectText?: unknown;
  screenshotPath?: unknown;
  metricsPath?: unknown;
  shell?: unknown;
  _activity?: unknown;
};

import {
  type OpenAiCompatibleTool,
  WORKSPACE_TOOL_NAMES,
  SHELL_TOOL_NAMES,
  WORKSPACE_TOOL_NAME_SET,
  buildWorkspaceToolDefinition,
  filterDeclaredWorkspaceToolNames,
} from "./localWorkspaceToolDefs";
import { isImmediateDetachShellCommand } from "./shellCommandPolicy";
import { invokeCapability } from "./capabilities";
import { resolveNoloStateDir } from "./noloStateDir";
import {
  ensureGuardApprovedDirectory,
  isPathInsideRoot,
  readGuardApprovedFile,
  resolveWorkspaceSafePath,
  workspacePathGuardError,
  writeGuardApprovedBinaryFile,
  writeGuardApprovedFile,
  type WorkspacePathGuardSuccess,
} from "./workspacePathGuard";


function readTrimmedString(value: unknown): string | undefined {
  return asOptionalTrimmedString(value);
}

function readBoolean(parsed: Record<string, unknown>, key: string): boolean | undefined {
  const val = parsed[key];
  if (typeof val === "boolean") return val;
  if (typeof val === "string") {
    const lower = val.trim().toLowerCase();
    if (lower === "true") return true;
    if (lower === "false") return false;
  }
  return undefined;
}

export function buildLocalWorkspaceToolset(args: {
  declaredToolNames?: string[];
  exposeShellTools?: boolean;
  useDeclaredToolNamesOnly?: boolean;
}) {
  const exposeShellTools = args.exposeShellTools === true;
  if (args.useDeclaredToolNamesOnly) {
    const toolNames = new Set(filterDeclaredWorkspaceToolNames({
      toolNames: args.declaredToolNames,
      exposeShellTools,
    }));
    return {
      toolNames: [...toolNames],
      exposeShellTools,
    };
  }
  // DEFAULT_LOCAL_CODING_TOOL_NAMES 兜底已删除：代码工具现在走显式能力包
  // （code pack）或 declaredToolNames 声明。CLI 端 resolveCliEffectiveEnabledPacks
  // 对 enabledPacks 为空的 agent 默认补 code 包；桌面端绑文件夹时自动补。
  // 这里的工具集 = declared 匹配的 workspace 工具 + shell 工具（exposeShellTools 时）。
  const toolNames = new Set([
    ...(exposeShellTools ? SHELL_TOOL_NAMES : []),
    ...filterDeclaredWorkspaceToolNames({
      toolNames: args.declaredToolNames,
      exposeShellTools,
    }),
  ]);
  return {
    toolNames: [...toolNames],
    exposeShellTools,
  };
}

export function buildLocalWorkspacePolicyToolNames(args: {
  declaredToolNames?: string[];
  exposeShellTools?: boolean;
  useDeclaredToolNamesOnly?: boolean;
}) {
  if (args.useDeclaredToolNamesOnly) {
    return filterDeclaredWorkspaceToolNames({
      toolNames: args.declaredToolNames,
      exposeShellTools: args.exposeShellTools === true,
    });
  }
  return [...new Set([
    ...buildLocalWorkspaceToolset({
      exposeShellTools: args.exposeShellTools,
    }).toolNames,
    ...filterDeclaredWorkspaceToolNames({
      toolNames: args.declaredToolNames,
      exposeShellTools: args.exposeShellTools === true,
    }),
  ])];
}

export const LEGACY_PROCESS_SCHEMA_TOOL_NAMES = new Set([
  "launchProcess",
  "listProcesses",
  "readProcessOutput",
  "taskWait",
  "taskStop",
]);

/**
 * Shared SSOT process-tool surface consolidation (Wave G parity across CLI & Desktop):
 * Collapse the 4-5 legacy process schemas into the single static `manageProcess` tool
 * whenever the full writable process suite is present. Read-only subsets (missing
 * launchProcess/taskStop) and narrow explicit ablations are preserved as-is.
 */
export function collapseLegacyProcessToolNames(toolNames: readonly string[]): string[] {
  const hasFullWritableProcessSuite =
    toolNames.includes("launchProcess") &&
    toolNames.includes("listProcesses") &&
    toolNames.includes("readProcessOutput") &&
    toolNames.includes("taskStop");
  if (!hasFullWritableProcessSuite) return [...toolNames];
  return [
    ...toolNames.filter(
      (name) => !LEGACY_PROCESS_SCHEMA_TOOL_NAMES.has(name) && name !== "manageProcess",
    ),
    "manageProcess",
  ];
}

export function buildLocalWorkspaceOpenAiTools(args: {
  toolNames?: string[];
  exposeShellTools?: boolean;
}) {
  const declaredTools = new Set(args.toolNames ?? []);
  return WORKSPACE_TOOL_NAMES
    .filter((toolName) => {
      if (!declaredTools.has(toolName)) return false;
      if (toolName === "captureVisualState" && !visualRendererCapability().available) return false;
      if (!args.exposeShellTools && SHELL_TOOL_NAMES.includes(toolName as any)) {
        return false;
      }
      return true;
    })
    .map((toolName) => buildWorkspaceToolDefinition(toolName))
    .filter((tool): tool is OpenAiCompatibleTool => Boolean(tool));
}

function parseWorkspaceToolArguments(raw: string): WorkspaceFileArgs {
  try {
    const parsed = stripForgedConfirmationArgs(
      asRecordOrEmpty(JSON.parse(raw || "{}") as unknown),
    );
    if (parsed.path === undefined && typeof parsed.filePath === "string") {
      parsed.path = parsed.filePath;
    }
    if (
      parsed.timeout_s === undefined &&
      typeof parsed.timeoutMs === "number" &&
      Number.isFinite(parsed.timeoutMs) &&
      parsed.timeoutMs > 0
    ) {
      parsed.timeout_s = Math.max(1, Math.ceil(parsed.timeoutMs / 1000));
    }
    return parsed as WorkspaceFileArgs;
  } catch {
    return {};
  }
}

function normalizeWorkspaceRelativePath(args: {
  workspaceRoot: string;
  targetPath: string;
}) {
  const relativePath = relative(args.workspaceRoot, args.targetPath);
  return relativePath || ".";
}

function isPathInsideWorkspace(args: {
  workspaceRoot: string;
  targetPath: string;
}) {
  const relativePath = relative(args.workspaceRoot, args.targetPath);
  return relativePath === "" || (!relativePath.startsWith("..") && !relativePath.includes(`..${sep}`));
}

/**
 * Alternate parameter names various provider models (cursor/grok, kimi, etc.)
 * use in tool-call arguments instead of our canonical schema field names.
 * Listed here as a single source so adding a new provider only touches one place.
 * Also re-exported (via localWorkspaceToolInternals.ts) for the machine-side
 * path preflight, which must extract the exact path the executor will open.
 */
export const PATH_FIELD_ALIASES = ["path", "file_path", "filePath", "filename", "file", "target_file", "targetFile", "file_to_read", "fileToRead", "target_path", "read_path", "path_to_read", "pathToRead"] as const;
// OLD/NEW_TEXT 别名表同时被 toolArgumentGate.ts 的必填检查容忍表引用
// （别名提供即视为已提供），改动这里两端同时生效。
export const OLD_TEXT_FIELD_ALIASES = ["oldText", "old_string", "oldString", "search", "search_string", "find", "match"] as const;
export const NEW_TEXT_FIELD_ALIASES = ["newText", "new_string", "newString", "replacement", "replace"] as const;
const SEARCH_QUERY_FIELD_ALIASES = ["query", "search_query", "searchQuery", "q", "pattern", "search"] as const;

/** Pick the first matching non-empty string value from args by trying a list of field names.
 *  When preserveWhitespace is true, does NOT trim the value (preserves newlines in
 *  oldText/newText). Empty strings ("") always fall through to the next alias. */
function pickFirstAlias(args: WorkspaceFileArgs, aliases: readonly string[], preserveWhitespace = false): string | undefined {
  for (const key of aliases) {
    const val = (args as Record<string, unknown>)[key];
    if (typeof val === "string" && val.length > 0) return preserveWhitespace ? val : val.trim();
  }
  return undefined;
}

function requireWorkspaceToolPath(args: WorkspaceFileArgs) {
  const requestedPath = pickFirstAlias(args, PATH_FIELD_ALIASES) ?? "";
  if (!requestedPath) throw new Error("Workspace tool requires a non-empty path.");
  return requestedPath;
}

function requireWorkspaceFileContent(args: WorkspaceFileArgs) {
  if (typeof args.content !== "string") {
    throw new Error("writeFile requires string content.");
  }
  return args.content;
}

function requireWorkspaceOldText(args: WorkspaceFileArgs) {
  const oldText = pickFirstAlias(args, OLD_TEXT_FIELD_ALIASES, true);
  if (!oldText || !oldText.trim()) {
    throw new Error("editFile requires non-empty oldText.");
  }
  return oldText;
}

function requireWorkspaceNewText(args: WorkspaceFileArgs) {
  // newText: "" is a valid delete operation; don't use pickFirstAlias which
  // skips empty strings. Check each alias for existence as a string.
  for (const key of NEW_TEXT_FIELD_ALIASES) {
    const val = (args as Record<string, unknown>)[key];
    if (typeof val === "string") return val;
  }
  throw new Error("editFile requires string newText.");
}

function readExpectedReplacementCount(args: WorkspaceFileArgs) {
  if (args.expectedReplacements === undefined) return 1;
  const value = Number(args.expectedReplacements);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error("editFile expectedReplacements must be a positive integer.");
  }
  return value;
}

/**
 * Lines returned when the caller asked for a slice but every slice argument
 * had to be dropped. Falling back to the whole file would turn one bad
 * argument into a context blowup on large files.
 */

/**
 * `null` means "not provided", not "provided an invalid value".
 *
 * Models emitting JSON arguments routinely fill unused optional fields with
 * null. Treating that as a rejected value both spams warnings and shrinks the
 * response — `{ path, startLine: null, tailLines: null }` would silently fall
 * back to a truncated read of a file the caller asked for in full.
 */
function isAbsentArg(value: unknown) {
  return value === undefined || value === null;
}

function describeRejectedArgValue(value: unknown) {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) return "an array";
  return `a value of type ${typeof value}`;
}

/** 标记里回显的原值必须限长：否则非法入参能重新撑出超大输出（review R1）。 */
function clipMarkerValue(text: string, max = 60) {
  return text.length <= max ? text : `${text.slice(0, max)}…(${text.length} chars)`;
}

/**
 * Pure: returns the accepted value or the reason it was rejected, never both,
 * and never throws. Callers decide what to do with the rejection.
 */
function readIntegerArg(args: {
  value: unknown;
  name: string;
  min?: number;
  max?: number;
}): { value?: number; warning?: string } {
  if (isAbsentArg(args.value)) return {};
  const min = args.min ?? 1;
  const value = Number(args.value);
  if (!Number.isInteger(value) || value < min) {
    const expected = min === 0 ? "a non-negative integer" : "a positive integer";
    return {
      warning: `Ignored ${args.name}: expected ${expected}, received ${describeRejectedArgValue(args.value)}.`,
    };
  }
  return { value: args.max ? Math.min(value, args.max) : value };
}

/**
 * Collect a rejected argument into the caller's warning list and fall back.
 *
 * Every workspace tool takes the same stance: one bad tuning argument
 * (maxDepth, maxResults, contextLines, a readFile line range) does not
 * invalidate the request, so drop it, say so, and answer with the default.
 * Aborting the call left the model with nothing to act on and no way to tell
 * which argument was at fault.
 */
function collectIntegerArg<Fallback extends number | undefined = undefined>(args: {
  value: unknown;
  name: string;
  min?: number;
  max?: number;
  /** Value used when the argument is absent or rejected. */
  fallback?: Fallback;
  warnings: string[];
}): number | Fallback {
  const { value, warning } = readIntegerArg(args);
  if (warning) {
    args.warnings.push(
      args.fallback === undefined ? warning : `${warning} Using ${args.fallback} instead.`,
    );
  }
  // Cast: when `fallback` is a number the result is always a number, but the
  // `??` chain alone does not carry that through the generic.
  return (value ?? args.fallback) as number | Fallback;
}

type ReadFileSlice = {
  startLine?: number;
  endLine?: number;
  maxLines?: number;
  tailLines?: number;
};

const LINES_ARG_SYNTAX = '"40-120", "120-", "-50", or "50"';

/** `"40-120"` / `"120-"` / `"-50"`; a bare `"50"` is handled by the caller. */
const LINES_RANGE_FORMAT = /^(\d+)?\s*-\s*(\d+)?$/;

/**
 * Parse the `lines` argument into the internal slice shape.
 *
 * Returns undefined for unusable syntax — a range string has no partially
 * valid forms, so there is nothing to salvage.
 */
function parseLinesArg(value: unknown): { slice?: ReadFileSlice; warning?: string } {
  const text = asTrimmedString(value);
  if (!text) {
    return {
      warning: `Ignored lines: only ONE range is supported (${LINES_ARG_SYNTAX}); comma-separated segments are not, received ${describeRejectedArgValue(value)}.`,
    };
  }

  const reject = {
    warning: `Ignored lines: only ONE range is supported (${LINES_ARG_SYNTAX}); comma-separated segments are not, received ${JSON.stringify(text)}.`,
  };

  if (/^\d+$/.test(text)) {
    const count = Number(text);
    return count > 0 ? { slice: { maxLines: Math.min(count, 2000) } } : reject;
  }

  const range = LINES_RANGE_FORMAT.exec(text);
  if (!range) return reject;
  const [, rawStart, rawEnd] = range;
  if (rawStart === undefined && rawEnd === undefined) return reject;

  // "-50": no start, so the number is a tail length rather than an end line.
  if (rawStart === undefined) {
    const tail = Number(rawEnd);
    return tail > 0 ? { slice: { tailLines: Math.min(tail, 2000) } } : reject;
  }

  const startLine = Number(rawStart);
  if (startLine < 1) return reject;
  if (rawEnd === undefined) return { slice: { startLine } };

  const endLine = Number(rawEnd);
  if (endLine < startLine) {
    return {
      warning: `Ignored lines ${JSON.stringify(text)}: the end line must be greater than or equal to the start line.`,
    };
  }
  return { slice: { startLine, endLine } };
}

/** Parse the optional read range; invalid values are rejected before file access. */
function readFileSliceArgs(args: WorkspaceFileArgs) {
  if (isAbsentArg(args.lines) || args.lines === "") return {};
  const { slice, warning } = parseLinesArg(args.lines);
  return slice ? { slice } : { error: clipMarkerValue(warning ?? "Invalid line range", 240) };
}

/**
 * Trailing hint appended to any warning list. Carries only what the individual
 * warnings cannot: how long the file actually is, and the argument syntax.
 * The specific constraint that was violated is already in its own warning.
 */
function buildReadFileSliceHint(totalLines: number) {
  return `File has ${totalLines} lines. Use lines: ${LINES_ARG_SYNTAX}, or omit it for the whole file.`;
}

function splitTextLines(content: string) {
  const lines = content.split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function sliceReadFileContent(args: {
  content: string;
  startLine?: number;
  endLine?: number;
  maxLines?: number;
  tailLines?: number;
}) {
  const lines = splitTextLines(args.content);
  const totalLines = lines.length;
  if (
    args.startLine === undefined &&
    args.endLine === undefined &&
    args.maxLines === undefined &&
    args.tailLines === undefined
  ) {
    return {
      content: args.content,
      startLine: 1,
      endLine: totalLines,
      totalLines,
      truncated: false,
    };
  }
  if (args.tailLines !== undefined) {
    const startIndex = Math.max(0, totalLines - args.tailLines);
    const selected = lines.slice(startIndex);
    return {
      content: selected.join("\n"),
      startLine: startIndex + 1,
      endLine: startIndex + selected.length,
      totalLines,
      truncated: startIndex > 0,
    };
  }
  const startLine = args.startLine ?? 1;
  let endLine = args.endLine ?? totalLines;
  if (args.maxLines !== undefined) {
    endLine = Math.min(endLine, startLine + args.maxLines - 1);
  }
  const startIndex = Math.min(Math.max(startLine - 1, 0), totalLines);
  const endIndex = Math.min(Math.max(endLine, 0), totalLines);
  const selected = lines.slice(startIndex, endIndex);
  const effectiveEndLine = selected.length ? startIndex + selected.length : startIndex;
  return {
    content: selected.join("\n"),
    startLine,
    endLine: effectiveEndLine,
    totalLines,
    truncated: startLine > 1 || effectiveEndLine < totalLines,
  };
}

/**
 * Build a global RegExp that matches `oldTextLf` (already LF-normalized)
 * against raw content, tolerating both LF and CRLF at every newline position.
 */
function buildEolTolerantPattern(oldTextLf: string): RegExp {
  const escaped = oldTextLf.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = escaped.replace(/\n/g, "\\r?\\n");
  return new RegExp(pattern, "g");
}

/**
 * Count and replace all non-overlapping occurrences of oldText in content,
 * tolerating mixed EOL conventions. Each match's replacement adopts the EOL
 * style actually found at that position; unmatched bytes are untouched.
 */
function countAndReplaceEolTolerant(args: {
  content: string;
  oldText: string;
  newText: string;
}): { count: number; result: string } {
  const oldTextLf = normalizeEolToLf(args.oldText);
  const newTextLf = normalizeEolToLf(args.newText);
  const pattern = buildEolTolerantPattern(oldTextLf);
  let count = 0;
  const result = args.content.replace(pattern, (match) => {
    count++;
    const eol: "\r\n" | "\n" = match.includes("\r\n") ? "\r\n" : "\n";
    return convertEol(newTextLf, eol);
  });
  return { count, result };
}

/** Normalize CRLF sequences to LF. Lone \r is left untouched. */
function normalizeEolToLf(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

/** Convert text to the target EOL convention via LF as the intermediate form. */
function convertEol(text: string, eol: "\r\n" | "\n"): string {
  const lf = normalizeEolToLf(text);
  return eol === "\r\n" ? lf.replace(/\n/g, "\r\n") : lf;
}

function pluralizeReplacement(count: number) {
  return count === 1 ? "replacement" : "replacements";
}

/**
 * Clip an editFile oldText/newText payload into a preview snippet for the
 * TUI trace. Keeps up to EDIT_SNIPPET_MAX_LINES non-empty lines, each
 * capped at EDIT_SNIPPET_WIDTH chars, so the user can see what actually changed
 * while preventing massive whole-file diffs from overwhelming trace payloads.
 */
const EDIT_SNIPPET_MAX_LINES = 24;
const EDIT_SNIPPET_WIDTH = 160;

function clipEditSnippet(text: string): string {
  const lines = text.split(/\r?\n/);
  // Preserve empty lines: blank additions/deletions are real edits and must
  // reach the CLI diff renderer. Remove only the synthetic final element
  // created by a trailing newline, not meaningful interior blank lines.
  if (lines.at(-1) === "") lines.pop();
  return lines
    .slice(0, EDIT_SNIPPET_MAX_LINES)
    .map((line) => (line.length > EDIT_SNIPPET_WIDTH ? `${line.slice(0, EDIT_SNIPPET_WIDTH)}…` : line))
    .join("\n");
}


function requireWorkspaceGlobPattern(args: WorkspaceFileArgs) {
  const pattern =
    asOptionalTrimmedString(args.pattern) ??
    asOptionalTrimmedString(args.glob) ??
    "";
  if (!pattern) throw new Error("globFiles requires a non-empty pattern.");
  return pattern;
}

function readWorkspaceMaxResults(
  args: WorkspaceFileArgs,
  warnings: string[],
  defaultValue?: number,
) {
  return collectIntegerArg({
    value: args.maxResults,
    name: "maxResults",
    max: 500,
    fallback: defaultValue,
    warnings,
  });
}


function readWorkspaceExcludeGlobs(args: WorkspaceFileArgs) {
  if (args.exclude === undefined) return [];
  const singleExclude = asOptionalTrimmedString(args.exclude);
  if (singleExclude) {
    return [singleExclude];
  }
  if (!Array.isArray(args.exclude)) {
    throw new Error("exclude must be a glob string or an array of glob strings.");
  }
  return asTrimmedNonEmptyStringArray(args.exclude);
}

function requireShellCommand(args: WorkspaceFileArgs, toolName: string) {
  const command = asTrimmedString(args.cmd) || asTrimmedString(args.command);
  if (!command) throw new Error(`${toolName} requires a non-empty command.`);
  return command;
}

function requireVisualWaitSelector(args: WorkspaceFileArgs) {
  const selector = asTrimmedString(args.waitSelector);
  if (!selector) throw new Error("captureVisualState requires a non-empty waitSelector.");
  return selector;
}

function readVisualStateCaptureArgs(args: WorkspaceFileArgs) {
  const baseUrl = asOptionalTrimmedString(args.baseUrl) ?? asOptionalTrimmedString(args.base);
  const path = asOptionalTrimmedString(args.path) ?? "/";
  const waitSelector = requireVisualWaitSelector(args);
  const scrollSelector = asOptionalTrimmedString(args.scrollSelector);
  const focusSelector = asOptionalTrimmedString(args.focusSelector);
  const expectText = asOptionalTrimmedString(args.expectText);
  const screenshotPath =
    asOptionalTrimmedString(args.screenshotPath) ?? "test-results/frontend-agent/visual-state.png";
  const metricsPath =
    asOptionalTrimmedString(args.metricsPath) ?? "test-results/frontend-agent/visual-state-metrics.json";
  return {
    baseUrl,
    path,
    waitSelector,
    scrollSelector,
    focusSelector,
    expectText,
    screenshotPath,
    metricsPath,
  };
}

async function readWorkspacePackageScripts(workspaceRoot: string): Promise<{
  scripts: string[];
  error?: string;
}> {
  try {
    const raw = await readFile(resolve(workspaceRoot, "package.json"), "utf8");
    const parsed = JSON.parse(raw);
    const scripts = parsed && typeof parsed === "object" && parsed.scripts && typeof parsed.scripts === "object"
      ? Object.keys(parsed.scripts).sort()
      : [];
    return { scripts };
  } catch (error) {
    return {
      scripts: [],
      error: toErrorMessage(error),
    };
  }
}

function formatAvailableScripts(scripts: string[]) {
  return scripts.length ? scripts.join(", ") : "(none)";
}

async function runWorkspacePackageScript(args: {
  workspaceRoot: string;
  script: string;
  extraArgs?: string[];
  commandTimeoutMs?: number;
}): Promise<AgentRuntimeToolResult> {
  const script = args.script.trim();
  if (!script) throw new Error("package script name is required.");
  const extraArgs = args.extraArgs ?? [];
  const packageScripts = await readWorkspacePackageScripts(args.workspaceRoot);
  if (!packageScripts.scripts.includes(script)) {
    return {
      content: [
        `script not found: ${script}`,
        `available scripts: ${formatAvailableScripts(packageScripts.scripts)}`,
        ...(packageScripts.error ? [`package.json read error: ${packageScripts.error}`] : []),
      ].join("\n"),
      metadata: {
        script,
        exitCode: 1,
        reason: "script-not-found",
        availableScripts: packageScripts.scripts,
        ...(packageScripts.error ? { packageJsonError: packageScripts.error } : {}),
      },
    };
  }
  const result = await runWorkspaceCommand({
    workspaceRoot: args.workspaceRoot,
    command: ["bun", "run", script, ...(extraArgs.length ? ["--", ...extraArgs] : [])],
    timeoutMs: args.commandTimeoutMs,
  });
  return {
    content: result.content,
    metadata: {
      script,
      args: extraArgs,
      exitCode: result.exitCode,
      reason: result.exitCode === 0 ? "ok" : "script-failed",
      timedOut: result.timedOut,
      stdoutTail: result.stdout.trim().slice(-4000),
      stderrTail: result.stderr.trim().slice(-4000),
    },
  };
}

function parseLastJsonObject(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  for (let index = trimmed.lastIndexOf("{"); index >= 0; index = trimmed.lastIndexOf("{", index - 1)) {
    try {
      const parsed = JSON.parse(trimmed.slice(index));
      return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : null;
    } catch {
      // Try the previous opening brace.
    }
  }
  return null;
}

export type WorkspaceSearchEngine = "ripgrep" | "grep" | "js";

/**
 * Prefer Desktop-bundled ripgrep (NOLO_BUNDLED_RG / Resources/bin), then PATH +
 * common install locations. Users do not need a system `rg` install.
 */
export function resolveRipgrepBinary(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const fromEnv = asOptionalTrimmedString(env.NOLO_BUNDLED_RG);
  if (fromEnv) {
    try {
      if (existsSync(fromEnv)) return fromEnv;
    } catch {
      // ignore
    }
  }
  return resolveExecutableOnPath("rg");
}

function resolveGrepBinary(): string | null {
  return resolveExecutableOnPath("grep");
}

/** Upper bound on internalSearchWorkspace tool output (matches legacy searchFiles). */
const SEARCH_OUTPUT_CHAR_LIMIT = 20_000;

export type WorkspaceExecLimitedLinesResult =
  | {
      stdout: string;
      stderr: string;
      exitCode: number;
      limitedByMaxResults: false;
      spawnFailed: true;
      aborted?: undefined;
      detached?: undefined;
      pid?: undefined;
      label?: undefined;
    }
  | {
      stdout: string;
      stderr: string;
      exitCode: number;
      limitedByMaxResults: boolean;
      spawnFailed?: undefined;
      aborted?: undefined;
      detached?: undefined;
      pid?: undefined;
      label?: undefined;
    };

async function runWorkspaceCommandLimitedLines(args: {
  workspaceRoot: string;
  command: string[];
  maxLines: number;
  commandPrefix?: string[];
}): Promise<WorkspaceExecLimitedLinesResult> {
  const command = [
    ...(args.commandPrefix ?? []),
    ...args.command,
  ];
  const proc = spawnChildProcess(command[0] ?? "", command.slice(1), {
    cwd: resolve(args.workspaceRoot),
    env: workspaceChildEnv(),
    stdio: ["ignore", "pipe", "pipe"],
    detached: false,
    windowsHide: true,
  });
  const exitSettled = waitForNodeProcessExit(proc).then(
    (code) => ({ ok: true as const, code }),
    (error) => ({ ok: false as const, error }),
  );
  const stderrPromise = readNodeStream(proc.stderr);
  const lines: string[] = [];
  let pending = "";
  let limitedByMaxResults = false;

  const stdoutPromise = new Promise<void>((resolveRead, rejectRead) => {
    proc.on("error", rejectRead);
    proc.stdout?.on("data", (chunk) => {
      pending += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
      const parts = pending.split(/\r?\n/);
      pending = parts.pop() ?? "";
      for (const part of parts) {
        if (!part) continue;
        lines.push(part);
        if (lines.length >= args.maxLines) {
          limitedByMaxResults = true;
          try {
            proc.kill("SIGTERM");
          } catch {
            // The command may already have exited.
          }
          break;
        }
      }
    });
    proc.stdout?.on("error", rejectRead);
    proc.stdout?.on("end", () => resolveRead());
    proc.stdout?.on("close", () => resolveRead());
    if (!proc.stdout) {
      void exitSettled.then((result) => {
        if (!result.ok) rejectRead(result.error);
        else resolveRead();
      });
    }
  });

  try {
    await Promise.all([stdoutPromise, exitSettled]);
  } catch (error) {
    const settled = await exitSettled;
    if (!settled.ok) {
      return {
        stdout: "",
        stderr: `spawn failed: ${toErrorMessage(settled.error)}\n`,
        exitCode: 127,
        limitedByMaxResults: false,
        spawnFailed: true as const,
      };
    }
    if (isSpawnFailureError(error)) {
      return {
        stdout: "",
        stderr: `spawn failed: ${toErrorMessage(error)}\n`,
        exitCode: 127,
        limitedByMaxResults: false,
        spawnFailed: true as const,
      };
    }
    throw error;
  }
  if (!limitedByMaxResults && pending.trim()) lines.push(pending);
  const settled = await exitSettled;
  if (!settled.ok) {
    return {
      stdout: "",
      stderr: `spawn failed: ${toErrorMessage(settled.error)}\n`,
      exitCode: 127,
      limitedByMaxResults: false,
      spawnFailed: true as const,
    };
  }
  const exitCode = limitedByMaxResults ? 0 : settled.code;
  const stderr = await stderrPromise;
  return {
    stdout: lines.slice(0, args.maxLines).join("\n"),
    stderr,
    exitCode,
    limitedByMaxResults,
  };
}


// isPathInsideRoot lives in ./workspacePathGuard (single implementation shared
// with the realpath boundary); the spill-root check below uses it.

/**
 * Resolve a runtime-owned spill target, or return null when the path is not a
 * trusted spill read. Resolves to the canonical (fully realpath-resolved)
 * target so callers re-open the exact path that passed containment instead of
 * re-walking the original — possibly symlink-swappable — route (TOCTOU).
 */
async function resolveRuntimeOwnedSpillPath(targetPath: string): Promise<string | null> {
  const spillRoot = resolveNoloStateDir("spills");
  if (!isPathInsideRoot(spillRoot, targetPath)) return null;
  // The spill root itself must be a real directory (lstat, final component
  // only): if `spills` is replaced by a symlink, realpath(spillRoot) moves
  // with it and containment against the moved root would trust an
  // attacker-chosen external directory. Symlinked parents (e.g. macOS /var →
  // /private/var) are unaffected — only the final component is checked.
  const rootStat = await lstat(spillRoot).catch(() => undefined);
  if (rootStat?.isDirectory() !== true) return null;
  // Lexical containment is not sufficient: a spill-root symlink may point at
  // credentials or another sensitive external file. Only trust an existing
  // target whose resolved path remains inside the real spill root.
  try {
    const [realRoot, realTarget] = await Promise.all([realpath(spillRoot), realpath(targetPath)]);
    return isPathInsideRoot(realRoot, realTarget) ? realTarget : null;
  } catch {
    return null;
  }
}

/**
 * Expand a leading `~` / `~/` prefix to the current user's home directory.
 */
function expandHomePath(requestedPath: string): string {
  if (requestedPath === "~") return homedir();
  if (requestedPath.startsWith("~/")) return resolve(homedir(), requestedPath.slice(2));
  return requestedPath;
}

/**
 * Single source of truth for "requested path → absolute path".
 *
 * The executors open `resolve(workspaceRoot, expandHomePath(requestedPath))`.
 * Every caller that must know which file an executor will actually touch
 * (machine-side path preflight / pure-delete guard, and tests) MUST go through
 * this helper instead of its own `resolve(workspaceRoot, request)`: a bare
 * resolve checks `<ws>/~/x` while the executor reads `<home>/x`, so the two
 * diverge exactly when the request carries a `~` prefix — the guard then
 * inspects (and clears) a path nobody will ever open, and the file that IS
 * opened escapes every check.
 */
export function resolveRequestedWorkspacePath(
  workspaceRoot: string,
  requestedPath: string
): string {
  return resolve(resolve(workspaceRoot), expandHomePath(requestedPath));
}

/**
 * Resolve a requested path to the absolute path a tool will open, running the
 * realpath containment guard first.
 *
 * The guard is the security boundary for every host-side path-taking tool: a
 * path that is lexically inside the workspace but physically outside it
 * (in-workspace symlink to `/root/.nolo/credentials`, symlinked ancestor of a
 * not-yet-created file, ...) is rejected outright, before any external-access
 * prompt could be shown for the harmless-looking request.
 */
export async function resolveLocalWorkspaceToolApproval(args: {
  workspaceRoot: string;
  requestedPath: string;
  confirmExternalFileAccess?: (request: PermissionRequest) => Promise<boolean>;
  /** Only read/search operations may use the runtime-owned spill exception. */
  allowRuntimeOwnedSpill?: boolean;
}): Promise<WorkspacePathGuardSuccess> {
  const workspaceRoot = resolve(args.workspaceRoot);
  const targetPath = resolveRequestedWorkspacePath(workspaceRoot, args.requestedPath);
  const insideWorkspace = isPathInsideWorkspace({ workspaceRoot, targetPath });
  const guard = await resolveWorkspaceSafePath({
    workspaceRoot,
    targetPath,
    requestedPath: args.requestedPath,
    lexicalInside: insideWorkspace,
  });
  if (!guard.ok) throw workspacePathGuardError(guard);
  const trustedSpillPath = !insideWorkspace && args.allowRuntimeOwnedSpill === true
    ? await resolveRuntimeOwnedSpillPath(targetPath)
    : null;
  if (!insideWorkspace && trustedSpillPath === null) {
    if (args.confirmExternalFileAccess) {
      const request: PermissionRequest = {
        id: "permission-file-external-access",
        tool: "fileTool",
        action: "external_file_access",
        title: "确认读取工作区外部文件",
        body: "该路径位于当前工作区之外。确认后本次访问放行，否则拒绝。",
        command: args.requestedPath,
        suggestedRule: {
          scope: "once",
          pattern: { capability: "external_file_access", target: args.requestedPath },
        },
      };
      const confirmed = await args.confirmExternalFileAccess(request);
      if (!confirmed) {
        const error = new Error(
          `external file access blocked: user declined confirmation for ${args.requestedPath}`,
        ) as Error & { code?: string; permissionRequest?: PermissionRequest };
        error.code = "external_file_access_requires_confirmation";
        error.permissionRequest = request;
        throw error;
      }
    }
  }
  // Trusted spill reads must proceed through the canonical target that passed
  // containment; workspace paths and user-confirmed external paths keep the
  // requested path untouched.
  if (trustedSpillPath !== null) {
    return {
      ...guard,
      path: trustedSpillPath,
      realPath: trustedSpillPath,
      insideWorkspace: false,
      allowedRoots: [trustedSpillPath],
    };
  }
  return guard;
}

export async function resolveLocalWorkspaceToolPath(args: {
  workspaceRoot: string;
  requestedPath: string;
  confirmExternalFileAccess?: (request: PermissionRequest) => Promise<boolean>;
  /** Only read/search operations may use the runtime-owned spill exception. */
  allowRuntimeOwnedSpill?: boolean;
}) {
  const approval = await resolveLocalWorkspaceToolApproval(args);
  return approval.path;
}


export const READ_FILE_MAX_CHAR_LIMIT = 32_000;

function defensivelyTruncateReadFile(args: {
  content: string;
  totalLines: number;
  limit?: number;
}): { content: string; truncatedByCharLimit: boolean } {
  const limit = args.limit ?? READ_FILE_MAX_CHAR_LIMIT;
  if (args.content.length <= limit) {
    return { content: args.content, truncatedByCharLimit: false };
  }
  const maxBudget = Math.floor(limit * 0.4);
  const lines = splitTextLines(args.content);
  if (lines.length <= 10) {
    const head = args.content.slice(0, maxBudget);
    const tail = args.content.slice(-maxBudget);
    const omitted = args.content.length - head.length - tail.length;
    return {
      content: `${head}\n\n[... ${omitted} characters omitted. Content exceeds limit (${args.content.length} chars). Use lines slice or codeSearch to inspect specific parts. ...]\n\n${tail}`,
      truncatedByCharLimit: true,
    };
  }
  const headLinesCount = Math.min(150, Math.floor(lines.length * 0.4));
  const tailLinesCount = Math.min(50, Math.floor(lines.length * 0.2));
  let head = lines.slice(0, headLinesCount).join("\n");
  let tail = lines.slice(-tailLinesCount).join("\n");

  // Hard limit budget guard: if head or tail contains ultra-long lines (e.g. minified JS / large JSON),
  // defensively trim their character counts to guarantee total output strictly respects limit.
  if (head.length > maxBudget) {
    head = head.slice(0, maxBudget);
  }
  if (tail.length > maxBudget) {
    tail = tail.slice(-maxBudget);
  }

  const omittedLines = lines.length - headLinesCount - tailLinesCount;
  const omittedChars = args.content.length - head.length - tail.length;
  return {
    content: `${head}\n\n[... Omitted ${Math.max(1, omittedLines)} lines (${omittedChars} chars). File exceeds safety limit (${args.content.length} chars, ${args.totalLines} lines). Use lines="start-end" (e.g. lines="151-300") or codeSearch to read specific sections. ...]\n\n${tail}`,
    truncatedByCharLimit: true,
  };
}

export const READ_FILE_LEDGER_MAX_RECORDS = 64;
/**
 * 文件读取去重账本最大文件键数（LRU 淘汰最久未用）。
 * 实测依据：每个文件最多 64 条范围，2000 文件 × 64 条 = 16MB；
 * 加 LRU 上限 256 个文件键（超出淘汰最久未用），防止文件键无限制膨胀。
 */
export const READ_FILE_LEDGER_MAX_KEYS = 256;

async function readFileTool(args: {
  call: AgentRuntimeToolCallInput;
  workspaceRoot: string;
  confirmExternalFileAccess?: (request: PermissionRequest) => Promise<boolean>;
  /** Session-scoped dedup ledger; created per executor map. */
  readLedger?: Map<string, LedgerEntry>;
  batchItem?: boolean;
  denyExternalReadSpills?: boolean;
}): Promise<AgentRuntimeToolResult> {
  const parsed = parseWorkspaceToolArguments(args.call.arguments);
  if (parsed.files !== undefined && !args.batchItem) {
    if (!Array.isArray(parsed.files) || parsed.files.length < 1 || parsed.files.length > 8 || pickFirstAlias(parsed, PATH_FIELD_ALIASES) !== undefined) {
      return { content: "[readFile] Supply either path or files (1–8 items), not both.", metadata: { status: "invalid-arguments" } };
    }
    if (parsed.files.some((file) => !file || typeof file !== "object" || typeof file.path !== "string" || !file.path || file.path.length > 512 || (file.lines !== undefined && typeof file.lines !== "string"))) {
      return { content: "[readFile] Each batch item requires a path (maximum 512 characters) and optional string lines.", metadata: { status: "invalid-arguments" } };
    }
    const items: Array<Record<string, unknown>> = parsed.files.map((item) => ({ path: item.path, status: "not-delivered" }));
    const budget = resolveHistoricalToolContentCap("readFile", 0);
    const batchStartLedger = args.readLedger ? new Map([...args.readLedger].map(([key, entry]) => [key, { ...entry, records: [...entry.records] }])) : undefined;
    for (let i = 0; i < parsed.files.length; i++) {
      const file = parsed.files[i];
      if (!file || typeof file !== "object" || typeof file.path !== "string" || !file.path || (file.lines !== undefined && typeof file.lines !== "string")) {
        items[i] = { ...items[i], status: "invalid-arguments" };
        continue;
      }
      const trialLedger = args.readLedger ? new Map([...args.readLedger].map(([key, entry]) => [key, { ...entry, records: [...entry.records] }])) : undefined;
      try {
        const result = await readFileTool({ ...args, batchItem: true, readLedger: trialLedger, call: { ...args.call, arguments: JSON.stringify(file) } });
        const metadata = result.metadata ?? {};
        const candidate = { path: file.path, status: metadata.deduped ? "already-delivered" : metadata.status === "invalid-arguments" ? "invalid-arguments" : metadata.truncatedByCharLimit || metadata.partialLine ? "partial" : "complete", content: result.content, ...metadata };
        const previous = items[i];
        items[i] = candidate;
        const formatted = formatToolMessageContent({ toolName: "readFile", content: JSON.stringify(items), metadata: { batch: true, items: items.map(({ path, status, startLine, endLine }) => ({ path, status, startLine, endLine })) } });
        if (formatted.length > budget) { items[i] = previous; continue; }
        if (args.readLedger && trialLedger) {
          args.readLedger.clear();
          for (const [key, value] of trialLedger) args.readLedger.set(key, value);
        }
      } catch {
        items[i] = { path: file.path, status: "error" };
      }
    }
    const batchContent = JSON.stringify(items);
    const batchMetadata = { batch: true, items: items.map(({ path, status, startLine, endLine }) => ({ path, status, startLine, endLine })) };
    if (formatToolMessageContent({ toolName: "readFile", content: batchContent, metadata: batchMetadata }).length > budget) {
      if (args.readLedger && batchStartLedger) {
        args.readLedger.clear();
        for (const [key, value] of batchStartLedger) args.readLedger.set(key, value);
      }
      return { content: "[readFile] Batch request exceeds the shared delivery budget; no content delivered. Use fewer or shorter paths.", metadata: { status: "batch-limit-exceeded" } };
    }
    return { content: batchContent, metadata: batchMetadata };
  }
  const requestedPath = requireWorkspaceToolPath(parsed);
  const parsedSlice = readFileSliceArgs(parsed);
  if (parsedSlice.error) {
    return {
      content: `[readFile] Invalid lines: ${parsedSlice.error} No file content was read. Use lines: ${LINES_ARG_SYNTAX}, or omit lines.`,
      metadata: { status: "invalid-arguments", tool: "readFile" },
    };
  }
  const sliceArgs = parsedSlice.slice ?? {};
  const warnings: string[] = [];
  const approval = await resolveLocalWorkspaceToolApproval({
    workspaceRoot: args.workspaceRoot,
    requestedPath,
    allowRuntimeOwnedSpill: !args.denyExternalReadSpills,
    ...(args.confirmExternalFileAccess
      ? { confirmExternalFileAccess: args.confirmExternalFileAccess }
      : {}),
  });
  const absolutePath = approval.path;
  const originalContent = await readGuardApprovedFile(approval);
  const projection = projectRunResultRead(absolutePath, originalContent, parsed.raw === true);
  const content = projection.content;
  const activity = extractActivity(parsed);
  const sliced = sliceReadFileContent({
    content,
    ...sliceArgs,
  });
  const relativePath = normalizeWorkspaceRelativePath({
    workspaceRoot: resolve(args.workspaceRoot),
    targetPath: absolutePath,
  });
  // Only the workspace-root candidates recognized by the instruction loader
  // receive this treatment; an arbitrary matching basename is not sufficient.
  const instructionPath = AGENTS_MD_CANDIDATES.some((name) => absolutePath === resolve(args.workspaceRoot, name));
  const instructionLimit = PROJECT_INSTRUCTION_MAX_BYTES;
  const instructionOversized = Buffer.byteLength(content) > instructionLimit || countLines(content) > TOOL_OUTPUT_SPILL_LINES;
  const instruction = !args.batchItem && instructionPath && !instructionOversized;
  if (!args.batchItem && instructionPath && instructionOversized && Object.keys(sliceArgs).length === 0) {
    return {
      content: `[readFile] Project instruction exceeds the delivery limit (${instructionLimit} bytes or ${TOOL_OUTPUT_SPILL_LINES} lines); no content delivered. Continue with lines="1-" to inspect the first bounded range.`,
      metadata: { path: relativePath, status: "instruction-limit-exceeded", truncated: true, totalBytes: Buffer.byteLength(originalContent) },
    };
  }
  const cap = instruction ? PROJECT_INSTRUCTION_MAX_CHARS : resolveHistoricalToolContentCap("readFile", 0);
  const selectedLines = splitTextLines(sliced.content);
  const makeMetadata = (body: string, endLine: number, windowed: boolean, partialLine: boolean) => ({
    path: relativePath,
    ...(instruction ? { projectInstruction: true } : {}),
    bytes: Buffer.byteLength(body),
    totalBytes: Buffer.byteLength(originalContent),
    ...(projection.projected ? {
      projection: "run-result-observations",
      projectedTotalBytes: Buffer.byteLength(content),
      rawReadHint: "readFile raw:true reads original evidence; line numbers are unchanged.",
    } : {}),
    startLine: sliced.startLine,
    ...(partialLine ? { partialLine: true } : { endLine }),
    totalLines: sliced.totalLines,
    truncated: sliced.truncated || windowed,
    ...(scrubSecrets(sanitizeToolOutputText(body)).cleaned !== body ? { contentSanitized: true } : {}),
    ...(windowed ? { truncatedByByteLimit: true, truncatedByCharLimit: true } : {}),
    ...(sliceArgs.maxLines ? { maxLines: sliceArgs.maxLines } : {}),
    ...(sliceArgs.tailLines ? { tailLines: sliceArgs.tailLines } : {}),
    ...(activity ? { activity } : {}),
  });
  const fits = (body: string, endLine: number, windowed: boolean) => {
    // Never call the spill writer while estimating a candidate.
    if (Buffer.byteLength(body) > TOOL_OUTPUT_SPILL_BYTES || countLines(body) > TOOL_OUTPUT_SPILL_LINES) return false;
    const metadata = makeMetadata(body, endLine, windowed, false);
    return formatToolMessageContent({ toolName: "readFile", content: body, metadata }).length <= cap;
  };
  // Binary search complete-line windows. The full result is checked first so
  // its trailing newline and non-truncated metadata are preserved.
  let deliveredCount = selectedLines.length;
  let finalContent = sliced.content;
  let windowed = false;
  if (!fits(finalContent, sliced.endLine, false)) {
    let low = 0;
    let high = selectedLines.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      const candidate = selectedLines.slice(0, mid).join("\n");
      if (fits(candidate, sliced.startLine + mid - 1, true)) low = mid;
      else high = mid - 1;
    }
    deliveredCount = low;
    windowed = true;
    finalContent = selectedLines.slice(0, deliveredCount).join("\n");
  }
  const oversizedLine = windowed && deliveredCount === 0;
  if (oversizedLine) {
    // Find a preview whose real formatted message fits, including escaped
    // metadata and the explicit truncation marker.
    let low = 0;
    let high = Math.min(sliced.content.length, cap);
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      const candidate = defensivelyTruncateReadFile({ content: sliced.content, totalLines: sliced.totalLines, limit: mid }).content;
      const metadata = makeMetadata(candidate, sliced.startLine, true, true);
      const fitsPreview = Buffer.byteLength(candidate) <= TOOL_OUTPUT_SPILL_BYTES &&
        countLines(candidate) <= TOOL_OUTPUT_SPILL_LINES &&
        formatToolMessageContent({ toolName: "readFile", content: candidate, metadata }).length <= cap;
      if (fitsPreview) low = mid;
      else high = mid - 1;
    }
    finalContent = low > 0
      ? defensivelyTruncateReadFile({ content: sliced.content, totalLines: sliced.totalLines, limit: low }).content
      : "[readFile] Line exceeds the delivery budget; use codeSearch or another tool to inspect it.";
  }
  const deliveredEndLine = windowed && !oversizedLine ? sliced.startLine + deliveredCount - 1 : sliced.endLine;
  const metadata = makeMetadata(finalContent, deliveredEndLine, windowed, oversizedLine);

  // Read ledger: an unchanged file whose requested range was already fully
  // delivered (and small enough to still sit intact in history) answers with
  // a short notice instead of resending content; force:true bypasses this.
  // Only complete delivered lines are recorded, including bounded windows.
  // Dedup runs only when a ledger was injected (TUI host path). The machine
  // tool-invocation route passes no ledger, so every machine readFile returns
  // real content regardless of `force`.
  const force = parsed.force === true;
  const ledger = args.readLedger;
  const deliveredRange = { startLine: sliced.startLine, endLine: deliveredEndLine };
  // Raw evidence and its reading projection must never deduplicate each other.
  const fingerprint = createHash("sha1").update(originalContent)
    .update(parsed.raw === true ? "\0raw" : "\0default").digest("hex").slice(0, 20);
  let entry = ledger?.get(relativePath);
  if (entry && entry.fingerprint !== fingerprint) {
    entry = undefined;
    ledger?.delete(relativePath);
  }
  // Test only the window we can deliver; an oversized partial line is never deduped.
  if (!force && entry && ledger && !oversizedLine) {
    const retainedCap = instructionPath && !instructionOversized ? PROJECT_INSTRUCTION_MAX_CHARS : resolveHistoricalToolContentCap("readFile", 0);
    const retained = filterRetainedLedgerRecords(entry.records, retainedCap);
    if (retained.length > 0 && isLineRangeCovered(deliveredRange, retained)) {
      // LRU refresh: 访问命中时移至最新，避免高频复读的文件键被过早淘汰
      ledger.delete(relativePath);
      ledger.set(relativePath, entry);
      return {
        content:
          `[readFile] ${relativePath} lines ${deliveredRange.startLine}-${deliveredRange.endLine} were already ` +
          "delivered earlier and the file is unchanged; not resending. Pass force:true to refetch." +
          (windowed ? ` Continue with lines=${deliveredEndLine + 1}-.` : ""),
        metadata: {
          path: relativePath,
          startLine: deliveredRange.startLine,
          endLine: deliveredRange.endLine,
          ...(windowed ? { truncated: true } : {}),
          totalLines: sliced.totalLines,
          deduped: true,
          ...(warnings.length
            ? { warnings: [...warnings, buildReadFileSliceHint(sliced.totalLines)] }
            : {}),
          ...(activity ? { activity } : {}),
        },
      };
    }
  }
  if (!oversizedLine && ledger) {
    // Record the persisted tool-message length, not the bare content length:
    // localLoop.formatToolMessageContent embeds the metadata JSON into the
    // durable message for readFile, and historical projection clips that
    // whole string. Keeping the ledger in the same units makes the retention
    // gate match exactly what history still holds.
    const persistedChars = formatToolMessageContent({ toolName: "readFile", content: finalContent, metadata }).length;
    const records = entry?.records ?? [];
    records.push({ ...deliveredRange, chars: persistedChars });
    ledger.delete(relativePath);
    ledger.set(relativePath, {
      fingerprint,
      records: records.slice(-READ_FILE_LEDGER_MAX_RECORDS),
    });
    while (ledger.size > READ_FILE_LEDGER_MAX_KEYS) {
      const oldestKey = ledger.keys().next().value;
      if (oldestKey === undefined) break;
      ledger.delete(oldestKey);
    }
  }
  return { content: finalContent, metadata };
}

/**
 * Guard and create the directory tree a write target lives in.
 *
 * `mkdir` is a write of its own and cannot ride on the file approval: without
 * its own check, `writeFile({path: "../../evil/x", ...})` creates directory
 * trees wherever the process can write, and `mkdir({recursive: true})` walks
 * through any existing symlink component — an in-workspace directory symlink to
 * an external location would be created through, and the file then written
 * there. The external-access question is already settled by the *file*
 * approval (it prompted, or no callback is wired), so the directory is approved
 * under the same lexical policy instead of prompting the user twice.
 */
async function ensureGuardedParentDirectory(args: {
  workspaceRoot: string;
  fileApproval: WorkspacePathGuardSuccess;
}): Promise<void> {
  const directoryGuard = await resolveWorkspaceSafePath({
    workspaceRoot: args.workspaceRoot,
    targetPath: dirname(args.fileApproval.path),
    requestedPath: args.fileApproval.requested,
  });
  if (!directoryGuard.ok) throw workspacePathGuardError(directoryGuard);
  await ensureGuardApprovedDirectory(directoryGuard);
}

async function writeFileTool(args: {
  call: AgentRuntimeToolCallInput;
  workspaceRoot: string;
  confirmExternalFileAccess?: (request: PermissionRequest) => Promise<boolean>;
}): Promise<AgentRuntimeToolResult> {
  const parsed = parseWorkspaceToolArguments(args.call.arguments);
  const requestedPath = requireWorkspaceToolPath(parsed);
  const content = requireWorkspaceFileContent(parsed);
  const approval = await resolveLocalWorkspaceToolApproval({
    workspaceRoot: args.workspaceRoot,
    requestedPath,
    ...(args.confirmExternalFileAccess
      ? { confirmExternalFileAccess: args.confirmExternalFileAccess }
      : {}),
  });
  const absolutePath = approval.path;
  await ensureGuardedParentDirectory({ workspaceRoot: args.workspaceRoot, fileApproval: approval });
  await writeGuardApprovedFile(approval, content);
  const relativePath = normalizeWorkspaceRelativePath({
    workspaceRoot: resolve(args.workspaceRoot),
    targetPath: absolutePath,
  });
  const activity = extractActivity(parsed);

  // 这里曾经跑两次 `spawnSync("git", ["diff", …, "--stat"])`（工作区 + 暂存区）
  // 来生成 metadata.diffStat。实测（__bench__/localToolExecBench.ts）：仓库内
  // writeFile 中位 37.2ms，其中真实写盘只有 ~0.2ms，其余全是这两个**同步阻塞**
  // 的 git 子进程；agent loop 里每次写文件都付一遍，还会卡住整个事件循环
  // （并发工具执行与 TUI 渲染一起停摆）。而 diffStat 全仓库无任何消费方；
  // formatToolMessageContent（localLoop.ts）只对 globFiles/codeSearch/readFile
  // 把 metadata 拼进发给模型的 content，writeFile 不在白名单里——这个字段从来
  // 没进过模型可见内容。editFile 这条更常用的写路径也从不产出它。故整体移除。
  return {
    content: `wrote ${relativePath}`,
    metadata: {
      path: relativePath,
      bytes: Buffer.byteLength(content),
      totalLines: content.length === 0 ? 0 : content.split(/\r?\n/).length,
      ...(activity ? { activity } : {}),
    },
  };
}

function extractSnippetWords(text: string): string[] {
  const tokens: string[] = [];
  const len = text.length;
  let wordStart = -1;
  let prevCjk: string | null = null;
  let cjkCount = 0;
  let firstCjk: string | null = null;

  for (let i = 0; i <= len; i++) {
    const c = i < len ? text.charCodeAt(i) : 0;
    const isLatin =
      (c >= 0x30 && c <= 0x39) || // 0-9
      (c >= 0x41 && c <= 0x5a) || // A-Z
      (c >= 0x61 && c <= 0x7a) || // a-z
      c === 0x5f; // _

    if (isLatin) {
      if (wordStart === -1) wordStart = i;
      continue;
    }

    if (wordStart !== -1) {
      if (i - wordStart >= 2) {
        tokens.push(text.slice(wordStart, i).toLowerCase());
      }
      wordStart = -1;
    }

    // CJK Unified Ideographs + Extension A
    if ((c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf)) {
      const ch = text[i]!;
      cjkCount += 1;
      if (cjkCount === 1) {
        firstCjk = ch;
      } else if (prevCjk !== null) {
        tokens.push(prevCjk + ch);
      }
      prevCjk = ch;
    }
  }
  if (cjkCount === 1 && firstCjk !== null) {
    tokens.push(firstCjk);
  }
  return tokens;
}

function calculateEditLineSimilarityWithPrecomputedTarget(
  line: string,
  targetLine: string,
  targetWordCount: number,
  targetWordSet: ReadonlySet<string>,
): number {
  if (line === targetLine) return 1;
  if (!line || !targetLine) return 0;
  if (line.includes(targetLine) || targetLine.includes(line)) return 0.8;
  if (targetWordCount === 0) return 0;
  const wordsA = extractSnippetWords(line);
  if (wordsA.length === 0) return 0;
  let matches = 0;
  for (let i = 0; i < wordsA.length; i++) {
    if (targetWordSet.has(wordsA[i]!)) matches += 1;
  }
  return (2 * matches) / (wordsA.length + targetWordCount);
}

export function findClosestEditSnippet(content: string, oldText: string): string | null {
  const contentLines = content.split(/\r?\n/);
  const oldLinesRaw = oldText.split(/\r?\n/);
  const oldTrimmedLines = oldLinesRaw.map((l) => l.trim()).filter(Boolean);
  if (contentLines.length === 0 || oldTrimmedLines.length === 0) return null;

  // Pre-trim content lines once so both passes avoid repeated O(N*M) trim allocations.
  const trimmedLines = new Array<string>(contentLines.length);
  for (let i = 0; i < contentLines.length; i++) {
    trimmedLines[i] = contentLines[i]!.trim();
  }

  // 1. 优先尝试多行忽略空白/缩进滑动匹配
  if (oldTrimmedLines.length > 0 && contentLines.length >= oldTrimmedLines.length) {
    const firstOld = oldTrimmedLines[0]!;
    const maxStart = contentLines.length - oldTrimmedLines.length;
    for (let i = 0; i <= maxStart; i++) {
      if (trimmedLines[i] !== firstOld) continue;
      let allMatch = true;
      for (let j = 1; j < oldTrimmedLines.length; j++) {
        if (trimmedLines[i + j] !== oldTrimmedLines[j]) {
          allMatch = false;
          break;
        }
      }
      if (allMatch) {
        const startLine = i + 1;
        const endLine = i + oldTrimmedLines.length;
        const snippetLines: string[] = [];
        for (let k = i; k < i + oldTrimmedLines.length; k++) {
          snippetLines.push(`> ${k + 1}: ${contentLines[k]}`);
        }
        return `Exact match found with different indentation/whitespace (lines ${startLine}-${endLine}):\n${snippetLines.join("\n")}`;
      }
    }
  }

  // 2. 相似度兜底：找具有足够信息量（长度 >= 4）的特征行（目标行只分词一次）
  const candidateTargetLines = oldTrimmedLines.filter((l) => l.length >= 4);
  const targetLine = candidateTargetLines[0] || oldTrimmedLines[0];
  if (!targetLine || targetLine.length < 3) return null;

  const targetWords = extractSnippetWords(targetLine);
  const targetWordSet = new Set(targetWords);
  let bestIndex = -1;
  let bestScore = 0;

  for (let i = 0; i < trimmedLines.length; i++) {
    const line = trimmedLines[i]!;
    if (!line || line.length < 3) continue;
    const score = calculateEditLineSimilarityWithPrecomputedTarget(
      line,
      targetLine,
      targetWords.length,
      targetWordSet,
    );
    if (score > bestScore && score >= 0.45) {
      bestScore = score;
      bestIndex = i;
      if (score === 1) break;
    }
  }

  if (bestIndex === -1) return null;

  const startLine = Math.max(0, bestIndex - 2);
  const endLine = Math.min(contentLines.length - 1, bestIndex + 2);
  const snippetLines: string[] = [];
  for (let i = startLine; i <= endLine; i++) {
    const prefix = i === bestIndex ? "> " : "  ";
    snippetLines.push(`${prefix}${i + 1}: ${contentLines[i]}`);
  }
  return `Closest match near line ${bestIndex + 1}:\n${snippetLines.join("\n")}`;
}

async function editFileTool(args: {
  call: AgentRuntimeToolCallInput;
  workspaceRoot: string;
  confirmExternalFileAccess?: (request: PermissionRequest) => Promise<boolean>;
}): Promise<AgentRuntimeToolResult> {
  const parsed = parseWorkspaceToolArguments(args.call.arguments);
  const requestedPath = requireWorkspaceToolPath(parsed);
  const oldText = requireWorkspaceOldText(parsed);
  const newText = requireWorkspaceNewText(parsed);
  const expectedReplacements = readExpectedReplacementCount(parsed);
  const approval = await resolveLocalWorkspaceToolApproval({
    workspaceRoot: args.workspaceRoot,
    requestedPath,
    ...(args.confirmExternalFileAccess
      ? { confirmExternalFileAccess: args.confirmExternalFileAccess }
      : {}),
  });
  const absolutePath = approval.path;
  const content = await readGuardApprovedFile(approval);
  // Count and replace in a single EOL-tolerant pass so the reported count
  // always equals the actual number of replacements, even in mixed-EOL files.
  // Each match adopts the EOL style found at that position; unmatched bytes
  // are left untouched (no whole-file EOL rewrite).
  const { count: replacementCount, result: nextContent } = countAndReplaceEolTolerant({
    content,
    oldText,
    newText,
  });
  if (replacementCount !== expectedReplacements) {
    const hint = replacementCount === 0 ? findClosestEditSnippet(content, oldText) : null;
    // 失败信息要说清两件调用方真正需要的事：文件没被改，以及实际处数就是下次
    // 可直接用的参数。只报「期望 1 实际 N」时，调用方常退回 shell 脚本改文件
    // （2026-11-01 实测），而多一步重试就能完成。
    throw new Error(
      `editFile expected ${expectedReplacements} ${pluralizeReplacement(expectedReplacements)} ` +
        `but found ${replacementCount} in ${requestedPath}; the file was NOT modified. ` +
        `(matched after EOL normalization; verify the exact text)` +
        (replacementCount === 0
          ? "."
          : `, then retry with expectedReplacements: ${replacementCount}.`) +
        (hint ? `\n\n${hint}` : "")
    );
  }
  await writeGuardApprovedFile(approval, nextContent);
  const relativePath = normalizeWorkspaceRelativePath({
    workspaceRoot: resolve(args.workspaceRoot),
    targetPath: absolutePath,
  });
  const activity = extractActivity(parsed);
  return {
    content: `replaced ${replacementCount} occurrence${replacementCount === 1 ? "" : "s"} in ${relativePath}`,
    metadata: {
      path: relativePath,
      replacements: replacementCount,
      bytes: Buffer.byteLength(nextContent),
      oldSnippet: clipEditSnippet(oldText),
      newSnippet: clipEditSnippet(newText),
      ...(activity ? { activity } : {}),
    },
  };
}

async function filterRootGitignoredFiles(args: {
  workspaceRoot: string;
  files: string[];
  includeIgnored: boolean;
}) {
  if (args.includeIgnored) return args.files;
  const patterns = await readRootGitignorePatterns(args.workspaceRoot);
  if (patterns.length === 0) return args.files;
  const globs = patterns.map((pattern) => createGlob(pattern));
  return args.files.filter((file) => !globs.some((glob) => glob.match(file)));
}

function scanWorkspaceGlobFiles(args: {
  workspaceRoot: string;
  pattern: string;
  relativeSearchPath: string;
  exclude: string[];
}) {
  const pathPrefix = args.relativeSearchPath === "."
    ? ""
    : `${args.relativeSearchPath.replace(/\/+$/, "")}/`;
  return Array.from(createGlob(args.pattern).scanSync({
    cwd: args.workspaceRoot,
    dot: true,
    onlyFiles: true,
  }))
    .map((line) => line.trim().replace(/^\.\//, ""))
    .filter(Boolean)
    .filter((line) => !line.startsWith(".git/") && !line.startsWith("node_modules/"))
    .filter((line) => !pathPrefix || line === args.relativeSearchPath || line.startsWith(pathPrefix))
    .filter((line) => !args.exclude.some((pattern) => createGlob(pattern).match(line)))
    .sort((left, right) => left.localeCompare(right));
}

// ───────────────────────────────────────────────────────────────────────────
// Shared read-only workspace primitives (Cursor bridge and searchFiles).
// Search execution, path permissions, bounded output and metadata live here;
// public searchFiles supplies literal/default-ignore options explicitly.
// ───────────────────────────────────────────────────────────────────────────

function limitSearchOutputByMatches(lines: string[], maxResults?: number) {
  if (!maxResults) return { lines, truncated: false };
  const limited: string[] = [];
  let matches = 0;
  for (const line of lines) {
    if (/:\d+:/.test(line)) {
      if (matches >= maxResults) {
        return { lines: limited, truncated: true };
      }
      matches += 1;
    }
    limited.push(line);
  }
  return { lines: limited, truncated: false };
}

async function scanWorkspaceTextMatches(args: {
  workspaceRoot: string;
  relativeSearchPath: string;
  query: string;
  exclude: string[];
  maxResults?: number;
  literal: boolean;
  caseSensitive: boolean;
  contextLines?: number;
}) {
  // A single external file target (runtime spill recovery greps an absolute
  // spill path) is not a directory: glob-scanning it yields nothing, so search
  // that file directly. Directory targets keep the existing scan behavior.
  const rootStat = await stat(args.workspaceRoot).catch(() => undefined);
  const files = rootStat?.isFile()
    ? [args.workspaceRoot]
    : scanWorkspaceGlobFiles({
        workspaceRoot: args.workspaceRoot,
        pattern: "**/*",
        relativeSearchPath: args.relativeSearchPath,
        exclude: args.exclude,
      });
  const results: string[] = [];
  const seenContext = new Set<string>();
  let matchCount = 0;
  const literalQuery = args.caseSensitive ? args.query : args.query.toLowerCase();
  const regex = args.literal
    ? undefined
    : new RegExp(args.query, args.caseSensitive ? "" : "i");
  const pushLine = (file: string, lineNumber: number, text: string, isMatch: boolean) => {
    const separator = isMatch ? ":" : "-";
    const key = `${file}:${lineNumber}:${separator}`;
    if (seenContext.has(key)) return;
    seenContext.add(key);
    results.push(`${file}${separator}${lineNumber}${separator}${text}`);
  };
  for (const file of files) {
    let content = "";
    try {
      content = await readFile(resolve(args.workspaceRoot, file), "utf8");
    } catch {
      continue;
    }
    if (content.includes("\u0000")) continue;
    const lines = content.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] ?? "";
      const haystack = args.caseSensitive ? line : line.toLowerCase();
      const matched = args.literal
        ? haystack.includes(literalQuery)
        : regex?.test(line) === true;
      if (!matched) continue;
      matchCount += 1;
      const contextLines = args.contextLines ?? 0;
      const start = Math.max(0, index - contextLines);
      const end = Math.min(lines.length - 1, index + contextLines);
      for (let contextIndex = start; contextIndex <= end; contextIndex += 1) {
        pushLine(file, contextIndex + 1, lines[contextIndex] ?? "", contextIndex === index);
      }
      if (args.maxResults && matchCount >= args.maxResults) {
        return {
          lines: results,
          limitedByMaxResults: true,
        };
      }
    }
  }
  return {
    lines: results,
    limitedByMaxResults: false,
  };
}

async function listWorkspaceEntries(args: {
  workspaceRoot: string;
  dirPath: string;
  maxDepth: number;
  maxResults?: number;
}) {
  const entries: string[] = [];
  let truncated = false;
  let limitedByMaxDepth = false;
  const visit = async (dirPath: string, depth: number) => {
    if (truncated) return;
    const names = (await readdir(dirPath)).sort((left, right) => left.localeCompare(right));
    for (const name of names) {
      if (truncated) break;
      const absolutePath = resolve(dirPath, name);
      const info = await stat(absolutePath);
      // Emit paths relative to the requested directory (the Cursor ls bridge
      // feeds these to buildLsResultFromToolResult, which prepends the requested
      // path to build absPath — so workspace-root-relative would double-prefix).
      const relativePath = relative(args.dirPath, absolutePath) || ".";
      const isDirectory = info.isDirectory();
      entries.push(isDirectory ? `${relativePath}/` : relativePath);
      if (args.maxResults && entries.length >= args.maxResults) {
        truncated = true;
        break;
      }
      if (isDirectory && depth < args.maxDepth) {
        await visit(absolutePath, depth + 1);
      } else if (isDirectory && depth >= args.maxDepth && !limitedByMaxDepth) {
        const childNames = await readdir(absolutePath);
        limitedByMaxDepth = childNames.length > 0;
      }
    }
  };
  await visit(args.dirPath, 1);
  return { entries, truncated, limitedByMaxDepth };
}

export interface InternalSearchWorkspaceArgs {
  regex?: boolean;
  include?: string;
  exclude?: string[];
  includeIgnored?: boolean;
  resolveRipgrepBinary?: () => string | null;
  resolveGrepBinary?: () => string | null;
  workspaceRoot: string;
  path?: string;
  query: string;
  caseSensitive?: boolean;
  maxResults?: number;
  contextLines?: number;
  confirmExternalFileAccess?: (request: PermissionRequest) => Promise<boolean>;
}

export interface InternalListWorkspaceEntriesArgs {
  workspaceRoot: string;
  path?: string;
  maxDepth?: number;
  maxResults?: number;
  confirmExternalFileAccess?: (request: PermissionRequest) => Promise<boolean>;
}

/**
 * Internal search primitive (Cursor grep bridge). Replicates the legacy
 * searchFilesTool internals: rg → grep → JS fallback, default case-sensitive,
 * `literal:false` treats the query as a regex. Output lines are
 * `path:line:content` (+ context lines with `-` separators) and metadata
 * reports the search engine used. Respects resolveLocalWorkspaceToolPath path
 * safety and ALWAYS_EXCLUDED_GLOBS exclusion semantics.
 */
export async function internalSearchWorkspace(args: InternalSearchWorkspaceArgs): Promise<AgentRuntimeToolResult> {
  const requestedPath = args.path ?? ".";
  if (!args.query) throw new Error("internalSearchWorkspace requires a non-empty query.");
  const searchPath = await resolveLocalWorkspaceToolPath({
    workspaceRoot: args.workspaceRoot,
    requestedPath,
    allowRuntimeOwnedSpill: true,
    ...(args.confirmExternalFileAccess ? { confirmExternalFileAccess: args.confirmExternalFileAccess } : {}),
  });
  const workspaceRoot = resolve(args.workspaceRoot);
  const inside = isPathInsideWorkspace({ workspaceRoot, targetPath: searchPath });
  const result = await searchFileTextMatches({
    root: inside ? workspaceRoot : searchPath,
    target: inside ? normalizeWorkspaceRelativePath({ workspaceRoot, targetPath: searchPath }) : ".",
    query: args.query,
    regex: args.regex ?? true,
    caseSensitive: args.caseSensitive !== false,
    contextLines: args.contextLines,
    maxResults: args.maxResults ?? 200,
    includeIgnored: args.includeIgnored ?? (args.workspaceRoot.includes(".worktrees") || !inside),
    absolutePaths: !inside,
    exclude: [...(inside ? ALWAYS_EXCLUDED_GLOBS : []), ...(args.exclude ?? [])],
    include: args.include,
    resolveRipgrepBinary: args.resolveRipgrepBinary,
    resolveGrepBinary: args.resolveGrepBinary,
  });
  const outputLines = result.matches.flatMap((match) => [
    ...match.before.map((line, index) => `${match.path}:${Math.max(1, match.line - match.before.length + index)}-${line}`),
    `${match.path}:${match.line}:${match.text}`,
    ...match.after.map((line, index) => `${match.path}:${match.line + index + 1}-${line}`),
  ]);
  const rawContent = scrubSecrets(outputLines.join("\n")).cleaned;
  const content = truncateToolOutput(rawContent, SEARCH_OUTPUT_CHAR_LIMIT);

  return {
    content,
    metadata: {
      query: args.query,
      path: requestedPath,
      searchedPath: inside ? normalizeWorkspaceRelativePath({ workspaceRoot, targetPath: searchPath }) : ".",
      count: outputLines.length,
      matchCount: result.totalMatches,
      totalMatches: result.totalMatches,
      matchedFiles: Array.from(new Set(result.matches.map((match) => match.path))),
      truncated: result.truncated || content.length !== rawContent.length,
      limitedByMaxResults: result.truncated,
      ...(args.maxResults ? { maxResults: args.maxResults } : {}),
      searchEngine: result.engine,
    },
  };
}
/**
 * Internal list primitive (Cursor ls bridge). Replicates the legacy
 * listWorkspaceEntries: readdir+stat, directories emitted with a trailing "/",
 * recursion bounded by maxDepth (default 1 → direct children only). Cursor's
 * buildLsResultFromToolResult parses "/"-suffixed lines into childrenDirs and
 * the rest into childrenFiles, so maxDepth=1 yields only direct children
 * (e.g. under `src`, `a.ts` and `components/` but not `components/Button.tsx`).
 */
export async function internalListWorkspaceEntries(args: InternalListWorkspaceEntriesArgs): Promise<AgentRuntimeToolResult> {
  const requestedPath = args.path ?? ".";
  const maxDepth = args.maxDepth ?? 1;
  const maxResults = args.maxResults;
  const dirPath = await resolveLocalWorkspaceToolPath({
    workspaceRoot: args.workspaceRoot,
    requestedPath,
    ...(args.confirmExternalFileAccess
      ? { confirmExternalFileAccess: args.confirmExternalFileAccess }
      : {}),
  });
  const listed = await listWorkspaceEntries({
    workspaceRoot: args.workspaceRoot,
    dirPath,
    maxDepth,
    ...(maxResults !== undefined ? { maxResults } : {}),
  });
  return {
    content: listed.entries.join("\n"),
    metadata: {
      path: requestedPath,
      count: listed.entries.length,
      maxDepth,
      truncated: listed.truncated,
      limitedByMaxResults: listed.truncated,
      limitedByMaxDepth: listed.limitedByMaxDepth,
      ...(maxResults !== undefined ? { maxResults } : {}),
    },
  };
}

async function globFilesTool(args: {
  call: AgentRuntimeToolCallInput;
  workspaceRoot: string;
  confirmExternalFileAccess?: (request: PermissionRequest) => Promise<boolean>;
  resolveRipgrepBinary?: () => string | null;
}): Promise<AgentRuntimeToolResult> {
  const parsed = parseWorkspaceToolArguments(args.call.arguments);
  const warnings: string[] = [];
  const pattern = requireWorkspaceGlobPattern(parsed);
  const exclude = readWorkspaceExcludeGlobs(parsed);
  const maxResults = readWorkspaceMaxResults(parsed, warnings);
  const requestedPath = pickFirstAlias(parsed, PATH_FIELD_ALIASES) ?? ".";
  const includeIgnored = parsed.includeIgnored === true || args.workspaceRoot.includes(".worktrees");
  const searchPath = await resolveLocalWorkspaceToolPath({
    workspaceRoot: args.workspaceRoot,
    requestedPath,
    ...(args.confirmExternalFileAccess
      ? { confirmExternalFileAccess: args.confirmExternalFileAccess }
      : {}),
  });
  const relativeSearchPath = normalizeWorkspaceRelativePath({
    workspaceRoot: resolve(args.workspaceRoot),
    targetPath: searchPath,
  });
  const pathPrefix = relativeSearchPath === "." ? "" : `${relativeSearchPath.replace(/\/+$/, "")}/`;
  const rgBinary = (args.resolveRipgrepBinary ?? resolveRipgrepBinary)();
  let searchEngine: Extract<WorkspaceSearchEngine, "ripgrep" | "js"> = "js";
  let exitCode = 0;
  let files: string[] = [];

  if (rgBinary) {
    const command = [
      rgBinary,
      "--files",
      "--hidden",
      ...(includeIgnored ? ["--no-ignore"] : []),
      "--glob",
      pattern,
      "--glob",
      "!node_modules",
      "--glob",
      "!.git",
      ...exclude.flatMap((excludePattern) => ["--glob", `!${excludePattern}`]),
      ...(relativeSearchPath === "." ? [] : [relativeSearchPath]),
    ];
    const result = await runWorkspaceCommand({
      workspaceRoot: args.workspaceRoot,
      command,
    });
    exitCode = result.exitCode;
    if (result.spawnFailed) {
      files = scanWorkspaceGlobFiles({
        workspaceRoot: args.workspaceRoot,
        pattern,
        relativeSearchPath,
        exclude,
      });
      files = await filterRootGitignoredFiles({
        workspaceRoot: args.workspaceRoot,
        files,
        includeIgnored,
      });
      searchEngine = "js";
    } else {
      files = result.stdout
        .split(/\r?\n/)
        .map((line) => line.trim().replace(/^\.\//, ""))
        .filter(Boolean)
        .filter((line) => !pathPrefix || line === relativeSearchPath || line.startsWith(pathPrefix))
        .sort((left, right) => left.localeCompare(right));
      files = await filterRootGitignoredFiles({
        workspaceRoot: args.workspaceRoot,
        files,
        includeIgnored,
      });
      if (files.length === 0 && (includeIgnored || !(await hasRootGitignore(args.workspaceRoot)))) {
        files = scanWorkspaceGlobFiles({
          workspaceRoot: args.workspaceRoot,
          pattern,
          relativeSearchPath,
          exclude,
        });
        searchEngine = "js";
      } else {
        searchEngine = "ripgrep";
      }
    }
  } else {
    files = scanWorkspaceGlobFiles({
      workspaceRoot: args.workspaceRoot,
      pattern,
      relativeSearchPath,
      exclude,
    });
    files = await filterRootGitignoredFiles({
      workspaceRoot: args.workspaceRoot,
      files,
      includeIgnored,
    });
    searchEngine = "js";
  }
  const commandLimitedByMaxResults = false;
  const totalCount = commandLimitedByMaxResults ? undefined : files.length;
  const limitedFiles = maxResults ? files.slice(0, maxResults) : files;
  const limitedByMaxResults = commandLimitedByMaxResults || limitedFiles.length < (totalCount ?? limitedFiles.length);
  const activity = extractActivity(parsed);
  return {
    content: limitedFiles.join("\n"),
    metadata: {
      pattern,
      effectivePattern: pathPrefix ? `${pathPrefix}${pattern}` : pattern,
      path: requestedPath,
      searchedPath: relativeSearchPath,
      exclude,
      includeIgnored,
      count: limitedFiles.length,
      ...(totalCount === undefined ? {} : { totalCount }),
      truncated: limitedByMaxResults,
      limitedByMaxResults,
      ...(maxResults ? { maxResults } : {}),
      exitCode,
      searchEngine,
      ...(warnings.length ? { warnings } : {}),
      ...(activity ? { activity } : {}),
    },
  };
}

async function resolveVisualStateBaseUrl(args: {
  explicitBaseUrl?: string;
}) {
  if (args.explicitBaseUrl) return args.explicitBaseUrl;
  return DEFAULT_LOCAL_API_ORIGIN;
}

/**
 * Persist the PNG of a render that started *after* the caller's approval.
 *
 * The approval above is deliberately re-checked here: it was granted before the
 * browser launched, and the agent has `execShell` during the whole render
 * (startup + navigation, up to `commandTimeoutMs`). Swapping `shots/` for a
 * symlink to an external directory in that window used to land the PNG outside
 * the workspace, because the renderer wrote it with its own path-only check.
 * Now the write happens here, after a *fresh* containment resolution, through
 * the fd-verified binary writer — so a swapped directory is rejected before
 * anything exists outside, and the residual race is the microsecond one the
 * descriptor check closes.
 */
export async function persistApprovedScreenshot(args: {
  workspaceRoot: string;
  approval: WorkspacePathGuardSuccess;
  bytes: Uint8Array;
}): Promise<void> {
  const fresh = await resolveWorkspaceSafePath({
    workspaceRoot: args.workspaceRoot,
    targetPath: args.approval.path,
    requestedPath: args.approval.requested,
  });
  if (!fresh.ok) throw workspacePathGuardError(fresh);
  if (!fresh.insideWorkspace) {
    // Same policy the tool enforced before rendering: a screenshot never leaves
    // the workspace, so a path that stopped being inside is a rejection.
    throw workspacePathGuardError({
      ok: false,
      error: "path_outside_workspace",
      target: args.approval.requested,
    });
  }
  await ensureGuardedParentDirectory({
    workspaceRoot: args.workspaceRoot,
    fileApproval: fresh,
  });
  await writeGuardApprovedBinaryFile(fresh, args.bytes);
}

async function captureVisualStateTool(args: {
  call: AgentRuntimeToolCallInput;
  workspaceRoot: string;
  commandTimeoutMs?: number;
  confirmExternalFileAccess?: (request: PermissionRequest) => Promise<boolean>;
}): Promise<AgentRuntimeToolResult> {
  try {
    const parsed = parseWorkspaceToolArguments(args.call.arguments);
    const captureArgs = readVisualStateCaptureArgs(parsed);
    const capability = visualRendererCapability();
    if (!capability.available) return { content: `captureVisualState unavailable: ${capability.reason}`, metadata: { ok: false, rendererAvailable: false } };
    const baseUrl = await resolveVisualStateBaseUrl({ explicitBaseUrl: captureArgs.baseUrl });
    const pageUrl = new URL(captureArgs.path, baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`).href;
    // Both paths are written by this tool, so both go through exactly the same
    // boundary as writeFile (approval → guarded mkdir → fd-verified write). No
    // exception is claimed here: the screenshot is NOT written by the renderer
    // (it only returns the bytes), because its write would happen after the
    // whole browser render — an unbounded window in which the approved
    // directory can be swapped for a symlink. See persistApprovedScreenshot.
    const fileApprovalArgs = args.confirmExternalFileAccess
      ? { confirmExternalFileAccess: args.confirmExternalFileAccess }
      : {};
    const screenshotApproval = await resolveLocalWorkspaceToolApproval({
      workspaceRoot: args.workspaceRoot,
      requestedPath: captureArgs.screenshotPath,
      ...fileApprovalArgs,
    });
    if (!screenshotApproval.insideWorkspace) {
      throw new Error(
        `captureVisualState screenshotPath must stay inside the workspace: ${captureArgs.screenshotPath}`,
      );
    }
    const metricsApproval = await resolveLocalWorkspaceToolApproval({
      workspaceRoot: args.workspaceRoot,
      requestedPath: captureArgs.metricsPath,
      ...fileApprovalArgs,
    });
    await ensureGuardedParentDirectory({
      workspaceRoot: args.workspaceRoot,
      fileApproval: screenshotApproval,
    });
    await ensureGuardedParentDirectory({
      workspaceRoot: args.workspaceRoot,
      fileApproval: metricsApproval,
    });
    const screenshotPath = screenshotApproval.path;
    const metricsPath = metricsApproval.path;
    const rendered = await renderVisualPage({ ...captureArgs, workspaceRoot: args.workspaceRoot, url: pageUrl, screenshotPath, timeoutMs: args.commandTimeoutMs,
      persistScreenshot: (bytes) => persistApprovedScreenshot({ workspaceRoot: args.workspaceRoot, approval: screenshotApproval, bytes }) });
    const metrics = { ...captureArgs, ...rendered, scrollSelector: captureArgs.scrollSelector ?? null,
      focusSelector: captureArgs.focusSelector ?? null, expectText: captureArgs.expectText ?? null };
    await writeGuardApprovedFile(metricsApproval, JSON.stringify(metrics, null, 2));
    const image = await readLocalImage(screenshotPath);
    // Preserve legacy path/metrics fields; script/args are explicitly retired.
    return {
      content: [`pageUrl: ${metrics.pageUrl}`, `screenshotPath: ${captureArgs.screenshotPath}`, `metricsPath: ${captureArgs.metricsPath}`, `waitSelector: ${captureArgs.waitSelector}`,
        ...(captureArgs.focusSelector ? [`focusSelector: ${captureArgs.focusSelector}`] : []),
        ...(captureArgs.expectText ? [`expectText: ${captureArgs.expectText}`] : []),
        formatImageSummary({ kind: "screenshot", ...image.imageSummary })].join("\n"),
      images: image.images,
      metadata: {
        ...captureArgs,
        ...metrics,
        ok: true,
        exitCode: 0,
        baseUrl,
        script: null,
        args: [],
        compatibilityVersion: 2,
        compatibilityNote: "Platform rendering replaces workspace scripts; script/args/stdoutTail no longer describe a subprocess. Existing page metrics and path fields are retained.",
        imageArtifacts: [{
          path: screenshotPath,
          kind: "screenshot" as const,
          width: image.imageSummary.width,
          height: image.imageSummary.height,
          bytes: image.imageSummary.bytes,
        }],
      },
    };
  } catch (error) {
    return { content: `captureVisualState failed: ${toErrorMessage(error)}`, metadata: { ok: false } };
  }
}

async function execShellTool(args: {
  call: AgentRuntimeToolCallInput;
  workspaceRoot: string;
  commandTimeoutMs?: number;
  maxCommandTimeoutMs?: number;
  commandOutputLimit?: number;
  commandPrefix?: string[];
  deniedEnvVars?: readonly string[];
  restrictToWorkspace?: boolean;
  abortSignal?: AbortSignal;
  detachMs?: number;
  disableBackgroundDetach?: boolean;
  confirmed?: boolean;
  enableDestructiveShellGuard?: boolean;
  confirmDestructiveAction?: (request: PermissionRequest) => Promise<import("./actionGate").HostConfirmDecision>;
  blockDestructiveWithoutConfirmation?: boolean;
  onInvoke?: (capability: string, input: unknown) => void | Promise<void>;
}): Promise<AgentRuntimeToolResult> {
  return invokeCapability(
    "execShell",
    args.call.arguments,
    {
      workspaceRoot: args.workspaceRoot,
      commandTimeoutMs: args.commandTimeoutMs,
      maxCommandTimeoutMs: args.maxCommandTimeoutMs,
      commandOutputLimit: args.commandOutputLimit,
      commandPrefix: args.commandPrefix,
      deniedEnvVars: args.deniedEnvVars,
      restrictToWorkspace: args.restrictToWorkspace,
      abortSignal: args.abortSignal,
      detachMs: args.detachMs,
      disableBackgroundDetach: args.disableBackgroundDetach,
      confirmed: args.confirmed,
      enableDestructiveShellGuard: args.enableDestructiveShellGuard,
      confirmDestructiveAction: args.confirmDestructiveAction,
      blockDestructiveWithoutConfirmation: args.blockDestructiveWithoutConfirmation,
      onInvoke: args.onInvoke,
      // Ownership is captured here (launch time) from the host-injected turn
      // context, never re-derived when the task later reaches a terminal state.
      owner: readProcessOwner(args.call.runtimeContext),
    },
  );
}

export {
  LAUNCH_PROCESS_STREAM_RING_CHARS,
  LAUNCH_PROCESS_STREAM_CAPTURE_MAX_CHARS,
  createLaunchProcessStreamCapture,
  type LaunchProcessStreamCapture,
};

function sanitizeProcessOutputField(text: string): string {
  if (!text) return text;
  return scrubSecrets(sanitizeToolOutputText(text)).cleaned;
}

async function launchProcessTool(args: {
  call: AgentRuntimeToolCallInput;
  workspaceRoot: string;
  commandPrefix?: string[];
  deniedEnvVars?: readonly string[];
  restrictToWorkspace?: boolean;
  abortSignal?: AbortSignal;
}): Promise<AgentRuntimeToolResult> {
  const parsed = parseWorkspaceToolArguments(args.call.arguments);
  const command = requireShellCommand(parsed, args.call.name);
  if (args.restrictToWorkspace) {
    const escapeToken = findWorkspaceShellEscapeToken(command);
    if (escapeToken) {
      return buildWorkspaceShellEscapeBlockedResult({ command, token: escapeToken });
    }
  }

  const parsedRecord = parsed as Record<string, unknown>;
  let compiledReadyPattern: { regex: LinearRegex; pattern: string } | undefined;
  if (parsedRecord.readyPattern !== undefined && parsedRecord.readyPattern !== null) {
    const compiled = compileProcessOutputPattern(parsedRecord.readyPattern, "readyPattern");
    if (!compiled.ok) {
      return {
        content: JSON.stringify({
          outcome: "invalid-arguments",
          detail: compiled.detail,
        }),
        metadata: { command, status: "invalid-arguments", tool: args.call.name },
      };
    }
    compiledReadyPattern = { regex: compiled.regex, pattern: compiled.pattern };
  }

  const labelArg = readTrimmedString(parsedRecord.label);
  const label = labelArg || deriveLabel(command);
  const persist = readBoolean(parsed, "persist");

  const fullCommand = buildWorkspaceShellCommand({
    toolName: args.call.name,
    command,
    shell: parsed.shell,
  });

  const cmdArgs = [
    ...(args.commandPrefix ?? []),
    ...fullCommand,
  ];

  const owner = readProcessOwner(args.call.runtimeContext);
  const detached = process.platform !== "win32";
  const proc = spawnChildProcess(cmdArgs[0] ?? "", cmdArgs.slice(1), {
    cwd: resolve(args.workspaceRoot),
    env: workspaceChildEnv(
      { ...process.env, ...getShellChildEnvironment() },
      process.platform,
      [
        ...(args.deniedEnvVars ?? []),
        ...(getActiveRedLineTargets()?.deniedEnvVars ?? []),
        ...(getDialogRedLineTargets(owner?.dialogId)?.deniedEnvVars ?? []),
      ],
    ),
    stdio: ["ignore", "pipe", "pipe"],
    detached,
    windowsHide: true,
  });

  // P1 wake-safety backpressure fix: drain both pipes continuously from spawn
  // into bounded captures. Without this, a chatty process (test run, dev
  // server banner storm) fills the ~64KB OS pipe buffer, blocks on write,
  // never exits — and the terminal notice would carry no output at all.
  // Each capture keeps a tail ring for the inline capsule AND the full
  // output (bounded) for the close-time spill, so an evicted stream stays
  // recoverable instead of silently losing its head.
  const stdoutCapture = createLaunchProcessStreamCapture();
  const stderrCapture = createLaunchProcessStreamCapture();
  const liveOutput = createProcessLiveOutput({
    stdout: stdoutCapture,
    stderr: stderrCapture,
  });
  proc.stdout?.on("data", (chunk: string | Buffer) => liveOutput.pushStdout(chunk));
  proc.stderr?.on("data", (chunk: string | Buffer) => liveOutput.pushStderr(chunk));
  proc.stdout?.on("error", () => {});
  proc.stderr?.on("error", () => {});

  const pid = proc.pid;
  if (typeof pid !== "number") {
    // Prevent an uncaught async 'error' event (e.g. ENOENT) after pid-less spawn failure.
    proc.once("error", () => {});
    liveOutput.releaseFullCapture();
    liveOutput.markClosed();
    return {
      content: JSON.stringify({ error: "Failed to spawn child process" }),
      metadata: { command, status: "failed" },
    };
  }

  const pgid = pid;
  const registry = getProcessRegistry();
  const envelope = registry.add({
    pid,
    pgid,
    command,
    label,
    persist,
    // Launch-time ownership: the dialog/turn that asked for this background
    // task. Terminal-time resume reads this record, never "current dialog".
    owner: readProcessOwner(args.call.runtimeContext),
  });
  registry.attachLiveOutput(envelope.taskId, liveOutput);

  const cleanupChildOnHostSignal: NodeJS.SignalsListener = (signal) => {
    try {
      if (detached) {
        process.kill(-pid, signal);
      } else {
        process.kill(pid, signal);
      }
    } catch {
      // already exited
    }
  };

  if (detached) {
    process.once("SIGHUP", cleanupChildOnHostSignal);
    process.once("SIGTERM", cleanupChildOnHostSignal);
    process.once("SIGINT", cleanupChildOnHostSignal);
  }

  let finalized = false;
  const finalizeLaunchExit = (exitCode: number, spawnError?: unknown) => {
    if (finalized) return;
    finalized = true;
    if (detached) {
      (process as any).removeListener("SIGHUP", cleanupChildOnHostSignal);
      (process as any).removeListener("SIGTERM", cleanupChildOnHostSignal);
      (process as any).removeListener("SIGINT", cleanupChildOnHostSignal);
    }
    if (spawnError !== undefined) {
      liveOutput.pushStderr(`spawn failed: ${toErrorMessage(spawnError)}\n`);
    }
    // P1: bounded result capsule from the drained captures (exitCode,
    // duration, stdout/stderr tail, spill ref with the full output when
    // truncated). Natural exits only — a
    // user stop already terminaled the record as "stopped" (no capsule), and
    // markExited is a no-op for non-running statuses, so this never rewrites
    // a user kill. Wake semantics stay unchanged (notice-only, not-promoted).
    let capsule: ProcessTaskResultCapsule | undefined;
    try {
      capsule = buildProcessTaskResultCapsule({
        // The full captured output (bounded prefix when the process was
        // extremely chatty): the module tails it for the inline capsule and
        // spills it for recovery. Provenance carries the live original-stream
        // counters so truncated/spill metadata never derives from the ring.
        stdout: stdoutCapture.text(),
        stderr: stderrCapture.text(),
        stdoutTail: stdoutCapture.tailText(),
        stderrTail: stderrCapture.tailText(),
        exitCode,
        // Duration measured from the registry envelope's startedAt (spawn).
        startedAt: envelope.startedAt,
        workspaceRoot: args.workspaceRoot,
        streamProvenance: {
          stdout: {
            evicted: stdoutCapture.evicted(),
            totalChars: stdoutCapture.totalChars(),
            totalLines: stdoutCapture.totalLines(),
          },
          stderr: {
            evicted: stderrCapture.evicted(),
            totalChars: stderrCapture.totalChars(),
            totalLines: stderrCapture.totalLines(),
          },
        },
      });
    } catch {
      // Fail-open: a missing capsule must not swallow the terminal event.
    }
    liveOutput.releaseFullCapture();
    liveOutput.markClosed();
    registry.markExited(pid, exitCode, capsule, envelope.taskId);
  };

  proc.once("error", (error) => finalizeLaunchExit(127, error));
  proc.once("close", (code) => finalizeLaunchExit(code ?? 1));

  const activity = extractActivity(parsed);
  if (compiledReadyPattern) {
    const readyResult = await waitForProcessReady({
      taskId: envelope.taskId,
      liveOutput,
      registry,
      regex: compiledReadyPattern.regex,
      timeoutMs: parsedRecord.readyTimeoutMs,
      abortSignal: args.abortSignal,
    });
    const safeMatchedLine = readyResult.matchedLine !== undefined
      ? sanitizeProcessOutputField(readyResult.matchedLine)
      : undefined;
    const safeStdoutTail = sanitizeProcessOutputField(readyResult.stdoutTail);
    const safeStderrTail = sanitizeProcessOutputField(readyResult.stderrTail);
    const resultData = {
      pid,
      label,
      taskId: envelope.taskId,
      status: readyResult.status,
      ...(readyResult.exitCode !== undefined ? { exitCode: readyResult.exitCode } : {}),
      ready: readyResult.ready,
      readyOutcome: readyResult.readyOutcome,
      ...(readyResult.matchedStream ? { matchedStream: readyResult.matchedStream } : {}),
      ...(safeMatchedLine !== undefined ? { matchedLine: safeMatchedLine } : {}),
      waitedMs: readyResult.waitedMs,
      ...(readyResult.timeoutMs !== undefined ? { timeoutMs: readyResult.timeoutMs } : {}),
      ...(readyResult.timeoutClamped ? { timeoutClamped: true as const } : {}),
      cursor: readyResult.cursor,
      stdoutTail: safeStdoutTail,
      stderrTail: safeStderrTail,
      truncated: readyResult.truncated,
      ...(readyResult.scanIncomplete ? { scanIncomplete: true as const } : {}),
    };
    return {
      content: JSON.stringify(resultData),
      metadata: {
        command,
        pid,
        label,
        status: readyResult.status,
        taskId: envelope.taskId,
        ready: readyResult.ready,
        readyOutcome: readyResult.readyOutcome,
        waitedMs: readyResult.waitedMs,
        executionState: readyResult.status === "running" ? "background" : "terminal",
        trackedBackgroundTask: true,
        completionNotification: "next-turn-notice",
        processLaunch: { pid, label, taskId: envelope.taskId, status: readyResult.status },
        ...(activity ? { activity } : {}),
      },
    };
  }

  const resultData = { pid, label, taskId: envelope.taskId, status: "running" as const };

  return {
    content: JSON.stringify(resultData),
    metadata: {
      command,
      pid,
      label,
      status: "running",
      taskId: envelope.taskId,
      // P0 machine-readable execution state (consistent with the real wake
      // contract): a real background task from birth, but ambient — its
      // terminal result rides the next real turn's notice, not an automatic
      // completion turn.
      executionState: "background",
      trackedBackgroundTask: true,
      completionNotification: "next-turn-notice",
      processLaunch: resultData,
      ...(activity ? { activity } : {}),
    },
  };
}

async function listProcessesTool(args: {
  call: AgentRuntimeToolCallInput;
}): Promise<AgentRuntimeToolResult> {
  const { includeFinished } = parseWorkspaceToolArguments(args.call.arguments) as { includeFinished?: unknown };
  const list = getProcessRegistry().list()
    .filter((task) => includeFinished === true || task.status === "running")
    .map(toProcessTaskView);
  return {
    content: JSON.stringify(list),
    metadata: {
      count: list.length,
      processes: list,
    },
  };
}

async function readProcessOutputTool(args: {
  call: AgentRuntimeToolCallInput;
  abortSignal?: AbortSignal;
}): Promise<AgentRuntimeToolResult> {
  const parsed = parseWorkspaceToolArguments(args.call.arguments) as Record<string, unknown>;
  const taskId = requireTaskId(parsed);
  if (!taskId) return missingTaskIdResult(args.call.name);
  const result = await runReadProcessOutput({
    taskId,
    cursor: parsed.cursor,
    stream: parsed.stream,
    maxChars: parsed.maxChars,
    waitForPattern: parsed.waitForPattern,
    timeoutMs: parsed.timeoutMs,
    registry: getProcessRegistry(),
    abortSignal: args.abortSignal,
  });
  const sanitized = "stdout" in result
    ? {
        ...result,
        stdout: sanitizeProcessOutputField(result.stdout),
        stderr: sanitizeProcessOutputField(result.stderr),
        ...("matchedLine" in result && result.matchedLine !== undefined
          ? { matchedLine: sanitizeProcessOutputField(result.matchedLine) }
          : {}),
      }
    : result;
  return {
    content: JSON.stringify(sanitized),
    metadata: {
      taskId,
      outcome: sanitized.outcome,
      ...("status" in sanitized && sanitized.status ? { status: sanitized.status } : {}),
      ...("cursor" in sanitized && sanitized.cursor ? { cursor: sanitized.cursor } : {}),
      ...("exitCode" in sanitized && sanitized.exitCode !== undefined
        ? { exitCode: sanitized.exitCode }
        : {}),
      ...("waitedMs" in sanitized && sanitized.waitedMs !== undefined
        ? { waitedMs: sanitized.waitedMs }
        : {}),
    },
  };
}

// --- ProcessTask follow-up executors (Phase 1) --------------------------------
// Thin adapters: argument parsing + result envelope only. All behaviour lives
// in ./processTaskTools so it is testable without spawning anything.

function requireTaskId(parsed: Record<string, unknown>): string | undefined {
  return readTrimmedString(parsed.taskId);
}

function missingTaskIdResult(toolName: string): AgentRuntimeToolResult {
  return {
    content: JSON.stringify({
      outcome: "invalid-arguments",
      detail: `${toolName} requires a taskId (see tasks for current handles).`,
    }),
    metadata: { status: "invalid-arguments", tool: toolName },
  };
}

async function taskWaitTool(args: {
  call: AgentRuntimeToolCallInput;
  pollIntervalMs?: number;
}): Promise<AgentRuntimeToolResult> {
  const parsed = parseWorkspaceToolArguments(args.call.arguments) as Record<string, unknown>;
  const taskId = requireTaskId(parsed);
  if (!taskId) return missingTaskIdResult(args.call.name);
  const result = await runTaskWait({
    taskId,
    timeoutMs: parsed.timeoutMs,
    registry: getProcessRegistry(),
    ...(args.pollIntervalMs !== undefined ? { pollIntervalMs: args.pollIntervalMs } : {}),
  });
  return {
    content: JSON.stringify(result),
    metadata: {
      taskId,
      outcome: result.outcome,
      ...("status" in result && result.status ? { status: result.status } : {}),
      ...("cursor" in result ? { cursor: result.cursor } : {}),
      ...("exitCode" in result && result.exitCode !== undefined
        ? { exitCode: result.exitCode }
        : {}),
    },
  };
}

async function taskLogsTool(args: {
  call: AgentRuntimeToolCallInput;
  workspaceRoot: string;
  commandOutputLimit?: number;
}): Promise<AgentRuntimeToolResult> {
  const parsed = parseWorkspaceToolArguments(args.call.arguments) as Record<string, unknown>;
  const taskId = requireTaskId(parsed);
  if (!taskId) return missingTaskIdResult(args.call.name);
  const result = runTaskLogs({
    taskId,
    cursor: parsed.cursor,
    registry: getProcessRegistry(),
  });
  const rendered = formatTaskLogsContent(result, {
    ...(args.commandOutputLimit !== undefined
      ? { outputLimit: args.commandOutputLimit }
      : {}),
    workspaceRoot: args.workspaceRoot,
  });
  return {
    content: rendered.content,
    metadata: {
      taskId,
      outcome: result.outcome,
      ...("status" in result && result.status ? { status: result.status } : {}),
      ...("cursor" in result ? { cursor: result.cursor } : {}),
      ...("events" in result ? { eventCount: result.events.length } : {}),
      ...(rendered.logRef ? { logRef: rendered.logRef } : {}),
    },
  };
}

async function taskStopTool(args: {
  call: AgentRuntimeToolCallInput;
  graceMs?: number;
}): Promise<AgentRuntimeToolResult> {
  const parsed = parseWorkspaceToolArguments(args.call.arguments) as Record<string, unknown>;
  const taskId = requireTaskId(parsed);
  if (!taskId) return missingTaskIdResult(args.call.name);
  const result = await runTaskStop({
    taskId,
    registry: getProcessRegistry(),
    ...(args.graceMs !== undefined ? { graceMs: args.graceMs } : {}),
  });
  return {
    content: JSON.stringify(result),
    metadata: {
      taskId,
      outcome: result.outcome,
      ...("status" in result ? { status: result.status } : {}),
      ...("pid" in result ? { pid: result.pid } : {}),
      ...("signal" in result ? { signal: result.signal } : {}),
    },
  };
}

async function tasksTool(_args: {
  call: AgentRuntimeToolCallInput;
}): Promise<AgentRuntimeToolResult> {
  const result = runTasks({ registry: getProcessRegistry() });
  return {
    content: JSON.stringify(result),
    metadata: { count: result.count, tasks: result.tasks },
  };
}

async function openDesktopPreviewTool(args: {
  call: AgentRuntimeToolCallInput;
}): Promise<AgentRuntimeToolResult> {
  const parsed = parseWorkspaceToolArguments(args.call.arguments) as Record<string, unknown>;
  const url = asTrimmedString(parsed.url);
  if (!url) {
    return {
      content: JSON.stringify({ error: "openDesktopPreview requires a non-empty url." }),
      metadata: { status: "failed" },
    };
  }
  try {
    const parsedUrl = new URL(url);
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      return {
        content: JSON.stringify({ error: "url must be an absolute http(s) URL." }),
        metadata: { status: "failed" },
      };
    }
  } catch {
    return {
      content: JSON.stringify({ error: "url must be an absolute http(s) URL." }),
      metadata: { status: "failed" },
    };
  }

  const port = Number(process.env.NOLO_DESKTOP_SERVER_PORT ?? 3233);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/desktop/preview/open`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-nolo-desktop-tool": "1",
      },
      body: JSON.stringify({ url }),
    });
    const bodyText = await response.text();
    let body: unknown;
    try {
      body = JSON.parse(bodyText);
    } catch {
      body = { raw: bodyText };
    }
    if (!response.ok) {
      const message = isRecord(body) && typeof body.error === "string"
        ? body.error
        : `preview open failed (HTTP ${response.status})`;
      return {
        content: JSON.stringify({ error: message }),
        metadata: { status: "failed", httpStatus: response.status },
      };
    }
    return {
      content: JSON.stringify({ ok: true, url, note: "desktop preview opened" }),
      metadata: { status: "done", url },
    };
  } catch (error) {
    return {
      content: JSON.stringify({
        error:
          "Desktop preview bridge unreachable; this tool only works inside Nolo Desktop. " +
          toErrorMessage(error),
      }),
      metadata: { status: "failed" },
    };
  }
}

export function createLocalWorkspaceToolExecutors(args: LocalWorkspaceToolArgs) {
  const fileAccess = args.confirmExternalFileAccess
    ? { confirmExternalFileAccess: args.confirmExternalFileAccess }
    : {};
  // One dedup ledger per executor map (per session/turn): readFile answers
  // repeated reads of unchanged, still-in-context ranges with a notice.
  // readFileNoLedger (machine tool-invocation route) opts out entirely —
  // every readFile returns real content (M3 isolation); TUI keeps the ledger.
  const readFileLedger = args.readFileNoLedger === true ? null : new Map<string, LedgerEntry>();
  return {
    editFile: (call: AgentRuntimeToolCallInput) => editFileTool({
      call,
      workspaceRoot: args.workspaceRoot,
      ...fileAccess,
    }),
    searchFiles: async (call: AgentRuntimeToolCallInput) => {
      const parsed = parseWorkspaceToolArguments(call.arguments) as unknown as Record<string, unknown>;
      const query = parsed.query === undefined ? parsed.pattern : parsed.query;
      if (typeof query !== "string" || !query.length) throw new Error("searchFiles requires a non-empty query.");
      for (const key of ["regex", "caseSensitive", "includeIgnored"]) {
        if (parsed[key] !== undefined && typeof parsed[key] !== "boolean") throw new Error(`${key} must be a boolean.`);
      }
      for (const key of ["path", "include"]) {
        if (parsed[key] !== undefined && typeof parsed[key] !== "string") throw new Error(`${key} must be a string.`);
      }
      if (parsed.exclude !== undefined && (!Array.isArray(parsed.exclude) || !parsed.exclude.every((item) => typeof item === "string"))) throw new Error("exclude must be an array of strings.");
      for (const [key, min, max] of [["contextLines", 0, 5], ["maxResults", 1, 1000]] as const) {
        if (parsed[key] !== undefined && (!Number.isInteger(parsed[key]) || Number(parsed[key]) < min || Number(parsed[key]) > max)) throw new Error(`${key} must be an integer from ${min} to ${max}.`);
      }
      return internalSearchWorkspace({
        workspaceRoot: args.workspaceRoot,
        query,
        path: parsed.path as string | undefined,
        regex: parsed.regex === true,
        caseSensitive: parsed.caseSensitive !== false,
        include: parsed.include as string | undefined,
        exclude: parsed.exclude as string[] | undefined ?? [],
        contextLines: parsed.contextLines as number | undefined,
        maxResults: parsed.maxResults as number | undefined ?? 100,
        includeIgnored: parsed.includeIgnored === true,
        confirmExternalFileAccess: args.confirmExternalFileAccess,
        resolveRipgrepBinary: args.resolveRipgrepBinary,
        resolveGrepBinary: args.resolveGrepBinary,
      });
    },
    globFiles: (call: AgentRuntimeToolCallInput) => globFilesTool({
      call,
      workspaceRoot: args.workspaceRoot,
      ...fileAccess,
      ...(args.resolveRipgrepBinary
        ? { resolveRipgrepBinary: args.resolveRipgrepBinary }
        : {}),
    }),
    captureHostWindow: async (call: AgentRuntimeToolCallInput) => {
      let parsed: unknown;
      try { parsed = JSON.parse(call.arguments || "{}"); }
      catch { return { content: "captureHostWindow accepts an empty JSON object" }; }
      if (!isRecord(parsed) || Object.keys(parsed).length) return { content: "captureHostWindow accepts no arguments" };
      return captureHostWindow();
    },
    read_image: async (call: AgentRuntimeToolCallInput) => {
      const parsed = parseWorkspaceToolArguments(call.arguments);
      if (Object.keys(parsed).some((key) => key !== "path" && key !== "paths")) {
        throw new Error("read_image accepts only path or paths");
      }
      // 宽容合并：模型常把 path 与 paths 一起传（2026-10-27 实测导致重试死循环）。
      // 危险的输入是「合并后为空/超 4 张/非图片」，不是多传一个等价字段。
      const mergedPaths: unknown[] = [];
      if ("paths" in parsed) {
        if (!Array.isArray(parsed.paths)) throw new Error("read_image: paths must be an array of strings");
        mergedPaths.push(...parsed.paths);
      }
      if ("path" in parsed) mergedPaths.unshift(requireWorkspaceToolPath(parsed));
      if (mergedPaths.length === 0) {
        throw new Error("read_image requires path or paths");
      }
      if (mergedPaths.length > 4) {
        throw new Error(`read_image: maximum 4 images; received ${mergedPaths.length}`);
      }
      const paths = mergedPaths;
      if (!Array.isArray(paths) || paths.length === 0 ||
          paths.some((path) => typeof path !== "string" || !path.trim())) {
        throw new Error("read_image: paths must contain 1 to 4 non-empty string paths (maximum 4 images)");
      }
      const imagePaths = paths.filter((path): path is string => typeof path === "string");
      // Return only after every image succeeds; never expose a partial batch.
      const results = await Promise.all(imagePaths.map(async (path) => {
        try {
          const absolutePath = await resolveLocalWorkspaceToolPath({
            workspaceRoot: args.workspaceRoot,
            requestedPath: path,
            ...fileAccess,
          });
          return await readLocalImage(absolutePath);
        } catch (error) {
          const inner = (error instanceof Error ? error.message : String(error)).replace(/^read_image:\s*/i, "");
          throw new Error(`read_image: failed to read ${JSON.stringify(path)}: ${inner}`);
        }
      }));
      return {
        content: results.map((result) => result.content).join("\n"),
        images: results.flatMap((result) => result.images ?? []),
        metadata: {
          paths: imagePaths,
          count: imagePaths.length,
          ...(imagePaths.length === 1 ? { path: imagePaths[0] } : {}),
          imageArtifacts: results.map((result) => ({
            path: result.imageSummary.path,
            kind: "image" as const,
            width: result.imageSummary.width,
            height: result.imageSummary.height,
            bytes: result.imageSummary.bytes,
          })),
        },
      };
    },
    readFile: Object.assign((call: AgentRuntimeToolCallInput) => readFileTool({
      call,
      workspaceRoot: args.workspaceRoot,
      ...(readFileLedger ? { readLedger: readFileLedger } : {}),
      denyExternalReadSpills: args.denyExternalReadSpills,
      ...fileAccess,
    }), { resetReadLedger: () => readFileLedger?.clear() }),
    writeFile: (call: AgentRuntimeToolCallInput) => writeFileTool({
      call,
      workspaceRoot: args.workspaceRoot,
      ...fileAccess,
    }),
    captureVisualState: (call: AgentRuntimeToolCallInput) => captureVisualStateTool({
      call,
      workspaceRoot: args.workspaceRoot,
      commandTimeoutMs: args.commandTimeoutMs,
      ...fileAccess,
    }),
    execShell: (
      call: AgentRuntimeToolCallInput,
      opts?: {
        abortSignal?: AbortSignal;
        detachMs?: number;
        confirmed?: boolean;
        enableDestructiveShellGuard?: boolean;
        confirmDestructiveAction?: (request: PermissionRequest) => Promise<import("./actionGate").HostConfirmDecision>;
        blockDestructiveWithoutConfirmation?: boolean;
        onInvoke?: (capability: string, input: unknown) => void | Promise<void>;
      },
    ) => execShellTool({
      call,
      workspaceRoot: args.workspaceRoot,
      commandTimeoutMs: args.commandTimeoutMs,
      maxCommandTimeoutMs: args.maxCommandTimeoutMs,
      commandOutputLimit: args.commandOutputLimit,
      commandPrefix: [
        ...(args.execShellCommandPrefix ?? []),
        ...(args.commandPrefix ?? []),
      ],
      deniedEnvVars: args.deniedEnvVars,
      restrictToWorkspace: args.restrictShellToWorkspace,
      abortSignal: opts?.abortSignal ?? args.abortSignal,
      detachMs: opts?.detachMs ?? args.detachMs,
      disableBackgroundDetach: args.disableBackgroundDetach,
      confirmed: opts?.confirmed,
      enableDestructiveShellGuard: opts?.enableDestructiveShellGuard,
      confirmDestructiveAction: opts?.confirmDestructiveAction,
      blockDestructiveWithoutConfirmation: opts?.blockDestructiveWithoutConfirmation,
      onInvoke: opts?.onInvoke,
    }),
    launchProcess: (call: AgentRuntimeToolCallInput) => launchProcessTool({
      call,
      workspaceRoot: args.workspaceRoot,
      commandPrefix: args.commandPrefix,
      deniedEnvVars: args.deniedEnvVars,
      restrictToWorkspace: args.restrictShellToWorkspace,
      abortSignal: args.abortSignal,
    }),
    listProcesses: (call: AgentRuntimeToolCallInput) => listProcessesTool({
      call,
    }),
    readProcessOutput: (call: AgentRuntimeToolCallInput) => readProcessOutputTool({
      call,
      abortSignal: args.abortSignal,
    }),
    taskWait: (call: AgentRuntimeToolCallInput) => taskWaitTool({ call }),
    taskLogs: (call: AgentRuntimeToolCallInput) => taskLogsTool({
      call,
      workspaceRoot: args.workspaceRoot,
      ...(args.commandOutputLimit !== undefined
        ? { commandOutputLimit: args.commandOutputLimit }
        : {}),
    }),
    taskStop: (call: AgentRuntimeToolCallInput) => taskStopTool({ call }),
    tasks: (call: AgentRuntimeToolCallInput) => tasksTool({ call }),
    manageProcess: async (
      call: AgentRuntimeToolCallInput,
      opts?: { abortSignal?: AbortSignal },
    ) => {
      const parsed = parseWorkspaceToolArguments(call.arguments);
      const effectiveAbortSignal = opts?.abortSignal ?? args.abortSignal;
      const action = typeof parsed.action === "string"
        ? parsed.action.trim().toLowerCase()
        : "";
      if (action === "launch") {
        return launchProcessTool({
          call,
          workspaceRoot: args.workspaceRoot,
          commandPrefix: args.commandPrefix,
          deniedEnvVars: args.deniedEnvVars,
          restrictToWorkspace: args.restrictShellToWorkspace,
          abortSignal: effectiveAbortSignal,
        });
      }
      if (action === "list") return listProcessesTool({ call });
      if (action === "read") return readProcessOutputTool({ call, abortSignal: effectiveAbortSignal });
      if (action === "wait") return taskWaitTool({ call });
      if (action === "stop") return taskStopTool({ call });
      return {
        content: JSON.stringify({
          ok: false,
          error: `manageProcess requires valid action (launch|list|read|wait|stop); got "${action}"`,
        }),
        metadata: {
          status: "invalid-arguments",
          error: true,
          failed: true,
          tool: "manageProcess",
        },
      };
    },
    openDesktopPreview: (call: AgentRuntimeToolCallInput) => openDesktopPreviewTool({ call }),
  };
}
