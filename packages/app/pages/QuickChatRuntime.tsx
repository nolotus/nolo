import { useRuntimeSnapshot } from "app/stateViews/runtime";
import { useUserPreference } from "app/settings/userPreferencesStore";
// file: packages/app/pages/QuickChat.tsx
import React, {
  useCallback,
  useRef,
  useMemo,
  useState,
  useEffect,
} from "react";
import { TextField, TextArea } from "react-aria-components";
import { useNavigate } from "app/routing";
import {
  enableNextRouteViewTransition,
  viewTransitionStyle,
  QUICK_CHAT_COMPOSER_VT_NAME,
} from "app/viewTransitions";
import { toast } from "app/utils/toast";
import { useTranslation } from "app/i18n/react";
import {
  useAccountSessionService,
  useAppDispatch,
  useAppSelector,
} from "app/store";
import {
  createDialog,
  type PendingFile,
  clearPendingAttachments,
  usePendingFiles,
  GLOBAL_DIALOG_RUNTIME_KEY,
} from "chat/dialog/dialogSlice";
import { buildDialogUrl } from "chat/dialog/dialogUrl";
import { markRecentlyCreated } from "chat/web/sidebar/recentlyCreatedStore";
import { sendFirstMessage } from "chat/messages/sendFirstMessage";
import { preparePendingAttachmentParts } from "chat/messages/preparePendingAttachmentParts";
import { resolveBrowserModelImageUrl } from "chat/messages/browserImageUrl";
import { selectResolvedDefaultAgentId } from "app/settings/settingNormalizers";
import { useFetchData } from "app/hooks";
import { isAbortError } from "core/abortError";
import * as stylex from "@stylexjs/stylex";
import { chatInputCardStyles } from "chat/web/chatInputCardStyles";
import "chat/web/chatStylexEscapeHatch.css";
import { getIsDesktopApp } from "app/utils/env";
import { resolveDialogWorkspaceFolder } from "chat/web/desktopFolderProjects";
import { subscribeSpaceWorkspaces } from "chat/web/spaceWorkspaces";
import { noloAgentId } from "core/init";
import { asTrimmedString } from "core/trimmedString";
import type { Agent } from "app/types";
import {
  prewarmPageLoader,
  waitForPageLoader,
} from "render/page/pageLoaderPreload";
import { useChatInput } from "chat/hooks/useChatInput";
import { useFileDropZone } from "app/hooks/useFileDropZone";
import { shouldDeferEnterForIme } from "app/utils/ime";
import { normalizeServerOrigin } from "core/serverOrigin";
import { compactWorkspacePath } from "app/utils/compactWorkspacePath";
import { read } from "database/dbSlice";
import { fetchAccountProfile } from "identity/accountProfile";
import { selectSpaceById } from "create/space/spaceCurrentSelectors";
import { selectIdentityUserBalance } from "identity/selectors";
import { useIdentity, useUserId } from "identity";
import { useOcrModel, useSendKeyMode } from "app/settings/userPreferencesStore";
import {
  matchesSendKeyMode,
  resolvePrimaryModPressed,
} from "app/settings/appHotkeysContract";
import AttachmentsPreview from "chat/web/AttachmentsPreview";
import { BrowseContextIndicator } from "chat/web/BrowseContextIndicator";
import FileUploadButton from "chat/web/FileUploadButton";
import SendButton from "chat/web/SendButton";
import VoiceInputButton from "chat/web/VoiceInputButton";
import { useSmoothTextareaHeight } from "app/hooks/useSmoothTextareaHeight";
import { useMessageInputFiles } from "chat/web/useMessageInputFiles";
import {
  buildQuickChatExtraParts,
  buildQuickChatFirstMessageText,
  buildQuickChatRouteState,
  formatQuickChatDialogTitle,
  getQuickChatPerfNow,
  logQuickChatPerf,
  resolveQuickChatAgentKey,
  QUICK_CHAT_AUTO_FALLBACK_AGENT_KEY,
  savePendingQuickChatDraft,
} from "./quickChatFlow";
import type { SpecialistSkillSlug } from "ai/skills/specialistSkills";
// 专职入口的运行期挂载物由 runtime 自己持有，避免首页占位 composer 的静态图
// 连带拉入 specialistSkills/skillDocProtocol（js-yaml）。
import { buildQuickChatSpecialistLaunchArgs } from "./quickChatSpecialistLaunch";
import type { AgentRuntimeOptions } from "ai/agent/types";
import {
  BUILTIN_NOLO_AGENT_KEY,
  BUILTIN_NOLO_AGENT_NAME,
} from "core/builtinAgents";

import {
  resolveQuickChatPlaceholderMeta,
  type QuickChatMode,
} from "./quickChatFlow";
import { liveVoiceProviderForAgent } from "chat/web/liveVoiceWebRtcClient";
import { isLiveAudioOnlyAgent } from "ai/agent/isLiveAudioOnlyAgent";
import { Settings2 as LuSettings2 } from "lucide-react";
import QuickChatModeSelector from "./QuickChatModeSelector";
import QuickChatRuntimeSelector from "chat/web/QuickChatRuntimeSelector";
import type {
  DialogRuntimeBinding,
  DialogRuntimeTargetSelection,
} from "app/types";
import { useCurrentSpaceId } from "create/space/spaceCurrentStore";
// 默认档路由出来的对话统一叫 nolo（而不是具体型号名），型号换代不改标题。
const QUICK_CHAT_AGENT_TITLES: Record<string, string> = {
  [BUILTIN_NOLO_AGENT_KEY]: BUILTIN_NOLO_AGENT_NAME,
};

type QuickChatErrorKey = "createDialogFailed" | "sendMessageFailed";

const isAbortLikeError = (error: unknown) => {
  if (typeof error === "string") {
    return /aborted/i.test(error);
  }

  // Shared AbortError name detection; still accept aborted-message shapes.
  if (isAbortError(error)) return true;

  if (error instanceof Error) {
    return /aborted/i.test(error.message);
  }

  if (error && typeof error === "object") {
    const message = (error as { message?: unknown }).message;
    return typeof message === "string" && /aborted/i.test(message);
  }

  return false;
};

export type QuickChatRuntimeSurface =
  "default" | "home-primary" | "space-home-compact";

/**
 * 占位 composer 把 File[] 交给惰性挂载的 runtime 之前的一次性守卫：
 * 同一批文件只允许被受理一次——重渲染会让 effect 重跑（依赖含
 * handleQuickChatFileSelection），StrictMode 还会双跑 effect，都必须拦住。
 * 返回 null 表示「本批已受理或为空」，调用方不得再次处理。
 */
export const takePendingQuickChatFiles = (
  pendingShellFiles: File[] | null | undefined,
  consumedRef: { current: boolean },
): File[] | null => {
  if (consumedRef.current) return null;
  if (!pendingShellFiles || pendingShellFiles.length === 0) return null;
  consumedRef.current = true;
  return pendingShellFiles;
};

export interface QuickChatPrefillRequest {
  id: number;
  text: string;
}

export interface QuickChatSubmission {
  text: string;
  agentId: string | null;
  /**
   * 内置专职技能（feedback / agent-creator / app-builder）：随对话创建挂到
   * `dialog.extraReferences`，并把该技能需要的工具（能力包）作为本轮
   * `runtimeOptions.extraTools` 下发。入口不再绑定专用内置 Agent。
   */
  specialistSkillSlug?: SpecialistSkillSlug;
}

export interface QuickChatRuntimeProps {
  initialText?: string;
  initialAgentId?: string | null;
  /**
   * 登录往返恢复的专职技能意图（未登录点「创建应用 / 创建 Agent」时随草稿暂存）：
   * 下一次发送时消费一次，把技能引用与工具面重新挂上。
   */
  pendingSpecialistSkillSlug?: SpecialistSkillSlug | null;
  surface?: QuickChatRuntimeSurface;
  /** Route-authoritative Space context; when set, wins over Redux for createDialog. */
  spaceId?: string;
  submission?: QuickChatSubmission;
  prefillRequest?: QuickChatPrefillRequest | null;
  onPrefillConsumed?: () => void;
  isEmptyState?: boolean;
  /**
   * 占位 composer 交接的一次性文件：挂载后走与 FileUploadButton 完全相同的
   * handleQuickChatFileSelection 路径，只处理一次。
   */
  pendingShellFiles?: File[] | null;
  /** runtime 已受理 pendingShellFiles 后通知调用方清空，避免重新挂载时重复处理。 */
  onPendingShellFilesConsumed?: () => void;
  onPersonalizationClick?: () => void;
  quickChatMode: QuickChatMode;
  onModeChange: (mode: QuickChatMode) => void;
}

const QUICK_CHAT_DEBUG = false;
const QuickChatRuntime: React.FC<QuickChatRuntimeProps> = ({
  initialText = "",
  initialAgentId = null,
  pendingSpecialistSkillSlug = null,
  surface = "default",
  spaceId: spaceIdProp,
  submission,
  prefillRequest = null,
  onPrefillConsumed,
  isEmptyState = false,
  pendingShellFiles = null,
  onPendingShellFilesConsumed,
  onPersonalizationClick,
  quickChatMode,
  onModeChange: handleModeChange,
}) => {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const [isSending, setIsSending] = useState(false);
  const defaultAgentId = useUserPreference((value) =>
    selectResolvedDefaultAgentId(value.defaultAgentId),
  );
  // 自动模式「模型层覆盖」agent：用户选择的收藏 agent，路由落到通用档时
  // 替换档位 agent 的 model 层并合并其技能；空字符串 = 不覆盖。
  const autoAgentId =
    useUserPreference((value) => value.quickChatAutoAgentId) || "";
  const { data: autoOverrideAgent } = useFetchData<Agent>(autoAgentId || null);
  // 发送前用默认 agent（nolo）承载 live-audio 检测与语音面板回退。
  const currentModeAgentId = defaultAgentId;
  const shouldReadCurrentAgent =
    currentModeAgentId !== noloAgentId && !!currentModeAgentId;
  const { data: agent } = useFetchData<Agent>(
    shouldReadCurrentAgent ? currentModeAgentId : null,
  );
  const storeSpaceId = useCurrentSpaceId() || undefined;
  // Explicit route spaceId wins so first-render Redux lag cannot create an unscoped dialog.
  const currentSpaceId = spaceIdProp ?? storeSpaceId;
  const currentSpace = useAppSelector((state) =>
    selectSpaceById(state, currentSpaceId),
  );
  const agentName =
    agent?.name || (currentModeAgentId === noloAgentId ? "nolo" : t("unknown"));
  // quick chat 无 dialogKey：附件的写入（useMessageInputFiles 的
  // effectiveDialogKey）与读取都显式用 GLOBAL bucket，不依赖
  // activeDialogKey 的隐式回退——刷新后两者必须同源，否则恢复的卡片
  // 会落进另一个 runtime 而渲染不出来。
  const pendingFiles = usePendingFiles(
    GLOBAL_DIALOG_RUNTIME_KEY,
  ) as PendingFile[];
  const currentUserId = useUserId();
  const { isInitialized: isIdentityInitialized } = useIdentity();
  const currentUserBalance = useAppSelector(selectIdentityUserBalance);
  const { currentServer, currentToken: token } = useRuntimeSnapshot();
  // Phase 5：余额刷新直连 auth/session，写入显式解析的 AccountSessionService。
  const accountSession = useAccountSessionService();
  const ocrModel = useOcrModel();
  const quickChatRuntimeTarget = useUserPreference(
    (value) => value.quickChatRuntimeTarget,
  );
  const isComposingRef = useRef(false);
  const lastCompositionEndAtRef = useRef(0);
  const isStartingRef = useRef(false);
  const consumedSubmissionRef = useRef<QuickChatSubmission | undefined>(
    undefined,
  );
  const currentUserBalanceRef = useRef(currentUserBalance);
  const balanceLoadPromiseRef = useRef<Promise<number> | null>(null);
  const initialAgentIdRef = useRef(initialAgentId);
  const pendingSpecialistSkillSlugRef = useRef<SpecialistSkillSlug | null>(
    pendingSpecialistSkillSlug,
  );
  const areaRef = useRef<HTMLTextAreaElement>(null);

  React.useEffect(() => {
    initialAgentIdRef.current = initialAgentId;
  }, [initialAgentId]);

  React.useEffect(() => {
    // 只在新意图到来时重置；发送消费后会被置空，不能因为父组件重渲染又塞回来。
    if (pendingSpecialistSkillSlug) {
      pendingSpecialistSkillSlugRef.current = pendingSpecialistSkillSlug;
    }
  }, [pendingSpecialistSkillSlug]);

  React.useEffect(() => {
    currentUserBalanceRef.current = currentUserBalance;
  }, [currentUserBalance]);

  const {
    text,
    setText,
    imageFiles,
    imgPreviews,
    processImages,
    removeImage,
    clear: clearInput,
  } = useChatInput({ initialText });

  const {
    processingFileIds,
    pendingFilesWithStatus,
    processFiles,
    clearFileStatus,
    hasInFlightMediaUpload,
  } = useMessageInputFiles(processImages, {
    dispatch,
    t,
    ocrModel,
    currentServer,
    token,
    pendingFiles,
  });

  React.useEffect(() => {
    if (
      typeof window === "undefined" ||
      !(window as any).__NOLO_DESKTOP__ ||
      (window as any).__NOLO_DESKTOP_E2E__ !== true
    )
      return;
    const handleDesktopE2eQuickChat = (event: Event) => {
      const detail = (event as CustomEvent<{ text?: unknown }>).detail;
      const nextText = asTrimmedString(detail?.text);
      if (!nextText) return;
      void startQuickChatRef.current(nextText)?.catch?.((error) => {
        console.error("[QuickChat] e2e start failed", error);
      });
    };
    window.addEventListener(
      "nolo-desktop-e2e-quick-chat",
      handleDesktopE2eQuickChat,
    );
    return () => {
      window.removeEventListener(
        "nolo-desktop-e2e-quick-chat",
        handleDesktopE2eQuickChat,
      );
    };
  }, []);

  const { isDragOver, handleDragOver, handleDragLeave, handleDrop } =
    useFileDropZone(processFiles);

  const startQuickChatRef = useRef<(overrideText?: string) => Promise<void>>(
    async () => {},
  );

  const getErrorReason = useCallback(
    (error: unknown) => {
      const reason = (() => {
        if (typeof error === "string" && error.trim()) {
          return error;
        }
        if (error instanceof Error && error.message.trim()) {
          return error.message;
        }
        if (error && typeof error === "object") {
          const message = (error as { message?: unknown }).message;
          if (typeof message === "string" && message.trim()) {
            return message;
          }
        }
        return t("unknown");
      })();
      return reason === "Rejected"
        ? t("sendFailMessage", "发送失败，请重试")
        : reason;
    },
    [t],
  );

  const notifyStartupError = useCallback(
    (errorKey: QuickChatErrorKey, error: unknown) => {
      console.error("[QuickChat] start failed", { stage: errorKey, error });
      toast.error(`${t(`quickChat.${errorKey}`)}: ${getErrorReason(error)}`);
    },
    [getErrorReason, t],
  );

  const ensureCurrentBalanceLoaded = useCallback(async () => {
    // Local edition / no session service: balance check is skipped (no billing).
    if (!accountSession) {
      return undefined;
    }

    if (typeof currentUserBalanceRef.current === "number") {
      return currentUserBalanceRef.current;
    }

    if (!currentUserId) {
      throw new Error("请先登录后再试。");
    }

    if (!balanceLoadPromiseRef.current) {
      // server/token 缺参由 fetchAccountProfile 自身校验并抛
      // missing_profile_request_params，走与旧 thunk 一致的统一错误路径。
      balanceLoadPromiseRef.current = fetchAccountProfile({
        serverUrl: currentServer ?? "",
        token: token ?? "",
        userId: currentUserId,
      })
        .then((profile) => {
          // 与旧 fetchUserProfile thunk 一致：刷新结果回写会话 Core（余额等），
          // 失败原样抛给调用方的统一错误处理（notifyStartupError / toast）。
          accountSession?.updateAccountProfile(profile);
          const nextBalance =
            typeof profile?.balance === "number"
              ? profile.balance
              : currentUserBalanceRef.current;
          if (typeof nextBalance !== "number") {
            throw new Error("正在获取用户余额，请稍候...");
          }
          currentUserBalanceRef.current = nextBalance;
          return nextBalance;
        })
        .finally(() => {
          balanceLoadPromiseRef.current = null;
        });
    }

    return balanceLoadPromiseRef.current;
  }, [accountSession, currentServer, currentUserId, token]);

  const startQuickChat = useCallback(
    async (
      overrideText?: string,
      overrideAgentId?: string | null,
      overrideSpecialistSkillSlug?: SpecialistSkillSlug | null,
      voiceAgentId?: string,
    ) => {
      const startedAt = getQuickChatPerfNow();
      const trimmedText = (overrideText ?? text).trim();
      // 入口携带的专职技能：本轮显式 override 优先；否则取登录往返恢复的一次性
      // 草稿意图（未登录时保存、登录回 /chat 后由 QuickChat 读回并传进来）。
      const requestedSpecialistSkillSlug = voiceAgentId
        ? null
        : (overrideSpecialistSkillSlug ??
          pendingSpecialistSkillSlugRef.current ??
          null);
      if (
        isStartingRef.current ||
        isSending ||
        // 媒体上传/建任务中：此时发送会丢掉还没生成的任务卡。
        processingFileIds.size > 0 ||
        hasInFlightMediaUpload() ||
        (!voiceAgentId &&
          !trimmedText &&
          !imageFiles.size &&
          !pendingFiles.length)
      )
        return;

      // 未登录（有会话服务但无用户）：不发请求，保存草稿并跳登录，登录后回 /chat。
      // 会话初始化期间 currentUserId 暂为空，此时不能把已登录用户误判为未登录。
      if (accountSession && isIdentityInitialized && !currentUserId) {
        // 把「这一轮要挂哪个内置专职技能」一起暂存，否则登录回来变成普通对话。
        savePendingQuickChatDraft(trimmedText, requestedSpecialistSkillSlug);
        navigate("/login?returnTo=%2Fchat");
        return;
      }

      if (surface === "home-primary") prewarmPageLoader();
      isStartingRef.current = true;
      setIsSending(true);
      logQuickChatPerf("start", startedAt, {
        hasText: !!trimmedText,
        imageCount: imageFiles.size,
        pendingFileCount: pendingFiles.length,
      });
      QUICK_CHAT_DEBUG &&
        console.group("[QuickChatTrace] startQuickChat enter");
      QUICK_CHAT_DEBUG &&
        console.log("[QuickChatTrace] startQuickChat input", {
          trimmedTextLength: trimmedText.length,
          imageFilesSize: imageFiles.size,
          pendingFilesLength: pendingFiles.length,
          hasImages: imageFiles.size > 0 || pendingFiles.length > 0,
          quickChatMode,
        });

      try {
        try {
          QUICK_CHAT_DEBUG &&
            console.log("[QuickChatTrace] ensureCurrentBalanceLoaded ...");
          await ensureCurrentBalanceLoaded();
          QUICK_CHAT_DEBUG &&
            console.log("[QuickChatTrace] ensureCurrentBalanceLoaded done");
        } catch (error) {
          QUICK_CHAT_DEBUG &&
            console.warn(
              "[QuickChatTrace] ensureCurrentBalanceLoaded failed",
              error,
            );
          notifyStartupError("sendMessageFailed", error);
          QUICK_CHAT_DEBUG && console.groupEnd();
          return;
        }
        const filesArray = Array.from(imageFiles.values());
        const hasImages = filesArray.length > 0 || pendingFiles.length > 0;
        const firstMessageText = buildQuickChatFirstMessageText(
          trimmedText,
          hasImages,
        );
        const specialistAgentId = overrideAgentId ?? initialAgentIdRef.current;
        const specialistLaunch = requestedSpecialistSkillSlug
          ? buildQuickChatSpecialistLaunchArgs({
              skillSlug: requestedSpecialistSkillSlug,
              userId: currentUserId,
            })
          : undefined;
        // 专职直达入口优先；其次首页选中的 agent（autoAgentId）；兜底走默认 agent（内置 nolo 本体）。
        const selectedAgentId =
          voiceAgentId || specialistAgentId || autoAgentId;
        const resolvedAgent = selectedAgentId
          ? { agentKey: selectedAgentId }
          : await resolveQuickChatAgentKey();
        const effectiveAgentId = resolvedAgent.agentKey || defaultAgentId;
        const dialogTitle =
          QUICK_CHAT_AGENT_TITLES[effectiveAgentId] ??
          formatQuickChatDialogTitle(autoOverrideAgent?.name || agentName);
        QUICK_CHAT_DEBUG &&
          console.log("[QuickChatTrace] routing", {
            hasImages,
            effectiveAgentId,
            dialogTitle,
            defaultAgentId,
          });

        let dialogKey = "";
        let dialogSpaceId: string | null = null;

        try {
          const dialogAgentMode = selectedAgentId ? "fixed" : "auto";

          const targetOrigin = normalizeServerOrigin(
            quickChatRuntimeTarget?.serverOrigin,
          );
          const currentOrigin = normalizeServerOrigin(currentServer);
          const isServerOriginMatched =
            !targetOrigin || !currentOrigin || targetOrigin === currentOrigin;

          const isUserSelectedMachine =
            quickChatRuntimeTarget?.kind === "machine" &&
            Boolean(quickChatRuntimeTarget.machineId) &&
            isServerOriginMatched;

          // 只有用户显式选定了远程机器时才构建并下发 runtimeBinding；
          // 默认情况下保持 undefined，绝不向自动模式对话写入任何虚假的绑卡对象，
          // 确保首页自动模式对话维持原生的动态路由与流式调度，彻底杜绝空响应。
          const runtimeBinding: DialogRuntimeBinding | undefined =
            isUserSelectedMachine
              ? {
                  version: 1,
                  controller: "request",
                  agentKey: effectiveAgentId || "",
                  runtimeAnchorDialogId: "",
                  target: {
                    kind: "machine",
                    machineId: quickChatRuntimeTarget!.machineId!,
                    serverOrigin: targetOrigin || currentOrigin,
                    source: "user",
                    selectedAt: Date.now(),
                  } as unknown as DialogRuntimeTargetSelection,
                }
              : undefined;

          QUICK_CHAT_DEBUG &&
            console.log("[QuickChatTrace] createDialog dispatch", {
              agentMode: dialogAgentMode,
              agentKeys: selectedAgentId ? [effectiveAgentId] : [],
              spaceId: currentSpaceId,
              title: dialogTitle,
              ...(runtimeBinding ? { runtimeBinding } : {}),
            });
          const result = await dispatch(
            createDialog({
              agentMode: dialogAgentMode,
              agentKeys: selectedAgentId ? [effectiveAgentId] : [],
              skipGreeting: true,
              skipAgentConfigRead: true,
              optimisticReturnBeforeWrite: !voiceAgentId,
              spaceId: currentSpaceId,
              title: dialogTitle,
              ...(specialistLaunch?.extraReferences?.length
                ? { extraReferences: specialistLaunch.extraReferences }
                : {}),
              ...(runtimeBinding ? { runtimeBinding } : {}),
            }),
          ).unwrap();
          dialogKey = (result as { dbKey?: string } | undefined)?.dbKey ?? "";
          dialogSpaceId =
            (result as { spaceId?: string } | undefined)?.spaceId ?? null;
          initialAgentIdRef.current = null;
          if (!dialogKey) {
            throw new Error("Dialog key is missing.");
          }
          // 一次性，且只在**建对话成功**之后清空：技能引用已随对话持久化交接。
          // 建对话失败（catch 里 return）时保留意图，用户重试发送不会丢专职能力。
          pendingSpecialistSkillSlugRef.current = null;
          QUICK_CHAT_DEBUG &&
            console.log("[QuickChatTrace] createDialog resolved", {
              dialogKey,
              dialogSpaceId,
            });
          logQuickChatPerf("dialog-created", startedAt, {
            dialogKey,
            dialogSpaceId,
          });
        } catch (error) {
          QUICK_CHAT_DEBUG &&
            console.error("[QuickChatTrace] createDialog failed", error);
          notifyStartupError("createDialogFailed", error);
          QUICK_CHAT_DEBUG && console.groupEnd();
          return;
        }

        // Jump to the dialog immediately after create succeeds. Sending continues
        // in the background; staying on /chat after create is a broken UX
        // (dialog appears in sidebar but the shell never leaves QuickChat).
        markRecentlyCreated(dialogKey);
        const routeState = buildQuickChatRouteState(
          voiceAgentId ? "" : trimmedText,
        );
        const dialogUrl = buildDialogUrl(dialogKey, dialogSpaceId);
        if (surface === "home-primary") {
          // Join the tier-two import before replacing the home surface. On a
          // failed prewarm let the route handle the import error normally.
          await waitForPageLoader();
        }
        logQuickChatPerf("navigate-started", startedAt, {
          dialogKey,
          dialogSpaceId,
          dialogUrl,
        });
        QUICK_CHAT_DEBUG &&
          console.log("[QuickChatTrace] navigate", {
            dialogUrl,
            routeState,
          });
        // replace: drop the empty /chat shell so Back does not return to a blank composer.
        // Home first-send morph; route chunks are static in the main route table,
        // and the send request below never waits on the animation.
        if (surface === "home-primary") enableNextRouteViewTransition();
        navigate(dialogUrl, {
          replace: true,
          state: routeState,
        });
        logQuickChatPerf("navigated", startedAt, {
          dialogKey,
        });

        if (voiceAgentId) return;

        logQuickChatPerf("prepare-first-message-started", startedAt, {
          dialogKey,
          imageCount: imageFiles.size,
          pendingFileCount: pendingFiles.length,
        });
        let extraParts;
        try {
          const preparedParts = await preparePendingAttachmentParts(
            pendingFiles,
            {
              currentServer,
              currentUserId,
              resolveImageUrl: (url) =>
                resolveBrowserModelImageUrl(url, { authToken: token }),
            },
          );
          extraParts = preparedParts;
        } catch (error) {
          toast.error(
            error instanceof Error ? error.message : "媒体附件不可用",
          );
          return;
        }
        QUICK_CHAT_DEBUG &&
          console.log("[QuickChatTrace] prepare sendFirstMessage", {
            dialogKey,
            textLength: trimmedText.length,
            imageCount: filesArray.length,
            imageFileSummaries: filesArray.map((f) => ({
              name: f.name,
              type: f.type,
              sizeBytes: f.size,
            })),
            extraPartCount: extraParts.length,
          });

        // Preserve direct Space/default workspace resolution without selecting a Project.
        const workspace =
          getIsDesktopApp() && typeof window !== "undefined"
            ? resolveDialogWorkspaceFolder(
                window.localStorage,
                dialogKey,
                dialogSpaceId,
                currentUserId,
              )
            : null;
        if (workspace?.missing) {
          toast.error("绑定的 Project 已不存在，请重新选择工作目录");
          return;
        }
        const effectiveCwd = workspace?.cwd;
        const runtimeOptions: AgentRuntimeOptions = {
          ...(getIsDesktopApp() ? { workspaceToolsHint: true } : {}),
          ...(getIsDesktopApp() && effectiveCwd ? { cwd: effectiveCwd } : {}),
          // 跟随「默认档」语义而不是某个具体 agent key：默认档换指向时
          // （广场档 → nolo 本体）这段不会悄悄失效。用户主动选定 agent 时不强加。
          ...(!selectedAgentId &&
          effectiveAgentId === QUICK_CHAT_AUTO_FALLBACK_AGENT_KEY
            ? { quickChatReasoningEffort: "max" as const }
            : {}),
          // 专职入口的工具授权：与技能引用成套下发，缺一半就是「有说明书没工具」。
          ...(specialistLaunch?.extraTools?.length
            ? { extraTools: specialistLaunch.extraTools }
            : {}),
        };
        const sendPromise = Promise.resolve(
          dispatch(
            sendFirstMessage({
              dialogKey,
              text: firstMessageText,
              imageFiles: filesArray,
              extraParts: extraParts as any,
              quickChatPerfStartedAt: startedAt,
              // 新建对话：等对话记录的服务端写入确认后再发 run，避免服务端
              // 查不到记录而走全库扫描（TTFB 5.6–7.9s）。有界 1500ms，超时照旧继续。
              awaitDialogWriteAck: true,
              // Auto dialogs do not persist the routed Agent key; pass the
              // resolved target only for this turn.
              targetAgentKey: effectiveAgentId,
              ...(Object.keys(runtimeOptions).length > 0
                ? { runtimeOptions }
                : {}),
            }),
          ),
        );
        logQuickChatPerf("send-first-message-dispatched", startedAt, {
          dialogKey,
          extraPartCount: extraParts.length,
          imageCount: filesArray.length,
        });
        logQuickChatPerf("first-message-dispatched", startedAt, {
          dialogKey,
        });

        clearInput();
        clearFileStatus();
        // 与 quick chat 的 GLOBAL bucket 读写保持一致，同样不依赖 activeDialogKey。
        dispatch(
          clearPendingAttachments({ dialogKey: GLOBAL_DIALOG_RUNTIME_KEY }),
        );
        QUICK_CHAT_DEBUG &&
          console.log(
            "[QuickChatTrace] cleared local imageFiles and pendingFiles",
          );
        QUICK_CHAT_DEBUG && console.groupEnd();

        void sendPromise.catch((error) => {
          if (isAbortLikeError(error)) {
            console.info("[QuickChat] ignored aborted first-message send", {
              dialogKey,
              error,
            });
            return;
          }
          // 错误已由 handleSendMessageAction 写入对话流（含可点击链接），
          // 不再弹 toast，用户可直接在对话里操作。
          if (
            error &&
            typeof error === "object" &&
            (error as any).__errorInDialog === true
          ) {
            console.info("[QuickChat] send error written into dialog", {
              dialogKey,
              message: (error as any).message,
            });
            return;
          }
          QUICK_CHAT_DEBUG &&
            console.error("[QuickChatTrace] sendFirstMessage rejected", error);
          notifyStartupError("sendMessageFailed", error);
        });
      } finally {
        isStartingRef.current = false;
        setIsSending(false);
      }
    },
    [
      isSending,
      processingFileIds,
      hasInFlightMediaUpload,
      surface,
      text,
      imageFiles,
      pendingFiles,
      dispatch,
      navigate,
      defaultAgentId,
      currentSpaceId,
      clearInput,
      clearFileStatus,
      agentName,
      ensureCurrentBalanceLoaded,
      notifyStartupError,
      quickChatMode,
      autoOverrideAgent,
      accountSession,
      currentUserId,
      isIdentityInitialized,
    ],
  );
  useEffect(() => {
    startQuickChatRef.current = startQuickChat;
  }, [startQuickChat]);

  const consumedPrefillIdRef = useRef<number>(0);
  useEffect(() => {
    if (!prefillRequest || consumedPrefillIdRef.current === prefillRequest.id)
      return;
    consumedPrefillIdRef.current = prefillRequest.id;
    setText(prefillRequest.text);
    const el = areaRef.current;
    if (el) {
      el.focus();
      const end = prefillRequest.text.length;
      el.setSelectionRange?.(end, end);
    }
    onPrefillConsumed?.();
  }, [prefillRequest, onPrefillConsumed, setText]);

  useEffect(() => {
    if (
      !submission ||
      consumedSubmissionRef.current === submission ||
      isSending
    )
      return;
    consumedSubmissionRef.current = submission;
    // A chip is an explicit send, not an initializer for a new runtime. Use
    // its payload even when this runtime already owns a different draft.
    setText(submission.text);
    void startQuickChat(
      submission.text,
      submission.agentId,
      submission.specialistSkillSlug,
    ).catch((error) => {
      console.error("[QuickChat] automatic submit failed", error);
    });
  }, [submission, isSending, setText, startQuickChat]);

  const voiceAgentId = initialAgentId || autoAgentId || currentModeAgentId;
  const { data: initialVoiceAgent } = useFetchData<Agent>(initialAgentId);
  const voiceAgent = initialAgentId
    ? initialVoiceAgent
    : autoAgentId
      ? autoOverrideAgent
      : agent;
  const isLiveAudioOnly = !!voiceAgent && isLiveAudioOnlyAgent(voiceAgent);
  const voiceProvider = liveVoiceProviderForAgent(voiceAgent);

  const isSendDisabled = useMemo(() => {
    if (isLiveAudioOnly) return true;
    return (
      (!text.trim() && !imageFiles.size && !pendingFiles.length) ||
      isSending ||
      processingFileIds.size > 0
    );
  }, [
    text,
    imageFiles.size,
    pendingFiles.length,
    isSending,
    isLiveAudioOnly,
    processingFileIds.size,
  ]);
  const showVoiceInput = useMemo(
    () =>
      !text.trim() && !imageFiles.size && !pendingFiles.length && !isSending,
    [text, imageFiles.size, pendingFiles.length, isSending],
  );

  const handleQuickChatFileSelection = useCallback(
    (files: FileList | File[] | null) => {
      void processFiles(files);
    },
    [processFiles],
  );

  // 占位 composer 交接的文件：挂载即受理，与 FileUploadButton 同一条处理路径。
  // takePendingQuickChatFiles 的 ref 守卫保证同一批文件只处理一次
  // （重渲染、StrictMode 双跑 effect 都安全）。
  const pendingFilesConsumedRef = useRef(false);
  useEffect(() => {
    const files = takePendingQuickChatFiles(
      pendingShellFiles,
      pendingFilesConsumedRef,
    );
    if (!files) return;
    handleQuickChatFileSelection(files);
    onPendingShellFilesConsumed?.();
  }, [
    pendingShellFiles,
    onPendingShellFilesConsumed,
    handleQuickChatFileSelection,
  ]);

  // 高度由 CSS 的 field-sizing 自量 + wrapper 过渡（见 QuickChat.css）；hook 只负责
  // 把量到的高度同步到 wrapper，并在不支持 field-sizing 的浏览器退回 px 高度。
  const { handleChange: autoResizeOnChange, wrapRef: composerWrapRef } =
    useSmoothTextareaHeight({
      onTextChange: (value) => {
        if (value.length) prewarmPageLoader();
        setText(value);
      },
      value: text,
      ref: areaRef,
    });

  const handleCompositionStart = useCallback(() => {
    isComposingRef.current = true;
  }, []);

  const handleCompositionEnd = useCallback(() => {
    isComposingRef.current = false;
    lastCompositionEndAtRef.current = Date.now();
  }, []);

  const sendKeyMode = useSendKeyMode();

  const handleTextareaBlur = useCallback(() => {
    isComposingRef.current = false;
  }, []);

  const handleTextareaKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (
        matchesSendKeyMode({
          key: e.key,
          shiftKey: e.shiftKey,
          altKey: e.altKey,
          modKey: resolvePrimaryModPressed(e),
          sendKeyMode,
        }) &&
        !shouldDeferEnterForIme({
          event: e,
          isComposing: isComposingRef.current,
          lastCompositionEndAt: lastCompositionEndAtRef.current,
        })
      ) {
        e.preventDefault();
        startQuickChat();
      }
    },
    [sendKeyMode, startQuickChat],
  );

  const handleTranscribed = useCallback(
    (transcript: string) => {
      setText(text ? `${text} ${transcript}` : transcript);
    },
    [setText, text],
  );

  const handleVoiceSend = useCallback((transcript: string) => {
    return startQuickChatRef.current(transcript);
  }, []);
  const placeholderMeta = resolveQuickChatPlaceholderMeta(
    quickChatMode.mode,
    isEmptyState,
  );
  const inputPlaceholder = t(placeholderMeta.key, placeholderMeta.defaultValue);
  const [, refreshWorkspace] = useState(0);
  useEffect(() => {
    if (!getIsDesktopApp() || typeof window === "undefined") return;
    return subscribeSpaceWorkspaces(() =>
      refreshWorkspace((version) => version + 1),
    );
  }, []);
  // Read the same direct Space/default workspace as the first turn, with no Project selection.
  const workspacePath =
    getIsDesktopApp() && typeof window !== "undefined"
      ? resolveDialogWorkspaceFolder(
          window.localStorage,
          "",
          currentSpaceId,
          currentUserId,
        ).cwd
      : null;
  // stylex.props() returns { className } which would clobber the handwritten
  // "quick-chat-box" hook class if spread after it; merge explicitly instead.
  // 与对话页 MessageInputCore 统一使用胶囊卡片形态（card + cardCapsule）。
  const cardStyleProps = stylex.props(
    chatInputCardStyles.card,
    chatInputCardStyles.cardCapsule,
  );
  return (
    <>
      <div
        className="quick-chat-container"
        data-workspace-cwd={workspacePath || undefined}
        data-surface={surface}
        data-testid="quick-chat-runtime"
        style={viewTransitionStyle(QUICK_CHAT_COMPOSER_VT_NAME, {
          enabled: surface === "home-primary",
        })}
      >
        {getIsDesktopApp() && (
          <div
            className="quick-chat-workspace-indicator"
            data-testid="quick-chat-workspace"
            title={workspacePath || undefined}
          >
            {t("quickChat.workspace", "工作区")}:{" "}
            {(workspacePath && compactWorkspacePath(workspacePath)) ||
              t("quickChat.workspaceUnset", "未设置")}
          </div>
        )}
        <div
          data-hook="chat-esc-chat-input-card"
          {...cardStyleProps}
          className={[
            cardStyleProps.className,
            "quick-chat-box",
            isDragOver ? "drag-over" : "",
            isSending ? "is-sending" : "",
          ]
            .filter(Boolean)
            .join(" ")}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          data-file-drop-target="quick-chat"
          data-sending={isSending || undefined}
        >
          <AttachmentsPreview
            imagePreviews={imgPreviews}
            pendingFiles={pendingFilesWithStatus}
            onRemoveImage={removeImage}
            processingFiles={processingFileIds}
          />

          <BrowseContextIndicator />

          <div className="message-input__composer-row">
            <div className="message-input__controls-left">
              <FileUploadButton
                variant="round"
                disabled={isSending}
                onFilesSelected={handleQuickChatFileSelection}
              />
            </div>

            <TextField
              className="message-input__textarea-wrap"
              ref={composerWrapRef}
              aria-label={inputPlaceholder}
              aria-busy={isSending || undefined}
            >
              <TextArea
                ref={areaRef as React.RefObject<HTMLTextAreaElement>}
                className="message-input__textarea"
                data-testid="quick-chat-input"
                placeholder={inputPlaceholder}
                value={text}
                rows={1}
                onChange={autoResizeOnChange}
                onCompositionStart={handleCompositionStart}
                onCompositionEnd={handleCompositionEnd}
                onBlur={handleTextareaBlur}
                onKeyDown={handleTextareaKeyDown}
                disabled={isSending}
              />
            </TextField>

            <div className="message-input__controls">
              <div className="message-input__controls-left">
                <QuickChatModeSelector
                  mode={quickChatMode}
                  onModeChange={handleModeChange}
                  surface={surface}
                />
                {
                  /* 暂时隐藏运行环境选择器（待方案成熟后再启用） */ false && (
                    <QuickChatRuntimeSelector surface={surface} />
                  )
                }
              </div>

              <div className="message-input__controls-right">
                {onPersonalizationClick && isEmptyState && (
                  <button
                    type="button"
                    className="personalization-button"
                    onClick={onPersonalizationClick}
                    title={t(
                      "quickChat.personalization.title",
                      "告诉 Nolo 我的习惯",
                    )}
                    aria-label={t(
                      "quickChat.personalization.title",
                      "告诉 Nolo 我的习惯",
                    )}
                  >
                    <LuSettings2 size={16} aria-hidden="true" />
                    <span className="personalization-button-text">
                      {t("quickChat.personalization.label", "告诉 Nolo 我的习惯")}
                    </span>
                  </button>
                )}

                {isLiveAudioOnly ? (
                  <button
                    type="button"
                    disabled={isSending || !voiceProvider || !voiceAgentId}
                    onClick={() =>
                      void startQuickChat("", null, null, voiceAgentId)
                    }
                  >
                    {voiceProvider
                      ? t("liveVoice.start", "Start live voice")
                      : t(
                          "liveVoice.unsupported",
                          "Live voice model not supported",
                        )}
                  </button>
                ) : showVoiceInput ? (
                  <VoiceInputButton
                    onTranscribed={handleTranscribed}
                    onSend={handleVoiceSend}
                    className="voice-btn-in-send"
                    iconSize={20}
                  />
                ) : (
                  <SendButton
                    onClick={startQuickChat}
                    disabled={isSendDisabled}
                    loading={isSending}
                    testId="quick-chat-send"
                  />
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
};

export default QuickChatRuntime;
