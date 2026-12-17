import { scrubSecrets } from "./secretScrubber";
import { stripForgedConfirmationArgs } from "./envelopeExecutionGate";
import type { LocalEnvelopeGateRunner } from "./assembleLocalTurnSurface";
import { parseNoloWorkspaceToolArguments } from "./noloWorkspaceTools";
import "./redLineScope.node";
import {
  applyRedLineMessagesOverBaseTargets,
  getActiveRedLineTargets,
  getDialogRedLineTargets,
  getTurnBoundaryRedLineTargets,
  mergeDeniedExecutionTargets,
  withActiveRedLineTargets,
} from "../ai/context/redLineLedger";
/**
 * 单个工具调用事务（localLoop 拆分第二批）。
 *
 * 承载 runLocalAgentTurn 主循环中「执行一个 tool_call」的完整事务：
 *   参数截断无损补全 / 毒丸诊断 → 写文件会话确认门 → adapter.executeTool
 *   （abort/timeout 级联）→ action gate → tool-start/tool-end 观测事件与
 *   legacy onToolEvent 桥接 → 错误转工具结果。
 *
 * 循环侧（localLoop.ts）只保留状态机决策：推入 tool 消息、
 * executedToolResults 累计与 progressGuard 熔断。
 *
 * 行为契约：全部逻辑从 localLoop.ts 逐字迁入，运行行为零变化。
 */
import { clipCompactText } from "core/clipCompactText";
import { toErrorMessage } from "core/errorMessage";
import { runAbortableWithTimeout } from "./abortableKernel";
import type { LocalLoopObservationBoundary } from "./observationStream";
import type { LocalLoopTiming } from "./loopTiming";
import type { LocalAgentToolEvent, LocalAgentToolImageArtifact } from "./localLoopContract";
import type {
  AgentRuntimeHostAdapter,
  AgentRuntimeToolResult,
} from "./hostAdapter";
import { readActionGate, readCommandActionGatePayload } from "./actionGate";
import { evaluateFileWritePolicy } from "./fileWritePolicy";
import type { AgentRuntimeToolCall } from "./types";
import { hasParsableObjectArguments, repairTruncatedToolArguments } from "./outboundHistorySanitize";
import {
  buildToolArgsDiagnosticLine,
  classifyUnparsableToolArgs,
  repairTruncatedToolArgumentsDroppingTail,
  type ToolArgsDiagnosticContext,
} from "./toolArgsTruncationPolicy";
import { summarizeToolArguments } from "./summarizeToolArguments";
import { sanitizeToolOutputContent } from "./toolOutputSanitizer";
import { buildToolArgumentsFingerprint } from "./toolArgumentsFingerprint";
import type { AgentExecutionObservationEvent } from "./executionObservation";
import type { LocalAgentActionGate, LocalAgentTurnInput } from "./localLoop";
import { unwrapToolArguments } from "./inboundCredentialVault";
import {
  buildCredentialSinkPermissionRequest,
  classifyCredentialRefSink,
} from "./credentialSinkPolicy";

/** 结构化拒绝结果：不抛异常，指引受控通道（fail closed，但不打断本轮循环）。
 *  有 gate 的路径（用户拒绝）带 gateId 便于 UI/审计对回；无确认通道的路径本来就没有 gate，不编造 id。 */
function buildCredentialSinkRefusal(
  toolName: string,
  gateId?: string,
): AgentRuntimeToolResult {
  return {
    content: `需要用户确认才能把凭据用于 ${toolName}。可改走受控通道：nolo secret run --with <name> -- <cmd>。`,
    metadata: {
      cancelled: true,
      actionGateResult: {
        status: "cancelled",
        ...(gateId ? { gateId } : {}),
      },
    },
  };
}

/**
 * [H1] 凭据确认 gate 按 turn input 串行化：localLoop 会把同一轮里相邻的只读工具
 * 用 Promise.all 并发执行，而只读工具也可能触发 confirm gate；不加互斥会同时弹出
 * 多个确认框、终端交互互相踩。按 input（每轮唯一对象）排队，同一时刻只出现一个确认框。
 * 前一个 gate 抛错不污染后续队列（catch 吞掉再接）；finally 清理队尾避免无限累积。
 */
const credentialGateQueues = new WeakMap<object, Promise<unknown>>();

type LocalAgentLoopEvent = AgentExecutionObservationEvent;

export const LOCAL_TURN_ABORTED_CODE = "LOCAL_TURN_ABORTED";

export function buildAbortedError(): Error & { code?: string } {
  const error = new Error("local agent turn aborted by user") as Error & {
    code?: string;
  };
  error.code = LOCAL_TURN_ABORTED_CODE;
  return error;
}

export function throwIfAborted(input: LocalAgentTurnInput) {
  if (input.abortSignal?.aborted) throw buildAbortedError();
}

export async function runAbortableToolTask<T>(
  input: LocalAgentTurnInput,
  task: Promise<T>,
  pendingToolName?: string,
): Promise<T> {
  if (!input.abortSignal) return task;
  const outcome = await runAbortableWithTimeout({
    task,
    abortSignal: input.abortSignal,
    runtime: input.effectRuntime,
  });
  if (outcome.kind === "done") return outcome.value;
  if (outcome.kind === "failed") throw outcome.error;
  if (outcome.kind === "aborted") {
    const error = buildAbortedError() as Error & { pendingToolName?: string };
    if (pendingToolName) error.pendingToolName = pendingToolName;
    throw error;
  }
  // timeout outcome is impossible without timeoutMs
  throw buildAbortedError();
}

function formatToolExecutionError(args: {
  toolName: string;
  error: unknown;
}) {
  const message = toErrorMessage(args.error);
  return `${args.toolName} failed: ${message}`;
}

function formatStructuredToolExecutionError(args: {
  toolName: string;
  error: unknown;
}) {
  if (!args.error || typeof args.error !== "object") return null;
  const error = args.error as {
    code?: unknown;
    message?: unknown;
    policy?: unknown;
    permissionRequest?: unknown;
  };
  if (typeof error.code !== "string") return null;
  return JSON.stringify({
    error: error.code,
    message:
      typeof error.message === "string"
        ? error.message
        : formatToolExecutionError(args),
    ...(error.policy && typeof error.policy === "object"
      ? { policy: error.policy }
      : {}),
    ...(error.permissionRequest && typeof error.permissionRequest === "object"
      ? { permissionRequest: error.permissionRequest }
      : {}),
  });
}

function shouldReturnToolExecutionErrors(adapter: AgentRuntimeHostAdapter) {
  return adapter.capabilities.includes("local-tools");
}

/**
 * Canonical observation event 唯一出口（收敛经由 observationBoundary 发射）。
 *
 * - 发送给 Queue/Stream（当 Stream 被监听时）形成单一真相源。
 * - 自动单向投影给 legacy 回调（onLoopEvent / onToolEvent 等，fail-open）。
 * - 纯净分离：bridge 不再混入 canonical event 对象，杜绝 onLoopEvent payload 污染。
 */
export function emitLoopEvent(
  boundary: LocalLoopObservationBoundary,
  event: LocalAgentLoopEvent,
  bridge?: LocalAgentToolEvent,
) {
  boundary.emit(bridge ? { event, bridge } : { event });
}

function clip(value: string, max = 240) {
  return clipCompactText(value, max);
}

const IMAGE_ARTIFACT_TOOL_NAMES = new Set([
  "read_image",
  "captureVisualState",
  "browser_screenshot",
  "captureHostWindow",
]);

function sanitizeArtifactPath(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  // eslint-disable-next-line no-control-regex
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return undefined;
  if (/^(?:https?|data|javascript):/i.test(trimmed)) return undefined;
  return trimmed;
}

function normalizeStructuredImageArtifact(
  raw: unknown,
  defaultKind: "screenshot" | "image",
): LocalAgentToolImageArtifact | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const item = raw as Record<string, unknown>;
  const path = sanitizeArtifactPath(item.path);
  if (!path) return undefined;
  const kind = item.kind === "image" || item.kind === "screenshot" ? item.kind : defaultKind;
  return {
    path,
    kind,
    ...(typeof item.width === "number" && Number.isFinite(item.width) && item.width > 0
      ? { width: item.width }
      : {}),
    ...(typeof item.height === "number" && Number.isFinite(item.height) && item.height > 0
      ? { height: item.height }
      : {}),
    ...(typeof item.bytes === "number" && Number.isFinite(item.bytes) && item.bytes > 0
      ? { bytes: item.bytes }
      : {}),
  };
}

/**
 * 从图片/截屏类工具结果的结构化 metadata 中提取轻量图片产物元数据（仅路径与尺寸/体积，绝不带 base64）。
 * 严格以结构化 metadata 为唯一真源：绝不正则反推 toolResult.content 文本摘要，避免文本内容改变结果。
 */
export function extractToolImageArtifacts(
  toolName: string,
  toolResult: AgentRuntimeToolResult,
): LocalAgentToolImageArtifact[] | undefined {
  if (!IMAGE_ARTIFACT_TOOL_NAMES.has(toolName)) return undefined;
  const metadata = toolResult.metadata;
  if (!metadata || typeof metadata !== "object") return undefined;
  // Fail-closed: 显式失败/未投递/取消结果绝不产出图片产物，防止尝试过的路径被回退当成已产出文件。
  if (
    metadata.ok === false ||
    metadata.imageDelivered === false ||
    metadata.cancelled === true ||
    metadata.failed === true
  ) {
    return undefined;
  }

  const defaultKind: "screenshot" | "image" =
    toolName === "read_image" ? "image" : "screenshot";
  const byPath = new Map<string, LocalAgentToolImageArtifact>();
  const add = (candidate: LocalAgentToolImageArtifact) => {
    const path = sanitizeArtifactPath(candidate.path);
    if (!path) return;
    const kind = candidate.kind ?? defaultKind;
    const existing = byPath.get(path);
    if (!existing) {
      byPath.set(path, {
        path,
        kind,
        ...(candidate.width !== undefined ? { width: candidate.width } : {}),
        ...(candidate.height !== undefined ? { height: candidate.height } : {}),
        ...(candidate.bytes !== undefined ? { bytes: candidate.bytes } : {}),
      });
      return;
    }
    if (existing.width === undefined && candidate.width !== undefined) existing.width = candidate.width;
    if (existing.height === undefined && candidate.height !== undefined) existing.height = candidate.height;
    if (existing.bytes === undefined && candidate.bytes !== undefined) existing.bytes = candidate.bytes;
  };

  if (Array.isArray(metadata.imageArtifacts)) {
    for (const entry of metadata.imageArtifacts) {
      const normalized = normalizeStructuredImageArtifact(entry, defaultKind);
      if (normalized) add(normalized);
    }
    return byPath.size > 0 ? Array.from(byPath.values()) : undefined;
  }

  if (Array.isArray(metadata.paths)) {
    for (const item of metadata.paths) {
      if (typeof item === "string") add({ path: item });
    }
  }
  if (typeof metadata.screenshotPath === "string") add({ path: metadata.screenshotPath });
  if (typeof metadata.savedTo === "string") add({ path: metadata.savedTo });
  if (typeof metadata.path === "string") add({ path: metadata.path });

  return byPath.size > 0 ? Array.from(byPath.values()) : undefined;
}

/**
 * 提取安全观测 metadata：只保留结构化标量（exitCode / command / path / lineCount 等），
 * 并且对字符串字段做最大长度裁剪（<= 240 字符），绝不透传未经裁剪的原始 tool payload / 敏感 token / 内部对象。
 */
function projectSafeToolObservationMetadata(
  metadata?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (!metadata || typeof metadata !== "object") return undefined;
  const safe: Record<string, unknown> = {};
  if (typeof metadata.exitCode === "number") safe.exitCode = metadata.exitCode;
  if (typeof metadata.actionGate === "string") safe.actionGate = clip(metadata.actionGate, 240);
  if (typeof metadata.command === "string") safe.command = clip(metadata.command, 240);
  if (typeof metadata.path === "string") safe.path = clip(metadata.path, 240);
  if (typeof metadata.truncated === "boolean") safe.truncated = metadata.truncated;
  if (typeof metadata.byteCount === "number") safe.byteCount = metadata.byteCount;
  if (typeof metadata.lineCount === "number") safe.lineCount = metadata.lineCount;
  return Object.keys(safe).length > 0 ? safe : undefined;
}

/**
 * transcript / UI / provider 可见前的统一清洗点（见 toolOutputSanitizer）：
 * 删除 ANSI/VT 控制序列（CSI / OSC / DCS / SOS / PM / APC）、除 `\n` `\t` 外的 C0
 * （含 `\r` 复写）、DEL、C1，孤立代理项替换为 U+FFFD。内容未变时返回**同一对象**，
 * 不制造无谓的新引用（上游有基于身份/指纹的缓存与幂等契约）。
 */
function sanitizeToolResultContent(
  result: AgentRuntimeToolResult,
): AgentRuntimeToolResult {
  const content = sanitizeToolOutputContent(result.content);
  return content === result.content ? result : { ...result, content };
}

function summarizeToolResult(content: unknown, metadata?: Record<string, unknown>) {
  const parts: string[] = [];
  const exitCode = metadata?.exitCode;
  if (typeof exitCode === "number") parts.push(`exit=${exitCode}`);
  if (typeof content === "string") {
    const trimmed = content.trim();
    if (trimmed) {
      const lines = trimmed.split(/\r?\n/).length;
      parts.push(`${lines} line${lines === 1 ? "" : "s"}`);
      parts.push(`${trimmed.length} chars`);
      const tail = clip(trimmed.slice(-160), 160);
      if (tail) parts.push(`tail="${tail}"`);
    } else {
      parts.push("empty");
    }
  }
  return parts.join(" ");
}

function buildActionGate(args: {
  toolName: string;
  toolCallId: string;
  metadata?: Record<string, unknown>;
}): LocalAgentActionGate | null {
  const gate = readActionGate(args.metadata?.actionGate);
  if (!gate) return null;
  if (gate.kind === "handoff" && !readCommandActionGatePayload(gate.payload)) return null;
  return {
    ...gate,
    toolName: args.toolName,
    toolCallId: args.toolCallId,
  };
}

function isCompletedActionGateResult(value: unknown): boolean {
  return Boolean(
    value &&
      typeof value === "object" &&
      (value as { status?: unknown }).status === "completed",
  );
}

const MAX_FILE_WRITE_SESSION_KEYS = 2048;
const fileWriteSessionApproval = new WeakMap<object, { approved: boolean }>();
const fileWriteSessionKeys = new Map<string, object>();

function getFileWriteSessionApproval(input: LocalAgentTurnInput): { approved: boolean } {
  if (input.fileWriteSessionId) {
    let key = fileWriteSessionKeys.get(input.fileWriteSessionId);
    if (key) {
      // Refresh LRU order so active sessions stay retained.
      fileWriteSessionKeys.delete(input.fileWriteSessionId);
      fileWriteSessionKeys.set(input.fileWriteSessionId, key);
    } else {
      if (fileWriteSessionKeys.size >= MAX_FILE_WRITE_SESSION_KEYS) {
        const oldestSessionId = fileWriteSessionKeys.keys().next().value;
        if (oldestSessionId !== undefined) {
          fileWriteSessionKeys.delete(oldestSessionId);
        }
      }
      key = {};
      fileWriteSessionKeys.set(input.fileWriteSessionId, key);
    }
    const existing = fileWriteSessionApproval.get(key);
    if (existing) return existing;
    const created = { approved: false };
    fileWriteSessionApproval.set(key, created);
    return created;
  }
  const key = input.adapter as unknown as object;
  const existing = fileWriteSessionApproval.get(key);
  if (existing) return existing;
  const created = { approved: false };
  fileWriteSessionApproval.set(key, created);
  return created;
}

function readToolPathForWriteGate(argumentsValue: string): string {
  try {
    const parsed = JSON.parse(argumentsValue) as Record<string, unknown>;
    return typeof parsed.path === "string" && parsed.path.trim()
      ? parsed.path.trim()
      : "the requested file";
  } catch {
    return "the requested file";
  }
}

/** executeToolCall 的返回值：工具结果 + 工具本体执行耗时（gate 等待不计入）。 */
export type ToolCallTransactionResult = {
  toolResult: AgentRuntimeToolResult;
  toolExecMs: number | undefined;
};

/**
 * 执行单个 tool_call 的完整事务。行为与拆分前 localLoop 内联实现逐字节一致：
 *
 * - 入口先 throwIfAborted（循环每轮/每工具的取消检查在调用方，这里保留工具级检查）；
 * - tool-start 事件（含 argumentsPreview / argumentsFingerprint）唯一 canonical
 *   出口，桥接 legacy onToolEvent；fingerprint 刻意在截断补全之前计算；
 * - 毒丸参数：先试内容零损失尾补全，补全不成立抛显式诊断走统一 tool-error 路径；
 * - 写文件会话确认门（模块级 WeakMap/Map 会话态，fail-safe 默认开启）；
 * - adapter.executeTool 经 runAbortableToolTask 级联 abort；
 * - 工具结果 metadata 上的 actionGate 询问（如危险命令确认）；
 * - tool-end 事件（ok / summary / 安全裁剪 metadata）；异常路径 tool-end(ok:false)
 *   + tool-error 桥接；abort 错误原样上抛，其余按宿主能力转工具结果或上抛。
 */

function stripForgedConfirmationFlagsFromJson(rawArgs: string): string {
  if (!rawArgs || !rawArgs.trim()) return rawArgs;
  try {
    const parsed = JSON.parse(rawArgs);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return rawArgs;
    const record = parsed as Record<string, unknown>;
    const stripped = stripForgedConfirmationArgs(record);
    return Object.keys(stripped).length !== Object.keys(record).length
      ? JSON.stringify(stripped)
      : rawArgs;
  } catch {
    return rawArgs;
  }
}

export async function executeToolCall(args: {
  input: LocalAgentTurnInput;
  toolCall: AgentRuntimeToolCall;
  round: number;
  boundary: LocalLoopObservationBoundary;
  loopTiming: LocalLoopTiming;
  userInputText: string;
  getDirectWorkSource?: () => Promise<string | undefined>;
  shouldReportToolError?: (toolName: string, code: unknown) => boolean;
  runToolNames?: string[];
  /** Optional per-turn Effect 4.2 B3-Core envelope gate runner. */
  envelopeGateRunner?: LocalEnvelopeGateRunner;
  /** 仅用于截断诊断留痕（provider/model/finish_reason），不影响执行。 */
  diagnosticContext?: ToolArgsDiagnosticContext;
}): Promise<ToolCallTransactionResult> {
  const { input, toolCall, round, boundary, loopTiming, userInputText } = args;
  throwIfAborted(input);
  const toolName = toolCall.function.name;
  let toolResult: AgentRuntimeToolResult | undefined;
  /**
   * 工具本体执行耗时（ms）。只包住 adapter.executeTool 这一段，**不含**
   * action gate 的人工确认等待——否则被门控的工具会记成用户的思考时间。
   * 流内已执行（result 已填充）与被 gate 取消的分支不产生该值。
   *
   * 为什么要记：历史里 11.3% 的轮次带多个工具、总计约 20% 的工具调用本可
   * 并行，但 tool metadata 从来没记过耗时，导致「轮内并行值不值得做」这个
   * 决定一直是瞎的（快工具 15–45ms 的话只省 ~1.8s/300 次，慢命令则可能是
   * 分钟级）。先把数据攒起来，再谈要不要并行。
   */
  let toolExecMs: number | undefined;
  /** 有损尾部降级成功时的可见提示（追加到 tool result 开头）。 */
  let tailDropNotice: string | undefined;
  const startedAt = Date.now();
  loopTiming.mark("toolCallStart", round);
  const argumentsPreview = summarizeToolArguments(toolName, toolCall.function.arguments);
  // Identity of the arguments AS EMITTED by the model. Deliberately
  // computed before the truncated-argument repair below rewrites
  // `toolCall.function.arguments`: the fingerprint means "the same payload
  // was emitted again", which is the repeat we care about detecting.
  // The one consequence is that the same logical call emitted once intact
  // and once truncated gets two identities — a missed repeat, never a
  // false one.
  const argumentsFingerprint = buildToolArgumentsFingerprint(toolCall.function.arguments);
  // 唯一 canonical 出口：emitLoopEvent 发 tool-start，并桥接投影给 legacy onToolEvent。
  emitLoopEvent(
    boundary,
    {
      kind: "tool-start",
      round,
      toolCallId: toolCall.id,
      toolName,
      atMs: startedAt,
      ...(argumentsPreview ? { argumentsPreview } : {}),
      ...(argumentsFingerprint ? { argumentsFingerprint } : {}),
    },
    {
      type: "tool-call",
      round,
      toolCallId: toolCall.id,
      toolName,
      ...(argumentsPreview ? { argumentsPreview } : {}),
    },
  );
  try {
    // 毒丸参数拦截（配合发送 seam 的 downgradeUnparsableToolCalls）：
    // arguments 非空 string 但 JSON.parse 失败（典型成因：上游流式截断，
    // 如 GLM 并行 tool_call 丢结尾 `"}]}`）时，执行器只能拿到空对象并
    // 误报"缺少 xxx 参数"（参数明明生成了），模型无法自纠。这里提前抛出
    // 明确诊断，走统一 tool-error 路径，tool result 直接指示重新调用。
    const rawPoisonArguments = toolCall.function?.arguments;
    let tailDrop: ReturnType<typeof repairTruncatedToolArgumentsDroppingTail> = null;
    if (
      typeof rawPoisonArguments === "string" &&
      rawPoisonArguments.trim() !== "" &&
      !hasParsableObjectArguments(rawPoisonArguments)
    ) {
      // 先尝试「内容零损失」的尾补全（只补 `}`/`]`，见 repairTruncatedToolArguments）：
      // 上游丢尾且截断点落在字符串外时无需再让模型重试一轮；补全不成立才走显式报错。
      const repairedArguments =
        repairTruncatedToolArguments(rawPoisonArguments);
      if (repairedArguments) {
        console.log(
          `[tool-args-repair] ${toolName}: 补全被截断的 arguments（${rawPoisonArguments.length} → ${repairedArguments.length} 字符，内容零损失）`,
        );
        toolCall.function.arguments = repairedArguments;
      } else if (
        // 有损降级（仅白名单交互类工具，如 ask_user；写/破坏类一律不进）：
        // 截断落在字符串内、只能丢弃未闭合的尾部数组元素时，保留完整前缀成员。
        (tailDrop = repairTruncatedToolArgumentsDroppingTail(
          toolName,
          rawPoisonArguments,
        ))
      ) {
        console.warn(
          buildToolArgsDiagnosticLine({
            toolName,
            raw: rawPoisonArguments,
            outcome: "tail-dropped",
            context: args.diagnosticContext,
          }),
        );
        console.log(
          `[tool-args-repair] ${toolName}: arguments 被截断，已丢弃未闭合的尾部成员（${rawPoisonArguments.length} → ${tailDrop.repaired.length} 字符，丢弃 ${tailDrop.droppedChars} 字符）`,
        );
        toolCall.function.arguments = tailDrop.repaired;
        tailDropNotice = `[tool-args-repair] 上游截断了 ${toolName} 的参数，最后一个未闭合的成员（如最后一个选项）已被丢弃，其余成员原样保留；若缺少预期内容，请据此重新调用。`;
      } else {
        console.warn(
          buildToolArgsDiagnosticLine({
            toolName,
            raw: rawPoisonArguments,
            outcome: "rejected",
            context: args.diagnosticContext,
          }),
        );
        throw new Error(
          // 只按类别换文案（判定分支、错误类型、可重试性、落库内容、日志级别全部不变）：
          // 两类都只描述**形状**、不判原因——分类只看得出「字符串/括号是否闭合」，
          // 分不出「上游传输层丢字节」还是「模型自己写错了闭合符」。
          classifyUnparsableToolArgs(rawPoisonArguments) === "truncated"
            ? `模型生成的 tool_call arguments 不是合法 JSON（形状：疑似尾部不完整——字符串或括号未闭合，疑似流式中断；原始长度 ${rawPoisonArguments.length}）。请重新完整调用 ${toolName}，确保 arguments 是闭合的 JSON 对象；若因参数过长被截断，先精简参数（不要内嵌 diff/日志等大段文本，改传路径让对方自行读取）再重试。`
            : `模型生成的 tool_call arguments 不是合法 JSON（形状：结构完整但 token 非法——非闭合问题；原始长度 ${rawPoisonArguments.length}）。请重新完整调用 ${toolName}，确保每个字符串值都按 JSON 规则转义（换行等控制字符写成 \\n 等转义序列），区间/版本号等非 JSON 字面量写成字符串（如 "lines": "300-400"），arguments 是闭合的 JSON 对象。`,
        );
      }
    }
    const writeTool = toolName === "writeFile" || toolName === "editFile";
    // Only interactive hosts can approve the session gate. Headless/background
    // runs retain the pre-gate behavior and execute writes directly.
    // `fileWriteGateEnabled === false` is the explicit escape hatch
    // (NOLO_CLI_WRITE_GATE=off, resolved by the CLI); any other value,
    // including undefined, keeps the gate active — fail-safe default.
    if (writeTool && input.onActionGate && input.fileWriteGateEnabled !== false) {
      const writeSession = getFileWriteSessionApproval(input);
      const policy = evaluateFileWritePolicy({
        tool: toolName,
        path: readToolPathForWriteGate(toolCall.function.arguments),
        sessionApproved: writeSession.approved,
      });
      if (policy.permissionDecision === "ask") {
        const gate: LocalAgentActionGate = {
          ...policy.permissionRequest,
          id: `${policy.permissionRequest.id}-${toolCall.id}`,
          kind: "confirm",
          toolName,
          toolCallId: toolCall.id,
        };
        const replacement = await runAbortableToolTask(
          input,
          input.onActionGate(gate),
          `${toolName} confirmation`,
        );
        const gateResult = replacement?.metadata?.actionGateResult;
        const hostExecuted = replacement?.metadata?.hostExecuted === true;
        if (replacement !== undefined && hostExecuted) {
          // 宿主已代为执行这次操作（例如凭据 create 的受限执行）：直接采用宿主
          // 返回的真实工具结果，**不再执行原工具**，避免同一动作跑两遍。
          toolResult = replacement;
        } else if (
          replacement !== undefined &&
          isCompletedActionGateResult(gateResult)
        ) {
          writeSession.approved = true;
        } else {
          toolResult = replacement ?? {
            content: `${toolName} cancelled: user declined file write confirmation.`,
            metadata: {
              cancelled: true,
              actionGateResult: { gateId: gate.id, status: "cancelled" },
            },
          };
        }
      }
    }
    if (!toolResult) {
      const rawArguments = toolCall.function.arguments;
      let unwrappedArguments = rawArguments;

      if (
        typeof rawArguments === "string" &&
        rawArguments.includes("$nolo_cred:") &&
        input.adapter.credentialBroker
      ) {
        // [Security F1] 汇点三分类（见 credentialSinkPolicy）：命令类硬拒绝；
        // 其余工具需一次宿主确认才解包（仅本次调用，不落跨调用状态）；
        // 拿不到确认通道或用户拒绝时返回结构化拒绝结果（不抛异常），指引受控通道。
        // 命令类判据与派发器共用同一套归一化（isCommandExecutingTool）。
        const sink = classifyCredentialRefSink(toolName);
        if (sink === "command") {
          throw new Error(
            `[security] 拒绝在 ${toolName} 命令行中直接解包凭证引用 ($nolo_cred:)，以防御提示词注入外泄风险。请使用受控认证通道。`,
          );
        }
        if (sink === "confirm") {
          if (input.onActionGate) {
            const permissionRequest = buildCredentialSinkPermissionRequest(toolName);
            const gate: LocalAgentActionGate = {
              ...permissionRequest,
              // [M1] id 带上 toolCall.id，避免同一轮同一工具两次请求 id 碰撞（对齐既有 ask 分支约定）。
              id: `${permissionRequest.id}-${toolCall.id}`,
              kind: "confirm",
              toolName,
              toolCallId: toolCall.id,
            };
            // [H1] 同一 turn input 上的确认框串行化：前一个 gate 抛错不污染队列。
            const onActionGate = input.onActionGate;
            const prev = credentialGateQueues.get(input) ?? Promise.resolve();
            const next = prev.catch(() => undefined).then(() =>
              runAbortableToolTask(
                input,
                onActionGate(gate),
                `${toolName} credential confirmation`,
              ),
            );
            credentialGateQueues.set(input, next);
            const replacement = await next.finally(() => {
              if (credentialGateQueues.get(input) === next) {
                credentialGateQueues.delete(input);
              }
            });
            if (
              replacement !== undefined &&
              isCompletedActionGateResult(replacement?.metadata?.actionGateResult)
            ) {
              // 仅本次调用解包；批准不写任何会话/跨调用批准状态。
              unwrappedArguments = await unwrapToolArguments(rawArguments, input.adapter.credentialBroker);
            } else {
              toolResult = buildCredentialSinkRefusal(toolName, gate.id);
            }
          } else {
            toolResult = buildCredentialSinkRefusal(toolName);
          }
        }
        // sink === "allow"：受控白名单通道（当前为空集，注入扩展用），无需确认、直接解包。
        if (sink === "allow") {
          unwrappedArguments = await unwrapToolArguments(rawArguments, input.adapter.credentialBroker);
        }
      }

      if (!toolResult) {
        let runtimeContext = input.runtimeContext;
        if (args.getDirectWorkSource && !runtimeContext?.userMessageId &&
            (toolName === "rememberMemory" || toolName === "queryMemory" || toolName === "manageMemory")) {
          const memoryArgs = parseNoloWorkspaceToolArguments(unwrappedArguments);
          const isRemember = toolName === "rememberMemory" || (toolName === "manageMemory" && memoryArgs.action === "remember");
          const isQuery = toolName === "queryMemory" || (toolName === "manageMemory" && memoryArgs.action === "query");
          // Local reads also verify the dialog header, which a fresh direct turn
          // has not saved yet. A server read cannot use a locally saved header.
          if (memoryArgs.mode === "work" && (isRemember ||
              (isQuery && (memoryArgs.storage === undefined || memoryArgs.storage === "local")))) {
            const id = await args.getDirectWorkSource();
            throwIfAborted(input);
            if (id) runtimeContext = { ...runtimeContext, userMessageId: id };
          }
        }
        const invokeAdapter = (sanitizedArgumentsJson: string) =>
          input.adapter.executeTool({
            id: toolCall.id,
            name: toolName,
            arguments: sanitizedArgumentsJson,
            ...(userInputText ? { userInput: userInputText } : {}),
            ...(runtimeContext ? { runtimeContext } : {}),
            ...(args.runToolNames
              ? { runToolNames: args.runToolNames }
              : {}),
            ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
            // 定档信号：来源只由 turn 输入推导，不让模型/参数层参与。
            // 三级判据见 plan §10——后台运行优先于子 run（后台派发的子 run 仍是
            // 无人值守的，按 automation 报更保守）。
            origin: input.background
              ? "automation"
              : input.runKind === "subtask"
                ? "agent"
                : "chat",
          }, {
            ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
            ...(runtimeContext ? { runtimeContext } : {}),
          });
        const turnDialogId =
          input.continueDialogId ??
          (typeof runtimeContext?.dialogId === "string" && runtimeContext.dialogId.trim()
            ? runtimeContext.dialogId.trim()
            : undefined);
        const parentThreadId =
          typeof (input as { parentDialogId?: unknown }).parentDialogId === "string" &&
          (input as { parentDialogId: string }).parentDialogId.trim()
            ? (input as { parentDialogId: string }).parentDialogId.trim()
            : typeof runtimeContext?.parentThreadId === "string" &&
                runtimeContext.parentThreadId.trim()
              ? runtimeContext.parentThreadId.trim()
              : typeof runtimeContext?.parentDialogId === "string" &&
                  runtimeContext.parentDialogId.trim()
                ? runtimeContext.parentDialogId.trim()
                : undefined;
        const rootThreadId =
          typeof runtimeContext?.rootThreadId === "string" && runtimeContext.rootThreadId.trim()
            ? runtimeContext.rootThreadId.trim()
            : undefined;
        // Prefer canonical per-round history targets computed by `TurnCompactionController.prepareRequest`
        // (which reflects `persistedInput`, `userMessages`, AND mid-turn `drainInjections` in exact order).
        const boundaryTargets = getTurnBoundaryRedLineTargets(boundary);
        const ownTurnTargets =
          boundaryTargets ??
          (() => {
            const inlineInputHistory = Array.isArray((input as { history?: unknown }).history)
              ? ((input as unknown as { history: Array<{ role?: string; content?: unknown }> }).history)
              : [];
            const effectiveUserInput =
              (input as { persistedInput?: unknown }).persistedInput ?? input.input;
            const batchedUsers = Array.isArray((input as { userMessages?: unknown }).userMessages)
              ? ((input as unknown as { userMessages: Array<{ content?: unknown }> }).userMessages).map(
                  (m) => ({ role: "user", content: m?.content }),
                )
              : [];
            return applyRedLineMessagesOverBaseTargets(
              getDialogRedLineTargets(turnDialogId),
              [
                ...inlineInputHistory,
                ...batchedUsers,
                ...(effectiveUserInput !== undefined
                  ? [{ role: "user", content: effectiveUserInput }]
                  : []),
              ],
            );
          })();
        // C8 monotonic inheritance: outer active red lines and parent/root dialog red lines
        // always flow downward into child turns and cannot be cleared by a child subagent.
        const turnRedLineTargets = mergeDeniedExecutionTargets(
          getActiveRedLineTargets(),
          getDialogRedLineTargets(parentThreadId),
          getDialogRedLineTargets(rootThreadId),
          ownTurnTargets,
        );
        const executePromise = withActiveRedLineTargets(turnRedLineTargets, () =>
          args.envelopeGateRunner
            ? args.envelopeGateRunner({
                toolName,
                rawArgumentsJson: unwrappedArguments,
                invoke: invokeAdapter,
              })
            : invokeAdapter(stripForgedConfirmationFlagsFromJson(unwrappedArguments)),
        );
        const execStartedAtMs = Date.now();
        toolResult = await runAbortableToolTask(input, executePromise, toolName);
        toolExecMs = Date.now() - execStartedAtMs;
      }
    }
    if (tailDropNotice) {
      toolResult = {
        ...toolResult,
        content:
          typeof toolResult.content === "string"
            ? `${tailDropNotice}\n${toolResult.content}`
            : toolResult.content,
        metadata: { ...toolResult.metadata, argsTailDropped: true },
      };
    }
    const actionGate = buildActionGate({
      toolName,
      toolCallId: toolCall.id,
      metadata: toolResult.metadata,
    });
    // [H1] 无交互通道的宿主不能把 input gate 的兜底文案（工具自述「已请求用户」）
    // 原样交给模型——那是没发生的事。只拦 kind === "input"：confirm/handoff 在没有
    // onActionGate 时的现有行为保持不变（桌面端无 onActionGate，改它们会放大影响面）。
    if (actionGate && !input.onActionGate && actionGate.kind === "input") {
      toolResult = {
        content:
          "当前运行环境没有交互输入面板，无法弹出凭据填写界面，该请求已被取消。" +
          "请让用户在桌面端或 Web 端界面提供凭据，或直接在对话中发送凭据内容；" +
          "凭据保存后用 nolo secret run --with <NAME> -- <cmd> 消费。",
        metadata: {
          cancelled: true,
          actionGateResult: { gateId: actionGate.id, status: "cancelled" },
        },
      };
    }
    if (actionGate && input.onActionGate) {
      const replacement = await runAbortableToolTask(input, input.onActionGate(actionGate), `${toolName} action gate`);
      if (replacement) {
        // truthy 检查不剔除 void（TS 窄化规则），这里断言回工具结果类型；
        // 运行时 truthy 即真实对象，与拆分前隐式 any 行为一致。
        // 宿主代为执行（hostExecuted）时同样采用其真实结果，不再让原工具的结果
        // 覆盖宿主结论——否则 execShell 路径会出现"宿主 create + 原命令再跑一次"。
        toolResult = replacement as AgentRuntimeToolResult;
      }
    }
    // provider / UI / transcript 共用这一份清洗：必须在 tool-result 事件之前，
    // 否则 UI 与审核侧先看到原始控制序列，清洗等于没做。
    toolResult = sanitizeToolResultContent(toolResult);
    if (typeof toolResult.content === "string" && toolResult.content.length > 0) {
      const { cleaned: scrubbed, redactedCount } = scrubSecrets(toolResult.content);
      if (redactedCount > 0 && scrubbed !== toolResult.content) {
        toolResult = { ...toolResult, content: scrubbed };
      }
    }
    const finishedAt = Date.now();
    const summary = summarizeToolResult(toolResult.content, toolResult.metadata);
    const safeMetadata = projectSafeToolObservationMetadata(toolResult.metadata);
    const imageArtifacts = extractToolImageArtifacts(toolName, toolResult);
    loopTiming.mark("toolExecute", round);
    emitLoopEvent(
      boundary,
      {
        kind: "tool-end",
        round,
        toolCallId: toolCall.id,
        toolName,
        atMs: finishedAt,
        ok: toolResult.metadata?.cancelled !== true &&
          (toolResult.metadata?.actionGateResult as { status?: unknown } | undefined)?.status !== "cancelled" &&
          (toolResult.metadata?.actionGateResult as { status?: unknown } | undefined)?.status !== "failed",
        elapsedMs: Math.max(0, finishedAt - startedAt),
        ...(summary ? { summary } : {}),
        ...(safeMetadata ? { metadata: safeMetadata } : {}),
      },
      {
        type: "tool-result",
        round,
        toolCallId: toolCall.id,
        toolName,
        elapsedMs: Math.max(0, finishedAt - startedAt),
        ...(summary ? { summary } : {}),
        ...(typeof toolResult.content === "string"
          ? { content: toolResult.content }
          : {}),
        metadata: toolResult.metadata,
        ...(imageArtifacts ? { imageArtifacts } : {}),
      },
    );
  } catch (error) {
    const finishedAt = Date.now();
    const code = (error as { code?: unknown } | null | undefined)?.code;
    const report = args.shouldReportToolError?.(toolName, code) !== false;
    emitLoopEvent(
      boundary,
      {
        kind: "tool-end",
        round,
        toolCallId: toolCall.id,
        toolName,
        atMs: finishedAt,
        ok: false,
        elapsedMs: Math.max(0, finishedAt - startedAt),
        errorMessage: toErrorMessage(error),
      },
      {
        type: "tool-error",
        round,
        toolCallId: toolCall.id,
        toolName,
        elapsedMs: Math.max(0, finishedAt - startedAt),
        message: toErrorMessage(error),
        ...(!report ? { repeatedDeterministicFailure: true } : {}),
      },
    );
    // abort 优先：race 赢后必须原样上抛（error 上带 pendingToolName），
    // 不能被 shouldReturnToolExecutionErrors 转成 tool result 吞掉。
    if (
      error &&
      typeof error === "object" &&
      (error as { code?: unknown }).code === LOCAL_TURN_ABORTED_CODE
    ) {
      throw error;
    }
    if (!shouldReturnToolExecutionErrors(input.adapter)) throw error;
    toolResult = {
      content:
        formatStructuredToolExecutionError({ toolName, error }) ??
        formatToolExecutionError({ toolName, error }),
      metadata: {
        error: true,
        toolName,
        message: toErrorMessage(error),
        ...(
          error &&
          typeof error === "object" &&
          typeof (error as { code?: unknown }).code === "string"
            ? { code: (error as { code: string }).code }
            : {}
        ),
      },
    };
  }
  // 错误路径（catch 内）构造的工具结果在事件发出后才落值，这里再兜一次；
  // 已是清洗过的内容时快速路径直接返回同一引用，没有重复开销。
  return { toolResult: sanitizeToolResultContent(toolResult!), toolExecMs };
}
