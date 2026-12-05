import React, { Suspense, lazy, useMemo } from "react";
import { useTranslation } from "app/i18n/react";
import { useUserPreference, useUserPreferencesActions } from "app/settings/userPreferencesStore";
import { useCurrentServer } from "app/settings/storeRuntimeServer";
import { useToken } from "identity";
import { getIsDesktopApp } from "app/utils/env";
import { normalizeServerOrigin } from "core/serverOrigin";
import ToggleSwitch from "render/web/ui/ToggleSwitch";

const ExternalReaderStateCenter = lazy(() => import("./ExternalReaderStateCenter"));

const SettingSection: React.FC<{
  title: string;
  description: string;
  children: React.ReactNode;
}> = ({ title, description, children }) => (
  <section className="setting-section">
    <div className="section-header">
      <h2 className="section-title">{title}</h2>
      <p className="section-description">{description}</p>
    </div>
    <div className="section-content">{children}</div>
  </section>
);

const DeveloperConfig: React.FC = () => {
  const { t } = useTranslation();
  const preferences = useUserPreferencesActions();
  const developerMode = useUserPreference((value) => value.developerModeEnabled);
  const diagnosticMode = useUserPreference((value) => value.diagnosticModeEnabled);
  const currentToken = useToken();
  const currentServer = useCurrentServer();
  const isDesktop = getIsDesktopApp();

  const serverBase = useMemo(() => {
    const configured = normalizeServerOrigin(currentServer);
    if (configured) return configured;
    return typeof window !== "undefined" ? window.location.origin : "";
  }, [currentServer]);

  const externalReaderServerBase = useMemo(() => {
    if (isDesktop && typeof window !== "undefined") {
      return window.location.origin;
    }
    return serverBase;
  }, [isDesktop, serverBase]);

  return (
    <div className="productivity-page developer-config-page">
      <h1 className="page-title">
        {t("settings.developer.title", "开发者")}
      </h1>

      <SettingSection
        title={t("settings.developer.developerMode.title", "开发者模式")}
        description={t(
          "settings.developer.developerMode.description",
          "开启后可使用诊断等面向开发者的功能。关闭时会同时关闭诊断模式。",
        )}
      >
        <ToggleSwitch
          checked={developerMode}
          onChange={(enabled) => void preferences.setDeveloperMode(enabled).catch(() => {})}
          label={t("settings.developer.developerMode.label", "开发者模式")}
        />
      </SettingSection>

      <SettingSection
        title={t("settings.developer.diagnosticMode.title", "诊断模式")}
        description={t(
          "settings.developer.diagnosticMode.description",
          "开启后可在对话菜单中复制诊断信息。",
        )}
      >
        <ToggleSwitch
          checked={developerMode && diagnosticMode}
          disabled={!developerMode}
          onChange={(enabled) => void preferences.setDiagnosticMode(enabled).catch(() => {})}
          label={t("settings.developer.diagnosticMode.label", "诊断模式")}
        />
      </SettingSection>

      {currentToken ? (
        <Suspense fallback={null}>
          <ExternalReaderStateCenter
            currentToken={currentToken}
            serverBase={externalReaderServerBase}
            isDesktop={isDesktop}
          />
        </Suspense>
      ) : null}
    </div>
  );
};

export default DeveloperConfig;
