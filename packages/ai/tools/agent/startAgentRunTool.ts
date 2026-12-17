import { selectIdentityUserId } from "identity/selectors";
import { assertPaidPlatformAgentApproval } from "../../agent/platformPaidCall";
import { assertDispatchSelectionAdmission } from "../../agent/dispatchSelectionPolicy";
import { normalizeContinueDialogId } from "./continueDialogId";
// packages/ai/tools/agent/startAgentRunTool.ts
//
// startAgentRun tool — starts a background agent run. Two modes:
//
//   - default (wait:false): Unix analogy fork + exec. Returns a runId
//     (= dialogId = threadId) immediately; control / diagnose via controlAgentRun.
//     异步派发后禁止轮询查询——不要反复调 status 等结果，用户界面已实时显示
//     每条 run 状态；wait:true 仅限三条例外（<100s 且马上要用 / 用户明确要求
//     同步 / 环境不支持终态唤醒且无并行工作），阻塞会冻结对话，见 wait 参数描述。
//   - wait:true: synchronous — subscribes the dialog SSE stream until
//     done/failed and returns the child's content directly (no runId back,
//     so there is nothing to poll), for subtasks < 100s that need the result
//     right away.
//
// Environment routing:
//   - CLI local --bg: detects ~/.nolo/runs/ + CLI context → spawn detached
//     child process (reuses CLI's agentRunControl spawnLocalBackgroundRun)
//   - Otherwise (web/RN/desktop/CLI --server): dispatches runAgentBackground
//     with waitForCompletion:false, which posts to /api/agent/run {background:true}

import { RUN_TITLE_MAX, normalizeRunTitle } from "./runTitle";
import { resolveStartAgentRunCwd } from "./agentRunCwd";
import { runAgentBackground } from "ai/agent/runAgentBackground";
import {
    HOST_EXECUTOR_UNAVAILABLE_MESSAGE,
    HOST_WRITES_CONFIRMATION_REQUIRED_MESSAGE,
} from "./runtimeKeyDispatchGuard";
import { toErrorMessage } from "core/errorMessage";
import {
    buildDelegatedTaskContent,
    calculateDelegatedPayloadMetrics,
    formatStartRunCard,
    resolveRunLabel,
    TASK_PREVIEW_MAX,
} from "./agentRunDisplayHelpers";
import { resolveToolAttributionContext } from "../memoryToolContext";
import type { ToolExecutorContext } from "../index";
import { extractCustomId } from "core/prefix";
import { checkCredentialFanout } from "./credentialFanoutGuard";
import { read, selectById } from "database/dbSlice";
import { deriveCredentialGroup } from "ai/agent/safeAgentSummary";
import { callToolApi } from "../toolApiClient";
import { AGENT_THREAD_ACTIVE_STATUSES, AGENT_THREAD_TERMINAL_STATUSES } from "agent-runtime/agentThread";
import { resolveCurrentRunRuntimeToolPolicy } from "agent-runtime/runtimeToolPolicy";
import { selectAllMsgs } from "chat/messages/messageSlice";
import {
    extractRedLineLedger,
    getActiveRedLineTargets,
    getDialogRedLineTargets,
    matchesDeniedAgentPattern,
} from "../../context/redLineLedger";
import { resolveAgentRunName } from "./agentRunName";

// Same-tab creation reservations only. Server admission remains authoritative across
// tabs/processes; this is neither a distributed lock nor workspace isolation.
type BatchFanoutEntry = {
  runId?: string;
  agentKey: string;
  credentialGroup?: string;
};
const batchFanoutRegistry = new Map<string, BatchFanoutEntry[]>();

async function refreshBatchFanout(entries: BatchFanoutEntry[], thunkApi: any): Promise<void> {
  const snapshot = entries.filter((entry) => entry.runId);
  if (!snapshot.length) return;
  // The server list defaults to terminal-inclusive. Refuse an incomplete view;
  // absence/unknown status is not evidence that a recorded run has finished.
  const response = await callToolApi(thunkApi, "/api/agent/runs/control",
    { action: "list", limit: 10000 }, { withAuth: true });
  const data = response?.data ?? response;
  if (!Array.isArray(data?.runs) || data.hasMore === true) {
    throw new Error("batch admission: live list unavailable or incomplete; retry after recovery");
  }
  for (const entry of snapshot) {
    const run = data.runs.find((run: any) => run.runId === entry.runId);
    if (!run || (!(AGENT_THREAD_ACTIVE_STATUSES as readonly string[]).includes(run.status) &&
        !(AGENT_THREAD_TERMINAL_STATUSES as readonly string[]).includes(run.status))) {
      throw new Error(`batch admission: unknown live status for ${entry.runId}; retry after recovery`);
    }
    if ((AGENT_THREAD_TERMINAL_STATUSES as readonly string[]).includes(run.status)) {
      const index = entries.indexOf(entry);
      if (index >= 0) entries.splice(index, 1);
    }
  }
}

/** 仅测试用：清空批次注册表。 */
export function __resetBatchFanoutRegistryForTests(): void {
  batchFanoutRegistry.clear();
}

/**
 * 按宿主能力裁剪后的 startAgentRun schema。
 *
 * `supportsWait:false` 用于那些**执行器根本不实现同步派发**的宿主（cli-local
 * 的 startAgentRun 执行器永远 spawn 后立即返回，从不解析 wait/resultMode）。
 * 在那里声明 wait 不是「多给一个选项」，是撒谎：模型以为自己拿到了结果，实际
 * 拿到的是一个 runId。schema 必须跟着执行器走。
 */
export function buildStartAgentRunFunctionSchema(opts?: {
    supportsWait?: boolean;
    wakeEnabled?: boolean;
    includeInstabox?: boolean;
    includeResourcePointers?: boolean;
}) {
    const supportsWait = opts?.supportsWait !== false;
    const wakeEnabled = opts?.wakeEnabled === true;
    const includeInstabox = opts?.includeInstabox === true;
    const includeResourcePointers = opts?.includeResourcePointers !== false;
    return {
    name: "startAgentRun",
    description:
        "异步派发子任务返 runId（勿轮询，控管用 controlAgentRun；同一轮应并发派发无真实依赖的多个 run；派发前查可用性，config_unresolved 重试一次；同一凭证默认允许并发，未知凭证同批 1 个或 allowUnknownCredential）。" +
        (supportsWait
            ? "先推进其它独立工作，不得阻塞其它独立工作的推进；符合下述同步等待条件时仍可使用 wait:true（急需且<100s）。"
            : wakeEnabled
                ? "终态自动通过 terminal wake 接回，先推进其它独立工作，不得阻塞其它独立工作的推进。"
                : "等终态用 controlAgentRun(wait)（若该 action 可用），先推进其它独立工作，不得阻塞其它独立工作的推进。"),
    parameters: {
        type: "object",
        properties: {
            dimension: { type: "string", enum: ["general", "design_frontend", "writing"], default: "general", description: "领域参考" },
            difficulty: { type: "string", description: "easy/normal/complex/extreme（跨档需 selectionReason）", default: "normal" },
            reasoningEffort: {
                type: "string",
                description: "推理档 low/medium/high/xhigh/max（仅本地 CLI；模型名带后缀禁传）",
            },
            selectionReason: { type: "string", description: "跨档理由" },
            agentKey: {
                type: "string",
                description: "原样照抄 listAgents/readAgent 的 agentKey（禁 name/id）；省或 'self'=自身",
            },
            task: {
                type: "string",
                description: "精简 brief（传路径:行号/commit/id，勿嵌原文）",
            },
            ...(includeResourcePointers ? {
            resourcePointers: {
                type: "array", maxItems: 16,
                description: "Server-side handoff refs ({kind,id,tenantId?,tableId?,spaceId?}, optional fields/revision; do not combine with input; does not grant access).",
                items: { type: "object", properties: {
                    ref: { type: "object" }, fields: { type: "array", items: { type: "string" } },
                    revision: { type: "string" },
                }, required: ["ref"], additionalProperties: false },
            },
            } : {}),
            input: {
                description: "仅子任务读不到的外部数据",
            },
            agentName: {
                type: "string",
                description: "展示名（省取配置 name）",
            },
            title: {
                type: "string",
                description: `必填，≤${RUN_TITLE_MAX} 字单行短标题`,
            },
            workspaceIsolation: {
                type: "string", enum: ["none", "auto"],
                description: "仅 CLI 写型：none=原地（默认）；auto=worktree/副本",
            },
            cwd: {
                type: "string",
                description: "仅 CLI 本地绝对路径（省用宿主 cwd）",
            },
            // 刻意不向模型暴露 ephemeral：AI 不需要知道这个选项，不提供即默认持久化。
            // 非持久化 run 在失败/stall/输出被截断时不会留下任何可找回的结论，而
            // review findings 与子任务产出都必须可回读——把选项藏起来比写一条
            // 「不要用它」的克制指令更可靠（2026-09-14 owner 反馈）。CLI `--ephemeral`
            // 与 server 透传保持不动，探活/烟测仍走 CLI 侧。
            // Returns previousRun evidence when available and difficultyRecheckRequired.
            // Evidence never inherits a tier or bypasses selection_reason_required.
            continueDialogId: {
                type: "string",
                description: "续跑已有 dialog（禁用于独立评审；须传原 agentKey，只有续跑才带此前对话历史，同一 agentKey 也不等于同一上下文）",
            },
            batchId: {
                type: "string",
                description: "并行归组 id（省自动生成）",
            },
            credentialGroup: {
                type: "string",
                description: "listAgents 的 credentialGroup 提示",
            },
            userApprovedPlatformCredits: { type: "boolean", description: "仅当 requiresPaidApproval=true 且用户已明确批准扣费时传 true；禁擅自自批（“继续/可以/立刻执行”不算授权）" },
            allowUnknownCredential: {
                type: "boolean",
                description: "确认凭证独立时放行未知凭证并发（默认 false）",
                default: false,
            },
            allowCredentialConcurrency: {
                type: "boolean",
                description: "false=禁同凭证并发（默认 true）",
                default: true,
            },
            readOnly: {
                type: "boolean",
                description: "true=去写/改/删留 shell（非沙箱）",
                default: false,
            },
            trackTodo: {
                type: "boolean",
                description: "记入 runtime todo（传 batchId 默认开）",
            },
            ...(supportsWait
                ? {
                      wait: {
                          type: "boolean",
                          description:
                              "true=同步等待结果并冻结对话（仅 <100s 且急用/用户要求/无并行）；默认 false 异步返回 runId。",
                          default: false,
                      },
                      resultMode: {
                          type: "string",
                          enum: ["full", "summary"],
                          default: "full",
                          description: "full=完整输出；summary=仅总结。",
                      },
                  }
                : {}),
            parentDialogId: {
                type: "string",
                description: "父 dialogId；默认当前对话。",
            },
            imagePaths: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 4, description: "本机图片绝对路径 1–4 张（PNG/JPEG/WebP/GIF，单≤2MiB/总≤8MiB，仅 CLI local+allowHostWrites）。" },
            runtimeKey: {
                type: "string",
                description: "listRuntimes 的 key（local | server | machine:<id> | docker:<id> | instabox | gcp）；云后端按 run 计费，点名即同意。",
            },
            ...(includeInstabox
                ? {
                      instaboxWorkspace: {
                          type: "string", enum: ["empty", "snapshot"],
                          description: "仅 runtimeKey=instabox 且本机 CLI；默认 empty，snapshot 须给 instaboxManifest；沙盒不兑现宿主 cwd，cwd + instabox 一律拒绝。",
                      },
                      instaboxManifest: { type: "string", description: "snapshot 的 manifest 路径；empty 不得提供。" },
                      instaboxArtifactDir: { type: "string", description: "宿主产物接收绝对路径；默认在 runs 下每次派发建独立目录。" },
                      instaboxAllowRemoteRelease: { type: "boolean", description: "显式允许远端释放；默认 false。" },
                      instaboxAllowPaid: { type: "boolean", description: "显式允许付费建机；默认 false，保留免费额度门禁。" },
                  }
                : {}),
            allowHostWrites: {
                type: "boolean",
                description: "CLI 写型派发默认宿主或 runtimeKey='local' 时须传 allowHostWrites: true（无隔离，未确认即显式拒绝）；要沙盒请显式指定 runtimeKey='docker'。",
            },
        },
        required: ["task", "title"],
    },
    };
}

/** 全集 schema：服务端 / 支持同步派发的宿主用它。 */
export const startAgentRunFunctionSchema = buildStartAgentRunFunctionSchema();

// ── cwd 校验（子 run 工作目录）──────────────────────────────────────────────
//
// 判定与文案在 agentRunCwd.ts（纯函数，CLI 执行器复用同一份）。本文件只负责
// 把「服务端派发兑现不了本地目录」这件事说清楚——不静默忽略。

/** Read-only previous-run evidence, not inherited admission or authorization.
 * Rejudge difficulty; changing models loses cache reuse. selection_reason_required is unchanged.
 * Absent historical fields stay absent (including legacy run records).
 */
export interface PreviousRunEvidence {
    difficulty?: string;
    agentKey: string;
    modelTier?: string | null;
    cacheHitRatio?: number | null;
}

export interface ContinuationRunEvidence {
    previousRun?: PreviousRunEvidence;
    difficultyRecheckRequired?: boolean;
}

interface StartAgentRunArgs {
    dimension?: string;
    difficulty?: string;
    /** 跨档选择理由（自由文本）；已知跨档时必填，只校验是否存在。 */
    selectionReason?: string;
    agentKey?: string;
    task: string;
    input?: any;
    agentName?: string;
    /** 短标题（展示用，归一化后落进 run 记录）。 */
    title?: string;
    continueDialogId?: string;
    batchId?: string;
    /** 非权威提示；Web 仅信任应用配置中的凭据 reference。 */
    credentialGroup?: string;
    /** 显式确认未知凭证并发风险后强制放行；默认 false。 */
    userApprovedPlatformCredits?: boolean;
    allowUnknownCredential?: boolean;
    /** 显式禁止同一 credentialGroup 的并发（默认允许）。 */
    allowCredentialConcurrency?: boolean;
    /** 推理档（仅本地 CLI 宿主兑现；服务端收到即显式拒绝，不静默丢弃）。 */
    reasoningEffort?: string;
    /** 只读子任务：移除写/改/删类工具，保留读与 shell；默认 false。 */
    readOnly?: boolean;
    wait?: boolean;
    /** wait=true 时控制返回内容：full=完整输出；summary=头尾截断总结。默认 full。 */
    resultMode?: "full" | "summary";
    parentDialogId?: string;
    /**
     * listRuntimes 返回的执行位置稳定 key（local / server / machine:<id> / docker:<id> / instabox | gcp）。
     * 云后端按 run 计费（instabox 免费额度、gcp 按秒），点名即表示同意在该后端执行。
     * 显式指定时该 run 只在目标位置执行；不可用一律由服务端显式报错，不静默回退。
     * 省略 = 沿用宿主默认位置。
     */
    imagePaths?: string[];
    runtimeKey?: string;
    instaboxWorkspace?: "empty" | "snapshot";
    instaboxManifest?: string;
    instaboxArtifactDir?: string;
    instaboxAllowRemoteRelease?: boolean;
    instaboxAllowPaid?: boolean;
    /**
     * 显式确认「这次 run 可以在宿主文件系统上写代码」（无隔离）。CLI 本地通道
     * 未点名 runtimeKey 的写型派发默认宿主，及显式 `runtimeKey: "local"` 时，
     * 必须声明 `allowHostWrites: true`；未确认即显式拒绝，不回落 docker。
     * 未点名的只读派发无需写入确认；readOnly 不提供文件系统只读隔离。
     */
    allowHostWrites?: boolean;
    /**
     * 子 run 的工作目录（绝对路径）。只在本地运行主机（nolo CLI）生效；
     * 本执行器（服务端后台派发）兑现不了，传了即报错，见 startAgentRunFunc。
     */
    cwd?: string;
    workspaceIsolation?: "none" | "auto";
}

/**
 * startAgentRun executor.
 *
 * Routes through runAgentBackground with waitForCompletion:wait. wait=false
 * (default) posts to /api/agent/run {background:true} and returns the runId
 * immediately (fork+exec); wait=true subscribes the dialog SSE stream and
 * resolves with the child's content (synchronous). The CLI local --bg path
 * (spawn detached) is handled separately in cliAgentRunToolExecutors; the
 * tool interface stays the same.
 */
export async function startAgentRunFunc(
    args: StartAgentRunArgs,
    thunkApi: any,
    context?: ToolExecutorContext
): Promise<{ rawData: any; displayData: string; metadata?: Record<string, unknown> }> {
    const { agentKey, task, input, agentName, batchId, wait } = args;
    const continueDialogId = normalizeContinueDialogId(args.continueDialogId);
    if (typeof task !== "string" || !task.trim()) throw new Error("startAgentRun 缺少 task");
    const title = normalizeRunTitle(args.title);
    if (!title) throw new Error(`startAgentRun 需要非空的一行标题（≤${RUN_TITLE_MAX} 字）`);
    // 执行位置 key：格式真源在服务端（runtimeTarget.ts）。这里只挡住「空 key /
    // 非字符串」——把它当默认位置派发就等于悄悄换了执行环境，宁可早失败。
    const runtimeKey = typeof args.runtimeKey === "string" ? args.runtimeKey.trim() : "";
    if (args.runtimeKey !== undefined && (typeof args.runtimeKey !== "string" || !runtimeKey)) {
        throw new Error(
            "startAgentRun 的 runtimeKey 必须是非空的 listRuntimes key（local | server | machine:<machineId> | docker:<runtimeId> | instabox | gcp）；要沿用默认位置请省略该参数"
        );
    }
    // runtimeKey:"instabox" 本身可派发：服务端云执行路径已支持建机
    // （cloudExecutionWorkload 用 callerUserId 的 INSTABOX_API_KEY 走创建合同）。
    // 只有 5 个 CLI 专属 instabox* 参数没有服务端合同：它们不能被静默丢弃，
    // 也不能回落宿主，所以在派发前显式拒绝。
    if ([args.instaboxWorkspace, args.instaboxManifest,
        args.instaboxArtifactDir, args.instaboxAllowRemoteRelease, args.instaboxAllowPaid]
        .some(value => value !== undefined)) {
        throw new Error("startAgentRun: instabox 参数（instaboxWorkspace / instaboxManifest / instaboxArtifactDir / instaboxAllowRemoteRelease / instaboxAllowPaid）仅由本机 CLI 执行器兑现；本服务端派发通道不支持，已拒绝（不会回落宿主）。runtimeKey:'instabox' 本身可派发，由服务端按 caller 的 INSTABOX_API_KEY 建机。");
    }
    const resultMode = args.resultMode ?? "full";
    if (args.imagePaths !== undefined) throw new Error("image_backend_unsupported: imagePaths currently requires the CLI host-local executor");
    const { dispatch } = thunkApi;

    // A batch id is always present on the return value. The caller may supply
    // one to group parallel runs; otherwise we mint a fresh one here so the
    // server path (runAgentBackground, which does not currently carry batchId)
    // still gives the caller a stable handle to filter on later via list.
    // The CLI local path receives the same id and persists it on the run record.
    const explicitBatchId =
        typeof batchId === "string" && batchId.trim() ? batchId.trim() : undefined;
    const effectiveBatchId =
        explicitBatchId ??
        `batch-${new Date().toISOString().replace(/[:.]/g, "-")}-${Math.random().toString(36).slice(2, 8)}`;

    const rawAgentKey = typeof agentKey === "string" ? agentKey.trim() : "";
    const attribution = resolveToolAttributionContext(thunkApi.getState(), context, {
        requireAgentKey: true, errorLabel: "无法确定 startAgentRun 归属",
    });
    const currentAgentKey = attribution.agentKey;
    const effectiveAgentKey =
        (!rawAgentKey || rawAgentKey.toLowerCase() === "self")
            ? (currentAgentKey ?? rawAgentKey)
            : rawAgentKey;

    if (!effectiveAgentKey) {
        throw new Error("startAgentRun: 缺少 agentKey 参数，且无法识别当前 Agent。");
    }
    if (!task || typeof task !== "string") {
        throw new Error("startAgentRun: 缺少有效的 task 文本描述。");
    }

    // cwd 是本机目录，本执行器经服务端后台派发（/api/agent/run），服务端 run 的
    // 文件系统由宿主决定，兑现不了这个参数。显式报错：静默忽略会让模型以为子 run
    // 已经落在目标目录，随后按错误的路径读它的产出。放在扇出注册之前——被拒的
    // 派发不该占用批次里的凭证位。
    if (args.workspaceIsolation !== undefined && args.workspaceIsolation !== "none" && args.workspaceIsolation !== "auto") {
        throw new Error("workspaceIsolation 必须为 none 或 auto");
    }
    if (args.workspaceIsolation === "auto") {
        throw new Error("startAgentRun: workspaceIsolation:auto 只在本地 CLI 宿主执行器可用；服务端不能兑现宿主目录隔离");
    }
    const requestedCwd = resolveStartAgentRunCwd(args.cwd);
    if (requestedCwd) {
        throw new Error(
            "startAgentRun: cwd 只在本地运行主机（nolo CLI）可用；本次派发经服务端后台执行，" +
                `无法把子 run 的工作目录指定为 ${requestedCwd}。请省略 cwd，或在本地 CLI 里派发。`,
        );
    }
    // reasoningEffort 同理：档位最终是本地 CLI 子进程 argv 上的 `--reasoning-effort`，
    // 服务端 run 没有 argv 可加。显式报错而不是静默丢弃——静默会让模型/用户以为档位
    // 已经生效（例如以为降过档，实际仍按高档烧成本）。
    if (args.reasoningEffort !== undefined) {
        const requestedReasoningEffort = typeof args.reasoningEffort === "string"
            ? args.reasoningEffort.trim()
            : "";
        throw new Error(
            "startAgentRun: reasoningEffort 仅本地 CLI 宿主兑现；本次派发经服务端后台执行，" +
                `无法把子 run 的推理档指定为 ${requestedReasoningEffort || String(args.reasoningEffort)}。` +
                "请省略 reasoningEffort，或在本地 CLI 里派发。",
        );
    }

    const effectiveAllowCredentialConcurrency =
        args.allowCredentialConcurrency ?? true;

    const content = buildDelegatedTaskContent(task, input);
    const payloadMetrics = calculateDelegatedPayloadMetrics(task, input, content);

    // Explicit parent override retains its existing semantics; otherwise use execution attribution.
    const explicitParentDialogId =
        typeof args.parentDialogId === "string" && args.parentDialogId.trim()
            ? (args.parentDialogId.includes("-")
                ? extractCustomId(args.parentDialogId)
                : args.parentDialogId.trim())
            : undefined;
    const parentDialogId =
        explicitParentDialogId ?? attribution.dialogId;

    // F1：`runtimeKey: "local"` = 在**宿主文件系统**上执行（不是 docker 副本）。
    // 方案 A：它由宿主进程内的**本地执行器**兑现（CLI 通道由
    // cliLocalToolExecutors 覆盖本工具；其他宿主经 thunkApi.extra 注入
    // startHostAgentRun）。两件事都必须显式：
    //   1) allowHostWrites: true（缺失即拒，绝不因为「省略 / 笔误」落到宿主）；
    //   2) 宿主真的提供宿主执行器 —— 服务端 / 浏览器宿主没有，所以服务端那条路
    //      **永远**不兑现 local（与 local_target_unsupported 同一政策）；这里提前
    //      给出可操作文案，而不是发 HTTP 再等 409。
    const hostAgentRunDispatcher =
        runtimeKey === "local"
            ? (thunkApi?.extra as { startHostAgentRun?: unknown } | undefined)?.startHostAgentRun
            : undefined;
    if (runtimeKey === "local") {
        if (args.allowHostWrites !== true) {
            throw new Error(HOST_WRITES_CONFIRMATION_REQUIRED_MESSAGE);
        }
        if (typeof hostAgentRunDispatcher !== "function") {
            throw new Error(HOST_EXECUTOR_UNAVAILABLE_MESSAGE);
        }
    }

    // Resolve identity from trusted application config/reference, never from the
    // model-supplied credentialGroup label. Missing config remains unknown.
    const state = thunkApi.getState();
    const config = state?.db ? selectById(state, effectiveAgentKey) : undefined;
    const callerConfig =
        currentAgentKey && state?.db ? selectById(state, currentAgentKey) : undefined;
    const callerIdentityUserId = selectIdentityUserId(state) || undefined;
    const contextDialogId =
        typeof (context as { dialogId?: unknown } | undefined)?.dialogId === "string"
            ? ((context as { dialogId: string }).dialogId.trim() || undefined)
            : undefined;
    const trustedLiveDialogId = attribution.dialogId ?? contextDialogId;
    const liveReduxMessages = trustedLiveDialogId ? selectAllMsgs(state, trustedLiveDialogId) : [];
    const liveReduxRedLines =
        liveReduxMessages.length > 0 ? extractRedLineLedger(liveReduxMessages as any) : undefined;
    // Never read untrusted `args.parentDialogId` for red-line policy lookup, and do not
    // overwrite `dialogRedLineTargetsMap` from `liveReduxRedLines` so pre-seeded parent-inherited
    // restrictions remain monotonic; evaluate live Redux messages alongside host-verified policy & scope.
    const contextEffectivePolicy = resolveCurrentRunRuntimeToolPolicy(context?.agentConfig as any);
    const callerEffectivePolicy = resolveCurrentRunRuntimeToolPolicy(callerConfig as any);
    const policyDeniedAgents = [
        ...(contextEffectivePolicy?.deniedAgentPatterns ?? []),
        ...(callerEffectivePolicy?.deniedAgentPatterns ?? []),
        ...(liveReduxRedLines?.deniedAgentPatterns ?? []),
        ...(getDialogRedLineTargets(attribution.dialogId, callerIdentityUserId)?.deniedAgentPatterns ?? []),
        ...(getDialogRedLineTargets(contextDialogId, callerIdentityUserId)?.deniedAgentPatterns ?? []),
        ...(getActiveRedLineTargets()?.deniedAgentPatterns ?? []),
    ];
    const matchedDeniedPattern =
        matchesDeniedAgentPattern(
            {
                agentKey: effectiveAgentKey,
                agentName: config?.name,
            },
            policyDeniedAgents,
        ) ??
        matchesDeniedAgentPattern(
            {
                agentKey: effectiveAgentKey,
                agentName: args.agentName,
            },
            policyDeniedAgents,
        );
    if (matchedDeniedPattern) {
        throw new Error(
            `startAgentRun blocked by user red-line policy: target agent "${effectiveAgentKey}" matches denied pattern "${matchedDeniedPattern}".`,
        );
    }
    const credentialGroup = deriveCredentialGroup(config?.apiKeyRef ?? config?.credentialRef)?.credentialGroup;
    // 准入闸门：已知跨档且没有 selectionReason → 在任何副作用（预约并发、起子 run、
    // 消耗 review 上下文）之前拒绝。档位按最终真实模型解析（本地 agent 记录的 model）；
    // 解析不到即未知档位，不拦（同档/未知都不拦）。
    assertPaidPlatformAgentApproval({
        agentKey: effectiveAgentKey,
        agentConfig: config,
        callerUserId: selectIdentityUserId(state),
        userApprovedPlatformCredits: args.userApprovedPlatformCredits,
    });
    let selectionCheck = assertDispatchSelectionAdmission({
        dimension: args.dimension,
        difficulty: args.difficulty,
        model: config?.model,
        selectionReason: args.selectionReason,
    });
    let entries: BatchFanoutEntry[] | undefined;
    let reservation: BatchFanoutEntry | undefined;
    if (explicitBatchId) {
        entries = batchFanoutRegistry.get(explicitBatchId);
        if (!entries) {
            entries = [];
            batchFanoutRegistry.set(explicitBatchId, entries);
        }
        // No await between check and insertion: concurrent execute calls see
        // pending reservations even while creation or live lookup is unresolved.
        const verdict = checkCredentialFanout({ active: entries, candidate: { agentKey: effectiveAgentKey, credentialGroup },
            allowUnknownCredential: args.allowUnknownCredential === true,
            allowCredentialConcurrency: effectiveAllowCredentialConcurrency });
        // Completed entries need a live refresh before they may reject a new run.
        if (!verdict.allowed && entries.some((entry) => !entry.runId)) throw new Error(verdict.message);
        reservation = { agentKey: effectiveAgentKey, credentialGroup };
        entries.push(reservation);
    }
    try {
        if (entries && reservation) {
            await refreshBatchFanout(entries, thunkApi);
            const verdict = checkCredentialFanout({ active: entries.filter((entry) => entry !== reservation),
                candidate: reservation, allowUnknownCredential: args.allowUnknownCredential === true,
                allowCredentialConcurrency: effectiveAllowCredentialConcurrency });
            if (!verdict.allowed) throw new Error(verdict.message);
        }
        const bgResult = runtimeKey === "local"
            ? await (
                  hostAgentRunDispatcher as (
                      args: Record<string, unknown>
                  ) => Promise<any>
              )({
                  agentKey: effectiveAgentKey,
                  userInput: content,
                  ...(continueDialogId
                      ? { continueDialogId, strictContinueHistory: true }
                      : { freshDialog: true }),
                  waitForCompletion: wait === true,
                  runKind: "subtask",
                  runTitle: title,
                  selectionCheck,
                  runtimeKey: "local",
                  allowHostWrites: true,
                  ...(args.readOnly === true ? { readOnly: true } : {}),
                  ...(parentDialogId ? { parentDialogId } : {}),
              })
            : await dispatch(
            runAgentBackground({
                agentKey: effectiveAgentKey,
                userInput: content,
                ...(continueDialogId ? { continueDialogId, strictContinueHistory: true } : {}),
                // wait 缺省必须归一为 false：runAgentBackground 只对
                // waitForCompletion === false 走「拿到 dialogId 立即返回」快路径，
                // undefined 会误入同步等待分支。
                waitForCompletion: wait === true,
                runKind: "subtask",
                runTitle: title,
                selectionCheck,
                ...(args.readOnly === true ? { readOnly: true } : {}),
                ...(parentDialogId ? { parentDialogId } : {}),
                ...(runtimeKey ? { runtimeKey } : {}),
            })
        ).unwrap();

        selectionCheck = bgResult.selectionCheck ?? selectionCheck;
        const contextFacts = bgResult.contextMode ? { contextMode: bgResult.contextMode, agentChanged: bgResult.agentChanged === true, ...(bgResult.contextNote ? { contextNote: bgResult.contextNote } : {}) } : {};

        const continuationEvidence: ContinuationRunEvidence = continueDialogId ? {
            difficultyRecheckRequired: true,
            ...(bgResult.previousRun ? { previousRun: bgResult.previousRun as PreviousRunEvidence } : {}),
        } : {};

        // wait=true 同步模式：直接返回子任务结果（content），不返回 runId 让
        // 调用方轮询（无 runId 可轮询，也无需 controlAgentRun）。abort 等异常
        // 路径下 content 可能缺失，兜底 ""。resultMode=summary 时对 content 做
        // 头尾截断（保留开头任务语境 + 结尾结论，省略中间）——与 callAgent 删除
        // 前的 summarizeChildContent 一致，防止长输出撑爆编排者上下文。
        if (wait === true) {
            const fullContent = bgResult.content ?? "";
            return {
                rawData:
                    resultMode === "summary" ? summarizeChildContent(fullContent) : fullContent,
                displayData: `✅ startAgentRun 同步完成，dialogId: ${bgResult.dialogId}${resultMode === "summary" ? "（summary）" : ""}`,
                metadata: {
                    payloadMetrics,
                    selectionCheck,
                    ...contextFacts,
                    ...continuationEvidence,
                },
            };
        }

        const runId = bgResult.dialogId;
        if (reservation) {
            if (typeof runId !== "string" || !runId) throw new Error("batch admission: creation returned no runId");
            reservation.runId = runId;
        }
        const status = bgResult.status ?? "pending";
        // Resolve identity at production time, not in the presentation fallback.
        const resolvedName = await resolveAgentRunName(
            effectiveAgentKey,
            [agentName, bgResult.agentName, bgResult.name],
            async (dbKey) => dispatch(read({ dbKey })).unwrap(),
        );
        // The label is the NAME layer only — the title rides its own row on
        // the card, so letting it win here would leave the identity row empty
        // (and the same holds for any machine-side use of the same function).
        const identity = { agentName: resolvedName, agentKey: effectiveAgentKey, runId };
        // A clipped copy of the task rides along so every renderer can say what
        // this run is *for*. Without it two concurrent runs are indistinguishable
        // on screen — same card, same status, different work. Clipped rather than
        // full: this is display text, and the caller already holds the original.
        const taskPreview = task.replace(/\s+/g, " ").trim().slice(0, TASK_PREVIEW_MAX);

        return {
            rawData: {
                runId,
                status,
                agentKey,
                ...contextFacts,
                ...continuationEvidence,
                // batchId is always returned — minted above when the caller didn't
                // supply one — so controlAgentRun(list, batchId=...) works on every
                // host. On the server path the id lives in the tool return; on the
                // CLI local path it is also persisted on the run record.
                batchId: effectiveBatchId,
                ...(resolvedName ? { agentName: resolvedName } : {}),
                ...(taskPreview ? { taskPreview } : {}),
                ...(title ? { title } : {}),
                payloadMetrics,
                selectionCheck,
                // 近场行动约束（与 workspaceShell 的 detach 回执同源）：
                // 同类规则在静态提示词里已重复 5 处仍会被稀释，这里放到决策点旁边。
                turnAction:
                    "This run is tracked. Do NOT end this turn to wait if any other independent authorized work remains — invoke tools for it now. End the turn only when no independent work is left.",
            },
            displayData: formatStartRunCard(resolveRunLabel(identity), status, {
                task: taskPreview,
                runId,
                ...(title ? { title } : {}),
            }),
            metadata: {
                payloadMetrics,
            },
        };
    } catch (e: any) {
        throw new Error(`startAgentRun 启动 Agent [${agentKey}] 失败: ${toErrorMessage(e)}`);
    } finally {
        // Failed create/list/check and synchronous completion never retain a slot.
        if (entries && reservation && !reservation.runId) {
            const index = entries.indexOf(reservation);
            if (index >= 0) entries.splice(index, 1);
        }
    }
}

// ── resultMode=summary 截断（恢复 callAgent 删除前的 summarizeChildContent）──

/** summary 截断阈值：保留开头 SUMMARY_HEAD_CHARS 字符 + 结尾 SUMMARY_TAIL_CHARS 字符。 */
const SUMMARY_HEAD_CHARS = 1500;
const SUMMARY_TAIL_CHARS = 500;
/** 触发截断的最小长度（避免截断很短的输出）。 */
const SUMMARY_MIN_LENGTH_THRESHOLD = SUMMARY_HEAD_CHARS + SUMMARY_TAIL_CHARS + 50;

/**
 * 把子 Agent 的完整输出截成给编排者的摘要：开头 + 结尾 + 中间省略标记。
 * 保留开头（任务语境）和结尾（结论），省掉冗长的中间过程。
 */
function summarizeChildContent(text: string): string {
    if (text.length <= SUMMARY_MIN_LENGTH_THRESHOLD) return text;
    return `${text.slice(0, SUMMARY_HEAD_CHARS)}\n\n…（中间部分已省略，resultMode=full 可看完整输出）…\n\n${text.slice(-SUMMARY_TAIL_CHARS)}`;
}
