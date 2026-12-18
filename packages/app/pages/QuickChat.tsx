import { useRouteStylesheet } from "render/web/useRouteStylesheet";
import { useUserPreference } from "app/settings/userPreferencesStore";
// file: packages/app/pages/QuickChat.tsx
import React, {
  Suspense,
  lazy,
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  viewTransitionStyle,
  QUICK_CHAT_COMPOSER_VT_NAME,
} from "app/viewTransitions";
import { TextField, TextArea } from "react-aria-components";
import { useTranslation } from "app/i18n/react";
import {
  Bot as LuBot,
  Mic as LuMic,
  Plus as LuPlus,
  ArrowUp as LuArrowUp,
  LayoutGrid as LuLayoutGrid,
  Download as LuDownload,
  Plug as LuPlug,
  Brain as LuBrain,
} from "lucide-react";
import { useAppDispatch, useAppSelector } from "app/store";
import { selectResolvedDefaultAgentId } from "app/settings/settingNormalizers";
import { SYSTEM_DEFAULT_AGENT_ID } from "app/settings/settingTypes";
import { noloAgentId } from "core/init";
import type { SpecialistSkillSlug } from "ai/skills/specialistSkills";
import { toErrorMessage } from "core/errorMessage";
import { asTrimmedString } from "core/trimmedString";
import { useNavigate } from "app/routing";
import { AppRoutePaths } from "app/constants/routePaths";
import { getIsDesktopApp } from "app/utils/env";
import { toast } from "app/utils/toast";
import { read, selectOptionalEntities } from "database/dbSlice";
// 只复用 accept 常量：占位 composer 的系统文件选择器必须与 runtime 的
// FileUploadButton 允许同一批类型，列表在此单点维护，不复制。
import { DEFAULT_ACCEPT } from "chat/web/FileUploadButton";
import QuickChatModeSelector from "./QuickChatModeSelector";
import {
  resolveQuickChatLaunchSpecialist,
  resolveQuickChatPlaceholderMeta,
  useQuickChatMode,
  takePendingQuickChatDraft,
  type QuickChatMode,
  type QuickChatSpecialistSkillSlug,
} from "./quickChatFlow";
import type {
  QuickChatPrefillRequest,
  QuickChatSubmission,
} from "./QuickChatRuntime";
import { prewarmPageLoader } from "render/page/pageLoaderPreload";
import { shouldDeferEnterForIme } from "app/utils/ime";
import {
  matchesSendKeyMode,
  resolvePrimaryModPressed,
} from "app/settings/appHotkeysContract";
import { useSmoothTextareaHeight } from "app/hooks/useSmoothTextareaHeight";
import * as stylex from "@stylexjs/stylex";
import { chatInputCardStyles } from "chat/web/chatInputCardStyles";
import "chat/web/chatStylexEscapeHatch.css";
import "./QuickChat.css";

// 动态 import 必须包一层可重试加载器：React.lazy 会把第一个 rejected promise
// 钉死在组件实例上，chunk 404（部署后旧 hash 被清理）一旦发生就永久失败。
// 失败时重建 lazy 组件并重新发 import()，才能拿到恢复机会（见 QuickChat 内的
// runtimeComponent / QuickChatChunkErrorBoundary 与 preload 的 reject 处理）。
export const isQuickChatChunkLoadError = (error: unknown): boolean => {
  if (!error) return false;
  const name = (error as { name?: unknown })?.name;
  const message = (error as { message?: unknown })?.message;
  const text = `${typeof name === "string" ? name : ""} ${typeof message === "string" ? message : ""}`;
  return (
    /ChunkLoadError/i.test(text) ||
    /dynamically imported module/i.test(text) ||
    /Failed to fetch/i.test(text) ||
    /Importing a module script failed/i.test(text) ||
    (/import\(\)/i.test(text) && /failed/i.test(text))
  );
};

const quickChatRuntimeImport = () => import("./QuickChatRuntime");
const createQuickChatRuntimeComponent = () => lazy(quickChatRuntimeImport);
const QUICK_CHAT_CHUNK_RELOAD_KEY = "nolo.quickchat.chunkReloadAt";
const QUICK_CHAT_CHUNK_RELOAD_COOLDOWN_MS = 60_000;

/**
 * Stale-deploy chunk 404 的终极恢复：整页刷新让 index.html 换成新 hash 清单。
 * 用 sessionStorage 冷却窗防 reload 死循环（部署彻底缺失时最多刷一次）。
 */
export const shouldReloadForQuickChatChunk = (
  storage: Pick<
    Storage,
    "getItem" | "setItem"
  > | null = typeof sessionStorage !== "undefined" ? sessionStorage : null,
  now: number = Date.now(),
): boolean => {
  if (!storage) return false;
  try {
    const last = Number.parseInt(
      storage.getItem(QUICK_CHAT_CHUNK_RELOAD_KEY) ?? "",
      10,
    );
    if (
      Number.isFinite(last) &&
      now - last < QUICK_CHAT_CHUNK_RELOAD_COOLDOWN_MS
    ) {
      return false;
    }
    storage.setItem(QUICK_CHAT_CHUNK_RELOAD_KEY, String(now));
    return true;
  } catch {
    return false;
  }
};
const QUICK_CHAT_IDLE_PRELOAD_TIMEOUT_MS = 500;
const QUICK_CHAT_FALLBACK_PRELOAD_DELAY_MS = 250;
const QUICK_CHAT_PERF_PREFIX = "[QuickChatPerf]";

let quickChatPreloadPromise: Promise<PromiseSettledResult<unknown>[]> | null =
  null;
let quickChatPreloadScheduled = false;
let quickChatPreloadSettled = false;
const quickChatRuntimeReadyCallbacks = new Set<() => void>();

const logQuickChatPreloadStage = (
  stage: string,
  details: Record<string, unknown> = {},
) => {
  if (typeof window === "undefined") return;
  console.info(QUICK_CHAT_PERF_PREFIX, {
    stage,
    atMs: performance.now(),
    ...details,
  });
};

export const preloadQuickChatRuntimeDependencies = () => {
  if (!quickChatPreloadPromise) {
    logQuickChatPreloadStage("quick-chat-preload-started");
    quickChatPreloadPromise = Promise.allSettled([
      quickChatRuntimeImport(),
      import("chat/dialog/actions/createDialogAction"),
      import("chat/dialog/actions/handleSendMessageAction"),
    ]);
    void quickChatPreloadPromise.then((results) => {
      const rejectedCount = results.filter(
        (result: PromiseSettledResult<unknown>) => result.status === "rejected",
      ).length;
      const runtimeRejected = results[0]?.status === "rejected";
      // Runtime chunk 挂了（典型：deploy 后旧 hash 被清理 → 404）时不发 ready
      // 回调 —— ready 回调唯一作用是 setRuntimeActive(true)，此刻激活只会让
      // lazy 立刻抛出同一个 rejection。同时释放缓存的 promise 让下次 preload
      // 重新 import（失败的动态 import 不会进模块缓存，重试能真实重新拉取）。
      if (runtimeRejected) {
        quickChatPreloadPromise = null;
        logQuickChatPreloadStage("quick-chat-preload-rejected", {
          rejectedCount,
          reason:
            results[0]?.status === "rejected"
              ? String((results[0] as PromiseRejectedResult).reason)
              : undefined,
        });
        return;
      }
      quickChatPreloadSettled = true;
      logQuickChatPreloadStage("quick-chat-preload-settled", {
        rejectedCount,
      });
      for (const callback of quickChatRuntimeReadyCallbacks) {
        callback();
      }
      quickChatRuntimeReadyCallbacks.clear();
    });
  }
  return quickChatPreloadPromise;
};

export const onQuickChatRuntimeReady = (callback: () => void) => {
  if (quickChatPreloadSettled) {
    callback();
    return () => {};
  }
  quickChatRuntimeReadyCallbacks.add(callback);
  return () => {
    quickChatRuntimeReadyCallbacks.delete(callback);
  };
};

const scheduleQuickChatRuntimeDependencyPreload = (trigger: string) => {
  if (quickChatPreloadScheduled || typeof window === "undefined") {
    return () => {};
  }
  quickChatPreloadScheduled = true;
  logQuickChatPreloadStage("quick-chat-preload-scheduled", {
    trigger,
    idleTimeoutMs: QUICK_CHAT_IDLE_PRELOAD_TIMEOUT_MS,
    fallbackDelayMs: QUICK_CHAT_FALLBACK_PRELOAD_DELAY_MS,
  });

  const preload = () => {
    void preloadQuickChatRuntimeDependencies();
  };
  const idleWindow = window as typeof window & {
    requestIdleCallback?: (
      callback: () => void,
      options?: { timeout?: number },
    ) => number;
    cancelIdleCallback?: (id: number) => void;
  };

  if (typeof idleWindow.requestIdleCallback === "function") {
    const idleId = idleWindow.requestIdleCallback(preload, {
      timeout: QUICK_CHAT_IDLE_PRELOAD_TIMEOUT_MS,
    });
    return () => {
      idleWindow.cancelIdleCallback?.(idleId);
    };
  }

  const timeoutId = window.setTimeout(
    preload,
    QUICK_CHAT_FALLBACK_PRELOAD_DELAY_MS,
  );
  return () => {
    window.clearTimeout(timeoutId);
  };
};

// Prewarm only when QuickChat is mounted (the effect below), not when an
// unrelated route imports Home/NewChatPage while discovering the route table.
// The shell is eager; mounted chat still preloads with the same idle deadline.

interface QuickChatChunkErrorBoundaryProps {
  children: React.ReactNode;
  fallback: React.ReactNode;
  onRetry: () => void;
  retryLabel: string;
}

interface QuickChatChunkErrorBoundaryState {
  hasError: boolean;
  retriedOnce: boolean;
}

/**
 * QuickChatRuntime chunk 加载失败边界。典型触发：deploy 把旧 hash chunk 清掉，
 * 存量会话 lazy import 404（React.lazy 会把该 rejection 钉死在组件上）。
 * 处理顺序：先静默重试一次（可能 recoverable 的瞬时网络抖动）；再失败则
 * 若允许就整页 reload（index.html 已指向新 hash 清单）；reload 冷却期内
 * 兜底回退到 shell + 显式重试按钮，绝不让输入框永久转圈。
 */
class QuickChatChunkErrorBoundary extends React.Component<
  QuickChatChunkErrorBoundaryProps,
  QuickChatChunkErrorBoundaryState
> {
  state: QuickChatChunkErrorBoundaryState = {
    hasError: false,
    retriedOnce: false,
  };
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  static getDerivedStateFromError(): Partial<QuickChatChunkErrorBoundaryState> {
    return { hasError: true };
  }

  componentDidCatch(error: Error) {
    const chunkError = isQuickChatChunkLoadError(error);
    logQuickChatPreloadStage("quick-chat-runtime-chunk-error", {
      message: error?.message,
      chunkError,
      retriedOnce: this.state.retriedOnce,
    });
    if (!chunkError) return; // Non-chunk render errors: keep manual retry UI only.
    if (!this.state.retriedOnce) {
      // First failure: retry the chunk fetch once before escalating to reload.
      this.retryTimer = setTimeout(() => this.handleRetry(), 600);
      return;
    }
    // Second failure on a stale deploy: reload picks up the fresh index.html /
    // asset manifest. Cooldown prevents a reload loop when the deploy itself
    // is broken — in that case the manual retry fallback stays reachable.
    if (shouldReloadForQuickChatChunk() && typeof window !== "undefined") {
      window.location.reload();
    }
  }

  componentWillUnmount() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
  }

  handleRetry = () => {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.setState(
      () => ({ hasError: false, retriedOnce: true }),
      () => this.props.onRetry(),
    );
  };

  render() {
    if (this.state.hasError) {
      if (!this.state.retriedOnce) {
        // Auto-retry in flight: keep showing the shell (no dead spinner).
        return this.props.fallback;
      }
      return (
        <div
          data-testid="quick-chat-chunk-error"
          className="quick-chat-chunk-error"
        >
          {this.props.fallback}
          <button
            type="button"
            data-testid="quick-chat-chunk-retry"
            onClick={() => this.handleRetry()}
          >
            {this.props.retryLabel}
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export type QuickChatSurface =
  "default" | "home-primary" | "space-home-compact";

interface QuickChatProps {
  beforeComposer?: React.ReactNode;
  projectAgentId?: string | null;
  surface?: QuickChatSurface;
  isEmptyState?: boolean;
  /** Route-authoritative Space context; when set, wins over Redux for createDialog. */
  spaceId?: string;
  /** `/chat?launch=<slug>` 直达专职 agent（如用户菜单里的「我想反馈」）。 */
  launch?: string | null;
  /** `/chat?prompt=<text>` 预填输入框但不自动发送（如从自动化总控台桥接调整）。 */
  initialPrompt?: string;
}

const QuickChat: React.FC<QuickChatProps> = ({
  surface = "default",
  isEmptyState = false,
  spaceId,
  launch = null,
  initialPrompt,
  projectAgentId = null,
  beforeComposer,
}) => {
  useRouteStylesheet("quick-chat.css");
  const { t, i18n } = useTranslation();
  const dispatch = useAppDispatch();
  const defaultAgentId = useUserPreference((value) =>
    selectResolvedDefaultAgentId(value.defaultAgentId),
  );
  const defaultAgentPreference = useUserPreference(
    (value) => value.defaultAgentId,
  );
  const sendKeyMode = useUserPreference((value) => value.sendKeyMode);
  const preferredAgentName = useAppSelector((state) => {
    if (
      !defaultAgentPreference ||
      defaultAgentPreference === SYSTEM_DEFAULT_AGENT_ID ||
      defaultAgentPreference === noloAgentId
    ) {
      return "";
    }
    return asTrimmedString(
      selectOptionalEntities(state)?.[defaultAgentPreference]?.name,
    );
  });
  const [isRuntimeActive, setRuntimeActive] = useState(false);
  const shellInteractedRef = useRef(false);
  const isComposingRef = useRef(false);
  const lastCompositionEndAtRef = useRef(0);
  const activateRuntime = useCallback(() => {
    void preloadQuickChatRuntimeDependencies();
    // Keep the already mounted textarea interactive if the runtime suspends.
    startTransition(() => setRuntimeActive(true));
  }, []);
  const [draft, setDraft] = useState("");
  const [submission, setSubmission] = useState<QuickChatSubmission>();
  const prefillSeqRef = useRef(0);
  const [prefillRequest, setPrefillRequest] =
    useState<QuickChatPrefillRequest | null>(null);
  const handlePrefillConsumed = useCallback(() => {
    setPrefillRequest(null);
  }, []);
  // React.lazy 缓存首个 rejected import promise：chunk 404 后必须换一个新的
  // lazy 组件实例重试，否则同一组件永远重抛同一个 rejection。
  const [runtimeComponent, setRuntimeComponent] = useState(
    createQuickChatRuntimeComponent,
  );

  const retryRuntimeChunk = useCallback(() => {
    // 释放被拒的 preload 缓存，让 import() 真正重新拉取 chunk；
    // 然后换一个全新 lazy 实例，绕开 React.lazy 的 rejection 钉死。
    quickChatPreloadPromise = null;
    quickChatPreloadSettled = false;
    setRuntimeComponent(createQuickChatRuntimeComponent());
    void preloadQuickChatRuntimeDependencies();
  }, []);

  const [quickChatMode, handleModeChange] = useQuickChatMode();
  const isCompact = surface === "space-home-compact";
  // 桌面客户端内部不再提示"下载桌面客户端"——那是对着已经装好的客户端说下载。
  const isDesktopApp = getIsDesktopApp();

  const handleChipClick = useCallback(
    (chip: QuickChatChipAction) => {
      if (chip.action === "download") {
        if (typeof window !== "undefined") {
          window.location.assign(AppRoutePaths.CLIENT_DOWNLOADS);
        }
        return;
      }
      if (chip.action === "mcp") {
        if (typeof window !== "undefined") {
          window.dispatchEvent(new Event("nolo:open-mcp-connect"));
        }
        return;
      }
      if (chip.action === "prefill") {
        prefillSeqRef.current += 1;
        setDraft(chip.prompt);
        setPrefillRequest({ id: prefillSeqRef.current, text: chip.prompt });
        return;
      }
      setPrefillRequest(null);
      setDraft(chip.prompt);
      // 专职入口不再写死专用内置 Agent：沿用用户在输入框当前选中的 Agent
      // （无选中则由 runtime 走默认档 nolo 本体），只把「内置专职技能」作为
      // 对话级挂载物交给 runtime。
      setSubmission({
        text: chip.prompt,
        agentId: null,
        ...(chip.action === "specialist"
          ? { specialistSkillSlug: chip.skillSlug }
          : {}),
      });
      prewarmPageLoader();
      activateRuntime();
    },
    [activateRuntime],
  );

  /** 未登录暂存草稿时一并带回来的专职技能（登录往返恢复，消费一次）。 */
  const [pendingSpecialistSkillSlug, setPendingSpecialistSkillSlug] =
    useState<QuickChatSpecialistSkillSlug | null>(null);

  // `/chat?launch=...` 直达入口：挂载后自动开一轮对话，只触发一次。
  // - `launch=feedback`：受控官方反馈 Agent（服务端只豁免它跨租户写表/通知）。
  // - `launch=create-app*`：当前选中 Agent + 内置 app-builder 技能。
  const launchSpecialist = useMemo(
    () => resolveQuickChatLaunchSpecialist(launch),
    [launch],
  );
  const hasLaunchedRef = useRef(false);
  const restoredPendingDraftRef = useRef(false);
  // 登录回跳后恢复草稿；放在 effect 而非 state 初始化，避免 StrictMode 双调用时读取即清除导致丢失。
  useEffect(() => {
    const pending = takePendingQuickChatDraft();
    if (!pending) return;
    if (pending.text) {
      restoredPendingDraftRef.current = true;
      setDraft(pending.text);
    }
    if (pending.specialistSkillSlug) {
      setPendingSpecialistSkillSlug(pending.specialistSkillSlug);
    }
  }, []);
  const appliedInitialPromptRef = useRef<string | null>(null);
  useEffect(() => {
    const trimmed = initialPrompt?.trim();
    if (
      !trimmed ||
      launchSpecialist ||
      restoredPendingDraftRef.current ||
      appliedInitialPromptRef.current === trimmed
    ) {
      return;
    }
    appliedInitialPromptRef.current = trimmed;
    prefillSeqRef.current += 1;
    setDraft(trimmed);
    setPrefillRequest({ id: prefillSeqRef.current, text: trimmed });
  }, [initialPrompt, launchSpecialist]);
  useEffect(() => {
    if (!launchSpecialist || hasLaunchedRef.current) return;
    hasLaunchedRef.current = true;
    const prompt = t(
      launchSpecialist.promptKey,
      launchSpecialist.promptFallback,
    );
    handleChipClick({
      action: "specialist",
      skillSlug: launchSpecialist.skillSlug,
      prompt,
    });
  }, [activateRuntime, handleChipClick, launchSpecialist, t]);

  useEffect(() => {
    if (isRuntimeActive) return;
    const cancelPreload = scheduleQuickChatRuntimeDependencyPreload("effect");
    const cancelRuntimeReady = onQuickChatRuntimeReady(() => {
      // After any focus, leave the shell in place until an explicit action.
      // A focus move into the agent picker portal must not unmount its trigger.
      if (!shellInteractedRef.current) activateRuntime();
    });
    return () => {
      cancelPreload();
      cancelRuntimeReady();
    };
  }, [activateRuntime, isRuntimeActive]);

  useEffect(() => {
    if (!defaultAgentId) return;
    logQuickChatPreloadStage("quick-chat-agent-prewarm-started", {
      defaultAgentId,
    });
    void Promise.resolve(dispatch(read({ dbKey: defaultAgentId })))
      .then(() => {
        logQuickChatPreloadStage("quick-chat-agent-prewarm-settled", {
          defaultAgentId,
        });
      })
      .catch((error) => {
        logQuickChatPreloadStage("quick-chat-agent-prewarm-failed", {
          defaultAgentId,
          error: toErrorMessage(error),
        });
      });
  }, [defaultAgentId, dispatch]);

  // 占位 composer 选中的文件：在 runtime 挂载前一次性托管，挂载后经既有
  // handleQuickChatFileSelection 处理，避免「先点一次激活、再点一次才弹选择器」。
  const [pendingShellFiles, setPendingShellFiles] = useState<File[] | null>(
    null,
  );

  const handleShellFilesSelected = useCallback(
    (files: File[]) => {
      if (!files.length) return;
      setPendingShellFiles(files);
      activateRuntime();
    },
    [activateRuntime],
  );

  const handlePendingShellFilesConsumed = useCallback(() => {
    setPendingShellFiles(null);
  }, []);

  const handleShellChange = useCallback(
    (event: React.ChangeEvent<HTMLTextAreaElement>) => {
      const value = event.target.value;
      if (value.length) prewarmPageLoader();
      setPrefillRequest(null);
      setDraft(value);
    },
    [],
  );

  const handleShellSubmit = useCallback(
    (value?: string) => {
      // 只接受文本：调用方若把 DOM 事件传进来（点击回调直接挂 onSubmit），
      // 退回到当前草稿，避免 `value.trim is not a function`。
      const text = typeof value === "string" ? value : draft;
      if (!text.trim()) return;
      setPrefillRequest(null);
      setDraft(text);
      setSubmission({ text, agentId: null });
      prewarmPageLoader();
      activateRuntime();
    },
    [activateRuntime, draft],
  );

  const handleShellFocus = useCallback(() => {
    shellInteractedRef.current = true;
    void preloadQuickChatRuntimeDependencies();
  }, []);

  const handleShellKeyDown = (
    event: React.KeyboardEvent<HTMLTextAreaElement>,
  ) => {
    if (
      matchesSendKeyMode({
        key: event.key,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        modKey: resolvePrimaryModPressed(event),
        sendKeyMode,
      }) &&
      !shouldDeferEnterForIme({
        event,
        isComposing: isComposingRef.current,
        lastCompositionEndAt: lastCompositionEndAtRef.current,
      })
    ) {
      event.preventDefault();
      handleShellSubmit(event.currentTarget.value);
    }
  };

  const agentName =
    !defaultAgentPreference ||
    defaultAgentPreference === SYSTEM_DEFAULT_AGENT_ID ||
    defaultAgentId === noloAgentId
      ? t("quickChat.defaultAgentName", "nolo")
      : preferredAgentName || t("quickChat.defaultAgentName", "nolo");

  const placeholderMeta = resolveQuickChatPlaceholderMeta(
    quickChatMode.mode,
    isEmptyState,
  );
  const placeholder = t(placeholderMeta.key, placeholderMeta.defaultValue);
  const isSendDisabled = useMemo(() => !draft.trim(), [draft]);
  const wrapperClassName = [
    "quick-chat-wrapper",
    isEmptyState ? "is-empty-state" : "",
    isCompact ? "is-compact" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const showGreeting = !isCompact;

  const RuntimeComponent = runtimeComponent;
  const shell = (
    <QuickChatShell
      autoFocus={surface === "home-primary" && !launchSpecialist}
      draft={draft}
      placeholder={placeholder}
      disabled={isSendDisabled}
      surface={surface}
      isEmptyState={isEmptyState}
      onFocus={handleShellFocus}
      onVoiceActivate={activateRuntime}
      onSubmit={handleShellSubmit}
      onFilesSelected={handleShellFilesSelected}
      onChange={handleShellChange}
      onKeyDown={handleShellKeyDown}
      onCompositionStart={() => {
        isComposingRef.current = true;
      }}
      onCompositionEnd={() => {
        isComposingRef.current = false;
        lastCompositionEndAtRef.current = Date.now();
      }}
      onBlur={() => {
        isComposingRef.current = false;
      }}
      prefillRequest={prefillRequest}
      onPrefillConsumed={handlePrefillConsumed}
      quickChatMode={quickChatMode}
      onModeChange={handleModeChange}
    />
  );

  return (
    <div className={wrapperClassName} data-surface={surface}>
      {showGreeting && (
        <h1 className="quick-chat-greeting">
          {t("quickChat.greeting", "今天一起做什么？")}
        </h1>
      )}
      {beforeComposer}
      <QuickChatChunkErrorBoundary
        onRetry={retryRuntimeChunk}
        retryLabel={t("quickChat.retryLoad", "重试加载")}
        fallback={shell}
      >
        <Suspense fallback={shell}>
          {isRuntimeActive ? (
            <RuntimeComponent
              initialText={draft}
              initialAgentId={projectAgentId}
              surface={surface}
              spaceId={spaceId}
              submission={submission}
              prefillRequest={prefillRequest}
              onPrefillConsumed={handlePrefillConsumed}
              pendingSpecialistSkillSlug={pendingSpecialistSkillSlug}
              isEmptyState={isEmptyState}
              pendingShellFiles={pendingShellFiles}
              onPendingShellFilesConsumed={handlePendingShellFilesConsumed}
              quickChatMode={quickChatMode}
              onModeChange={handleModeChange}
            />
          ) : (
            shell
          )}
        </Suspense>
      </QuickChatChunkErrorBoundary>
      {!isCompact && !isEmptyState && (
        <QuickChatChips
          onChipClick={handleChipClick}
          showDownload={!isDesktopApp}
        />
      )}
      {!isCompact && isEmptyState && (
        <QuickChatStarterCards onSelect={handleChipClick} />
      )}
    </div>
  );
};

interface QuickChatShellProps {
  autoFocus: boolean;
  onBlur: React.FocusEventHandler<HTMLTextAreaElement>;
  onCompositionStart: React.CompositionEventHandler<HTMLTextAreaElement>;
  onCompositionEnd: React.CompositionEventHandler<HTMLTextAreaElement>;
  onSubmit: () => void;
  draft: string;
  placeholder: string;
  disabled?: boolean;
  surface?: QuickChatSurface;
  isEmptyState?: boolean;
  onFocus: () => void;
  onVoiceActivate: () => void;
  /**
   * 占位态选中文件后的回调。传入即渲染一个同步打开的系统文件选择器
   * （必须在用户手势内 click 真实 input，懒加载 runtime 后再程序化 click 已太晚）。
   */
  onFilesSelected?: (files: File[]) => void;
  onChange?: (event: React.ChangeEvent<HTMLTextAreaElement>) => void;
  onKeyDown?: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  prefillRequest?: QuickChatPrefillRequest | null;
  onPrefillConsumed?: () => void;
  quickChatMode: QuickChatMode;
  onModeChange: (mode: QuickChatMode) => void;
}

const QuickChatShell: React.FC<QuickChatShellProps> = ({
  autoFocus,
  onBlur,
  onCompositionStart,
  onCompositionEnd,
  onSubmit,
  draft,
  placeholder,
  disabled = true,
  surface = "default",
  isEmptyState = false,
  onFocus,
  onVoiceActivate,
  onFilesSelected,
  onChange,
  onKeyDown,
  prefillRequest = null,
  onPrefillConsumed,
  quickChatMode,
  onModeChange,
}) => {
  const vtStyle = viewTransitionStyle(QUICK_CHAT_COMPOSER_VT_NAME, {
    enabled: surface === "home-primary",
  });
  const placeholderFileInputRef = useRef<HTMLInputElement | null>(null);
  // 占位壳与 runtime composer 共用同一套高度策略：field-sizing 自量 + wrapper 过渡。
  const { wrapRef: composerWrapRef, textareaRef: composerAreaRef } =
    useSmoothTextareaHeight({ value: draft });
  const lastPrefillIdRef = useRef<number>(0);
  useEffect(() => {
    if (!prefillRequest || lastPrefillIdRef.current === prefillRequest.id)
      return;
    lastPrefillIdRef.current = prefillRequest.id;
    const el = composerAreaRef.current;
    if (el) {
      el.focus();
      const end = prefillRequest.text.length;
      el.setSelectionRange?.(end, end);
    }
    onPrefillConsumed?.();
  }, [prefillRequest, onPrefillConsumed, composerAreaRef]);

  // 占位上传按钮：整个手势内同步触发真实 <input type=file>.click()，
  // 不依赖 runtime 异步挂载后的程序化 click。
  const handlePlaceholderUploadClick = useCallback(() => {
    placeholderFileInputRef.current?.click();
  }, []);

  const handlePlaceholderFileChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.target.files ?? []);
      // 复位，以便重复选同一个文件也能触发 onChange（与 FileUploadButton 一致）。
      event.target.value = "";
      if (files.length) onFilesSelected?.(files);
    },
    [onFilesSelected],
  );
  // stylex.props() returns { className } which would clobber the handwritten
  // "quick-chat-box" hook class if spread after it; merge explicitly instead.
  // 与对话页 MessageInputCore 统一使用胶囊卡片形态（card + cardCapsule）。
  const cardStyleProps = stylex.props(
    chatInputCardStyles.card,
    chatInputCardStyles.cardCapsule,
  );
  // 发送键不能把点击事件直接交给 onSubmit：那样 MouseEvent 会成为草稿文本参数。
  const handleSendClick = useCallback(() => {
    if (disabled) {
      onVoiceActivate();
      return;
    }
    onSubmit();
  }, [disabled, onSubmit, onVoiceActivate]);
  return (
    <div
      onFocus={onFocus}
      className="quick-chat-container"
      data-surface={surface}
      data-testid="quick-chat-shell"
      style={vtStyle}
    >
      <div
        data-hook="chat-esc-chat-input-card"
        {...cardStyleProps}
        className={[cardStyleProps.className, "quick-chat-box"]
          .filter(Boolean)
          .join(" ")}
      >
        <div className="message-input__composer-row">
          <div className="message-input__controls-left">
            <button
              type="button"
              className="upload-button upload-button--round"
              data-testid="quick-chat-shell-upload"
              onClick={handlePlaceholderUploadClick}
              aria-label="Upload"
            >
              <LuPlus size={18} aria-hidden="true" />
            </button>
            {onFilesSelected && (
              <input
                ref={placeholderFileInputRef}
                type="file"
                hidden
                accept={DEFAULT_ACCEPT}
                multiple
                data-testid="quick-chat-shell-upload-input"
                onChange={handlePlaceholderFileChange}
              />
            )}
          </div>

          <TextField
            className="message-input__textarea-wrap"
            ref={composerWrapRef}
            aria-label={placeholder || "Quick chat"}
          >
            <TextArea
              className="message-input__textarea"
              ref={composerAreaRef as React.RefObject<HTMLTextAreaElement>}
              data-testid="quick-chat-input"
              placeholder={placeholder}
              value={draft}
              rows={1}
              autoFocus={autoFocus}
              onCompositionStart={onCompositionStart}
              onCompositionEnd={onCompositionEnd}
              onBlur={onBlur}
              onChange={onChange}
              onKeyDown={onKeyDown}
            />
          </TextField>

          <div className="message-input__controls">
            <div className="message-input__controls-left">
              <QuickChatModeSelector
                mode={quickChatMode}
                onModeChange={onModeChange}
                surface={surface}
              />
            </div>

            <div className="message-input__controls-right">
              <button
                type="button"
                className={`send-button ${disabled ? "voice-mode" : "send-mode"}`}
                data-testid="quick-chat-send"
                onClick={handleSendClick}
                aria-label="Send"
              >
                {disabled ? (
                  <LuMic size={18} aria-hidden="true" />
                ) : (
                  <LuArrowUp
                    size={20}
                    strokeWidth={1.75}
                    className="send-icon"
                    aria-hidden="true"
                  />
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

type QuickChatChipAction =
  | { action: "prompt"; prompt: string }
  | { action: "prefill"; prompt: string }
  | { action: "specialist"; skillSlug: SpecialistSkillSlug; prompt: string }
  | { action: "download" }
  | { action: "mcp" };

interface QuickChatChip {
  key: string;
  label: string;
  icon: React.ReactNode;
  action: QuickChatChipAction;
}

interface QuickChatChipsProps {
  onChipClick: (chip: QuickChatChipAction) => void;
  showDownload?: boolean;
}

const QuickChatChips: React.FC<QuickChatChipsProps> = ({
  onChipClick,
  showDownload = true,
}) => {
  const { t } = useTranslation();

  const chips = useMemo<QuickChatChip[]>(
    () => [
      ...(showDownload
        ? [
            {
              key: "downloadClient",
              label: t("downloadClient", "下载客户端"),
              icon: <LuDownload size={16} aria-hidden="true" />,
              action: { action: "download" as const },
            },
          ]
        : []),
      {
        key: "createAgent",
        label: t("quickChat.chipCreateAgent", "创建agent"),
        icon: <LuBot size={16} aria-hidden="true" />,
        action: {
          action: "specialist",
          skillSlug: "agent-creator",
          prompt: t("quickChat.chipCreateAgentPrompt", "帮我创建一个Agent"),
        },
      },
      {
        key: "createApp",
        label: t("quickChat.chipCreateApp", "创建应用"),
        icon: <LuLayoutGrid size={16} aria-hidden="true" />,
        action: {
          action: "specialist",
          skillSlug: "nolo-app",
          prompt: t("quickChat.chipCreateAppPrompt", "帮我创建一个应用"),
        },
      },
      {
        key: "connectMcp",
        label: t("quickChat.chipConnectMcp", "接入 MCP"),
        icon: <LuPlug size={16} aria-hidden="true" />,
        action: { action: "mcp" as const },
      },
    ],
    [showDownload, t],
  );

  return (
    <div className="quick-chat-chips">
      {chips.map((chip) => (
        <button
          key={chip.key}
          type="button"
          className="quick-chat-chip"
          onClick={() => onChipClick(chip.action)}
        >
          {chip.icon}
          <span>{chip.label}</span>
        </button>
      ))}
    </div>
  );
};

const QuickChatStarterCards: React.FC<{
  onSelect: (action: QuickChatChipAction) => void;
}> = ({ onSelect }) => {
  const { t } = useTranslation();

  const cards = useMemo(
    () => [
      {
        key: "starter-app",
        icon: <LuLayoutGrid size={16} aria-hidden="true" />,
        tag: t("quickChat.starterAppTag", "原生使用"),
        title: t("quickChat.starterAppTitle", "建第一个私有看板"),
        desc: t(
          "quickChat.starterAppDesc",
          "用自然语言直接建表并部署个人电费/开支看板，仅自己可见。",
        ),
        action: {
          action: "specialist" as const,
          skillSlug: "nolo-app" as const,
          prompt: t(
            "quickChat.starterAppPrompt",
            "帮我建一张家庭月度开支与电费记录表，再生成一个只有我能看的趋势看板并部署。",
          ),
        },
      },
      {
        key: "starter-mcp",
        icon: <LuPlug size={16} aria-hidden="true" />,
        tag: t("quickChat.starterMcpTag", "跨模型底座"),
        title: t("quickChat.starterMcpTitle", "接入你正在用的 AI"),
        desc: t(
          "quickChat.starterMcpDesc",
          "30 秒把 Nolo 的记忆、表格与微应用通过 MCP 连进 Gemini / Claude / Cursor。",
        ),
        action: { action: "mcp" as const },
      },
      {
        key: "starter-memory",
        icon: <LuBrain size={16} aria-hidden="true" />,
        tag: t("quickChat.starterMemoryTag", "长期沉淀"),
        title: t("quickChat.starterMemoryTitle", "写下第一条长期记忆"),
        desc: t(
          "quickChat.starterMemoryDesc",
          "记录你的职业、偏好与常用技术栈，以后无论换哪个模型都不用重头教。",
        ),
        action: {
          action: "prefill" as const,
          prompt: t(
            "quickChat.starterMemoryPrompt",
            "请帮我把以下个人背景和沟通偏好存入长期记忆，以后跨对话和外部 AI 都按这个标准配合我：",
          ),
        },
      },
    ],
    [t],
  );

  return (
    <div className="quick-chat-starters" data-testid="quick-chat-starters">
      {cards.map((card) => (
        <button
          key={card.key}
          type="button"
          className="quick-chat-starter-card"
          onClick={() => onSelect(card.action)}
        >
          <div className="quick-chat-starter-card__top">
            <span className="quick-chat-starter-card__icon">{card.icon}</span>
            <span className="quick-chat-starter-card__tag">{card.tag}</span>
          </div>
          <strong className="quick-chat-starter-card__title">
            {card.title}
          </strong>
          <p className="quick-chat-starter-card__desc">{card.desc}</p>
        </button>
      ))}
    </div>
  );
};

export default QuickChat;
