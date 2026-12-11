import { useRuntimeSnapshot } from "app/stateViews/runtime";
import { useDialogMessages, useLastAssistantMessage } from "chat/messages/storeMessage";
import { isLoopbackUrl } from "core/localOrigins";
import { useRuntimeServers, useCurrentServer } from "app-contracts/storeRuntimeServer";
// 文件路径: chat/dialog/DialogPage.tsx

import React, { useEffect, Suspense, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "app-contracts/routing";
import { useAppDispatch } from "app/store";
import { useFetchData } from "app/hooks";
import { useHasMounted } from "app/hooks/useHasMounted";
import { useIdentity, useToken, useUserId } from "identity";
import { useActiveControllers, useRecoveredForegroundTurn } from "chat/dialog/dialogSlice";
import { useDialogBackgroundWake } from "chat/web/useDialogBackgroundWake";
import { useTranslation } from "app-contracts/i18n/react";
import {
  markDialogRead,
} from "create/space/markDialogReadThunk";
import { useAllMemberSpaces } from "create/space/spaceMembershipStore";
import { normalizeSpaceId } from "create/space/spaceKeys";

import {
  clearDialogState,
  initDialog,
  useCurrentDialogKey,
  useDialogConfigError,
} from "chat/dialog/dialogSlice";
import { useCurrentDialogConfig } from "chat/dialog/useCurrentDialogConfig";
import { ChatArea } from "chat/web/ChatArea";
import { SpaceContextBadge } from "./SpaceContextBadge";
import { getIsDesktopApp } from "app-contracts/env";
import { subscribeSpaceWorkspaces } from "chat/web/spaceWorkspaces";
import { resolveDialogWorkspaceFolder } from "chat/web/desktopFolderProjects";
import { LiveVoicePanel } from "chat/web/LiveVoicePanel";
import { useMediaJobContextInjection } from "../web/mediaJobContextInjection";
import { liveVoiceProviderForLoadedAgent } from "chat/web/liveVoiceWebRtcClient";
import type { Agent } from "app-contracts/types";
import {
  initMsgs,
  resetMsgs,
  useIsLoadingInitial,
  useMessageSessionError,
  useLastAbortTimestamp,
  useHasStreamingMessage,
} from "chat/messages/messageSlice";
import { asOptionalTrimmedString } from "core/optionalString";
import { extractCustomId } from "core/prefix";
import { buildDialogKey, parseDialogKey } from "database/dialogKey";
import PageLoading from "render/web/ui/PageLoading";
import { ensureDialogSpaceAction } from "./ensureDialogSpaceAction";
import { buildDialogUrl } from "./dialogUrl";
import {
  getDialogPageRenderMode,
  getDialogPageTitle,
  getQuickChatFirstMessageText,
  resolveDialogNotificationState,
  resolveDialogPageLoadState,
  resolveInheritedContextBanner,
  shouldRenderQuickChatNewDialogShell,
} from "./dialogPageRenderMode";
import { canChatDeviceLocalWithoutLogin } from "database/authority/deviceLocal";
import {
  getDialogAttentionTitle,
  resolveDialogCompletionOutcome,
  shouldNotifyDialogCompletion,
} from "./dialogAttention";

// 懒加载组件

/**
 * 右栏「运行中进程」槽位的内容组件。消息由它自己从 store 订阅：槽位内容经
 * openSlot 写入 context，如果把 messages 放进 DialogPage 的 effect 依赖，
 * 每来一条消息都会重开槽位（context 更新 + 面板重挂载），既浪费又会让
 * effect 依赖不稳定。
 */
function RunningProcessesSlot({ dialogId }: { dialogId?: string | null }) {
  const messages = useDialogMessages(dialogId ?? null);
  return <RunningProcessesPanel messages={messages} />;
}

const GuestGuide = React.lazy(() => import("render/web/ui/GuestGuide"));
const ErrorView = React.lazy(() => import("render/web/ui/ErrorView"));

// Full history on open — tool-heavy coding turns exceed any small window and
// blind multi-turn desktop agents if we only keep the last 30–50 rows.

import * as stylex from "@stylexjs/stylex";
import { dialogPageStyles } from "./dialogPageStyles";
import "./dialogStylexEscapeHatch.css";

// `.DialogPage__messages` 类名保留在 DOM：运行时 scrollContainerSelector 与
// dialogStylexEscapeHatch.css 的滚动条/后代覆盖规则依赖该类名；
// StyleX 原子类经组件 className prop 通道手动拼接（ChatArea 内部合并）。
const DIALOG_PAGE_MESSAGES_CLASS = `DialogPage__messages has-scroll-mask ${
  stylex.props(dialogPageStyles.messages).className ?? ""
}`.trim();
import { useIsMobile } from "app/hooks/useIsMobile";
import { useRightSidebarOptional } from "render/layout/RightSidebarContext";
import {
  RunningProcessesPanel,
  useRunningProcesses,
} from "chat/web/MessageInputContextPanels";
import { AgentDraftPanel } from "./AgentDraftPanel";
import { ChildRunObserverPanel } from "./ChildRunObserverPanel";
import { resolveDialogRuntimeAgentKey, resolveDialogRuntimeAgentConfig } from "./dialogAgentPolicy";
import { DialogRelationSection } from "./DialogRelation";
import { DialogRuntimeTargetBadge } from "./DialogRuntimeTargetBadge";
import { resolveLatestAgentDraftSidePanelState } from "./agentDraftPanelState";
import DialogMenu from "render/layout/DialogMenu";
import { useTopBarStateContext } from "render/layout/TopBarStateContext";

type DialogBootstrapDispatchResult = {
  unwrap: () => Promise<unknown>;
  abort?: () => void;
};

const toBootstrapDispatchResult = (
  value: unknown,
): DialogBootstrapDispatchResult | null => {
  if (!value || typeof value !== "object") return null;
  const candidate = value as {
    unwrap?: unknown;
    abort?: unknown;
  };
  if (typeof candidate.unwrap !== "function") return null;
  return {
    unwrap: () => (candidate.unwrap as () => Promise<unknown>)(),
    ...(typeof candidate.abort === "function"
      ? { abort: candidate.abort as () => void }
      : {}),
  };
};

const DIALOG_PAGE_DEBUG = false;
const logDialogPage = (message: string, details?: Record<string, unknown>) => {
  if (!DIALOG_PAGE_DEBUG) return;
  if (details) {
    console.info(`[DialogPage] ${message}`, details);
    return;
  }
  console.info(`[DialogPage] ${message}`);
};

const perfNow = () =>
  typeof performance !== "undefined" ? performance.now() : Date.now();

const markDialogTtfi = (name: string, detail?: Record<string, unknown>) => {
  if (typeof performance === "undefined" || typeof performance.mark !== "function") {
    return;
  }
  try {
    performance.mark(name, detail ? { detail } : undefined);
  } catch {
    try {
      performance.mark(name);
    } catch {
      // performance.mark may throw if the name is reserved; ignore.
    }
  }
};

const DialogPage = ({
  pageKey,
  routeSpaceId = null,
}: {
  pageKey: string;
  routeSpaceId?: string | null;
}) => {
  const dispatch = useAppDispatch();
  const { t } = useTranslation("chat");
  const { currentUser: user, isLoggedIn } = useIdentity();
  const hasMounted = useHasMounted();
  const navigate = useNavigate();
  const location = useLocation();
  const dialogId = pageKey
    ? (!pageKey.includes("-msg-") ? parseDialogKey(pageKey)?.dialogId : null) ?? extractCustomId(pageKey)
    : null;
  // An existing Dialog keeps its own folder binding, independent of sidebar selection.
  // No binding → the Space's local folder, then the desktop default workspace;
  // a bound-but-missing Project blocks instead of falling back.
  const currentDialogConfig = useCurrentDialogConfig();
  const workspaceUserId = useUserId();
  const [, refreshWorkspace] = useState(0);
  useEffect(() => subscribeSpaceWorkspaces(() => refreshWorkspace((revision) => revision + 1)), []);
  let dialogFolder: string | null = null;
  let dialogProjectId: string | null = null;
  let projectFolderMissing = false;
  if (getIsDesktopApp() && pageKey && typeof window !== "undefined") {
    try {
      const workspace = resolveDialogWorkspaceFolder(window.localStorage, pageKey, currentDialogConfig?.spaceId, workspaceUserId);
      dialogFolder = workspace.cwd;
      dialogProjectId = workspace.projectId;
      projectFolderMissing = workspace.missing;
    } catch { projectFolderMissing = true; }
  }
  const isNew = (location.state as any)?.isNew;
  const quickChatFirstMessageText = getQuickChatFirstMessageText(
    location.state as any,
  );
  const currentDialogKey = useCurrentDialogKey();
  const configError = useDialogConfigError();
  // W15：?mediaJobId=… 把对应媒体笔记以「引用」形式挂入当前对话，供首条消息追问。
  // 取 /result 200（当前账号有权）才挂；403/404/异常静默忽略、不崩。
  const mediaJobIdParam =
    typeof location?.search === "string"
      ? new URLSearchParams(location.search).get("mediaJobId")
      : null;
  useMediaJobContextInjection({
    mediaJobId: mediaJobIdParam,
    dialogKey: currentDialogKey,
    onNotice: (status) => {
      if (status !== "attached")
        console.info(`[mediaJobContext] 笔记未能挂入对话（${status}），已忽略`);
    },
  });
  const isDeviceLocalDialog = useMemo(() => {
    const config = currentDialogConfig as
      | {
          dbKey?: string;
          userId?: string;
          agentKeys?: string[];
          primaryAgentKey?: string;
        }
      | null
      | undefined;
    return canChatDeviceLocalWithoutLogin({
      dbKey: pageKey || config?.dbKey || null,
      userId: config?.userId ?? null,
      agentKeys: config?.agentKeys ?? null,
      primaryAgentKey: config?.primaryAgentKey ?? null,
    });
  }, [currentDialogConfig, pageKey]);
  const canRenderNewDialogShell = shouldRenderQuickChatNewDialogShell({
    isNew,
    dialogId,
    hasPersistedDialogConfig: !!currentDialogConfig,
    quickChatFirstMessageText,
  });
  const isLoadingInitial = useIsLoadingInitial(dialogId);
  const error = useMessageSessionError(dialogId);
  const memberSpaces = useAllMemberSpaces();

  const hasStreamingMessage = useHasStreamingMessage(dialogId);
  const lastAssistantMessage = useLastAssistantMessage(dialogId ?? null);
  const messages = useDialogMessages(dialogId ?? null);

  const isMobile = useIsMobile();
  const rightSidebar = useRightSidebarOptional();
  const runningProcesses = useRunningProcesses(messages);

  const openRightSlot = rightSidebar?.openSlot;
  const closeRightSlot = rightSidebar?.closeSlot;
  const hasRunningProcesses = runningProcesses.length > 0;

  useEffect(() => {
    // 不在伴随栏宿主内（独立渲染/测试/SSR）时什么都不做。
    if (!openRightSlot || !closeRightSlot) return;
    // 窄屏 / 移动端不要挤压正文（进程数据本身只在桌面宿主里存在）
    if (isMobile || !hasRunningProcesses) {
      closeRightSlot("running-processes");
      return;
    }

    openRightSlot(
      "running-processes",
      <RunningProcessesSlot dialogId={dialogId} />,
    );

    return () => {
      closeRightSlot("running-processes");
    };
    // 只依赖稳定方法与布尔量。rightSidebar 是 context 对象，每次渲染都是新
    // 引用；把它（或 messages 数组）放进依赖会形成
    // effect → setState → context → effect 的自激循环。
  }, [closeRightSlot, dialogId, hasRunningProcesses, isMobile, openRightSlot]);
  const wakeToken = useToken();
  const wakeServer = useCurrentServer();
  const wakeControllers = useActiveControllers(currentDialogConfig?.dbKey ?? null);
  const wakeRecoveredTurn = useRecoveredForegroundTurn(currentDialogConfig?.dbKey ?? null);
  const hasLocalForegroundOwner = Object.keys(wakeControllers).length > 0;
  const backgroundFollowing = useDialogBackgroundWake({
    dialogId: isLoggedIn ? dialogId : null,
    server: wakeServer ? String(wakeServer) : null,
    token: wakeToken ?? null,
    foregroundActive:
      hasStreamingMessage || hasLocalForegroundOwner || !!wakeRecoveredTurn,
    reloadMessages: () =>
      dispatch(initMsgs({ dialogId: dialogId!, dialogKey: pageKey })).unwrap(),
  });
  const latestAgentDraftState = useMemo(
    () => resolveLatestAgentDraftSidePanelState(messages),
    [messages],
  );
  const latestAgentDraft = latestAgentDraftState?.draft ?? null;
  const shouldShowDraftPanel =
    new URLSearchParams(location.search).get("draftPanel") === "true" &&
    !!latestAgentDraft;

  const mountAtRef = useRef(perfNow());
  const lastNotifiedIdRef = useRef<string | null>(null);
  const previousStreamingRef = useRef(false);
  const turnStartedAtRef = useRef(0);
  const [attentionPending, setAttentionPending] = useState(false);
  const startedDialogLoadPageKeyRef = useRef<string | null>(null);
  // Finished once initDialog settles (config path). initMsgs may still run.
  const finishedDialogLoadPageKeyRef = useRef<string | null>(null);
  const inputReadyMarkedPageKeyRef = useRef<string | null>(null);
  const [finishedDialogLoadTick, setFinishedDialogLoadTick] = useState(0);
  const hasStartedDialogLoadForCurrentRoute =
    !!pageKey && startedDialogLoadPageKeyRef.current === pageKey;
  const hasFinishedDialogLoadForCurrentRoute =
    !!pageKey && finishedDialogLoadPageKeyRef.current === pageKey;
  void finishedDialogLoadTick;
  useEffect(() => {
    mountAtRef.current = perfNow();
    inputReadyMarkedPageKeyRef.current = null;
    markDialogTtfi("dialog-ttfi:mount", { pageKey, dialogId });
    logDialogPage("Mounted", {
      pageKey,
      dialogId,
      mountAt: Math.round(mountAtRef.current),
    });
  }, [pageKey, dialogId]);
  const { isBootstrappingSelectedDialog, isResolvingSelectedDialog } =
    resolveDialogPageLoadState({
      dialogId,
      pageKey,
      isLoggedIn,
      isDeviceLocalDialog,
      hasStartedDialogLoadForCurrentRoute,
      hasFinishedDialogLoadForCurrentRoute,
      error,
      currentDialogKey,
      currentDialogConfig,
    });

  const inheritedFromDialogKey = currentDialogConfig?.inheritedFromDialogKey;
  const inheritedFromDialogTitle =
    currentDialogConfig?.inheritedFromDialogTitle?.trim();
  const inheritedContextBanner = useMemo(
    () =>
      resolveInheritedContextBanner({
        inheritedFromDialogKey,
        inheritedFromDialogTitle,
      }),
    [inheritedFromDialogKey, inheritedFromDialogTitle],
  );
  const memberSpaceIdsSignature = useMemo(
    () => memberSpaces.map((space) => space.spaceId).join("|"),
    [memberSpaces],
  );
  const normalizedRouteSpaceId = useMemo(
    () => (routeSpaceId ? normalizeSpaceId(routeSpaceId) : null),
    [routeSpaceId],
  );
  const ensureDialogSpaceDependency =
    normalizedRouteSpaceId ?? memberSpaceIdsSignature;
  const renderMode = useMemo(
    () =>
      getDialogPageRenderMode({
        currentDialogConfig,
        dialogId: pageKey ? dialogId : null,
        error,
        hasMounted,
        isBootstrappingSelectedDialog,
        // FE-09: messages loading no longer gates ChatArea / composer.
        isLoadingInitial: false,
        isLoggedIn,
        isDeviceLocalDialog,
        isResolvingSelectedDialog,
        canRenderNewDialogShell,
      }),
    [
      canRenderNewDialogShell,
      currentDialogConfig,
      dialogId,
      error,
      hasMounted,
      isBootstrappingSelectedDialog,
      isDeviceLocalDialog,
      isLoggedIn,
      isResolvingSelectedDialog,
      pageKey,
    ],
  );

  // Time-to-first-input: first time ChatArea shell is eligible to mount.
  useEffect(() => {
    if (!pageKey || !dialogId) return;
    if (renderMode !== "chat-area" && renderMode !== "inline-error") return;
    if (inputReadyMarkedPageKeyRef.current === pageKey) return;
    inputReadyMarkedPageKeyRef.current = pageKey;
    const inputReadyAt = perfNow();
    const sinceMountMs = Math.round(inputReadyAt - mountAtRef.current);
    markDialogTtfi("dialog-ttfi:input-ready", {
      pageKey,
      dialogId,
      sinceMountMs,
      renderMode,
      isLoadingInitial,
    });
    logDialogPage("Input ready", {
      pageKey,
      dialogId,
      sinceMountMs,
      renderMode,
      isLoadingInitial,
    });
  }, [dialogId, isLoadingInitial, pageKey, renderMode]);

  const liveAudioAgentKey = useMemo(() => {
    const config = currentDialogConfig as
      | { primaryAgentKey?: string; agentKeys?: string[] }
      | null
      | undefined;
    if (!config) return null;
    const primary = asOptionalTrimmedString(config.primaryAgentKey);
    if (primary) return primary;
    const firstAgent = Array.isArray(config.agentKeys) ? config.agentKeys[0] : null;
    return asOptionalTrimmedString(firstAgent) ?? null;
  }, [currentDialogConfig]);

  useEffect(() => {
    logDialogPage("State snapshot", {
      pageKey,
      dialogId,
      isLoggedIn,
      userId: user?.userId ?? null,
      currentDialogKey,
      currentDialogConfigKey: currentDialogConfig?.dbKey ?? null,
      currentDialogTitle: currentDialogConfig?.title ?? null,
      hasMounted,
      isLoadingInitial,
      hasStreamingMessage,
      hasError: !!error,
      errorMessage: error?.message ?? null,
      isNew: !!isNew,
      hasQuickChatFirstMessage: !!quickChatFirstMessageText,
      memberSpaceCount: memberSpaces.length,
      memberSpaceIdsSignature,
      routeSpaceId: normalizedRouteSpaceId,
      inheritedFromDialogKey: inheritedFromDialogKey ?? null,
      renderMode,
    });
  }, [
    currentDialogConfig?.dbKey,
    currentDialogConfig?.title,
    currentDialogKey,
    dialogId,
    error,
    error?.message,
    hasMounted,
    hasStreamingMessage,
    inheritedFromDialogKey,
    isLoadingInitial,
    isLoggedIn,
    isNew,
    quickChatFirstMessageText,
    memberSpaceIdsSignature,
    memberSpaces.length,
    pageKey,
    normalizedRouteSpaceId,
    renderMode,
    user?.userId,
  ]);

  // 初始化对话 & 消息（支持 Abort，防止旧请求覆盖新对话）
  // M3: device-local dialogs may bootstrap while logged out (no user).
  useEffect(() => {
    if (!pageKey || !dialogId) {
      logDialogPage("Skipping bootstrap: missing route context", {
        pageKey,
        dialogId,
        userId: user?.userId ?? null,
      });
      return;
    }
    if (!user && !isDeviceLocalDialog) {
      logDialogPage("Skipping bootstrap: guest on non-local dialog", {
        pageKey,
        dialogId,
      });
      return;
    }

    startedDialogLoadPageKeyRef.current = pageKey;
    finishedDialogLoadPageKeyRef.current = null;
    setFinishedDialogLoadTick((tick) => tick + 1);
    const bootstrapStartedAt = perfNow();
    markDialogTtfi("dialog-ttfi:bootstrap-start", {
      pageKey,
      dialogId,
      sinceMountMs: Math.round(bootstrapStartedAt - mountAtRef.current),
    });
    logDialogPage("Starting bootstrap", {
      pageKey,
      dialogId,
      userId: user?.userId ?? (isDeviceLocalDialog ? "local" : null),
      isDeviceLocalDialog,
      isNew: !!isNew,
      memberSpaceCount: memberSpaces.length,
      routeSpaceId: normalizedRouteSpaceId,
      bootstrapStartedAt,
    });

    // 进入对话即清零持久化未读（dialog 记录 unreadAt），侧边栏未读点据此消失。
    dispatch(markDialogRead({ dialogId, dialogKey: pageKey }));

    let cancelled = false;
    const initDialogDispatchResult = toBootstrapDispatchResult(
      dispatch(initDialog(pageKey)),
    );
    const initMsgsDispatchResult = toBootstrapDispatchResult(
      dispatch(
        initMsgs({
          dialogId,
          dialogKey: pageKey,
          isNew,
        }),
      ),
    );

    void (async () => {
      const initDialogTask =
        initDialogDispatchResult?.unwrap() ?? Promise.resolve(null);
      const initMsgsTask =
        initMsgsDispatchResult?.unwrap() ?? Promise.resolve(null);
      let initDialogSettledAt: number | null = null;
      let initMsgsSettledAt: number | null = null;
      // FE-09: config path finishes when initDialog settles so isResolving
      // clears without waiting on initMsgs (messages load under ChatArea).
      const initDialogTimingTask = initDialogTask.then((value) => {
        initDialogSettledAt = perfNow();
        markDialogTtfi("dialog-ttfi:init-dialog-settled", {
          pageKey,
          dialogId,
          durationMs: Math.round(initDialogSettledAt - bootstrapStartedAt),
        });
        if (!cancelled && finishedDialogLoadPageKeyRef.current !== pageKey) {
          finishedDialogLoadPageKeyRef.current = pageKey;
          setFinishedDialogLoadTick((tick) => tick + 1);
        }
        return value;
      });
      const initMsgsTimingTask = initMsgsTask.then((value) => {
        initMsgsSettledAt = perfNow();
        markDialogTtfi("dialog-ttfi:init-msgs-settled", {
          pageKey,
          dialogId,
          durationMs: Math.round(initMsgsSettledAt - bootstrapStartedAt),
        });
        return value;
      });
      try {
        const [dialogResult, msgsResult] = await Promise.allSettled([
          initDialogTimingTask,
          initMsgsTimingTask,
        ]);

        const settledAt = perfNow();
        logDialogPage("Bootstrap settled", {
          pageKey,
          dialogId,
          cancelled,
          initDialogStatus: dialogResult.status,
          initMsgsStatus: msgsResult.status,
          initDialogError:
            dialogResult.status === "rejected"
              ? String(dialogResult.reason)
              : null,
          initMsgsError:
            msgsResult.status === "rejected" ? String(msgsResult.reason) : null,
          loadedMessageCount:
            msgsResult.status === "fulfilled" && Array.isArray(msgsResult.value)
              ? msgsResult.value.length
              : null,
          initDialogDurationMs:
            initDialogSettledAt !== null
              ? Math.round(initDialogSettledAt - bootstrapStartedAt)
              : null,
          initMsgsDurationMs:
            initMsgsSettledAt !== null
              ? Math.round(initMsgsSettledAt - bootstrapStartedAt)
              : null,
          bootstrapTotalMs: Math.round(settledAt - bootstrapStartedAt),
          // TTFI path uses initDialogDurationMs; msgs may finish later.
          inputGate: "init-dialog",
        });
      } finally {
        if (cancelled) {
          logDialogPage("Bootstrap finished after cancellation", {
            pageKey,
            dialogId,
          });
        } else if (finishedDialogLoadPageKeyRef.current !== pageKey) {
          // Safety net if initDialog never attached a thenable.
          finishedDialogLoadPageKeyRef.current = pageKey;
          setFinishedDialogLoadTick((tick) => tick + 1);
        }
      }
    })();

    return () => {
      cancelled = true;
      logDialogPage("Cleaning bootstrap effect", {
        pageKey,
        dialogId,
      });
      initDialogDispatchResult?.abort?.();
      initMsgsDispatchResult?.abort?.();
    };
  }, [pageKey, user?.userId, dialogId, dispatch, isNew, isDeviceLocalDialog]);

  useEffect(() => {
    if (!pageKey || !dialogId) return;
    if (!user && !isDeviceLocalDialog) return;

    let cancelled = false;
    void (async () => {
      try {
        const ensureSpaceOutcome: unknown = dispatch(
          ensureDialogSpaceAction(pageKey, normalizedRouteSpaceId),
        );
        const ensureSpaceDispatchResult =
          toBootstrapDispatchResult(ensureSpaceOutcome);
        const resolvedSpaceId = ensureSpaceDispatchResult
          ? await ensureSpaceDispatchResult.unwrap()
          : ensureSpaceOutcome instanceof Promise
            ? await ensureSpaceOutcome
            : null;
        if (cancelled) return;
        logDialogPage("ensureDialogSpaceAction resolved", {
          pageKey,
          dialogId,
          routeSpaceId: normalizedRouteSpaceId,
          resolvedSpaceId: resolvedSpaceId ?? null,
        });
      } catch (error) {
        if (cancelled) return;
        console.warn("[DialogPage] Failed to restore dialog space:", error);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    dispatch,
    dialogId,
    ensureDialogSpaceDependency,
    isDeviceLocalDialog,
    normalizedRouteSpaceId,
    pageKey,
    user?.userId,
  ]);

  // 卸载时清理当前对话状态；流式进行中保留消息 bucket，避免 remount/StrictMode 抹掉终态前内容
  const preserveMessagesOnUnmountRef = useRef(false);
  useEffect(() => {
    preserveMessagesOnUnmountRef.current = Boolean(hasStreamingMessage);
  }, [hasStreamingMessage]);

  useEffect(() => {
    return () => {
      logDialogPage("Clearing dialog state on unmount", {
        pageKey,
        dialogId,
        preserveMessages: preserveMessagesOnUnmountRef.current,
      });
      dispatch(clearDialogState());
      if (preserveMessagesOnUnmountRef.current) {
        return;
      }
      dispatch(resetMsgs(dialogId ? { dialogId } : undefined));
    };
  }, [dialogId, dispatch, pageKey]);

  const pageTitle = useMemo(() => {
    const baseTitle = getDialogPageTitle({
      dialogTitle: currentDialogConfig?.title,
      hasStreamingMessage,
    });
    return getDialogAttentionTitle(baseTitle, attentionPending && !hasStreamingMessage);
  }, [attentionPending, currentDialogConfig?.title, hasStreamingMessage]);

  // A route switch starts a new observation window; an active turn in the
  // previous dialog must not look like a completion in the newly selected one.
  useEffect(() => {
    previousStreamingRef.current = hasStreamingMessage;
    turnStartedAtRef.current = 0;
    setAttentionPending(false);
  }, [dialogId, pageKey]);

  // Detect the actual streaming -> completed transition. Initial history load,
  // failed turns, a page that remains visible, and user aborts must not create
  // attention. The abort signal lives in the session store (clearAllStreaming
  // writes lastAbortTimestamp synchronously) so async message persistence can
  // never race it.
  const lastAbortTimestamp = useLastAbortTimestamp(dialogId);
  useEffect(() => {
    // Remember when the current turn started streaming; an abort timestamp
    // newer than that means the user stopped this turn.
    if (!previousStreamingRef.current && hasStreamingMessage) {
      turnStartedAtRef.current = Date.now();
    }
    const wasAborted =
      turnStartedAtRef.current !== 0 &&
      lastAbortTimestamp > turnStartedAtRef.current;
    const isDocumentVisible =
      typeof document === "undefined" || document.visibilityState === "visible";
    const completedWhileAway = shouldNotifyDialogCompletion({
      previousStreaming: previousStreamingRef.current,
      nextStreaming: hasStreamingMessage,
      hasAssistantMessage: !!lastAssistantMessage,
      completionOutcome: resolveDialogCompletionOutcome(
        lastAssistantMessage?.metadata,
        wasAborted,
      ),
      isDocumentVisible,
    });
    previousStreamingRef.current = hasStreamingMessage;

    if (!completedWhileAway) return;
    setAttentionPending(true);
    try {
      const AudioContextCtor =
        typeof window !== "undefined" &&
        ((window as any).AudioContext || (window as any).webkitAudioContext);
      if (AudioContextCtor) {
        const context = new AudioContextCtor();
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.frequency.value = 880;
        gain.gain.setValueAtTime(0.08, context.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.18);
        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.start();
        oscillator.stop(context.currentTime + 0.18);
        const closeContext = () => void context.close().catch(() => undefined);
        oscillator.addEventListener("ended", closeContext, { once: true });
        window.setTimeout(closeContext, 500);
        void context.resume().catch(() => undefined);
      }
    } catch {
      // Browser autoplay policy or an unavailable audio API must not affect chat.
    }
  }, [hasStreamingMessage, lastAbortTimestamp, lastAssistantMessage]);

  useEffect(() => {
    if (typeof document === "undefined" || !attentionPending) return;
    const clearAttention = () => setAttentionPending(false);
    document.addEventListener("visibilitychange", clearAttention);
    window.addEventListener("focus", clearAttention);
    return () => {
      document.removeEventListener("visibilitychange", clearAttention);
      window.removeEventListener("focus", clearAttention);
    };
  }, [attentionPending]);

  // 同步浏览器 tab 标题
  useEffect(() => {
    if (typeof document === "undefined") return;
    if (!pageTitle) return;
    document.title = pageTitle;
    logDialogPage("Updated document title", {
      pageKey,
      dialogId,
      pageTitle,
    });
  }, [dialogId, pageKey, pageTitle]);

  // 浏览器通知：页面不在前台且有新的助手消息时，简单提示
  useEffect(() => {
    const notificationState = resolveDialogNotificationState({
      lastAssistantMessageId: lastAssistantMessage?.id,
      hasNotificationApi:
        typeof window !== "undefined" && typeof Notification !== "undefined",
      permission:
        typeof Notification === "undefined"
          ? "unsupported"
          : Notification.permission,
      isDocumentVisible:
        typeof document !== "undefined" &&
        document.visibilityState === "visible",
      lastNotifiedMessageId: lastNotifiedIdRef.current,
      dialogTitle: currentDialogConfig?.title,
    });

    if (!notificationState.shouldNotify) {
      logDialogPage("Skipping notification", {
        pageKey,
        dialogId,
        messageId: lastAssistantMessage?.id ?? null,
        reason: notificationState.reason,
        permission:
          typeof Notification === "undefined"
            ? "unsupported"
            : Notification.permission,
      });
      return;
    }

    lastNotifiedIdRef.current = lastAssistantMessage?.id ?? null;

    try {
      new Notification(notificationState.title, {
        body: "有新的回复",
        tag: lastAssistantMessage?.id,
      });
      logDialogPage("Notification sent", {
        pageKey,
        dialogId,
        messageId: lastAssistantMessage?.id ?? null,
        title: notificationState.title,
      });
    } catch (notificationError) {
      // 部分环境可能抛错，这里直接吞掉即可
      console.warn("[DialogPage] Notification failed:", notificationError);
    }
  }, [currentDialogConfig?.title, dialogId, lastAssistantMessage, pageKey]);

  // Space context for this surface: an existing dialog uses its own record's
  // spaceId; a new dialog shell uses the explicit route spaceId. The residual
  // global current Space is deliberately not consulted, and an absent id
  // renders nothing. `cwd` is only a separate segment when it is an explicit
  // per-dialog override (a bound Project), never the Space binding itself.
  const renderSpaceContextBadge = () => {
    const spaceId = currentDialogConfig?.spaceId ?? routeSpaceId;
    if (!spaceId) return null;
    return (
      <SpaceContextBadge
        spaceId={spaceId}
        cwd={dialogFolder}
        cwdIsOverride={!!dialogProjectId}
      />
    );
  };

  const renderInheritedContextBanner = () => {
    if (!inheritedContextBanner) return null;

    const description = t(
      inheritedContextBanner.translationKey,
      inheritedContextBanner.fallback,
      inheritedContextBanner.params,
    );

    return (
      <div
        {...stylex.props(dialogPageStyles.contextBanner)}
        role="status"
        aria-live="polite"
      >
        <div {...stylex.props(dialogPageStyles.contextBannerInner)}>
          <span {...stylex.props(dialogPageStyles.contextBannerText)}>{description}</span>
          <button
            type="button"
            {...stylex.props(dialogPageStyles.contextBannerLink)}
            onClick={() => {
              logDialogPage("Navigating to inherited source dialog", {
                pageKey,
                dialogId,
                inheritedFromDialogKey: inheritedContextBanner.sourceDialogKey,
              });
              navigate(buildDialogUrl(inheritedContextBanner.sourceDialogKey));
            }}
          >
            {t("openSourceDialog", "查看原对话")}
          </button>
        </div>
      </div>
    );
  };

  const renderContent = () => {
    if (!hasMounted && pageKey && dialogId) {
      return <PageLoading message="加载对话数据" />;
    }

    // 未登录：账号私有对话仍走访客引导；设备本地对话解锁 chat-area（M3）
    if (!isLoggedIn && !isDeviceLocalDialog) {
      logDialogPage("Guest hit private dialog route", {
        pageKey,
        dialogId,
      });
      return (
        <Suspense fallback={<PageLoading message="检查权限" />}>
          <div style={{ flex: 1 }}>
            <GuestGuide
              title={t("privateDialogGuestTitle", "这是私有对话链接")}
              description={t(
                "privateDialogGuestHint",
                "当前 /dialog-… 路由只对登录且有权限的账号可见。若要把这段对话发给别人，请改用 /share/<token> 链接。",
              )}
            />
          </div>
        </Suspense>
      );
    }

    // 初次加载：只等 dialog config bootstrap/resolve。
    // FE-09: 不因 isLoadingInitial（initMsgs）阻塞输入壳挂载。
    if (
      !canRenderNewDialogShell &&
      (isBootstrappingSelectedDialog || isResolvingSelectedDialog)
    ) {
      return <PageLoading message="加载对话数据" />;
    }

    // 错误态：对话配置已加载时，保留对话视图，仅显示内联错误提示
    if (error && currentDialogConfig && dialogId) {
      return (
        <>
          {renderInheritedContextBanner()}
          {renderSpaceContextBadge()}
          <div
            style={{
              padding: "8px 16px",
              background: "var(--errorBg, #fff0f0)",
              color: "var(--errorText, #c00)",
              fontSize: "var(--fontSize-sm)",
              borderBottom: "1px solid var(--errorBorder, #fcc)",
              flexShrink: 0,
            }}
          >
            ⚠️ {error.message || t("loadError", "加载出错，部分消息可能不完整")}
          </div>
          <ChatArea
            dialogId={dialogId}
            runtimeOptions={dialogFolder ? { cwd: dialogFolder, workspaceToolsHint: true } : undefined}
            composerBlockedReason={projectFolderMissing ? "关联的本地项目目录不可用。请恢复项目文件夹后再发送消息，避免在错误目录执行。" : undefined}
            scrollContainerSelector=".DialogPage__messages"
            messagesClassName={DIALOG_PAGE_MESSAGES_CLASS}
            messagesOverlay={<DialogActionsOverlay />}
          />
        </>
      );
    }

    // 严重错误：对话配置无法加载且不是新对话的外壳时，显示错误页
    if (error && !canRenderNewDialogShell) {
      return (
        <Suspense fallback={<PageLoading />}>
          <div style={{ flex: 1 }}>
            <ErrorView error={error} />
          </div>
        </Suspense>
      );
    }

    // 正常对话
    if (currentDialogConfig && dialogId) {
      return (
        <>
          {renderInheritedContextBanner()}
          {renderSpaceContextBadge()}
          <ChatArea
            dialogId={dialogId}
            runtimeOptions={dialogFolder ? { cwd: dialogFolder, workspaceToolsHint: true } : undefined}
            composerBlockedReason={projectFolderMissing ? "关联的本地项目目录不可用。请恢复项目文件夹后再发送消息，避免在错误目录执行。" : undefined}
            scrollContainerSelector=".DialogPage__messages"
            messagesClassName={DIALOG_PAGE_MESSAGES_CLASS}
            messagesOverlay={<DialogActionsOverlay />}
          />
        </>
      );
    }

    if (canRenderNewDialogShell && dialogId) {
      return (
        <>
          {renderSpaceContextBadge()}
          {error && (
            <div
              style={{
                padding: "8px 16px",
                background: "var(--errorBg, #fff0f0)",
                color: "var(--errorText, #c00)",
                fontSize: "var(--fontSize-sm)",
                borderBottom: "1px solid var(--errorBorder, #fcc)",
                flexShrink: 0,
              }}
            >
              ⚠️{" "}
              {error.message || t("loadError", "加载出错，部分消息可能不完整")}
            </div>
          )}
          <ChatArea
            dialogId={dialogId}
            runtimeOptions={dialogFolder ? { cwd: dialogFolder, workspaceToolsHint: true } : undefined}
            composerBlockedReason={projectFolderMissing ? "关联的本地项目目录不可用。请恢复项目文件夹后再发送消息，避免在错误目录执行。" : undefined}
            scrollContainerSelector=".DialogPage__messages"
            messagesClassName={DIALOG_PAGE_MESSAGES_CLASS}
            messagesOverlay={<DialogActionsOverlay />}
          />
        </>
      );
    }
    // Dialog config 加载失败（如对话已删除）
    if (configError && dialogId && !currentDialogConfig) {
      return (
        <div
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            padding: "var(--space-5)",
            color: "var(--textSecondary)",
            gap: "var(--space-3)",
          }}
        >
          <div style={{ fontSize: "var(--fontSize-lg)", fontWeight: 500 }}>
            {t("dialogNotFound", "对话不存在或已被删除")}
          </div>
          <div style={{ fontSize: "var(--fontSize-sm)", color: "var(--textTertiary)" }}>
            {configError}
          </div>
        </div>
      );
    }

    // 未选择对话
    return (
      <div
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "var(--space-5)",
          color: "var(--textSecondary)",
        }}
      >
        {t("selectADialog")}
      </div>
    );
  };

  // Prefer the record's authoritative owner: both owner and dialog IDs may contain
  // hyphens. Only use the legacy parser when the record has no owner evidence.
  const dialogOwnerId = useMemo(() => {
    if (!pageKey) return "";
    const owner = typeof currentDialogConfig?.userId === "string" ? currentDialogConfig.userId.trim() : "";
    if (owner) {
      if (currentDialogConfig?.dbKey !== pageKey) return "";
      const prefix = buildDialogKey(owner, "");
      return pageKey.startsWith(prefix) && pageKey.length > prefix.length ? owner : "";
    }
    return parseDialogKey(pageKey)?.userId ?? "";
  }, [pageKey, currentDialogConfig?.dbKey, currentDialogConfig?.userId]);

  const shouldShowChildRunObserver =
    isLoggedIn &&
    !!dialogId &&
    (renderMode === "chat-area" || renderMode === "inline-error");

  return (
    <>
      {/* 聊天页根容器：负责整页宽度 / 左右安全区 / 垂直布局 */}
      <div {...stylex.props(dialogPageStyles.shell)}>
        <div
          data-hook="dialog-esc-dp-root"
          {...stylex.props(
            dialogPageStyles.root,
            (shouldShowDraftPanel || shouldShowChildRunObserver) &&
              dialogPageStyles.rootWithSidePanel,
          )}
        >
          {backgroundFollowing && (
            <div role="status" aria-live="polite" {...stylex.props(dialogPageStyles.backgroundWakeHint)}>
              {t("dialogBackgroundWake.following", { defaultValue: "AI 正在跟进…" })}
            </div>
          )}
          {/* F1: intended runtime target (runtimeBinding.target → /api/machines
              name). Labeled "意图" — the actual per-tool/per-run host is shown
              separately from server-projected executionLocation. */}
          <DialogRuntimeTargetBadge
            runtimeBinding={
              (currentDialogConfig as { runtimeBinding?: Record<string, unknown> | null } | null)
                ?.runtimeBinding
            }
          />
          {currentDialogConfig && dialogId ? (
            <DialogRelationSection
              dialogId={dialogId}
              ownerId={dialogOwnerId}
              parentDialogId={
                (currentDialogConfig as { parentDialogId?: string } | null)
                  ?.parentDialogId ?? null
              }
            />
          ) : null}
          {renderContent()}
        </div>
        {shouldShowDraftPanel && latestAgentDraft && (
          <AgentDraftPanel
            initialDraft={latestAgentDraft}
            version={latestAgentDraftState?.version ?? null}
            createdAgent={
              latestAgentDraftState?.kind === "created"
                ? latestAgentDraftState.createdAgent
                : null
            }
            onClose={() => {
              const next = new URLSearchParams(location.search);
              next.delete("draftPanel");
              const query = next.toString();
              navigate(
                `${location.pathname}${query ? `?${query}` : ""}${location.hash || ""}`,
              );
            }}
          />
        )}
        {shouldShowChildRunObserver && dialogId ? (
          <ChildRunObserverPanel
            key={dialogId}
            parentThreadId={dialogId}
            messages={messages}
            dialogKey={pageKey}
            mainAgentKey={resolveDialogRuntimeAgentKey(currentDialogConfig)}
            builtinAgent={resolveDialogRuntimeAgentConfig(currentDialogConfig)}
          />
        ) : null}
        {liveAudioAgentKey && currentDialogConfig?.dbKey === pageKey && (
          <DialogLiveVoiceEntry key={JSON.stringify([pageKey, liveAudioAgentKey])} agentId={liveAudioAgentKey} dialogId={pageKey} />
        )}
      </div>
    </>
  );
};

export default DialogPage;

function DialogLiveVoiceEntry({ agentId, dialogId }: { agentId: string; dialogId: string }) {
  const { t } = useTranslation("chat");
  const { data, error } = useFetchData<Agent>(agentId);
  const provider = liveVoiceProviderForLoadedAgent(agentId, { data, error });
  const { currentServer, currentToken } = useRuntimeSnapshot();
  const { currentServer: selectedServer } = useRuntimeServers();
  // Ordinary desktop routing deliberately normalizes machine-local targets
  // away. Preserve the explicit loopback selection for voice only; the
  // panel still requires a native grant before forwarding a cross-origin token.
  const voiceServer = getIsDesktopApp() && isLoopbackUrl(selectedServer) ? selectedServer : currentServer;
  const [dismissed, setDismissed] = useState(false);
  if (!provider) return null;
  if (dismissed) return <button type="button" onClick={() => setDismissed(false)}>{t("liveVoice.start", "Start live voice")}</button>;
  return <LiveVoicePanel agentId={agentId} dialogId={dialogId} provider={provider}
    currentServer={voiceServer} token={currentToken} onClose={() => setDismissed(true)} />;
}

/**
 * 对话页右上角的悬浮动作菜单：0 高度 sticky 容器（不占行高），
 * 菜单项与回调完全复用 DialogMenu 的现有实现。
 */
const DialogActionsOverlay: React.FC = () => {
  const s = useTopBarStateContext();
  const currentDialog = useCurrentDialogConfig();
  if (!s || !currentDialog) return null;
  return (
    <div className="dialog-page__actions-float">
      <DialogMenu
        variant="actions"
        currentDialog={currentDialog}
        showShareButton={s.showShareButton}
        canDelete={!!(s.deleteContext && s.deleteKey)}
        showFavorite={false}
        onShare={s.handleOpenShare}
        onDelete={s.handleOpenDeleteConfirm}
      />
    </div>
  );
};
