import React from "react";
import {
  useNavigationPlacement,
  setNavigationPlacement,
  type NavigationPlacement,
} from "app/layout/navigationPlacementPreference";
import { PanelPlacementSwitch } from "./CompanionPlacementSwitch";

export const NavigationPlacementSwitch: React.FC = () => {
  const placement: NavigationPlacement = useNavigationPlacement();
  return (
    <PanelPlacementSwitch
      value={placement}
      onChange={setNavigationPlacement}
      titleKey="settings.appearance.navigationPlacement.title"
      titleFallback="导航位置"
      startKey="settings.appearance.navigationPlacement.start"
      endKey="settings.appearance.navigationPlacement.end"
    />
  );
};
