import React, { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "app/i18n/react";
import { ShieldCheck as LuShieldCheck, Trash2 as LuTrash2 } from "lucide-react";
import Button from "render/web/ui/Button";
import { Dialog } from "render/web/ui/modal/Dialog";
import { toast } from "app/utils/toast";

export interface AuthorizedAppResourceItem {
  alias: string;
  kind: string;
  bindingMode: "fixed" | "user";
  operations: string[];
  resourceId?: string;
  externalDataNotice?: string;
}

export interface AuthorizedAppGrantItem {
  appId: string;
  appName: string;
  publisherId: string;
  status: "active" | "revoked";
  grantRevision: number;
  updatedAt: string;
  revokedAt?: string;
  resources: AuthorizedAppResourceItem[];
}

export interface AuthorizedAppsSectionProps {
  serverOrigin: string;
  token?: string | null;
}

function describeScope(ops: string[]): string {
  const canWrite = ops.some((op) => op === "write" || op === "append" || op === "invoke");
  const canRead = ops.some((op) => op === "read" || op === "query" || op === "schema_read");
  if (canRead && canWrite) return "读取与修改";
  if (canWrite) return "修改";
  return "只读";
}

export const AuthorizedAppsSection: React.FC<AuthorizedAppsSectionProps> = ({
  serverOrigin,
  token,
}) => {
  const { t } = useTranslation();
  const [grants, setGrants] = useState<AuthorizedAppGrantItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<AuthorizedAppGrantItem | null>(null);
  const [revoking, setRevoking] = useState(false);

  const base = serverOrigin.replace(/\/+$/, "");
  const mountedRef = useRef(true);
  const loadGenRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadGenRef.current += 1;
      loadAbortRef.current?.abort();
      loadAbortRef.current = null;
    };
  }, []);

  const loadGrants = useCallback(async () => {
    loadAbortRef.current?.abort();
    loadAbortRef.current = null;
    const gen = ++loadGenRef.current;
    const controller = new AbortController();
    loadAbortRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${base}/api/me/app-grants`, {
        method: "GET",
        credentials: "same-origin",
        signal: controller.signal,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          "X-Nolo-App-Runtime": "1",
        },
      });
      const json = await res.json().catch(() => null);
      if (!mountedRef.current || gen !== loadGenRef.current || controller.signal.aborted) {
        return;
      }
      if (!res.ok || !json?.ok) {
        setError(t("accountSecurity.authorizedAppsLoadError", "无法加载已授权应用列表"));
        return;
      }
      setGrants(Array.isArray(json.grants) ? (json.grants as AuthorizedAppGrantItem[]) : []);
    } catch {
      if (!mountedRef.current || gen !== loadGenRef.current || controller.signal.aborted) {
        return;
      }
      setError(t("accountSecurity.authorizedAppsLoadError", "无法加载已授权应用列表"));
    } finally {
      if (loadAbortRef.current === controller) {
        loadAbortRef.current = null;
      }
      if (mountedRef.current && gen === loadGenRef.current) {
        setLoading(false);
      }
    }
  }, [base, t, token]);

  useEffect(() => {
    void loadGrants();
    return () => {
      loadGenRef.current += 1;
      loadAbortRef.current?.abort();
      loadAbortRef.current = null;
    };
  }, [loadGrants]);

  const handleConfirmRevoke = async () => {
    if (!confirmTarget || revoking) return;
    setRevoking(true);
    try {
      const res = await fetch(
        `${base}/api/apps/${encodeURIComponent(confirmTarget.appId)}/user-grant`,
        {
          method: "DELETE",
          credentials: "same-origin",
          headers: {
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            "X-Nolo-App-Runtime": "1",
          },
        },
      );
      if (!res.ok) {
        toast.error(t("accountSecurity.revokeAppFailed", "撤销授权失败，请重试"));
        return;
      }
      toast.success(
        t(
          "accountSecurity.revokeAppSuccess",
          "已撤销应用授权，你的个人数据仍保留在账号中",
        ),
      );
      if (!mountedRef.current) return;
      setConfirmTarget(null);
      await loadGrants();
    } catch {
      if (mountedRef.current) {
        toast.error(t("accountSecurity.revokeAppFailed", "撤销授权失败，请重试"));
      }
    } finally {
      if (mountedRef.current) {
        setRevoking(false);
      }
    }
  };

  return (
    <section
      className="settings-section"
      aria-label={t("accountSecurity.authorizedAppsTitle", "已授权应用")}
      data-authorized-apps-section="true"
    >
      <div className="settings-section-header">
        <h3>{t("accountSecurity.authorizedAppsTitle", "已授权应用")}</h3>
        <p className="settings-section-desc">
          {t(
            "accountSecurity.authorizedAppsDesc",
            "查看已获得你数据访问权限的应用。撤销授权会立即停止应用访问，但会保留你的个人表格和记录。",
          )}
        </p>
      </div>

      {loading && grants.length === 0 ? (
        <p className="settings-muted">{t("loading", "加载中...")}</p>
      ) : error ? (
        <div role="alert" className="settings-error">
          {error}
        </div>
      ) : grants.length === 0 ? (
        <p className="settings-muted" data-authorized-apps-empty="true">
          {t("accountSecurity.authorizedAppsEmpty", "暂无已授权应用")}
        </p>
      ) : (
        <div className="authorized-apps-list" style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
          {grants.map((item) => (
            <div
              key={item.appId}
              className="profile-item"
              data-authorized-app-id={item.appId}
              data-authorized-app-status={item.status}
            >
              <div className="profile-item-main" style={{ alignItems: "flex-start" }}>
                <div className="profile-item-icon">
                  <LuShieldCheck size={18} aria-hidden="true" />
                </div>
                <div className="profile-item-content" style={{ flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    <span className="profile-item-label">{item.appName}</span>
                    <span style={{ fontSize: "12px", opacity: 0.75 }}>
                      {item.status === "active"
                        ? t("accountSecurity.grantActive", "已授权")
                        : t("accountSecurity.grantRevoked", "已撤销")}
                    </span>
                  </div>
                  <div style={{ fontSize: "12px", opacity: 0.8, marginTop: "4px" }}>
                    {item.resources.length === 0
                      ? t("accountSecurity.noResourcePermissions", "无数据权限")
                      : item.resources.map((r) => (
                          <div key={r.alias}>
                            {r.alias}（{r.kind} · {describeScope(r.operations)}）
                          </div>
                        ))}
                  </div>
                </div>
                {item.status === "active" && (
                  <Button
                    variant="secondary"
                    size="small"
                    data-revoke-app-grant={item.appId}
                    onClick={() => setConfirmTarget(item)}
                  >
                    <LuTrash2 size={14} aria-hidden="true" />{" "}
                    {t("accountSecurity.revokeAppButton", "撤销授权")}
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <Dialog
        isOpen={Boolean(confirmTarget)}
        onClose={() => !revoking && setConfirmTarget(null)}
        title={t("accountSecurity.revokeAppConfirmTitle", "撤销应用授权")}
        isActionDisabled={revoking}
        actions={
          <>
            <Button
              variant="secondary"
              size="small"
              disabled={revoking}
              onClick={() => setConfirmTarget(null)}
            >
              {t("cancel", "取消")}
            </Button>
            <Button
              variant="danger"
              size="small"
              loading={revoking}
              disabled={revoking}
              data-confirm-revoke-app-grant={confirmTarget?.appId}
              onClick={() => void handleConfirmRevoke()}
            >
              {t("accountSecurity.revokeAppConfirmButton", "确认撤销")}
            </Button>
          </>
        }
      >
        <p style={{ margin: 0, fontSize: "14px", lineHeight: 1.5 }}>
          {t(
            "accountSecurity.revokeAppConfirmBody",
            `撤销「${confirmTarget?.appName ?? ""}」的数据访问授权后，应用将无法再读取或修改你的数据。你在该应用中保存的个人表格和记录会继续保留在你的账号中。`,
          )}
        </p>
      </Dialog>
    </section>
  );
};

export default AuthorizedAppsSection;
