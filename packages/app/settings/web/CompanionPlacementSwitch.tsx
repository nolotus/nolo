import React, { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "app/i18n/react";
import {
  useCompanionPlacement,
  setCompanionPlacement,
  type CompanionPlacement,
} from "app/layout/companionPlacementPreference";
import { PanelLeft as LuPanelLeft, PanelRight as LuPanelRight } from "lucide-react";

export type PanelPlacementValue = "start" | "end";

export const PanelPlacementSwitch: React.FC<{
  value: PanelPlacementValue;
  onChange: (value: PanelPlacementValue) => void;
  titleKey: string;
  titleFallback: string;
  startKey: string;
  endKey: string;
}> = ({ value, onChange, titleKey, titleFallback, startKey, endKey }) => {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  const [slider, setSlider] = useState({ left: 0, width: 0 });

  useLayoutEffect(() => {
    const activeEl = containerRef.current?.querySelector<HTMLElement>(`[data-active="true"]`);
    if (activeEl) {
      setSlider({ left: activeEl.offsetLeft, width: activeEl.offsetWidth });
    }
  }, [value]);

  const options: { v: PanelPlacementValue; l: string; i: React.ReactNode }[] = [
    { v: "start", l: t(startKey, "左侧"), i: <LuPanelLeft size={16} aria-hidden="true" /> },
    { v: "end", l: t(endKey, "右侧"), i: <LuPanelRight size={16} aria-hidden="true" /> },
  ];

  return (
    <div
      className="mode-tabs-container"
      ref={containerRef}
      style={{ "--s-left": `${slider.left}px`, "--s-width": `${slider.width}px` } as any}
      role="radiogroup"
      aria-label={t(titleKey, titleFallback)}
    >
      {options.map((opt) => (
        <button
          type="button"
          key={opt.v}
          role="radio"
          aria-checked={value === opt.v}
          className="mode-tab-item"
          data-active={value === opt.v}
          onClick={() => onChange(opt.v)}
          aria-label={opt.l}
        >
          {opt.i}
          <span>{opt.l}</span>
        </button>
      ))}
    </div>
  );
};

export const CompanionPlacementSwitch: React.FC = () => {
  const placement: CompanionPlacement = useCompanionPlacement();
  return (
    <PanelPlacementSwitch
      value={placement}
      onChange={setCompanionPlacement}
      titleKey="settings.appearance.companionPlacement.title"
      titleFallback="伴随面板位置"
      startKey="settings.appearance.companionPlacement.start"
      endKey="settings.appearance.companionPlacement.end"
    />
  );
};
