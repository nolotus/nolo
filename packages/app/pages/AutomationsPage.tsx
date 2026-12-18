import { useRouteStylesheet } from "render/web/useRouteStylesheet";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "app/routing";
import { useTranslation } from "app/i18n/react";
import { useIsLoggedIn, useToken, useUserId } from "identity";
import { useRemoteServer } from "app/settings/storeRuntimeServer";
import { useUserData } from "database/hooks/useUserData";
import { DataType } from "create/types";
import { createKey } from "database/keys";
import { formatDateValue } from "ai-web/agent/agentDisplayUtils";
import AutomationZohoReadGrantControl, {
  hasDeclaredZohoTools,
} from "ai-web/agent/AutomationZohoReadGrantControl";
import { toast } from "app/utils/toast";
import { Dialog } from "render/web/ui/modal/Dialog";
import { ConfirmModal } from "render/web/ui/modal/ConfirmModal";
import {
  AlertCircle as LuAlertCircle,
  Bot as LuBot,
  ChevronDown as LuChevronDown,
  ChevronRight as LuChevronRight,
  Clock as LuClock,
  ExternalLink as LuExternalLink,
  History as LuHistory,
  Laptop as LuLaptop,
  Mail as LuMail,
  MessageSquare as LuMessageSquare,
  Pause as LuPause,
  Play as LuPlay,
  RefreshCw as LuRefreshCw,
  Search as LuSearch,
  Trash2 as LuTrash2,
  X as LuX,
  Zap as LuZap,
} from "lucide-react";
import {
  AUTOMATION_FILTER_TABS,
  type AutomationFilterTab,
  type GlobalAutomationItem,
  type GlobalAutomationRunItem,
  automationFilterPath,
  buildAutomationAdjustChatPath,
  canRunAutomationNow,
  canToggleAutomationStatus,
  countAutomationsByFilter,
  describeGlobalAutomationTrigger,
  extractAutomationErrorText,
  formatExecutionTarget,
  formatTriggerKind,
  formatTriggerTechnicalTitle,
  isAutomationFailed,
  isAutomationInactiveHistory,
  matchesAutomationFilter,
  matchesAutomationSearch,
  partitionAutomationsForOverview,
  resolveAppRelativePath,
  resolveAutomationFilter,
  resolveNextWakeAt,
  sortAutomations,
} from "./automationsViewModel";
import "./AutomationsPage.css";

interface AutomationListPayload {
  ok?: boolean;
  automations?: GlobalAutomationItem[];
  nextOffset?: number;
  message?: string;
}

interface AutomationRunsPayload {
  ok?: boolean;
  runs?: GlobalAutomationRunItem[];
  message?: string;
}

interface AutomationMutationPayload {
  ok?: boolean;
  automation?: GlobalAutomationItem;
  dialogPageUrl?: string;
  message?: string;
  error?: { message?: string };
}

const MAX_LIST_PAGES = 10;
const LIST_PAGE_LIMIT = 100;

const FILTER_LABELS: Record<AutomationFilterTab, { key: string; fallback: string }> = {
  all: { key: "automationsPageFilterAll", fallback: "全部" },
  active: { key: "automationsPageFilterActive", fallback: "运行中" },
  scheduled: { key: "automationsPageFilterScheduled", fallback: "定时" },
  email: { key: "automationsPageFilterEmail", fallback: "邮件" },
  paused: { key: "automationsPageFilterPaused", fallback: "已暂停" },
  failed: { key: "automationsPageFilterFailed", fallback: "失败" },
};

const AutomationsPage: React.FC = () => {
  useRouteStylesheet("workspace-pages.css");
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const isLoggedIn = useIsLoggedIn();
  const currentToken = useToken();
  const currentUserId = useUserId() ?? "";
  const server = useRemoteServer();

  const activeFilter = resolveAutomationFilter(location.search);

  const [automations, setAutomations] = useState<GlobalAutomationItem[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshCounter, setRefreshCounter] = useState<number>(0);
  const [pendingActionId, setPendingActionId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [showInactiveHistory, setShowInactiveHistory] = useState<boolean>(false);
  const [expandedInstructionIds, setExpandedInstructionIds] = useState<Record<string, boolean>>({});

  const [deleteTarget, setDeleteTarget] = useState<GlobalAutomationItem | null>(null);
  const [runsTarget, setRunsTarget] = useState<GlobalAutomationItem | null>(null);
  const [runs, setRuns] = useState<GlobalAutomationRunItem[]>([]);
  const [runsLoading, setRunsLoading] = useState<boolean>(false);
  const [runsError, setRunsError] = useState<string | null>(null);
  const runsAbortRef = useRef<AbortController | null>(null);

  const { data: ownedAgents } = useUserData(DataType.AGENT, currentUserId || "", 200);
  const agentNameByKey = useMemo(() => {
    const map = new Map<string, string>();
    const list = (ownedAgents as Array<{ dbKey?: string; name?: string }> | undefined) ?? [];
    for (const agent of list) {
      if (agent?.dbKey && agent.name?.trim()) {
        map.set(agent.dbKey, agent.name.trim());
      }
    }
    return map;
  }, [ownedAgents]);

  const serverOrigin = useMemo(
    () => (server ? String(server).replace(/\/+$/, "") : ""),
    [server],
  );

  useEffect(() => {
    if (!isLoggedIn || !currentToken || !serverOrigin) {
      setAutomations([]);
      setLoadError(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    const fetchAllAutomations = async () => {
      setLoading(true);
      setLoadError(null);
      try {
        const headers = { Authorization: `Bearer ${currentToken}` };
        const collected: GlobalAutomationItem[] = [];
        let offset = 0;

        for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
          const params = new URLSearchParams({
            limit: String(LIST_PAGE_LIMIT),
            offset: String(offset),
          });
          const res = await fetch(`${serverOrigin}/api/automations?${params.toString()}`, {
            headers,
            signal: controller.signal,
          });
          const payload = (await res.json().catch(() => null)) as AutomationListPayload | null;
          if (controller.signal.aborted) return;
          if (!res.ok || payload?.ok === false) {
            throw new Error(
              payload?.message || t("automationsPageLoadFailed", "加载自动化列表失败"),
            );
          }
          const batch = Array.isArray(payload?.automations) ? payload.automations : [];
          collected.push(...batch);
          if (typeof payload?.nextOffset !== "number" || payload.nextOffset <= offset) {
            break;
          }
          offset = payload.nextOffset;
        }

        if (!controller.signal.aborted) {
          setAutomations(collected);
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setLoadError(
            err instanceof Error
              ? err.message
              : t("automationsPageLoadFailed", "加载自动化列表失败"),
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    };

    void fetchAllAutomations();
    return () => {
      controller.abort();
    };
  }, [isLoggedIn, currentToken, serverOrigin, refreshCounter, t]);

  const counts = useMemo(() => countAutomationsByFilter(automations), [automations]);

  const defaultNoloLabel = t("agentAutomationExecutorDefaultNolo", "默认 Nolo");

  const visibleAutomations = useMemo(() => {
    const filtered = automations.filter((item) => {
      if (!matchesAutomationFilter(item, activeFilter)) return false;
      const label = item.agentKey
        ? agentNameByKey.get(item.agentKey) || item.agentKey
        : defaultNoloLabel;
      return matchesAutomationSearch(item, searchQuery, label);
    });
    return sortAutomations(filtered);
  }, [automations, activeFilter, searchQuery, agentNameByKey, defaultNoloLabel]);

  const overviewGroups = useMemo(
    () => partitionAutomationsForOverview(visibleAutomations),
    [visibleAutomations],
  );

  const shouldGroupOverview = activeFilter === "all" && !searchQuery.trim();

  const handleTogglePause = useCallback(
    async (item: GlobalAutomationItem) => {
      if (!currentToken || !serverOrigin || !item.revision) return;
      const nextEnabled = item.status === "paused";
      setPendingActionId(item.automationId);
      try {
        const res = await fetch(
          `${serverOrigin}/api/automations/${encodeURIComponent(item.automationId)}`,
          {
            method: "PATCH",
            headers: {
              Authorization: `Bearer ${currentToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              expectedRevision: item.revision,
              enabled: nextEnabled,
            }),
          },
        );
        const payload = (await res.json().catch(() => null)) as AutomationMutationPayload | null;
        if (!res.ok || payload?.ok === false) {
          toast.error(
            payload?.message ||
              payload?.error?.message ||
              t("agentAutomationMutationFailed", "操作失败"),
          );
          return;
        }
        toast.success(
          nextEnabled
            ? t("automationsPageResumed", "已恢复自动化")
            : t("automationsPagePaused", "已暂停自动化"),
        );
        setRefreshCounter((n) => n + 1);
      } catch {
        toast.error(t("agentAutomationMutationFailed", "操作失败"));
      } finally {
        setPendingActionId(null);
      }
    },
    [currentToken, serverOrigin, t],
  );

  const handleRunNow = useCallback(
    async (item: GlobalAutomationItem) => {
      if (!currentToken || !serverOrigin) return;
      setPendingActionId(item.automationId);
      try {
        const res = await fetch(
          `${serverOrigin}/api/automations/${encodeURIComponent(item.automationId)}/run-now`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${currentToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              allowPaused: item.status === "paused",
            }),
          },
        );
        const payload = (await res.json().catch(() => null)) as AutomationMutationPayload | null;
        if (!res.ok || payload?.ok === false) {
          toast.error(
            payload?.message ||
              payload?.error?.message ||
              t("agentAutomationMutationFailed", "操作失败"),
          );
          return;
        }
        toast.success(t("automationsPageRunTriggered", "已触发立即运行"));
        setRefreshCounter((n) => n + 1);
      } catch {
        toast.error(t("agentAutomationMutationFailed", "操作失败"));
      } finally {
        setPendingActionId(null);
      }
    },
    [currentToken, serverOrigin, t],
  );

  const handleConfirmDelete = useCallback(async () => {
    if (!deleteTarget || !currentToken || !serverOrigin || !currentUserId) return;
    const automationKey = createKey(
      DataType.AGENT_AUTOMATION,
      currentUserId,
      deleteTarget.automationId,
    );
    setPendingActionId(deleteTarget.automationId);
    try {
      const res = await fetch(
        `${serverOrigin}/api/agent/automations?automationKey=${encodeURIComponent(automationKey)}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${currentToken}` },
        },
      );
      const payload = (await res.json().catch(() => null)) as AutomationMutationPayload | null;
      if (!res.ok || payload?.ok === false) {
        toast.error(
          payload?.error?.message ||
            payload?.message ||
            t("agentAutomationMutationFailed", "操作失败"),
        );
        return;
      }
      toast.success(t("automationsPageDeleted", "已删除自动化"));
      setDeleteTarget(null);
      setRefreshCounter((n) => n + 1);
    } catch {
      toast.error(t("agentAutomationMutationFailed", "操作失败"));
    } finally {
      setPendingActionId(null);
    }
  }, [deleteTarget, currentToken, serverOrigin, currentUserId, t]);

  const handleCloseRuns = useCallback(() => {
    if (runsAbortRef.current) {
      runsAbortRef.current.abort();
      runsAbortRef.current = null;
    }
    setRunsTarget(null);
    setRunsLoading(false);
  }, []);

  useEffect(() => {
    return () => {
      if (runsAbortRef.current) {
        runsAbortRef.current.abort();
        runsAbortRef.current = null;
      }
    };
  }, []);

  const handleOpenRuns = useCallback(
    async (item: GlobalAutomationItem) => {
      if (runsAbortRef.current) {
        runsAbortRef.current.abort();
        runsAbortRef.current = null;
      }
      setRunsTarget(item);
      setRuns([]);
      setRunsError(null);
      if (!currentToken || !serverOrigin) {
        setRunsLoading(false);
        return;
      }
      const controller = new AbortController();
      runsAbortRef.current = controller;
      setRunsLoading(true);
      try {
        const res = await fetch(
          `${serverOrigin}/api/automations/${encodeURIComponent(item.automationId)}/runs?limit=20`,
          {
            headers: { Authorization: `Bearer ${currentToken}` },
            signal: controller.signal,
          },
        );
        const payload = (await res.json().catch(() => null)) as AutomationRunsPayload | null;
        if (controller.signal.aborted) return;
        if (!res.ok || payload?.ok === false) {
          throw new Error(
            payload?.message || t("automationsPageRunsLoadFailed", "加载运行历史失败"),
          );
        }
        setRuns(Array.isArray(payload?.runs) ? payload.runs : []);
      } catch (err) {
        if (!controller.signal.aborted) {
          setRunsError(
            err instanceof Error
              ? err.message
              : t("automationsPageRunsLoadFailed", "加载运行历史失败"),
          );
        }
      } finally {
        if (runsAbortRef.current === controller) {
          runsAbortRef.current = null;
          setRunsLoading(false);
        }
      }
    },
    [currentToken, serverOrigin, t],
  );

  const toggleInstructionExpanded = useCallback((automationId: string) => {
    setExpandedInstructionIds((prev) => ({
      ...prev,
      [automationId]: !prev[automationId],
    }));
  }, []);

  const renderPrimaryStatus = (item: GlobalAutomationItem, failed: boolean) => {
    if (failed) {
      return {
        label: t("agentAutomationRunStatusFailed", "上次失败"),
        className: "AutomationsPage__badge AutomationsPage__badge--failed",
      };
    }
    if (item.runStatus === "running") {
      return {
        label: t("agentAutomationRunStatusRunning", "运行中"),
        className: "AutomationsPage__badge AutomationsPage__badge--running",
      };
    }
    if (item.status === "active") {
      return {
        label: t("agentAutomationStatusActive", "已启用"),
        className: "AutomationsPage__badge AutomationsPage__badge--active",
      };
    }
    if (item.status === "paused") {
      return {
        label: t("agentAutomationStatusPaused", "已暂停"),
        className: "AutomationsPage__badge AutomationsPage__badge--paused",
      };
    }
    if (item.status === "cancelled") {
      return {
        label: t("agentAutomationStatusCancelled", "已取消"),
        className: "AutomationsPage__badge",
      };
    }
    if (item.status === "completed") {
      return {
        label: t("agentAutomationStatusCompleted", "已完成"),
        className: "AutomationsPage__badge",
      };
    }
    return {
      label: item.status || t("agentAutomationStatusActive", "已启用"),
      className: "AutomationsPage__badge",
    };
  };

  const renderRunStatusLabel = (runStatus?: string) => {
    if (runStatus === "running") return t("agentAutomationRunStatusRunning", "运行中");
    if (runStatus === "done") return t("agentAutomationRunStatusDone", "上次成功");
    if (runStatus === "failed") return t("agentAutomationRunStatusFailed", "上次失败");
    if (runStatus === "idle") return t("agentAutomationRunStatusIdle", "空闲");
    return t("agentAutomationRunStatusNever", "从未运行");
  };

  const renderAutomationCard = (item: GlobalAutomationItem) => {
    const failed = isAutomationFailed(item);
    const muted = isAutomationInactiveHistory(item);
    const triggerKind = formatTriggerKind(item.trigger);
    const triggerDesc = describeGlobalAutomationTrigger(item.trigger);
    const triggerTooltip = formatTriggerTechnicalTitle(item.trigger);
    const nextWakeAt = resolveNextWakeAt(item);
    const target = formatExecutionTarget(item.executionTarget);
    const errorText = extractAutomationErrorText(item.lastRunError);
    const isPaused = item.status === "paused";
    const isTerminal = item.status === "completed" || item.status === "cancelled";
    const busy = pendingActionId === item.automationId;
    const primaryStatus = renderPrimaryStatus(item, failed);
    const agentPath = item.agentKey
      ? resolveAppRelativePath(item.agentUrl, `/${item.agentKey}`)
      : undefined;
    const agentLabel = item.agentKey
      ? agentNameByKey.get(item.agentKey) || item.agentKey
      : defaultNoloLabel;
    const adjustChatPath = buildAutomationAdjustChatPath(item, agentLabel);
    const lastDialogPath = resolveAppRelativePath(item.lastRunDialogUrl);
    const boundDialogPath = resolveAppRelativePath(item.boundDialogUrl);
    const automationKey = currentUserId
      ? createKey(DataType.AGENT_AUTOMATION, currentUserId, item.automationId)
      : "";
    const isExpanded = Boolean(expandedInstructionIds[item.automationId]);
    const showZohoGrant = Boolean(automationKey && hasDeclaredZohoTools(item.requiredToolNames));

    return (
      <article
        key={item.automationId}
        data-hook="automation-card"
        className={`AutomationsPage__card${failed ? " AutomationsPage__card--failed" : ""}${
          muted ? " AutomationsPage__card--muted" : ""
        }`}
      >
        <div className="AutomationsPage__cardTop">
          <div className="AutomationsPage__cardMain">
            <div className="AutomationsPage__titleRow">
              <span className="AutomationsPage__cardTitle">
                {item.name || t("agentAutomationUntitled", "未命名自动化")}
              </span>
              <span className={primaryStatus.className}>{primaryStatus.label}</span>
              {target.kind !== "server" ? (
                <span className="AutomationsPage__badge">
                  <LuLaptop size={11} aria-hidden="true" />
                  {target.label}
                </span>
              ) : null}
              {item.sessionMode === "reuse_thread" ? (
                <span className="AutomationsPage__badge">
                  {t("automationsSessionModeReuseThread", "连续线程")}
                </span>
              ) : item.sessionMode === "headless" ? (
                <span className="AutomationsPage__badge">
                  {t("automationsSessionModeHeadless", "后台无打扰")}
                </span>
              ) : null}
            </div>
            {item.instruction ? (
              <button
                type="button"
                className={`AutomationsPage__instruction${
                  isExpanded ? " AutomationsPage__instruction--expanded" : ""
                }`}
                onClick={() => toggleInstructionExpanded(item.automationId)}
                aria-expanded={isExpanded}
              >
                {item.instruction}
              </button>
            ) : null}
            {item.lastRunSummary ? (
              <div className="AutomationsPage__outputSummary" data-hook="automation-output-summary">
                <span className="AutomationsPage__outputSummaryLabel">
                  {t("automationsLatestOutput", "最近产出")}
                </span>
                <span className="AutomationsPage__outputSummaryText">
                  {item.lastRunSummary}
                </span>
                {item.sessionMode === "reuse_thread" && boundDialogPath ? (
                  <Link
                    to={boundDialogPath}
                    className="AutomationsPage__outputSummaryLink"
                    data-hook="automation-bound-thread-link"
                  >
                    {t("automationsOpenBoundThread", "打开连续线程")}
                  </Link>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="AutomationsPage__actions">
            {canToggleAutomationStatus(item) ? (
              <button
                type="button"
                className="AutomationsPage__actionBtn"
                data-hook="automation-toggle-btn"
                disabled={busy || !item.revision}
                onClick={() => void handleTogglePause(item)}
                title={
                  isPaused
                    ? t("agentAutomationResume", "启用")
                    : t("agentAutomationPause", "暂停")
                }
              >
                {isPaused ? (
                  <LuPlay size={13} aria-hidden="true" />
                ) : (
                  <LuPause size={13} aria-hidden="true" />
                )}
                <span>
                  {isPaused
                    ? t("agentAutomationResume", "启用")
                    : t("agentAutomationPause", "暂停")}
                </span>
              </button>
            ) : null}
            {!isTerminal ? (
              <button
                type="button"
                className="AutomationsPage__actionBtn"
                data-hook="automation-run-now-btn"
                disabled={busy || !canRunAutomationNow(item)}
                onClick={() => void handleRunNow(item)}
                title={t("automationsPageRunNow", "立即运行")}
              >
                <LuZap size={13} aria-hidden="true" />
                <span>{t("automationsPageRunNow", "立即运行")}</span>
              </button>
            ) : null}
            {!isTerminal ? (
              <Link
                to={adjustChatPath}
                className="AutomationsPage__actionBtn"
                data-hook="automation-adjust-chat-btn"
                title={t("automationsPageAdjustWithNolo", "在对话中让 Nolo 调整这条自动化")}
              >
                <LuMessageSquare size={13} aria-hidden="true" />
                <span>{t("automationsPageAdjust", "让 Nolo 调整")}</span>
              </Link>
            ) : null}
            <button
              type="button"
              className="AutomationsPage__actionBtn"
              data-hook="automation-runs-btn"
              disabled={busy}
              onClick={() => void handleOpenRuns(item)}
              title={t("automationsPageRunHistory", "运行记录")}
            >
              <LuHistory size={13} aria-hidden="true" />
              <span>{t("automationsPageRunHistory", "记录")}</span>
            </button>
            <button
              type="button"
              className="AutomationsPage__actionBtn AutomationsPage__actionBtn--danger"
              data-hook="automation-delete-btn"
              disabled={busy}
              onClick={() => setDeleteTarget(item)}
              title={t("agentAutomationDelete", "删除自动化")}
              aria-label={t("agentAutomationDelete", "删除自动化")}
            >
              <LuTrash2 size={13} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="AutomationsPage__metaRow">
          <span className="AutomationsPage__metaItem">
            <LuBot size={13} aria-hidden="true" />
            {agentPath ? (
              <Link to={agentPath} className="AutomationsPage__agentLink">
                {agentLabel}
              </Link>
            ) : (
              <span>{agentLabel}</span>
            )}
          </span>
          <span className="AutomationsPage__metaItem" title={triggerTooltip}>
            {triggerKind === "email" ? (
              <LuMail size={12} aria-hidden="true" />
            ) : (
              <LuClock size={12} aria-hidden="true" />
            )}
            <span>{triggerDesc}</span>
          </span>
          {nextWakeAt !== undefined ? (
            <span className="AutomationsPage__metaItem">
              {t("agentAutomationNextRun", "下次")}：
              {formatDateValue(nextWakeAt, "MM-dd HH:mm")}
            </span>
          ) : null}
          {item.lastRunAt ? (
            <span className="AutomationsPage__metaItem">
              {t("agentAutomationLastRun", "上次")}：
              {formatDateValue(item.lastRunAt, "MM-dd HH:mm")}
              {lastDialogPath && !errorText ? (
                <Link to={lastDialogPath} className="AutomationsPage__inlineLink">
                  {t("automationsPageViewRunDialog", "对话")}
                  <LuExternalLink size={11} aria-hidden="true" />
                </Link>
              ) : null}
            </span>
          ) : null}
        </div>

        {showZohoGrant ? (
          <AutomationZohoReadGrantControl
            automationKey={automationKey}
            refreshToken={refreshCounter}
          />
        ) : null}

        {errorText ? (
          <div className="AutomationsPage__errorBar" role="alert">
            <span className="AutomationsPage__errorText">
              <LuAlertCircle size={14} aria-hidden="true" />
              <span>
                {t("agentAutomationError", "错误")}：{errorText}
              </span>
            </span>
            {lastDialogPath ? (
              <Link to={lastDialogPath} className="AutomationsPage__dialogLink">
                <span>{t("automationsPageViewRunDialog", "查看对话")}</span>
                <LuExternalLink size={12} aria-hidden="true" />
              </Link>
            ) : null}
          </div>
        ) : null}
      </article>
    );
  };

  return (
    <div className="AutomationsPage" data-hook="global-automations-page">
      <div className="AutomationsPage__header">
        <div>
          <div className="AutomationsPage__eyebrow">
            {t("agentAutomations", "自动化")}
          </div>
          <h1 className="AutomationsPage__title">
            {t("automationsPageTitle", "全部自动化")}
          </h1>
          <p className="AutomationsPage__subtitle">
            {t(
              "automationsPageSubtitle",
              "优先展示运行中与异常任务，已暂停和历史记录自动折叠；如需新建，在对话中告诉 Agent 即可。",
            )}
          </p>
        </div>
        <button
          type="button"
          className="AutomationsPage__refresh"
          onClick={() => setRefreshCounter((n) => n + 1)}
          disabled={loading || !isLoggedIn}
        >
          <LuRefreshCw size={14} aria-hidden="true" />
          <span>{t("refresh", "刷新")}</span>
        </button>
      </div>

      <div className="AutomationsPage__toolbar">
        <div
          className="AutomationsPage__tabs"
          role="tablist"
          aria-label={t("automationsPageFilterLabel", "自动化筛选")}
        >
          {AUTOMATION_FILTER_TABS.map((filter) => {
            const isActive = activeFilter === filter;
            const meta = FILTER_LABELS[filter];
            return (
              <button
                key={filter}
                type="button"
                role="tab"
                aria-selected={isActive}
                data-active={isActive ? "true" : undefined}
                data-hook={`automations-filter-${filter}`}
                className="AutomationsPage__tab"
                onClick={() => navigate(automationFilterPath(filter))}
              >
                <span>{t(meta.key, meta.fallback)}</span>
                <span className="AutomationsPage__tabCount">{counts[filter]}</span>
              </button>
            );
          })}
        </div>

        <div className="AutomationsPage__searchBox">
          <LuSearch size={14} className="AutomationsPage__searchIcon" aria-hidden="true" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t("automationsPageSearchPlaceholder", "搜索名称、指令或 Agent")}
            aria-label={t("automationsPageSearchPlaceholder", "搜索名称、指令或 Agent")}
            className="AutomationsPage__searchInput"
            data-hook="automations-search-input"
          />
          {searchQuery ? (
            <button
              type="button"
              className="AutomationsPage__searchClear"
              onClick={() => setSearchQuery("")}
              aria-label={t("clear", "清除")}
            >
              <LuX size={13} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      {!isLoggedIn || !currentToken ? (
        <div className="AutomationsPage__state">
          <LuClock size={22} aria-hidden="true" />
          <p className="AutomationsPage__stateTitle">
            {t("automationsPageLoginRequired", "请先登录以查看自动化")}
          </p>
          <p className="AutomationsPage__stateHint">
            {t(
              "automationsPageLoginHint",
              "登录后即可在此查看并管理所有 Agent 的自动化规则与运行记录。",
            )}
          </p>
        </div>
      ) : loading && automations.length === 0 ? (
        <div className="AutomationsPage__state">
          <LuRefreshCw size={20} aria-hidden="true" />
          <p className="AutomationsPage__stateTitle">
            {t("automationsPageLoading", "正在加载自动化...")}
          </p>
        </div>
      ) : loadError ? (
        <div className="AutomationsPage__state">
          <LuAlertCircle size={22} aria-hidden="true" />
          <p className="AutomationsPage__stateTitle">{loadError}</p>
        </div>
      ) : visibleAutomations.length === 0 ? (
        <div className="AutomationsPage__state" data-hook="automations-empty-state">
          <LuClock size={22} aria-hidden="true" />
          <p className="AutomationsPage__stateTitle">
            {searchQuery.trim()
              ? t("automationsPageSearchEmpty", "没有匹配的自动化")
              : activeFilter === "all"
                ? t("agentAutomationsEmpty", "暂无自动化规则")
                : t("automationsPageFilterEmpty", "当前筛选下暂无自动化")}
          </p>
          <p className="AutomationsPage__stateHint">
            {t(
              "automationsPageEmptyHint",
              "在任意 Agent 对话中说明触发条件与执行内容，Agent 会自动为你创建并配置自动化。",
            )}
          </p>
        </div>
      ) : shouldGroupOverview &&
        (overviewGroups.attention.length > 0 || overviewGroups.running.length > 0) ? (
        <div className="AutomationsPage__sections" data-hook="automations-list">
          {overviewGroups.attention.length > 0 ? (
            <section className="AutomationsPage__section">
              <div className="AutomationsPage__sectionHeader">
                <span className="AutomationsPage__sectionTitle AutomationsPage__sectionTitle--attention">
                  {t("automationsPageSectionAttention", "需要处理")}
                </span>
                <span className="AutomationsPage__sectionCount AutomationsPage__sectionCount--attention">
                  {overviewGroups.attention.length}
                </span>
              </div>
              <div className="AutomationsPage__list">
                {overviewGroups.attention.map(renderAutomationCard)}
              </div>
            </section>
          ) : null}

          {overviewGroups.running.length > 0 ? (
            <section className="AutomationsPage__section">
              <div className="AutomationsPage__sectionHeader">
                <span className="AutomationsPage__sectionTitle">
                  {t("automationsPageSectionRunning", "正在运行")}
                </span>
                <span className="AutomationsPage__sectionCount">
                  {overviewGroups.running.length}
                </span>
              </div>
              <div className="AutomationsPage__list">
                {overviewGroups.running.map(renderAutomationCard)}
              </div>
            </section>
          ) : null}

          {overviewGroups.inactive.length > 0 ? (
            <section className="AutomationsPage__section">
              <button
                type="button"
                className="AutomationsPage__collapseToggle"
                data-hook="automations-inactive-toggle"
                aria-expanded={showInactiveHistory}
                onClick={() => setShowInactiveHistory((prev) => !prev)}
              >
                {showInactiveHistory ? (
                  <LuChevronDown size={15} aria-hidden="true" />
                ) : (
                  <LuChevronRight size={15} aria-hidden="true" />
                )}
                <span>{t("automationsPageSectionInactive", "已停用与历史")}</span>
                <span className="AutomationsPage__sectionCount">
                  {overviewGroups.inactive.length}
                </span>
                <span className="AutomationsPage__collapseHint">
                  {showInactiveHistory
                    ? t("collapse", "收起")
                    : t("automationsPageExpandInactive", "展开查看")}
                </span>
              </button>
              {showInactiveHistory ? (
                <div className="AutomationsPage__list">
                  {overviewGroups.inactive.map(renderAutomationCard)}
                </div>
              ) : null}
            </section>
          ) : null}
        </div>
      ) : (
        <div className="AutomationsPage__list" data-hook="automations-list">
          {visibleAutomations.map(renderAutomationCard)}
        </div>
      )}

      <Dialog
        isOpen={runsTarget !== null}
        onClose={handleCloseRuns}
        title={
          runsTarget
            ? `${runsTarget.name || t("agentAutomationUntitled", "未命名自动化")} · ${t("automationsPageRunHistory", "运行记录")}`
            : t("automationsPageRunHistory", "运行记录")
        }
        size="large"
      >
        {runsLoading ? (
          <p className="AutomationsPage__stateHint">
            {t("automationsPageRunsLoading", "正在加载运行记录...")}
          </p>
        ) : runsError ? (
          <p className="AutomationsPage__runError">{runsError}</p>
        ) : runs.length === 0 ? (
          <p className="AutomationsPage__stateHint">
            {t("automationsPageRunsEmpty", "暂无运行记录")}
          </p>
        ) : (
          <div className="AutomationsPage__runsList">
            {runs.map((run) => {
              const dialogPath = resolveAppRelativePath(run.dialogPageUrl);
              const runErr = extractAutomationErrorText(run.error);
              const timestamp = run.startedAt ?? run.createdAt ?? run.updatedAt;
              return (
                <div key={run.dialogId} className="AutomationsPage__runRow">
                  <div className="AutomationsPage__runInfo">
                    <div className="AutomationsPage__titleRow">
                      <span
                        className={`AutomationsPage__badge${
                          run.status === "failed"
                            ? " AutomationsPage__badge--failed"
                            : run.status === "running"
                              ? " AutomationsPage__badge--running"
                              : ""
                        }`}
                      >
                        {renderRunStatusLabel(run.status)}
                      </span>
                      {timestamp ? (
                        <span className="AutomationsPage__runMeta">
                          {formatDateValue(timestamp, "yyyy-MM-dd HH:mm")}
                        </span>
                      ) : null}
                    </div>
                    {runErr ? <div className="AutomationsPage__runError">{runErr}</div> : null}
                  </div>
                  {dialogPath ? (
                    <Link
                      to={dialogPath}
                      className="AutomationsPage__dialogLink"
                      onClick={handleCloseRuns}
                    >
                      <span>{t("automationsPageViewRunDialog", "查看对话")}</span>
                      <LuExternalLink size={12} aria-hidden="true" />
                    </Link>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </Dialog>

      <ConfirmModal
        isOpen={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void handleConfirmDelete()}
        title={t("agentAutomationDelete", "删除自动化")}
        message={t(
          "agentAutomationDeleteConfirmation",
          "确定要删除这个自动化吗？删除后不会再触发新的运行，此操作不可撤销。",
        )}
        type="error"
        confirmText={t("delete", "删除")}
        cancelText={t("cancel", "取消")}
        loading={deleteTarget !== null && pendingActionId === deleteTarget.automationId}
      />
    </div>
  );
};

export default AutomationsPage;
