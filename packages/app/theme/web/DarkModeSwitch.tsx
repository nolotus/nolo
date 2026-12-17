import "../theme-ui.css";
import React from "react";
import { useTranslation } from "app/i18n/react";
import type { ThemeMode } from "app/theme/themeModeBootstrap";
import { useThemeModeControl } from "./useThemeModeControl";
import { Sun as LuSun, Moon as LuMoon, Monitor as LuMonitor } from "lucide-react";
import { SlidingModeTabs } from "./SlidingModeTabs";

type DarkModeSwitchProps = {
  compact?: boolean;
  className?: string;
};

export const DarkModeSwitch: React.FC<DarkModeSwitchProps> = ({ compact = false, className }) => {
  const { t } = useTranslation();
  const { themeMode: active, applyThemeMode } = useThemeModeControl();

  return (
    <SlidingModeTabs<ThemeMode>
      active={active}
      onSelect={applyThemeMode}
      showLabel={false}
      className={[compact ? "mode-tabs-container--compact" : "", className].filter(Boolean).join(" ") || undefined}
      options={[
        { v: "light", i: <LuSun size={16} aria-hidden="true" />, l: t("settings.theme.light") },
        { v: "dark", i: <LuMoon size={16} aria-hidden="true" />, l: t("settings.theme.dark") },
        { v: "system", i: <LuMonitor size={16} aria-hidden="true" />, l: t("settings.theme.system") },
      ]}
    />
  );
};
