import React, { useEffect, useState } from "react";
import { Link, useParams } from "app-contracts/routing";
import { useAppDispatch, useAppSelector } from "app/store";
import type { Agent, AgentAutomationConfig } from "app-contracts/types";
import { selectCurrentServer } from "app/settings/settingSlice";
import { asOptionalFiniteNumber } from "core/optionalNumber";
import { DataType } from "create/types";
import { read, selectById } from "database/dbSlice";
import { useUserData } from "database/hooks/useUserData";
import { useToken, useUserId } from "identity";
import { buildDialogUrl } from "chat/dialog/dialogUrl";
import AutomationZohoReadGrantControl, {
  hasDeclaredZohoTools,
} from "ai-web/agent/AutomationZohoReadGrantControl";

const formatTime = (value?: number) => {
  const ms = asOptionalFiniteNumber(value);
  return ms !== undefined ? new Date(ms).toLocaleString() : "未安排";
};

const TaskPage: React.FC<{ taskKey: string }> = ({ taskKey }) => {
  const { spaceId } = useParams<"spaceId">();
  const dispatch = useAppDispatch();
  const userId = useUserId();
  const currentToken = useToken();
  const server = useAppSelector(selectCurrentServer);
  const automation = useAppSelector((state) =>
    selectById(state, taskKey)
  ) as AgentAutomationConfig | null;
  const { data: ownedAgents } = useUserData(DataType.AGENT, userId || "", 100);

  const [selectedAgentKey, setSelectedAgentKey] = useState<string>("");
  const [fallbackToDefault, setFallbackToDefault] = useState<boolean>(false);
  const [savingExecutor, setSavingExecutor] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [grantRefreshToken, setGrantRefreshToken] = useState(0);

  useEffect(() => {
    if (taskKey) {
      void (dispatch as any)(read({ dbKey: taskKey }));
    }
  }, [dispatch, taskKey]);

  useEffect(() => {
    if (!automation) return;
    setSelectedAgentKey(automation.ownerAgentKey ?? "");
    setFallbackToDefault(automation.fallbackToDefault === true);
  }, [automation?.ownerAgentKey, automation?.fallbackToDefault]);

  const handleSaveExecutor = async () => {
    if (!automation || !currentToken || !server) return;
    setSavingExecutor(true);
    setSaveError(null);
    setSaveMessage(null);
    try {
      const serverOrigin = String(server).replace(/\/+$/, "");
      const res = await fetch(`${serverOrigin}/api/agent/automations`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${currentToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          automationKey: automation.dbKey,
          ownerAgentKey: selectedAgentKey ? selectedAgentKey : null,
          fallbackToDefault,
        }),
      });
      const payload = (await res.json().catch(() => null)) as
        | { ok?: boolean; error?: { message?: string } }
        | null;
      if (!res.ok || payload?.ok === false) {
        setSaveError(payload?.error?.message || "更新执行者失败");
        return;
      }
      setSaveMessage("已更新执行者配置（历史运行记录与调度配置已保留）");
      setGrantRefreshToken((n) => n + 1);
      void (dispatch as any)(read({ dbKey: taskKey }));
    } catch {
      setSaveError("更新执行者失败");
    } finally {
      setSavingExecutor(false);
    }
  };

  if (!automation) {
    return <div style={{ padding: 24 }}>正在加载自动化...</div>;
  }

  const agentsList = (ownedAgents as Array<Agent & { dbKey: string }>) ?? [];
  const executorDirty =
    selectedAgentKey !== (automation.ownerAgentKey ?? "") ||
    fallbackToDefault !== (automation.fallbackToDefault === true);

  return (
    <main style={{ padding: 24, maxWidth: 920 }}>
      <header style={{ display: "grid", gap: 8, marginBottom: 24 }}>
        <div style={{ color: "#64748b", fontSize: 13 }}>自动化</div>
        <h1 style={{ margin: 0, fontSize: 28 }}>{automation.title}</h1>
        <div style={{ color: "#475569" }}>
          {automation.status} · {automation.runStatus ?? "idle"} ·{" "}
          {automation.trigger?.type === "cron"
            ? automation.trigger.expression
            : automation.trigger?.type === "once"
              ? "once"
              : ""}
        </div>
      </header>

      <section style={{ display: "grid", gap: 8, marginBottom: 24 }}>
        <div>
          下次执行：
          {formatTime(
            automation.status !== "active"
              ? undefined
              : automation.trigger?.type === "cron"
                ? automation.trigger.nextWakeAt
                : automation.trigger?.type === "once"
                  ? automation.trigger.runAt
                  : undefined,
          )}
        </div>
        <div>上次执行：{formatTime(automation.lastRunAt)}</div>
        {automation.lastRunExecutorAgentKey && (
          <div style={{ color: "#475569", fontSize: 13 }}>
            上次实际执行者：
            {automation.lastRunUsedDefaultNolo
              ? "默认 Nolo"
              : automation.lastRunExecutorAgentKey}
            {automation.lastRunFallbackApplied
              ? `（已安全回退：${automation.lastRunFallbackReason ?? "agent_unavailable"}）`
              : ""}
          </div>
        )}
        {automation.lastRunDialogKey && (
          <div>
            最近一次运行：
            <Link to={buildDialogUrl(automation.lastRunDialogKey, spaceId)}>
              {automation.lastRunDialogKey}
            </Link>
          </div>
        )}
        {automation.lastRunError && (
          <div style={{ color: "#b91c1c" }}>最近错误：{automation.lastRunError}</div>
        )}
      </section>

      <section
        data-hook="automation-executor-editor"
        style={{
          display: "grid",
          gap: 10,
          marginBottom: 24,
          padding: 16,
          borderRadius: 10,
          border: "1px solid var(--border, #e2e8f0)",
        }}
      >
        <h2 style={{ margin: 0, fontSize: 16 }}>执行者配置</h2>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
          <label htmlFor="task-executor-select" style={{ fontSize: 13, color: "#475569" }}>
            执行 Agent
          </label>
          <select
            id="task-executor-select"
            data-hook="automation-executor-select"
            value={selectedAgentKey}
            onChange={(e) => setSelectedAgentKey(e.target.value)}
            disabled={savingExecutor}
            style={{ padding: "6px 10px", borderRadius: 6, border: "1px solid #cbd5e1" }}
          >
            <option value="">默认 Nolo（无需绑定 Agent）</option>
            {agentsList.map((agent) => (
              <option key={agent.dbKey} value={agent.dbKey}>
                {agent.name || agent.dbKey}
              </option>
            ))}
          </select>
          <button
            type="button"
            data-hook="automation-executor-save"
            disabled={!executorDirty || savingExecutor || !currentToken}
            onClick={() => void handleSaveExecutor()}
            style={{
              padding: "6px 12px",
              borderRadius: 6,
              border: "1px solid #2563eb",
              background: executorDirty ? "#2563eb" : "transparent",
              color: executorDirty ? "#ffffff" : "#64748b",
              cursor: !executorDirty || savingExecutor ? "not-allowed" : "pointer",
              fontSize: 13,
            }}
          >
            {savingExecutor ? "保存中…" : "保存执行者"}
          </button>
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, color: "#475569" }}>
          <input
            type="checkbox"
            data-hook="automation-fallback-toggle"
            checked={fallbackToDefault}
            disabled={savingExecutor}
            onChange={(e) => setFallbackToDefault(e.target.checked)}
          />
          指定 Agent 不可用时安全回退到默认 Nolo（不绕过授权、连接或机器边界）
        </label>
        {saveMessage ? <div style={{ fontSize: 12, color: "#15803d" }}>{saveMessage}</div> : null}
        {saveError ? <div style={{ fontSize: 12, color: "#b91c1c" }}>{saveError}</div> : null}
        {hasDeclaredZohoTools(automation.requiredToolNames) ? (
          <AutomationZohoReadGrantControl
            automationKey={automation.dbKey}
            refreshToken={grantRefreshToken}
          />
        ) : null}
      </section>

      <section style={{ display: "grid", gap: 12 }}>
        <h2 style={{ margin: 0, fontSize: 18 }}>指令</h2>
        <div style={{ whiteSpace: "pre-wrap", color: "#334155" }}>
          {automation.instruction}
        </div>
      </section>
    </main>
  );
};

export default TaskPage;
