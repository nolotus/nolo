import { useCurrentServer } from "app-contracts/storeRuntimeServer";
// ai-web/agent/AgentPage.tsx

import * as stylex from "@stylexjs/stylex";
import { agentPageStyles as styles } from "./agentPageStyles";
import "./agentPageStylexEscapeHatch.css";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { Link, useLocation, useParams } from "app-contracts/routing";
import { useTranslation } from "app-contracts/i18n/react";
import { useAppDispatch, useAppSelector } from "app/store";
import { useFetchData } from "app/hooks";
import { selectById } from "database/dbSlice";
import { useAllMemberSpaces } from "create/space/spaceMembershipStore";
import { useToken, useUserId, useIsLoggedIn } from "identity";
import { useCouldEdit } from "identity";
import { useHasMounted } from "app/hooks/useHasMounted";
import { useModal } from "render/ui/Modal";
import { Agent } from "app-contracts/types";
import { createUserKey } from "database/keys";
import { DataType } from "create/types";
import { useUserData } from "database/hooks/useUserData";
import { buildDialogUrl } from "chat/dialog/dialogUrl";
import { deleteDbKey } from "app/hooks/deleteDbKey";
import { getPublicProviderLabel } from "ai/llm/providerDisplay";
import { asOptionalTrimmedString } from "core/optionalString";
import { sanitizeOptionalModelString } from "core/sanitizeModelString";
import {
  asNonEmptyStringArray,
  asTrimmedNonEmptyStringArray,
} from "core/stringArray";
import { asTrimmedString } from "core/trimmedString";

// 新增：对话 + 收藏
import { useAgentDialog } from "ai/agent/hooks/useAgentDialog";
import { updateAgent } from "ai/agent/agentSlice";
import { toast } from "app-contracts/toast";
import AgentPublishDialog, {
  type AgentPublishSettings,
} from "./AgentPublishDialog";
import AgentMemoryTab from "./AgentMemoryTab";
import AgentGrantPanel from "./AgentGrantPanel";
import type { AgentQuota } from "ai/agent/quotaSnapshot";
import { OAuthStatusBox } from "./OAuthStatusBox";
import AgentQuotaPanel from "./AgentQuotaPanel";
import { resolveAgentEditIdentity } from "ai/agent/hooks/useAgentFormValidation";

// UI Components & Icons
import Button from "render/web/ui/Button";
import {
  Tabs as AriaTabs,
  TabList as AriaTabList,
  Tab as AriaTab,
} from "render/web/ui/Tabs";
import PageLoading from "render/web/ui/PageLoading";
import Avatar from "render/web/ui/Avatar";
import { Dialog } from "render/web/ui/modal/Dialog";
import { ConfirmModal } from "render/web/ui/modal/ConfirmModal";
import AgentForm from "ai-web/agent/AgentForm";
import {
  MessageSquare as LuMessageSquare,
  Pencil as LuPencil,
  CalendarDays as LuCalendarDays,
  Cpu as LuCpu,
  Coins as LuCoins,
  Image as LuImage,
  User as LuUser,
  Terminal as LuTerminal,
  Laptop as LuLaptop,
  BookOpen as LuBookOpen,
  ShieldCheck as LuShieldCheck,
  Wrench as LuWrench,
  Activity as LuActivity,
  Mail as LuMail,
  Inbox as LuInbox,
  Trash2 as LuTrash2,
  Globe as LuGlobe,
  Lock as LuLock,
  Brain as LuBrain,
  Copy as LuCopy,
  Play as LuPlay,
  Pause as LuPause,
} from "lucide-react";
import { formatPriceAmount, formatModelCostPerMillion, resolveAgentTokenPriceBreakdown } from "ai/llm/getPricing";
import {
  buildAgentDialogHistory,
  buildAgentEmailBindingSummary,
  buildAgentThreadOverview,
  buildAgentThreadOverviewFromApi,
  formatAgentEmailReadinessLabel,
  formatCliProviderLabel,
  formatDateValue,
  formatRuntimeLocationLabel,
  resolveAgentCreatorSummary,
  toNonEmptyString,
  toTimestamp,
  automationTriggerHasSchedule,
  describeAutomationTrigger,
  type AgentDialogHistoryEntry,
  type AgentEmailBindingSummary,
  type ClientAgentThreadsResponse,
  type ClientAutomationTrigger,
  type AgentThreadOverviewEntry,
} from "./agentDisplayUtils";
import { resolveAgentBadgeMeta } from "./agentBadges";
import AutomationZohoReadGrantControl, {
  hasDeclaredZohoTools,
} from "./AutomationZohoReadGrantControl";
import { runtimePolicyAllowsHostedExec } from "ai/agent/createAgentSchema";
import { resolveDialogLaunchSpaceId } from "chat/dialog/dialogLaunchScope";
import { viewTransitionStyle } from "app/viewTransitions";
import { getAgentCardVTNames } from "app/viewTransitionCoordinator";
import { resolveAgentNavPreview } from "./agentNavigationPreview";
import AgentAvatar from "./AgentAvatar";

const AgentForkDialogLazy = lazy(() => import("./AgentForkDialog"));

// --- 辅助组件定义 ---

const PageStateIndicator = ({
  isLoading,
  error,
  t,
}: {
  isLoading: boolean;
  error: any;
  t: any;
}) => (
  <div {...stylex.props(styles.container, styles.stateIndicator)}>
    {isLoading ? (
      <PageLoading fullHeight={false} />
    ) : (
      <>
        <h2 {...stylex.props(styles.stateIndicatorH2)}>{t("loadError")}</h2>
        <p {...stylex.props(styles.stateIndicatorP)}>{error?.message}</p>
      </>
    )}
  </div>
);

// --- 主组件 ---

interface AgentPageProps {
  agentKey: string;
}

interface AgentPageDetail {
  icon: React.ReactNode;
  key: string;
  label: string;
  value: React.ReactNode;
  ariaLabel?: string;
}

type AgentPageActivityTab = "conversations" | "automations";

interface ClientAgentAutomation {
  automationId: string;
  automationKey: string;
  title: string;
  ownerAgentKey?: string;
  fallbackToDefault?: boolean;
  requiredToolNames?: string[];
  lastRunExecutorAgentKey?: string;
  lastRunUsedDefaultNolo?: boolean;
  lastRunFallbackApplied?: boolean;
  lastRunFallbackReason?: string;
  status: "active" | "paused" | "cancelled" | "completed";
  runStatus?: "idle" | "running" | "done" | "failed";
  summary?: {
    nextWakeAt?: number;
    lastRunAt?: number;
    runStatus: "idle" | "running" | "done" | "failed" | "never";
    lastErrorMessage?: string;
  };
  trigger: ClientAutomationTrigger;
  instruction?: string;
  spaceId?: string;
  createdAt?: string;
  updatedAt: string;
  lastRunAt?: number;
  lastRunError?: string;
}

interface ClientAgentAutomationsResponse {
  ok: boolean;
  data: {
    automations: ClientAgentAutomation[];
  };
}

const toStringList = (value: unknown): string[] =>
  asTrimmedNonEmptyStringArray(value);

const INTERNAL_IMAGE_TOOL_NAMES = new Set([
  "geminiFlashLiteImage",
  "geminiFlashImage",
  "geminiProImagePreview",
  "openAIGptImage",
  "openAIGptImageGenerate",
  "openAIGptImageEdit",
]);

const buildAbilityProof = (item: Agent | null | undefined) => {
  if (!item) {
    return {
      scenarios: [],
      examples: [],
      referenceLabels: [],
      toolLabels: [],
      imageModelLabels: [] as string[],
      publicReadiness: null as Record<string, any> | null,
      evalReadiness: null as Record<string, any> | null,
      hostedExecAllowed: false,
    };
  }

  const scenarios = toStringList((item as any).scenarios);
  const examples = [
    ...toStringList((item as any).examplePrompts),
    ...toStringList((item as any).sampleInputs),
  ];
  const referenceLabels = Array.isArray(item.references)
    ? asNonEmptyStringArray(
        item.references.map((reference) => reference.title || reference.dbKey),
      )
    : [];
  const toolLabels = asNonEmptyStringArray(item.tools).filter(
    (tool) => !INTERNAL_IMAGE_TOOL_NAMES.has(tool),
  );
  const imageModel = asOptionalTrimmedString((item as any).imageModel);
  const imageModelLabels = imageModel ? [imageModel] : [];
  const publicReadiness =
    (item as any).publicReadiness &&
    typeof (item as any).publicReadiness === "object"
      ? ((item as any).publicReadiness as Record<string, any>)
      : null;
  const evalReadiness =
    (item as any).evalReadiness &&
    typeof (item as any).evalReadiness === "object"
      ? ((item as any).evalReadiness as Record<string, any>)
      : (item as any).evalSummary &&
          typeof (item as any).evalSummary === "object"
        ? ((item as any).evalSummary as Record<string, any>)
        : (item as any).evalStatus &&
            typeof (item as any).evalStatus === "object"
          ? ((item as any).evalStatus as Record<string, any>)
          : null;

  return {
    scenarios,
    examples,
    referenceLabels,
    imageModelLabels,
    toolLabels,
    publicReadiness,
    evalReadiness,
    hostedExecAllowed: runtimePolicyAllowsHostedExec(
      (item as any).runtimeToolPolicy,
    ),
  };
};

// 只在有内容时渲染；空数据直接不占位，避免整栏“暂未配置”噪音。
const AbilityChipGroup = ({
  title,
  items,
  max = 8,
}: {
  title: string;
  items: string[];
  max?: number;
}) => {
  if (items.length === 0) return null;
  return (
    <div {...stylex.props(styles.chipGroup)} data-hook="chip-group">
      <span {...stylex.props(styles.chipGroupLabel)}>{title}</span>
      <div {...stylex.props(styles.chipRow)}>
        {items.slice(0, max).map((item, index) => (
          <span
            key={`${title}-${index}`}
            {...stylex.props(styles.chip)}
            title={item}
          >
            {item}
          </span>
        ))}
        {items.length > max ? (
          <span {...stylex.props(styles.chip, styles.chipMore)}>
            +{items.length - max}
          </span>
        ) : null}
      </div>
    </div>
  );
};

const formatWorkspaceLeaseSourceLabel = (source?: string) => {
  if (source === "web-hosted") return "托管临时工作区";
  if (source === "machine-connector") return "绑定机器执行";
  if (source) return source;
  return "暂无可审计执行工作区";
};

const buildRuntimeEvidenceRows = (entry?: AgentThreadOverviewEntry | null) => {
  const evidence = entry?.runtimeEvidence;
  if (!entry || !evidence) {
    return {
      summary: "暂无可审计执行工作区。",
      rows: [] as Array<{ label: string; value: string }>,
      hasExecShell: false,
    };
  }

  const lastToolNames = evidence.lastToolNames ?? [];
  const hasExecShell = lastToolNames.includes("execShell");
  const workspaceLabel = formatWorkspaceLeaseSourceLabel(
    evidence.workspaceLease?.source,
  );
  const rows = [
    { label: "状态", value: evidence.status || entry.status || "未知" },
    { label: "执行位置", value: workspaceLabel },
    {
      label: "工具",
      value:
        lastToolNames.length > 0
          ? lastToolNames.slice(0, 4).join(", ")
          : "暂无工具记录",
    },
    {
      label: "工具调用",
      value:
        typeof evidence.toolCallCount === "number"
          ? `${evidence.toolCallCount} 次`
          : "暂无次数记录",
    },
    {
      label: "证据类型",
      value: evidence.workspaceLease?.artifactKind || "暂无 workspace artifact",
    },
    {
      label: "策略快照",
      value: evidence.hasRuntimeToolPolicySnapshot ? "已记录" : "未记录",
    },
    {
      label: "最近运行",
      value: formatDateValue(entry.updatedAt, "yyyy-MM-dd HH:mm"),
    },
  ];

  return {
    summary: hasExecShell ? "使用了脚本/命令执行。" : "未记录脚本/命令执行。",
    rows,
    hasExecShell,
  };
};

const RuntimeEvidenceSummary = ({
  entry,
}: {
  entry?: AgentThreadOverviewEntry | null;
}) => {
  const evidenceView = buildRuntimeEvidenceRows(entry);
  return (
    <div {...stylex.props(styles.runtimeEvidence)}>
      <div {...stylex.props(styles.runtimeEvidenceTitle)}>
        <LuActivity size={14} aria-hidden="true" />
        <span>运行证据</span>
      </div>
      <p {...stylex.props(styles.runtimeEvidenceSummary)}>
        {evidenceView.summary} Alpha 执行证据，不代表完整生产沙箱。
      </p>
      {evidenceView.rows.length > 0 ? (
        <div {...stylex.props(styles.runtimeEvidenceGrid)}>
          {evidenceView.rows.map((row) => (
            <div key={row.label} {...stylex.props(styles.runtimeEvidenceRow)}>
              <span {...stylex.props(styles.runtimeEvidenceRowSpan)}>{row.label}</span>
              <strong {...stylex.props(styles.runtimeEvidenceRowStrong)}>{row.value}</strong>
            </div>
          ))}
        </div>
      ) : null}
      {entry?.dbKey ? (
        <Link
          to={buildDialogUrl(entry.dbKey, entry.spaceId)}
          {...stylex.props(styles.runtimeEvidenceLink)}
        >
          查看完整对话证据
        </Link>
      ) : null}
    </div>
  );
};

const formatAgentThreadListMeta = (dialog: AgentThreadOverviewEntry) => {
  const statusLabel = dialog.status ?? dialog.threadKind ?? "";
  const spaceSuffix = dialog.spaceName ? ` · ${dialog.spaceName}` : "";
  const timeSuffix = dialog.updatedAt
    ? ` · ${formatDateValue(dialog.updatedAt, "yyyy-MM-dd HH:mm")}`
    : "";
  return `${statusLabel}${spaceSuffix}${timeSuffix}`.trim();
};

const AgentActivityThreadSection = ({
  title,
  items,
  onDelete,
}: {
  title: string;
  items: AgentThreadOverviewEntry[];
  onDelete?: (e: React.MouseEvent, dialogKey: string) => void;
}) => {
  if (items.length === 0) return null;
  return (
    <div {...stylex.props(styles.section)}>
      <h3 {...stylex.props(styles.activitySectionTitle)}>{title}</h3>
      <div {...stylex.props(styles.threadList)}>
        {items.map((dialog) => (
          <Link
            key={dialog.dbKey}
            to={buildDialogUrl(dialog.dbKey, dialog.spaceId)}
            {...stylex.props(styles.threadItem)}
            data-hook="thread-item"
          >
            <span {...stylex.props(styles.threadTitle)} data-hook="thread-title">
              {dialog.title}
            </span>
            <span {...stylex.props(styles.threadMeta)}>
              {formatAgentThreadListMeta(dialog)}
            </span>
            {onDelete && (
              <button
                type="button"
                {...stylex.props(styles.historyDeleteBtn)}
                data-hook="history-delete-btn"
                onClick={(e) => onDelete(e, dialog.dbKey)}
                title="删除对话"
                aria-label="删除对话"
              >
                <LuTrash2 size={14} aria-hidden="true" />
              </button>
            )}
          </Link>
        ))}
      </div>
    </div>
  );
};

const AgentEmailBindingSection = ({
  agentKey,
  summary,
}: {
  agentKey: string;
  summary: AgentEmailBindingSummary;
}) => {
  const hasBinding = summary.identities.length > 0;

  if (!hasBinding) {
    return null;
  }

  return (
    <section {...stylex.props(styles.section, styles.sectionEmailBinding)}>
      <div {...stylex.props(styles.emailBinding)}>
        <div {...stylex.props(styles.emailBindingHeading)}>
          <LuMail size={15} aria-hidden="true" />
          <span>邮箱绑定</span>
          <Link
            to={`/${agentKey}/inbox`}
            {...stylex.props(styles.emailBindingInboxLink)}
          >
            <LuInbox size={14} aria-hidden="true" />
            <span>查看收件箱</span>
          </Link>
        </div>
        <>
          <p {...stylex.props(styles.emailBindingIntro)}>
            受控域名邮箱，用于以该 Agent 身份收发邮件与接收验证信。
            {getPublicProviderLabel(summary.provider)
              ? ` · ${getPublicProviderLabel(summary.provider)}`
              : ""}
          </p>
          <ul {...stylex.props(styles.emailBindingList)}>
            {summary.identities.map((identity) => {
              const readiness = formatAgentEmailReadinessLabel(
                identity.readinessStatus,
              );
              const metaParts = [
                identity.isPrimary ? "主邮箱" : null,
                identity.purpose || null,
                readiness || null,
              ].filter(Boolean);
              return (
                <li
                  key={identity.emailAddress}
                  {...stylex.props(styles.emailBindingItem)}
                >
                  <span {...stylex.props(styles.emailBindingAddress)}>
                    {identity.emailAddress}
                  </span>
                  {metaParts.length > 0 ? (
                    <span {...stylex.props(styles.emailBindingMeta)}>
                      {metaParts.join(" · ")}
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </>
      </div>
    </section>
  );
};

const AgentPage = ({ agentKey }: AgentPageProps) => {
  const { t } = useTranslation("ai");
  const dispatch = useAppDispatch();
  const location = useLocation();

  const [deleteDialogKey, setDeleteDialogKey] = useState<string | null>(null);
  const [isDeletingDialog, setIsDeletingDialog] = useState(false);

  const [activityRefreshCounter, setActivityRefreshCounter] = useState(0);
  const [deletedDialogKeys, setDeletedDialogKeys] = useState<Set<string>>(
    new Set(),
  );
  const [isManageModalOpen, setIsManageModalOpen] = useState(false);
  const [manageModalPage, setManageModalPage] = useState(0);
  const manageModalPageSize = 20;

  const handleRequestDeleteDialog = (
    e: React.MouseEvent,
    dialogKey: string,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setIsManageModalOpen(false);
    setDeleteDialogKey(dialogKey);
  };

  const handleConfirmDeleteDialog = async () => {
    if (!deleteDialogKey) return;
    setIsDeletingDialog(true);
    try {
      await dispatch(deleteDbKey(deleteDialogKey));
      setDeletedDialogKeys((prev) => new Set([...prev, deleteDialogKey]));
      setActivityRefreshCounter((c) => c + 1);
      setManageModalPage(0);
    } catch (err) {
      console.error("Failed to delete dialog:", err);
    } finally {
      setIsDeletingDialog(false);
      setDeleteDialogKey(null);
    }
  };

  const { spaceId: routeSpaceId } = useParams() as Record<
    string,
    string | undefined
  >;
  const server = useCurrentServer();
  const currentToken = useToken();
  const currentUserId = useUserId() ?? "";
  const memberSpaces = useAllMemberSpaces();

  // 优先使用 store 内实体，保证 patch 后页面即时响应
  const storePrimaryItem = useAppSelector(
    (state) => selectById(state, agentKey) as Agent | undefined,
  );

  // Card → page handoff: plaza summary lists often skip Redux seeding.
  // Use location.state preview so the first paint already has avatar/title
  // with matching view-transition names (zoom morph instead of skeleton).
  const navPreview = useMemo(
    () => resolveAgentNavPreview(location.state, agentKey),
    [agentKey, location.state],
  );

  const res = useFetchData<Agent>(storePrimaryItem ? null : agentKey);

  const item =
    storePrimaryItem ||
    res.data ||
    navPreview;
  const badgeMeta = resolveAgentBadgeMeta(item);
  const priceHint = badgeMeta.priceHint;
  const isCliAgent = badgeMeta.isCliAgent;
  const shouldShowTokenCost = badgeMeta.shouldShowTokenCost;
  const isPageLocalCustomRuntime = badgeMeta.isPageLocalCustomRuntime;
  const creatorProfileKey = item?.userId
    ? createUserKey.profile(item?.userId)
    : null;
  const { data: creatorProfile } = useFetchData<any>(creatorProfileKey);
  const error = !item && res.error ? res.error : null;
  const currentKey = agentKey;
  const pageTitle = item?.name?.trim()
    ? `${item.name.trim()} | Nolo.Chat`
    : "Nolo.Chat";
  const agentAuthorityServer =
    item?.authorityServer || item?.originServer || server;

  const {
    visible: isEditVisible,
    open: openEdit,
    close: closeEdit,
  } = useModal();

  const [isMemoryModalOpen, setIsMemoryModalOpen] = useState(false);

  const [isPublishModalOpen, setIsPublishModalOpen] = useState(false);
  const [isUpdatingPublishStatus, setIsUpdatingPublishStatus] = useState(false);
  const handleSavePublishSettings = async (settings: AgentPublishSettings) => {
    if (!item || isUpdatingPublishStatus) return;
    setIsUpdatingPublishStatus(true);
    try {
      const effectiveUserId = currentUserId || "local";
      // 复用与 AgentForm 一致的 id 解析逻辑，避免在这里手写 `agent-` 前缀剥离，
      // 否则与 agentSlice.updateAgent 内部的 normalize 规则必须永远保持同步。
      const { agentId: resolvedAgentId } = resolveAgentEditIdentity({
        id: item.id,
      });
      if (!resolvedAgentId) {
        throw new Error("Cannot resolve agent ID");
      }

      await dispatch(
        updateAgent({
          userId: effectiveUserId,
          agentId: resolvedAgentId,
          formData: settings,
          previousAgent: item as any,
        }),
      ).unwrap();

      toast.success("发布配置保存并更新成功");
      setIsPublishModalOpen(false);

      fetch(`${server}/api/version/save`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${currentToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          type: "agent",
          entityId: resolvedAgentId,
          snapshot: {
            ...item,
            ...settings,
          },
        }),
      }).catch((err) => {
        // store 已完成私有/公共副本更新；version/save 是补充的快照存档，
        // 失败不应回滚主流程，但需要留痕以便排查丢失的快照。
        console.error("Failed to archive agent snapshot to version/save:", err);
      });
    } catch (err) {
      console.error("Failed to save publish settings:", err);
      toast.error("更新发布配置失败，请稍后重试");
    } finally {
      setIsUpdatingPublishStatus(false);
    }
  };

  // Keep VT names for the whole mount so browser Back can reverse-morph.
  const vtNames = getAgentCardVTNames(currentKey);
  const headerSurfaceVt = viewTransitionStyle(vtNames.surface);
  const headerIconVt = viewTransitionStyle(vtNames.icon);
  const headerTitleVt = viewTransitionStyle(vtNames.title);

  useEffect(() => {
    if (typeof document === "undefined") return;
    document.title = pageTitle;
  }, [pageTitle]);

  // ---------- 对话逻辑（使用 useAgentDialog） ----------
  const dialogSpaceId = resolveDialogLaunchSpaceId({
    routeSpaceId,
  });
  const { isStarting: isDialogLoading, startDialog } = useAgentDialog(
    currentKey,
    {
      spaceId: dialogSpaceId,
      preferredServerOrigin: agentAuthorityServer,
    },
  );
  const historyAgentKeys = useMemo(
    () => new Set(asNonEmptyStringArray([agentKey, currentKey])),
    [agentKey, currentKey],
  );
  const { data: ownedAgentsForAutomation } = useUserData(DataType.AGENT, currentUserId || "", 100);
  const { data: dialogHistoryRecords, loading: isHistoryLoading } = useUserData(
    DataType.DIALOG,
    currentUserId,
    1000,
    { partialDataStrategy: "hydrated-cache" },
  );
  const [agentThreadIndexData, setAgentThreadIndexData] =
    useState<ClientAgentThreadsResponse | null>(null);
  const [agentAutomationData, setAgentAutomationData] =
    useState<ClientAgentAutomationsResponse | null>(null);
  const [activeActivityTab, setActiveActivityTab] =
    useState<AgentPageActivityTab>("conversations");

  useEffect(() => {
    if (!currentToken || !currentKey || !server) {
      setAgentThreadIndexData(null);
      setAgentAutomationData(null);
      return;
    }
    let cancelled = false;

    const loadAgentActivity = async () => {
      try {
        const serverOrigin = String(server).replace(/\/+$/, "");
        const headers = { Authorization: `Bearer ${currentToken}` };
        const [threadsResponse, automationsResponse] = await Promise.all([
          fetch(
            `${serverOrigin}/api/agent/threads?agentKey=${encodeURIComponent(currentKey)}`,
            {
              headers,
            },
          ),
          fetch(
            `${serverOrigin}/api/agent/automations?agentKey=${encodeURIComponent(currentKey)}`,
            { headers },
          ),
        ]);
        const threadPayload = (await threadsResponse
          .json()
          .catch(() => null)) as ClientAgentThreadsResponse | null;
        const automationPayload = (await automationsResponse
          .json()
          .catch(() => null)) as ClientAgentAutomationsResponse | null;
        if (!cancelled) {
          setAgentThreadIndexData(
            threadsResponse.ok && threadPayload?.ok ? threadPayload : null,
          );
          setAgentAutomationData(
            automationsResponse.ok && automationPayload?.ok
              ? automationPayload
              : null,
          );
        }
      } catch {
        if (!cancelled) {
          setAgentThreadIndexData(null);
          setAgentAutomationData(null);
        }
      }
    };
    void loadAgentActivity();
    return () => {
      cancelled = true;
    };
  }, [currentKey, currentToken, server, activityRefreshCounter]);

  const [automationMutationPendingKey, setAutomationMutationPendingKey] =
    useState<string | null>(null);

  /**
   * PATCH (edit/pause/resume) or DELETE one automation, then refresh the
   * list. Keeps the server-side ownership/validation rules authoritative —
   * the UI only decides *which* fields to send.
   */
  const mutateAutomation = useCallback(
    async (
      automationKey: string,
      init:
        | { method: "PATCH"; body: Record<string, unknown> }
        | { method: "DELETE" },
    ): Promise<boolean> => {
      if (!currentToken || !server) return false;
      const serverOrigin = String(server).replace(/\/+$/, "");
      const headers: Record<string, string> = {
        Authorization: `Bearer ${currentToken}`,
      };
      let url = `${serverOrigin}/api/agent/automations`;
      let requestInit: RequestInit;
      if (init.method === "DELETE") {
        url += `?automationKey=${encodeURIComponent(automationKey)}`;
        requestInit = { method: "DELETE", headers };
      } else {
        headers["Content-Type"] = "application/json";
        requestInit = {
          method: "PATCH",
          headers,
          body: JSON.stringify({ ...init.body, automationKey }),
        };
      }
      setAutomationMutationPendingKey(automationKey);
      try {
        const res = await fetch(url, requestInit);
        const payload = (await res.json().catch(() => null)) as
          | { ok?: boolean; error?: { message?: string } }
          | null;
        if (!res.ok || payload?.ok === false) {
          toast.error(
            payload?.error?.message ||
              t("agentAutomationMutationFailed", "操作失败"),
          );
          return false;
        }
        setActivityRefreshCounter((n) => n + 1);
        return true;
      } catch {
        toast.error(t("agentAutomationMutationFailed", "操作失败"));
        return false;
      } finally {
        setAutomationMutationPendingKey(null);
      }
    },
    [currentToken, server, t],
  );

  const [pendingAutomationDeleteKey, setPendingAutomationDeleteKey] =
    useState<string | null>(null);

  const historySpaceNameById = useMemo(
    () =>
      new Map(
        memberSpaces.map(
          (space) => [space.spaceId, space.spaceName || space.spaceId] as const,
        ),
      ),
    [memberSpaces],
  );
  const dialogHistory = useMemo(
    () =>
      buildAgentDialogHistory({
        historyAgentKeys,
        historySpaceNameById,
        limit: 8,
        records: dialogHistoryRecords,
        untitledDialogLabel: t("untitledDialog", "未命名对话"),
      }),
    [dialogHistoryRecords, historyAgentKeys, historySpaceNameById, t],
  );
  const threadOverview = useMemo(() => {
    const projectedOverview = buildAgentThreadOverview({
      historyAgentKeys,
      historySpaceNameById,
      limitPerSection: 4,
      records: dialogHistoryRecords,
      untitledDialogLabel: t("untitledDialog", "未命名对话"),
    });
    if (!agentThreadIndexData?.data?.threads) return projectedOverview;
    const indexedOverview = buildAgentThreadOverviewFromApi({
      threads: agentThreadIndexData.data.threads,
      untitledDialogLabel: t("untitledDialog", "未命名对话"),
    });
    return {
      ...projectedOverview,
      running: indexedOverview.running,
      future: indexedOverview.future,
      recent:
        indexedOverview.recent.length > 0
          ? indexedOverview.recent
          : projectedOverview.recent,
    };
  }, [
    agentThreadIndexData,
    dialogHistoryRecords,
    historyAgentKeys,
    historySpaceNameById,
    t,
  ]);

  const fullDialogHistory = useMemo(
    () =>
      buildAgentDialogHistory({
        historyAgentKeys,
        historySpaceNameById,
        limit: 1000,
        records: dialogHistoryRecords,
        untitledDialogLabel: t("untitledDialog", "未命名对话"),
      }),
    [dialogHistoryRecords, historyAgentKeys, historySpaceNameById, t],
  );

  const fullActivityHistory = useMemo<AgentDialogHistoryEntry[]>(() => {
    const seen = new Set<string>();
    const merged: AgentDialogHistoryEntry[] = [];
    for (const entry of threadOverview.recent) {
      if (!seen.has(entry.dbKey)) {
        seen.add(entry.dbKey);
        merged.push(entry);
      }
    }
    for (const entry of fullDialogHistory) {
      if (!seen.has(entry.dbKey)) {
        seen.add(entry.dbKey);
        merged.push(entry);
      }
    }
    return merged
      .filter((dialog) => !deletedDialogKeys.has(dialog.dbKey))
      .sort(
        (left, right) =>
          toTimestamp(right.updatedAt) - toTimestamp(left.updatedAt),
      );
  }, [threadOverview.recent, fullDialogHistory, deletedDialogKeys]);

  const manageTotalPages = Math.ceil(
    fullActivityHistory.length / manageModalPageSize,
  );

  // Clamp manage modal page when list shrinks (e.g. after deletion)
  useEffect(() => {
    if (!isManageModalOpen) return;
    setManageModalPage((current) => {
      if (manageTotalPages === 0) return 0;
      if (current >= manageTotalPages) return manageTotalPages - 1;
      return current;
    });
  }, [isManageModalOpen, manageTotalPages]);

  const activityHistory = useMemo(
    () => fullActivityHistory.slice(0, 8),
    [fullActivityHistory],
  );

  const runningThreads = useMemo(
    () => threadOverview.running.filter((t) => !deletedDialogKeys.has(t.dbKey)),
    [threadOverview.running, deletedDialogKeys],
  );

  const futureThreads = useMemo(
    () => threadOverview.future.filter((t) => !deletedDialogKeys.has(t.dbKey)),
    [threadOverview.future, deletedDialogKeys],
  );

  const automations = agentAutomationData?.data?.automations ?? [];
  const runtimeEvidenceEntry = useMemo(
    () =>
      [...threadOverview.recent, ...threadOverview.running]
        .filter(
          (entry) =>
            entry.runtimeEvidence && !deletedDialogKeys.has(entry.dbKey),
        )
        .sort((left, right) => {
          const leftTime =
            typeof left.updatedAt === "number"
              ? left.updatedAt
              : Date.parse(String(left.updatedAt));
          const rightTime =
            typeof right.updatedAt === "number"
              ? right.updatedAt
              : Date.parse(String(right.updatedAt));
          return (
            (Number.isFinite(rightTime) ? rightTime : 0) -
            (Number.isFinite(leftTime) ? leftTime : 0)
          );
        })[0] ?? null,
    [threadOverview.recent, threadOverview.running, deletedDialogKeys],
  );
  const conversationsTabCount =
    activityHistory.length + runningThreads.length + futureThreads.length;
  const activityTabs = useMemo(
    () => [
      {
        id: "conversations" as const,
        label: (
          <span {...stylex.props(styles.tabLabelWrap)}>
            <span>{t("agentActivityConversations", "对话")}</span>
            <span
              {...stylex.props(styles.activityTabCount)}
              data-hook="activity-tab-count"
            >
              {conversationsTabCount}
            </span>
          </span>
        ),
      },
      {
        id: "automations" as const,
        label: (
          <span {...stylex.props(styles.tabLabelWrap)}>
            <span>{t("agentAutomations", "自动化")}</span>
            <span
              {...stylex.props(styles.activityTabCount)}
              data-hook="activity-tab-count"
            >
              {automations.length}
            </span>
          </span>
        ),
      },
    ],
    [automations.length, conversationsTabCount, t],
  );

  const canEdit = useCouldEdit(currentKey);
  const hasMounted = useHasMounted();
  // 复制到我的：仅当作者允许复制、当前已登录、且不是作者本人时可用。
  // 沿用 hasMounted 避免 SSR 水合不一致（参考 AgentBlock 的写法）。
  // 与 canEdit 互斥：作者本人在此处 useCouldEdit 为真，且 userId 相同会被排除，
  // 所以 footer 里把 fork 按钮放在 canEdit 分组之外单独渲染。
  const isLoggedIn = useIsLoggedIn();
  const canFork =
    hasMounted &&
    item?.allowFork === true &&
    isLoggedIn &&
    !!currentUserId &&
    item.userId !== currentUserId;
  const [forkVisible, setForkVisible] = useState(false);
  const openFork = useCallback(() => setForkVisible(true), []);
  const closeFork = useCallback(() => setForkVisible(false), []);
  const abilityProof = useMemo(() => buildAbilityProof(item), [item]);
  const emailBinding = useMemo(
    () =>
      buildAgentEmailBindingSummary(
        item as Agent & { meta?: Record<string, unknown> },
      ),
    [item],
  );

  const details = useMemo<AgentPageDetail[]>(() => {
    if (!item) return [];

    const cleanedModel = sanitizeOptionalModelString(item.model);
    const modelValue = cleanedModel || t("notSpecified");
    const imageModelValue = sanitizeOptionalModelString((item as any).imageModel);
    const hasSeparateImageModel =
      imageModelValue && imageModelValue !== modelValue;
    const hasVision = !!item.hasVision;
    const visionLabel = hasVision ? t("supported") : t("notSupported");

    const valueNode = (
      <span {...stylex.props(styles.modelValueContainer)}>
        <span {...stylex.props(styles.modelName)}>{modelValue}</span>
        <span
          {...stylex.props(
            styles.visionBadge,
            hasVision ? styles.visionBadgeActive : styles.visionBadgeInactive
          )}
          title={`${t("vision")}: ${visionLabel}`}
          aria-label={`${t("vision")}: ${visionLabel}`}
        >
          <LuImage size={11} aria-hidden="true" />
          <span>{t("vision")}</span>
        </span>
      </span>
    );

    const rows: AgentPageDetail[] = [
      {
        icon: <LuCpu size={14} aria-hidden="true" />,
        key: "model",
        label: hasSeparateImageModel ? "对话编排模型" : t("model"),
        value: valueNode,
      },
    ];

    if (hasSeparateImageModel) {
      rows.push({
        icon: <LuImage size={14} aria-hidden="true" />,
        key: "imageModel",
        label: "图片生成模型",
        value: imageModelValue,
      });
    }

    if (item.apiSource === "cli") {
      rows.splice(1, 0, {
        icon: <LuTerminal size={14} aria-hidden="true" />,
        key: "cliProvider",
        label: "CLI",
        value: formatCliProviderLabel(item.cliProvider),
      });
      rows.splice(2, 0, {
        icon: <LuLaptop size={14} aria-hidden="true" />,
        key: "runtimeLocation",
        label: "运行位置",
        value: formatRuntimeLocationLabel(
          item.runtimeBinding?.machineId ?? undefined,
        ),
      });
    } else if (
      // Page-local custom: only 127.0.0.1 (not localhost). Do not switch to
      // isLocalCustomProviderUrl — keeps customProviderUrl includes behavior.
      item.apiSource === "custom" &&
      isPageLocalCustomRuntime &&
      toNonEmptyString(item.customProviderUrl)?.includes("127.0.0.1")
    ) {
      rows.splice(1, 0, {
        icon: <LuLaptop size={14} aria-hidden="true" />,
        key: "runtimeLocation",
        label: "运行位置",
        value: formatRuntimeLocationLabel(
          item.runtimeBinding?.machineId ?? undefined,
          "当前设备本地直连",
        ),
      });
    }

    // 展示口径与计费一致：平台自营只认目录价；创作者 agent 取 max(创作者价, 目录价)。
    const tokenBreakdown = resolveAgentTokenPriceBreakdown(
      item,
      item?.apiSource === "platform"
    );
    if (priceHint && !isCliAgent) {
      if (priceHint.type === "per_image") {
        const priceLabel = priceHint.labelKey
          ? t(priceHint.labelKey, "默认档参考价")
          : t("price", "价格");
        const priceValue = `${formatPriceAmount(priceHint.amount)} / ${t("perImage")}${
          priceHint.profileLabel ? ` (${priceHint.profileLabel})` : ""
        }`;
        rows.push({
          icon: <LuImage size={14} aria-hidden="true" />,
          key: "price",
          label: priceLabel,
          value: priceValue,
          ariaLabel: `${t("price", "价格")} (${priceLabel}): ${priceValue}`,
        });
      } else if (shouldShowTokenCost && tokenBreakdown) {
        // 0 价模型的旧文案是「免费」，不要拼成 `1M / 免费`。
        const perMillion = (v: number) =>
          v === 0 ? formatModelCostPerMillion(0) : `1M / ${formatModelCostPerMillion(v)}`;
        rows.push({
          icon: <LuCoins size={14} aria-hidden="true" />,
          key: "price.input",
          label: t("inputNoCacheCostLabel", "输入（无缓存）"),
          value: perMillion(tokenBreakdown.inputPrice),
          ariaLabel: `${t("inputNoCacheCostLabel", "输入（无缓存）")}: ${perMillion(tokenBreakdown.inputPrice)}`,
        });
        // 缓存行只在模型真的有缓存价时出现：字段缺席 = 该模型不支持缓存，
        // 不是「缓存免费」——把缺席显示成 0 是本仓库踩过的坑。
        if (tokenBreakdown.cacheReadPrice !== undefined) {
          const cacheRead = tokenBreakdown.cacheReadPrice;
          const cacheWrite = tokenBreakdown.cacheWritePrice;
          const savings =
            tokenBreakdown.inputPrice > 0 && cacheRead < tokenBreakdown.inputPrice
              ? Math.round((1 - cacheRead / tokenBreakdown.inputPrice) * 100)
              : null;
          const cacheValue = `${perMillion(cacheRead)}${
            cacheWrite !== undefined
              ? ` (${t("cacheWriteInlineLabel", "写入 {{value}}", {
                  value: formatModelCostPerMillion(cacheWrite),
                })})`
              : ""
          }${
            savings !== null
              ? ` · ${t("cacheHitSavingsNote", "命中缓存约省 {{percent}}%", {
                  percent: savings,
                })}`
              : ""
          }`;
          rows.push({
            icon: <LuCoins size={14} aria-hidden="true" />,
            key: "price.cache",
            label: t("inputCacheHitCostLabel", "输入（缓存命中）"),
            value: cacheValue,
            ariaLabel: `${t("inputCacheHitCostLabel", "输入（缓存命中）")}: ${cacheValue}`,
          });
        }
        rows.push({
          icon: <LuCoins size={14} aria-hidden="true" />,
          key: "price.output",
          label: t("outputCostPerMillionTokens", "输出："),
          value: perMillion(tokenBreakdown.outputPrice),
          ariaLabel: `${t("outputCostPerMillionTokens", "输出：")} ${perMillion(tokenBreakdown.outputPrice)}`,
        });
      }
    }

    return rows;
  }, [
    isCliAgent,
    isPageLocalCustomRuntime,
    item,
    priceHint,
    shouldShowTokenCost,
    t,
  ]);

  if (error && !item) {
    return (
      <div {...stylex.props(styles.page)}>
        <PageStateIndicator isLoading={false} error={error} t={t} />
      </div>
    );
  }

  // Direct-link / slow fetch: paint a named header shell so VT has a target
  // and users never see only a full-page spinner.
  if (!item) {
    return (
      <div {...stylex.props(styles.page)}>
        <div {...stylex.props(styles.container)}>
          <header {...stylex.props(styles.header)} style={headerSurfaceVt}>
            <div {...stylex.props(styles.avatar)} style={headerIconVt}>
              <AgentAvatar
                agent={{ name: t("unnamed"), model: undefined, provider: "" }}
                size={48}
                avatarSize="xlarge"
                className="agent-page__avatar-image"
              />
            </div>
            <div {...stylex.props(styles.info)}>
              <h1 {...stylex.props(styles.name)} style={headerTitleVt}>
                {t("loading", "加载中…")}
              </h1>
            </div>
          </header>
          <div {...stylex.props(styles.bodyPlaceholder)} aria-busy="true">
            <PageLoading fullHeight={false} />
          </div>
        </div>
      </div>
    );
  }

  const creator = resolveAgentCreatorSummary({
    creatorProfile,
    item: item as any,
    server,
    unknownUserLabel: t("unknownUser"),
  });
  const creatorDisplay = (
    <Link to={`/profile/${item.userId}`} {...stylex.props(styles.creatorLink)}>
      <Avatar
        name={creator.name}
        type="user"
        shape="full"
        size="small"
        src={creator.avatarUrl ?? undefined}
        className="agent-page__creator-avatar"
      />
      <span {...stylex.props(styles.creatorName)}>{creator.name}</span>
    </Link>
  );

  return (
    <>
      <div {...stylex.props(styles.page)}>
        <div {...stylex.props(styles.container)}>
          {/* Hero Header */}
          <header
            {...stylex.props(styles.header)}
            data-hook="header"
            style={headerSurfaceVt}
          >
            <div {...stylex.props(styles.headerTop)}>
              <div
                {...stylex.props(styles.avatar)}
                data-hook="header-avatar"
                style={headerIconVt}
              >
                <AgentAvatar
                  agent={item}
                  size={64}
                  avatarSize="xlarge"
                  className="agent-page__avatar-image"
                />
              </div>

              <div {...stylex.props(styles.info)}>
                <h1 {...stylex.props(styles.name)} style={headerTitleVt}>
                  {item.name || t("unnamed")}
                  <span {...stylex.props(styles.headerBadges)}>
                    {item.isPublic ? (
                      <span
                        {...stylex.props(styles.headerBadge, styles.headerBadgePublic)}
                        title="公开到市场"
                      >
                        <LuGlobe size={11} /> 公开
                      </span>
                    ) : (
                      <span
                        {...stylex.props(styles.headerBadge, styles.headerBadgePrivate)}
                        title="仅自己可见 (私有)"
                      >
                        <LuLock size={11} /> 私有
                      </span>
                    )}
                    {item.apiSource === "cli" ? (
                      <span
                        {...stylex.props(styles.headerBadge, styles.headerBadgeCli)}
                        title="本机 CLI"
                      >
                        <LuTerminal size={11} /> 本机 CLI
                      </span>
                    ) : item.apiSource === "custom" ? (
                      <span
                        {...stylex.props(styles.headerBadge, styles.headerBadgeCustom)}
                        title="自定义 API Key"
                      >
                        <LuWrench size={11} /> 自整 Key
                      </span>
                    ) : (
                      <span
                        {...stylex.props(styles.headerBadge, styles.headerBadgePlatform)}
                        title="平台内置 API"
                      >
                        <LuCpu size={11} /> 平台 API
                      </span>
                    )}
                  </span>
                </h1>

                {item.introduction && item.introduction !== t("noIntroduction") && item.introduction !== "暂无简介。" ? (
                  <p {...stylex.props(styles.description)}>
                    {item.introduction}
                  </p>
                ) : abilityProof.scenarios.length > 0 ? (
                  <div {...stylex.props(styles.heroScenarios)}>
                    {abilityProof.scenarios.slice(0, 4).map((scenario, i) => (
                      <span key={`hero-scenario-${i}`} {...stylex.props(styles.heroChip)}>
                        {scenario}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p {...stylex.props(styles.description, styles.descriptionFallback)}>
                    {t(
                      "agentDefaultFallback",
                      "智能 AI 助手，随时点击下方的「开始聊天」探索它的完整能力。",
                    )}
                  </p>
                )}

                <div {...stylex.props(styles.meta)}>
                  <div {...stylex.props(styles.metaItem)}>
                    <LuUser size={14} aria-hidden="true" />
                    <span {...stylex.props(styles.metaValue, styles.metaValueCreator)}>
                      {creatorDisplay}
                    </span>
                  </div>

                  <div {...stylex.props(styles.metaItem)}>
                    <LuCalendarDays size={14} aria-hidden="true" />
                    <span {...stylex.props(styles.metaLabel)}>
                      {t("createdAt")}
                    </span>
                    <span {...stylex.props(styles.metaValue)}>
                      {formatDateValue(item.createdAt, "yyyy-MM-dd")}
                    </span>
                  </div>

                  {details.map((d) => (
                    <div
                      key={d.key}
                      {...stylex.props(styles.metaItem)}
                      {...(d.ariaLabel ? { "aria-label": d.ariaLabel } : {})}
                    >
                      {d.icon}
                      <span {...stylex.props(styles.metaLabel)}>{d.label}:</span>
                      <span {...stylex.props(styles.metaValue)}>{d.value}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div {...stylex.props(styles.headerActionsTop)}>

              </div>
            </div>

            {/* Hero CTA & Actions Bar */}
            <div {...stylex.props(styles.heroCtaRow)}>
              <Button
                icon={<LuMessageSquare size={18} />}
                onClick={() => startDialog()}
                disabled={isDialogLoading}
                loading={isDialogLoading}
                size="large"
                className="agent-page__primary-action"
              >
                {isDialogLoading ? t("starting") : t("startChat")}
              </Button>

              {(canEdit || canFork) && (
                <div {...stylex.props(styles.adminActions)}>
                  {canEdit && (
                    <>
                      <Button
                        icon={<LuShieldCheck size={14} aria-hidden="true" />}
                        onClick={() => setIsPublishModalOpen(true)}
                        variant="ghost"
                        className="agent-page__admin-btn"
                        title={t("publishAndValidate", "发布与合规校验")}
                      >
                        {t("publish", "发布")}
                      </Button>
                      <Button
                        icon={<LuPencil size={14} aria-hidden="true" />}
                        onClick={openEdit}
                        variant="ghost"
                        className="agent-page__admin-btn"
                        title={t("edit")}
                      >
                        {t("edit")}
                      </Button>
                      <Button
                        icon={<LuBrain size={14} aria-hidden="true" />}
                        onClick={() => setIsMemoryModalOpen(true)}
                        variant="ghost"
                        className="agent-page__admin-btn"
                        title={t("agentMemory.title", "记忆管理")}
                      >
                        {t("agentMemory.manage", "记忆")}
                      </Button>
                    </>
                  )}
                  {canFork && (
                    <Button
                      icon={<LuCopy size={14} aria-hidden="true" />}
                      onClick={openFork}
                      variant="ghost"
                      className="agent-page__admin-btn"
                      title={t("fork.action", "复制到我的")}
                    >
                      {t("fork.action", "复制")}
                    </Button>
                  )}
                </div>
              )}
            </div>
          </header>

          {/* Content */}
          <main {...stylex.props(styles.content)}>
            <div {...stylex.props(styles.layout)}>
              {/* Left Column: Chat Activity & Prompts */}
              <div {...stylex.props(styles.main)}>
                {item.introduction &&
                  item.introduction !== t("noIntroduction") &&
                  item.introduction !== "暂无简介。" &&
                  abilityProof.scenarios.length > 0 && (
                    <section {...stylex.props(styles.section, styles.sectionDescription)}>
                      <div {...stylex.props(styles.chipRow, styles.scenarioRow)}>
                        {abilityProof.scenarios.slice(0, 6).map((scenario, i) => (
                          <span
                            key={`scenario-${i}`}
                            {...stylex.props(styles.chip)}
                            title={scenario}
                          >
                            {scenario}
                          </span>
                        ))}
                      </div>
                    </section>
                  )}

                {/* Example prompts: 一键带着问题开聊，帮新用户迈出第一步 */}
                {abilityProof.examples.length > 0 ? (
                  <section {...stylex.props(styles.section, styles.sectionPrompts)}>
                    <h3 {...stylex.props(styles.promptsTitle)}>
                      {t("tryAsking", "试试这样问")}
                    </h3>
                    <div {...stylex.props(styles.promptGrid)}>
                      {abilityProof.examples.slice(0, 4).map((prompt, i) => (
                        <button
                          key={`prompt-${i}`}
                          type="button"
                          {...stylex.props(styles.promptCard, isDialogLoading && styles.promptCardDisabled)}
                          data-hook="prompt-card"
                          onClick={() => startDialog(prompt)}
                          disabled={isDialogLoading}
                          title={prompt}
                        >
                          <span {...stylex.props(styles.promptText)}>
                            {prompt}
                          </span>
                          <LuMessageSquare
                            size={14}
                            aria-hidden="true"
                            {...stylex.props(styles.promptIcon)}
                            data-hook="prompt-icon"
                          />
                        </button>
                      ))}
                    </div>
                  </section>
                ) : null}

                {/* Activity — standalone section */}
                <section {...stylex.props(styles.section, styles.sectionActivity)}>
                  <AriaTabs
                    selectedKey={activeActivityTab}
                    onSelectionChange={(key) =>
                      setActiveActivityTab(key as AgentPageActivityTab)
                    }
                    {...stylex.props(styles.activityTabsNav)}
                    data-hook="activity-tabs-nav"
                  >
                    <AriaTabList aria-label="智能体活动记录">
                      {activityTabs.map((tab) => (
                        <AriaTab key={tab.id} id={tab.id}>
                          {tab.label}
                        </AriaTab>
                      ))}
                    </AriaTabList>
                  </AriaTabs>

                  <div {...stylex.props(styles.activityPanel)}>
                    {activeActivityTab === "conversations" ? (
                      !currentUserId ? (
                        <p {...stylex.props(styles.historyEmpty)}>
                          {t(
                            "chatHistoryLoginRequired",
                            "登录后查看你和这个 Agent 的聊天记录",
                          )}
                        </p>
                      ) : isHistoryLoading ? (
                        <p {...stylex.props(styles.historyEmpty)}>
                          {t("loading", "加载中...")}
                        </p>
                      ) : conversationsTabCount === 0 ? (
                        <div {...stylex.props(styles.emptyState)}>
                          <LuMessageSquare size={20} aria-hidden="true" />
                          <p {...stylex.props(styles.emptyStateP)}>
                            {t(
                              "chatHistoryEmpty",
                              "你还没有和这个 Agent 的聊天记录",
                            )}
                          </p>
                          <span {...stylex.props(styles.emptyStateSpan)}>
                            {t(
                              "chatHistoryEmptyHint",
                              "点上方「开始聊天」，记录会出现在这里",
                            )}
                          </span>
                        </div>
                      ) : (
                        <div {...stylex.props(styles.activitySections)}>
                          <AgentActivityThreadSection
                            title={t("agentThreadsRunning", "正在运行")}
                            items={runningThreads}
                            onDelete={handleRequestDeleteDialog}
                          />
                          <AgentActivityThreadSection
                            title={t("agentThreadsFuture", "将来运行")}
                            items={futureThreads}
                            onDelete={handleRequestDeleteDialog}
                          />
                          {activityHistory.length > 0 ? (
                            <div {...stylex.props(styles.section)}>
                              <div {...stylex.props(styles.activitySectionHeader)}>
                                <h3 {...stylex.props(styles.activitySectionTitle)}>
                                  {t("agentActivityRecentChats", "最近聊天")}
                                </h3>
                                <Button
                                  variant="secondary"
                                  size="small"
                                  onClick={() => setIsManageModalOpen(true)}
                                  title={t(
                                    "agentManageAllDialogs",
                                    "管理全部对话",
                                  )}
                                  aria-label={t(
                                    "agentManageAllDialogs",
                                    "管理全部对话",
                                  )}
                                >
                                  {t("agentManageAll", "管理全部")}
                                </Button>
                              </div>
                              <div {...stylex.props(styles.historyList)}>
                                {activityHistory.map((dialog) => (
                                  <Link
                                    key={dialog.dbKey}
                                    to={buildDialogUrl(
                                      dialog.dbKey,
                                      dialog.spaceId,
                                    )}
                                    {...stylex.props(styles.historyItem)}
                                    data-hook="history-item"
                                  >
                                    <div {...stylex.props(styles.historyContent)}>
                                      <span
                                        {...stylex.props(styles.historyTitle)}
                                        data-hook="history-title"
                                      >
                                        {dialog.title}
                                      </span>
                                      <span {...stylex.props(styles.historyMeta)}>
                                        {dialog.spaceName
                                          ? `${dialog.spaceName} · `
                                          : ""}
                                        {formatDateValue(
                                          dialog.updatedAt,
                                          "yyyy-MM-dd HH:mm",
                                        )}
                                      </span>
                                    </div>
                                    <button
                                      type="button"
                                      {...stylex.props(styles.historyDeleteBtn)}
                                      data-hook="history-delete-btn"
                                      onClick={(e) =>
                                        handleRequestDeleteDialog(
                                          e,
                                          dialog.dbKey,
                                        )
                                      }
                                      title={t("deleteDialog", "删除对话")}
                                      aria-label={t("deleteDialog", "删除对话")}
                                    >
                                      <LuTrash2 size={14} aria-hidden="true" />
                                    </button>
                                  </Link>
                                ))}
                              </div>
                            </div>
                          ) : null}
                        </div>
                      )
                    ) : activeActivityTab === "automations" ? (
                      automations.length === 0 ? (
                        <p {...stylex.props(styles.historyEmpty)}>
                          {t("agentAutomationsEmpty", "暂无自动化规则")}
                        </p>
                      ) : (
                        <div {...stylex.props(styles.threadList)}>
                          {automations.map((automation) => {
                            const runStatus =
                              automation.summary?.runStatus ??
                              automation.runStatus ??
                              "never";
                            const lifecycleLabel =
                              automation.status === "active"
                                ? t("agentAutomationStatusActive", "已启用")
                                : automation.status === "paused"
                                  ? t("agentAutomationStatusPaused", "已暂停")
                                  : automation.status === "cancelled"
                                    ? t(
                                        "agentAutomationStatusCancelled",
                                        "已取消",
                                      )
                                    : t(
                                        "agentAutomationStatusCompleted",
                                        "已完成",
                                      );
                            // runStatus 反映 run 的真实终态：dispatch 受理与
                            // dialog 终态都会回写（terminal writeback），email
                            // 与 cron 共用同一套「上次成功/上次失败」文案。
                            const runStatusLabel =
                              runStatus === "running"
                                ? t("agentAutomationRunStatusRunning", "运行中")
                                : runStatus === "done"
                                  ? t(
                                      "agentAutomationRunStatusDone",
                                      "上次成功",
                                    )
                                  : runStatus === "failed"
                                    ? t(
                                        "agentAutomationRunStatusFailed",
                                        "上次失败",
                                      )
                                    : runStatus === "idle"
                                      ? t(
                                          "agentAutomationRunStatusIdle",
                                          "空闲",
                                        )
                                      : t(
                                          "agentAutomationRunStatusNever",
                                          "从未运行",
                                        );
                            const lastError =
                              automation.summary?.lastErrorMessage ??
                              automation.lastRunError;
                            const triggerDescription =
                              describeAutomationTrigger(automation.trigger);
                            const hasSchedule = automationTriggerHasSchedule(
                              automation.trigger,
                            );
                            // Email triggers have no nextWakeAt — only
                            // render the "next run" segment for schedulers.
                            const nextWakeAt = hasSchedule
                              ? (automation.summary?.nextWakeAt ??
                                (automation.trigger as { nextWakeAt?: number })
                                  .nextWakeAt)
                              : undefined;
                            const isPaused = automation.status === "paused";
                            const mutationPending =
                              automationMutationPendingKey ===
                              automation.automationKey;
                            const toggleLabel = isPaused
                              ? t("agentAutomationResume", "启用")
                              : t("agentAutomationPause", "暂停");

                            return (
                              <div
                                key={automation.automationKey}
                                {...stylex.props(styles.threadItem)}
                                data-hook="thread-item"
                              >
                                <div {...stylex.props(styles.threadRow)}>
                                  <div {...stylex.props(styles.threadTextCol)}>
                                    <span
                                      {...stylex.props(styles.threadTitle)}
                                      data-hook="thread-title"
                                    >
                                      {automation.title ||
                                        t(
                                          "agentAutomationUntitled",
                                          "未命名自动化",
                                        )}
                                    </span>
                                    <span {...stylex.props(styles.threadMeta)}>
                                      {lifecycleLabel} · {runStatusLabel}
                                      {" · "}
                                      {triggerDescription}
                                      {nextWakeAt !== undefined
                                        ? ` · ${t("agentAutomationNextRun", "下一次运行")}：${formatDateValue(nextWakeAt, "yyyy-MM-dd HH:mm")}`
                                        : ""}
                                      {" · "}
                                      {t("agentAutomationLastRun", "上次运行")}：
                                      {(automation.summary?.lastRunAt ??
                                      automation.lastRunAt)
                                        ? formatDateValue(
                                            automation.summary?.lastRunAt ??
                                              automation.lastRunAt,
                                            "yyyy-MM-dd HH:mm",
                                          )
                                        : t("agentAutomationNeverRun", "从未运行")}
                                      {lastError
                                        ? ` · ${t("agentAutomationError", "错误")}：${lastError}`
                                        : ""}
                                    </span>
                                  </div>
                                  {canEdit ? (
                                    <span
                                      {...stylex.props(styles.threadActions)}
                                    >
                                      <button
                                        type="button"
                                        {...stylex.props(
                                          styles.threadActionBtn,
                                        )}
                                        data-hook="automation-toggle-btn"
                                        disabled={mutationPending}
                                        onClick={() =>
                                          void mutateAutomation(
                                            automation.automationKey,
                                            {
                                              method: "PATCH",
                                              body: {
                                                status: isPaused
                                                  ? "active"
                                                  : "paused",
                                              },
                                            },
                                          )
                                        }
                                        title={toggleLabel}
                                        aria-label={toggleLabel}
                                      >
                                        {isPaused ? (
                                          <LuPlay
                                            size={14}
                                            aria-hidden="true"
                                          />
                                        ) : (
                                          <LuPause
                                            size={14}
                                            aria-hidden="true"
                                          />
                                        )}
                                      </button>
                                      <button
                                        type="button"
                                        {...stylex.props(
                                          styles.threadActionBtn,
                                          styles.threadActionBtnDanger,
                                        )}
                                        data-hook="automation-delete-btn"
                                        disabled={mutationPending}
                                        onClick={() =>
                                          setPendingAutomationDeleteKey(
                                            automation.automationKey,
                                          )
                                        }
                                        title={t(
                                          "agentAutomationDelete",
                                          "删除自动化",
                                        )}
                                        aria-label={t(
                                          "agentAutomationDelete",
                                          "删除自动化",
                                        )}
                                      >
                                        <LuTrash2
                                          size={14}
                                          aria-hidden="true"
                                        />
                                      </button>
                                    </span>
                                  ) : null}
                                </div>
                                {canEdit ? (
                                  <div
                                    data-hook="automation-executor-controls"
                                    style={{
                                      display: "flex",
                                      flexWrap: "wrap",
                                      alignItems: "center",
                                      gap: 8,
                                      marginTop: 6,
                                      fontSize: 12,
                                      color: "#475569",
                                    }}
                                  >
                                    <select
                                      aria-label={t("agentAutomationExecutor", "执行者")}
                                      data-hook="automation-executor-select"
                                      disabled={mutationPending}
                                      value={automation.ownerAgentKey ?? ""}
                                      onChange={(e) =>
                                        void mutateAutomation(
                                          automation.automationKey,
                                          {
                                            method: "PATCH",
                                            body: {
                                              ownerAgentKey: e.target.value
                                                ? e.target.value
                                                : null,
                                            },
                                          },
                                        )
                                      }
                                      style={{
                                        fontSize: 12,
                                        padding: "2px 6px",
                                        borderRadius: 6,
                                        border: "1px solid var(--border, #cbd5e1)",
                                        background: "transparent",
                                      }}
                                    >
                                      <option value="">
                                        {t("agentAutomationExecutorDefaultNolo", "默认 Nolo")}
                                      </option>
                                      {((ownedAgentsForAutomation as Array<{ dbKey?: string; name?: string }>) ?? []).map(
                                        (agent) =>
                                          agent?.dbKey ? (
                                            <option key={agent.dbKey} value={agent.dbKey}>
                                              {agent.name || agent.dbKey}
                                            </option>
                                          ) : null,
                                      )}
                                    </select>
                                    <label style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                                      <input
                                        type="checkbox"
                                        data-hook="automation-fallback-toggle"
                                        disabled={mutationPending}
                                        checked={automation.fallbackToDefault === true}
                                        onChange={(e) =>
                                          void mutateAutomation(
                                            automation.automationKey,
                                            {
                                              method: "PATCH",
                                              body: {
                                                fallbackToDefault: e.target.checked,
                                              },
                                            },
                                          )
                                        }
                                      />
                                      {t("agentAutomationFallbackToDefault", "不可用时安全回退到 Nolo")}
                                    </label>
                                    {automation.lastRunFallbackApplied ? (
                                      <span style={{ color: "#b45309" }}>
                                        {t("agentAutomationFallbackApplied", "上次运行已回退到 Nolo")}
                                      </span>
                                    ) : null}
                                  </div>
                                ) : null}
                                {canEdit && hasDeclaredZohoTools(automation.requiredToolNames) ? (
                                  <AutomationZohoReadGrantControl
                                    automationKey={automation.automationKey}
                                    refreshToken={activityRefreshCounter}
                                  />
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      )
                    ) : null}
                  </div>
                </section>
              </div>

              {/* Right Column: Sidebar containing static config, proof of capability, etc. */}
              <div {...stylex.props(styles.sidebar)}>
                {canEdit ? <AgentGrantPanel agentKey={currentKey} /> : null}
                {canEdit &&
                typeof item?.apiKeyRef === "string" &&
                ["chatgpt", "claude", "xai", "antigravity", "cursor"].includes(
                  item.apiKeyRef.trim().toLowerCase(),
                ) &&
                currentToken &&
                server ? (
                  <section {...stylex.props(styles.section)}>
                    <div {...stylex.props(styles.abilityProofHeading)}>
                      <LuShieldCheck size={15} aria-hidden="true" />
                      <span>OAuth 凭据（他人代用额度前需已 sync）</span>
                    </div>
                    <OAuthStatusBox
                      providerId={item.apiKeyRef.trim().toLowerCase()}
                      serverOrigin={String(server).replace(/\/+$/, "")}
                      authToken={currentToken}
                    />
                  </section>
                ) : null}
                {/* 额度面板不设前端白名单：服务端探测支持谁就显示谁；拿不到窗口时
                    AgentQuotaPanel 自身不渲染。 */}
                {canEdit && currentToken && server ? (
                  <AgentQuotaPanel
                    key={currentKey}
                    agentKey={currentKey}
                    serverOrigin={String(server).replace(/\/+$/, "")}
                    authToken={currentToken}
                    initialQuota={(item as { quota?: AgentQuota }).quota}
                    model={(item as { model?: string | null }).model}
                  />
                ) : null}
                {/* Ability proof and developer specs */}
                <section {...stylex.props(styles.section, styles.sectionAbilityProof)}>
                  <div {...stylex.props(styles.abilityProof)}>
                    <div {...stylex.props(styles.abilityProofHeading)}>
                      <LuShieldCheck size={15} aria-hidden="true" />
                      <span>能力与配置</span>
                    </div>
                    <div {...stylex.props(styles.abilityProofGrid)}>
                      <AbilityChipGroup
                        title="工具"
                        items={abilityProof.toolLabels}
                      />
                      <AbilityChipGroup
                        title="知识 / Skill"
                        items={abilityProof.referenceLabels}
                      />
                      <AbilityChipGroup
                        title="图片生成模型"
                        items={abilityProof.imageModelLabels}
                      />
                      {abilityProof.toolLabels.length === 0 &&
                      abilityProof.referenceLabels.length === 0 &&
                      abilityProof.imageModelLabels.length === 0 ? (
                        <p {...stylex.props(styles.abilityProofEmpty)}>
                          未挂载额外工具或知识，纯对话即可使用。
                        </p>
                      ) : null}
                    </div>
                    <details {...stylex.props(styles.abilityProofAdvanced)}>
                      <summary {...stylex.props(styles.abilityProofAdvancedSummary)}>
                        <LuBookOpen size={14} aria-hidden="true" />
                        <span>高级证据</span>
                      </summary>
                      <div {...stylex.props(styles.abilityProofStatus)}>
                        <span {...stylex.props(styles.abilityProofStatusTitle)}>
                          <LuWrench size={14} aria-hidden="true" />
                          Public gate
                        </span>
                        <p {...stylex.props(styles.abilityProofStatusP)}>
                          {abilityProof.publicReadiness?.summary ||
                            "未连接公开检查结果；发布前可运行 public gate 验证 public alias、eval cases、reference readability 和 secret 风险。"}
                        </p>
                      </div>
                      <div {...stylex.props(styles.abilityProofStatus)}>
                        <span {...stylex.props(styles.abilityProofStatusTitle)}>
                          <LuActivity size={14} aria-hidden="true" />
                          评估状态
                        </span>
                        <p {...stylex.props(styles.abilityProofStatusP)}>
                          {abilityProof.evalReadiness?.summary ||
                            "未连接评估结果；专业发布前可先生成 eval cases 草稿，再决定是否 dry-run。不强制普通创建流程运行 live eval。"}
                        </p>
                      </div>
                      <div {...stylex.props(styles.abilityProofStatus)}>
                        <span {...stylex.props(styles.abilityProofStatusTitle)}>
                          <LuActivity size={14} aria-hidden="true" />
                          托管执行授权
                        </span>
                        <p {...stylex.props(styles.abilityProofStatusP)}>
                          {abilityProof.hostedExecAllowed
                            ? "已允许 Alpha 托管临时工作区执行脚本/命令。"
                            : "未允许托管临时执行；普通对话不会获得 Web hosted execShell。"}
                        </p>
                      </div>
                      <RuntimeEvidenceSummary entry={runtimeEvidenceEntry} />
                    </details>
                  </div>
                </section>

                <AgentEmailBindingSection
                  agentKey={agentKey}
                  summary={emailBinding}
                />
              </div>
            </div>
          </main>
        </div>
      </div>

      <Dialog
        isOpen={isEditVisible}
        onClose={closeEdit}
        title={`${t("edit")} ${item.name || t("agent")}`}
        size="large"
      >
        <AgentForm mode="edit" initialValues={item} onClose={closeEdit} />
      </Dialog>

      <Dialog
        isOpen={isMemoryModalOpen}
        onClose={() => setIsMemoryModalOpen(false)}
        title={`${t("agentMemory.title", "记忆管理")} · ${item.name || t("agent")}`}
        size="large"
      >
        {(() => {
          const { agentKey, agentId } = resolveAgentEditIdentity(
            item as any,
          );
          return <AgentMemoryTab agentId={agentId} agentKey={agentKey} />;
        })()}
      </Dialog>

      <ConfirmModal
        isOpen={deleteDialogKey !== null}
        onClose={() => setDeleteDialogKey(null)}
        onConfirm={handleConfirmDeleteDialog}
        title={t("deleteDialog", "删除对话")}
        message={t(
          "deleteDialogConfirmation",
          "确定要删除这个对话吗？此操作不可撤销。",
        )}
        type="error"
        confirmText={t("delete", "删除")}
        cancelText={t("cancel", "取消")}
        loading={isDeletingDialog}
      />
      <ConfirmModal
        isOpen={pendingAutomationDeleteKey !== null}
        onClose={() => setPendingAutomationDeleteKey(null)}
        onConfirm={() => {
          const key = pendingAutomationDeleteKey;
          setPendingAutomationDeleteKey(null);
          if (key) void mutateAutomation(key, { method: "DELETE" });
        }}
        title={t("agentAutomationDelete", "删除自动化")}
        message={t(
          "agentAutomationDeleteConfirmation",
          "确定要删除这个自动化吗？删除后不会再触发新的运行，此操作不可撤销。",
        )}
        type="error"
        confirmText={t("delete", "删除")}
        cancelText={t("cancel", "取消")}
        loading={
          pendingAutomationDeleteKey !== null &&
          automationMutationPendingKey === pendingAutomationDeleteKey
        }
      />
      <Dialog
        isOpen={isManageModalOpen}
        onClose={() => {
          setIsManageModalOpen(false);
          setManageModalPage(0);
        }}
        title={`管理全部对话记录${fullActivityHistory.length > 0 ? ` (${fullActivityHistory.length})` : ""}`}
        size="large"
      >
        <div {...stylex.props(styles.historyList, styles.historyListManage)}>
          {fullActivityHistory.length === 0 ? (
            <p {...stylex.props(styles.historyEmpty)}>暂无对话记录</p>
          ) : (
            fullActivityHistory
              .slice(
                manageModalPage * manageModalPageSize,
                manageModalPage * manageModalPageSize + manageModalPageSize,
              )
              .map((dialog) => (
                <Link
                  key={dialog.dbKey}
                  to={buildDialogUrl(dialog.dbKey, dialog.spaceId)}
                  {...stylex.props(styles.historyItem)}
                  data-hook="history-item"
                  onClick={() => setIsManageModalOpen(false)}
                >
                  <div {...stylex.props(styles.historyContent)}>
                    <span
                      {...stylex.props(styles.historyTitle)}
                      data-hook="history-title"
                    >
                      {dialog.title}
                    </span>
                    <span {...stylex.props(styles.historyMeta)}>
                      {dialog.spaceName ? `${dialog.spaceName} · ` : ""}
                      {formatDateValue(dialog.updatedAt, "yyyy-MM-dd HH:mm")}
                    </span>
                  </div>
                  <button
                    type="button"
                    {...stylex.props(styles.historyDeleteBtn)}
                    data-hook="history-delete-btn"
                    onClick={(e) => handleRequestDeleteDialog(e, dialog.dbKey)}
                    title={t("deleteDialog", "删除对话")}
                    aria-label={t("deleteDialog", "删除对话")}
                  >
                    <LuTrash2 size={14} aria-hidden="true" />
                  </button>
                </Link>
              ))
          )}
        </div>
        {manageTotalPages > 1 && (
          <div {...stylex.props(styles.managePagination)}>
            <span {...stylex.props(styles.managePaginationInfo)}>
              {manageModalPage + 1} / {manageTotalPages}
            </span>
            <div {...stylex.props(styles.managePaginationButtons)}>
              <Button
                variant="secondary"
                size="small"
                disabled={manageModalPage === 0}
                onClick={() => setManageModalPage((p) => Math.max(0, p - 1))}
              >
                {t("previous", "上一页")}
              </Button>
              <Button
                variant="secondary"
                size="small"
                disabled={manageModalPage >= manageTotalPages - 1}
                onClick={() =>
                  setManageModalPage((p) =>
                    Math.min(manageTotalPages - 1, p + 1),
                  )
                }
              >
                {t("next", "下一页")}
              </Button>
            </div>
          </div>
        )}
      </Dialog>

      <AgentPublishDialog
        agent={item}
        isOpen={isPublishModalOpen}
        isSaving={isUpdatingPublishStatus}
        onClose={() => setIsPublishModalOpen(false)}
        onSave={handleSavePublishSettings}
      />

      {canFork && forkVisible && (
        <Suspense
          fallback={
            <div className="agent__dialog-body-fallback">
              <div className="agent__dialog-spinner" />
              <div className="agent__dialog-text">{t("loading")}</div>
            </div>
          }
        >
          <AgentForkDialogLazy
            isOpen={forkVisible}
            onClose={closeFork}
            agent={item}
          />
        </Suspense>
      )}
    </>
  );
};

export default AgentPage;
