import React from "react";
import { useTranslation } from "app/i18n/react";
import { useStoreDeviceAppearance } from "../storeDeviceAppearance";
import { AlignJustify as LuAlignJustify, List as LuList } from "lucide-react";
import { SlidingModeTabs } from "./SlidingModeTabs";

export const DensitySwitch: React.FC = () => {
  const { t } = useTranslation();
  const { controller, snapshot } = useStoreDeviceAppearance();

  return (
    <SlidingModeTabs
      active={snapshot.density}
      onSelect={(density) => controller.updateAndPersist({ density })}
      options={[
        { v: "compact", i: <LuAlignJustify size={16} aria-hidden="true" />, l: t("settings.density.compact", "紧凑") },
        { v: "spacious", i: <LuList size={16} aria-hidden="true" />, l: t("settings.density.spacious", "宽松") },
      ]}
    />
  );
};
