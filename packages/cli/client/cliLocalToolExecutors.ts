import { type McpApprovalHost } from "../mcp/mcpApprovalTransport";
import type { PlanningCaller } from "../../ai/agent/agentDiscovery";
import { registerLocalShellLifecycle } from "../../agent-runtime/localToolPolicy";
import { withBrowserShellApproval } from "./browserShellApprovalHost";
import type { AgentSkillConfigSource } from "../../ai/tools/agentSkillConfig";
import type { AgentRuntimeToolResult } from "../../agent-runtime/hostAdapter";
import type { ShellApprovalHost } from "./originShellApprovalTransport";
/**
 * Local tool executor assembly for CLI local runtime.
 *
 * Extracted from localRuntimeAdapter.ts. Aggregates workspace tools, server
 * platform tools, CLI workspace tools, x-post/xhs bridges, and ask_user
 * into a single executor map.
 *
 * Direct imports replace lazy ensureHeavyCliLocalRuntimeModules indirection.
 */
import type { EnvLike } from "./localRuntimeHelpers";
import type { CollapsedPasteStore } from "core/collapsedPaste";
import {
  filterRetainedLedgerRecords,
  isLineRangeCovered,
  type LedgerEntry,
  type LedgerRecord,
} from "core/readRangeLedger";
import { resolveHistoricalToolContentCap } from "../../ai/agent/toolOutputPolicy";
import type { CliFetchImpl } from "../cliFetch";
import type { PermissionRequest } from "../../agent-runtime/actionGate";
import {
  createLocalWorkspaceToolExecutors,
} from "../../agent-runtime/localWorkspaceTools";
import {
  buildLoadSkillExecutor,
  buildNoloWorkspaceCliToolExecutors,
  type InProcessDialogStore,
} from "../../agent-runtime/noloWorkspaceTools.node";
import {
  noloPositiveIntegerString,
  noloStringArg,
  parseNoloWorkspaceToolArguments,
} from "../../agent-runtime/noloWorkspaceTools";
import { loadLocalRunChildDialogIds } from "../tui/localRunChildDialogIds";
import { resolveLocalUserId } from "./cliAgentConfigHelpers";
import { readXPostFunc } from "../../ai/tools/readXPostTool";
import { validateAskChoiceInput } from "../../ai/tools/uiAskChoiceTool";
import { readXhsProfileFunc } from "../../ai/tools/readXhsProfileTool";
import type {
  UserChoiceOption,
  UserChoiceRequest,
  UserChoiceResult,
  CliLocalRuntimeDb,
} from "./localRuntimeAdapterTypes";
import type { HybridRecordStore } from "./hybridRecordStore";
import { buildServerPlatformToolExecutors } from "./cliServerPlatformToolExecutors";
import { buildCliRemoteSkillLayers } from "./remoteSkillLayers";
import {
  createCliControlAgentRunExecutor,
  createCliStartAgentRunExecutor,
} from "./cliAgentRunToolExecutors";
import type { ChromeConnectorClient } from "../../desktop-chrome-connector/chromeConnector";
import { buildCliChromeConnectorToolExecutors } from "./cliChromeConnectorToolExecutors";
import type { HostApprovalRenderer } from "./hostApprovalFlow";

export type ReadToolFn = (
  args: Record<string, unknown>,
  opts?: unknown,
) => Promise<{ rawData: unknown; displayData?: string }>;

export type LocalCliExecutor = (
  provider: string,
  prompt: string,
  options: { workspaceRoot: string; env: EnvLike },
) => Promise<{ content: string; stopReason?: string; usage?: unknown }>;

const MAX_PASTED_TEXT_LINES_PER_READ = 200;
// An explicit endLine may exceed the paging cap by this margin, so a slightly
// over-one-page paste (e.g. 210 lines requested as 1-210) is delivered by a
// single call instead of forcing a tail-fetching second read.
const PASTED_TEXT_EXPLICIT_OVERSHOOT_LINES = 20;
// A single explicit call is always honored in full up to this many lines
// (paging cap + overshoot margin). Used to size the parallel-fetch hint:
// segments at or below this length never need a second tail-fetching read.
const FULLY_DELIVERED_SEGMENT_LINES =
  MAX_PASTED_TEXT_LINES_PER_READ + PASTED_TEXT_EXPLICIT_OVERSHOOT_LINES;
const PASTE_LEDGER_MAX_RECORDS = 64;

export function createReadPastedTextExecutor(store: CollapsedPasteStore) {
  // Read ledger: ranges fully delivered this session. A repeated read whose
  // request is covered by still-in-context deliveries answers with a short
  // notice instead of resending (force:true overrides). Only deliveries small
  // enough to survive historical projection are treated as still in context —
  // see resolveHistoricalToolContentCap.
  const ledger = new Map<number, LedgerEntry>();
  return async (call: any) => {
    let parsed: Record<string, unknown> = {};
    try {
      const value = JSON.parse(call.arguments || "{}");
      if (value && typeof value === "object") parsed = value;
    } catch {
      return {
        content: "readPastedText requires a JSON object with pasteId.",
        metadata: { error: true, code: "invalid_arguments" },
      };
    }
    const pasteId = Number(parsed.pasteId);
    if (!Number.isInteger(pasteId) || pasteId < 1) {
      return {
        content: "readPastedText requires a positive integer pasteId.",
        metadata: { error: true, code: "invalid_paste_id" },
      };
    }
    const text = store.items.get(pasteId);
    if (text === undefined) {
      return {
        content: `pasted text #${pasteId} is no longer available in this TUI turn.`,
        metadata: { error: true, code: "paste_not_found", pasteId },
      };
    }
    const force = parsed.force === true;

    const lines = text.split("\n");
    const fingerprint = `${lines.length}:${text.length}`;
    const requestedStart = Number(parsed.startLine);
    const requestedEnd = Number(parsed.endLine);
    const startLine = Number.isInteger(requestedStart) && requestedStart > 0
      ? Math.min(requestedStart, lines.length)
      : 1;
    const explicitEnd = Number.isInteger(requestedEnd) && requestedEnd >= startLine
      ? requestedEnd
      : undefined;
    const defaultEnd = startLine + MAX_PASTED_TEXT_LINES_PER_READ - 1;
    const endLine = Math.min(
      lines.length,
      explicitEnd ?? defaultEnd,
      defaultEnd + (explicitEnd !== undefined ? PASTED_TEXT_EXPLICIT_OVERSHOOT_LINES : 0),
    );

    let entry = ledger.get(pasteId);
    if (entry && entry.fingerprint !== fingerprint) {
      entry = undefined;
      ledger.delete(pasteId);
    }
    if (!force && entry) {
      const retainedCap = resolveHistoricalToolContentCap("readPastedText", 0);
      const retained = filterRetainedLedgerRecords(entry.records, retainedCap);
      if (retained.length > 0 && isLineRangeCovered({ startLine, endLine }, retained)) {
        return {
          content:
            `[readPastedText] paste #${pasteId} lines ${startLine}-${endLine} were already ` +
            "delivered earlier in this session and remain in context; not resending. " +
            "Pass force:true to refetch.",
          metadata: {
            pasteId,
            startLine,
            endLine,
            totalLines: lines.length,
            deduped: true,
            source: "tui-paste-store",
          },
        };
      }
    }

    const delivered = lines.slice(startLine - 1, endLine).join("\n");
    // Footer only when we cut the request short (paging cap or explicit
    // overshoot margin): it carries the exact next startLine so follow-up
    // pages never overlap or guess.
    // No continuation footer at EOF — "continue with startLine=N+1" past the
    // last line would be misleading.
    const clamped = explicitEnd !== undefined && endLine < explicitEnd && endLine < lines.length;
    const paged = explicitEnd === undefined && endLine < lines.length;
    const needsFooter = clamped || paged;
    const nextStartLine = endLine + 1;
    const remainingLines = lines.length - endLine;
    // When more than one fully-deliverable segment remains, the footer also
    // spells out parallel range examples so a caller can fetch everything in
    // one turn instead of paging serially, one round-trip at a time.
    const footer = !needsFooter
      ? undefined
      : remainingLines <= FULLY_DELIVERED_SEGMENT_LINES
        ? `[readPastedText: returned lines ${startLine}-${endLine} of ${lines.length}. Continue with startLine=${nextStartLine}.]`
        : (() => {
            const firstEnd = Math.min(
              nextStartLine + FULLY_DELIVERED_SEGMENT_LINES - 1,
              lines.length,
            );
            const secondStart = firstEnd + 1;
            const secondEnd = Math.min(secondStart + FULLY_DELIVERED_SEGMENT_LINES - 1, lines.length);
            return (
              `[readPastedText: returned lines ${startLine}-${endLine} of ${lines.length}. ` +
              `Continue with startLine=${nextStartLine}, or fetch the remaining ${remainingLines} lines ` +
              `in one turn with parallel calls (e.g. ${nextStartLine}-${firstEnd}, ${secondStart}-${secondEnd})]`
            );
          })();
    const content = needsFooter ? `${delivered}\n${footer}` : delivered;

    const metadata = {
      pasteId,
      startLine,
      endLine,
      totalLines: lines.length,
      totalChars: text.length,
      truncated: endLine < lines.length,
      // Continuation pointer whenever more content exists, even when an
      // explicit request was honored in full — the schema contract says a
      // truncated read advertises the exact next startLine.
      ...(endLine < lines.length
        ? { nextStartLine: endLine + 1, remainingLines: lines.length - endLine }
        : {}),
      source: "tui-paste-store",
    };
    // Provider-facing historical messages carry a bounded metadata suffix
    // (projectToolContentForProvider), so record content + suffix length —
    // the same conservative units as readFile's ledger.
    const persistedChars =
      content.length +
      "\n\n[tool metadata]\n".length +
      JSON.stringify(metadata).length;
    const records = entry?.records ?? [];
    records.push({ startLine, endLine, chars: persistedChars });
    ledger.set(pasteId, {
      fingerprint,
      records: records.slice(-PASTE_LEDGER_MAX_RECORDS),
    });

    return { content, metadata };
  };
}

/**
 * 派发执行器需要的解析器透传白名单。抽成纯函数是为了让「漏转发」可被单测
 * 锁住——这类遗漏不会报错，只会让并发守卫 / 绑定判定 / 展示名静默降级。
 */
export function pickAgentRunResolverDeps(args: {
  resolveAgentCredentialGroup?: (agentKey: string) => Promise<string | undefined>;
  dialogExistsForCurrentUser?: (dialogId: string) => Promise<boolean | { primaryAgentKey?: unknown }>;
  resolveAgentImageSupport?: (agentKey: string) => Promise<boolean>;
  resolveAgentModel?: (agentKey: string) => Promise<string | undefined>;
  resolveAgentRequiresPaidApproval?: (agentKey: string) => Promise<boolean | undefined>;
  resolveAgentExists?: (agentKey: string) => Promise<{ exists: boolean; name?: string }>;
  resolveAgentDisplayName?: (agentKey: string) => Promise<string | undefined>;
  resolveAgentRuntimeBindingMachineId?: (agentKey: string) => Promise<string | undefined>;
  resolveLocalMachineId?: () => Promise<string | undefined>;
  /** 推理档自动联动的输入（真实 provider + 显式 reasoning_effort）；缺省即 fail-closed。 */
  resolveAgentReasoningProfile?: (
    agentKey: string
  ) => Promise<{ provider?: string; reasoningEffort?: string } | undefined>;
}) {
  return {
    ...(args.resolveAgentCredentialGroup
      ? { resolveAgentCredentialGroup: args.resolveAgentCredentialGroup }
      : {}),
    ...(args.dialogExistsForCurrentUser ? { dialogExistsForCurrentUser: args.dialogExistsForCurrentUser } : {}),
    ...(args.resolveAgentImageSupport ? { resolveAgentImageSupport: args.resolveAgentImageSupport } : {}),
    ...(args.resolveAgentModel ? { resolveAgentModel: args.resolveAgentModel } : {}),
    ...(args.resolveAgentRequiresPaidApproval ? { resolveAgentRequiresPaidApproval: args.resolveAgentRequiresPaidApproval } : {}),
    ...(args.resolveAgentExists
      ? { resolveAgentExists: args.resolveAgentExists }
      : {}),
    ...(args.resolveAgentDisplayName
      ? { resolveAgentDisplayName: args.resolveAgentDisplayName }
      : {}),
    ...(args.resolveAgentRuntimeBindingMachineId
      ? { resolveAgentRuntimeBindingMachineId: args.resolveAgentRuntimeBindingMachineId }
      : {}),
    ...(args.resolveLocalMachineId ? { resolveLocalMachineId: args.resolveLocalMachineId } : {}),
    ...(args.resolveAgentReasoningProfile
      ? { resolveAgentReasoningProfile: args.resolveAgentReasoningProfile }
      : {}),
  };
}

export function buildCliWorkspaceToolExecutors(args: {
  planningCaller?: PlanningCaller;
  env: EnvLike;
  cliEntrypoint?: string;
  /** 惰性本地 store（与 readDialog 共用同一条注入）。 */
  resolveDialogStore?: () => Promise<InProcessDialogStore | undefined>;
  /** 本机 run 子对话 id 集合解析器（默认读 ~/.nolo/runs）。 */
  resolveLocalChildDialogIds?: () => ReadonlySet<string>;
}) {
  const resolveDialogStore = args.resolveDialogStore;
  return buildNoloWorkspaceCliToolExecutors({
    cliEntrypoint: args.cliEntrypoint ?? process.argv[1] ?? "",
    env: args.env,
    metadataKind: "cliWorkspaceTool",
    planningCaller: args.planningCaller,
    // 只放开 readDialog（本机独占对话）的进程内直读；listDialogs 一律保持
    // 权威跨端合并路径——本地库只是缓存，抢答会静默漏掉 Web/手机端新对话。
    ...(resolveDialogStore
      ? {
          resolveDialogStore,
          resolveCurrentUserId: () => resolveLocalUserId(args.env),
          resolveLocalChildDialogIds:
            args.resolveLocalChildDialogIds ?? (() => loadLocalRunChildDialogIds({ env: args.env })),
        }
      : {}),
  });
}

export function buildLocalToolExecutors(args: {
  planningCaller?: PlanningCaller;
  /** Current agent policy supplied by the host, not by model tool arguments. */
  agentSkillSource?: AgentSkillConfigSource | null;
  resolveAgentSkillSource?: () => Promise<AgentSkillConfigSource | null>;
  workspaceRoot: string;
  toolNames?: readonly string[];
  sourceParentDialogId?: string;
  shellApprovalHostForAgent?: (agentKey: string) => Promise<ShellApprovalHost | undefined>;
  mcpApprovalHostForAgent?: (agentKey: string) => Promise<McpApprovalHost | undefined>;
  env: EnvLike;
  fetchImpl: CliFetchImpl;
  localToolExecutors?: Record<
    string,
    (call: any) => Promise<AgentRuntimeToolResult>
  >;
  readXPost?: ReadToolFn;
  readXhsProfile?: ReadToolFn;
  commandTimeoutMs?: number;
  commandOutputLimit?: number;
  deniedEnvVars?: readonly string[];
  deniedAgentPatterns?: readonly string[];
  /** Reused for external-file-access prompts (same PermissionRequest shape). */
  confirmDestructiveAction?: (request: PermissionRequest) => Promise<import("../../agent-runtime/actionGate").HostConfirmDecision>;
  /** Interactive choice dialog for ask_user; absent in headless/CI mode. */
  requestUserChoice?: (request: UserChoiceRequest) => Promise<UserChoiceResult>;
  pastedTextStore?: CollapsedPasteStore;
  /** CLI entrypoint path (for re-launching workspace tools). */
  cliEntrypoint?: string;
  /**
   * 惰性本地 store（HybridRecordStore 形态）。注入后 readDialog 对本机独占
   * 对话走进程内直连，零子进程；其余情况（含 listDialogs）仍走 CLI 桥。
   */
  resolveDialogStore?: () => Promise<InProcessDialogStore | undefined>;
  /** 本机 run 子对话 id 集合（判定「本机独占对话」用）；缺省读 ~/.nolo/runs。 */
  resolveLocalChildDialogIds?: () => ReadonlySet<string>;
  /**
   * 解析候选 agent 的 credentialGroup（并发扇出守卫用，见
   * cliAgentRunToolExecutors.assertCredentialFanoutAllowed）。
   */
  resolveAgentName?: (agentKey: string) => Promise<string | undefined>;
  resolveAgentCredentialGroup?: (agentKey: string) => Promise<string | undefined>;
  /**
   * 解析候选 agent 的 `runtimeBinding.machineId`（F3：binding 参与派发判定）。
   * 缺省 / 返回空 = 绑定信息未知。
   */
  resolveAgentRuntimeBindingMachineId?: (agentKey: string) => Promise<string | undefined>;
  /** 解析候选 agent 的展示名（调用方只给 agentKey 时回填 run 记录的 agentName）。 */
  dialogExistsForCurrentUser?: (dialogId: string) => Promise<boolean | { primaryAgentKey?: unknown }>;
  resolveAgentImageSupport?: (agentKey: string) => Promise<boolean>;
  resolveAgentModel?: (agentKey: string) => Promise<string | undefined>;
  resolveAgentRequiresPaidApproval?: (agentKey: string) => Promise<boolean | undefined>;
  resolveAgentExists?: (agentKey: string) => Promise<{ exists: boolean; name?: string }>;
  resolveAgentDisplayName?: (agentKey: string) => Promise<string | undefined>;
  /** 推理档自动联动的输入（真实 provider + 显式 reasoning_effort）；缺省即 fail-closed。 */
  resolveAgentReasoningProfile?: (
    agentKey: string
  ) => Promise<{ provider?: string; reasoningEffort?: string } | undefined>;
  /** 本机 machineId（判定「绑定机就是本机」用；未知 → binding 判定 fail-closed）。 */
  resolveLocalMachineId?: () => Promise<string | undefined>;
  /** Current executing agent key; used for memory policy. */
  agentKey?: string | null;
  /**
   * Nolo Chrome connector client behind the `chrome_*` executors (tests / alternate transports).
   * Absent: a verified client is created lazily on the first chrome_* call.
   */
  chromeConnectorClient?: ChromeConnectorClient;
  /**
   * Dedicated host approval renderer for browser actions (connector tools + shell child bridge).
   * Absent: reads the process-level `getHostApprovalRenderer()`; never falls back to askChoice.
   */
  hostApprovalRenderer?: HostApprovalRenderer;
}) {
  const executors = {
    ...createLocalWorkspaceToolExecutors({
      workspaceRoot: args.workspaceRoot,
      commandTimeoutMs: args.commandTimeoutMs,
      commandOutputLimit: args.commandOutputLimit,
      ...(args.deniedEnvVars && args.deniedEnvVars.length > 0
        ? { deniedEnvVars: [...args.deniedEnvVars] }
        : {}),
      ...(args.confirmDestructiveAction
        ? {
            // 边界换算：文件访问确认只关心「批没批」，宿主代执行（hostResult）
            // 由 execShell 的 capability 通道消费。类型仍取共享契约，不另写 union。
            confirmExternalFileAccess: async (request: PermissionRequest) => {
              const decision = await args.confirmDestructiveAction!(request);
              return typeof decision === "boolean" ? decision : decision.approved === true;
            },
          }
        : {}),
    }),
    ...buildServerPlatformToolExecutors({
      env: args.env,
      fetchImpl: args.fetchImpl,
      agentKey: args.agentKey,
      ...(Array.isArray(args.toolNames)
        ? {
            allowedMemoryActions: [
              ...(args.toolNames.includes("queryMemory") ? (["query"] as const) : []),
              ...(args.toolNames.includes("rememberMemory") ? (["remember"] as const) : []),
              ...(args.toolNames.includes("deleteMemory") ? (["delete"] as const) : []),
            ],
          }
        : {}),
    }),
    ...buildCliWorkspaceToolExecutors({
      planningCaller: args.planningCaller,
      env: args.env,
      cliEntrypoint: args.cliEntrypoint,
      ...(args.resolveDialogStore ? { resolveDialogStore: args.resolveDialogStore } : {}),
      ...(args.resolveLocalChildDialogIds
        ? { resolveLocalChildDialogIds: args.resolveLocalChildDialogIds }
        : {}),
    }),
    // loadSkill resolves SKILL.md from the agent's workspace root (local-fs,
    // no `nolo` CLI subcommand), so it is wired here instead of inside
    // buildCliWorkspaceToolExecutors.
    // REV-001：有服务端身份时注入真实的 Space / Personal 远端层；
    // 无 serverUrl/authToken（本地模式、未登录）时为空对象 → 只用 Project + Builtin。
    loadSkill: buildLoadSkillExecutor({
      cwd: args.workspaceRoot,
      agentSkillSource: args.agentSkillSource,
      resolveAgentSkillSource: args.resolveAgentSkillSource,
      remoteSkillLayers: buildCliRemoteSkillLayers({
        env: args.env,
        fetchImpl: args.fetchImpl,
      }),
    }),
    read_x_post: async (call: any) => {
      const parsedArgs = (() => {
        try {
          return JSON.parse(call.arguments || "{}");
        } catch {
          return {};
        }
      })();
      const result = await (args.readXPost ?? readXPostFunc)(parsedArgs, undefined);
      return {
        content: JSON.stringify(result.rawData),
        metadata: {
          xPostLocalBridge: true,
          displayData: result.displayData,
        },
      };
    },
    read_xhs_profile: async (call: any) => {
      const parsedArgs = (() => {
        try {
          return JSON.parse(call.arguments || "{}");
        } catch {
          return {};
        }
      })();
      const result = await (args.readXhsProfile ?? readXhsProfileFunc)(
        parsedArgs,
        undefined,
      );
      return {
        content: JSON.stringify(result.rawData),
        metadata: {
          xhsLocalBridge: true,
          displayData: result.displayData,
        },
      };
    },
    ask_user: async (call: any) => {
      const parsedArgs = (() => {
        try {
          return JSON.parse(call.arguments || "{}");
        } catch {
          return {};
        }
      })();
      // 校验必须在任何字段解引用之前：CLI 自己解析 arguments、不经过共享
      // executor，漏这一步就留了一条绕过校验的路径。
      const invalidChoiceInput = validateAskChoiceInput(parsedArgs);
      if (invalidChoiceInput) {
        return {
          content: JSON.stringify({
            error: "ask_user",
            detail: invalidChoiceInput,
          }),
          metadata: { uiAskChoice: true, error: true },
        };
      }
      const question = String(parsedArgs.question ?? "").trim();
      const choices = Array.isArray(parsedArgs.choices) ? parsedArgs.choices : [];
      const questions = Array.isArray(parsedArgs.questions) ? parsedArgs.questions : undefined;
      const blocking = parsedArgs.blocking !== false;

      // Validate: need either questions[] or question+choices
      const hasQuestions = questions && questions.length > 0;
      if (!hasQuestions && (!question || choices.length === 0)) {
        return {
          content: JSON.stringify({
            error: "ask_user",
            detail: "ask_user 需要 question+choices 或 questions。",
          }),
          metadata: { uiAskChoice: true, error: true },
        };
      }

      // Interactive TUI: show an arrow-key select dialog docked above the
      // composer and resolve the user's pick into the next userMessage.
      // Headless / non-TTY / no-callback: fall back to the raw JSON payload so
      // the toolOutput renderer can print a numbered text menu.
      if (args.requestUserChoice) {
        try {
          const result = await args.requestUserChoice({
            question: hasQuestions ? questions[0].question : question,
            choices: hasQuestions ? questions[0].choices : choices,
            blocking,
            ...(hasQuestions ? { questions } : {}),
          });
          if (result.kind === "multi-submitted") {
            return {
              content: JSON.stringify({
                type: "ask_user",
                question,
                choices,
                blocking,
                ...(hasQuestions ? { questions } : {}),
                answers: result.answers,
                selected: {
                  label: result.answers.map(a => a.userMessage).join(", "),
                  userMessage: result.userMessage,
                },
              }),
              metadata: { uiAskChoice: true, resolved: true },
            };
          }
          if (result.kind === "selected") {
            return {
              content: JSON.stringify({
                type: "ask_user",
                question,
                choices,
                blocking,
                ...(hasQuestions ? { questions } : {}),
                selected: {
                  label: result.label,
                  userMessage: result.userMessage,
                },
              }),
              metadata: { uiAskChoice: true, resolved: true },
            };
          }
          // Cancelled: tell the model the user declined to choose, so it can
          // either ask differently or proceed with its own best judgement.
          return {
            content: JSON.stringify({
              type: "ask_user",
              question,
              choices,
              blocking,
              ...(hasQuestions ? { questions } : {}),
              selected: { label: "", userMessage: "" },
              cancelled: true,
            }),
            metadata: { uiAskChoice: true, resolved: true, cancelled: true },
          };
        } catch {
          // Dialog failed (e.g. non-TTY despite a callback being wired);
          // fall through to the non-interactive payload below.
        }
      }
      return {
        content: JSON.stringify({
          type: "ask_user",
          question,
          choices,
          blocking,
          ...(hasQuestions ? { questions } : {}),
        }),
        metadata: { uiAskChoice: true },
      };
    },
    // typed review executor（requestTaskReview / recordTaskReviewDecision）已移除；
    // 这两个工具随之从工具面消失（2026-11-15 owner 决定放弃 typed review）。
    // agent-orchestration 能力包：startAgentRun / controlAgentRun 本地 --bg 执行器
    // （复用 ~/.nolo/runs/ 注册表，MED-1 修复）。
    startAgentRun: createCliStartAgentRunExecutor({
      source: { parentDialogId: args.sourceParentDialogId, agentKey: args.agentKey },
      ...(args.deniedEnvVars && args.deniedEnvVars.length > 0
        ? { deniedEnvVars: [...args.deniedEnvVars] }
        : {}),
      ...(args.deniedAgentPatterns && args.deniedAgentPatterns.length > 0
        ? { deniedAgentPatterns: [...args.deniedAgentPatterns] }
        : {}),
      shellApprovalHostForAgent: args.shellApprovalHostForAgent,
      mcpApprovalHostForAgent: args.mcpApprovalHostForAgent,
      ...pickAgentRunResolverDeps(args),
      // α：展示名回读器——resolveAgentRunName 的读取来源（显式 agentName 优先，绝不覆盖）。
      resolveAgentName: args.resolveAgentName,
      env: args.env,
      cliEntrypoint: args.cliEntrypoint,
      cwd: args.workspaceRoot,
      currentAgentKey: args.agentKey,
    }),
    controlAgentRun: createCliControlAgentRunExecutor({
      source: { parentDialogId: args.sourceParentDialogId, agentKey: args.agentKey },
      // 终态续跑（append）要按原 run 的 difficulty 重新算档，因此与 startAgentRun
      // 共用同一套可信解析器：漏转发会让续跑静默掉回记录默认档。
      ...pickAgentRunResolverDeps(args),
      // 派发者身份同样只由宿主注入（controlAgentRun 触发的续跑也要落 callerAgentKey）。
      currentAgentKey: args.agentKey,
      shellApprovalHostForAgent: args.shellApprovalHostForAgent,
      mcpApprovalHostForAgent: args.mcpApprovalHostForAgent,
      cwd: args.workspaceRoot,
      cliEntrypoint: args.cliEntrypoint,
      env: args.env,
    }),
    ...(args.pastedTextStore
      ? { readPastedText: createReadPastedTextExecutor(args.pastedTextStore) }
      : {}),
    // Nolo Browser Connector: the CLI drives the user's real Chrome through the same verified
    // client + executor as the desktop runtime (before this, every chrome_* call answered
    // "only executable in the Nolo desktop local runtime").
    ...buildCliChromeConnectorToolExecutors({
      ...(args.chromeConnectorClient ? { client: args.chromeConnectorClient } : {}),
      ...(args.hostApprovalRenderer ? { awaitHostApproval: args.hostApprovalRenderer } : {}),
    }),
    ...(args.localToolExecutors ?? {}),
  };
  const execShell = executors.execShell;
  const lifecycle = (run: () => Promise<AgentRuntimeToolResult>, signal?: AbortSignal) => withBrowserShellApproval({
    awaitHostApproval: args.hostApprovalRenderer, client: args.chromeConnectorClient, signal,
  }, run);
  executors.execShell = (call: any, opts?: any) => lifecycle(() => execShell(call, opts), opts?.abortSignal);
  registerLocalShellLifecycle(executors.execShell, lifecycle);
  return executors;
}
