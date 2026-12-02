import { useUserPreference } from "app/settings/userPreferencesStore";
import { useDeviceAppearanceSnapshot } from "./storeDeviceAppearance";

/** Account editor theme choices are independent of device-owned light/dark. */
export const useWebEditorCodeTheme = () => {
  const { isDark } = useDeviceAppearanceSnapshot();
  return useUserPreference((value) => isDark ? value.editorDarkCodeTheme : value.editorLightCodeTheme);
};
