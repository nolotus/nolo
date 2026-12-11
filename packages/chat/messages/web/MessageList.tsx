import { useDialogMessages, useLastAssistantMessageId } from "chat/messages/storeMessage";
// 文件路径: packages/chat/messages/web/MessageList.tsx

import * as stylex from "@stylexjs/stylex";
import { useTranslation } from "app-contracts/i18n/react";
import React, {
  useRef,
  useLayoutEffect,
  useCallback,
  useState,
  useEffect,
  useMemo,
  Component,
} from "react";
import { useAppDispatch } from "app/store";
import {
  useForegroundTurnSettledVisible,
  useHasStreamingMessage,
  loadOlderMessages,
  useMessagesLoadingState,
} from "chat/messages/messageSlice";
import MessageItem from "./MessageItem";
import { ToolMessageItem } from "./ToolMessageItem";
import ToolMessageGroup from "./ToolMessageGroup";
import {
  createToolEntryGrouper,
  createSettledToolMessagesProjector,
  type GroupedRenderEntry,
} from "./groupToolEntries";
import ChildRunEventRow, {
  mergeWakeEventsIntoEntries,
  type RenderEntry,
} from "./ChildRunEventRow";
import TopLoadingIndicator from "./TopLoadingIndicator";
import { messagesStyles as styles } from "./messagesStyles";
import { withLiteralClass } from "./toolMessageShared";
import "./messagesStylexEscapeHatch.css";
import { ScrollToBottomButton } from "chat/web/ScrollToBottomButton";
import { ScrollToTopButton } from "chat/web/ScrollToTopButton";
import { useChatUiPreferences } from "app/settings/userPreferencesStore";

import { useActiveControllers, useDialogTurnPhase } from "chat/dialog/dialogSlice";
import { useCurrentDialogConfig } from "chat/dialog/useCurrentDialogConfig";
import { createDialog } from "chat/dialog/dialogSlice";
import { buildDialogUrl } from "chat/dialog/dialogUrl";
import {
  getQuickChatFirstMessageText,
  type QuickChatRouteState,
} from "chat/dialog/dialogPageRenderMode";
import { useUserId } from "identity";
import { useLocation, useNavigate } from "app-contracts/routing";
import { AppRoutePaths } from "app/constants/routePaths";
import { useLoopStopReason } from "./useLoopStopReason";
import { LoopStopBadge } from "./LoopStopBadge";
import { isHiddenOrchestratorToolMessage } from "../toolPresentation";
import { isDuplicatedAgentRunStartReceipt } from "./agentRunStartReceipt";
import { useAgentRunFixedAreaCoveredIds } from "chat/web/useAgentRunFixedAreaCoverage";
import {
  groupContextualNotices,
  type ContextualNoticeGroup,
} from "../contextualFragment";
import { extractTextFromContent } from "../extractTextFromContent";
import { toolMessageNeedsDefaultExpansion } from "../toolPresentation";
import {
  hasVisibleAssistantContent,
  isAssistantToolStub,
  isIntermediateAssistantProgress,
  shouldAutoCollapseToolGroup,
} from "./assistantReplyPendingState";
import { extractCustomId } from "core/prefix";
import {
  useAllToolRuns,
  hydrateToolRunsFromMessages,
} from "ai/tools/toolRunStore";
import { finalizeConfirmedToolMessages } from "../toolThunks";
import { Brain as LuBrain } from "lucide-react";
import { getSavedMemories } from "../savedMemories";
import { AssistantReplyPending } from "./AssistantReplyPending";
import { deriveConversationActivity } from "../../runtime/conversationActivity";
import { IntermediateNarrationRow } from "./IntermediateNarrationRow";
import { messageRowSpacing } from "./messageRowSpacing";

/** The pending indicator stands in for the assistant reply that is about to arrive. */
const PENDING_ASSISTANT_ENTRY = { type: "single", message: { role: "assistant" } };

const LOAD_THRESHOLD = 50;
const DEFAULT_SCROLL_CONTAINER_SELECTOR = ".MainLayout__main";

// 动态计算"接近底部"阈值，适配不同屏幕
const getNearBottomThreshold = () =>
  Math.min(window.innerHeight * 0.15, 200);

export function updateSentMessageSpace(scroller: HTMLElement, row: HTMLElement, spacer: HTMLElement): number {
  const target = scroller.scrollTop + row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  const contentHeight = scroller.scrollHeight - spacer.offsetHeight;
  spacer.style.height = `${Math.max(0, target + scroller.clientHeight - contentHeight)}px`;
  return target;
}

/**
 * Syncs `data-top-scroll` / `data-bottom-scroll` on the chat scroll container only
 * when the threshold crossing actually changes, avoiding redundant DOM attribute writes
 * on every streaming token or scroll frame.
 */
export function syncScrollShadowAttrs(scroller: HTMLElement): boolean {
  const distanceFromBottom =
    scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
  const wantTop = scroller.scrollTop > 1;
  const wantBottom = distanceFromBottom > 1;
  let mutated = false;

  if (wantTop) {
    if (!scroller.hasAttribute("data-top-scroll")) {
      scroller.setAttribute("data-top-scroll", "");
      mutated = true;
    }
  } else if (scroller.hasAttribute("data-top-scroll")) {
    scroller.removeAttribute("data-top-scroll");
    mutated = true;
  }

  if (wantBottom) {
    if (!scroller.hasAttribute("data-bottom-scroll")) {
      scroller.setAttribute("data-bottom-scroll", "");
      mutated = true;
    }
  } else if (scroller.hasAttribute("data-bottom-scroll")) {
    scroller.removeAttribute("data-bottom-scroll");
    mutated = true;
  }

  return mutated;
}

type ScrollMessage = { id: string; role: string };
export function createMessageScrollState() {
  return { dialogId: null as string | null, initial: true, tailId: null as string | null };
}
export function nextMessageScroll(
  state: ReturnType<typeof createMessageScrollState>, dialogId: string, isNew: boolean, messages: ScrollMessage[],
): { type: "initial" | "none" } | { type: "anchor"; id: string } {
  if (state.dialogId !== dialogId) {
    state.dialogId = dialogId;
    state.initial = true;
    state.tailId = null;
  }
  if (state.initial && !isNew && messages.length === 0) return { type: "none" };
  if (state.initial && !isNew) {
    state.initial = false;
    state.tailId = messages.at(-1)?.id ?? null;
    return { type: "initial" };
  }
  state.initial = false;
  const tailIndex = state.tailId === null ? -1 : messages.findIndex((message) => message.id === state.tailId);
  const appended = state.tailId !== null && tailIndex < 0 ? [] : messages.slice(tailIndex + 1);
  state.tailId = messages.at(-1)?.id ?? null;
  const user = [...appended].reverse().find((message) => message.role === "user");
  return user ? { type: "anchor", id: user.id } : { type: "none" };
}

interface MessagesListProps {
  dialogId: string;
  scrollContainerSelector?: string;
}

interface MessageRowErrorBoundaryProps {
  children: React.ReactNode;
}

interface MessageRowErrorBoundaryState {
  hasError: boolean;
}

class MessageRowErrorBoundary extends Component<
  MessageRowErrorBoundaryProps,
  MessageRowErrorBoundaryState
> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error("Message row render failed:", error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="chat-messages__item-error">
          这条消息加载失败
        </div>
      );
    }
    return this.props.children;
  }
}

type RenderableMessage = any;

const buildMessageRenderEntries = (
  messages: RenderableMessage[],
  coveredAgentRunIds?: ReadonlySet<string>
): GroupedRenderEntry[] => {
  const entries: GroupedRenderEntry[] = [];

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (!msg || typeof msg.id !== "string") continue;
    if (isHiddenOrchestratorToolMessage(msg)) continue;
    // Web 端去重：同一 run 已被 composer 上方固定运行区逐行展示时，成功的
    // startAgentRun 回执不再重复占一行（失败/pending/未覆盖一律保留）。
    // 过滤发生在分组之前，组内条数（`N tools`）与相邻分组一并收敛，不留空壳。
    if (isDuplicatedAgentRunStartReceipt(msg, coveredAgentRunIds)) continue;
    if (isAssistantToolStub(msg)) continue;

    // An empty assistant row at the start of a tool loop is only a transport
    // placeholder. Keep an empty final reply so MessageContent can show its
    // retry affordance, but do not render the placeholder when this turn has
    // visible work/content before the next user message.
    const isEmptyAssistant =
      msg.role === "assistant" &&
      !hasVisibleAssistantContent(msg) &&
      (!Array.isArray(msg.tool_calls) || msg.tool_calls.length === 0);
    if (isEmptyAssistant) {
      let hasLaterVisibleTurnContent = false;
      for (let j = i + 1; j < messages.length; j += 1) {
        const next = messages[j];
        if (!next || isHiddenOrchestratorToolMessage(next) || isAssistantToolStub(next)) continue;
        if (next.role === "user") break;
        if (
          next.role === "tool" ||
          (next.role === "assistant" &&
            (hasVisibleAssistantContent(next) || Array.isArray(next.tool_calls)))
        ) {
          hasLaterVisibleTurnContent = true;
          break;
        }
      }
      if (hasLaterVisibleTurnContent) continue;
    }

    entries.push({ type: "single", key: msg.id, message: msg });
  }

  return entries;
};

const MessagesList: React.FC<MessagesListProps> = ({
  dialogId,
  scrollContainerSelector,
}) => {
  const dispatch = useAppDispatch();
  const listRef = useRef<HTMLDivElement>(null);

  const messages = useDialogMessages(dialogId);
  const location = useLocation();
  const currentUserId = useUserId();
  // 固定运行区（composer 上方 AgentRunsPanel）的覆盖范围：与 MessageInputCore
  // 传 `agentRunScope` 的条件一致（有登录用户 + 当前对话）。固定区未挂载时
  // 集合为空 → 回执全部保留。
  const agentRunScope =
    currentUserId && dialogId
      ? { userId: currentUserId, dialogId }
      : undefined;
  const coveredAgentRunIds = useAgentRunFixedAreaCoveredIds(agentRunScope);
  // 快速对话跳转过来时，首条用户消息是异步落库的，会晚于 AI 流出现。
  // 用路由携带的文本先渲染一条乐观 user 气泡，真实消息落库后（store 里出现
  // 任一 user 消息）自动撤下，避免"先看到 AI，我的消息才补上"的错序闪烁。
  const quickChatFirstMessageText = getQuickChatFirstMessageText(
    location.state as QuickChatRouteState,
  );
  const displayMessages = useMemo(() => {
    if (!quickChatFirstMessageText) return messages;
    if (messages.some((message: any) => message?.role === "user")) {
      return messages;
    }
    const optimisticUserMessage = {
      id: "__optimistic_quickchat_user__",
      role: "user",
      content: quickChatFirstMessageText,
      userId: currentUserId,
      dialogId,
    };
    return [optimisticUserMessage, ...messages];
  }, [messages, quickChatFirstMessageText, currentUserId, dialogId]);
  const { isLoadingOlder, hasMoreOlder, olderLoadError } = useMessagesLoadingState(dialogId);
  // Wave11: read streaming flag from the session store index via
  // useSyncExternalStore, not a Redux selector, so
  // streaming-token mutations re-render without scanning Redux msgs.
  const hasStreamingMessage = useHasStreamingMessage(dialogId);
  // Visible turn-settled fact: after the SSE `done` frame the client stops its
  // visible busy projection while the send/Stop gate may still be held for the
  // canonical handoff. Without this the pending row falls back to "正在处理…".
  const foregroundTurnSettledVisible = useForegroundTurnSettledVisible(dialogId);
  // Primitive id only — content stream tokens must not invalidate list-level branch flags.
  const lastAssistantMessageId = useLastAssistantMessageId(dialogId) ?? null;

  const currentDialogConfig = useCurrentDialogConfig();
  const activeDialogKey =
    currentDialogConfig?.dbKey &&
    extractCustomId(currentDialogConfig.dbKey) === dialogId
      ? currentDialogConfig.dbKey
      : undefined;
  const activeControllers = useActiveControllers(activeDialogKey);
  const dialogTurnPhase = useDialogTurnPhase(activeDialogKey);
  const isRunning =
    !!activeDialogKey && Object.keys(activeControllers).length > 0;
  const loopStopReason = useLoopStopReason(isRunning);
  const allToolRuns = useAllToolRuns();
  const currentMessageIds = useMemo(
    () => new Set(messages.map((message: any) => message?.id).filter(Boolean)),
    [messages]
  );
  const hasUnresolvedConfirmRun = useMemo(
    () =>
      allToolRuns.some(
        (run) =>
          currentMessageIds.has(run.messageId) &&
          run.interaction === "confirm" &&
          (run.status === "pending" || run.status === "running")
      ),
    [allToolRuns, currentMessageIds]
  );
  const visibleLoopStopReason =
    loopStopReason === "pending" && !hasUnresolvedConfirmRun
      ? null
      : loopStopReason;

  // 历史装载回灌：确认卡查的是内存 toolRun store，而 run 只在本次会话的流里
  // 创建。消息装载（刷新页面 / 重进对话 / 跨轮次 / 后台合并）后必须把
  // toolPayload.status === "pending" 的持久化工具消息写回 store，否则确认卡
  // 再也渲染不出来，待确认的操作永远点不到（2026-10-12 缺陷）。
  // 幂等：已存在的 run 由 store 跳过，不会覆盖本会话已确认/执行中的状态。
  //
  // 反方向的对账（M1）：确认栏/媒体卡片走 executeToolRun，只推进内存 run、
  // 从不回写消息行，落盘会一直是 pending —— 于是「点确认 → 执行成功 → 刷新」
  // 会把已执行的确认复活，再点一次即重复执行（email_send 不可逆）。所以装载时
  // 也把「run 已 succeeded、消息行仍 pending」的行写回 succeeded。
  const toolHydrationSignature = useMemo(() => {
    const toolStates: string[] = [];
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i] as { id?: string; role?: string; toolPayload?: { status?: string } } | undefined;
      if (m && (m.role === "tool" || m.toolPayload)) {
        toolStates.push(`${m.id ?? i}:${m.toolPayload?.status ?? ""}`);
      }
    }
    return `${dialogId}|${messages.length}|${toolStates.join(",")}`;
  }, [dialogId, messages]);

  useEffect(() => {
    hydrateToolRunsFromMessages(messages);
    void finalizeConfirmedToolMessages(dispatch, messages);
  }, [toolHydrationSignature, dispatch]);

  const navigate = useNavigate();

  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [showScrollToTop, setShowScrollToTop] = useState(false);

  const { showScrollToTopButton: scrollToTopEnabled, showScrollToBottomButton: scrollToBottomEnabled } = useChatUiPreferences();
  // 首次加载标记：跳过入场动画，避免大量消息时动画过慢
  const [isInitialRender, setIsInitialRender] = useState(true);

  const stateRef = useRef({
    isLoadingOlder: false,
    hasOlderLoadError: false,
    hasMoreOlder: true,
    scrollContainer: null as HTMLElement | null,
    isNearBottom: true,
  });
  // RAF 节流 id
  const rafIdRef = useRef<number | null>(null);
  const scrollStateRef = useRef(createMessageScrollState());
  const spacerRef = useRef<HTMLDivElement>(null);
  const anchoredRowRef = useRef<HTMLElement | null>(null);

  stateRef.current.isLoadingOlder = isLoadingOlder;
  stateRef.current.hasOlderLoadError = !!olderLoadError;
  stateRef.current.hasMoreOlder = hasMoreOlder;

  // NEW: handleCreateNewDialog
  const handleCreateNewDialog = useCallback(async () => {
    if (!currentDialogConfig || !currentDialogConfig.agentKeys) return;

    try {
      const result = await dispatch(
        createDialog({
          agentKeys: currentDialogConfig.agentKeys,
          category: currentDialogConfig.category,
          inheritFromDialogKey: currentDialogConfig.dbKey,
        })
      ).unwrap();

      if (result && result.dbKey) {
        navigate(buildDialogUrl(result.dbKey, result.spaceId), {
          state: { isNew: true },
        });
      }
    } catch (err) {
      console.error("Failed to create inherited dialog:", err);
    }
  }, [dispatch, currentDialogConfig, navigate]);

  // 查找滚动容器
  const getScroller = useCallback(() => {
    const selector =
      scrollContainerSelector ?? DEFAULT_SCROLL_CONTAINER_SELECTOR;

    return listRef.current?.closest(selector) as HTMLElement | null;
  }, [scrollContainerSelector]);

  // 将滚动状态写到容器 dataset 上，CSS 用属性选择器切换 mask-image。
  // 直接写 dataset 不触发 React 重渲染；scroll 事件本身已节流到一帧一次。
  // 1px 阈值规避浮点抖动。标记 data-nolo-chat-scroll-shadow 让 CSS 只在
  // 聊天页面激活渐隐，不污染其它共用 .MainLayout__main 的页面。
  const updateScrollShadowAttrs = useCallback(() => {
    const scroller = stateRef.current.scrollContainer;
    if (!scroller) return;
    syncScrollShadowAttrs(scroller);
  }, []);


  // 使用 rAF 节流的滚到底部方法，避免流式输出时高频 scrollTo
  const scrollToBottomRAF = useCallback(
    (behavior: ScrollBehavior = "smooth") => {
      if (rafIdRef.current) return; // 已有一帧在排队
      rafIdRef.current = requestAnimationFrame(() => {
        rafIdRef.current = null;
        const scroller = getScroller() ?? stateRef.current.scrollContainer;
        if (!scroller) return;
        scroller.scrollTo({ top: scroller.scrollHeight, behavior });
      });
    },
    [getScroller]
  );

  // A new user row is aligned once; subsequent reply growth never triggers a scroll.
  useLayoutEffect(() => {
    const scroller = getScroller();
    if (!scroller) return;
    stateRef.current.scrollContainer = scroller;
    if (!scroller.hasAttribute("data-nolo-chat-scroll-shadow")) {
      scroller.setAttribute("data-nolo-chat-scroll-shadow", "");
    }
    updateScrollShadowAttrs();

    const previousDialogId = scrollStateRef.current.dialogId;
    const action = nextMessageScroll(scrollStateRef.current, dialogId, !!(location.state as QuickChatRouteState)?.isNew, messages);
    if (previousDialogId !== dialogId) {
      anchoredRowRef.current = null;
      if (spacerRef.current) spacerRef.current.style.height = "0px";
      setShowScrollToBottom(false);
      setShowScrollToTop(false);
      setIsInitialRender(true);
    }
    if (action.type === "initial") {
      requestAnimationFrame(() => {
        if (scrollStateRef.current.dialogId !== dialogId) return;
        scroller.scrollTo({ top: scroller.scrollHeight, behavior: "auto" });
        setIsInitialRender(false);
      });
    } else if (action.type === "anchor" && spacerRef.current) {
      setIsInitialRender(false);
      const row = Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-scroll-user-id]") ?? [])
        .find((element) => element.dataset.scrollUserId === String(action.id));
      if (row) {
        anchoredRowRef.current = row;
        const target = updateSentMessageSpace(scroller, row, spacerRef.current);
        scroller.scrollTo({ top: target, behavior: "auto" });
      }
    }
  }, [dialogId, messages, getScroller, updateScrollShadowAttrs, location.state]);

  useEffect(() => {
    const list = listRef.current?.querySelector<HTMLElement>(".chat-messages__list");
    if (!list || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const scroller = getScroller();
      if (scroller && anchoredRowRef.current?.isConnected && spacerRef.current) {
        updateSentMessageSpace(scroller, anchoredRowRef.current, spacerRef.current);
      }
    });
    observer.observe(list);
    const scroller = getScroller();
    if (scroller) observer.observe(scroller);
    return () => observer.disconnect();
  }, [getScroller, dialogId]);

  // 清理 rAF
  useEffect(() => {
    return () => {
      if (rafIdRef.current) cancelAnimationFrame(rafIdRef.current);
    };
  }, []);

  // Keep oldest message cursor in a ref so streaming token updates never churn
  // handleLoadOlder / handleScroll or tear down the scroll listener & shadow mask.
  const oldestBeforeKeyRef = useRef<string | null>(null);
  oldestBeforeKeyRef.current =
    messages.length > 0 ? ((messages[0] as any).dbKey ?? messages[0].id ?? null) : null;

  // 加载旧消息
  const handleLoadOlder = useCallback((retry = false) => {
    const beforeKey = oldestBeforeKeyRef.current;
    if (
      stateRef.current.isLoadingOlder ||
      (!retry && stateRef.current.hasOlderLoadError) ||
      !stateRef.current.hasMoreOlder ||
      !beforeKey
    )
      return;

    const scroller = getScroller();
    if (!scroller) return;
    if (!retry && scroller.scrollHeight <= scroller.clientHeight + 20) return;

    const prevScrollHeight = scroller.scrollHeight;
    const prevScrollTop = scroller.scrollTop;

    dispatch(
      loadOlderMessages({
        dialogId,
        dialogKey: currentDialogConfig?.dbKey,
        beforeKey,
      })
    ).then(() => {
      const currentScroller = getScroller();
      if (!currentScroller) return;

      const heightDiff = currentScroller.scrollHeight - prevScrollHeight;
      // 恢复旧位置
      currentScroller.scrollTop = prevScrollTop + heightDiff;
      // prepend 后 scrollTop 已改变（已离开顶部），data-top-scroll 也已变；
      // 这里需要主动刷新一次，否则 mask 不会及时出现。
      requestAnimationFrame(updateScrollShadowAttrs);
    });
  }, [dispatch, dialogId, currentDialogConfig?.dbKey, getScroller, updateScrollShadowAttrs]);

  // 滚动监听（自适应阈值）
  const handleScroll = useCallback(() => {
    const scroller = stateRef.current.scrollContainer;
    if (!scroller) return;

    const isScrollable = scroller.scrollHeight > scroller.clientHeight + 20;
    if (isScrollable && scroller.scrollTop < LOAD_THRESHOLD) {
      handleLoadOlder();
    }

    const threshold = getNearBottomThreshold();
    const distanceFromBottom =
      scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;

    stateRef.current.isNearBottom = distanceFromBottom <= threshold;
    setShowScrollToBottom(distanceFromBottom > 100);
    setShowScrollToTop(scroller.scrollTop > 100);
    updateScrollShadowAttrs();
  }, [handleLoadOlder, updateScrollShadowAttrs]);

  const handleScrollRef = useRef(handleScroll);
  handleScrollRef.current = handleScroll;

  // 绑定滚动事件（仅随容器挂载/卸载，避免流式 token 更新反复拆装监听并闪烁遮罩）
  useEffect(() => {
    const scroller = getScroller();
    if (!scroller) return;

    stateRef.current.scrollContainer = scroller;
    const onScroll = () => handleScrollRef.current();
    scroller.addEventListener("scroll", onScroll, { passive: true });

    return () => {
      scroller.removeEventListener("scroll", onScroll);
      scroller.removeAttribute("data-nolo-chat-scroll-shadow");
      scroller.removeAttribute("data-top-scroll");
      scroller.removeAttribute("data-bottom-scroll");
      if (stateRef.current.scrollContainer === scroller) {
        stateRef.current.scrollContainer = null;
      }
    };
  }, [getScroller]);

  // 回到底部按钮
  const scrollToBottom = useCallback(() => {
    scrollToBottomRAF("smooth");
  }, [scrollToBottomRAF]);

  // 回到顶部按钮
  const scrollToTop = useCallback(() => {
    const scroller = getScroller() ?? stateRef.current.scrollContainer;
    if (!scroller) return;
    scroller.scrollTo({ top: 0, behavior: "smooth" });
  }, [getScroller]);

  const renderMessages = displayMessages;

  // Memoize entry list so map work is skipped when only scroll chrome re-renders.
  // wakeEvents（dialog record 上的后台 run 终态事件）按 createdAt 归并进消息流；
  // 为空/undefined 时 mergeWakeEventsIntoEntries 原样返回 entries（零布局变化）。
  const groupToolEntries = useMemo(() => createToolEntryGrouper(), []);
  const settleToolMessages = useMemo(() => createSettledToolMessagesProjector(), []);
  const renderEntries = useMemo(
    () =>
      mergeWakeEventsIntoEntries(
        // 第 2 个参数传未过滤的 renderMessages：标准工具轮的 assistant 是
        // 「有 tool_calls、无正文」的 stub，会被 buildMessageRenderEntries 里的
        // isAssistantToolStub 过滤掉；不传原始消息，历史回放的 tool 行就查不到
        // 入参（无旁白 MCP 轮会退化成没有操作数的裸工具名）。
        groupToolEntries(
          buildMessageRenderEntries(renderMessages, coveredAgentRunIds),
          renderMessages
        ),
        (currentDialogConfig as any)?.wakeEvents
      ),
    [renderMessages, coveredAgentRunIds, currentDialogConfig, groupToolEntries]
  );

  // 相邻后台完成消息在展示层合组（普通消息准确打断）：只算分组，
  // 不合并持久消息、不改模型输入；组内每条仍是一条消息、各自保留详情。
  const contextualGroups = useMemo(() => {
    const texts = renderEntries.map((entry) =>
      entry.type === "single"
        ? extractTextFromContent(entry.message?.content)
        : null
    );
    return groupContextualNotices(texts);
  }, [renderEntries]);

  // 单一主 working signal：activity 是既有 runtime facts 的纯 projection。
  // 本组件已持有全部订阅（activeControllers / streamingMessageId / 消息尾部
  // 内容 / toolRunStore），组合函数只做纯投影、不再二次订阅 store。
  // starting 之外的阶段由 ThinkingSection / ToolMessageGroup / 正文+cursor
  // 担任主角，AssistantReplyPending 只在 starting 时出现。
  const conversationActivity = useMemo(
    () =>
      deriveConversationActivity({
        messages,
        hasStreamingMessage,
        isRunning,
        toolRuns: allToolRuns,
        turnPhase: dialogTurnPhase,
      }),
    [messages, hasStreamingMessage, isRunning, allToolRuns, dialogTurnPhase],
  );

  // Styles live in messagesStyles.ts (avoid rebuilding a large unused style string each stream tick).

  return (
    <div className={`chat-messages__list-wrapper${isInitialRender ? " chat-messages__list-wrapper--initial" : ""}`} ref={listRef}>
      <div className="chat-messages__list" role="log" aria-live="polite">
        {isLoadingOlder && (
          <div className="top-loading">
            <TopLoadingIndicator />
          </div>
        )}

        {olderLoadError && !isLoadingOlder && (
          <div className="summary-divider" role="status">
            <span>{olderLoadError.message}</span>
            <button type="button" onClick={() => handleLoadOlder(true)}>重试</button>
          </div>
        )}

        {/* 顶部压缩提示：当无法加载更多旧消息且存在摘要锚点时显示 */}
        {!hasMoreOlder && currentDialogConfig?.summarizedBeforeId && (
          <div className="summary-divider">
            <span>已归档到摘要</span>
          </div>
        )}

        {renderEntries.map((entry, entryIndex) => {
          if (entry.type === "wake-event") {
            // 后台 run 终态系统行：紧凑单行，非用户气泡、非 assistant 消息。
            return (
              <React.Fragment key={entry.key}>
                <div
                  /* 与 assistant 内容同一左偏移：否则系统行会贴到内容区最左边，
                     和「N 个调用」等工具行差两档缩进（2026-11-04 对齐修复）。 */
                  className="chat-messages__item-wrapper chat-messages__item-wrapper--narration"
                  data-spacing={messageRowSpacing(renderEntries, entryIndex) ?? undefined}
                >
                  <MessageRowErrorBoundary>
                    <ChildRunEventRow event={entry.event} />
                  </MessageRowErrorBoundary>
                </div>
              </React.Fragment>
            );
          }
          if (entry.type === "tool-group") {
            // Expand/collapse only — header status icons follow each group's tools.
            // Historical groups (user after) fold even while a later turn runs;
            // idle turns without a final reply also fold so chrome can settle.
            // 未决交互卡（报价待选档）不能被 group 折叠吞掉：两路自动折叠都必须让位。
            const hasPendingChoiceCard = entry.messages.some((message) =>
              toolMessageNeedsDefaultExpansion(message),
            );
            const canCollapse =
              !hasPendingChoiceCard &&
              (shouldAutoCollapseToolGroup({
                entries: renderEntries,
                groupIndex: entryIndex,
                isRunning,
                hasStreamingMessage,
              }) ||
                // A stale session-level running flag must not keep settled tool
                // UI open. The row's own streaming flag is the reliable UI fact.
                (!hasStreamingMessage &&
                  entry.messages.every((message) => !message?.isStreaming)));
            const settledMessages =
              canCollapse && !hasStreamingMessage
                ? settleToolMessages(entry.messages)
                : entry.messages;
            // 归属只做语义标记，绝不叠加缩进：ToolMessageGroup 的 toolStyles.row
            // 已经是助手内容列缩进的**唯一所有者**
            // （marginLeft: --chat-assistant-content-offset），外层再给一次
            // margin-left 会在桌面端变成双重缩进（2 × 48px）并让 width:100% 的
            // 卡片右边溢出，窄屏还会和 `@media (max-width:960px)` 的 tr-row
            // 归零规则打架；而且流式期间 nextEntry 尚未出现，会变成
            // 「回复到达时整块横向跳变」。所以这里只在「本组之后紧跟同一轮助手
            // 回复」时打 data-tool-attribution，供样式/测试做归属查询。
            const nextEntry = renderEntries[entryIndex + 1];
            const leadsAssistantTurn =
              nextEntry?.type === "single" &&
              nextEntry.message?.role === "assistant";
            return (
              <React.Fragment key={entry.key}>
                <div
                  className="chat-messages__item-wrapper"
                  data-tool-attribution={leadsAssistantTurn ? "assistant" : undefined}
                  data-spacing={messageRowSpacing(renderEntries, entryIndex) ?? undefined}
                >
                  <MessageRowErrorBoundary>
                    <ToolMessageGroup
                      messages={settledMessages}
                      activityMessages={entry.activityMessages}
                      canCollapse={canCollapse}
                    />
                  </MessageRowErrorBoundary>
                </div>
              </React.Fragment>
            );
          }

          const msg = entry.message;
          const isTool = msg.role === "tool";
          const isIntermediateNarration =
            !isTool &&
            msg.role === "assistant" &&
            isIntermediateAssistantProgress(renderEntries, entryIndex);
          const isLastSummarized =
            currentDialogConfig?.summarizedBeforeId === msg.id;
          // Stable boolean for non-tool rows: only the current last assistant is true.
          // Historical rows keep canBranch=false across stream tokens → MessageItem memo wins.
          const canBranch =
            !isTool &&
            msg.role !== "user" &&
            typeof msg.id === "string" &&
            msg.id === lastAssistantMessageId;
          // Intermediate tool-loop progress: no copy/save/branch chrome.
          const enableActions =
            isTool ||
            msg.role === "user" ||
            !isIntermediateNarration;

          return (
            <React.Fragment key={entry.key}>
              <div
                className={
                  isIntermediateNarration
                    ? "chat-messages__item-wrapper chat-messages__item-wrapper--narration"
                    : "chat-messages__item-wrapper"
                }
                data-spacing={messageRowSpacing(renderEntries, entryIndex) ?? undefined}
                data-scroll-user-id={msg.role === "user" ? String(msg.id) : undefined}
              >
                <MessageRowErrorBoundary>
                  {isTool ? (
                    <ToolMessageItem message={msg} sourceDialogKey={activeDialogKey} />
                  ) : isIntermediateNarration ? (
                    <IntermediateNarrationRow message={msg} />
                  ) : (
                    <MessageItem
                      message={msg}
                      canBranch={canBranch}
                      enableActions={enableActions}
                      isStreaming={hasStreamingMessage && msg.id === lastAssistantMessageId}
                      contextualGroup={contextualGroups[entryIndex] ?? undefined}
                    />
                  )}
                </MessageRowErrorBoundary>
              </div>
              {isLastSummarized && (
                <div className="summary-divider">
                  <span>已归档到摘要</span>
                </div>
              )}
            </React.Fragment>
          );
        })}

        {!foregroundTurnSettledVisible && (
          conversationActivity.kind === "starting" ||
          conversationActivity.kind === "validating" ||
          conversationActivity.kind === "compacting" ||
          conversationActivity.kind === "waiting-provider"
        ) && (
          <div
            className="chat-messages__item-wrapper chat-messages__item-wrapper--pending"
            data-spacing={
              renderEntries.length > 0
                ? messageRowSpacing(
                    [renderEntries[renderEntries.length - 1]!, PENDING_ASSISTANT_ENTRY],
                    1,
                  ) ?? undefined
                : undefined
            }
          >
            <AssistantReplyPending activity={conversationActivity} />
          </div>
        )}

        {/* NEW: Compression Hint at Bottom */}
        {(currentDialogConfig?.compressionCount || 0) >= 3 && (
          <div className="compression-hint">
            <span>对话较长，建议</span>
            <button
              type="button"
              className="compression-hint__link"
              onClick={handleCreateNewDialog}
            >
              开启新对话
            </button>
            <span>（可继承当前上下文）</span>
          </div>
        )}

        {/* Memory Saved Indicators */}
        <MemorySavedIndicator dialogConfig={currentDialogConfig} />
      </div>

      <div ref={spacerRef} aria-hidden="true" />
      <LoopStopBadge reason={visibleLoopStopReason} />
      <div className="scroll-buttons">
        <ScrollToTopButton
          isVisible={scrollToTopEnabled && showScrollToTop}
          onClick={scrollToTop}
        />
        <ScrollToBottomButton
          isVisible={scrollToBottomEnabled && showScrollToBottom}
          onClick={scrollToBottom}
        />
      </div>
    </div>
  );
};

// ========== Memory Saved Indicator Components & Utilities ==========

const MEMORY_COLLAPSED_LIMIT = 3;

export const MemorySavedIndicator: React.FC<{ dialogConfig: any }> = ({ dialogConfig }) => {
  const { t } = useTranslation("chat");
  const [expanded, setExpanded] = useState(false);
  const memories = getSavedMemories(dialogConfig);
  if (memories.length === 0) return null;

  const kindLabels: Record<string, string> = {
    procedural: t("memoryKindProcedural", "流程"),
    episodic: t("memoryKindEpisodic", "事件"),
    semantic: t("memoryKindSemantic", "事实"),
  };
  const visibilityLabels: Record<string, string> = {
    shared: t("memoryVisibilityShared", "共享"),
    public: t("memoryVisibilityPublic", "公开"),
  };

  const collapsible = memories.length > MEMORY_COLLAPSED_LIMIT;
  const visible =
    collapsible && !expanded ? memories.slice(-MEMORY_COLLAPSED_LIMIT) : memories;
  const lastIndex = visible.length - 1;

  return (
    <div
      {...withLiteralClass("memory-saved-container", styles.memorySavedContainer)}
      data-testid="memory-saved-container"
    >
      {visible.map((mem, index) => {
        const isExplicit = mem.sourceKind === "explicit-user-directive";
        const prefix = isExplicit
          ? t("memorySaved", "Memory saved")
          : t("memorySavedByAssistant", "Memory saved by assistant");
        // Content is unique after getSavedMemories dedupe; prefer explicit id if present.
        const memoryKey = mem.id ?? mem.dbKey ?? `${mem.sourceKind}:${mem.content}`;
        const tags: string[] = [];
        const kindLabel = mem.kind ? kindLabels[mem.kind] : undefined;
        if (kindLabel) tags.push(kindLabel);
        const visLabel =
          mem.visibility && mem.visibility !== "private"
            ? visibilityLabels[mem.visibility]
            : undefined;
        if (visLabel) tags.push(visLabel);
        return (
          <div
            key={memoryKey}
            {...withLiteralClass(
              "memory-saved-item",
              styles.memorySavedItem,
              index === lastIndex && styles.memorySavedItemNew,
            )}
            data-testid="memory-saved-item"
          >
            <span
              {...withLiteralClass("memory-saved-icon", styles.memorySavedIcon)}
              aria-hidden="true"
            >
              <LuBrain size={14} aria-hidden="true" />
            </span>
            <span
              {...withLiteralClass("memory-saved-prefix", styles.memorySavedPrefix)}
            >
              {prefix}：
            </span>
            <span
              {...withLiteralClass("memory-saved-content", styles.memorySavedContent)}
              title={mem.content}
            >
              {mem.content}
            </span>
            {tags.map((tag) => (
              <span
                key={tag}
                {...withLiteralClass("memory-saved-tag", styles.memorySavedTag)}
                data-testid="memory-saved-tag"
              >
                {tag}
              </span>
            ))}
          </div>
        );
      })}
      {collapsible && (
        <button
          type="button"
          {...withLiteralClass("memory-saved-toggle", styles.memorySavedToggle)}
          data-testid="memory-saved-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded
            ? t("memoryCollapse", "收起")
            : String(
                t("memoryShowAll", {
                  defaultValue: "查看全部 {{count}} 条记忆",
                  count: memories.length,
                }),
              ).replace("{{count}}", String(memories.length))}
        </button>
      )}
    </div>
  );
};

export default MessagesList;
