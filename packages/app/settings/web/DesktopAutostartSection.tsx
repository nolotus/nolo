import React, { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "app/i18n/react";
import { getIsDesktopApp } from "app/utils/env";
import { toErrorMessage } from "core/errorMessage";
import type {
  DesktopAutostartStatus,
  DesktopAutostartUnsupportedReason,
} from "core/desktop/desktopAutostartTypes";
import { Switch } from "render/web/ui/Switch";

function describeUnsupportedReason(
  reason: DesktopAutostartUnsupportedReason | undefined,
  t: (key: string, fallback: string) => unknown,
): string {
  if (reason === "dev-build") {
    return String(
      t(
        "settings.machines.autostart.unsupportedDev",
        "当前为开发构建，仅正式安装的桌面客户端支持开机自启。",
      ),
    );
  }
  if (reason === "missing-launcher") {
    return String(
      t(
        "settings.machines.autostart.unsupportedMissingLauncher",
        "未检测到桌面客户端启动器文件，请重新安装桌面客户端后再试。",
      ),
    );
  }
  return String(
    t("settings.machines.autostart.unsupportedPlatform", "当前操作系统暂不支持开机自启。"),
  );
}

export const DesktopAutostartSection: React.FC = () => {
  const { t } = useTranslation();
  const isDesktop = getIsDesktopApp();
  const [status, setStatus] = useState<DesktopAutostartStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    if (!isDesktop) {
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch("/api/desktop/autostart", {
          method: "GET",
          cache: "no-store",
          signal: controller.signal,
        });
        const data = (await response.json()) as DesktopAutostartStatus & { error?: string };
        if (!mountedRef.current || controller.signal.aborted) return;
        if (!response.ok) {
          throw new Error(data?.error || "Failed to load autostart status");
        }
        setStatus(data);
        setError(null);
      } catch (err) {
        if (!mountedRef.current || controller.signal.aborted) return;
        setError(toErrorMessage(err));
      } finally {
        if (mountedRef.current && !controller.signal.aborted) {
          setLoading(false);
        }
      }
    })();

    return () => {
      mountedRef.current = false;
      controller.abort();
    };
  }, [isDesktop]);

  const updateAutostart = useCallback(
    async (next: { enabled: boolean; startMinimized?: boolean }) => {
      setSaving(true);
      setError(null);
      try {
        const response = await fetch("/api/desktop/autostart", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(next),
        });
        const data = (await response.json()) as DesktopAutostartStatus & { error?: string };
        if (!mountedRef.current) return;
        if (typeof data?.supported === "boolean") {
          setStatus(data);
        }
        if (!response.ok) {
          throw new Error(data?.error || "Failed to update autostart setting");
        }
      } catch (err) {
        if (mountedRef.current) {
          setError(toErrorMessage(err));
        }
      } finally {
        if (mountedRef.current) {
          setSaving(false);
        }
      }
    },
    [],
  );

  if (!isDesktop) return null;

  const supported = status?.supported ?? false;
  const enabled = status?.enabled ?? false;
  const startMinimized = status?.startMinimized ?? true;
  const controlsDisabled = loading || saving || !supported;

  return (
    <section className="setting-section" data-testid="desktop-autostart-section">
      <div className="section-header">
        <h2 className="section-title">
          {String(t("settings.machines.autostart.title", "桌面端开机自启"))}
        </h2>
        <p className="section-description">
          {String(
            t(
              "settings.machines.autostart.description",
              "登录系统后自动启动 Nolo Desktop，保持本机连接器与全局快捷键随时在线。",
            ),
          )}
        </p>
      </div>
      <div className="section-content">
        <Switch
          label={String(t("settings.machines.autostart.enableLabel", "开机自动启动"))}
          description={
            !loading && status && !status.supported
              ? describeUnsupportedReason(status.reason, t)
              : String(
                  t(
                    "settings.machines.autostart.enableHint",
                    "仅写入当前用户登录项，无需管理员权限；关闭主窗口将退出应用，如需保持后台在线请最小化窗口。",
                  ),
                )
          }
          checked={enabled}
          loading={loading || saving}
          disabled={controlsDisabled}
          onChange={(checked) => {
            void updateAutostart({ enabled: checked, startMinimized });
          }}
        />
        {supported && enabled ? (
          <Switch
            label={String(
              t("settings.machines.autostart.startMinimizedLabel", "开机自启时最小化窗口"),
            )}
            description={String(
              t(
                "settings.machines.autostart.startMinimizedHint",
                "开机后不抢占前台焦点，可通过系统托盘或全局快捷键随时唤起。",
              ),
            )}
            checked={startMinimized}
            loading={saving}
            disabled={controlsDisabled}
            onChange={(checked) => {
              void updateAutostart({ enabled: true, startMinimized: checked });
            }}
          />
        ) : null}
        {error ? (
          <div className="desktop-machine-alert desktop-machine-alert--error">{error}</div>
        ) : null}
      </div>
    </section>
  );
};

export default DesktopAutostartSection;
