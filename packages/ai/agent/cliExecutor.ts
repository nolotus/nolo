/**
 * CLI Executor - 通过命令行工具执行 AI 任务
 *
 * 设计为可扩展：当前支持 Copilot CLI、Gemini CLI、Codex CLI、Claude CLI、Antigravity CLI 与 Qoder CLI。
 *
 * 注意：
 * - CLI provider 与普通 model 路由共享 prompt / model / 最近文本上下文这些能力面
 * - 但 CLI 不暴露本仓库可编排的 tool-calls 协议，因此这里只返回文本结果
 * - 对缺少稳定增量输出协议的 CLI，流式接口允许退化为“完成后一次性回传”
 *
 * 使用方式：
 *   import { executeCli } from "ai/agent/cliExecutor";
  *   const result = await executeCli("copilot", prompt, { model: "claude-haiku-4.5" });
 */

import { spawn } from "child_process";
import type { ChildProcessByStdio } from "child_process";
import type { Readable } from "stream";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { StringDecoder } from "node:string_decoder";
import { resolveLaunchableCodexCommand } from "connector/codexBinary";
import { buildCliProcessEnv } from "connector/cliProcessEnv";
export { buildCliProcessEnv } from "connector/cliProcessEnv";
// 配额文本识别是纯函数，住在浏览器安全模块里（Web 消息构建只依赖那一条边）。
import { detectCliProviderQuotaLimit } from "./cliProviderQuota";
export { detectCliProviderQuotaLimit } from "./cliProviderQuota";
import type { AgentRuntimeCompleteOptions } from "agent-runtime/hostAdapter";
import { executeOpenCodeStreaming } from "./executors/opencodeExecutor";
import {
  ACP_CLI_PROVIDERS,
  acquireAgyPrintSlot,
  buildAcpProviderSpawnSpec,
  closeAgyAcpSession,
  getAgyAcpSession,
  isAcpCliProvider,
  isAgyAcpEnabled,
  isAgyAcpProcessPerSessionEnabled,
  isGeminiAcpEnabled,
  isProviderAcpEnabled,
  isUnsupportedProviderAcpError,
  pickCheapestAcpModel,
  prewarmAgyAcpSession,
  tryResumeAgyAcpSession,
  type AcpCliProvider,
  type AgyAcpFallbackImageBlock,
  type AgyAcpMcpServerConfig,
} from "./executors/agyAcpClient";
export {
  ACP_CLI_PROVIDERS,
  adoptAgyAcpSession,
  closeAgyAcpSession,
  getAgyAcpSession,
  isAcpCliProvider,
  isAgyAcpEnabled,
  isAgyAcpProcessPerSessionEnabled,
  isGeminiAcpEnabled,
  isProviderAcpEnabled,
  pickCheapestAcpModel,
  prewarmAgyAcpSession,
  tryResumeAgyAcpSession,
  type AcpCliProvider,
  type AgyAcpMcpServerConfig,
} from "./executors/agyAcpClient";
import {
  closeClaudeStreamJsonSession,
  getClaudeStreamJsonSession,
  isClaudeStreamJsonEnabled,
  isUnsupportedClaudeStreamJsonError,
  runOneShotClaudeStreamJsonPrompt,
} from "./executors/claudeStreamJsonClient";
export {
  adoptClaudeStreamJsonSession,
  closeAllClaudeStreamJsonSessions,
  closeClaudeStreamJsonSession,
  getClaudeStreamJsonSession,
  hasClaudeStreamJsonSessionHistory,
  isClaudeStreamJsonEnabled,
  tryResumeClaudeStreamJsonSession,
} from "./executors/claudeStreamJsonClient";
import {
  closeCodexAppServerSession,
  getCodexAppServerSession,
  isCodexAppServerEnabled,
  isUnsupportedCodexAppServerError,
  runOneShotCodexAppServerPrompt,
} from "./executors/codexAppServerClient";
export {
  adoptCodexAppServerSession,
  closeAllCodexAppServerSessions,
  closeCodexAppServerSession,
  getCodexAppServerSession,
  hasCodexAppServerSessionHistory,
  isCodexAppServerEnabled,
  tryResumeCodexAppServerSession,
} from "./executors/codexAppServerClient";
export {
  isAcpToolAllowedByFence,
} from "./executors/agyAcpPermission";
export type {
  AcpPermissionChoice,
  AcpPermissionHandler,
  AcpPermissionOption,
  AcpPermissionRequest,
  AcpToolFencePolicy,
} from "./executors/agyAcpPermission";
export type { AcpPlanEntry, AcpRecordedToolCall } from "./executors/agyAcpToolEvents";
export type { AcpResourceInput } from "./executors/agyAcpResources";
import type { AcpResourceInput } from "./executors/agyAcpResources";
export {
  deletePersistedAcpSession,
  loadPersistedAcpSession,
  savePersistedAcpSession,
  type PersistedAcpSessionRecord,
} from "./executors/acpSessionStore";
export {
  materializeAcpAgentSkillsDir,
  type MaterializeAcpSkillsOptions,
} from "./executors/acpSkillMaterializer";
import { buildCliPrompt } from "./cliPrompt";
import {
  isAutoNoloAcpMcpEnabled,
  resolveAgyAcpMcpServers,
  resolveAutoNoloAcpMcpServer,
  type AutoNoloAcpMcpContext,
} from "./executors/agyAcpMcpConfig";
import {
  adoptSharedAgySession,
  closeSharedAgySession,
  hasSharedAgySessionHistory,
  isAgyAcpSharedDaemonEnabled,
  isSharedAgyDaemonWarm,
  prewarmSharedAgyDaemon,
  prewarmSharedAgySession,
  promptSharedAgySession,
  runOneShotSharedAgyPrompt,
  tryResumeSharedAgySession,
} from "./executors/agyAcpSharedDaemon";
export {
  adoptSharedAgySession,
  closeSharedAgySession,
  hasSharedAgySessionHistory,
  isAgyAcpSharedDaemonEnabled,
  isSharedAgyDaemonWarm,
  prewarmSharedAgyDaemon,
  prewarmSharedAgySession,
  runOneShotSharedAgyPrompt,
  tryResumeSharedAgySession,
} from "./executors/agyAcpSharedDaemon";
export {
  isAutoNoloAcpMcpEnabled,
  resolveAgyAcpMcpServers,
  resolveAutoNoloAcpMcpServer,
  type AutoNoloAcpMcpContext,
} from "./executors/agyAcpMcpConfig";
import { hasReasoningEffortSuffix } from "./defaultReasoningEffort";
import type { CliProvider } from "./cliProviders";

// ── 类型定义 ──────────────────────────────────────────────────────────────────

/** 已支持的 CLI 工具 — 真值见 cliProviders.ts；新增时改 CLI_PROVIDER_VALUES 并在 EXECUTORS 注册 */
export type { CliProvider };

/**
 * CLI provider 图片输入。
 *
 * - `source` 是原始输入（本地路径 / data URL / http URL / file URL）
 * - `materializedPath` 是 materialize 后写入磁盘的绝对路径
 *   （本地路径保持不变，data URL 写入临时文件，file URL 转换为本地路径）
 * - HTTP/HTTPS URL 目前无法原生传给 CLI，只作为 prompt 引用保留
 */
export interface CliImageInput {
  source: string;
  materializedPath?: string;
}

export interface CliExecuteOptions {
  model?: string;
  /** ACP 场景自动从动态 `configOptions` 挑最便宜模型，并在未显式传更高 `reasoningEffort` 时降到 `"low"`。 */
  preferCheapModel?: boolean;
  timeout?: number;   // ms；各 CLI executor 可按任务类型设置自己的默认值
  cwd?: string;
  env?: Record<string, string | undefined>;
  yolo?: boolean;     // 允许所有工具，默认 true（后台任务常用）
  systemPrompt?: string;
  reasoningEffort?: "low" | "medium" | "high" | "xhigh" | "max" | "ultra";
  temperature?: number;
  topP?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  maxTokens?: number;
  enableThinking?: boolean;
  thinkingBudget?: number;
  /** 图片输入（本地路径 / data URL / file URL）。materialize 由内部处理。 */
  imageInputs?: CliImageInput[];
  /** 非图片资源输入（文件 / URL / inline 文本），在 ACP 通道中按能力映射为 `resource` / `resource_link`。 */
  resourceInputs?: AcpResourceInput[];
  onThoughtChunk?: (chunk: string) => void;
  onToolEvent?: AgentRuntimeCompleteOptions["onToolEvent"];
  onPlanUpdate?: (entries: import("./executors/agyAcpToolEvents").AcpPlanEntry[]) => void;
  toolEventRound?: number;
  /** 底层 ACP provider 类型（`"agy"` / `"gemini"` / `"opencode"` / `"kimi"` / `"copilot"` / `"qoder"` / `"grok"`）。 */
  acpProvider?: AcpCliProvider;
  /** 附加给 ACP 会话的允许目录（例如物化后的 Agent 专属技能目录）。 */
  addDirs?: string[];
  /** 是否开启交互式权限审批并回调 `onPermissionRequest`。 */
  interactiveApproval?: boolean;
  onPermissionRequest?: import("./executors/agyAcpPermission").AcpPermissionHandler;
  /** 工具白黑名单与纯文本零工具围栏。 */
  toolFence?: import("./executors/agyAcpPermission").AcpToolFencePolicy;
  /** 显式指定用于 `session/load` 恢复的服务端 `acpSessionId`。 */
  resumeAcpSessionId?: string;
  /** ACP `session/new` & `session/load` 注入的 MCP servers（仅 ACP provider 使用）。 */
  mcpServers?: AgyAcpMcpServerConfig[];
  /** 自动挂载 Nolo Outbound `/mcp` 服务的宿主鉴权上下文（默认在存在有效凭证时开启，`NOLO_AGY_ACP_AUTO_MCP=0` 关闭）。 */
  autoNoloMcp?: AutoNoloAcpMcpContext;
  /** 开启 `agy acp --process-per-session` 隔离 worker 模式。 */
  processPerSession?: boolean;
  /**
   * When aborted (client stop / request disconnect), kill the running CLI
   * child process. Desktop stop button depends on this for local CLI agents.
   */
  signal?: AbortSignal;
}

export interface CliExecuteResult {
  text: string;       // 解析后的纯文本回复
  raw: string;        // 原始 stdout
  elapsed: number;    // 耗时 ms
  warnings?: string[];
  /** Optional token usage if the CLI provider reports it. Most CLI subprocesses
   *  (copilot/codex/claude code) don't report usage; this is reserved for future
   *  per-provider stdout parsers. When absent, caller falls back to estimateMissingUsage. */
  usage?: import("../token/types").RawUsage;
  /** ACP 服务端返回的真实 `sessionId`（可用于跨进程 `session/load` 恢复）。 */
  acpSessionId?: string;
  /** 本轮冷启动是否成功通过 `session/load` 无损恢复了既有会话。 */
  sessionLoaded?: boolean;
  /** ACP 流式收集的完整思考链正文（`agent_thought_chunk`）。 */
  reasoningText?: string;
  /** ACP 本轮执行的归一化工具轨迹（用于 Dialog 落盘与降级重放摘要）。 */
  toolTrace?: import("./executors/agyAcpToolEvents").AcpRecordedToolCall[];
  /** ACP 本轮最新发布的任务步骤计划（`sessionUpdate: "plan"`）。 */
  plan?: import("./executors/agyAcpToolEvents").AcpPlanEntry[];
}

/**
 * 轻量契约：注入/消费 CLI executor 的调用方通常只需要 `text` 必填，
 * `raw` / `elapsed` / `warnings` / `usage` 可缺省。
 *
 * 它派生自 {@link CliExecuteResult}，用作**唯一真源**——各包不要再手写一份
 * 同形对象（历史上 cli/client/localRuntimeAdapter、cli/agentCommandSupport、
 * cli/machineWsRunDispatchPurity 各抄了一份，导致 usage 字段在其中两份里丢失）。
 */
export type CliExecuteResultLoose = Pick<CliExecuteResult, "text"> &
  Partial<Omit<CliExecuteResult, "text">>;

/**
 * 当底层 CLI（opencode / qoder / grok 等付费订阅 CLI）报告配额/限额时抛出的专用错误。
 * 上层派发逻辑（PM 手写 fallback 或 supervisor）可以 catch 这个错误，快速切换另一个 agent 重新派发。
 */
export class CliProviderQuotaError extends Error {
  readonly provider: CliProvider;
  constructor(provider: CliProvider, message: string) {
    super(`[QUOTA_LIMITED:${provider}] ${message}`);
    this.name = "CliProviderQuotaError";
    this.provider = provider;
  }
}

type CliSessionMessage = {
  role: "user" | "assistant";
  content: string;
};

const DEFAULT_AGY_TIMEOUT_MS = 600_000;
// DEFAULT_CODEX_TIMEOUT_MS removed/disabled: timeout killing code stripped to fix
// long-running local-codex reviews via `nolo agent run local-codex --local` etc.
const DEFAULT_OPENCODE_TIMEOUT_MS = 600_000;
const DEFAULT_GROK_TIMEOUT_MS = 600_000;
const BUFFERED_STREAMING_PROVIDERS = new Set<CliProvider>([
  "codex",
  "claude",
  "qoder",
  "grok",
  "kimi",
]);

export function isBufferedCliStreamingProvider(provider: CliProvider): boolean {
  return BUFFERED_STREAMING_PROVIDERS.has(provider);
}

export interface CliSessionHandle {
  sessionId: string;
  provider: CliProvider;
}

export interface CliSessionState extends CliSessionHandle {
  systemPrompt?: string;
  options: CliExecuteOptions;
  messages: CliSessionMessage[];
  createdAt: number;
  updatedAt: number;
}

export interface CliSessionTurnResult extends CliExecuteResult {
  sessionId: string;
}

export const MAX_CLI_SESSIONS = 256;
export const CLI_SESSION_TTL_MS = 6 * 60 * 60 * 1000;

const cliSessions = new Map<string, CliSessionState>();

function touchCliSession(sessionId: string, session: CliSessionState): void {
  cliSessions.delete(sessionId);
  cliSessions.set(sessionId, session);
}

function pruneCliSessions(now: number): void {
  for (const [id, session] of cliSessions) {
    if (now - session.updatedAt > CLI_SESSION_TTL_MS) {
      closeCliSession(id);
    }
  }
  while (cliSessions.size >= MAX_CLI_SESSIONS) {
    const oldestKey = cliSessions.keys().next().value;
    if (oldestKey === undefined) break;
    closeCliSession(oldestKey);
  }
}

/**
 * Probe binaries for each CLI provider — mirrors spawn/exec targets in this module.
 * Copilot is launched as `gh copilot` (also accept bare `copilot`).
 * Used only by local desktop scan; never accept user-supplied bin names.
 */
export const CLI_PROBE_BINARIES: Readonly<
  Record<CliProvider, readonly string[]>
> = {
  copilot: ["gh", "copilot"],
  gemini: ["gemini"],
  codex: ["codex"],
  claude: ["claude"],
  agy: ["agy"],
  qoder: ["qoder"],
  opencode: ["opencode"],
  grok: ["grok"],
  kimi: ["kimi"],
};

function getCliProviderLabel(provider: CliProvider): string {
  switch (provider) {
    case "claude":
      return "Claude CLI";
    case "codex":
      return "Codex CLI";
    case "copilot":
      return "Copilot CLI";
    case "agy":
      return "Antigravity CLI";
    case "qoder":
      return "Qoder CLI";
    case "gemini":
      return "Gemini CLI";
    case "opencode":
      return "OpenCode CLI";
    case "grok":
      return "Grok CLI";
    case "kimi":
      return "Kimi Code CLI";
  }
}

function supportsNativeSystemPrompt(provider: CliProvider): boolean {
  return provider === "claude";
}

function supportsModel(provider: CliProvider): boolean {
  // Codex accepts --model syntactically, but real desktop/subscription installs
  // can fail with plan-gating errors. Keep model routing out of Codex CLI.
  return provider !== "codex";
}

function supportsReasoningEffort(provider: CliProvider): boolean {
  return (
    provider === "claude" ||
    provider === "copilot" ||
    provider === "qoder" ||
    provider === "opencode" ||
    provider === "grok" ||
    // agy 支持 --effort low|medium|high|xhigh|max（agy 1.5.23 --help 实测；无 ultra，见 mapAgyEffort）
    provider === "agy"
  );
}

/**
 * agy 的 --effort 只接受 low|medium|high|xhigh|max。
 * nolo 侧的 "ultra" 没有对应档，落到最高档 max（而不是静默丢弃）。
 */
function mapAgyEffort(
  effort: NonNullable<CliExecuteOptions["reasoningEffort"]>,
): string {
  return effort === "ultra" ? "max" : effort;
}

/**
 * agy 的 `--effort` 参数装配（`executeAgy` 与 `executeAgyStreaming` 共用一处守卫，
 * 避免两条 --print 路径各写一份、日后分叉）。
 *
 * 双保险：模型名自带档位后缀时**不传** `--effort`，即便上游算出了一个值。
 * 这不是「软覆盖」而是 agy 的**硬报错**（agy 1.5.23 实测）：
 *   error: invalid model selection (--model "gemini-4-neon-medium" --effort "high"):
 *   --model gemini-4-neon-medium conflicts with --effort=high
 * 后缀已经固定了档位，再叠一个 --effort 只会让整次 run 直接失败。
 * 判据复用 defaultReasoningEffort.hasReasoningEffortSuffix（单一真值，不另造规则）。
 */
function pushAgyEffortArgs(
  args: string[],
  model: string | undefined,
  effort: CliExecuteOptions["reasoningEffort"],
): void {
  if (!effort) return;
  if (hasReasoningEffortSuffix(model)) return;
  args.push("--effort", mapAgyEffort(effort));
}

/**
 * agy 的 usage 字段名与 RawUsage 不同（`cache_read_tokens` 而非
 * `cache_read_input_tokens`，另带 `thinking_tokens`）。这里只映射计费需要的字段：
 * 全部缺失时返回 undefined，让调用方继续走 estimateMissingUsage 估算。
 */
function normalizeAgyUsage(
  raw: unknown,
): import("../token/types").RawUsage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const u = raw as Record<string, unknown>;
  const num = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isFinite(value) ? value : undefined;
  const input = num(u.input_tokens);
  const output = num(u.output_tokens);
  const total = num(u.total_tokens);
  const cacheRead = num(u.cache_read_tokens);
  if (
    input === undefined &&
    output === undefined &&
    total === undefined &&
    cacheRead === undefined
  ) {
    return undefined;
  }
  return {
    ...(input !== undefined ? { input_tokens: input } : {}),
    ...(output !== undefined ? { output_tokens: output } : {}),
    ...(total !== undefined ? { total_tokens: total } : {}),
    ...(cacheRead !== undefined ? { cache_read_input_tokens: cacheRead } : {}),
  } as import("../token/types").RawUsage;
}

/**
 * 解析 agy 的 json 输出（`--output-format json`）。
 *
 * 实测形状（2026-11-14, agy 1.5.9）：
 * {"conversation_id":"…","status":"SUCCESS","response":"收到\n","num_turns":1,"usage":{…}}
 * 逐行扫描并保留最后一个可解析对象，容忍 stdout 混入诊断行；解析不到就返回
 * undefined，调用方退回原文。
 */
function parseAgyJsonResult(
  raw: string,
): { response?: string; usage?: import("../token/types").RawUsage } | undefined {
  let last: { response?: string; usage?: import("../token/types").RawUsage } | undefined;
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue; // 诊断行或截断行
    }
    if (!parsed || typeof parsed !== "object") continue;
    const obj = parsed as Record<string, unknown>;
    const response = typeof obj.response === "string" ? obj.response : undefined;
    const usage = normalizeAgyUsage(obj.usage);
    // 只有带有效结果字段的行才更新候选：尾随的 JSON 诊断行（如
    // {"level":"info","message":"done"}）不得覆盖已解析到的结果。
    if (response === undefined && usage === undefined) continue;
    last = {
      ...(response !== undefined ? { response } : {}),
      ...(usage ? { usage } : {}),
    };
  }
  return last;
}

function shouldPassClaudeModel(options: CliExecuteOptions): boolean {
  return (options.env?.NOLO_CLAUDE_CLI_ALLOW_MODEL ?? process.env.NOLO_CLAUDE_CLI_ALLOW_MODEL) === "1";
}

// ── CLI 图片 materialize ─────────────────────────────────────────────────────

const DATA_URL_RE = /^data:image\/([\w.+-]+);base64,([A-Za-z0-9+/=]+)$/;

/** data URL extension (without prefix) → 完整扩展名 */
const MIME_EXT: Record<string, string> = {
  "png": ".png",
  "jpeg": ".jpg",
  "jpg": ".jpg",
  "gif": ".gif",
  "webp": ".webp",
  "svg+xml": ".svg",
  "bmp": ".bmp",
  "tiff": ".tiff",
  "avif": ".avif",
};

function inferExtFromMime(extPart: string): string {
  return MIME_EXT[extPart.toLowerCase().trim()] ?? ".bin";
}

const FILE_URL_RE = /^file:\/\/(.+)$/;

/**
 * 将单个 data URL 图片写入临时文件，返回绝对路径。
 * caller 负责在执行完后清理 tempDir。
 */
function writeDataUrlToTempImage(dataUrl: string, tempDir: string, index: number): string {
  const match = dataUrl.match(DATA_URL_RE);
  if (!match) {
    throw new Error(`Invalid data URL format for image #${index + 1}; expected data:image/<type>;base64,<data>`);
  }
  const [, mimeExt, b64] = match;
  const ext = inferExtFromMime(mimeExt);
  const filePath = join(tempDir, `image-${index + 1}${ext}`);
  writeFileSync(filePath, Buffer.from(b64, "base64"));
  return filePath;
}

/**
 * Materialize image input sources into on-disk paths where possible.
 *
 * - 本地 path / file URL → 解析为绝对路径，无需写临时文件
 * - data:image/...;base64,... → 写入 tempDir 内临时文件
 * - http(s) URL → 不做下载，保留 source 引用；materializedPath 为空
 *
 * 返回 `{ materialized, tempDir }`，caller 需在执行完成后 `rmSync(tempDir, { recursive: true, force: true })`。
 * 当没有任何 data URL 时 tempDir 不会被创建，返回 null。
 */
export function materializeCliImageInputs(
  imageInputs: CliImageInput[],
  cwd: string,
): { materialized: CliImageInput[]; tempDir: string | null } {
  let tempDir: string | null = null;
  const materialized = imageInputs.map((input, index) => {
    const src = input.source.trim();

    if (src.startsWith("http://") || src.startsWith("https://")) {
      return { ...input, materializedPath: undefined };
    }

    const fileUrlMatch = src.match(FILE_URL_RE);
    if (fileUrlMatch) {
      const localPath = fileUrlMatch[1];
      return {
        ...input,
        materializedPath: isAbsolute(localPath) ? localPath : resolve(cwd, localPath),
      };
    }

    if (src.startsWith("data:")) {
      if (!tempDir) {
        tempDir = mkdtempSync(join(tmpdir(), "nolo-cli-assets-"));
      }
      const filePath = writeDataUrlToTempImage(src, tempDir, index);
      return { ...input, materializedPath: filePath };
    }

    // 本地路径
    return {
      ...input,
      materializedPath: isAbsolute(src) ? src : resolve(cwd, src),
    };
  });

  return { materialized, tempDir };
}

/**
 * 根据 provider 构建图片降级 prompt 块。
 * Codex 使用原生 `-i` 标志，无需注入 prompt。
 * 其他 provider 使用此函数将图片路径列表注入到 prompt 前面。
 */
function buildImageReferencePromptBlock(
  provider: CliProvider,
  materialized: CliImageInput[],
): { promptSuffix: string; warning: string | null } {
  const label = getCliProviderLabel(provider);
  const localPaths = materialized
    .filter((img) => img.materializedPath)
    .map((img) => img.materializedPath!);
  const httpUrls = materialized
    .filter((img) => !img.materializedPath)
    .map((img) => img.source);

  const lines: string[] = [];
  if (localPaths.length > 0) {
    lines.push(
      `[User attached image(s) - local file references (accessible at these paths):]`,
      ...localPaths.map((p) => `  - ${p}`),
      `Please read and analyze these image files as part of the user's request.`,
    );
  }
  if (httpUrls.length > 0) {
    lines.push(
      `[User attached image(s) - remote URLs (content not available locally):]`,
      ...httpUrls.map((u) => `  - ${u}`),
      `These remote URLs could not be downloaded automatically. If you cannot access them, describe what you can infer from context.`,
    );
  }

  const warning =
    materialized.length > 0
      ? `${label} image input is passed as local file references; native image flags are not available in this wrapper.`
      : null;

  return {
    promptSuffix: lines.length > 0 ? lines.join("\n") + "\n\n" : "",
    warning,
  };
}

function collectCliCapabilityWarnings(
  provider: CliProvider,
  options: CliExecuteOptions
): string[] {
  const warnings: string[] = [];
  const label = getCliProviderLabel(provider);

  if (options.reasoningEffort !== undefined && !supportsReasoningEffort(provider)) {
    warnings.push(`${label} does not support reasoning_effort; ignored.`);
  }

  if (provider === "claude" && options.model !== undefined && !shouldPassClaudeModel(options)) {
    warnings.push(
      "Claude CLI model selection is disabled by default because current installs can reject --model; set NOLO_CLAUDE_CLI_ALLOW_MODEL=1 to pass it through."
    );
  } else if (options.model !== undefined && !supportsModel(provider)) {
    warnings.push(`${label} does not support model selection; ignored.`);
  }

  const unsupportedFields: Array<[string, unknown]> = [
    ["temperature", options.temperature],
    ["top_p", options.topP],
    ["frequency_penalty", options.frequencyPenalty],
    ["presence_penalty", options.presencePenalty],
    ["max_tokens", options.maxTokens],
    ["enableThinking", options.enableThinking ? true : undefined],
    ["thinkingBudget", options.thinkingBudget],
  ];

  for (const [field, value] of unsupportedFields) {
    if (value !== undefined) {
      warnings.push(`${label} does not support ${field}; ignored.`);
    }
  }

  return warnings;
}

function resolveCliExecution(
  provider: CliProvider,
  prompt: string,
  options: CliExecuteOptions
): { prompt: string; options: CliExecuteOptions; warnings: string[]; imageTempDir?: string } {
  const warnings = collectCliCapabilityWarnings(provider, options);

  // Handle image inputs
  const imageInputs = options.imageInputs ?? [];
  let resolvedPrompt = prompt;
  let resolvedOptions = options;
  let imageTempDir: string | undefined;

  if (imageInputs.length > 0) {
    const { materialized, tempDir } = materializeCliImageInputs(
      imageInputs,
      options.cwd ?? process.cwd(),
    );
    imageTempDir = tempDir ?? undefined;

    if (provider === "codex") {
      // Codex uses native -i flags; update options with materialized imageInputs
      resolvedOptions = {
        ...resolvedOptions,
        imageInputs: materialized,
      };
    } else {
      // Non-codex providers: inject image references into prompt
      const block = buildImageReferencePromptBlock(provider, materialized);
      if (block.promptSuffix) {
        resolvedPrompt = block.promptSuffix + resolvedPrompt;
      }
      if (block.warning) {
        warnings.push(block.warning);
      }
    }
  }

  if (supportsNativeSystemPrompt(provider) || !options.systemPrompt?.trim()) {
    return { prompt: resolvedPrompt, options: resolvedOptions, warnings, imageTempDir };
  }
  return {
    prompt: buildCliPrompt(options.systemPrompt, resolvedPrompt),
    options: {
      ...resolvedOptions,
      systemPrompt: undefined,
    },
    warnings,
    imageTempDir,
  };
}

// ── 各 provider 实现 ─────────────────────────────────────────────────────────

/**
 * Copilot CLI 执行器
 * 调用 gh copilot -- -p "..." --silent
 */
function executeCopilot(
  prompt: string,
  options: CliExecuteOptions
): Promise<CliExecuteResult> {
  const {
    model,
    reasoningEffort,
    timeout = 120_000,
    cwd = process.cwd(),
    yolo = true,
  } = options;

  return new Promise((resolve, reject) => {
    const args = [
      "copilot", "--",
      "-p", prompt,
      "--silent",
      "--disable-builtin-mcps",
      "--stream", "off",
      "--no-color",
    ];
    if (model) args.push("--model", model);
    if (reasoningEffort) args.push("--reasoning-effort", reasoningEffort);
    if (yolo) args.push("--yolo");

    runBufferedCli("Copilot", "gh", args, cwd,
      { ...buildCliProcessEnv(options.env), NO_COLOR: "1" }, timeout, options.signal, stdout => stdout
        .split("\n")
        .filter(line => !line.includes("A new release of gh is available") &&
          !line.includes("To upgrade, run:") && !line.includes("https://github.com/cli/cli/releases"))
        .join("\n").trim()).then(resolve, reject);
  });
}

function normalizeGeminiContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && typeof (part as any).text === "string") {
          return (part as any).text;
        }
        return "";
      })
      .join("");
  }
  if (content && typeof content === "object" && typeof (content as any).text === "string") {
    return (content as any).text;
  }
  return "";
}

function extractGeminiEventText(event: any): string {
  if (event?.type === "message" && event.role === "assistant") {
    return normalizeGeminiContent(event.content);
  }
  if (event?.type === "result" && typeof event.result === "string") {
    return event.result;
  }
  return "";
}

function parseGeminiStreamJson(stdout: string): string {
  const parts: string[] = [];

  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    try {
      const event = JSON.parse(trimmed);
      const text = extractGeminiEventText(event);
      if (text) parts.push(text);
    } catch {
      // ignore malformed lines
    }
  }

  return parts.join("");
}

// npm's Windows batch shim cannot be launched with execFile. Resolve only the
// adjacent installed package's declared bin; never interpret the shim as shell text.
export function resolveGeminiCommand(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform = process.platform,
): { command: string; args: string[] } {
  if (platform !== "win32") return { command: "gemini", args: [] };
  const path = Object.entries(env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "";
  for (const directory of path.split(";")) {
    if (!directory || !isAbsolute(directory)) continue;
    if (existsSync(join(directory, "gemini.exe"))) {
      return { command: join(directory, "gemini.exe"), args: [] };
    }
    if (!existsSync(join(directory, "gemini.cmd"))) continue;
    try {
      const root = realpathSync(join(directory, "node_modules", "@google", "gemini-cli"));
      const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
      const bin = typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.gemini;
      if (manifest.name !== "@google/gemini-cli" || typeof bin !== "string" || !bin) {
        throw new Error("missing package bin");
      }
      const entry = realpathSync(resolve(root, bin));
      const withinPackage = relative(root, entry);
      if (withinPackage.startsWith("..") || isAbsolute(withinPackage) || !/\.[cm]?js$/i.test(entry)) {
        throw new Error("package bin is not a contained JavaScript entry");
      }
      const node = join(directory, "node.exe");
      return { command: existsSync(node) ? node : "node", args: [entry] };
    } catch (error) {
      throw new Error(`Gemini npm entry could not be resolved: ${String(error)}`);
    }
  }
  return { command: "gemini", args: [] };
}

function executeGemini(
  prompt: string,
  options: CliExecuteOptions
): Promise<CliExecuteResult> {
  const {
    model = "gemini-3.8-flash",
    timeout = 120_000,
    cwd = process.cwd(),
    yolo = true,
  } = options;

  return new Promise((resolve, reject) => {
    const args = [
      "-p", prompt,
      "--output-format", "stream-json",
      "-m", model,
    ];
    if (yolo) args.push("--yolo");
    args.push("-e", "none");

    const env = { ...buildCliProcessEnv(options.env), NO_COLOR: "1", NODE_OPTIONS: "--no-deprecation" };
    const launcher = resolveGeminiCommand(env);
    runBufferedCli("Gemini", launcher.command, [...launcher.args, ...args], cwd, env, timeout,
      options.signal, parseGeminiStreamJson).then(resolve, reject);
  });
}

function executeCodex(
  prompt: string,
  options: CliExecuteOptions
): Promise<CliExecuteResult> {
  const {
    cwd = process.cwd(),
    yolo = true,
  } = options;
  // timeout handling removed at this layer to prevent premature kill on long local codex reviews
  // (e.g. via `nolo agent run local-codex --local`)

  // Collect materialized image paths from imageInputs
  const imagePaths = (options.imageInputs ?? [])
    .map((img) => img.materializedPath)
    .filter((p): p is string => Boolean(p));

  return new Promise((resolve, reject) => {
    const tempDir = mkdtempSync(join(tmpdir(), "codex-exec-"));
    const outputFile = join(tempDir, "last-message.txt");
    const executable = resolveLaunchableCodexCommand(options.env);
    const args = [
      "exec",
      "--skip-git-repo-check",
      "--ephemeral",
      "--color",
      "never",
      "--output-last-message",
      outputFile,
      "--cd",
      cwd,
    ];
    if (yolo) {
      args.push("--sandbox");
      args.push("danger-full-access");
    }
    // Add image flags for Codex CLI native image support
    for (const imgPath of imagePaths) {
      args.push("-i", imgPath);
    }
    const start = Date.now();
    const proc = spawnCliProcess(executable, [...args, prompt], {
      cwd,
      env: buildCliProcessEnv(options.env),
      stdio: ["ignore", "pipe", "pipe"],
      signal: options.signal,
    }, reject);
    const stdout = createUtf8Collector();
    const stderr = createUtf8Collector();

    // Timeout killing removed for codex to support long reviews via nolo local-codex.
    // Runs until completion or external kill.

    proc.stdout.on("data", (data: Buffer) => {
      stdout.write(data);
    });

    proc.stderr.on("data", (data: Buffer) => {
      stderr.write(data);
    });

    onCliClose(proc, resolve, reject, (resolve, reject, code) => {
      const stdoutText = stdout.end();
      const stderrText = stderr.end();
      if (code !== 0 && code !== null) {
        rmSync(tempDir, { recursive: true, force: true });
        const quota = detectCliProviderQuotaLimit("codex", stdoutText, stderrText, code);
        if (quota.limited) {
          reject(new CliProviderQuotaError("codex", quota.message || "Codex reported quota/limit"));
          return;
        }
        reject(new Error(`Codex CLI exited with code ${code}\nstderr: ${stderrText}`));
        return;
      }

      let text = stdoutText.trim();
      try {
        const lastMessage = readFileSync(outputFile, "utf8").trim();
        if (lastMessage) text = lastMessage;
      } catch {
        // Fall back to raw stdout when the output file is missing.
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }

      resolve({
        text,
        raw: stdoutText,
        elapsed: Date.now() - start,
      });
    });

    proc.on("error", (err) => {
      rmSync(tempDir, { recursive: true, force: true });
      reject(proc.pid ? stoppingCliError(err, proc) : err);
    });
  });
}

function executeClaude(
  prompt: string,
  options: CliExecuteOptions
): Promise<CliExecuteResult> {
  const {
    model,
    systemPrompt,
    reasoningEffort,
    timeout = 120_000,
    cwd = process.cwd(),
    yolo = true,
  } = options;

  return new Promise((resolve, reject) => {
    const args = ["--add-dir", cwd, "-p", prompt];
    if (model && shouldPassClaudeModel(options)) {
      args.push("--model");
      args.push(model);
    }
    if (systemPrompt?.trim()) {
      args.push("--system-prompt");
      args.push(systemPrompt.trim());
    }
    if (reasoningEffort) {
      args.push("--effort");
      args.push(reasoningEffort);
    }
    if (yolo) {
      args.push("--permission-mode");
      args.push("bypassPermissions");
    }

    const start = Date.now();
    const proc = spawnCliProcess("claude", args, {
      cwd,
      env: buildCliProcessEnv(options.env),
      stdio: ["ignore", "pipe", "pipe"],
      signal: options.signal,
    }, reject);
    const stdout = createUtf8Collector();
    const stderr = createUtf8Collector();
    let timer: ReturnType<typeof setTimeout> | undefined;

    if (timeout > 0) {
      timer = setTimeout(() => {
        reject(stoppingCliError(new Error(`Claude CLI timed out after ${timeout}ms`), proc));
      }, timeout);
    }

    proc.stdout.on("data", (data: Buffer) => {
      stdout.write(data);
    });

    proc.stderr.on("data", (data: Buffer) => {
      stderr.write(data);
    });

    onCliClose(proc, resolve, reject, (resolve, reject, code) => {
      if (timer) clearTimeout(timer);
      const stdoutText = stdout.end();
      const stderrText = stderr.end();
      if (code !== 0 && code !== null) {
        const quota = detectCliProviderQuotaLimit("claude", stdoutText, stderrText, code);
        if (quota.limited) {
          reject(new CliProviderQuotaError("claude", quota.message || "Claude reported quota/limit"));
          return;
        }
        reject(new Error(`Claude CLI exited with code ${code}\nstderr: ${stderrText}`));
        return;
      }

      resolve({
        text: stdoutText.trim(),
        raw: stdoutText,
        elapsed: Date.now() - start,
      });
    });

    proc.on("error", (err) => {
      if (timer) clearTimeout(timer);
      reject(proc.pid ? stoppingCliError(err, proc) : err);
    });
  });
}

function formatCliTimeout(timeoutMs: number) {
  return `${Math.max(1, Math.ceil(timeoutMs / 1000))}s`;
}

function tailText(value: string, maxChars = 1200): string {
  if (value.length <= maxChars) return value;
  return value.slice(value.length - maxChars);
}

function createUtf8Collector() {
  const decoder = new StringDecoder("utf8");
  let text = "";
  let ended = false;
  const finish = () => {
    if (ended) return "";
    ended = true;
    const chunk = decoder.end();
    if (chunk) text += chunk;
    return chunk;
  };
  return {
    write(data: Buffer): string {
      if (ended) return "";
      const chunk = decoder.write(data);
      text += chunk;
      return chunk;
    },
    finish,
    end(): string {
      finish();
      return text;
    },
    get text() {
      return text;
    },
  };
}

/** SIGKILL grace after SIGTERM before the CLI process group is force-killed. */
const CLI_ABORT_SIGKILL_GRACE_MS = 5_000;

function terminateCliProcessGroup(
  proc: ReturnType<typeof spawn>,
  signal: NodeJS.Signals,
  onWindowsTreeStopped: () => void,
) {
  const pid = typeof proc.pid === "number" ? proc.pid : 0;
  if (pid > 0 && process.platform !== "win32") {
    try {
      process.kill(-pid, signal);
      return;
    } catch {
      // Fall back to the child process if the group is unavailable.
    }
  }
  if (pid > 0 && process.platform === "win32") {
    // Windows has no process-group signals: best-effort tree kill via taskkill
    // (a CLI may have spawned its own descendants that proc.kill cannot reach).
    try {
      const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      killer.on("error", () => {});
      killer.once("close", code => { if (code === 0) onWindowsTreeStopped(); });
      return;
    } catch {
      // Best effort only.
    }
  }
  try {
    proc.kill(signal);
  } catch {
    // Best effort cleanup only.
  }
}

/**
 * Kill the CLI process group politely now, then force-kill after a grace
 * window if any member is still alive. Descendants of the CLI are part of the
 * group only when the child was spawned with its own process group (detached),
 * which `spawnCliProcess` guarantees for abort-aware spawns.
 */
const executionStopped = Symbol.for("nolo.cli.executionStopped");

export function attachExecutionStoppedPromise<T extends object>(error: T, stoppedPromise: Promise<void>): T {
  Object.defineProperty(error, executionStopped, { value: stoppedPromise, configurable: true, enumerable: true });
  return error;
}

export function getExecutionStoppedPromise(error: unknown): Promise<void> | undefined {
  const seen = new Set<object>();
  const visit = (value: unknown): Promise<void> | undefined => {
    if (typeof value !== "object" || value === null || seen.has(value)) return;
    seen.add(value);
    const entry = value as { [executionStopped]?: Promise<void>; cause?: unknown };
    if (entry[executionStopped]) return entry[executionStopped];
    const pending = [visit(entry.cause), ...(value instanceof AggregateError ? value.errors.map(visit) : [])]
      .filter((promise): promise is Promise<void> => promise !== undefined);
    return pending.length ? Promise.all(pending).then(() => {}) : undefined;
  };
  return visit(error);
}

// Windows child close is not proof of tree shutdown. Leased Connector CLI
// execution is disabled until it can be contained in a Windows Job Object.
const unconfirmedWindowsClose = new Promise<void>(() => {});
const stoppingProcesses = new WeakMap<ReturnType<typeof spawn>, Promise<void>>();
export function terminateCliProcessGroupEscalating(proc: ReturnType<typeof spawn>): Promise<void> {
  const existing = stoppingProcesses.get(proc);
  if (existing) return existing;
  const { promise, resolve } = Promise.withResolvers<void>();
  stoppingProcesses.set(proc, promise);
  const pid = proc.pid;
  if (!pid) {
    terminateCliProcessGroup(proc, "SIGTERM", () => {});
    resolve();
    return promise;
  } // No child was spawned.
  const startedAt = performance.now();
  let escalated = false;
  let windowsTreeStopped = false;
  const markWindowsTreeStopped = () => { windowsTreeStopped = true; };
  let timer: ReturnType<typeof setInterval>;
  const inspect = () => {
    let groupEmpty = windowsTreeStopped;
    if (process.platform !== "win32") {
      try { process.kill(-pid, 0); }
      catch (error) { groupEmpty = (error as NodeJS.ErrnoException).code === "ESRCH"; }
    }
    if (groupEmpty && (proc.exitCode != null || proc.signalCode != null)) {
      clearInterval(timer);
      resolve();
      return;
    }
    const elapsed = performance.now() - startedAt;
    if (!escalated && elapsed >= CLI_ABORT_SIGKILL_GRACE_MS) {
      escalated = true;
      terminateCliProcessGroup(proc, "SIGKILL", markWindowsTreeStopped);
    }
    // A deadline bounds observation, not ownership: never confirm a stop we couldn't establish.
    if (elapsed >= CLI_ABORT_SIGKILL_GRACE_MS + 10_000) {
      clearInterval(timer);
      console.warn("[cliExecutor] Could not confirm CLI process group shutdown", { pid });
    }
  };
  terminateCliProcessGroup(proc, "SIGTERM", markWindowsTreeStopped);
  timer = setInterval(inspect, 25);
  (timer as { unref?: () => void }).unref?.();
  inspect();
  return promise;
}

function onCliClose<T extends object>(proc: ReturnType<typeof spawn>, resolve: (value: T) => void,
  reject: (error: unknown) => void, settle: (
    resolve: (value: T) => void, reject: (error: unknown) => void, code: number | null, signal: NodeJS.Signals | null,
  ) => void) {
  proc.on("close", (code, signal) => {
    // A closed child can leave descendants that deliberately detached stdio.
    // Probe before reporting either success or failure; only ESRCH proves emptiness.
    let stopped = stoppingProcesses.get(proc);
    if (!stopped && proc.pid && process.platform === "win32") {
      stopped = unconfirmedWindowsClose; // Never probe or kill by a PID whose owner has exited.
    } else if (!stopped && proc.pid) {
      try { process.kill(-proc.pid, 0); stopped = terminateCliProcessGroupEscalating(proc); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") stopped = terminateCliProcessGroupEscalating(proc);
      }
    }
    const annotate = <V extends object>(value: V): V => stopped ? attachExecutionStoppedPromise(value, stopped) : value;
    settle(value => resolve(annotate(value)), error => reject(stopped ? annotate(error instanceof Error ? error : new Error(String(error))) : error), code, signal);
  });
}

function stoppingCliError(error: unknown, proc: ReturnType<typeof spawn>) {
  return attachExecutionStoppedPromise(error instanceof Error ? error : new Error(String(error)),
    terminateCliProcessGroupEscalating(proc));
}

function createCliAbortError(message = "CLI execution aborted"): DOMException {
  return new DOMException(message, "AbortError");
}

/** Kill the CLI child when the caller aborts (user stop / client disconnect). */
function attachCliAbortSignal(
  proc: ReturnType<typeof spawn>,
  signal: AbortSignal | undefined,
  onAbort: (error: DOMException) => void,
): () => void {
  if (!signal) return () => {};
  const handleAbort = () => onAbort(stoppingCliError(createCliAbortError(), proc) as DOMException);
  if (signal.aborted) {
    handleAbort();
    return () => {};
  }
  signal.addEventListener("abort", handleAbort, { once: true });
  return () => signal.removeEventListener("abort", handleAbort);
}

type CliSpawnOptions = {
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdio?: Array<"ignore" | "pipe" | "inherit" | number | null>;
  detached?: boolean;
  signal?: AbortSignal;
};

/**
 * Unified abort-aware spawn for CLI providers.
 *
 * POSIX children have their own group so both timeout and abort can stop
 * descendants. Early rejection carries the separate shutdown confirmation.
 *
 * Overloads preserve the stdio-specialized child type for the shared
 * `["ignore", "pipe", "pipe"]` shape so call sites keep non-null stdout/stderr.
 */
function spawnCliProcess(
  executable: string,
  args: string[],
  options: CliSpawnOptions & { stdio: ["ignore", "pipe", "pipe"] },
  onAbort?: (error: DOMException) => void,
): ChildProcessByStdio<null, Readable, Readable>;
function spawnCliProcess(
  executable: string,
  args: string[],
  options: CliSpawnOptions,
  onAbort?: (error: DOMException) => void,
): ReturnType<typeof spawn>;
function spawnCliProcess(
  executable: string,
  args: string[],
  options: CliSpawnOptions,
  onAbort?: (error: DOMException) => void,
): ReturnType<typeof spawn> {
  const { signal, ...spawnOptions } = options;
  const proc = spawn(executable, args, {
    ...spawnOptions,
    detached: process.platform !== "win32",
  } as Parameters<typeof spawn>[2]);
  if (signal) {
    const detachAbort = attachCliAbortSignal(proc, signal, onAbort ?? (() => {}));
    proc.once("exit", detachAbort);
  }
  return proc;
}

function runBufferedCli(label: string, executable: string, args: string[], cwd: string,
  env: NodeJS.ProcessEnv, timeout: number, signal: AbortSignal | undefined,
  parseText: (raw: string) => string): Promise<CliExecuteResult> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const stdout = createUtf8Collector();
    const stderr = createUtf8Collector();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const fail = (error: Error) => { if (timer) clearTimeout(timer); reject(error); };
    const proc = spawnCliProcess(executable, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], signal }, fail);
    if (timeout > 0 && !signal?.aborted) timer = setTimeout(() =>
      fail(stoppingCliError(new Error(`${label} CLI timed out after ${timeout}ms`), proc)), timeout);
    proc.stdout.on("data", chunk => stdout.write(chunk));
    proc.stderr.on("data", chunk => stderr.write(chunk));
    proc.on("error", error => fail(proc.pid ? stoppingCliError(error, proc) : error));
    onCliClose(proc, resolve, reject, (resolve, reject, code, exitSignal) => {
      if (timer) clearTimeout(timer);
      if (code !== 0 || exitSignal) {
        reject(new Error(`${label} CLI failed: ${exitSignal ?? code}\nstderr: ${stderr.end()}`));
        return;
      }
      const raw = stdout.end();
      resolve({ text: parseText(raw), raw, elapsed: Date.now() - start });
    });
  });
}

function buildAgyTimeoutError(timeout: number, stdout: string, stderr: string) {
  const parts = [
    `Antigravity CLI timed out after ${timeout}ms.`,
    "agy print mode is agentic and can keep waiting for the conversation to become fully idle; prefer shorter scoped prompts or split the task into multiple turns.",
  ];
  const stdoutTail = tailText(stdout).trim();
  const stderrTail = tailText(stderr).trim();
  if (stdoutTail) parts.push(`stdout tail:\n${stdoutTail}`);
  if (stderrTail) parts.push(`stderr tail:\n${stderrTail}`);
  return new Error(parts.join("\n"));
}

function executeAgy(
  prompt: string,
  options: CliExecuteOptions
): Promise<CliExecuteResult> {
  const {
    timeout = DEFAULT_AGY_TIMEOUT_MS,
    cwd = process.cwd(),
    yolo = true,
    reasoningEffort,
  } = options;

  // 本机 agy 只能有一个稳定委托会话：常驻 ACP 会话活跃时这里快速失败，
  // 并登记活跃 --print 计数以阻止反向并发启动 ACP。
  const releasePrintSlot = acquireAgyPrintSlot("agy --print");

  let promise: Promise<CliExecuteResult>;
  try {
    promise = new Promise((resolve, reject) => {
    const args = [
      "--add-dir",
      cwd,
      "--print=" + prompt,
      "--output-format",
      "json",
      "--print-timeout",
      formatCliTimeout(timeout),
    ];
    if (options.model) args.push("--model", options.model);
    pushAgyEffortArgs(args, options.model, reasoningEffort);
    if (yolo) {
      args.push("--dangerously-skip-permissions");
    }

    const start = Date.now();
    const proc = spawnCliProcess("agy", args, {
      cwd,
      env: buildCliProcessEnv(options.env),
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
      signal: options.signal,
    }, reject);
    const stdout = createUtf8Collector();
    const stderr = createUtf8Collector();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;

    const clearTimers = () => {
      if (timer) clearTimeout(timer);
    };

    if (timeout > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(stoppingCliError(buildAgyTimeoutError(timeout, stdout.end(), stderr.end()), proc));
      }, timeout + 1_000);
    }

    proc.stdout.on("data", (data: Buffer) => {
      stdout.write(data);
    });

    proc.stderr.on("data", (data: Buffer) => {
      stderr.write(data);
    });

    onCliClose(proc, resolve, reject, (resolve, reject, code) => {
      if (settled) {
        clearTimers();
        return;
      }
      settled = true;
      clearTimers();
      const stdoutText = stdout.end();
      const stderrText = stderr.end();
      if (code !== 0 && code !== null) {
        console.error("[cliExecutor] agy process exited with non-zero code:", code, "stderr:", stderrText);
        const quota = detectCliProviderQuotaLimit("agy", stdoutText, stderrText, code);
        if (quota.limited) {
          reject(new CliProviderQuotaError("agy", quota.message || "Agy reported quota/limit"));
          return;
        }
        reject(new Error(`Antigravity CLI exited with code ${code}\nstderr: ${stderrText}`));
        return;
      }

      // json 模式下 agy 输出形如
      // {"conversation_id":"…","status":"SUCCESS","response":"…","usage":{…}}。
      // 解析失败时退回原文，保持与旧 text 模式一致的行为。
      const parsed = parseAgyJsonResult(stdoutText);
      resolve({
        text: (parsed?.response ?? stdoutText).trim(),
        raw: stdoutText,
        elapsed: Date.now() - start,
        ...(parsed?.usage ? { usage: parsed.usage } : {}),
      });
    });

    proc.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimers();
      console.error("[cliExecutor] agy process error event:", err);
      reject(proc.pid ? stoppingCliError(err, proc) : err);
    });
    });
  } catch (err) {
    releasePrintSlot();
    throw err;
  }
  return promise.finally(releasePrintSlot);
}

function executeAgyStreaming(
  prompt: string,
  options: CliExecuteOptions & { onChunk: (chunk: string) => void },
): Promise<CliExecuteResult> {
  const {
    cwd = process.cwd(),
    timeout = DEFAULT_AGY_TIMEOUT_MS,
    yolo = true,
    model,
    reasoningEffort,
    onChunk,
  } = options;

  // 与 executeAgy 同一扇门：常驻 ACP 会话活跃时一次性 --print 必须快速失败，
  // 并登记活跃 --print 计数以阻止反向并发启动 ACP。
  const releasePrintSlot = acquireAgyPrintSlot("agy --print");

  let promise: Promise<CliExecuteResult>;
  try {
    promise = new Promise((resolve, reject) => {
    const args = [
      "--add-dir", cwd,
      "--print=" + prompt,
      "--output-format", "stream-json",
      "--print-timeout", formatCliTimeout(timeout),
    ];
    if (model) args.push("--model", model);
    pushAgyEffortArgs(args, model, reasoningEffort);
    if (yolo) args.push("--dangerously-skip-permissions");

    const start = Date.now();
    const proc = spawnCliProcess("agy", args, {
      cwd,
      env: buildCliProcessEnv(options.env),
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
      signal: options.signal,
    });
    const stdout = createUtf8Collector();
    const stderr = createUtf8Collector();
    let pending = "";
    let answer = "";
    /** agy 在 step_update（DONE）与 result 事件里都带 usage；取最新一次非空值。 */
    let agyUsage: import("../token/types").RawUsage | undefined;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // attachCliAbortSignal may synchronously report an already-aborted signal.
    let detachAbort = () => {};
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      detachAbort();
      callback();
    };
    const fail = (error: unknown) => {
      if (settled) return;
      finish(() => reject(stoppingCliError(error, proc)));
    };
    detachAbort = attachCliAbortSignal(proc, options.signal, (error) => {
      finish(() => reject(error));
    });

    if (!settled && timeout > 0) {
      timer = setTimeout(() => {
        fail(buildAgyTimeoutError(timeout, stdout.end(), stderr.end()));
      }, timeout + 1_000);
    }

    const consumeLine = (line: string) => {
      if (settled || !line.trim()) return;
      let event: any;
      try {
        event = JSON.parse(line);
      } catch {
        // Ignore diagnostics and incomplete/non-JSON protocol lines, not callback errors.
        return;
      }
      // usage 出现在两种事件里：step_update(agent_response, DONE) 与 result。
      // 之前这里只挑 text_delta，usage 被整体丢弃，导致 agy 通道的账全靠字符估算。
      const usageSource =
        event?.event === "result" ? event.result?.usage
        : event?.event === "step_update" ? event.step_update?.usage
        : undefined;
      const normalizedUsage = normalizeAgyUsage(usageSource);
      if (normalizedUsage) agyUsage = normalizedUsage;
      if (event?.event !== "step_update" ||
          event.step_update?.step_type !== "agent_response" ||
          typeof event.step_update.text_delta !== "string") return;
      const delta = event.step_update.text_delta;
      if (!delta) return;
      answer += delta;
      try {
        onChunk(delta);
      } catch (error) {
        fail(error);
      }
    };
    proc.stdout.on("data", (data: Buffer) => {
      if (settled) return;
      pending += stdout.write(data);
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) consumeLine(line);
    });
    proc.stderr.on("data", (data: Buffer) => {
      if (!settled) stderr.write(data);
    });
    onCliClose(proc, resolve, reject, (resolve, reject, code, signal) => {
      if (settled) return;
      pending += stdout.finish();
      consumeLine(pending);
      if (settled) return;
      const raw = stdout.end();
      const stderrText = stderr.end();
      if (code !== 0 || signal) {
        const quota = detectCliProviderQuotaLimit("agy", raw, stderrText, code);
        finish(() => reject(quota.limited
          ? new CliProviderQuotaError("agy", quota.message || "Agy reported quota/limit")
          : new Error(`Antigravity CLI exited with ${signal ? `signal ${signal}` : `code ${code}`}\nstderr: ${stderrText}`)));
        return;
      }
      finish(() => resolve({
        text: answer.trim(),
        raw,
        elapsed: Date.now() - start,
        ...(agyUsage ? { usage: agyUsage } : {}),
      }));
    });
    proc.on("error", (error) => fail(error));
    });
  } catch (err) {
    releasePrintSlot();
    throw err;
  }
  return promise.finally(releasePrintSlot);
}

function executeQoder(
  prompt: string,
  options: CliExecuteOptions
): Promise<CliExecuteResult> {
  const {
    model,
    reasoningEffort,
    timeout = 120_000,
    cwd = process.cwd(),
    yolo = true,
  } = options;

  return new Promise((resolve, reject) => {
    const args = ["-p", prompt, "--cwd", cwd];
    if (model) {
      args.push("--model");
      args.push(model);
    }
    if (reasoningEffort) {
      args.push("--reasoning-effort");
      args.push(reasoningEffort);
    }
    if (yolo) {
      args.push("--dangerously-skip-permissions");
    }

    const start = Date.now();
    const proc = spawnCliProcess("qoder", args, {
      cwd,
      env: buildCliProcessEnv(options.env),
      stdio: ["ignore", "pipe", "pipe"],
      signal: options.signal,
    }, reject);
    const stdout = createUtf8Collector();
    const stderr = createUtf8Collector();
    let timer: ReturnType<typeof setTimeout> | undefined;

    if (timeout > 0) {
      timer = setTimeout(() => {
        const partial = stdout.end() + "\n" + stderr.end();
        const q = detectCliProviderQuotaLimit("qoder", "", partial, null);  // partial is stderr biased in practice
        if (q.limited) {
          reject(stoppingCliError(new CliProviderQuotaError("qoder", q.message || "Qoder quota signal seen before timeout"), proc));
          return;
        }
        reject(stoppingCliError(new Error(`Qoder CLI timed out after ${timeout}ms`), proc));
      }, timeout);
    }

    proc.stdout.on("data", (data: Buffer) => {
      stdout.write(data);
    });

    proc.stderr.on("data", (data: Buffer) => {
      stderr.write(data);
      const currentStderr = stderr.text;
      if (detectCliProviderQuotaLimit("qoder", "", currentStderr, null).limited) {
        if (timer) clearTimeout(timer);
        reject(stoppingCliError(new CliProviderQuotaError("qoder", "quota signal detected incrementally in stderr"), proc));
        return;
      }
    });

    onCliClose(proc, resolve, reject, (resolve, reject, code) => {
      if (timer) clearTimeout(timer);
      const stdoutText = stdout.end();
      const stderrText = stderr.end();
      const quota = detectCliProviderQuotaLimit("qoder", stdoutText, stderrText, code);
      const hasRealErrorSignal = code !== 0 || /error|fail|quota|limit|429|rate limit|exceeded/i.test(stderrText);
      if (quota.limited && hasRealErrorSignal) {
        reject(new CliProviderQuotaError("qoder", quota.message || "Qoder reported quota/limit"));
        return;
      }
      if (code !== 0 && code !== null) {
        console.error("[cliExecutor] qoder process exited with non-zero code:", code, "stderr:", stderrText);
        reject(new Error(`Qoder CLI exited with code ${code}\nstderr: ${stderrText}`));
        return;
      }

      resolve({
        text: stdoutText.trim(),
        raw: stdoutText,
        elapsed: Date.now() - start,
      });
    });

    proc.on("error", (err) => {
      if (timer) clearTimeout(timer);
      console.error("[cliExecutor] qoder process error event:", err);
      reject(proc.pid ? stoppingCliError(err, proc) : err);
    });
  });
}

type OpenCodeJsonEvent = {
  type?: string;
  part?: {
    type?: string;
    text?: string;
  };
};

function parseOpenCodeJsonlEvents(stdout: string): string {
  const parts: string[] = [];
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const event = JSON.parse(trimmed) as OpenCodeJsonEvent;
      if (event.type === "text" && event.part?.type === "text" && typeof event.part.text === "string") {
        parts.push(event.part.text);
      }
    } catch {
      // ignore malformed lines
    }
  }
  return parts.join("");
}

function executeOpenCode(
  prompt: string,
  options: CliExecuteOptions
): Promise<CliExecuteResult> {
  const {
    model,
    reasoningEffort,
    timeout = DEFAULT_OPENCODE_TIMEOUT_MS,
    cwd = process.cwd(),
    yolo = true,
  } = options;

  return new Promise((resolve, reject) => {
    const args = [
      "run",
      "--format",
      "json",
      "--dir",
      cwd,
      "--print-logs",   // surface stream errors / quota / limit messages to stderr for fast detection
    ];
    if (model) {
      args.push("--model");
      args.push(model);
    }
    if (reasoningEffort) {
      args.push("--variant");
      args.push(reasoningEffort);
    }
    if (yolo) {
      args.push("--dangerously-skip-permissions");
    }
    args.push(prompt);

    const start = Date.now();
    const proc = spawnCliProcess("opencode", args, {
      cwd,
      env: buildCliProcessEnv(options.env),
      stdio: ["ignore", "pipe", "pipe"],
      signal: options.signal,
    }, reject);
    const stdout = createUtf8Collector();
    const stderr = createUtf8Collector();
    let timer: ReturnType<typeof setTimeout> | undefined;

    if (timeout > 0) {
      timer = setTimeout(() => {
        // For timeout we can safely finalize
        const stdoutPartial = stdout.end();
        const stderrPartial = stderr.end();
        const q = detectCliProviderQuotaLimit("opencode", stdoutPartial, stderrPartial, null);
        if (q.limited) {
          reject(stoppingCliError(new CliProviderQuotaError("opencode", q.message || "OpenCode quota signal seen before timeout"), proc));
          return;
        }
        reject(stoppingCliError(new Error(`OpenCode CLI timed out after ${timeout}ms`), proc));
      }, timeout);
    }

    proc.stdout.on("data", (data: Buffer) => {
      stdout.write(data);
    });

    proc.stderr.on("data", (data: Buffer) => {
      stderr.write(data);
      // Incremental detection on stderr for fast quota signals (as recommended)
      // Use .text (live, non-finalizing) not .end()
      const currentStderr = stderr.text;
      if (detectCliProviderQuotaLimit("opencode", "", currentStderr, null).limited) {
        if (timer) clearTimeout(timer);
        reject(stoppingCliError(new CliProviderQuotaError("opencode", "quota signal detected incrementally in stderr"), proc));
        return;
      }
    });

    onCliClose(proc, resolve, reject, (resolve, reject, code) => {
      if (timer) clearTimeout(timer);
      const stdoutText = stdout.end();
      const stderrText = stderr.end();

      // Quota: stderr (or error-shaped) always. stdout only checked on real error exit to avoid FP from LLM text mentioning "limit".
      const quota = detectCliProviderQuotaLimit("opencode", stdoutText, stderrText, code);
      const hasRealErrorSignal = code !== 0 || /error|fail|quota|limit|429|rate limit|exceeded/i.test(stderrText);
      if (quota.limited && hasRealErrorSignal) {
        reject(new CliProviderQuotaError("opencode", quota.message || "OpenCode reported quota/limit"));
        return;
      }

      if (code !== 0 && code !== null) {
        console.error("[cliExecutor] opencode process exited with non-zero code:", code, "stderr:", stderrText);
        reject(new Error(`OpenCode CLI exited with code ${code}\nstderr: ${stderrText}`));
        return;
      }

      resolve({
        text: parseOpenCodeJsonlEvents(stdoutText).trim(),
        raw: stdoutText,
        elapsed: Date.now() - start,
      });
    });

    proc.on("error", (err) => {
      if (timer) clearTimeout(timer);
      console.error("[cliExecutor] opencode process error event:", err);
      reject(proc.pid ? stoppingCliError(err, proc) : err);
    });
  });
}

type GrokJsonOutput = {
  type?: string;
  text?: string;
  message?: string;
};

function parseGrokJsonOutput(stdout: string): string {
  const trimmed = stdout.trim();
  if (!trimmed) return "";
  const parsed = JSON.parse(trimmed) as GrokJsonOutput;
  if (parsed.type === "error") {
    throw new Error(typeof parsed.message === "string" ? parsed.message : "Grok CLI failed");
  }
  return typeof parsed.text === "string" ? parsed.text : "";
}

function buildGrokProcessEnv(extraEnv?: Record<string, string | undefined>) {
  return buildCliProcessEnv({
    GROK_TELEMETRY_TRACE_UPLOAD: "0",
    GROK_TELEMETRY_ENABLED: "0",
    GROK_FEEDBACK_ENABLED: "0",
    GROK_TELEMETRY_MIXPANEL_ENABLED: "0",
    ...extraEnv,
  });
}

function executeGrok(
  prompt: string,
  options: CliExecuteOptions
): Promise<CliExecuteResult> {
  const {
    model,
    reasoningEffort,
    timeout = DEFAULT_GROK_TIMEOUT_MS,
    cwd = process.cwd(),
    yolo = true,
  } = options;

  return new Promise((resolve, reject) => {
    const args = ["-p", prompt, "--cwd", cwd, "--output-format", "json"];
    if (model) {
      args.push("-m", model);
    }
    if (reasoningEffort) {
      args.push("--effort", reasoningEffort);
    }
    if (yolo) {
      args.push("--yolo");
    }

    const start = Date.now();
    const proc = spawnCliProcess("grok", args, {
      cwd,
      env: buildGrokProcessEnv(options.env),
      stdio: ["ignore", "pipe", "pipe"],
      signal: options.signal,
    }, reject);
    const stdout = createUtf8Collector();
    const stderr = createUtf8Collector();
    let timer: ReturnType<typeof setTimeout> | undefined;

    if (timeout > 0) {
      timer = setTimeout(() => {
        const partial = stdout.end() + "\n" + stderr.end();
        const q = detectCliProviderQuotaLimit("grok", "", partial, null);
        if (q.limited) {
          reject(stoppingCliError(new CliProviderQuotaError("grok", q.message || "Grok quota signal seen before timeout"), proc));
          return;
        }
        reject(stoppingCliError(new Error(`Grok CLI timed out after ${timeout}ms`), proc));
      }, timeout);
    }

    proc.stdout.on("data", (data: Buffer) => {
      stdout.write(data);
    });

    proc.stderr.on("data", (data: Buffer) => {
      stderr.write(data);
      const currentStderr = stderr.text;
      if (detectCliProviderQuotaLimit("grok", "", currentStderr, null).limited) {
        if (timer) clearTimeout(timer);
        reject(stoppingCliError(new CliProviderQuotaError("grok", "quota signal detected incrementally in stderr"), proc));
        return;
      }
    });

    onCliClose(proc, resolve, reject, (resolve, reject, code) => {
      if (timer) clearTimeout(timer);
      const stdoutText = stdout.end();
      const stderrText = stderr.end();
      const quota = detectCliProviderQuotaLimit("grok", stdoutText, stderrText, code);
      const hasRealErrorSignal = code !== 0 || /error|fail|quota|limit|429|rate limit|exceeded/i.test(stderrText);
      if (quota.limited && hasRealErrorSignal) {
        reject(new CliProviderQuotaError("grok", quota.message || "Grok reported quota/limit"));
        return;
      }
      if (code !== 0 && code !== null) {
        console.error("[cliExecutor] grok process exited with non-zero code:", code, "stderr:", stderrText);
        reject(new Error(`Grok CLI exited with code ${code}\nstderr: ${stderrText}`));
        return;
      }

      try {
        resolve({
          text: parseGrokJsonOutput(stdoutText).trim(),
          raw: stdoutText,
          elapsed: Date.now() - start,
        });
      } catch (error) {
        reject(error);
      }
    });

    proc.on("error", (err) => {
      if (timer) clearTimeout(timer);
      console.error("[cliExecutor] grok process error event:", err);
      reject(proc.pid ? stoppingCliError(err, proc) : err);
    });
  });
}

function parseKimiStreamJson(stdout: string): string {
  const parts: string[] = [];
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const event = JSON.parse(trimmed);
      if (event.role === "assistant" && typeof event.content === "string" && event.content.length > 0) {
        parts.push(event.content);
      }
    } catch {
      // ignore malformed lines
    }
  }
  return parts.join("");
}

function executeKimi(
  prompt: string,
  options: CliExecuteOptions
): Promise<CliExecuteResult> {
  const {
    model,
    timeout = 120_000,
    cwd = process.cwd(),
  } = options;

  return new Promise((resolve, reject) => {
    // kimi CLI prompt mode is non-interactive; tools are available automatically.
    // --yolo/--auto cannot be combined with --prompt.
    const args = ["-p", prompt, "--output-format", "stream-json"];
    if (model) {
      args.push("-m", model);
    }

    const start = Date.now();
    const proc = spawnCliProcess("kimi", args, {
      cwd,
      env: buildCliProcessEnv(options.env),
      stdio: ["ignore", "pipe", "pipe"],
      signal: options.signal,
    }, reject);
    const stdout = createUtf8Collector();
    const stderr = createUtf8Collector();
    let timer: ReturnType<typeof setTimeout> | undefined;

    if (timeout > 0) {
      timer = setTimeout(() => {
        const partial = stdout.end() + "\n" + stderr.end();
        const q = detectCliProviderQuotaLimit("kimi", "", partial, null);
        if (q.limited) {
          reject(stoppingCliError(new CliProviderQuotaError("kimi", q.message || "Kimi quota signal seen before timeout"), proc));
          return;
        }
        reject(stoppingCliError(new Error(`Kimi CLI timed out after ${timeout}ms`), proc));
      }, timeout);
    }

    proc.stdout.on("data", (data: Buffer) => {
      stdout.write(data);
    });

    proc.stderr.on("data", (data: Buffer) => {
      stderr.write(data);
      const currentStderr = stderr.text;
      if (detectCliProviderQuotaLimit("kimi", "", currentStderr, null).limited) {
        if (timer) clearTimeout(timer);
        reject(stoppingCliError(new CliProviderQuotaError("kimi", "quota signal detected incrementally in stderr"), proc));
        return;
      }
    });

    onCliClose(proc, resolve, reject, (resolve, reject, code) => {
      if (timer) clearTimeout(timer);
      const stdoutText = stdout.end();
      const stderrText = stderr.end();
      const quota = detectCliProviderQuotaLimit("kimi", stdoutText, stderrText, code);
      const hasRealErrorSignal = code !== 0 || /error|fail|quota|limit|429|rate limit|exceeded/i.test(stderrText);
      if (quota.limited && hasRealErrorSignal) {
        reject(new CliProviderQuotaError("kimi", quota.message || "Kimi reported quota/limit"));
        return;
      }
      if (code !== 0 && code !== null) {
        console.error("[cliExecutor] kimi process exited with non-zero code:", code, "stderr:", stderrText);
        reject(new Error(`Kimi CLI exited with code ${code}\nstderr: ${stderrText}`));
        return;
      }

      resolve({
        text: parseKimiStreamJson(stdoutText).trim(),
        raw: stdoutText,
        elapsed: Date.now() - start,
      });
    });

    proc.on("error", (err) => {
      if (timer) clearTimeout(timer);
      console.error("[cliExecutor] kimi process error event:", err);
      reject(proc.pid ? stoppingCliError(err, proc) : err);
    });
  });
}
// ── 注册表（新增 CLI 工具时在这里加） ────────────────────────────────────────

const EXECUTORS: Record<
  CliProvider,
  (prompt: string, options: CliExecuteOptions) => Promise<CliExecuteResult>
> = {
  copilot: executeCopilot,
  gemini: executeGemini,
  codex: executeCodex,
  claude: executeClaude,
  agy: executeAgy,
  qoder: executeQoder,
  opencode: executeOpenCode,
  grok: executeGrok,
  kimi: executeKimi,
};

function formatCliSessionTask(messages: CliSessionMessage[]): string {
  return messages
    .map((message, index) => {
      const speaker = message.role === "user" ? "用户" : "助手";
      return `[${index + 1}] ${speaker}\n${message.content.trim()}`;
    })
    .join("\n\n");
}

function buildCliSessionPrompt(session: CliSessionState, userInput: string): string {
  const transcript = formatCliSessionTask([
    ...session.messages,
    { role: "user", content: userInput },
  ]);

  return [
    "以下是当前对话，请基于完整上下文继续回答最后一条用户消息。",
    transcript,
  ].join("\n\n");
}

function getCliSessionOrThrow(sessionId: string): CliSessionState {
  const session = cliSessions.get(sessionId);
  if (!session) {
    throw new Error(`Unknown CLI session: "${sessionId}"`);
  }
  if (Date.now() - session.updatedAt > CLI_SESSION_TTL_MS) {
    closeCliSession(sessionId);
    throw new Error(`Unknown CLI session: "${sessionId}"`);
  }
  session.updatedAt = Date.now();
  touchCliSession(sessionId, session);
  return session;
}

// ── 公开 API ──────────────────────────────────────────────────────────────────

/**
 * 执行 CLI 任务
 *
 * @param provider  CLI 工具类型（如 "copilot" | "gemini" | "codex" | "claude" | "agy" | "qoder" | "opencode"）
 * @param prompt    完整 prompt（system prompt 已由调用方拼好）
 * @param options   执行选项
 */
export async function executeCli(
  provider: CliProvider,
  prompt: string,
  options: CliExecuteOptions = {}
): Promise<CliExecuteResult> {
  const executor = EXECUTORS[provider];
  if (!executor) {
    throw new Error(`Unknown CLI provider: "${provider}". Supported: ${Object.keys(EXECUTORS).join(", ")}`);
  }
  const resolved = resolveCliExecution(provider, prompt, options);
  try {
    const result = await executor(resolved.prompt, resolved.options);
    return {
      ...result,
      warnings: [...resolved.warnings, ...(result.warnings ?? [])],
    };
  } finally {
    if (resolved.imageTempDir) {
      rmSync(resolved.imageTempDir, { recursive: true, force: true });
    }
  }
}

export { buildCliPrompt };

export function startCliSession(
  provider: CliProvider,
  options: CliExecuteOptions & { systemPrompt?: string } = {},
): CliSessionHandle {
  if (!EXECUTORS[provider]) {
    throw new Error(`Unknown CLI provider: "${provider}". Supported: ${Object.keys(EXECUTORS).join(", ")}`);
  }

  const now = Date.now();
  pruneCliSessions(now);
  const sessionId = randomUUID();
  cliSessions.set(sessionId, {
    sessionId,
    provider,
    systemPrompt: options.systemPrompt,
    options: {
      model: options.model,
      timeout: options.timeout,
      cwd: options.cwd,
      env: options.env,
      yolo: options.yolo,
      systemPrompt: options.systemPrompt,
      reasoningEffort: options.reasoningEffort,
      temperature: options.temperature,
      topP: options.topP,
      frequencyPenalty: options.frequencyPenalty,
      presencePenalty: options.presencePenalty,
      maxTokens: options.maxTokens,
      enableThinking: options.enableThinking,
      thinkingBudget: options.thinkingBudget,
      ...(options.processPerSession !== undefined ? { processPerSession: options.processPerSession } : {}),
      ...(options.mcpServers ? { mcpServers: options.mcpServers } : {}),
      ...(options.autoNoloMcp ? { autoNoloMcp: options.autoNoloMcp } : {}),
      ...(options.addDirs ? { addDirs: options.addDirs } : {}),
      ...(options.interactiveApproval !== undefined ? { interactiveApproval: options.interactiveApproval } : {}),
      ...(options.onPermissionRequest ? { onPermissionRequest: options.onPermissionRequest } : {}),
      ...(options.toolFence ? { toolFence: options.toolFence } : {}),
      ...(options.resumeAcpSessionId ? { resumeAcpSessionId: options.resumeAcpSessionId } : {}),
      ...(options.resourceInputs ? { resourceInputs: options.resourceInputs } : {}),
    },
    messages: [],
    createdAt: now,
    updatedAt: now,
  });

  return { sessionId, provider };
}

export function getCliSession(sessionId: string): CliSessionState | null {
  const session = cliSessions.get(sessionId);
  if (!session) return null;
  if (Date.now() - session.updatedAt > CLI_SESSION_TTL_MS) {
    closeCliSession(sessionId);
    return null;
  }
  touchCliSession(sessionId, session);
  return session;
}

export function closeCliSession(sessionId: string): boolean {
  // ACP / stream-json / app-server 常驻会话必须跟着 cli 会话一起收尾，否则会留下子进程占着本机槽位。
  // 终止是异步的（进程组确认），这里显式吞掉失败：关会话不该因为清理失败而报错。
  void closeAgyAcpSession(sessionId).catch((error: unknown) => {
    console.warn("[cliExecutor] closeAgyAcpSession failed:", error);
  });
  void closeSharedAgySession(sessionId).catch(() => {});
  void closeClaudeStreamJsonSession(sessionId).catch((error: unknown) => {
    console.warn("[cliExecutor] closeClaudeStreamJsonSession failed:", error);
  });
  void closeCodexAppServerSession(sessionId).catch((error: unknown) => {
    console.warn("[cliExecutor] closeCodexAppServerSession failed:", error);
  });
  return cliSessions.delete(sessionId);
}

/**
 * agy 主 Agent 会话走 ACP（常驻、真·多轮上下文）。
 *
 * 与旧路径的区别：ACP 里上下文由 agy 进程自己持有，不再每轮把 transcript 重放一遍；
 * 进程被回收后本客户端会自动重建上下文（见 agyAcpClient 的 needsContextReplay）。
 *
 * 图片输入与其它 provider 走同一条 `resolveCliExecution` 预处理（materialize + 引用注入），
 * 否则 imageInputs 会被静默丢弃——既不生效也不告警。
 */
/**
 * `agy` 无输出看门狗的外部旋钮。
 *
 * 默认值（180s）在 `agyAcpClient.ts`；这里只负责把显式配置透传下去，因为看门狗对用户是一次
 * **收紧**（改前只有 600s 总超时）：agent 若在本进程之外跑长时间静默任务（不经 `terminal/*`、
 * 不发任何 ACP 帧），180s 就会被判 `no_output` 杀掉。这类场景用
 * `NOLO_AGY_NO_OUTPUT_TIMEOUT_MS=<ms>` 放宽；设成 `0` 关闭看门狗，只保留总超时。
 *
 * 非法值（非数字、负数）忽略并回落到客户端默认，不做「猜一个数」。
 */
export function resolveAgyNoOutputTimeoutMs(
  env: Record<string, string | undefined> | undefined,
): number | undefined {
  const raw = env?.NOLO_AGY_NO_OUTPUT_TIMEOUT_MS ?? process.env.NOLO_AGY_NO_OUTPUT_TIMEOUT_MS;
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  if (!/^\d+$/.test(trimmed)) return undefined;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function makeAcpFallbackImageBlockBuilder(
  provider: CliProvider,
  cwd: string,
): (inputs: readonly { source: string; materializedPath?: string }[]) => AgyAcpFallbackImageBlock {
  return (inputs) => {
    const { materialized, tempDir } = materializeCliImageInputs(
      inputs.map((i) => ({ source: i.source, ...(i.materializedPath ? { materializedPath: i.materializedPath } : {}) })),
      cwd,
    );
    const block = buildImageReferencePromptBlock(provider, materialized);
    return {
      promptPrefix: block.promptSuffix,
      warning: block.warning,
      cleanup: tempDir
        ? () => {
            rmSync(tempDir, { recursive: true, force: true });
          }
        : undefined,
    };
  };
}

function hasAcpMockBinOverride(
  acpProvider: AcpCliProvider,
  env: Record<string, string | undefined> | undefined,
): boolean {
  const envVar = `${acpProvider.toUpperCase()}_BIN`;
  return Boolean(env?.[envVar]?.trim() || process.env[envVar]?.trim());
}

function resolveAcpBinaryOverride(
  acpProvider: AcpCliProvider,
  env: Record<string, string | undefined> | undefined,
): { binPath?: string; binArgs?: string[] } {
  const spec = buildAcpProviderSpawnSpec(acpProvider, { env });
  const explicitBin = (env?.[spec.envOverrideVar] ?? process.env[spec.envOverrideVar])?.trim();
  if (explicitBin) {
    return { binPath: explicitBin };
  }
  if (acpProvider === "gemini") {
    const resolved = resolveGeminiCommand({ ...buildCliProcessEnv(env) });
    return {
      binPath: resolved.command,
      ...(resolved.args.length > 0 ? { binArgs: resolved.args } : {}),
    };
  }
  return {};
}

async function executeAgyAcpTurn(
  session: CliSessionState,
  userInput: string,
  options: Partial<CliExecuteOptions>,
  onChunk?: (chunk: string) => void,
): Promise<CliSessionTurnResult> {
  const acpProvider: AcpCliProvider = isAcpCliProvider(session.provider) ? session.provider : "agy";
  const mergedInputOptions: CliExecuteOptions = {
    ...session.options,
    ...options,
  };
  const rawImageInputs = mergedInputOptions.imageInputs;
  const rawResourceInputs = mergedInputOptions.resourceInputs;
  // 图片交给 ACP 会话在握手知晓 `promptCapabilities.image` 后决定直传 `{ type: "image" }` 还是降级引用。
  const resolved = resolveCliExecution(session.provider, userInput, {
    ...mergedInputOptions,
    imageInputs: undefined,
    resourceInputs: undefined,
  });
  const mergedEnv = { ...session.options.env, ...resolved.options.env };
  const mcpServers =
    resolved.options.toolFence?.disallowAllTools === true
      ? []
      : resolveAgyAcpMcpServers(
          resolved.options.mcpServers,
          mergedEnv,
          resolved.options.autoNoloMcp ?? session.options.autoNoloMcp,
        );
  const noOutputTimeoutMs = resolveAgyNoOutputTimeoutMs(mergedEnv);
  const cwd = resolved.options.cwd ?? process.cwd();
  const binOverride = resolveAcpBinaryOverride(acpProvider, mergedEnv);
  const hasMockBin = hasAcpMockBinOverride(acpProvider, mergedEnv);
  const useSharedDaemon = isAgyAcpSharedDaemonEnabled(mergedEnv, acpProvider) && !hasMockBin;

  const sharedConfig = {
    acpProvider,
    ...binOverride,
    cwd,
    ...(resolved.options.addDirs ? { addDirs: resolved.options.addDirs } : {}),
    env: mergedEnv,
    model: resolved.options.model,
    ...(resolved.options.preferCheapModel !== undefined
      ? { preferCheapModel: resolved.options.preferCheapModel }
      : {}),
    systemPrompt: resolved.options.systemPrompt,
    yolo: resolved.options.yolo,
    ...(resolved.options.interactiveApproval !== undefined
      ? { interactiveApproval: resolved.options.interactiveApproval }
      : {}),
    ...(resolved.options.onPermissionRequest
      ? { onPermissionRequest: resolved.options.onPermissionRequest }
      : {}),
    ...(resolved.options.toolFence ? { toolFence: resolved.options.toolFence } : {}),
    ...(resolved.options.resumeAcpSessionId
      ? { resumeAcpSessionId: resolved.options.resumeAcpSessionId }
      : {}),
    reasoningEffort: resolved.options.reasoningEffort,
    ...(mcpServers.length > 0 ? { mcpServers } : {}),
    ...(resolved.options.processPerSession !== undefined
      ? { processPerSession: resolved.options.processPerSession }
      : {}),
  };

  const promptOpts = {
    signal: resolved.options.signal,
    timeoutMs: resolved.options.timeout,
    ...(noOutputTimeoutMs !== undefined ? { noOutputTimeoutMs } : {}),
    ...(rawImageInputs && rawImageInputs.length > 0
      ? {
          imageInputs: rawImageInputs,
          buildFallbackImageBlock: makeAcpFallbackImageBlockBuilder(session.provider, cwd),
        }
      : {}),
    ...(rawResourceInputs && rawResourceInputs.length > 0
      ? { resourceInputs: rawResourceInputs }
      : {}),
    ...(onChunk ? { onChunk } : {}),
    ...(resolved.options.onThoughtChunk ? { onThoughtChunk: resolved.options.onThoughtChunk } : {}),
    ...(resolved.options.onPlanUpdate ? { onPlanUpdate: resolved.options.onPlanUpdate } : {}),
    ...(resolved.options.onPermissionRequest
      ? { onPermissionRequest: resolved.options.onPermissionRequest }
      : {}),
    onToolEvent: resolved.options.onToolEvent,
    toolEventRound: resolved.options.toolEventRound,
  };

  let result: import("./executors/agyAcpClient").AgyAcpTurnResult;
  try {
    result = useSharedDaemon
      ? await promptSharedAgySession(session.sessionId, resolved.prompt, sharedConfig, promptOpts)
      : await getAgyAcpSession(session.sessionId, sharedConfig).prompt(resolved.prompt, promptOpts);
  } catch (err) {
    if (acpProvider !== "agy" && isUnsupportedProviderAcpError(acpProvider, err)) {
      const fallbackPrompt = buildCliSessionPrompt(session, userInput);
      const fb = onChunk
        ? await executeCliStreaming(acpProvider, fallbackPrompt, { ...mergedInputOptions, onChunk })
        : await executeCli(acpProvider, fallbackPrompt, mergedInputOptions);
      session.messages.push(
        { role: "user", content: userInput },
        { role: "assistant", content: fb.text },
      );
      session.updatedAt = Date.now();
      return {
        ...fb,
        warnings: [
          ...(fb.warnings ?? []),
          `Installed ${acpProvider} CLI does not support ACP; fell back to one-shot ${acpProvider}.`,
        ],
        sessionId: session.sessionId,
      };
    }
    throw err;
  }

  session.messages.push(
    { role: "user", content: userInput },
    { role: "assistant", content: result.text },
  );
  session.updatedAt = Date.now();

  const warnings = [...resolved.warnings, ...(result.warnings ?? [])];
  return {
    text: result.text,
    raw: result.raw,
    elapsed: result.elapsed,
    ...(result.usage ? { usage: result.usage } : {}),
    ...(result.acpSessionId ? { acpSessionId: result.acpSessionId } : {}),
    ...(result.sessionLoaded ? { sessionLoaded: true } : {}),
    ...(result.reasoningText ? { reasoningText: result.reasoningText } : {}),
    ...(result.toolTrace ? { toolTrace: result.toolTrace } : {}),
    ...(result.plan ? { plan: result.plan } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
    sessionId: session.sessionId,
  };
}

/**
 * 后台预热已创建的 CLI 会话（支持所有 7 个 ACP provider 以及 Codex app-server 常驻会话）。
 * 不抛异常，用于 UI/TUI 切换 agent 或 `startCliSession` 后立刻热身。
 */
export async function prewarmCliSession(
  sessionId: string,
): Promise<{ ok: boolean; warm?: boolean; error?: string }> {
  const session = getCliSession(sessionId);
  if (!session) return { ok: false, error: `CLI session not found: ${sessionId}` };

  if (session.provider === "codex" && isCodexAppServerEnabled(session.options.env)) {
    const mcpServers =
      session.options.toolFence?.disallowAllTools === true
        ? []
        : resolveAgyAcpMcpServers(
            session.options.mcpServers,
            session.options.env,
            session.options.autoNoloMcp,
          );
    const codexClient = getCodexAppServerSession(session.sessionId, {
      cwd: session.options.cwd ?? process.cwd(),
      env: session.options.env,
      model: session.options.model,
      reasoningEffort: session.options.reasoningEffort,
      systemPrompt: session.options.systemPrompt,
      yolo: session.options.yolo,
      ...(session.options.interactiveApproval !== undefined
        ? { interactiveApproval: session.options.interactiveApproval }
        : {}),
      ...(session.options.onPermissionRequest
        ? { onPermissionRequest: session.options.onPermissionRequest }
        : {}),
      ...(session.options.toolFence ? { toolFence: session.options.toolFence } : {}),
      ...(session.options.resumeAcpSessionId
        ? { resumeSessionId: session.options.resumeAcpSessionId }
        : {}),
      ...(session.options.addDirs ? { addDirs: session.options.addDirs } : {}),
      ...(mcpServers.length > 0 ? { mcpServers } : {}),
      autoNoloMcp:
        session.options.toolFence?.disallowAllTools === true
          ? { enabled: false }
          : session.options.autoNoloMcp,
    });
    if (codexClient.isWarm()) return { ok: true, warm: true };
    try {
      await codexClient.prewarm();
      return { ok: true, warm: codexClient.isWarm() };
    } catch (error) {
      if (!codexClient.isWarm()) {
        await closeCodexAppServerSession(session.sessionId).catch(() => {});
      }
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  if (!isAcpCliProvider(session.provider) || !isProviderAcpEnabled(session.provider, session.options.env)) {
    return { ok: true, warm: false };
  }
  const acpProvider: AcpCliProvider = session.provider;
  const binOverride = resolveAcpBinaryOverride(acpProvider, session.options.env);
  const mcpServers =
    session.options.toolFence?.disallowAllTools === true
      ? []
      : resolveAgyAcpMcpServers(
          session.options.mcpServers,
          session.options.env,
          session.options.autoNoloMcp,
        );
  const hasMockBin = hasAcpMockBinOverride(acpProvider, session.options.env);
  const cfg = {
    acpProvider,
    ...binOverride,
    cwd: session.options.cwd ?? process.cwd(),
    ...(session.options.addDirs ? { addDirs: session.options.addDirs } : {}),
    env: session.options.env,
    model: session.options.model,
    ...(session.options.preferCheapModel !== undefined
      ? { preferCheapModel: session.options.preferCheapModel }
      : {}),
    systemPrompt: session.options.systemPrompt,
    yolo: session.options.yolo,
    reasoningEffort: session.options.reasoningEffort,
    ...(mcpServers.length > 0 ? { mcpServers } : {}),
    ...(session.options.processPerSession !== undefined
      ? { processPerSession: session.options.processPerSession }
      : {}),
  };
  if (isAgyAcpSharedDaemonEnabled(session.options.env, acpProvider) && !hasMockBin) {
    return prewarmSharedAgySession(session.sessionId, cfg);
  }
  return prewarmAgyAcpSession(session.sessionId, cfg);
}

/**
 * 直接按 `sessionKey` 执行一轮常驻 ACP 对话（支持 `agy acp` 与 `gemini --experimental-acp`，
 * 供 TUI `cliProviderTransport` 与 Machine Connector WS 复用）。
 */
export async function executeAgyAcpDirectTurn(
  sessionKey: string,
  userInput: string,
  options: CliExecuteOptions & { onChunk?: (chunk: string) => void } = {},
): Promise<CliExecuteResult> {
  const acpProvider: AcpCliProvider = options.acpProvider ?? "agy";
  const { systemPrompt, onChunk, imageInputs: rawImageInputs, resourceInputs: rawResourceInputs, ...restOptions } = options;
  const resolved = resolveCliExecution(acpProvider, userInput, {
    ...restOptions,
    imageInputs: undefined,
    resourceInputs: undefined,
  });
  const mcpServers =
    resolved.options.toolFence?.disallowAllTools === true
      ? []
      : resolveAgyAcpMcpServers(
          resolved.options.mcpServers,
          resolved.options.env,
          resolved.options.autoNoloMcp,
        );
  const noOutputTimeoutMs = resolveAgyNoOutputTimeoutMs(resolved.options.env);
  const cwd = resolved.options.cwd ?? process.cwd();
  const binOverride = resolveAcpBinaryOverride(acpProvider, resolved.options.env);
  const hasMockBin = hasAcpMockBinOverride(acpProvider, resolved.options.env);
  const useSharedDaemon = isAgyAcpSharedDaemonEnabled(resolved.options.env, acpProvider) && !hasMockBin;

  const sessionConfig = {
    acpProvider,
    ...binOverride,
    cwd,
    ...(resolved.options.addDirs ? { addDirs: resolved.options.addDirs } : {}),
    env: resolved.options.env,
    model: resolved.options.model,
    ...(resolved.options.preferCheapModel !== undefined
      ? { preferCheapModel: resolved.options.preferCheapModel }
      : {}),
    systemPrompt,
    yolo: resolved.options.yolo,
    ...(resolved.options.interactiveApproval !== undefined
      ? { interactiveApproval: resolved.options.interactiveApproval }
      : {}),
    ...(resolved.options.onPermissionRequest
      ? { onPermissionRequest: resolved.options.onPermissionRequest }
      : {}),
    ...(resolved.options.toolFence ? { toolFence: resolved.options.toolFence } : {}),
    ...(resolved.options.resumeAcpSessionId
      ? { resumeAcpSessionId: resolved.options.resumeAcpSessionId }
      : {}),
    reasoningEffort: resolved.options.reasoningEffort,
    ...(mcpServers.length > 0 ? { mcpServers } : {}),
    ...(resolved.options.processPerSession !== undefined
      ? { processPerSession: resolved.options.processPerSession }
      : {}),
  };

  const promptOpts = {
    signal: resolved.options.signal,
    timeoutMs: resolved.options.timeout,
    ...(noOutputTimeoutMs !== undefined ? { noOutputTimeoutMs } : {}),
    ...(rawImageInputs && rawImageInputs.length > 0
      ? {
          imageInputs: rawImageInputs,
          buildFallbackImageBlock: makeAcpFallbackImageBlockBuilder(acpProvider, cwd),
        }
      : {}),
    ...(rawResourceInputs && rawResourceInputs.length > 0
      ? { resourceInputs: rawResourceInputs }
      : {}),
    ...(onChunk ? { onChunk } : {}),
    ...(resolved.options.onThoughtChunk ? { onThoughtChunk: resolved.options.onThoughtChunk } : {}),
    ...(resolved.options.onPlanUpdate ? { onPlanUpdate: resolved.options.onPlanUpdate } : {}),
    ...(resolved.options.onPermissionRequest
      ? { onPermissionRequest: resolved.options.onPermissionRequest }
      : {}),
    onToolEvent: resolved.options.onToolEvent,
    toolEventRound: resolved.options.toolEventRound,
  };

  let result: import("./executors/agyAcpClient").AgyAcpTurnResult;
  try {
    result = useSharedDaemon
      ? await promptSharedAgySession(sessionKey, resolved.prompt, sessionConfig, promptOpts)
      : await getAgyAcpSession(sessionKey, sessionConfig).prompt(resolved.prompt, promptOpts);
  } catch (err) {
    if (acpProvider !== "agy" && isUnsupportedProviderAcpError(acpProvider, err)) {
      const fullPrompt = systemPrompt ? buildCliPrompt(systemPrompt, userInput) : userInput;
      const fallbackOptions: CliExecuteOptions = { ...options, systemPrompt: undefined };
      const fb = onChunk
        ? await executeCliStreaming(acpProvider, fullPrompt, { ...fallbackOptions, onChunk })
        : await executeCli(acpProvider, fullPrompt, fallbackOptions);
      return {
        ...fb,
        warnings: [
          ...(fb.warnings ?? []),
          `Installed ${acpProvider} CLI does not support ACP; fell back to one-shot ${acpProvider}.`,
        ],
      };
    }
    throw err;
  }

  const warnings = [...resolved.warnings, ...(result.warnings ?? [])];
  return {
    text: result.text,
    raw: result.raw,
    elapsed: result.elapsed,
    ...(result.usage ? { usage: result.usage } : {}),
    ...(result.acpSessionId ? { acpSessionId: result.acpSessionId } : {}),
    ...(result.sessionLoaded ? { sessionLoaded: true } : {}),
    ...(result.reasoningText ? { reasoningText: result.reasoningText } : {}),
    ...(result.toolTrace ? { toolTrace: result.toolTrace } : {}),
    ...(result.plan ? { plan: result.plan } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

/**
 * 一次性无状态 ACP 快通道：复用共享常驻 `agy acp` / `gemini --experimental-acp` 守护进程开临时 `session/new`（~14ms），
 * 跑完即释放，将原 `-p` 的 ~7.0s 冷启动降到毫秒级握手。
 */
export async function executeAgyAcpOneShot(
  userInput: string,
  options: CliExecuteOptions & { onChunk?: (chunk: string) => void } = {},
): Promise<CliExecuteResult> {
  const acpProvider: AcpCliProvider = options.acpProvider ?? "agy";
  const { systemPrompt, onChunk, imageInputs: rawImageInputs, resourceInputs: rawResourceInputs, ...restOptions } = options;
  const resolved = resolveCliExecution(acpProvider, userInput, {
    ...restOptions,
    imageInputs: undefined,
    resourceInputs: undefined,
  });
  const mcpServers =
    resolved.options.toolFence?.disallowAllTools === true
      ? []
      : resolveAgyAcpMcpServers(
          resolved.options.mcpServers,
          resolved.options.env,
          resolved.options.autoNoloMcp,
        );
  const noOutputTimeoutMs = resolveAgyNoOutputTimeoutMs(resolved.options.env);
  const cwd = resolved.options.cwd ?? process.cwd();
  const binOverride = resolveAcpBinaryOverride(acpProvider, resolved.options.env);
  let result: import("./executors/agyAcpClient").AgyAcpTurnResult;
  try {
    result = await runOneShotSharedAgyPrompt(
      resolved.prompt,
      {
        acpProvider,
        ...binOverride,
        cwd,
        ...(resolved.options.addDirs ? { addDirs: resolved.options.addDirs } : {}),
        env: resolved.options.env,
        model: resolved.options.model,
        ...(resolved.options.preferCheapModel !== undefined
          ? { preferCheapModel: resolved.options.preferCheapModel }
          : {}),
        systemPrompt,
        yolo: resolved.options.yolo,
        ...(resolved.options.interactiveApproval !== undefined
          ? { interactiveApproval: resolved.options.interactiveApproval }
          : {}),
        ...(resolved.options.onPermissionRequest
          ? { onPermissionRequest: resolved.options.onPermissionRequest }
          : {}),
        ...(resolved.options.toolFence ? { toolFence: resolved.options.toolFence } : {}),
        reasoningEffort: resolved.options.reasoningEffort,
        ...(mcpServers.length > 0 ? { mcpServers } : {}),
        ...(resolved.options.processPerSession !== undefined
          ? { processPerSession: resolved.options.processPerSession }
          : {}),
      },
      {
        signal: resolved.options.signal,
        timeoutMs: resolved.options.timeout,
        ...(noOutputTimeoutMs !== undefined ? { noOutputTimeoutMs } : {}),
        ...(rawImageInputs && rawImageInputs.length > 0
          ? {
              imageInputs: rawImageInputs,
              buildFallbackImageBlock: makeAcpFallbackImageBlockBuilder(acpProvider, cwd),
            }
          : {}),
        ...(rawResourceInputs && rawResourceInputs.length > 0
          ? { resourceInputs: rawResourceInputs }
          : {}),
        ...(onChunk ? { onChunk } : {}),
        ...(resolved.options.onThoughtChunk ? { onThoughtChunk: resolved.options.onThoughtChunk } : {}),
        ...(resolved.options.onPlanUpdate ? { onPlanUpdate: resolved.options.onPlanUpdate } : {}),
        ...(resolved.options.onPermissionRequest
          ? { onPermissionRequest: resolved.options.onPermissionRequest }
          : {}),
        onToolEvent: resolved.options.onToolEvent,
        toolEventRound: resolved.options.toolEventRound,
      },
    );
  } catch (err) {
    if (acpProvider !== "agy" && isUnsupportedProviderAcpError(acpProvider, err)) {
      const fullPrompt = systemPrompt ? buildCliPrompt(systemPrompt, userInput) : userInput;
      const fallbackOptions: CliExecuteOptions = { ...options, systemPrompt: undefined };
      return onChunk
        ? executeCliStreaming(acpProvider, fullPrompt, { ...fallbackOptions, onChunk })
        : executeCli(acpProvider, fullPrompt, fallbackOptions);
    }
    throw err;
  }
  const warnings = [...resolved.warnings, ...(result.warnings ?? [])];
  return {
    text: result.text,
    raw: result.raw,
    elapsed: result.elapsed,
    ...(result.usage ? { usage: result.usage } : {}),
    ...(result.reasoningText ? { reasoningText: result.reasoningText } : {}),
    ...(result.toolTrace ? { toolTrace: result.toolTrace } : {}),
    ...(result.plan ? { plan: result.plan } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

function buildClaudeStreamJsonTurnInputs(
  userInput: string,
  options: CliExecuteOptions & { onChunk?: (chunk: string) => void },
) {
  const {
    onChunk,
    imageInputs: rawImageInputs,
    resourceInputs: rawResourceInputs,
  } = options;
  const mcpServers =
    options.toolFence?.disallowAllTools === true
      ? []
      : resolveAgyAcpMcpServers(options.mcpServers, options.env, options.autoNoloMcp);
  const noOutputTimeoutMs = resolveAgyNoOutputTimeoutMs(options.env);
  const cwd = options.cwd ?? process.cwd();
  const warnings = collectCliCapabilityWarnings("claude", {
    ...options,
    imageInputs: undefined,
    resourceInputs: undefined,
  });
  const config: import("./executors/claudeStreamJsonClient").ClaudeStreamJsonConfig = {
    cwd,
    env: options.env,
    model: options.model,
    allowModel: shouldPassClaudeModel(options),
    reasoningEffort: options.reasoningEffort,
    systemPrompt: options.systemPrompt,
    yolo: options.yolo,
    ...(options.interactiveApproval !== undefined
      ? { interactiveApproval: options.interactiveApproval }
      : {}),
    ...(options.onPermissionRequest
      ? { onPermissionRequest: options.onPermissionRequest }
      : {}),
    ...(options.toolFence ? { toolFence: options.toolFence } : {}),
    ...(options.resumeAcpSessionId ? { resumeSessionId: options.resumeAcpSessionId } : {}),
    ...(options.addDirs ? { addDirs: options.addDirs } : {}),
    ...(mcpServers.length > 0 ? { mcpServers } : {}),
    autoNoloMcp:
      options.toolFence?.disallowAllTools === true ? { enabled: false } : options.autoNoloMcp,
  };
  const promptOpts: import("./executors/claudeStreamJsonClient").ClaudeStreamJsonPromptOptions = {
    signal: options.signal,
    timeoutMs: options.timeout,
    ...(noOutputTimeoutMs !== undefined ? { noOutputTimeoutMs } : {}),
    ...(rawImageInputs && rawImageInputs.length > 0 ? { imageInputs: rawImageInputs } : {}),
    ...(rawResourceInputs && rawResourceInputs.length > 0
      ? { resourceInputs: rawResourceInputs }
      : {}),
    ...(onChunk ? { onChunk } : {}),
    ...(options.onThoughtChunk ? { onThoughtChunk: options.onThoughtChunk } : {}),
    ...(options.onPermissionRequest
      ? { onPermissionRequest: options.onPermissionRequest }
      : {}),
    onToolEvent: options.onToolEvent,
    toolEventRound: options.toolEventRound,
  };
  return { userInput, warnings, config, promptOpts };
}

function mapClaudeStreamJsonResult(
  result: import("./executors/claudeStreamJsonClient").ClaudeStreamJsonTurnResult,
  extraWarnings: string[],
  includeSessionId: boolean,
): CliExecuteResult {
  const warnings = [...extraWarnings, ...(result.warnings ?? [])];
  return {
    text: result.text,
    raw: result.raw,
    elapsed: result.elapsed,
    ...(result.usage ? { usage: result.usage } : {}),
    ...(includeSessionId && result.sessionId ? { acpSessionId: result.sessionId } : {}),
    ...(result.sessionLoaded ? { sessionLoaded: true } : {}),
    ...(result.reasoningText ? { reasoningText: result.reasoningText } : {}),
    ...(result.toolTrace ? { toolTrace: result.toolTrace } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

/**
 * 双向常驻 `claude -p --input-format stream-json` 执行通道（供 `cliSession`、`cliProviderTransport`、
 * `cliChatHandler` 与 `machineWsRunDispatch` 复用）。旧版 `claude` 不支持对应 flag 时自动降级回单轮 `-p`。
 */
export async function executeClaudeStreamJson(
  sessionKey: string,
  userInput: string,
  options: CliExecuteOptions & { onChunk?: (chunk: string) => void } = {},
): Promise<CliExecuteResult> {
  const { warnings, config, promptOpts } = buildClaudeStreamJsonTurnInputs(userInput, options);
  try {
    const result = await getClaudeStreamJsonSession(sessionKey, config).prompt(userInput, promptOpts);
    return mapClaudeStreamJsonResult(result, warnings, true);
  } catch (err) {
    if (isUnsupportedClaudeStreamJsonError(err)) {
      const fb = options.onChunk
        ? await executeCliStreaming("claude", userInput, { ...options, onChunk: options.onChunk })
        : await executeCli("claude", userInput, options);
      return {
        ...fb,
        warnings: [
          ...(fb.warnings ?? []),
          "Installed claude CLI does not support stream-json flags; fell back to one-shot claude -p.",
        ],
      };
    }
    throw err;
  }
}

export async function executeClaudeStreamJsonOneShot(
  userInput: string,
  options: CliExecuteOptions & { onChunk?: (chunk: string) => void } = {},
): Promise<CliExecuteResult> {
  const { warnings, config, promptOpts } = buildClaudeStreamJsonTurnInputs(userInput, options);
  try {
    const result = await runOneShotClaudeStreamJsonPrompt(userInput, config, promptOpts);
    return mapClaudeStreamJsonResult(result, warnings, false);
  } catch (err) {
    if (isUnsupportedClaudeStreamJsonError(err)) {
      const fb = options.onChunk
        ? await executeCliStreaming("claude", userInput, { ...options, onChunk: options.onChunk })
        : await executeCli("claude", userInput, options);
      return {
        ...fb,
        warnings: [
          ...(fb.warnings ?? []),
          "Installed claude CLI does not support stream-json flags; fell back to one-shot claude -p.",
        ],
      };
    }
    throw err;
  }
}

function buildCodexAppServerTurnInputs(
  userInput: string,
  options: CliExecuteOptions & { onChunk?: (chunk: string) => void },
) {
  const {
    onChunk,
    imageInputs: rawImageInputs,
    resourceInputs: rawResourceInputs,
  } = options;
  const mcpServers =
    options.toolFence?.disallowAllTools === true
      ? []
      : resolveAgyAcpMcpServers(options.mcpServers, options.env, options.autoNoloMcp);
  const noOutputTimeoutMs = resolveAgyNoOutputTimeoutMs(options.env);
  const cwd = options.cwd ?? process.cwd();
  const label = getCliProviderLabel("codex");
  const warnings: string[] = [];
  const unsupportedFields: Array<[string, unknown]> = [
    ["temperature", options.temperature],
    ["top_p", options.topP],
    ["frequency_penalty", options.frequencyPenalty],
    ["presence_penalty", options.presencePenalty],
    ["max_tokens", options.maxTokens],
    ["enableThinking", options.enableThinking ? true : undefined],
    ["thinkingBudget", options.thinkingBudget],
  ];
  for (const [field, value] of unsupportedFields) {
    if (value !== undefined) {
      warnings.push(`${label} does not support ${field}; ignored.`);
    }
  }
  const config: import("./executors/codexAppServerClient").CodexAppServerConfig = {
    cwd,
    env: options.env,
    model: options.model,
    reasoningEffort: options.reasoningEffort,
    systemPrompt: options.systemPrompt,
    yolo: options.yolo,
    ...(options.interactiveApproval !== undefined
      ? { interactiveApproval: options.interactiveApproval }
      : {}),
    ...(options.onPermissionRequest
      ? { onPermissionRequest: options.onPermissionRequest }
      : {}),
    ...(options.toolFence ? { toolFence: options.toolFence } : {}),
    ...(options.resumeAcpSessionId ? { resumeSessionId: options.resumeAcpSessionId } : {}),
    ...(options.addDirs ? { addDirs: options.addDirs } : {}),
    ...(mcpServers.length > 0 ? { mcpServers } : {}),
    autoNoloMcp:
      options.toolFence?.disallowAllTools === true ? { enabled: false } : options.autoNoloMcp,
  };
  const promptOpts: import("./executors/codexAppServerClient").CodexAppServerPromptOptions = {
    signal: options.signal,
    timeoutMs: options.timeout,
    ...(noOutputTimeoutMs !== undefined ? { noOutputTimeoutMs } : {}),
    ...(rawImageInputs && rawImageInputs.length > 0 ? { imageInputs: rawImageInputs } : {}),
    ...(rawResourceInputs && rawResourceInputs.length > 0
      ? { resourceInputs: rawResourceInputs }
      : {}),
    ...(onChunk ? { onChunk } : {}),
    ...(options.onThoughtChunk ? { onThoughtChunk: options.onThoughtChunk } : {}),
    ...(options.onPlanUpdate ? { onPlanUpdate: options.onPlanUpdate } : {}),
    ...(options.onPermissionRequest
      ? { onPermissionRequest: options.onPermissionRequest }
      : {}),
    onToolEvent: options.onToolEvent,
    toolEventRound: options.toolEventRound,
  };
  return { userInput, warnings, config, promptOpts };
}

function mapCodexAppServerResult(
  result: import("./executors/codexAppServerClient").CodexAppServerTurnResult,
  extraWarnings: string[],
  includeSessionId: boolean,
): CliExecuteResult {
  const warnings = [...extraWarnings, ...(result.warnings ?? [])];
  const sessionId = result.acpSessionId ?? result.threadId;
  return {
    text: result.text,
    raw: result.raw,
    elapsed: result.elapsed,
    ...(result.usage ? { usage: result.usage } : {}),
    ...(includeSessionId && sessionId ? { acpSessionId: sessionId } : {}),
    ...(result.sessionLoaded ? { sessionLoaded: true } : {}),
    ...(result.reasoningText ? { reasoningText: result.reasoningText } : {}),
    ...(result.toolTrace ? { toolTrace: result.toolTrace } : {}),
    ...(result.plan ? { plan: result.plan } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

/**
 * 双向常驻 `codex app-server` 执行通道（供 `cliSession`、`cliProviderTransport`、
 * `cliChatHandler` 与 `machineWsRunDispatch` 复用）。旧版 `codex` 不支持 `app-server` 时自动降级回 `codex exec`。
 */
export async function executeCodexAppServer(
  sessionKey: string,
  userInput: string,
  options: CliExecuteOptions & { onChunk?: (chunk: string) => void } = {},
): Promise<CliExecuteResult> {
  const { warnings, config, promptOpts } = buildCodexAppServerTurnInputs(userInput, options);
  try {
    const result = await getCodexAppServerSession(sessionKey, config).prompt(userInput, promptOpts);
    return mapCodexAppServerResult(result, warnings, true);
  } catch (err) {
    if (isUnsupportedCodexAppServerError(err)) {
      const fb = options.onChunk
        ? await executeCliStreaming("codex", userInput, { ...options, onChunk: options.onChunk })
        : await executeCli("codex", userInput, options);
      return {
        ...fb,
        warnings: [
          ...(fb.warnings ?? []),
          "Installed codex CLI does not support app-server; fell back to one-shot codex exec.",
        ],
      };
    }
    throw err;
  }
}

export async function executeCodexAppServerOneShot(
  userInput: string,
  options: CliExecuteOptions & { onChunk?: (chunk: string) => void } = {},
): Promise<CliExecuteResult> {
  const { warnings, config, promptOpts } = buildCodexAppServerTurnInputs(userInput, options);
  try {
    const result = await runOneShotCodexAppServerPrompt(userInput, config, promptOpts);
    return mapCodexAppServerResult(result, warnings, false);
  } catch (err) {
    if (isUnsupportedCodexAppServerError(err)) {
      const fb = options.onChunk
        ? await executeCliStreaming("codex", userInput, { ...options, onChunk: options.onChunk })
        : await executeCli("codex", userInput, options);
      return {
        ...fb,
        warnings: [
          ...(fb.warnings ?? []),
          "Installed codex CLI does not support app-server; fell back to one-shot codex exec.",
        ],
      };
    }
    throw err;
  }
}

function tryRunCliSessionResidentTurn(
  session: CliSessionState,
  trimmedInput: string,
  options: Partial<CliExecuteOptions> & { onChunk?: (chunk: string) => void },
): Promise<CliSessionTurnResult> | null {
  const effectiveEnv = { ...session.options.env, ...options.env };
  if (isAcpCliProvider(session.provider) && isProviderAcpEnabled(session.provider, effectiveEnv)) {
    return executeAgyAcpTurn(session, trimmedInput, options, options.onChunk);
  }
  const mergedOptions = { ...session.options, ...options };
  if (session.provider === "claude" && isClaudeStreamJsonEnabled(effectiveEnv)) {
    return executeClaudeStreamJson(session.sessionId, trimmedInput, mergedOptions).then((result) => {
      session.messages.push(
        { role: "user", content: trimmedInput },
        { role: "assistant", content: result.text },
      );
      session.updatedAt = Date.now();
      return { ...result, sessionId: session.sessionId };
    });
  }
  if (session.provider === "codex" && isCodexAppServerEnabled(effectiveEnv)) {
    return executeCodexAppServer(session.sessionId, trimmedInput, mergedOptions).then((result) => {
      session.messages.push(
        { role: "user", content: trimmedInput },
        { role: "assistant", content: result.text },
      );
      session.updatedAt = Date.now();
      return { ...result, sessionId: session.sessionId };
    });
  }
  return null;
}

export async function executeCliSessionTurn(
  sessionId: string,
  userInput: string,
  options: Partial<CliExecuteOptions> = {},
): Promise<CliSessionTurnResult> {
  const trimmedInput = userInput.trim();
  if (!trimmedInput) {
    throw new Error("CLI session turn requires non-empty user input.");
  }

  const session = getCliSessionOrThrow(sessionId);
  const residentTurn = tryRunCliSessionResidentTurn(session, trimmedInput, options);
  if (residentTurn) {
    return residentTurn;
  }

  const prompt = buildCliSessionPrompt(session, trimmedInput);
  const result = await executeCli(session.provider, prompt, {
    ...session.options,
    ...options,
  });

  session.messages.push(
    { role: "user", content: trimmedInput },
    { role: "assistant", content: result.text },
  );
  session.updatedAt = Date.now();

  return {
    ...result,
    sessionId: session.sessionId,
  };
}

export async function executeCliSessionTurnStreaming(
  sessionId: string,
  userInput: string,
  options: Partial<CliExecuteOptions> & { onChunk: (chunk: string) => void },
): Promise<CliSessionTurnResult> {
  const trimmedInput = userInput.trim();
  if (!trimmedInput) {
    throw new Error("CLI session turn requires non-empty user input.");
  }

  const session = getCliSessionOrThrow(sessionId);
  const residentTurn = tryRunCliSessionResidentTurn(session, trimmedInput, options);
  if (residentTurn) {
    return residentTurn;
  }

  const prompt = buildCliSessionPrompt(session, trimmedInput);
  const result = await executeCliStreaming(session.provider, prompt, {
    ...session.options,
    ...options,
  });

  session.messages.push(
    { role: "user", content: trimmedInput },
    { role: "assistant", content: result.text },
  );
  session.updatedAt = Date.now();

  return {
    ...result,
    sessionId: session.sessionId,
  };
}

/** 忽略 gh 版本更新提示行 */
function filterNoiseLine(line: string): boolean {
  return (
    !line.includes("A new release of gh is available") &&
    !line.includes("To upgrade, run:") &&
    !line.includes("https://github.com/cli/cli/releases")
  );
}

/**
 * 流式执行 Copilot CLI，通过 onChunk 回调逐块返回输出
 * 使用 spawn 替代 exec，不缓冲 stdout
 */
export function executeCliStreaming(
  provider: CliProvider,
  prompt: string,
  options: CliExecuteOptions & { onChunk: (chunk: string) => void }
): Promise<CliExecuteResult> {
  const resolved = resolveCliExecution(provider, prompt, options);
  const executor = EXECUTORS[provider];

  const cleanupImageTempDir = () => {
    if (resolved.imageTempDir) {
      rmSync(resolved.imageTempDir, { recursive: true, force: true });
    }
  };

  const withCleanup = <T>(promise: Promise<T>): Promise<T> =>
    promise.finally(cleanupImageTempDir);

  if (provider === "gemini") {
    return withCleanup(
      executeGeminiStreaming(resolved.prompt, resolved.options as CliExecuteOptions & { onChunk: (chunk: string) => void })
        .then((result) => ({ ...result, warnings: [...resolved.warnings, ...(result.warnings ?? [])] }))
    );
  }
  if (provider === "codex") {
    return withCleanup(
      executor(resolved.prompt, resolved.options).then((result) => {
        const merged = { ...result, warnings: [...resolved.warnings, ...(result.warnings ?? [])] };
        if (merged.text) options.onChunk(merged.text);
        return merged;
      })
    );
  }
  if (provider === "claude") {
    return withCleanup(
      executor(resolved.prompt, resolved.options).then((result) => {
        const merged = { ...result, warnings: [...resolved.warnings, ...(result.warnings ?? [])] };
        if (merged.text) options.onChunk(merged.text);
        return merged;
      })
    );
  }
  if (provider === "agy") {
    return withCleanup(
      executeAgyStreaming(resolved.prompt, resolved.options as CliExecuteOptions & { onChunk: (chunk: string) => void })
        .then((result) => ({ ...result, warnings: [...resolved.warnings, ...(result.warnings ?? [])] }))
    );
  }
  if (provider === "opencode") {
    return withCleanup(
      executeOpenCodeStreaming(resolved.prompt, resolved.options as CliExecuteOptions & { onChunk: (chunk: string) => void })
        .then((result) => ({ ...result, warnings: [...resolved.warnings, ...(result.warnings ?? [])] }))
    );
  }
  if (provider === "qoder" || provider === "grok" || provider === "kimi") {
    return withCleanup(
      executor(resolved.prompt, resolved.options).then((result) => {
        const merged = { ...result, warnings: [...resolved.warnings, ...(result.warnings ?? [])] };
        if (merged.text) options.onChunk(merged.text);
        return merged;
      })
    );
  }
  if (provider !== "copilot") {
    return withCleanup(
      executor(resolved.prompt, resolved.options).then((result) => ({
        ...result,
        warnings: [...resolved.warnings, ...(result.warnings ?? [])],
      }))
    );
  }

  const {
    model,
    timeout = 120_000,
    cwd = process.cwd(),
    yolo = true,
    onChunk,
  } = resolved.options as CliExecuteOptions & { onChunk: (chunk: string) => void };

  return withCleanup(new Promise<CliExecuteResult>((resolve, reject) => {
    const args = [
      "copilot", "--",
      "-p", resolved.prompt,
      "--silent",
      "--disable-builtin-mcps",
    ];
    if (model) { args.push("--model"); args.push(model); }
    if (yolo) args.push("--yolo");

    const start = Date.now();
    const proc = spawn("gh", args, {
      cwd,
      env: buildCliProcessEnv(resolved.options.env),
      ...(resolved.options.signal ? { detached: true } : {}),
    });

    const stdout = createUtf8Collector();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const finish = (cb: () => void) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      detachAbort();
      cb();
    };
    let detachAbort = () => {};
    detachAbort = attachCliAbortSignal(
      proc,
      resolved.options.signal,
      (error) => finish(() => reject(error)),
    );

    if (timeout > 0) {
      timer = setTimeout(() => {
        finish(() => reject(stoppingCliError(new Error(`Copilot CLI timed out after ${timeout}ms`), proc)));
      }, timeout);
    }

    proc.stdout.on("data", (data: Buffer) => {
      const chunk = stdout.write(data);
      // 过滤噪音行后再推送
      const cleaned = chunk
        .split("\n")
        .filter(filterNoiseLine)
        .join("\n");
      if (cleaned && !settled) {
        try { onChunk(cleaned); }
        catch (error) { finish(() => reject(stoppingCliError(error, proc))); }
      }
    });

    onCliClose(proc, resolve, reject, (resolve, reject, code) => {
      const raw = stdout.end();
      if (code !== 0 && code !== null) {
        finish(() => reject(new Error(`Copilot CLI exited with code ${code}`)));
        return;
      }
      const text = raw
        .split("\n")
        .filter(filterNoiseLine)
        .join("\n")
        .trim();
      finish(() =>
        resolve({
          text,
          raw,
          elapsed: Date.now() - start,
          warnings: [...resolved.warnings],
        }),
      );
    });

    proc.on("error", (err) => {
      finish(() => reject(proc.pid ? stoppingCliError(err, proc) : err));
    });
  }));
}

function executeGeminiStreaming(
  prompt: string,
  options: CliExecuteOptions & { onChunk: (chunk: string) => void }
): Promise<CliExecuteResult> {
  const {
    model = "gemini-3.8-flash",
    timeout = 120_000,
    cwd = process.cwd(),
    yolo = true,
    onChunk,
  } = options;

  return new Promise((resolve, reject) => {
    const args = ["-p", prompt, "--output-format", "stream-json", "-m", model];
    if (yolo) args.push("--yolo");
    args.push("-e", "none");

    const start = Date.now();
    const proc = spawn("gemini", args, {
      cwd,
      env: buildCliProcessEnv({
        ...options.env,
        NODE_OPTIONS: "--no-deprecation",
      }),
      detached: process.platform !== "win32",
    });

    const stdout = createUtf8Collector();
    const stderr = createUtf8Collector();
    let lineBuffer = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const finish = (cb: () => void) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      detachAbort();
      cb();
    };
    let detachAbort = () => {};
    detachAbort = attachCliAbortSignal(
      proc,
      options.signal,
      (error) => finish(() => reject(error)),
    );

    const flushLineBuffer = () => {
      if (settled) return;
      const trimmed = lineBuffer.trim();
      if (!trimmed) return;
      try {
        const event = JSON.parse(trimmed);
        const text = extractGeminiEventText(event);
        if (text) onChunk(text);
      } catch {
        // ignore partial or malformed lines
      }
      lineBuffer = "";
    };

    if (timeout > 0) {
      timer = setTimeout(() => {
        finish(() => reject(stoppingCliError(new Error(`Gemini CLI timed out after ${timeout}ms`), proc)));
      }, timeout);
    }

    proc.stdout.on("data", (data: Buffer) => {
      const chunk = stdout.write(data);
      lineBuffer += chunk;

      let newlineIndex = lineBuffer.indexOf("\n");
      while (newlineIndex !== -1) {
        const line = lineBuffer.slice(0, newlineIndex).trim();
        lineBuffer = lineBuffer.slice(newlineIndex + 1);
        if (line) {
          try {
            const event = JSON.parse(line);
            const text = extractGeminiEventText(event);
            if (text && !settled) {
              try { onChunk(text); }
              catch (error) { finish(() => reject(stoppingCliError(error, proc))); }
            }
          } catch {
            // ignore malformed lines
          }
        }
        newlineIndex = lineBuffer.indexOf("\n");
      }
    });

    proc.stderr.on("data", (data: Buffer) => {
      stderr.write(data);
    });

    onCliClose(proc, resolve, reject, (resolve, reject, code) => {
      lineBuffer += stdout.finish();
      const raw = stdout.text;
      const stderrText = stderr.end();
      flushLineBuffer();

      if (code !== 0 && code !== null) {
        finish(() =>
          reject(new Error(`Gemini CLI exited with code ${code}\nstderr: ${stderrText}`)),
        );
        return;
      }

      finish(() =>
        resolve({
          text: parseGeminiStreamJson(raw),
          raw,
          elapsed: Date.now() - start,
        }),
      );
    });

    proc.on("error", (err) => {
      finish(() => reject(proc.pid ? stoppingCliError(err, proc) : err));
    });
  });
}
