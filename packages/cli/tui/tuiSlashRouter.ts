import { hasLiveShellApprovalHosts } from "../client/originShellApprovalTransport";
import { runBelongsToDialog } from "./runDialogScope";
import { getProcessRegistry } from "../../agent-runtime/processRegistry";
import { getRestartBlocker, hasRestartBlockingRuns, isRestartSupported } from "./tuiRestart";
import { listRunRecords } from "../agentRunControl";
// ── S5 迁移：runSubmittedLine 的 slash 命令 bus 分发已从 readlineWorkspace.ts
// 原样迁入本模块。handleTuiInput（解析 + 路由，产出 action）仍在
// sessionDispatch.ts 不动；本模块承接的是 readlineWorkspace 侧的「命令后执行
// 编排」：按 action 类型分发到 /clear /new /compact /self-update /theme-refresh
// /pick-* /copy-* /! shell /chat 等分支，覆盖 emitCommandOutput、历史写入、
// exit 处理等。函数体为逐行搬移，仅把闭包可变绑定（state / buffer / cursorPos /
// fixedInput）改写为 host 上的 getter/setter 直通（S2 模式可变引用语义，禁止
// 快照），分支顺序、输出文本、错误处理路径零改动。
// 依赖方向单向：本模块 → tuiTurnRunner / session / tuiHistory 等叶子模块；
// 本模块禁止回指 readlineWorkspace.ts。
import { loadAgentCatalog } from "./agentCatalog";
import { resolveAgentSwitchTarget } from "./agentPicker";
import type { CliFetchImpl } from "../cliFetch";
import { collectConversationTurns } from "./conversationLinks";
import { handleTuiInput, applyAgentSwitchState, type TuiState } from "./session";
import { resolveTuiIdentityEnv } from "./learnPrompt";
import {
  ensureChatQueueBinding,
  isInteractiveInput,
  runOneAgentTurn,
  type AgentTurnContext,
  type SelfUpdater,
  type WorkspaceOptions,
} from "./tuiTurnRunner";
import type { LocalAgentActionGate } from "../../agent-runtime/localLoop";
import type { PermissionRequest } from "../../agent-runtime/actionGate";
import { runTaskSlashCommand, type TaskActionView } from "./taskActions";
import type { AgentRuntimeToolResult } from "../agentRuntimeLocal";
import { resolvePlatformAuthToken } from "../../agent-runtime/providerResolution";
import { deleteDbRecord } from "../agentRecordHelpers";
import {
  resolveAgentContextWindow,
  resolveAgentModelIdentity,
} from "../client/tokenUsage";
import { estimateDefaultCliContextTokens } from "../client/estimateCliContext";
import { TUI_RESPONSE_VIEWPORT } from "./responseViewport";
import { compactDialog } from "../client/compactDialog";
import {
  saveProfileLocale,
} from "../client/profileConfig";
import { persistPermissionGrantChanges } from "./permissionGrantPersist";
import { setMathRenderingEnabled } from "../client/mathText";
import { readPipeText, spawnProcess } from "../processSpawn";
import {
  clearCollapsedPasteStore,
  type CollapsedPasteStore,
} from "../../core/collapsedPaste";
import { toErrorMessage } from "core/errorMessage";
import { getCliInstallChannel, probeCliUpdate } from "../updateCommands";
import { t } from "./i18n";
import { detectGitStatusAsync } from "./gitStatus";
import {
  MAX_TUI_HISTORY_TURNS,
  resetHistoryFrameDiffCache,
  type TurnHistory,
} from "./tuiHistory";
import { formatAgentSwitchMessage, runAgentPicker } from "./agentPicker";
import { runTuiLogin, type TuiLoginOutcome } from "./tuiLogin";
import { runTuiAuth } from "./tuiAuth";
import { runSelectDialog } from "./selectDialog";
import { renderDialogTitle } from "./dialogFrame";
import { loadDialogHistoryForDisplay, runDialogPicker } from "./dialogPicker";
import { mergeAttachedImages, resolveAttachmentImageUrls } from "./pasteImage";
import { transcribeMediaFile, formatTranscriptForModel, describeMediaError } from "./mediaAttachment";
import { createTrimRequester, resolveTranscribeTrim } from "./transcribePreflight";
import { readClipboardImage } from "./clipboardImage";
import type { ClipboardPasteSource } from "./pasteFlow";
import { themeText, applyDetectedBackground } from "./theme";
import { detectTerminalBackground, resetPtyxisCanvasCache } from "./detectBackground";
import { resolveCliColorEnabled } from "../client/terminalStyles";
import {
  enterAltScreen,
  leaveAltScreen,
  type FixedInputController,
} from "./tuiRawInput";
import type { DialogHost } from "./dialogHost";
import { clearCliLocalRuntimePreparedAgentCache } from "../client/localRuntimeAdapter";

/**
 * slash 分发的宿主依赖。`state` 在 runTuiWorkspace 作用域内是可变 let 绑定
 * （分支内反复以 `state = { ...state, ... }` 折叠状态回写），必须以
 * getter/setter 直通保持可变引用语义；`buffer` / `cursorPos` / `fixedInput`
 * 为只读直通（分支内仅读取并以 fixedInput.repaint 重绘 composer）。
 * `installAltScreenRestoreHandlers` 是 readlineWorkspace 的模块级导出，为避免
 * 反向依赖经 host 注入。
 */
export interface SlashDispatchHost {
  state: TuiState;
  readonly buffer: string;
  readonly cursorPos: number;
  readonly fixedInput: FixedInputController;

  readonly history: TurnHistory;
  readonly pasteStore: CollapsedPasteStore;
  readonly dialogHost: DialogHost;
  readonly input: NodeJS.ReadableStream;
  readonly output: NodeJS.WritableStream;
  readonly options: WorkspaceOptions;
  readonly taskEnv?: Record<string, string | undefined>;
  readonly confirmTaskStop?: (view: TaskActionView) => Promise<boolean>;
  readonly fetchImpl: typeof fetch;
  readonly runLogin?: (args: string[], emit: (text: string) => void) => Promise<TuiLoginOutcome>;
  // loadAgentCatalog 的降级 fetch（见 agentCatalog.ts）：switch-agent 分支透传，
  // 与 fetchImpl 同为宿主注入；可选 = 宿主未提供时 catalog 自己降级。
  readonly fallbackFetchImpl?: CliFetchImpl;
  readonly turnCtx: AgentTurnContext;

  readonly revokeRemoteShellGrants?: () => void;
  readonly emitCommandOutput: (text: string, command?: string) => void;
  readonly renderHistoryToOutput: () => void;
  readonly scheduleRender: () => void;
  readonly seedDialogCreditsBase: (dialogId: string, dialogKey: string) => void;
  /** Optional catalog seam for embedders/tests; production uses loadAgentCatalog. */
  readonly loadAgentCatalog?: typeof loadAgentCatalog;
  readonly persistExplicitAgentSwitch: (previousAgentKey: string) => boolean;
  // readlineWorkspace 模块级函数（默认档不落盘的 agent 选择持久化），
  // pick-agent 分支与 persistExplicitAgentSwitch 共用；为避免反向依赖经 host 注入。
  readonly persistAgentSelection: (
    state: TuiState,
    env: NodeJS.ProcessEnv | undefined,
  ) => void;
  /**
   * 唯一的剪贴板读取 → 界面应用流程（与 Ctrl+V / 空 bracketed paste 共用）。
   * `/paste` 命令经 action: "paste-clipboard" 回到这里执行。
   */
  readonly readAndApplyClipboard: (
    source: ClipboardPasteSource,
  ) => Promise<boolean>;
  /**
   * 作废在途的异步粘贴：草稿被提交/清空、或换了对话时调用。迟到结果会被丢弃，
   * 不会写进别人的草稿。
   */
  readonly bumpDraftEpoch: () => void;
  readonly selfUpdater: SelfUpdater;
  readonly spawnRunner: typeof spawnProcess;
  readonly installAltScreenRestoreHandlers: (output: NodeJS.WritableStream) => void;
  /**
   * Run a long-running slash operation (e.g. `/compact`) with a live spinner
   * in the activity bar and Esc/Ctrl+C cancellation wired to `AbortSignal`.
   * Optional so lightweight tests without a full workspace can omit it.
   */
  readonly runCancellableActivity?: <T>(
    initialLabel: string,
    run: (ctx: { signal: AbortSignal; setLabel: (label: string) => void }) => Promise<T>,
  ) => Promise<T>;
}

export async function executeShellPassthroughCommand(params: {
  command: string;
  cwd: string;
  env: Record<string, string | undefined>;
  spawnRunner: typeof spawnProcess;
  emit: (text: string) => void;
}): Promise<void> {
  const shellCmd = params.command.trim();
  if (!shellCmd) {
    params.emit("[nolo] Error: No command specified after !");
    return;
  }
  params.emit(`Executing: ${shellCmd}`);
  try {
    const shellInvocation =
      process.platform === "win32"
        ? [process.env.ComSpec || "cmd.exe", "/d", "/s", "/c", shellCmd]
        : ["/bin/sh", "-c", shellCmd];
    const proc = params.spawnRunner({
      cmd: shellInvocation,
      cwd: params.cwd,
      env: params.env,
      stdout: "pipe",
      stderr: "pipe",
    });

    const [stdoutText, stderrText] = await Promise.all([
      readPipeText(proc.stdout),
      readPipeText(proc.stderr),
    ]);

    const exitCode = await proc.exited;

    if (stdoutText) {
      params.emit(`\`\`\`\n${stdoutText.trim()}\n\`\`\``);
    }
    if (stderrText) {
      params.emit(
        themeText(
          `\`\`\`\nError:\n${stderrText.trim()}\n\`\`\``,
          "danger",
          resolveCliColorEnabled(),
        ),
      );
    }
    if (exitCode !== 0) {
      params.emit(
        themeText(
          `[nolo] Command exited with code ${exitCode}.`,
          "warning",
          resolveCliColorEnabled(),
        ),
      );
    }
  } catch (error) {
    params.emit(
      themeText(
        `[nolo] Command execution failed: ${toErrorMessage(error)}`,
        "danger",
        resolveCliColorEnabled(),
      ),
    );
  }
}

/**
 * 处理一条已提交输入行：经 handleTuiInput 解析出 action 后执行对应的
 * slash 编排分支。返回 true 表示会话应退出（/exit、/update scheduled）。
 * actionGateHandler / confirmDestructiveAction 仅由 chat 分支透传给
 * runOneAgentTurn，与原 runSubmittedLine 签名语义一致。
 */
export async function runSubmittedSlashLine(
  line: string,
  host: SlashDispatchHost,
  actionGateHandler: (gate: LocalAgentActionGate) => Promise<AgentRuntimeToolResult | void>,
  confirmDestructiveAction?: (request: PermissionRequest) => Promise<import("../../agent-runtime/actionGate").HostConfirmDecision>,
  directUserSubmission = false,
): Promise<boolean> {
  // /auto-review 命令已随续跑状态机移除（2026-11-15 owner 决定）。
  // 这套「状态机 + 验收计划 + revision 指纹 + 磁盘 claim」在架构上
  // 从未真正运行（~/.nolo/auto-review-continuation/ 从未生成）；
  // 实际工作方式是 agent 自己派 review、自己判断、自己提交。
  const {
    history,
    pasteStore,
    dialogHost,
    input,
    output,
    options,
    fetchImpl,
    turnCtx,
    emitCommandOutput,
    renderHistoryToOutput,
    scheduleRender,
    seedDialogCreditsBase,
    persistExplicitAgentSwitch,
    persistAgentSelection,
    readAndApplyClipboard,
    bumpDraftEpoch,
    selfUpdater,
    spawnRunner,
    installAltScreenRestoreHandlers,
  } = host;
  const taskOutput = await runTaskSlashCommand(line, { getDialogId: () => host.state.dialogId, env: host.taskEnv ?? process.env, confirm: host.confirmTaskStop });
  if (taskOutput !== null) {
    emitCommandOutput(taskOutput, line.trim());
    return false;
  }
  // history is forwarded so /links can read the transcript: it lives in the
  // workspace-scoped TurnHistory rather than in TuiState, and copying it into
  // state would put transcript data in front of every command's inputs.
  // Identity env: taskEnv is the startup snapshot, options.env holds the live
  // values (a `/login` in this session writes its token there). Only the
  // identity read uses the merged env — the rest of the dispatch keeps the
  // env it already had.
  const result = handleTuiInput(line, host.state, collectConversationTurns(host.history), {
    env: host.taskEnv,
    // Context estimate must see the runtime's env, not the merged task env:
    // an explicit `{}` in options.env means the turn runs without the process
    // env (no MCP/Instabox schemas), so the chip must not count them either.
    estimateEnv: host.options.env ?? process.env,
    authEnv: resolveTuiIdentityEnv(host.taskEnv, host.options.env ?? process.env),
    // 交互模式下非 chat 输出会进 transcript（emitCommandOutput → appendLocalTurn），
    // /links 的 Ctrl+左键提示才成立；管道/脚本下同一份文本只是 stdout，不能用快捷键承诺。
    linksTarget: isInteractiveInput(input) ? "history" : "pipe",
  });
  const previousState = host.state;
  const previousAgentKey = host.state.agentKey;
  host.state = result.nextState;
  // `/auto …` 写盘（空闲路径）：只写真正翻转的桶，失败只提示——本会话的授权
  // 已经生效，持久化是尽力而为。busy 路径用同一个 helper。
  if (previousState.permissionGrants?.remote === true && host.state.permissionGrants?.remote !== true) {
    host.revokeRemoteShellGrants?.();
  }
  if (!persistPermissionGrantChanges(previousState.permissionGrants, host.state.permissionGrants)) {
    emitCommandOutput(t("autoPersistFailed"));
  }
  const command = line.trim().split(/\s+/)[0];
  if (command === "/agents" && result.nextState !== previousState) {
    // Successful explicit selection may refresh the same agent's model.
    clearCliLocalRuntimePreparedAgentCache();
    persistAgentSelection(host.state, options.env ?? process.env);
  }

  // In interactive mode the transcript pane is owned by renderHistory; a raw
  // output.write lands inside the scroll region and is wiped by the next
  // composer repaint (\x1b[J), which made /context et al invisible. Route
  // command echo + output through history instead.
  //
  // 非 chat 的 slash 命令统一走 local turn：命令行 + 输出合并成一条
  // role="local" 的回显，与 user/assistant 对话视觉区分，翻历史不再
  // 把 /switch 这类命令伪装成一轮对话。action 类命令（pick-agent 等）
  // 无 output 时不写 history。/exit 的 "bye" 也不进 history——退出后
  // 历史立即销毁，写 local turn 纯浪费且可能被清屏前闪烁。
  //
  // 非交互模式（管道/脚本）下仍需输出 result.output，但走 emitCommandOutput
  // 内部的 output.write 分支（不写 history），command 传空因为非交互模式
  // 没有"命令回显"的视觉概念。
  const interactive = isInteractiveInput(input);
  // chat 的预览（"found image: ..." / "file reference (path only ...)"）是
  // 提交回执：用户必须看到路径被识别。交互模式下 raw output.write 会落进
  // 滚动区、被下一条 composer 重绘（\x1b[J）抹掉，因此与命令输出一样走
  // emitCommandOutput 的 history/local-turn 通道；chat 预览不回声命令
  // （用户消息本身随后由 runOneAgentTurn 渲染），command 传空。非 chat 命令
  // 保持原有的命令行回显。非交互（管道/脚本）模式行为不变：emitCommandOutput
  // 内部走 output.write，预览恰好输出一次。exit 走下方独立分支，不在此 emit。
  const isChatAction = result.action?.type === "chat";

  if (result.action?.type !== "exit" && result.output) {
    emitCommandOutput(
      result.output,
      interactive && !isChatAction ? line.trim() : "",
    );
  }

  if (host.state.agentKey !== previousAgentKey) {
    // 用户显式切换 agent（/agent <name>、/switch <name> 或 picker）：
    // 清掉这条对话首轮 auto-route 的缓存，否则下一轮会被缓存切回原
    // agent（典型场景：原 agent 429 后想换一个）。判定只看 agentKey 是否
    // 变化，不耦合 "Switched to " 这类输出文案——文案一旦 i18n 化或调整，
    // 字符串前缀判定就会漏掉切换、导致缓存不清、切换「不生效」回归。
    persistExplicitAgentSwitch(previousAgentKey);
  }

  if (result.action?.type === "exit") {
    if (result.action.restart) {
      const blocker = getRestartBlocker(host.state, {
        supported: !!options.requestRestart && isRestartSupported(),
        // This registry belongs to the OS process, not the displayed dialog.
        // Even another dialog's child still depends on this TUI to drain pipes;
        // owner.dialogId controls notice attribution, not restart safety.
        activeProcesses: getProcessRegistry().list().some(p => p.status === "running") ||
          hasLiveShellApprovalHosts(),
        activeRuns: hasRestartBlockingRuns(listRunRecords({ env: options.env ?? process.env })
          .filter(run => runBelongsToDialog(run, host.state.dialogId))),
      });
      if (blocker) { emitCommandOutput(`[nolo] ${blocker}`); return false; }
      options.requestRestart!(host.state);
    }

    // "bye" 作为退出前最后一帧的视觉确认，直接 output.write 而不进
    // history——退出后 history 立即销毁，写 local turn 没有意义。
    if (result.output) output.write(`${result.output}\n`);
    return true;
  }

  if (result.action?.type === "clear") {
    if (result.action.dialogId) {
      const authToken = resolvePlatformAuthToken(options.env ?? {});
      try {
        await deleteDbRecord({
          // The messages delete endpoint expects the bare dialogId; dialogKey
          // is the persisted dialog record key and has a different prefix.
          dbKey: result.action.dialogId,
          deleteOptions: { type: "messages" },
          authToken,
          fetchImpl,
          serverUrl: host.state.serverUrl,
        });
        emitCommandOutput(t("clearedDialog"));
      } catch (error) {
        emitCommandOutput(`[nolo] Clear failed: ${toErrorMessage(error)}\n`);
        return false;
      }
    }
    clearCollapsedPasteStore(pasteStore);
    // /clear 清掉对话与草稿态：作废在途的异步粘贴结果。
    bumpDraftEpoch();
    // Clear removes the persisted messages and clears the dialog identity
    // (like /new), so the next turn starts a fresh dialog instead of
    // continuing the cleared one.
    // Drop usage-derived context immediately so the composer reflects the
    // empty dialog before the next turn starts.
    host.state = {
      ...host.state,
      turnTokens: undefined,
      lastAuthorityTurnCount: undefined,
      liveTurnEstimatedTokens: undefined,
      // 新对话的积分累计从 0 重新开始：既清掉旧对话的本会话累加，也清掉旧对话
      // 的历史基数（新对话没有历史）。
      sessionCredits: undefined,
      dialogCreditsBase: undefined,
      liveTurnCredits: undefined,
      cachedMemoryOverlay: undefined, // 新对话重新加载记忆
      estimatedContextTokens: estimateDefaultCliContextTokens({
        cwd: host.state.cwd,
        agentKey: host.state.agentKey,
        userLanguage: host.state.userLanguage,
        responseViewport: TUI_RESPONSE_VIEWPORT,
        env: host.options.env ?? process.env,
        ...resolveAgentModelIdentity({
          agentKey: host.state.agentKey,
          agentName: host.state.agentName,
        }),
      }),
    };
    history.turns.length = 0;
    history.toolDetails = [];
    history.lastTurnToolDetailStart = 0;
    history.currentRole = null;
    history.currentContent = "";
    history.scrollTop = 0;
    history.followBottom = true;
    renderHistoryToOutput();
    // Re-emit after the wipe: the pre-clear echo of /new was just discarded
    // along with the rest of the transcript.
    const sparkle = [
      "",
      `     🏔  ${t("startedFreshDialog")}`,
      "     ────────────────────────────",
      "",
    ].join("\n");
    emitCommandOutput(themeText(sparkle, "chrome", resolveCliColorEnabled()));
  }
  if (result.action?.type === "learn-history") {
    const token = resolvePlatformAuthToken(options.env ?? {});
    try {
      const response = await fetchImpl(new URL("/api/agent/runs/control", host.state.serverUrl), {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ action: "learn", limit: result.action.limit }),
        signal: AbortSignal.timeout(150_000),
      });
      const payload = await response.json() as any;
      if (!response.ok || !payload?.ok) throw new Error(payload?.error?.message || `HTTP ${response.status}`);
      const picked = payload.data?.picked;
      if (!picked) {
        emitCommandOutput("No Evolution candidates yet. Enable the candidate sink and run some real tasks first.");
      } else {
        const t = picked.triage;
        const review = picked.deepReview;
        emitCommandOutput([
          `Learned from recent ${result.action.limit} candidates`,
          `Jev: ${payload.data.triaged}/${payload.data.eligible} triaged, ${payload.data.failed} failed, ${payload.data.notAttempted} not attempted`,
          `Jev picked: ${picked.candidateId}`,
          `- worth investigating: ${t.worthInvestigating}`,
          `- external failure: ${t.likelyExternalFailure}`,
          `- behavioral waste: ${t.likelyBehavioralWaste}`,
          `- expected impact: ${t.expectedImpact}`,
          `- surface: ${t.suspectedSurface?.surface ?? "unknown"}`,
          `Deep Review verdict: ${review.verdict ?? "unknown"}`,
          "Deep Review:",
          `- symptom: ${review.symptom ?? ""}`,
          `- likely cause: ${review.likelyRootCause ?? ""}`,
          `- proposed change: ${review.proposedChange ?? ""}`,
          `- evidence: ${(review.evidence ?? []).join(", ")}`,
          `- validation: ${review.validationPlan ?? ""}`,
        ].join("\n"));
      }
    } catch (error) {
      emitCommandOutput(`Historical review failed: ${toErrorMessage(error)}`);
    }
  }

  if (result.action?.type === "compact") {
    const runner = options.compactRunner ?? compactDialog;
    const authToken = resolvePlatformAuthToken(options.env ?? {});
    const compactStart = Date.now();
    const beforeContextTokens =
      host.state.turnTokens?.input ??
      host.state.estimatedContextTokens ??
      undefined;
    const formatCompactTokenCount = (n: number): string =>
      n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n);
    const formatSummaryPreview = (summaryText: string): string[] => {
      const MAX_PREVIEW_LINES = 14;
      const rawLines = summaryText
        .trim()
        .split(/\r?\n/)
        .map((line) => line.trimEnd())
        .filter((line, idx, arr) => line.length > 0 || (idx > 0 && arr[idx - 1]?.length > 0));
      if (rawLines.length === 0) return [];
      const shown = rawLines.slice(0, MAX_PREVIEW_LINES);
      const hiddenCount = rawLines.length - shown.length;
      const out = [t("compactSummaryHeader")];
      for (const l of shown) {
        out.push(`│ ${l}`);
      }
      if (hiddenCount > 0) {
        out.push(`│ ${t("compactSummaryMore", String(hiddenCount))}`);
      }
      return out;
    };
    const formatCompactFailure = (error: unknown): string => {
      const msg = toErrorMessage(error);
      if (/timeout/i.test(msg)) return t("compactFailedTimeout");
      const blockedMatch = /summary blocked:\s*([^\s)]+)/i.exec(msg);
      if (blockedMatch?.[1]) return t("compactFailedBlocked", blockedMatch[1]);
      if (/HTTP\s*401\b|invalid or missing auth token/i.test(msg)) return t("compactFailedAuth");
      if (/HTTP\s*402\b|insufficient/i.test(msg)) return t("compactFailedQuota");
      return t("compactFailed", msg);
    };
    const isCompactAbortError = (error: unknown): boolean =>
      (error instanceof Error && error.name === "AbortError") ||
      (typeof DOMException !== "undefined" && error instanceof DOMException && error.name === "AbortError") ||
      /summary aborted|aborted/i.test(toErrorMessage(error));

    const compactAction = result.action;
    const executeCompact = async (ctx: { signal?: AbortSignal; setLabel?: (label: string) => void }) =>
      runner({
        serverUrl: host.state.serverUrl,
        authToken,
        dialogId: compactAction.dialogId,
        focus: compactAction.focus,
        skipForkIfNotNeeded: true,
        signal: ctx.signal,
        summaryLlmCaller: options.summaryLlmCaller,
        env: options.env ?? {},
        onProgress: (phase: string) => {
          const phaseText =
            phase === "reading"
              ? t("compactPhaseReading")
              : phase === "summarizing"
                ? t("compactPhaseSummarizing")
                : phase === "forking"
                  ? t("compactPhaseForking")
                  : undefined;
          if (phaseText) {
            if (ctx.setLabel) {
              ctx.setLabel(phaseText);
            } else {
              emitCommandOutput(phaseText);
            }
          }
        },
      } as any);

    try {
      const compactResult = host.runCancellableActivity
        ? await host.runCancellableActivity(t("compactingDialog"), ({ signal, setLabel }) =>
            executeCompact({ signal, setLabel }),
          )
        : await executeCompact({});
      const elapsedSec = ((Date.now() - compactStart) / 1000).toFixed(1);
      if (compactResult.skipped) {
        emitCommandOutput(
          t("compactSkippedShort", String(compactResult.pendingMessageCount ?? 0)),
        );
        return true;
      }

      const nextEstimatedContextTokens = estimateDefaultCliContextTokens({
        cwd: host.state.cwd,
        agentKey: host.state.agentKey,
        userLanguage: host.state.userLanguage,
        responseViewport: TUI_RESPONSE_VIEWPORT,
        env: host.options.env ?? process.env,
        messages: [
          ...(compactResult.summary ? [{ role: "system", content: compactResult.summary }] : []),
          ...(compactResult.compactedMessageCount > 0
            ? host.history.turns.slice(compactResult.compactedMessageCount)
            : (compactResult.summaryGenerated ? [] : host.history.turns)),
        ],
        ...resolveAgentModelIdentity({
          agentKey: host.state.agentKey,
          agentName: host.state.agentName,
        }),
      });

      host.state = {
        ...host.state,
        dialogId: compactResult.dialogId,
        dialogKey: compactResult.dialogKey,
        dialogLabel: compactResult.dialogId,
        dialogTitle: host.state.dialogTitle,
        // Compact forks into a fresh dialog that only inherits the summary,
        // not the full message history. Drop usage-derived context so the
        // composer chip falls back to the default CLI surface estimate and
        // the context percentage visibly drops. Mirrors the /clear reset.
        turnTokens: undefined,
        lastAuthorityTurnCount: undefined,
        liveTurnEstimatedTokens: undefined,
        // compact fork 出新的官方 dialog，计费从新记录开始累计；新 dialog 没有
        // 历史基数，本会话累加也随之归零。
        sessionCredits: undefined,
        dialogCreditsBase: undefined,
        liveTurnCredits: undefined,
        cachedMemoryOverlay: undefined, // compact 创建新 dialog，重新加载记忆
        estimatedContextTokens: nextEstimatedContextTokens,
      };
      const elapsed = `${elapsedSec}s`;
      const baseLine = compactResult.summaryGenerated
        ? compactResult.compactedMessageCount > 0
          ? t(
              "compactSuccessWithCount",
              result.action.dialogId,
              compactResult.dialogId,
              elapsed,
              String(compactResult.compactedMessageCount),
            )
          : t(
              "compactSuccess",
              result.action.dialogId,
              compactResult.dialogId,
              elapsed,
            )
        : t(
            "compactForked",
            result.action.dialogId,
            compactResult.dialogId,
            elapsed,
          );

      const detailParts: string[] = [];
      const metrics = compactResult.metrics;
      if (metrics && metrics.compressedTokens > 0) {
        const afterTok = Math.max(0, metrics.newSummaryTokens);
        const savedPct = Math.max(
          0,
          Math.min(99, Math.round(((metrics.compressedTokens - afterTok) / metrics.compressedTokens) * 100)),
        );
        detailParts.push(
          `${formatCompactTokenCount(metrics.compressedTokens)} → ${formatCompactTokenCount(afterTok)} tokens (-${savedPct}%)`,
        );
        if (metrics.retainedCount > 0) {
          detailParts.push(`retained ${metrics.retainedCount}`);
        }
      } else if (
        compactResult.summaryGenerated &&
        typeof beforeContextTokens === "number" &&
        beforeContextTokens > 0 &&
        nextEstimatedContextTokens < beforeContextTokens
      ) {
        const savedPct = Math.max(
          0,
          Math.min(99, Math.round(((beforeContextTokens - nextEstimatedContextTokens) / beforeContextTokens) * 100)),
        );
        detailParts.push(
          `${formatCompactTokenCount(beforeContextTokens)} → ${formatCompactTokenCount(nextEstimatedContextTokens)} tokens (-${savedPct}%)`,
        );
      }

      const outputLines: string[] = [
        detailParts.length > 0 ? `${baseLine} · ${detailParts.join(" · ")}` : baseLine,
      ];
      if (result.action.focus) {
        outputLines.push(`  ${t("compactFocusLabel", result.action.focus)}`);
      }
      if (compactResult.summaryGenerated && compactResult.summary) {
        const previewLines = formatSummaryPreview(compactResult.summary);
        if (previewLines.length > 0) {
          outputLines.push("", ...previewLines);
        }
      }
      emitCommandOutput(outputLines.join("\n"));
    } catch (error: any) {
      if (isCompactAbortError(error)) {
        emitCommandOutput(t("compactCancelled"));
      } else {
        emitCommandOutput(formatCompactFailure(error));
      }
    }
  }

  if (result.action?.type === "self-update") {
    const checkFirst = result.action.checkFirst ?? true;
    if (checkFirst) {
      // 只在"确知已最新"时短路；离线/超时/开关关闭属于"无法判断"，如实说明
      // 后照常安装——不确定的信息不得否决用户的正常操作。
      emitCommandOutput(t("updateChecking"), line);
      const probe = await probeCliUpdate(host.state.cliVersion, host.state.serverUrl, {
        env: options.env ?? process.env,
        fetchImpl,
        timeoutMs: 2000,
      });
      if (probe.kind === "current") {
        emitCommandOutput(
          t("updateAlreadyLatest", host.state.cliVersion ?? t("versionUnknown")),
          line,
        );
        return false;
      }
      if (probe.kind === "unknown") {
        emitCommandOutput(t("updateCheckSkipped"), line);
      }
    }
    try {
      const update = await selfUpdater(output);
      if (update.exitCode === 0 && update.disposition === "scheduled") {
        emitCommandOutput(t("updateTuiScheduled"), line);
        return true;
      }
      if (update.exitCode === 0) {
        emitCommandOutput(t("updateTuiFinished"), line);
      } else {
        emitCommandOutput(t("updateTuiFailed"), line);
      }
    } catch (error) {
      emitCommandOutput(toErrorMessage(error), line);
      emitCommandOutput(t("updateTuiFailed"), line);
    }
  }

  if (result.action?.type === "self-update-status") {
    // 只读命令：绝不触发安装，也不退出会话。
    const version = host.state.cliVersion ?? t("versionUnknown");
    const channel = getCliInstallChannel(host.state.serverUrl);
    const probe = await probeCliUpdate(host.state.cliVersion, host.state.serverUrl, {
      env: options.env ?? process.env,
      fetchImpl,
      timeoutMs: 2000,
    });
    const lines = [t("updateTuiStatus", version, channel)];
    if (probe.kind === "available") {
      lines.push(t("updateAvailable", probe.latestVersion));
    } else if (probe.kind === "current") {
      lines.push(t("updateUpToDate"));
    } else {
      lines.push(t("updateCheckUnavailable"));
    }
    emitCommandOutput(lines.join("\n"), line);
  }

  if (result.action?.type === "theme-refresh") {
    // Re-probe the terminal background on demand (OSC 11) so a runtime
    // theme switch in Ghostty et al. is picked up by the internal palette.
    // emitCommandOutput renders the history and repaints the composer with
    // the updated brightness, so no extra repaint is needed here.
    // A manual refresh must re-read the host canvas, not a cached answer.
    resetPtyxisCanvasCache();
    const detected = await detectTerminalBackground({
      stdin: input as NodeJS.ReadStream & { setRawMode?: (mode: boolean) => void },
      stdout: output as NodeJS.WritableStream & { isTTY?: boolean },
      allowSystemFallback: true,
      trustHostCanvas: true,
    });
    if (detected && applyDetectedBackground(detected)) {
      emitCommandOutput(t("themeRefreshed", detected.brightness));
    } else if (detected) {
      // Already matched — still echo the current brightness for the user.
      emitCommandOutput(t("themeRefreshed", detected.brightness));
    } else {
      emitCommandOutput(t("themeRefreshFailed"));
    }
  }

  if (result.action?.type === "cwd-refresh") {
    // /cd 已把 state.cwd 切到新目录：用新 cwd 重测 gitStatus（与 turn 结束
    // 后 refreshGitStatus 的检测时机一致），写回 state 后重绘状态行/composer。
    // 异步检测不阻塞；结果到达时若会话已退出则丢弃（与 readlineWorkspace 的
    // sessionEnded 卫兵语义一致）。与 refreshGitStatus 相同的 kill switch：
    // 测试/禁用场景不 spawn git。
    if ((options.env?.NOLO_CLI_GIT_STATUS ?? process.env.NOLO_CLI_GIT_STATUS) !== "0") {
      const gitStatus = await detectGitStatusAsync(host.state.cwd);
      host.state = { ...host.state, gitStatus };
    }
    // 切换消息写入对话历史（role="local"，与 /switch 的消息同通道），
    // 用户可见且 agent 后续 turn 能读到（见 runAgentChat 的上下文组装）。
    if (result.action.switchMessage) {
      emitCommandOutput(result.action.switchMessage);
    }
    scheduleRender();
  }

  if (result.action?.type === "switch-agent") {
    const query = result.action.target;
    try {
      const entries = await (host.loadAgentCatalog ?? loadAgentCatalog)({
        env: options.env ?? process.env,
        currentKey: host.state.agentKey,
        fetchImpl,
        fallbackFetchImpl: host.fallbackFetchImpl,
        fresh: true,
      });
      const target = resolveAgentSwitchTarget(query, entries);
      // The generic resolver deliberately permits unknown raw keys. Explicit
      // async switches require positive catalog evidence, not that fallback.
      if (!target || !entries.some((entry) => entry.key === target.key)) {
        emitCommandOutput(t("agentUnknown", query));
      } else {
        const nextState = applyAgentSwitchState(host.state, target, host.history.turns, options.env ?? process.env);
        // No mutation above this point: lookup failures leave all switch state
        // untouched. Commit the validated selection synchronously, without await.
        const oldKey = host.state.agentKey;
        host.state = nextState;
        clearCliLocalRuntimePreparedAgentCache();
        persistAgentSelection(host.state, options.env ?? process.env);
        if (host.state.agentKey !== oldKey) persistExplicitAgentSwitch(oldKey);
        emitCommandOutput(formatAgentSwitchMessage({ name: target.name, dialogId: host.state.dialogId }));
      }
    } catch (error) {
      emitCommandOutput(`[nolo] Agent switch failed: ${toErrorMessage(error)}`);
    }
  }

  if (result.action?.type === "pick-agent") {
    try {
      const pickResult = await dialogHost.run((anchor) =>
        runAgentPicker({
          currentKey: host.state.agentKey,
          env: options.env ?? process.env,
          input: input as NodeJS.ReadStream,
          output: output as NodeJS.WritableStream,
          ...anchor,
        }),
      );
      if (pickResult.kind === "list") {
        output.write(`${pickResult.output}\n`);
      } else if (pickResult.kind === "selected") {
        clearCliLocalRuntimePreparedAgentCache();
        host.state = {
          ...host.state,
          agentName: pickResult.name,
          agentKey: pickResult.key,
          contextWindow: resolveAgentContextWindow({
            agentKey: pickResult.key,
            agentName: pickResult.name,
            model: pickResult.model,
          }),
          estimatedContextTokens: estimateDefaultCliContextTokens({
            cwd: host.state.cwd,
            agentKey: pickResult.key,
            agentName: pickResult.name,
            model: pickResult.model,
            userLanguage: host.state.userLanguage,
            responseViewport: TUI_RESPONSE_VIEWPORT,
            messages: host.history.turns,
            env: host.options.env ?? process.env,
          }),
          turnTokens: undefined,
          lastAuthorityTurnCount: undefined,
          liveTurnEstimatedTokens: undefined,
          cachedMemoryOverlay: undefined, // 切换 agent 后重新加载记忆
        };
        persistAgentSelection(host.state, options.env ?? process.env);
        output.write(
          `${formatAgentSwitchMessage({
            name: pickResult.name,
            dialogId: host.state.dialogId,
          })}\n`
        );
      } else {
        output.write(`${t("agentSwitchCancelled")}\n`);
      }
    } catch (error) {
      output.write(
        `[nolo] Agent picker failed: ${toErrorMessage(error)}\n`
      );
    }
  }

  if (result.action?.type === "set-locale") {
    try {
      saveProfileLocale(result.action.locale);
    } catch {
      // Locale still applies for this session; persistence is best-effort.
    }
  }

  if (result.action?.type === "set-mouse") {
    host.fixedInput.setMouseEnabled(result.action.enabled);
  }

  if (result.action?.type === "set-math") {
    setMathRenderingEnabled(result.action.enabled);
  }

  if (result.action?.type === "set-altscreen") {
    // Both helpers are idempotent and no-op on non-TTY, so a repeated
    // /altscreen on|off costs nothing. Re-installing the restore handlers on
    // re-entry keeps the exit/signal path pointed at the current output.
    if (result.action.enabled) {
      enterAltScreen(output);
      installAltScreenRestoreHandlers(output);
    } else {
      leaveAltScreen(output);
    }
    // The freshly switched host.buffer is blank — repaint or the user stares at
    // an empty screen until the next event.
    resetHistoryFrameDiffCache(output);
    renderHistoryToOutput();
    host.fixedInput.repaint(host.buffer, host.cursorPos);
  }

  if (result.action?.type === "paste-clipboard") {
    // `/paste` 是显式请求，复用与 Ctrl+V 完全相同的读取流程（读取逻辑不重复实现）。
    await readAndApplyClipboard("slash");
  }

  if (result.action?.type === "pick-dialog") {
    const interactivePicker = isInteractiveInput(input);
    try {
      const pickResult = await dialogHost.run((anchor) =>
        (options.dialogPickerRunner ?? runDialogPicker)({
          env: options.env ?? process.env,
          cwd: host.state.cwd,
          input: input as NodeJS.ReadStream,
          output: output as NodeJS.WritableStream,
          interactive: interactivePicker,
          ...anchor,
          bottomAnchored: interactivePicker,
        }),
      );
      if (pickResult.kind === "selected") {
        const loadedTurns = await (
          options.dialogHistoryLoader ?? loadDialogHistoryForDisplay
        )({
          dialog: pickResult.dialog,
          env: options.env ?? process.env,
          fetchImpl: options.fetchImpl,
          cwd: host.state.cwd,
          log: (message) => host.emitCommandOutput(message),
        });
        const restored = loadedTurns.slice(-MAX_TUI_HISTORY_TURNS);
        history.turns.length = 0;
        history.toolDetails = restored.flatMap((turn) =>
          (turn.blocks ?? [])
            .filter((block) => block.kind === "tool")
            .map((block) => block.expandedContent ?? block.content),
        );
        history.lastTurnToolDetailStart = 0;
        history.turns.push(...restored);
        history.currentRole = null;
        history.currentContent = "";
        history.scrollTop = 0;
        history.followBottom = true;
        host.state = {
          ...host.state,
          dialogId: pickResult.dialog.id,
          dialogKey: pickResult.dialog.dbKey,
          dialogLabel: pickResult.dialog.title || pickResult.dialog.id,
          dialogTitle: pickResult.dialog.title,
          turnTokens: undefined,
          lastAuthorityTurnCount: undefined,
          liveTurnEstimatedTokens: undefined,
          // 切换对话先清空上一个对话的积分，等下面异步 seed 成功后回填历史基数；
          // 若读取失败也不至于把旧对话的累计值残留显示在状态行。
          sessionCredits: undefined,
          dialogCreditsBase: undefined,
          liveTurnCredits: undefined,
          cachedMemoryOverlay: undefined, // 切换对话后重新加载记忆
          estimatedContextTokens: estimateDefaultCliContextTokens({
            cwd: host.state.cwd,
            agentKey: host.state.agentKey,
            agentName: host.state.agentName,
            userLanguage: host.state.userLanguage,
            responseViewport: TUI_RESPONSE_VIEWPORT,
            messages: history.turns,
            env: host.options.env ?? process.env,
            ...resolveAgentModelIdentity({
              agentKey: host.state.agentKey,
              agentName: host.state.agentName,
            }),
          }),
        };
        // 切到已有对话：读一次 dialog 记录的 totalCost 当历史基数，之后本会话
        // 的消费由每轮本地累加叠加在它上面。
        seedDialogCreditsBase(pickResult.dialog.id, pickResult.dialog.dbKey);
        clearCollapsedPasteStore(pasteStore);
        // 切对话：草稿与附件都换了上下文，在途粘贴结果必须作废。
        bumpDraftEpoch();
        emitCommandOutput(
          `${t("resumedDialogPrefix")}: ${pickResult.dialog.title} (${pickResult.dialog.id})`,
        );
      } else if (pickResult.kind === "list") {
        emitCommandOutput(pickResult.output);
      } else if (pickResult.kind === "error") {
        emitCommandOutput(`[nolo] ${pickResult.message}`);
      } else {
        emitCommandOutput(t("dialogResumeCancelled"));
      }
    } catch (error) {
      emitCommandOutput(
        `[nolo] History failed: ${toErrorMessage(error)}`,
      );
    }
  }

  if (result.action?.type === "list-agents") {
    try {
      const pickResult = await runAgentPicker({
        currentKey: host.state.agentKey,
        env: options.env ?? process.env,
        input: input as NodeJS.ReadStream,
        output: output as NodeJS.WritableStream,
        interactive: false,
      });
      if (pickResult.kind === "list") {
        output.write(`${pickResult.output}\n`);
      }
    } catch (error) {
      output.write(
        `[nolo] Agent list failed: ${toErrorMessage(error)}\n`
      );
    }
  }

  if (result.action?.type === "shell-command") {
    await executeShellPassthroughCommand({
      command: result.action.command,
      cwd: host.state.cwd,
      env: options.env ?? process.env,
      spawnRunner,
      emit: emitCommandOutput,
    });
  }

  if (result.action?.type === "transcribe") {
    const base = result.action.path.split(/[/\\]/).pop() ?? result.action.path;
    try {
      const authToken = resolvePlatformAuthToken(options.env ?? {});
      // T5：转写前做尾部静音检查。显式给的 --from/--to 直接透传（不打扰）；
      // 否则检出「尾部 ≥3 分钟基本无人声」时提示并让用户选「全部 / 按建议」，
      // 选择结果决定上传与预处理范围。无法交互时只提示、不擅自裁。
      const trim = await resolveTranscribeTrim({
        path: result.action.path,
        fromSec: result.action.fromSec,
        toSec: result.action.toSec,
        onNotice: emitCommandOutput,
        onScanStart: (p) =>
          emitCommandOutput(t("mediaSilenceTrimScanning", p.split(/[/\\]/).pop() ?? p)),
        requestChoice: createTrimRequester({ dialogHost, input, output }),
      });
      emitCommandOutput(t("mediaPreprocessStart", base));
      const transcript = await transcribeMediaFile({
        path: result.action.path,
        serverUrl: host.state.serverUrl,
        authToken,
        language: result.action.lang,
        fromSec: trim.fromSec,
        toSec: trim.toSec,
        denoise: result.action.denoise,
        dialogId: host.state.dialogId,
        fetchImpl,
        onProgress: (info) => {
          const label = info.message ?? info.stage ?? "";
          if (label) emitCommandOutput(t("mediaTranscribeProgress", base, label));
        },
      });
      const block = formatTranscriptForModel(transcript, result.action.path);
      host.state = {
        ...host.state,
        pendingTranscripts: [
          ...(host.state.pendingTranscripts ?? []),
          block,
        ],
      };
      emitCommandOutput(
        t("mediaTranscribeDoneAttach", base, transcript.txtPath, transcript.srtPath),
      );
    } catch (err) {
      const msg = describeMediaError(err).message;
      emitCommandOutput(
        themeText(
          `[nolo] ${t("mediaTranscribeFailed", base, msg)}`,
          "warning",
          resolveCliColorEnabled(),
        ),
      );
    }
  }

  if (result.action?.type === "login") {
    // /login 的 TUI 内登录流（空闲路径）。busy 路径走
    // readlineWorkspace.handleBusyLocalSlash 的同名分支，两处共用
    // runTuiLogin，保证行为一致。成功后把 token 热写进 options.env：
    // 聊天分支每轮经 resolvePlatformAuthToken(options.env) 读取 bearer，
    // 当前会话立即生效，无需重启；env 是 TUI 进程内的对象，会话级覆盖
    // 不影响父 shell。
    const env = host.options.env ?? process.env;
    const outcome = await (host.runLogin ?? runTuiLogin)(result.action.args ?? [], (text) =>
      emitCommandOutput(text)
    );
    if (outcome.status === "success") {
      env.AUTH_TOKEN = outcome.token;
      host.state = { ...host.state, showAuthGuidance: false };
    }
  }

  if (result.action?.type === "auth") {
    await runTuiAuth(
      result.action.args ?? [],
      (text) => emitCommandOutput(text),
      {
        fetchImpl: host.fetchImpl,
        dialogHost: host.dialogHost,
        input: host.input as any,
        output: host.output as any,
      },
    );
  }

  if (result.action?.type === "chat") {
    // ── 音视频转写（turn 前处理，同图片的延迟思路）──
    // 提交文本里的可读媒体路径已被 dispatch 剥离放进 action.mediaPaths；
    // 此刻跑 ffmpeg 预处理 + /api/transcribe-media，把带时间戳的 transcript
    // 块 prepend 进发给模型的 message。失败不阻塞消息（输出错误行 + 附说明）。
    let messageForModel = result.action.message;
    const mediaPaths = result.action.mediaPaths ?? [];
    if (mediaPaths.length > 0) {
      const authToken = resolvePlatformAuthToken(options.env ?? {});
      for (const mediaPath of mediaPaths) {
        const base = mediaPath.split(/[/\\]/).pop() ?? mediaPath;
        try {
          // T5：提交里带的媒体也先过尾部静音检查（同一交互口径）。
          const trim = await resolveTranscribeTrim({
            path: mediaPath,
            onNotice: emitCommandOutput,
            onScanStart: (p) =>
              emitCommandOutput(t("mediaSilenceTrimScanning", p.split(/[/\\]/).pop() ?? p)),
            requestChoice: createTrimRequester({ dialogHost, input, output }),
          });
          emitCommandOutput(t("mediaPreprocessStart", base));
          const transcript = await transcribeMediaFile({
            path: mediaPath,
            serverUrl: host.state.serverUrl,
            authToken,
            dialogId: host.state.dialogId,
            fromSec: trim.fromSec,
            toSec: trim.toSec,
            fetchImpl,
            onProgress: (info) => {
              const label = info.message ?? info.stage ?? "";
              if (label) emitCommandOutput(t("mediaTranscribeProgress", base, label));
            },
          });
          emitCommandOutput(
            t("mediaTranscribeDone", base, transcript.txtPath),
          );
          const block = formatTranscriptForModel(transcript, mediaPath);
          messageForModel = messageForModel
            ? `${block}\n\n${messageForModel}`
            : block;
        } catch (err) {
          const msg = describeMediaError(err).message;
          emitCommandOutput(
            themeText(
              `[nolo] ${t("mediaTranscribeFailed", base, msg)}`,
              "warning",
              resolveCliColorEnabled(),
            ),
          );
          // 转写失败仍发送原消息，附一行说明让模型知情（路径已在消息里
          // 被剥离，模型看到的说明解释了为什么拿不到内容）。
          messageForModel = messageForModel
            ? `${messageForModel}\n\n[media transcription failed for ${mediaPath}: ${msg}]`
            : `[media transcription failed for ${mediaPath}: ${msg}]`;
        }
      }
    }

    // 剪贴板兜底：macOS 截图拖入时文件落在截图 App 的临时沙盒目录
    // (/var/folders/.../TemporaryItems/NSIRD_screencaptureui_*)，stat 直接被
    // tccd 拒（EPERM）。但截图时图像同时进了系统剪贴板，读位图数据不经过
    // 路径沙盒——这正是 oh-my-pi 的做法。每个 unreadable 路径尝试一次剪贴
    // 板读取；失败（剪贴板无图 / 远程会话）就给可行动的 Ctrl+V 提示而非静默。
    const unreadable = result.action.unreadableImagePaths ?? [];
    if (unreadable.length > 0) {
      for (const path of unreadable) {
        try {
          const image = await readClipboardImage({ env: options.env ?? process.env });
          host.state = {
            ...host.state,
            attachedImages: mergeAttachedImages(host.state.attachedImages, [image]),
          };
          emitCommandOutput(
            `[nolo] image attached from clipboard (path unreadable: ${path})`,
          );
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          emitCommandOutput(
            themeText(
              `[nolo] image unreadable and clipboard fallback failed: ${path} (${msg}). Tip: use Ctrl+V to paste the image instead.`,
              "warning",
              resolveCliColorEnabled(),
            ),
          );
        }
      }
    }
    // 读取本轮待发送附件为 dataUrl（chat action 内联路径 + host.state 暂存附件）。
    // 失败回调直接写 output。清空动作留在调用点，与下方"发送即消费"注释一起。
    const { imageUrls } = await resolveAttachmentImageUrls({
      actionImagePaths: result.action.imagePaths,
      onResolved: turnCtx.onUserImagesPrepared,
      attachedImages: host.state.attachedImages,
      onFailure: (_path, err) =>
        output.write(`[nolo] image skipped: ${err.message}\n`),
    });
    // 本机原件路径（图片 / 音视频）→ client 侧安全附件卡（只含 name/mime/size/kind）。
    // 必须在下面清空 attachedImages 之前取 sourcePath；排队路径的同类路径随 TurnRequest 带。
    const localAttachmentPaths = [
      ...(result.action.imagePaths ?? []),
      ...host.state.attachedImages.map((img) => img.sourcePath),
      ...(result.action.mediaPaths ?? []),
    ];
    // 本轮待发送暂存区：发送即消费。imageUrls 已在上面确定，这里立即清空，
    // 避免纯文字轮把上一轮附件残留重读重发给上游（累积至 ~9 轮撞 8 张
    // 上限报 UPSTREAM_400）。必须在异步 turn 开始前同步清空：若等 turn 成功
    // 后才清，会误删用户在 busy 期间为下一条消息粘贴的新图。历史消息里的
    // 图片不动（模型仍可经历史回放引用旧图）。
    host.state = {
      ...host.state,
      attachedImages: [],
    };

    history.followBottom = true;
    // Notify the queue core that a direct (non-drained) turn is starting,
    // then execute it via the shared runOneAgentTurn helper. After it ends,
    // notifyTurnEnd drives the drain cascade for any messages the user
    // queued while this turn was running.
    const binding = ensureChatQueueBinding(turnCtx, actionGateHandler, confirmDestructiveAction);
    binding.notifyTurnStart();
    try {
      const outcome = await runOneAgentTurn(
        turnCtx,
        messageForModel,
        imageUrls,
        actionGateHandler,
        confirmDestructiveAction,
        localAttachmentPaths,
      );
      await binding.notifyTurnEnd(outcome);
    } catch (err) {
      // A throw here (e.g. a post-stream persistence / server-replication
      // failure inside the agent runner) must NOT leave the queue machine
      // stuck in `running`. That was the root cause of "the reply finished
      // but every later message silently goes to the queue and never
      // drains": notifyTurnEnd was never reached, so `running` stayed true
      // and no future turn-end drove a drain. Report a failed (non-aborted)
      // turn-end — chatQueueMachine keeps the queue on failure — and surface
      // the error instead of swallowing it.
      await binding.notifyTurnEnd({ ok: false, aborted: false });
      emitCommandOutput(
        `${t("turnFailed")}${err instanceof Error && err.message ? `\n${err.message}` : ""}`,
      );
    }
    if (host.fixedInput.active) host.fixedInput.repaint(host.buffer, host.cursorPos);
  }

  return false;
}
