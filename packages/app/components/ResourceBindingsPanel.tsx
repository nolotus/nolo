import { useRouteStylesheet } from "render/web/useRouteStylesheet";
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
import { normalizeServerOrigin } from "core/serverOrigin";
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
  useRouteStylesheet("app-detail.css");
  const [data, setData] = useState<AppBindingsListResult | null>(null);
  const [revisionScope, setRevisionScope] = useState<"active" | "head" | undefined>(undefined);
  const [tables, setTables] = useState<TableOption[]>(availableTables ?? []);
  const [selectedTableByAlias, setSelectedTableByAlias] = useState<Record<string, string>>({});
  const [sharedReadByAlias, setSharedReadByAlias] = useState<Record<string, boolean>>({});
  const [visibility, setVisibility] = useState<{ access: string; listedIn: string; status: string; sourceAccess: "private" | "public" } | null>(null);
  const [publishReport, setPublishReport] = useState<{
    ready: boolean;
    issues: Array<{ code: string; severity: "blocker" | "warning"; message: string }>;
  } | null>(null);
  const [savingVisibility, setSavingVisibility] = useState(false);
  const [shareLinks, setShareLinks] = useState<Array<{
    passId: string;
    tokenPrefix: string;
    label?: string;
    hasPasscode: boolean;
    expiresAt?: string;
    createdAt: string;
    revokedAt?: string;
    active: boolean;
  }>>([]);
  const [shareLabel, setShareLabel] = useState("");
  const [sharePasscode, setSharePasscode] = useState("");
  const [shareExpiresHours, setShareExpiresHours] = useState<string>("168");
  const [creatingShareLink, setCreatingShareLink] = useState(false);
  const [revokingPassId, setRevokingPassId] = useState<string | null>(null);
  const [freshShareUrl, setFreshShareUrl] = useState<string | null>(null);
  const [copiedFreshUrl, setCopiedFreshUrl] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busyAlias, setBusyAlias] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const base = normalizeServerOrigin(serverOrigin);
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
      const [visRes, checkRes, linksRes] = await Promise.all([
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
        fetch(`${base}/api/apps/${encodeURIComponent(appId)}/share-links`, {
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
          sourceAccess: visJson.sourceAccess === "public" ? "public" : "private",
        });
      }
      const checkJson = await checkRes.json().catch(() => null);
      if (checkRes.ok && checkJson?.ok) {
        setPublishReport({
          ready: Boolean(checkJson.ready),
          issues: Array.isArray(checkJson.issues) ? checkJson.issues : [],
        });
      }
      const linksJson = await linksRes.json().catch(() => null);
      if (linksRes.ok && linksJson?.ok && Array.isArray(linksJson.shareLinks)) {
        setShareLinks(linksJson.shareLinks);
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

  const handleUpdateVisibility = async (nextAccess: string, nextListedIn: string, nextSourceAccess?: "private" | "public") => {
    setSavingVisibility(true);
    setError(null);
    try {
      const safeListedIn = nextAccess === "public" ? nextListedIn : nextListedIn === "explore" ? "none" : nextListedIn;
      const safeSourceAccess: "private" | "public" =
        nextAccess === "public" ? (nextSourceAccess ?? visibility?.sourceAccess ?? "private") : "private";
      const res = await fetch(`${base}/api/apps/${encodeURIComponent(appId)}/visibility`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: authHeaders(),
        body: JSON.stringify({ access: nextAccess, listedIn: safeListedIn, sourceAccess: safeSourceAccess }),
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

  const handleCreateShareLink = async () => {
    setCreatingShareLink(true);
    setError(null);
    setCopiedFreshUrl(false);
    try {
      const payload: Record<string, unknown> = {};
      if (shareLabel.trim()) payload.label = shareLabel.trim();
      if (sharePasscode.trim()) payload.passcode = sharePasscode.trim();
      const hours = Number(shareExpiresHours);
      if (Number.isFinite(hours) && hours > 0) payload.expiresInHours = hours;
      const res = await fetch(`${base}/api/apps/${encodeURIComponent(appId)}/share-links`, {
        method: "POST",
        credentials: "same-origin",
        headers: authHeaders(),
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        setError(json?.message ?? "Failed to create share link");
        return;
      }
      setFreshShareUrl(typeof json.shareUrl === "string" ? json.shareUrl : null);
      setShareLabel("");
      setSharePasscode("");
      await fetchSharingAndReadiness();
    } catch {
      setError("Failed to create share link");
    } finally {
      setCreatingShareLink(false);
    }
  };

  const handleRevokeShareLink = async (passId: string) => {
    setRevokingPassId(passId);
    setError(null);
    try {
      const res = await fetch(
        `${base}/api/apps/${encodeURIComponent(appId)}/share-links/${encodeURIComponent(passId)}`,
        {
          method: "DELETE",
          credentials: "same-origin",
          headers: authHeaders(),
        },
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        setError(json?.message ?? "Failed to revoke share link");
        return;
      }
      await fetchSharingAndReadiness();
    } catch {
      setError("Failed to revoke share link");
    } finally {
      setRevokingPassId(null);
    }
  };

  const handleCopyFreshUrl = async () => {
    if (!freshShareUrl) return;
    try {
      await navigator.clipboard.writeText(freshShareUrl);
      setCopiedFreshUrl(true);
    } catch {
      // Clipboard may be unavailable in non-HTTPS contexts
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
              {visibility.access === "link" && (
                <option value="link">有链接的人（旧版）</option>
              )}
              <option value="public">所有人</option>
            </select>
          </div>
          {visibility.access === "link" && (
            <div style={{ fontSize: "12px", color: "var(--text-secondary, #6b7280)" }}>
              当前为旧版链接公开模式，建议改回「只有我」并使用下方可随时作废的分享链接。
            </div>
          )}
          {visibility.access === "public" && (
            <>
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
              <label style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "12px" }}>
                <input
                  type="checkbox"
                  data-app-source-access-checkbox="true"
                  checked={visibility.sourceAccess === "public"}
                  disabled={savingVisibility}
                  onChange={(e) => void handleUpdateVisibility("public", visibility.listedIn, e.target.checked ? "public" : "private")}
                />
                <span>允许他人查看或二创源码（默认关闭）</span>
              </label>
            </>
          )}
          <div
            data-app-share-links-section="true"
            style={{
              marginTop: "6px",
              paddingTop: "8px",
              borderTop: "1px dashed var(--border, #e5e7eb)",
              display: "flex",
              flexDirection: "column",
              gap: "6px",
            }}
          >
            <div style={{ fontSize: "12.5px", fontWeight: 600 }}>可撤销分享链接（发给朋友/客户）</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" }}>
              <input
                type="text"
                data-share-link-label="true"
                value={shareLabel}
                onChange={(e) => setShareLabel(e.target.value)}
                placeholder="备注（可选）"
                style={{ flex: "1 1 110px", padding: "4px 8px", borderRadius: "6px", fontSize: "12px", border: "1px solid var(--border, #d1d5db)" }}
              />
              <input
                type="password"
                data-share-link-passcode="true"
                value={sharePasscode}
                onChange={(e) => setSharePasscode(e.target.value)}
                placeholder="口令 4-32 位（可选）"
                style={{ flex: "1 1 120px", padding: "4px 8px", borderRadius: "6px", fontSize: "12px", border: "1px solid var(--border, #d1d5db)" }}
              />
              <select
                data-share-link-expiry="true"
                value={shareExpiresHours}
                onChange={(e) => setShareExpiresHours(e.target.value)}
                style={{ padding: "4px 6px", borderRadius: "6px", fontSize: "12px" }}
              >
                <option value="24">24 小时</option>
                <option value="168">7 天</option>
                <option value="720">30 天</option>
                <option value="0">永久</option>
              </select>
              <button
                type="button"
                data-create-share-link-btn="true"
                disabled={creatingShareLink}
                onClick={() => void handleCreateShareLink()}
                style={{ padding: "4px 10px", borderRadius: "6px", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}
              >
                {creatingShareLink ? "生成中..." : "生成链接"}
              </button>
            </div>
            {freshShareUrl && (
              <div
                data-fresh-share-url="true"
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                  padding: "6px 8px",
                  borderRadius: "6px",
                  background: "rgba(16, 185, 129, 0.08)",
                  fontSize: "12px",
                }}
              >
                <code style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {freshShareUrl}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopyFreshUrl()}
                  style={{ padding: "3px 8px", borderRadius: "5px", fontSize: "12px", cursor: "pointer" }}
                >
                  {copiedFreshUrl ? "已复制" : "复制"}
                </button>
              </div>
            )}
            {shareLinks.filter((l) => l.active).length > 0 && (
              <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "4px" }}>
                {shareLinks
                  .filter((l) => l.active)
                  .map((link) => (
                    <li
                      key={link.passId}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: "8px",
                        fontSize: "12px",
                        padding: "4px 6px",
                        borderRadius: "6px",
                        background: "var(--surface-subtle, rgba(0,0,0,0.03))",
                      }}
                    >
                      <span>
                        <code>{link.tokenPrefix}…</code>
                        {link.label ? ` · ${link.label}` : ""}
                        {link.hasPasscode ? " · 口令保护" : ""}
                        {link.expiresAt ? ` · 有效期至 ${link.expiresAt.slice(0, 10)}` : " · 永久"}
                      </span>
                      <button
                        type="button"
                        disabled={revokingPassId === link.passId}
                        onClick={() => void handleRevokeShareLink(link.passId)}
                        style={{ padding: "2px 8px", borderRadius: "5px", fontSize: "11.5px", cursor: "pointer" }}
                      >
                        {revokingPassId === link.passId ? "作废中..." : "作废"}
                      </button>
                    </li>
                  ))}
              </ul>
            )}
          </div>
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
