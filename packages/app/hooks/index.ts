import { useAccountSession } from "identity/useAccountSession";
import type { AppDispatch } from "app/store";
import { useDispatch } from "react-redux";
import { useUiPluginsForSession } from "app/settings/userPreferencesStore";

export const useAppDispatch: () => AppDispatch = useDispatch;
export const useUiPlugins = () => useUiPluginsForSession(useAccountSession());
