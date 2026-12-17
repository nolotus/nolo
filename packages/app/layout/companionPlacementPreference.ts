// app/layout/companionPlacementPreference.ts — Companion / RightSidebar 左右布局偏好（local-first & SSR-safe）。
import { createPlacementPreference, type PanelPlacement } from "./createPlacementPreference";

export type CompanionPlacement = PanelPlacement;

export const DEFAULT_COMPANION_PLACEMENT: CompanionPlacement = "end";

const store = createPlacementPreference("nolo.companionPlacement.v1", DEFAULT_COMPANION_PLACEMENT);

export const normalizeCompanionPlacement = store.normalize;
export const setCompanionPlacement = store.set;
export const getCompanionPlacementSnapshot = store.getSnapshot;
export const getCompanionPlacement = store.get;
export const useCompanionPlacement = store.usePlacement;
export const resetCompanionPlacementForTests = store.resetForTests;
