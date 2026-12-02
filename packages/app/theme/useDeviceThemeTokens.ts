import { useMemo } from "react";
import { HEADER_HEIGHT } from "app/settings/layoutConstants";
import { useSidebarWidth } from "app/settings/localDevicePreferences";
import { useDeviceAppearanceSnapshot } from "./storeDeviceAppearance";
import { buildDeviceAppearanceTokens } from "./deviceAppearanceTokens";

export const useDeviceThemeTokens = () => {
  const snapshot = useDeviceAppearanceSnapshot();
  const sidebarWidth = useSidebarWidth();
  return useMemo(
    () => buildDeviceAppearanceTokens(snapshot, { sidebarWidth, headerHeight: HEADER_HEIGHT }),
    [snapshot, sidebarWidth],
  );
};
