import React, { useCallback, useEffect, useState } from "react";
import {
  Database as LuDatabase,
  Link2 as LuLink2,
  Loader as LuLoader,
  RefreshCw as LuRefreshCw,
  ShieldAlert as LuShieldAlert,
  Trash2 as LuTrash2,
} from "lucide-react";
import type {
  AppBindingReceipt,
  AppBindingsListResult,
} from "shared/contracts/appResourceBindingApi";
import "./ResourceBindingsPanel.css";

export interface TableOption {
  tableId: string;
  title: string;
}

export interface ResourceBindingsPanelProps {
  appId: string;
  serverOrigin?: string | null;
  token?: string | null;
  /** Optional preloaded table options (primarily for tests or parent-provided lists). */
  availableTables?: TableOption[];
}

function normalizeOrigin(origin?: string | null): string {
  if (!origin) return "";
  return origin.replace(/\/+$/, "");
}

function statusLabel(status: AppBindingReceipt["status"]): string {
  switch (status) {
    case "bound":
      return "Bound";
    case "unbound":
      return "Unbound";
    case "unavailable":
      return "Unavailable";
    case "unsupported":
      return "Unsupported in v1";
    case "orphaned":
      return "Orphaned";
  }
}

export const ResourceBindingsPanel: React.FC<ResourceBindingsPanelProps> = ({
  appId,
  serverOrigin,
  token,
  availableTables,
}) => {
  const [data, setData] = useState<AppBindingsListResult | null>(null);
  const [revisionScope, setRevisionScope] = useState<"active" | "head" | undefined>(undefined);
  const [tables, setTables] = useState<TableOption[]>(availableTables ?? []);
  const [selectedTableByAlias, setSelectedTableByAlias] = useState<Record<string, string>>({});
  const [sharedReadByAlias, setSharedReadByAlias] = useState<Record<string, boolean>>({});
  const [visibility, setVisibility] = useState<{ access: string; listedIn: string; status: string } | null>(null);
  const [publishReport, setPublishReport] = useState<{
    ready: boolean;
    issues: Array<{ code: string; severity: "blocker" | "warning"; message: string }>;
  } | null>(null);
  const [savingVisibility, setSavingVisibility] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busyAlias, setBusyAlias] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const base = normalizeOrigin(serverOrigin);
  const authHeaders = useCallback(
    (): Record<string, string> => ({
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "X-Nolo-App-Runtime": "1",
      "Content-Type": "application/json",
    }),
    [token],
  );

  const fetchBindings = useCallback(async () => {
    if (!appId) return;
    setLoading(true);
    setError(null);
    try {
      const query = revisionScope ? `?revision=${encodeURIComponent(revisionScope)}` : "";
      const res = await fetch(`${base}/api/apps/${encodeURIComponent(appId)}/bindings${query}`, {
        method: "GET",
        headers: authHeaders(),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        setError(json?.message ?? "Failed to load resource bindings");
        return;
      }
      const listResult = json as AppBindingsListResult;
      setData(listResult);
      setSelectedTableByAlias((prev) => {
        const next = { ...prev };
        for (const item of listResult.bindings) {
          if (item.targetRef?.kind === "table" && !next[item.alias]) {
            next[item.alias] = item.targetRef.id;
          }
        }
        return next;
      });
      setSharedReadByAlias((prev) => {
        const next = { ...prev };
        for (const item of listResult.bindings) {
          if (next[item.alias] === undefined) {
            next[item.alias] = Boolean(item.allowAppUsersRead);
          }
        }
        return next;
      });
    } catch {
      setError("Failed to load resource bindings");
    } finally {
      setLoading(false);
    }
  }, [appId, authHeaders, base, revisionScope]);

  const fetchSharingAndReadiness = useCallback(async () => {
    if (!appId) return;
    try {
      const [visRes, checkRes] = await Promise.all([
        fetch(`${base}/api/apps/${encodeURIComponent(appId)}/visibility`, {
          method: "GET",
          credentials: "same-origin",
          headers: authHeaders(),
        }),
        fetch(`${base}/api/apps/${encodeURIComponent(appId)}/publish-check`, {
          method: "GET",
          credentials: "same-origin",
          headers: authHeaders(),
        }),
      ]);
      const visJson = await visRes.json().catch(() => null);
      if (visRes.ok && visJson?.ok) {
        setVisibility({
          access: visJson.access ?? "private",
          listedIn: visJson.listedIn ?? "none",
          status: visJson.status ?? "running",
        });
      }
      const checkJson = await checkRes.json().catch(() => null);
      if (checkRes.ok && checkJson?.ok) {
        setPublishReport({
          ready: Boolean(checkJson.ready),
          issues: Array.isArray(checkJson.issues) ? checkJson.issues : [],
        });
      }
    } catch {
      // Non-fatal in panels whose mock backend only implements /bindings
    }
  }, [appId, authHeaders, base]);

  const fetchTables = useCallback(async () => {
    if (availableTables) {
      setTables(availableTables);
      return;
    }
    if (!token) return;
    try {
      const res = await fetch(`${base}/api/v1/db/query`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ type: "table", limit: 100 }),
      });
      const json = await res.json().catch(() => null);
      const rows = Array.isArray(json?.data) ? json.data : Array.isArray(json?.items) ? json.items : [];
      const parsed: TableOption[] = [];
      for (const item of rows) {
        const record = item?.value ?? item;
        const tableId = typeof record?.tableId === "string" ? record.tableId : typeof record?.id === "string" ? record.id : "";
        if (!tableId) continue;
        const title =
          (typeof record?.title === "string" && record.title.trim()) ||
          (typeof record?.name === "string" && record.name.trim()) ||
          tableId;
        parsed.push({ tableId, title });
      }
      setTables(parsed);
    } catch {
      // Table list fetch is best-effort; user can still enter tableId directly
    }
  }, [authHeaders, availableTables, base, token]);

  useEffect(() => {
    void fetchBindings();
    void fetchSharingAndReadiness();
  }, [fetchBindings, fetchSharingAndReadiness]);

  useEffect(() => {
    void fetchTables();
  }, [fetchTables]);

  const handleUpdateVisibility = async (nextAccess: string, nextListedIn: string) => {
    setSavingVisibility(true);
    setError(null);
    try {
      const safeListedIn = nextAccess === "public" ? nextListedIn : nextListedIn === "explore" ? "none" : nextListedIn;
      const res = await fetch(`${base}/api/apps/${encodeURIComponent(appId)}/visibility`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: authHeaders(),
        body: JSON.stringify({ access: nextAccess, listedIn: safeListedIn }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        setError(json?.message ?? "Failed to update app sharing");
        return;
      }
      await fetchSharingAndReadiness();
    } catch {
      setError("Failed to update app sharing");
    } finally {
      setSavingVisibility(false);
    }
  };

  const handleBind = async (receipt: AppBindingReceipt) => {
    const tableId = (selectedTableByAlias[receipt.alias] ?? "").trim();
    if (!tableId) {
      setError(`Select or enter a table ID for "${receipt.alias}"`);
      return;
    }
    setBusyAlias(receipt.alias);
    setError(null);
    try {
      const res = await fetch(
        `${base}/api/apps/${encodeURIComponent(appId)}/bindings/${encodeURIComponent(receipt.alias)}`,
        {
          method: "PUT",
          credentials: "same-origin",
          headers: authHeaders(),
          body: JSON.stringify({
            targetRef: { kind: "table", id: tableId },
            ...(sharedReadByAlias[receipt.alias] ? { allowAppUsersRead: true } : {}),
            ...(revisionScope ? { revisionScope } : {}),
          }),
        },
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        setError(json?.message ?? "Failed to bind resource");
        return;
      }
      await Promise.all([fetchBindings(), fetchSharingAndReadiness()]);
    } catch {
      setError("Failed to bind resource");
    } finally {
      setBusyAlias(null);
    }
  };

  const handleUnbind = async (alias: string) => {
    setBusyAlias(alias);
    setError(null);
    try {
      const res = await fetch(
        `${base}/api/apps/${encodeURIComponent(appId)}/bindings/${encodeURIComponent(alias)}`,
        {
          method: "DELETE",
          headers: authHeaders(),
        },
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        setError(json?.message ?? "Failed to revoke binding");
        return;
      }
      await fetchBindings();
    } catch {
      setError("Failed to revoke binding");
    } finally {
      setBusyAlias(null);
    }
  };

  return (
    <div className="ResourceBindingsPanel">
      <div className="ResourceBindingsPanel__header">
        <div className="ResourceBindingsPanel__titleRow">
          <LuDatabase size={15} aria-hidden="true" />
          <h3 className="ResourceBindingsPanel__title">Resource Bindings</h3>
          {data?.revisionScope && (
            <span className="ResourceBindingsPanel__revBadge">
              {data.revisionScope === "active" ? "Active Deployment" : "Source HEAD"}
            </span>
          )}
        </div>
        <div className="ResourceBindingsPanel__headerActions">
          {data?.headDiffersFromActive && (
            <button
              type="button"
              className="ResourceBindingsPanel__revToggle"
              onClick={() =>
                setRevisionScope((prev) =>
                  (prev ?? data.revisionScope) === "active" ? "head" : "active",
                )
              }
            >
              View {(revisionScope ?? data.revisionScope) === "active" ? "HEAD" : "Active"}
            </button>
          )}
          <button
            type="button"
            className="ResourceBindingsPanel__iconBtn"
            onClick={() => void fetchBindings()}
            disabled={loading}
            aria-label="Refresh resource bindings"
          >
            <LuRefreshCw size={14} className={loading ? "is-spinning" : ""} aria-hidden="true" />
          </button>
        </div>
      </div>

      {error && (
        <div className="ResourceBindingsPanel__error" role="alert">
          <LuShieldAlert size={14} aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {visibility && (
        <div
          className="ResourceBindingsPanel__sharing"
          data-app-visibility-panel="true"
          style={{
            marginBottom: "12px",
            padding: "10px 12px",
            border: "1px solid var(--border, #e5e7eb)",
            borderRadius: "10px",
            display: "flex",
            flexDirection: "column",
            gap: "8px",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <label htmlFor={`app-access-${appId}`} style={{ fontSize: "13px", fontWeight: 600 }}>
              谁能使用这个应用
            </label>
            <select
              id={`app-access-${appId}`}
              data-app-access-select="true"
              value={visibility.access}
              disabled={savingVisibility}
              onChange={(e) => void handleUpdateVisibility(e.target.value, visibility.listedIn)}
              style={{ padding: "5px 8px", borderRadius: "6px", fontSize: "13px" }}
            >
              <option value="private">只有我</option>
              <option value="space">我的空间</option>
              <option value="link">有链接的人</option>
              <option value="public">所有人</option>
            </select>
          </div>
          {visibility.access === "public" && (
            <label style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "12px" }}>
              <input
                type="checkbox"
                data-app-explore-checkbox="true"
                checked={visibility.listedIn === "explore"}
                disabled={savingVisibility}
                onChange={(e) => void handleUpdateVisibility("public", e.target.checked ? "explore" : "none")}
              />
              <span>在探索里展示</span>
            </label>
          )}
          {publishReport && (
            <div data-publish-readiness-ready={String(publishReport.ready)} style={{ fontSize: "12px" }}>
              <strong>{publishReport.ready ? "发布检查通过" : "发布前需先处理以下事项"}</strong>
              {publishReport.issues.length > 0 && (
                <ul style={{ margin: "4px 0 0 16px", padding: 0 }}>
                  {publishReport.issues.map((issue) => (
                    <li key={`${issue.code}-${issue.message}`}>
                      [{issue.severity === "blocker" ? "阻塞" : "提示"}] {issue.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}

      {loading && !data ? (
        <div className="ResourceBindingsPanel__empty">
          <LuLoader size={14} className="is-spinning" aria-hidden="true" />
          <span>Loading resource bindings...</span>
        </div>
      ) : data?.manifestStatus === "invalid" ? (
        <div className="ResourceBindingsPanel__error" role="alert">
          <LuShieldAlert size={14} aria-hidden="true" />
          <span>
            Invalid nolo.app.json: {data.manifestIssues?.[0]?.message ?? "Schema validation failed"}
          </span>
        </div>
      ) : !data || data.bindings.length === 0 ? (
        <p className="ResourceBindingsPanel__empty">
          No resources declared in <code>nolo.app.json</code>.
        </p>
      ) : (
        <ul className="ResourceBindingsPanel__list">
          {data.bindings.map((item) => {
            const isBusy = busyAlias === item.alias;
            const currentValue = selectedTableByAlias[item.alias] ?? "";
            const isTable = item.kind === "table" && item.supportedInV1 && item.status !== "orphaned";

            return (
              <li key={item.alias} className="ResourceBindingsPanel__item">
                <div className="ResourceBindingsPanel__itemTop">
                  <div className="ResourceBindingsPanel__aliasGroup">
                    <code className="ResourceBindingsPanel__alias">{item.alias}</code>
                    <span className="ResourceBindingsPanel__kindBadge">{item.kind}</span>
                    {item.required && (
                      <span className="ResourceBindingsPanel__requiredBadge">required</span>
                    )}
                  </div>
                  <span
                    className={`ResourceBindingsPanel__statusBadge is-${item.status}`}
                  >
                    {statusLabel(item.status)}
                  </span>
                </div>

                {item.description && (
                  <p className="ResourceBindingsPanel__desc">{item.description}</p>
                )}

                <div className="ResourceBindingsPanel__ops">
                  <span>
                    Requested:{" "}
                    <strong>{item.requestedOperations.join(", ") || "none"}</strong>
                  </span>
                  <span>
                    Granted:{" "}
                    <strong>{item.grantedOperations.join(", ") || "none"}</strong>
                  </span>
                  <span>
                    Effective:{" "}
                    <strong>{item.effectiveOperations.join(", ") || "none"}</strong>
                  </span>
                </div>

                {item.targetRef && (
                  <div className="ResourceBindingsPanel__target">
                    <LuLink2 size={13} aria-hidden="true" />
                    <span>
                      {item.targetTitle ? `${item.targetTitle} (${item.targetRef.id})` : item.targetRef.id}
                    </span>
                  </div>
                )}

                {item.reason && (
                  <p className="ResourceBindingsPanel__reason">{item.reason}</p>
                )}

                {isTable && (
                  <div className="ResourceBindingsPanel__controls">
                    {tables.length > 0 ? (
                      <select
                        className="ResourceBindingsPanel__select"
                        aria-label={`Select table for ${item.alias}`}
                        value={currentValue}
                        onChange={(e) =>
                          setSelectedTableByAlias((prev) => ({
                            ...prev,
                            [item.alias]: e.target.value,
                          }))
                        }
                        disabled={isBusy}
                      >
                        <option value="">Select a table...</option>
                        {tables.map((t) => (
                          <option key={t.tableId} value={t.tableId}>
                            {t.title} ({t.tableId})
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type="text"
                        className="ResourceBindingsPanel__input"
                        aria-label={`Table ID for ${item.alias}`}
                        placeholder="Enter table ID..."
                        value={currentValue}
                        onChange={(e) =>
                          setSelectedTableByAlias((prev) => ({
                            ...prev,
                            [item.alias]: e.target.value,
                          }))
                        }
                        disabled={isBusy}
                      />
                    )}
                    <label
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "4px",
                        fontSize: "12px",
                        whiteSpace: "nowrap",
                      }}
                    >
                      <input
                        type="checkbox"
                        data-allow-app-users-read={item.alias}
                        checked={Boolean(sharedReadByAlias[item.alias])}
                        onChange={(e) =>
                          setSharedReadByAlias((prev) => ({
                            ...prev,
                            [item.alias]: e.target.checked,
                          }))
                        }
                        disabled={isBusy}
                      />
                      <span>允许应用用户只读</span>
                    </label>
                    <button
                      type="button"
                      className="ResourceBindingsPanel__bindBtn"
                      onClick={() => void handleBind(item)}
                      disabled={isBusy || !currentValue.trim()}
                    >
                      {item.targetRef ? "Rebind" : "Bind"}
                    </button>
                    {item.targetRef && (
                      <button
                        type="button"
                        className="ResourceBindingsPanel__revokeBtn"
                        onClick={() => void handleUnbind(item.alias)}
                        disabled={isBusy}
                        aria-label={`Revoke ${item.alias}`}
                      >
                        <LuTrash2 size={13} aria-hidden="true" />
                        <span>Revoke</span>
                      </button>
                    )}
                  </div>
                )}

                {!isTable && item.targetRef && (
                  <div className="ResourceBindingsPanel__controls">
                    <button
                      type="button"
                      className="ResourceBindingsPanel__revokeBtn"
                      onClick={() => void handleUnbind(item.alias)}
                      disabled={isBusy}
                      aria-label={`Revoke ${item.alias}`}
                    >
                      <LuTrash2 size={13} aria-hidden="true" />
                      <span>Revoke</span>
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};

export default ResourceBindingsPanel;
