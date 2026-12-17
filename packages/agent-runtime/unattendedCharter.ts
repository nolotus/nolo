/**
 * Cross-Surface Unattended Charter (`A2` — Zero-Modal Overnight Execution).
 *
 * Eliminates overnight human-modal stalls ("晚上去睡觉了第二天早上起来发现白跑了")
 * across CLI (`--unattended`), TUI (`/auto unattended`), and Server (`toolPolicyGuards`,
 * `serverRunToolPolicy`) while strictly preserving security boundaries (`C3`, `C4`, `C6`):
 *
 * 1. Interactive questioning tools (`ask_user`, `ui_ask_choice`) are stripped from the
 *    unattended tool surface (and defensively soft-denied if ever invoked directly).
 * 2. Workspace-scoped writes and bounded workspace build/artifact cleanup auto-approve
 *    in <1ms without popping a human confirmation modal.
 * 3. Cross-boundary actions (raw credential/vault shell commands, paths escaping
 *    `workspaceRoot`, force-push/system-destructive commands, interactive handoffs,
 *    public sharing) never hang waiting for a human click — they immediately (<50ms)
 *    return a structured soft-denial result `{ ok: false, error: "blocked_in_unattended_mode",
 *    action, reason, alternativeHint }` so the agent pivots autonomously and keeps working.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve as resolvePath } from "node:path";
import type { ActionGate, PermissionRequest } from "./actionGate";
import type { AgentRuntimeToolResult } from "./hostAdapter";
import {
  buildUnattendedSoftDenialPayload,
  isUnattendedEnvEnabled,
  isUnattendedExecutionActive,
  registerUnattendedCharterScopeHooks,
  resolveActiveUnattendedCharter,
  UNATTENDED_AUTONOMOUS_GUIDANCE,
  UNATTENDED_ENV_FLAG,
  UNATTENDED_INTERACTIVE_TOOL_NAMES,
  type UnattendedCharter,
  type UnattendedSoftDenialPayload,
  withUnattendedCharter,
} from "./unattendedCharterState";

const unattendedCharterStorage = new AsyncLocalStorage<UnattendedCharter>();
registerUnattendedCharterScopeHooks({
  getStore: () => unattendedCharterStorage.getStore(),
  run: (charter, fn) => unattendedCharterStorage.run(charter, fn),
});

export {
  buildUnattendedSoftDenialPayload,
  isUnattendedEnvEnabled,
  isUnattendedExecutionActive,
  resolveActiveUnattendedCharter,
  UNATTENDED_AUTONOMOUS_GUIDANCE,
  UNATTENDED_ENV_FLAG,
  UNATTENDED_INTERACTIVE_TOOL_NAMES,
  type UnattendedCharter,
  type UnattendedSoftDenialPayload,
  withUnattendedCharter,
};

export function validateUnattendedCharterPreflight(args: {
  workspaceRoot?: string;
  readOnly?: boolean;
  allowWorkspaceWrites?: boolean;
}): UnattendedCharter {
  const rawRoot = typeof args.workspaceRoot === "string" ? args.workspaceRoot.trim() : "";
  const resolvedRoot = rawRoot ? resolvePath(rawRoot) : undefined;
  const isFilesystemRoot =
    resolvedRoot === "/" || Boolean(resolvedRoot && /^[A-Za-z]:[\\/]?$/.test(resolvedRoot));

  if (args.allowWorkspaceWrites === true && args.readOnly === true) {
    throw new Error(
      "Unattended charter preflight failed: cannot combine explicit allowWorkspaceWrites=true with --read-only.",
    );
  }
  if (isFilesystemRoot && args.readOnly !== true) {
    throw new Error(
      `Unattended charter preflight failed: refusing unattended write/cleanup charter rooted at filesystem root "${resolvedRoot}". Specify a concrete project workspace directory (--cwd).`,
    );
  }

  const writable = args.readOnly !== true && args.allowWorkspaceWrites !== false;
  return {
    enabled: true,
    ...(resolvedRoot ? { workspaceRoot: resolvedRoot } : {}),
    allowWorkspaceWrites: writable,
    allowWorkspaceCleanup: writable,
  };
}

export function buildUnattendedSoftDenialToolResult(args: {
  tool: string;
  action: string;
  reason: string;
  alternativeHint: string;
}): AgentRuntimeToolResult {
  const payload = buildUnattendedSoftDenialPayload(args);
  return {
    content: JSON.stringify(payload),
    metadata: {
      blocked: true,
      error: "blocked_in_unattended_mode",
      unattendedSoftDenial: true,
      tool: args.tool,
      action: args.action,
      alternativeHint: args.alternativeHint,
    },
  };
}

// Fail-closed shell metacharacters forbidden in unattended auto-approved cleanup commands:
// Disallows command chaining (`;`, `|`, `&`), subshells/redirections (`` ` ``, `(`, `)`, `<`, `>`),
// parameter/home expansion (`$`, `~`), globbing (`*`, `?`, `[`, `]`, `{`, `}`), and multiline/NUL injection.
const FORBIDDEN_UNATTENDED_SHELL_METACHAR_RE = /[;|`$&~*?[\]{}<>()\r\n\0]/;

function isFilesystemRootPath(resolvedPath: string): boolean {
  return resolvedPath === "/" || /^[A-Za-z]:[\\/]?$/.test(resolvedPath);
}

function canonicalizeExistingAncestorPath(targetPath: string): string | null {
  const resolved = resolvePath(targetPath);
  let cursor = resolved;
  const suffixSegments: string[] = [];
  while (true) {
    try {
      lstatSync(cursor);
      // Entry or symlink inode exists on disk: realpathSync MUST succeed, otherwise
      // it is a dangling symlink (`ENOENT`), symlink loop (`ELOOP`), or unreadable
      // path and MUST fail closed (`null`).
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code !== "ENOENT") {
        return null;
      }
      const parent = dirname(cursor);
      if (parent === cursor) return resolved;
      suffixSegments.unshift(relative(parent, cursor));
      cursor = parent;
    }
  }
  try {
    const realBase = realpathSync(cursor);
    return suffixSegments.length > 0 ? resolvePath(realBase, ...suffixSegments) : realBase;
  } catch {
    return null;
  }
}

function isGitMetadataRelativePath(relPath: string): boolean {
  const firstSegment = relPath.split(/[\\/]/)[0]?.trim().toLowerCase() ?? "";
  return firstSegment === ".git";
}

function hasDotDotSegment(rawCandidate: string): boolean {
  return /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(rawCandidate);
}

/**
 * Checks that `candidatePath` resolves strictly to a child entry inside `workspaceRoot`
 * (never equal to `workspaceRoot`, never escaping via `..` or symlinks, and never `.git`).
 */
function isStrictWorkspaceSubpath(candidatePath: string, workspaceRoot: string): boolean {
  const trimmed = candidatePath.trim();
  if (!trimmed || trimmed === "." || trimmed === "./" || trimmed === ".\\") {
    return false;
  }
  if (trimmed.startsWith("~") || hasDotDotSegment(trimmed)) {
    return false;
  }
  const canonicalRoot = canonicalizeExistingAncestorPath(workspaceRoot);
  if (!canonicalRoot || isFilesystemRootPath(canonicalRoot)) {
    return false;
  }
  const rawTarget = isAbsolute(trimmed)
    ? resolvePath(trimmed)
    : resolvePath(canonicalRoot, trimmed);
  const canonicalTarget = canonicalizeExistingAncestorPath(rawTarget);
  if (!canonicalTarget || canonicalTarget === canonicalRoot) {
    return false;
  }
  const rel = relative(canonicalRoot, canonicalTarget);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    return false;
  }
  if (isGitMetadataRelativePath(rel)) {
    return false;
  }
  return true;
}

/**
 * Tokenizes a simple single-line command without shell metacharacters into argv tokens.
 * Rejects unbalanced quotes or backslash-escaped shell tricks outside Windows drive paths.
 */
function tokenizeSimpleCommandArgv(commandText: string): string[] | null {
  if (FORBIDDEN_UNATTENDED_SHELL_METACHAR_RE.test(commandText)) {
    return null;
  }
  const tokens: string[] = [];
  let current = "";
  let inToken = false;
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < commandText.length; i += 1) {
    const ch = commandText[i]!;
    if (quote) {
      if (ch === "\\" && quote === '"') {
        return null;
      }
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = "";
        inToken = false;
      }
      continue;
    }
    if (ch === "\\" && process.platform !== "win32") {
      return null;
    }
    current += ch;
    inToken = true;
  }

  if (quote !== null) {
    return null;
  }
  if (inToken) {
    tokens.push(current);
  }
  return tokens.length > 0 ? tokens : null;
}

/**
 * Fail-closed single-command workspace-subpath allowlist for unattended destructive shell cleanup.
 *
 * Permits ONLY a single unchained cleanup command (`rm`, `rmdir`, `git clean -fd <subpath>`,
 * or `git checkout -- <subpath>`) with zero shell expansion/chaining/glob metacharacters where
 * every target path resolves strictly inside `workspaceRoot` (excluding `.` and `.git`).
 */
export function isWorkspaceScopedSafeDestructiveCommand(
  command: string | undefined,
  workspaceRoot: string | undefined,
): boolean {
  const text = typeof command === "string" ? command.trim() : "";
  const root = typeof workspaceRoot === "string" ? workspaceRoot.trim() : "";
  if (!text || !root) return false;
  const canonicalRoot = canonicalizeExistingAncestorPath(root);
  if (!canonicalRoot || isFilesystemRootPath(canonicalRoot)) return false;

  const argv = tokenizeSimpleCommandArgv(text);
  if (!argv || argv.length < 2) return false;

  const exe = argv[0]!;
  let targetPaths: string[] = [];

  if (exe === "rm") {
    let pastDoubleDash = false;
    for (const arg of argv.slice(1)) {
      if (!pastDoubleDash && arg === "--") {
        pastDoubleDash = true;
        continue;
      }
      if (!pastDoubleDash && arg.startsWith("-")) {
        if (!/^-[rfv]+$/.test(arg)) return false;
        continue;
      }
      targetPaths.push(arg);
    }
  } else if (exe === "rmdir") {
    let pastDoubleDash = false;
    for (const arg of argv.slice(1)) {
      if (!pastDoubleDash && arg === "--") {
        pastDoubleDash = true;
        continue;
      }
      if (!pastDoubleDash && arg.startsWith("-")) {
        if (arg !== "-p") return false;
        continue;
      }
      targetPaths.push(arg);
    }
  } else if (exe === "git") {
    const subcmd = argv[1];
    if (subcmd === "clean") {
      let pastDoubleDash = false;
      for (const arg of argv.slice(2)) {
        if (!pastDoubleDash && arg === "--") {
          pastDoubleDash = true;
          continue;
        }
        if (!pastDoubleDash && arg.startsWith("-")) {
          if (!/^-[fdqx]+$/.test(arg)) return false;
          continue;
        }
        targetPaths.push(arg);
      }
    } else if (subcmd === "checkout") {
      if (argv[2] !== "--") return false;
      targetPaths = argv.slice(3);
    } else {
      return false;
    }
    // H1-R7: Reject all Git pathspec magic tokens (`:/`, `:(top)`, `:!dist`, `:^dist`, etc.)
    // which Git expands relative to the top-level repository root rather than `workspaceRoot`.
    if (targetPaths.some((target) => target.trim().startsWith(":"))) {
      return false;
    }
  } else {
    return false;
  }

  if (targetPaths.length === 0) return false;
  return targetPaths.every((target) => isStrictWorkspaceSubpath(target, canonicalRoot));
}

const UNATTENDED_FILE_MUTATION_TOOLS = new Set([
  "writeFile",
  "editFile",
  "applyEdit",
  "applyLineEdits",
  "deleteFile",
  "moveFile",
  "renameFile",
]);

const MOVE_OR_RENAME_EXTRA_PATH_KEYS = [
  "from",
  "to",
  "source",
  "destination",
  "src",
  "dest",
  "oldPath",
  "newPath",
  "old_path",
  "new_path",
] as const;

// Kept inline (and locked 1:1 against localWorkspaceTools.PATH_FIELD_ALIASES in tests)
// so unattendedCharter.ts never creates a circular ESM edge into localWorkspaceTools.ts.
export const UNATTENDED_FILE_MUTATION_PATH_ALIASES = [
  "path",
  "file_path",
  "filePath",
  "filename",
  "file",
  "target_file",
  "targetFile",
  "file_to_read",
  "fileToRead",
  "target_path",
  "read_path",
  "path_to_read",
  "pathToRead",
] as const;

const ALL_FILE_MUTATION_PATH_KEYS: readonly string[] = [
  ...new Set<string>([...UNATTENDED_FILE_MUTATION_PATH_ALIASES, ...MOVE_OR_RENAME_EXTRA_PATH_KEYS]),
];

function parseToolObjectArguments(rawArguments: unknown): Record<string, unknown> | null {
  let parsed: unknown = rawArguments;
  if (typeof rawArguments === "string") {
    try {
      parsed = JSON.parse(rawArguments);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  return parsed as Record<string, unknown>;
}

function extractFileMutationPathsFailClosed(rec: Record<string, unknown>): string[] | null {
  const paths: string[] = [];
  for (const key of ALL_FILE_MUTATION_PATH_KEYS) {
    const val = rec[key];
    if (val === undefined) continue;
    if (typeof val !== "string") return null;
    if (val.trim().length > 0) {
      paths.push(val.trim());
    }
  }
  for (const listKey of ["edits", "files"] as const) {
    if (rec[listKey] === undefined) continue;
    if (!Array.isArray(rec[listKey])) return null;
    for (const item of rec[listKey] as unknown[]) {
      if (!item || typeof item !== "object" || Array.isArray(item)) return null;
      const editRec = item as Record<string, unknown>;
      for (const key of ALL_FILE_MUTATION_PATH_KEYS) {
        const val = editRec[key];
        if (val === undefined) continue;
        if (typeof val !== "string") return null;
        if (val.trim().length > 0) {
          paths.push(val.trim());
        }
      }
    }
  }
  return paths.length > 0 ? paths : null;
}

/**
 * Enforces fail-closed workspace containment on local file-mutation tools (`writeFile`,
 * `editFile`, `captureVisualState`, etc.) under an active `UnattendedCharter`, even in
 * headless CLI runs with no interactive approval callback.
 */
export function evaluateUnattendedWorkspaceWriteCall(args: {
  toolName: string;
  rawArguments: unknown;
  workspaceRoot: string | undefined;
  charter: UnattendedCharter;
}): AgentRuntimeToolResult | null {
  const isVisualCapture = args.toolName === "captureVisualState";
  const isFileMutation = UNATTENDED_FILE_MUTATION_TOOLS.has(args.toolName);
  if (!isVisualCapture && !isFileMutation) {
    return null;
  }
  if (args.charter.allowWorkspaceWrites === false) {
    return buildUnattendedSoftDenialToolResult({
      tool: args.toolName,
      action: "workspace_write_disabled",
      reason: "Unattended charter is configured as read-only (allowWorkspaceWrites=false).",
      alternativeHint: "Perform read-only inspection and report proposed edits in your summary.",
    });
  }
  const effectiveRoot = (args.charter.workspaceRoot ?? args.workspaceRoot ?? "").trim();
  const canonicalEffectiveRoot = effectiveRoot
    ? canonicalizeExistingAncestorPath(effectiveRoot)
    : null;
  if (!canonicalEffectiveRoot || isFilesystemRootPath(canonicalEffectiveRoot)) {
    return buildUnattendedSoftDenialToolResult({
      tool: args.toolName,
      action: "external_file_write",
      reason: "Unattended write requires a non-root workspaceRoot.",
      alternativeHint: "Write files only inside a concrete project workspace directory.",
    });
  }

  const rec = parseToolObjectArguments(args.rawArguments);
  if (!rec) {
    return buildUnattendedSoftDenialToolResult({
      tool: args.toolName,
      action: "external_file_write",
      reason: `Malformed JSON object arguments for "${args.toolName}" in unattended mode.`,
      alternativeHint: "Pass a valid JSON object with a workspace-relative target file path.",
    });
  }

  let candidatePaths: string[];
  if (isVisualCapture) {
    // For `captureVisualState`, `path` is an HTTP route (e.g. "/" or "/dialog-123"),
    // NOT a filesystem path. Only `screenshotPath` and `metricsPath` are output file paths
    // (defaulting inside `workspaceRoot/test-results/...` when omitted).
    candidatePaths = [];
    for (const key of ["screenshotPath", "metricsPath"] as const) {
      const val = rec[key];
      if (val === undefined) continue;
      if (typeof val !== "string" || !val.trim()) {
        return buildUnattendedSoftDenialToolResult({
          tool: args.toolName,
          action: "external_file_write",
          reason: `Invalid "${key}" argument for captureVisualState in unattended mode.`,
          alternativeHint:
            "Omit screenshotPath/metricsPath to use workspace defaults, or pass workspace-relative paths.",
        });
      }
      candidatePaths.push(val.trim());
    }
  } else {
    const extracted = extractFileMutationPathsFailClosed(rec);
    if (!extracted) {
      return buildUnattendedSoftDenialToolResult({
        tool: args.toolName,
        action: "external_file_write",
        reason: `Missing or unresolvable target file path for "${args.toolName}" in unattended mode.`,
        alternativeHint: "Provide a non-empty workspace-relative `path` inside workspaceRoot.",
      });
    }
    candidatePaths = extracted;
  }

  for (const candidate of candidatePaths) {
    if (!isStrictWorkspaceSubpath(candidate, effectiveRoot)) {
      return buildUnattendedSoftDenialToolResult({
        tool: args.toolName,
        action: "external_file_write",
        reason: `Target path "${candidate}" resolves outside workspaceRoot "${effectiveRoot}" or inside protected .git metadata.`,
        alternativeHint:
          "Keep all file writes and edits strictly inside the active workspace directory.",
      });
    }
  }
  return null;
}

export function evaluateUnattendedPermissionRequest(
  request: PermissionRequest,
  charter: UnattendedCharter,
  options?: { hasStdinInput?: boolean },
):
  | { readonly decision: "auto_approve" }
  | { readonly decision: "soft_deny"; readonly toolResult: AgentRuntimeToolResult } {
  if (request.action === "shell_command_credential_use") {
    return {
      decision: "soft_deny",
      toolResult: buildUnattendedSoftDenialToolResult({
        tool: request.tool || "execShell",
        action: request.action,
        reason:
          "Command carries raw credentials or vault references that require human approval.",
        alternativeHint:
          "Do not pass literal API keys or vault tokens in shell arguments; rely on pre-injected non-denied environment variables or non-credential commands.",
      }),
    };
  }

  if (
    request.action === "destructive_shell_command" &&
    options?.hasStdinInput !== true &&
    charter.allowWorkspaceCleanup !== false &&
    isWorkspaceScopedSafeDestructiveCommand(request.command, charter.workspaceRoot)
  ) {
    return { decision: "auto_approve" };
  }

  return {
    decision: "soft_deny",
    toolResult: buildUnattendedSoftDenialToolResult({
      tool: request.tool || "execShell",
      action: request.action || "permission_confirm",
      reason:
        request.action === "destructive_shell_command"
          ? "Destructive command uses chained/globbed/stdin shell constructs or targets paths outside the active workspace."
          : `Action "${request.action}" requires interactive human confirmation.`,
      alternativeHint:
        "Use a single simple subpath cleanup command (e.g. `rm -rf dist`) strictly inside the current workspace, or note external cleanup in your final report.",
    }),
  };
}

export function evaluateUnattendedActionGate(
  gate: Pick<ActionGate, "id" | "kind" | "title" | "payload">,
  charter: UnattendedCharter,
  isAutoConfirmableFileWrite: (gate: any) => boolean,
):
  | { readonly decision: "auto_approve" }
  | { readonly decision: "soft_deny"; readonly toolResult: AgentRuntimeToolResult } {
  if (
    charter.allowWorkspaceWrites !== false &&
    isAutoConfirmableFileWrite(gate)
  ) {
    return { decision: "auto_approve" };
  }
  return {
    decision: "soft_deny",
    toolResult: buildUnattendedSoftDenialToolResult({
      tool: "actionGate",
      action: gate.kind,
      reason: `Interactive ${gate.kind} gate ("${gate.title}") cannot be answered in unattended mode.`,
      alternativeHint:
        "Proceed without human terminal takeover or interactive secret entry; choose a safe workspace-local alternative and document what requires manual follow-up.",
    }),
  };
}
