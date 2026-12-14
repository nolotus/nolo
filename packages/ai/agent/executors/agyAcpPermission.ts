/**
 * ACP 权限决策与工具安全围栏（`AgyAcpSession` 与 `SharedAgyDaemon` 共用唯一真源）。
 *
 * 职责：
 * 1. 解析 ACP `session/request_permission` 的 `toolCall` 与 `options`，映射为 Nolo 规范工具名；
 * 2. 强制执行工具围栏（`disallowAllTools` / `blockedToolNames` / `allowedToolNames`），同时覆盖
 *    `session/request_permission`、`fs/read_text_file`、`fs/write_text_file` 与 `terminal/create`；
 * 3. 在非 `yolo` 或开启交互式审批（`interactiveApproval: true`）且宿主提供 `onPermissionRequest` 时，
 *    挂起看门狗心跳并桥接到宿主 ActionGate / Confirm 弹窗（支持单次允许、会话级信任、拒绝）。
 */

import { existsSync, lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";

export interface AcpPermissionOption {
  optionId: string;
  name?: string;
  kind: string;
}

export interface AcpPermissionRequest {
  sessionId?: string;
  toolCallId?: string;
  toolName: string;
  acpKind?: string;
  title: string;
  command?: string;
  path?: string;
  options: AcpPermissionOption[];
  rawParams: Record<string, unknown>;
}

export type AcpPermissionChoice =
  | "allow_once"
  | "allow_always"
  | "reject"
  | "cancel"
  | { optionId: string };

export type AcpPermissionHandler = (
  request: AcpPermissionRequest,
) => Promise<AcpPermissionChoice>;

export interface AcpToolFencePolicy {
  /** 完全禁止一切工具、文件读写与终端回调（用于 `textOnly` 隔离纯文本模式）。 */
  disallowAllTools?: boolean;
  /** 允许的 Nolo 工具名白名单（空或未设置表示不按白名单裁剪）。 */
  allowedToolNames?: readonly string[];
  /** 明确禁止的 Nolo 工具名黑名单（例如 `["execShell", "writeFile"]`）。 */
  blockedToolNames?: readonly string[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseRawInput(rawInput: unknown): Record<string, unknown> | null {
  const direct = asRecord(rawInput);
  if (direct) return direct;
  if (typeof rawInput === "string") {
    const trimmed = rawInput.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        return asRecord(JSON.parse(trimmed));
      } catch {
        return null;
      }
    }
  }
  return null;
}

function pickFirstString(rec: Record<string, unknown> | null, keys: readonly string[]): string | undefined {
  if (!rec) return undefined;
  for (const key of keys) {
    const val = asNonEmptyString(rec[key]);
    if (val) return val;
  }
  return undefined;
}

const TOOL_FAMILY_ALIASES: Record<string, readonly string[]> = {
  runCommand: ["runcommand", "execshell", "launchprocess", "manageprocess", "bash", "shell", "terminal"],
  writeFile: ["writefile", "editfile"],
  editFile: ["editfile", "writefile"],
  deleteFile: ["deletefile", "writefile", "editfile"],
  readFile: ["readfile"],
  searchFiles: ["searchfiles", "globfiles", "codesearch"],
  fetchWebpage: ["fetchwebpage", "exa_search"],
};

function expandNormalizedToolAliases(toolName: string, acpKind?: string): string[] {
  const base = toolName.trim().toLowerCase();
  const out = new Set<string>([base]);
  for (const [canonical, aliases] of Object.entries(TOOL_FAMILY_ALIASES)) {
    if (canonical.toLowerCase() === base || aliases.includes(base)) {
      out.add(canonical.toLowerCase());
      for (const a of aliases) out.add(a);
    }
  }
  const kind = acpKind?.trim().toLowerCase();
  if (kind === "execute") {
    for (const a of TOOL_FAMILY_ALIASES.runCommand) out.add(a);
  } else if (kind === "edit" || kind === "move") {
    for (const a of TOOL_FAMILY_ALIASES.writeFile) out.add(a);
  } else if (kind === "delete") {
    for (const a of TOOL_FAMILY_ALIASES.deleteFile) out.add(a);
  } else if (kind === "read") {
    out.add("readfile");
  } else if (kind === "search") {
    for (const a of TOOL_FAMILY_ALIASES.searchFiles) out.add(a);
  } else if (kind === "fetch") {
    for (const a of TOOL_FAMILY_ALIASES.fetchWebpage) out.add(a);
  }
  return [...out];
}

export function isAcpToolAllowedByFence(
  toolName: string,
  fence: AcpToolFencePolicy | undefined,
  acpKind?: string,
): { allowed: boolean; reason?: string } {
  if (!fence) return { allowed: true };
  if (fence.disallowAllTools) {
    return {
      allowed: false,
      reason: `ACP tool "${toolName}" denied: session is running in isolated text-only mode`,
    };
  }

  const aliases = expandNormalizedToolAliases(toolName, acpKind);

  if (fence.blockedToolNames && fence.blockedToolNames.length > 0) {
    const blockedSet = new Set(fence.blockedToolNames.map((n) => n.trim().toLowerCase()).filter(Boolean));
    if (blockedSet.has("*") || aliases.some((a) => blockedSet.has(a))) {
      return {
        allowed: false,
        reason: `ACP tool "${toolName}" denied by blockedToolNames fence`,
      };
    }
  }

  if (fence.allowedToolNames && fence.allowedToolNames.length > 0) {
    const allowedSet = new Set(fence.allowedToolNames.map((n) => n.trim().toLowerCase()).filter(Boolean));
    if (!allowedSet.has("*") && !aliases.some((a) => allowedSet.has(a))) {
      return {
        allowed: false,
        reason: `ACP tool "${toolName}" is outside allowedToolNames fence`,
      };
    }
  }

  return { allowed: true };
}

export function assertAcpToolAllowedByFence(
  toolName: string,
  fence: AcpToolFencePolicy | undefined,
  acpKind?: string,
): void {
  const verdict = isAcpToolAllowedByFence(toolName, fence, acpKind);
  if (!verdict.allowed) {
    throw new Error(verdict.reason ?? `ACP tool "${toolName}" denied by tool fence`);
  }
}

export function parseAcpPermissionRequest(
  params: Record<string, unknown> | null,
): AcpPermissionRequest {
  const rawParams = params ?? {};
  const sessionId = asNonEmptyString(rawParams.sessionId) ?? asNonEmptyString(rawParams.session_id);
  const toolCall = asRecord(rawParams.toolCall) ?? asRecord(rawParams.tool_call) ?? rawParams;
  const toolCallId =
    asNonEmptyString(toolCall?.toolCallId) ??
    asNonEmptyString(toolCall?.tool_call_id);
  const acpKind = asNonEmptyString(toolCall?.kind);
  const rawInput = parseRawInput(toolCall?.rawInput ?? toolCall?.raw_input);

  const command = pickFirstString(rawInput, [
    "command",
    "Command",
    "CommandLine",
    "command_line",
    "cmd",
    "Cmd",
  ]);
  let path = pickFirstString(rawInput, [
    "path",
    "Path",
    "filePath",
    "file_path",
    "AbsolutePath",
    "TargetFile",
  ]);
  if (!path && Array.isArray(toolCall?.locations)) {
    for (const loc of toolCall.locations) {
      const p = asNonEmptyString(asRecord(loc)?.path);
      if (p) {
        path = p;
        break;
      }
    }
  }

  const rawTitle =
    asNonEmptyString(toolCall?.title) ??
    asNonEmptyString(rawParams.title) ??
    pickFirstString(rawInput, ["toolSummary", "description", "Description"]);

  const kindLower = acpKind?.toLowerCase();
  let toolName = "tool";
  if (kindLower === "execute" || command) {
    toolName = "execShell";
  } else if (kindLower === "edit" || kindLower === "move") {
    toolName = rawTitle && /\b(write|create)\b/i.test(rawTitle) ? "writeFile" : "editFile";
  } else if (kindLower === "delete") {
    toolName = "deleteFile";
  } else if (kindLower === "read") {
    toolName = "readFile";
  } else if (kindLower === "search") {
    toolName = "searchFiles";
  } else if (kindLower === "fetch") {
    toolName = "fetchWebpage";
  } else if (rawTitle && !["tool", "other", "unknown"].includes(rawTitle.toLowerCase())) {
    toolName = rawTitle;
  }

  const title =
    rawTitle ??
    (command
      ? `Execute command: ${command}`
      : path
        ? `${toolName}: ${path}`
        : `Approve ${toolName}`);

  const rawOptions = Array.isArray(rawParams.options) ? rawParams.options : [];
  const options: AcpPermissionOption[] = rawOptions
    .map((raw) => asRecord(raw))
    .filter((raw): raw is Record<string, unknown> => raw !== null)
    .map((raw) => ({
      optionId: asNonEmptyString(raw.optionId) ?? asNonEmptyString(raw.option_id) ?? "",
      ...(asNonEmptyString(raw.name) ? { name: asNonEmptyString(raw.name) } : {}),
      kind: (asNonEmptyString(raw.kind) ?? "").toLowerCase(),
    }))
    .filter((opt) => opt.optionId !== "");

  return {
    ...(sessionId ? { sessionId } : {}),
    ...(toolCallId ? { toolCallId } : {}),
    toolName,
    ...(acpKind ? { acpKind } : {}),
    title,
    ...(command ? { command } : {}),
    ...(path ? { path } : {}),
    options,
    rawParams,
  };
}

function selectOption(optionId: string): Record<string, unknown> {
  return {
    outcome: { outcome: "selected", optionId },
    optionId,
  };
}

function cancelOutcome(): Record<string, unknown> {
  return { outcome: { outcome: "cancelled" } };
}

export async function resolveAcpPermissionDecision(args: {
  params: Record<string, unknown> | null;
  yolo?: boolean;
  interactiveApproval?: boolean;
  fence?: AcpToolFencePolicy;
  onPermissionRequest?: AcpPermissionHandler;
  sessionApprovedTools?: Set<string>;
  /** 等待人工审批期间定期刷新看门狗活跃度，避免 180s 无输出超时误杀等待用户点击的回合。 */
  touchWatchdog?: () => void;
}): Promise<unknown> {
  const request = parseAcpPermissionRequest(args.params);
  const candidates = request.options;
  const allowAlways = candidates.find((o) => o.kind === "allow_always");
  const allowOnce = candidates.find((o) => o.kind === "allow_once");
  const anyAllow = allowOnce ?? allowAlways ?? candidates.find((o) => o.kind.startsWith("allow"));
  const anyReject =
    candidates.find((o) => o.kind === "reject_once") ??
    candidates.find((o) => o.kind.startsWith("reject"));

  // 1. 工具围栏硬门禁最高优先（即使 yolo=true 也不得越过 blockedToolNames / disallowAllTools）。
  const fenceVerdict = isAcpToolAllowedByFence(request.toolName, args.fence, request.acpKind);
  if (!fenceVerdict.allowed) {
    return anyReject ? selectOption(anyReject.optionId) : cancelOutcome();
  }

  // 2. 本会话已显式勾选「本次会话信任」的工具族直接放行。
  const approvalKey = `${request.toolName.toLowerCase()}:${(request.acpKind ?? "").toLowerCase()}`;
  if (args.sessionApprovedTools?.has(approvalKey) && anyAllow) {
    return selectOption((allowAlways ?? anyAllow).optionId);
  }

  // 3. 交互式审批回调：当显式开启 interactiveApproval 或处于非 yolo 受控模式时询问宿主。
  const shouldAskUser =
    Boolean(args.onPermissionRequest) &&
    (args.interactiveApproval === true || args.yolo === false);

  if (shouldAskUser && args.onPermissionRequest) {
    args.touchWatchdog?.();
    const keepAlive = args.touchWatchdog
      ? setInterval(() => args.touchWatchdog?.(), 15_000)
      : null;
    (keepAlive as { unref?: () => void } | null)?.unref?.();
    let choice: AcpPermissionChoice;
    try {
      choice = await args.onPermissionRequest(request);
    } catch {
      return anyReject ? selectOption(anyReject.optionId) : cancelOutcome();
    } finally {
      if (keepAlive) clearInterval(keepAlive);
      args.touchWatchdog?.();
    }

    if (typeof choice === "object" && choice !== null && "optionId" in choice) {
      const matched = candidates.find((o) => o.optionId === choice.optionId);
      return matched ? selectOption(matched.optionId) : cancelOutcome();
    }
    if (choice === "cancel") {
      return cancelOutcome();
    }
    if (choice === "reject") {
      return anyReject ? selectOption(anyReject.optionId) : cancelOutcome();
    }
    if (choice === "allow_always") {
      args.sessionApprovedTools?.add(approvalKey);
      const chosen = allowAlways ?? anyAllow;
      return chosen ? selectOption(chosen.optionId) : cancelOutcome();
    }
    if (choice === "allow_once") {
      const chosen = allowOnce ?? anyAllow;
      return chosen ? selectOption(chosen.optionId) : cancelOutcome();
    }
  }

  // 4. 非交互默认口径：yolo !== false 自动批准；yolo === false 严格 fail-closed 拒绝。
  const wantAllow = args.yolo !== false;
  if (!wantAllow && !anyReject) {
    return cancelOutcome();
  }
  const chosen = wantAllow ? (anyAllow ?? anyReject) : anyReject;
  if (!chosen) {
    return cancelOutcome();
  }
  return selectOption(chosen.optionId);
}

function isWithinSandbox(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function realpathForSandboxWrite(absolute: string): string {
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
    const firstMissing = resolve(existing, tail[0]!);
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

/**
 * 把请求路径解析成真身并判定是否在沙箱内；越界/无法解析一律拒绝（fail-closed）。
 * - 相对路径严格基于会话 `baseCwd` 解析，绝不使用宿主 `process.cwd()`；
 * - 读：目标必须存在，`realpathSync` 直接解掉所有中间符号链接；
 * - 写：取最近的已存在祖先的真身（拒绝链上首个缺失组件为符号链接），再拼回尚未创建的后缀。
 */
export function resolveAcpSandboxPath(
  target: string,
  baseCwd: string,
  extraDirs: readonly string[] | undefined,
  forWrite: boolean,
): string {
  const effectiveBase = baseCwd || process.cwd();
  const absolute = isAbsolute(target) ? resolve(target) : resolve(effectiveBase, target);
  const realTarget = forWrite ? realpathForSandboxWrite(absolute) : realpathSync(absolute);
  const realRoots = [effectiveBase, ...(extraDirs ?? [])].map((root) => {
    const abs = resolve(root);
    try {
      return realpathSync(abs);
    } catch {
      // 根目录不存在时退回词法路径：它是用户自己配置的边界，不是攻击面
      return abs;
    }
  });
  if (!realRoots.some((root) => isWithinSandbox(root, realTarget))) {
    throw new Error(`agy ACP requested a path outside the allowed sandbox: ${absolute}`);
  }
  return realTarget;
}
