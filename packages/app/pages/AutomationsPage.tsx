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
import { toast } from "app/utils/toast";
import { Dialog } from "render/web/ui/modal/Dialog";
import { ConfirmModal } from "render/web/ui/modal/ConfirmModal";
import {
  AlertCircle as LuAlertCircle,
  Bot as LuBot,
  Clock as LuClock,
  ExternalLink as LuExternalLink,
  History as LuHistory,
  Laptop as LuLaptop,
  Mail as LuMail,
  Pause as LuPause,
  Play as LuPlay,
  RefreshCw as LuRefreshCw,
  Server as LuServer,
  Trash2 as LuTrash2,
  Zap as LuZap,
} from "lucide-react";
import {
  AUTOMATION_FILTER_TABS,
  type AutomationFilterTab,
  type GlobalAutomationItem,
  type GlobalAutomationRunItem,
  automationFilterPath,
  canRunAutomationNow,
  canToggleAutomationStatus,
  countAutomationsByFilter,
  describeGlobalAutomationTrigger,
  extractAutomationErrorText,
  formatExecutionTarget,
  formatTriggerKind,
  isAutomationFailed,
  matchesAutomationFilter,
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

  const visibleAutomations = useMemo(() => {
    const filtered = automations.filter((item) => matchesAutomationFilter(item, activeFilter));
    return sortAutomations(filtered);
  }, [automations, activeFilter]);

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

  const renderLifecycleLabel = (status?: string) => {
    if (status === "active") return t("agentAutomationStatusActive", "已启用");
    if (status === "paused") return t("agentAutomationStatusPaused", "已暂停");
    if (status === "cancelled") return t("agentAutomationStatusCancelled", "已取消");
    if (status === "completed") return t("agentAutomationStatusCompleted", "已完成");
    return status || t("agentAutomationStatusActive", "已启用");
  };

  const renderRunStatusLabel = (runStatus?: string) => {
    if (runStatus === "running") return t("agentAutomationRunStatusRunning", "运行中");
    if (runStatus === "done") return t("agentAutomationRunStatusDone", "上次成功");
    if (runStatus === "failed") return t("agentAutomationRunStatusFailed", "上次失败");
    if (runStatus === "idle") return t("agentAutomationRunStatusIdle", "空闲");
    return t("agentAutomationRunStatusNever", "从未运行");
  };

  const renderTriggerKindLabel = (kind: ReturnType<typeof formatTriggerKind>) => {
    if (kind === "cron") return t("automationsPageTriggerCron", "周期定时");
    if (kind === "once") return t("automationsPageTriggerOnce", "单次定时");
    if (kind === "email") return t("automationsPageTriggerEmail", "邮件触发");
    return t("automationsPageTriggerUnknown", "自动化");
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
              "统一查看并管理所有 Agent 的定时与邮件自动化规则；如需新建，直接在对话中告诉 Agent 即可。",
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
            {activeFilter === "all"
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
      ) : (
        <div className="AutomationsPage__list" data-hook="automations-list">
          {visibleAutomations.map((item) => {
            const failed = isAutomationFailed(item);
            const triggerKind = formatTriggerKind(item.trigger);
            const triggerDesc = describeGlobalAutomationTrigger(item.trigger);
            const nextWakeAt = resolveNextWakeAt(item);
            const target = formatExecutionTarget(item.executionTarget);
            const errorText = extractAutomationErrorText(item.lastRunError);
            const isPaused = item.status === "paused";
            const busy = pendingActionId === item.automationId;
            const agentPath = item.agentKey
              ? resolveAppRelativePath(item.agentUrl, `/${item.agentKey}`)
              : undefined;
            const agentLabel = item.agentKey
              ? agentNameByKey.get(item.agentKey) || item.agentKey
              : t("agentAutomationExecutorDefaultNolo", "默认 Nolo");
            const lastDialogPath = resolveAppRelativePath(item.lastRunDialogUrl);

            return (
              <article
                key={item.automationId}
                data-hook="automation-card"
                className={`AutomationsPage__card${failed ? " AutomationsPage__card--failed" : ""}`}
              >
                <div className="AutomationsPage__cardTop">
                  <div className="AutomationsPage__cardMain">
                    <div className="AutomationsPage__titleRow">
                      <span className="AutomationsPage__cardTitle">
                        {item.name || t("agentAutomationUntitled", "未命名自动化")}
                      </span>
                      <span
                        className={`AutomationsPage__badge${
                          item.status === "active"
                            ? " AutomationsPage__badge--active"
                            : item.status === "paused"
                              ? " AutomationsPage__badge--paused"
                              : ""
                        }`}
                      >
                        {renderLifecycleLabel(item.status)}
                      </span>
                      <span
                        className={`AutomationsPage__badge${
                          failed
                            ? " AutomationsPage__badge--failed"
                            : item.runStatus === "running"
                              ? " AutomationsPage__badge--running"
                              : ""
                        }`}
                      >
                        {renderRunStatusLabel(item.runStatus)}
                      </span>
                      <span className="AutomationsPage__badge">
                        {triggerKind === "email" ? (
                          <LuMail size={11} aria-hidden="true" />
                        ) : (
                          <LuClock size={11} aria-hidden="true" />
                        )}
                        {renderTriggerKindLabel(triggerKind)}
                      </span>
                      <span className="AutomationsPage__badge">
                        {target.kind === "machine" ? (
                          <LuLaptop size={11} aria-hidden="true" />
                        ) : (
                          <LuServer size={11} aria-hidden="true" />
                        )}
                        {target.label}
                      </span>
                    </div>
                    {item.instruction ? (
                      <p className="AutomationsPage__instruction">{item.instruction}</p>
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
                    <button
                      type="button"
                      className="AutomationsPage__actionBtn"
                      data-hook="automation-runs-btn"
                      disabled={busy}
                      onClick={() => void handleOpenRuns(item)}
                      title={t("automationsPageRunHistory", "运行记录")}
                    >
                      <LuHistory size={13} aria-hidden="true" />
                      <span>{t("automationsPageRunHistory", "运行记录")}</span>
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
                  <span className="AutomationsPage__metaItem">{triggerDesc}</span>
                  {nextWakeAt !== undefined ? (
                    <span className="AutomationsPage__metaItem">
                      {t("agentAutomationNextRun", "下一次运行")}：
                      {formatDateValue(nextWakeAt, "yyyy-MM-dd HH:mm")}
                    </span>
                  ) : null}
                  <span className="AutomationsPage__metaItem">
                    {t("agentAutomationLastRun", "上次运行")}：
                    {item.lastRunAt
                      ? formatDateValue(item.lastRunAt, "yyyy-MM-dd HH:mm")
                      : t("agentAutomationNeverRun", "从未运行")}
                  </span>
                </div>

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
          })}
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
