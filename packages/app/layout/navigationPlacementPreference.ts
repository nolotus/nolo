// app/layout/navigationPlacementPreference.ts — Navigation 左右布局偏好（local-first & SSR-safe）。
import { createPlacementPreference, type PanelPlacement } from "./createPlacementPreference";

export type NavigationPlacement = PanelPlacement;

export const DEFAULT_NAVIGATION_PLACEMENT: NavigationPlacement = "start";

const store = createPlacementPreference("nolo.navigationPlacement.v1", DEFAULT_NAVIGATION_PLACEMENT);

export const normalizeNavigationPlacement = store.normalize;
export const setNavigationPlacement = store.set;
export const getNavigationPlacementSnapshot = store.getSnapshot;
export const getNavigationPlacement = store.get;
export const useNavigationPlacement = store.usePlacement;
export const resetNavigationPlacementForTests = store.resetForTests;
