import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "app/i18n/react";
import { Laptop, RefreshCw, ShieldAlert, Smartphone, Server } from "lucide-react";
import { useCurrentServer } from "app/settings/storeRuntimeServer";
import { getOrCreateClientDeviceId } from "identity/clientDeviceId";
import { useToken } from "identity";
import { toast } from "app/utils/toast";
import Button from "render/web/ui/Button";
import SettingSection from "./chat-config/SettingSection";
import {
  migrateTenantBetweenNodes,
  type MigrationProgress,
} from "database/sync/nodeMigrationClient";

export interface ManagedDeviceItem {
  deviceId: string;
  name?: string;
  platform?: string;
  storageRole?: "thin-cache" | "selective-pin" | "durable-anchor";
  lastSeenAt?: number;
  revokedAt?: number;
  wipeRequested?: boolean;
}

function normalizeServerUrl(origin: string | null | undefined): string {
  return (origin ?? "").trim().replace(/\/+$/, "");
}

export const SyncAndDevicesSection: React.FC = () => {
  const { i18n } = useTranslation();
  const isZh = i18n.language?.startsWith("zh");
  const rawServer = useCurrentServer();
  const currentServer = useMemo(() => normalizeServerUrl(rawServer), [rawServer]);
  const token = useToken();

  const [devices, setDevices] = useState<ManagedDeviceItem[]>([]);
  const [loadingDevices, setLoadingDevices] = useState(false);
  const [loadError, setLoadError] = useState<string>("");
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const [targetOrigin, setTargetOrigin] = useState("");
  const [targetToken, setTargetToken] = useState("");
  const [migrating, setMigrating] = useState(false);
  const [migrationStatus, setMigrationStatus] = useState<string>("");

  const abortRef = useRef<AbortController | null>(null);
  const sessionGenRef = useRef(0);

  const authOnlyHeaders = useMemo<Record<string, string> | undefined>(() => {
    if (!token) return undefined;
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    const deviceId = getOrCreateClientDeviceId();
    if (deviceId) headers["X-Nolo-Device-Id"] = deviceId;
    return headers;
  }, [token]);

  const loadDevices = useCallback(async () => {
    sessionGenRef.current += 1;
    const gen = sessionGenRef.current;
    if (!currentServer || !token) {
      abortRef.current?.abort();
      abortRef.current = null;
      setDevices([]);
      setLoadingDevices(false);
      setLoadError("");
      setConfirmRevokeId(null);
      setRevokingId(null);
      setMigrating(false);
      setTargetToken("");
      setMigrationStatus("");
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoadingDevices(true);
    setLoadError("");
    try {
      const res = await fetch(`${currentServer}/api/v1/auth/devices`, {
        method: "GET",
        headers: authOnlyHeaders,
        signal: controller.signal,
      });
      if (controller.signal.aborted || abortRef.current !== controller || sessionGenRef.current !== gen) {
        return;
      }
      if (!res.ok) {
        setLoadError(
          isZh ? `加载设备列表失败（HTTP ${res.status}）` : `Failed to load devices (HTTP ${res.status})`,
        );
        return;
      }
      const body = (await res.json()) as { devices?: ManagedDeviceItem[] };
      if (controller.signal.aborted || abortRef.current !== controller || sessionGenRef.current !== gen) {
        return;
      }
      if (Array.isArray(body.devices)) {
        setDevices(body.devices);
      }
    } catch (err) {
      if (
        (err as { name?: string })?.name === "AbortError" ||
        controller.signal.aborted ||
        abortRef.current !== controller ||
        sessionGenRef.current !== gen
      ) {
        return;
      }
      setLoadError(isZh ? "加载设备列表时发生网络错误" : "Network error while loading devices");
    } finally {
      if (abortRef.current === controller && sessionGenRef.current === gen) {
        setLoadingDevices(false);
      }
    }
  }, [authOnlyHeaders, currentServer, isZh, token]);

  useEffect(() => {
    void loadDevices();
    return () => {
      abortRef.current?.abort();
    };
  }, [loadDevices]);

  const handleRevokeDevice = useCallback(
    async (deviceId: string) => {
      if (!currentServer || !token) return;
      const gen = sessionGenRef.current;
      setRevokingId(deviceId);
      setConfirmRevokeId(null);
      try {
        const res = await fetch(
          `${currentServer}/api/v1/auth/devices?deviceId=${encodeURIComponent(deviceId)}&wipeLocalCache=true`,
          {
            method: "DELETE",
            headers: authOnlyHeaders,
          },
        );
        if (sessionGenRef.current !== gen) return;
        if (!res.ok) {
          toast.error(isZh ? "撤销设备失败" : "Failed to revoke device");
          return;
        }
        toast.success(
          isZh ? "已撤销设备并下发本地缓存清除指令" : "Device revoked & local cache wipe requested",
        );
        await loadDevices();
      } catch {
        if (sessionGenRef.current !== gen) return;
        toast.error(isZh ? "撤销设备时发生网络错误" : "Network error while revoking device");
      } finally {
        if (sessionGenRef.current === gen) {
          setRevokingId(null);
        }
      }
    },
    [authOnlyHeaders, currentServer, isZh, loadDevices, token],
  );

  const handleMigrate = useCallback(
    async (dryRun: boolean) => {
      const trimmedOrigin = normalizeServerUrl(targetOrigin);
      const trimmedTargetToken = targetToken.trim();
      if (!currentServer || !token || !trimmedOrigin) {
        toast.error(isZh ? "请输入目标服务器地址" : "Enter a target server URL");
        return;
      }
      if (!trimmedTargetToken) {
        toast.error(
          isZh ? "请输入目标服务器的访问令牌（不会转发当前节点令牌）" : "Enter the target server access token (source token is never forwarded)",
        );
        return;
      }
      setMigrating(true);
      setMigrationStatus(isZh ? "准备中..." : "Preparing...");
      try {
        const summary = await migrateTenantBetweenNodes({
          sourceOrigin: currentServer,
          targetOrigin: trimmedOrigin,
          sourceToken: token,
          targetToken: trimmedTargetToken,
          dryRun,
          onProgress: (p: MigrationProgress) => {
            setMigrationStatus(
              `${p.phase} · ${p.importedRecords}/${p.exportedRecords} records · ${p.uploadedBlobs}/${p.missingBlobs} blobs`,
            );
          },
        });
        const msg = dryRun
          ? isZh
            ? `预检完成：${summary.exportedRecords} 条记录，待上传 ${summary.missingBlobs} 个文件`
            : `Dry-run: ${summary.exportedRecords} records, ${summary.missingBlobs} missing blobs`
          : isZh
            ? `迁移完成：导入 ${summary.importedRecords} 条记录，上传 ${summary.uploadedBlobs} 个文件`
            : `Migration done: ${summary.importedRecords} records, ${summary.uploadedBlobs} blobs uploaded`;
        setMigrationStatus(msg);
        toast.success(msg);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setMigrationStatus(message);
        toast.error(message);
      } finally {
        setMigrating(false);
      }
    },
    [currentServer, isZh, targetOrigin, targetToken, token],
  );

  return (
    <SettingSection
      title={isZh ? "多端设备与节点迁移" : "Devices & Node Migration"}
      description={
        isZh
          ? "管理已登录设备的分层缓存角色、远程撤销丢失设备，或将数据迁移到另一台 Nolo 服务器。"
          : "Manage signed-in device storage roles, remotely revoke & wipe lost devices, or migrate your data to another Nolo server."
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <strong style={{ fontSize: 13 }}>
              {isZh ? "已连接设备" : "Connected Devices"}
            </strong>
            <Button
              size="small"
              variant="secondary"
              disabled={loadingDevices}
              onClick={() => void loadDevices()}
            >
              <RefreshCw size={13} />
              <span>{isZh ? "刷新" : "Refresh"}</span>
            </Button>
          </div>
          {loadError ? (
            <div style={{ fontSize: 12, color: "var(--danger, #dc2626)" }}>{loadError}</div>
          ) : devices.length === 0 ? (
            <div style={{ fontSize: 12, opacity: 0.7 }}>
              {isZh ? "暂无已注册设备记录" : "No registered devices yet."}
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {devices.map((dev) => {
                const isRevoked = typeof dev.revokedAt === "number" && dev.revokedAt > 0;
                const isConfirming = confirmRevokeId === dev.deviceId;
                const Icon = dev.storageRole === "thin-cache" ? Smartphone : Laptop;
                return (
                  <div
                    key={dev.deviceId}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      padding: "8px 10px",
                      borderRadius: 8,
                      border: "1px solid var(--border, rgba(128,128,128,0.2))",
                      gap: 10,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                      <Icon size={15} />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13, fontWeight: 500 }}>
                          {dev.name || dev.deviceId}
                          {isRevoked ? (isZh ? "（已撤销）" : " (Revoked)") : ""}
                        </div>
                        <div style={{ fontSize: 11, opacity: 0.7 }}>
                          {dev.platform || "unknown"} · {dev.storageRole || "thin-cache"}
                        </div>
                      </div>
                    </div>
                    {!isRevoked && (
                      <div style={{ display: "flex", gap: 6 }}>
                        {isConfirming ? (
                          <>
                            <Button
                              size="small"
                              variant="secondary"
                              onClick={() => setConfirmRevokeId(null)}
                            >
                              {isZh ? "取消" : "Cancel"}
                            </Button>
                            <Button
                              size="small"
                              disabled={revokingId === dev.deviceId}
                              onClick={() => void handleRevokeDevice(dev.deviceId)}
                            >
                              <ShieldAlert size={13} />
                              <span>{isZh ? "确认撤销并擦除" : "Confirm Revoke"}</span>
                            </Button>
                          </>
                        ) : (
                          <Button
                            size="small"
                            variant="secondary"
                            disabled={revokingId === dev.deviceId}
                            onClick={() => setConfirmRevokeId(dev.deviceId)}
                          >
                            <ShieldAlert size={13} />
                            <span>{isZh ? "远程撤销" : "Revoke & Wipe"}</span>
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <Server size={14} />
            <strong style={{ fontSize: 13 }}>
              {isZh ? "跨节点迁移" : "Cross-Node Migration"}
            </strong>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input
              type="url"
              aria-label={isZh ? "目标服务器地址" : "Target server URL"}
              value={targetOrigin}
              onChange={(e) => setTargetOrigin(e.target.value)}
              placeholder="https://node-b.example.com"
              style={{
                flex: "1 1 200px",
                padding: "6px 10px",
                borderRadius: 6,
                border: "1px solid var(--border, rgba(128,128,128,0.3))",
                background: "transparent",
                fontSize: 13,
              }}
            />
            <input
              type="password"
              aria-label={isZh ? "目标服务器访问令牌" : "Target server access token"}
              value={targetToken}
              onChange={(e) => setTargetToken(e.target.value)}
              placeholder={isZh ? "目标节点访问令牌" : "Target node access token"}
              style={{
                flex: "1 1 180px",
                padding: "6px 10px",
                borderRadius: 6,
                border: "1px solid var(--border, rgba(128,128,128,0.3))",
                background: "transparent",
                fontSize: 13,
              }}
            />
            <Button
              size="small"
              variant="secondary"
              disabled={migrating || !targetOrigin.trim() || !targetToken.trim()}
              onClick={() => void handleMigrate(true)}
            >
              {isZh ? "预检 (Dry Run)" : "Dry Run"}
            </Button>
            <Button
              size="small"
              disabled={migrating || !targetOrigin.trim() || !targetToken.trim()}
              onClick={() => void handleMigrate(false)}
            >
              {isZh ? "开始迁移" : "Migrate"}
            </Button>
          </div>
          {migrationStatus ? (
            <div style={{ fontSize: 12, opacity: 0.8 }}>{migrationStatus}</div>
          ) : null}
        </div>
      </div>
    </SettingSection>
  );
};
