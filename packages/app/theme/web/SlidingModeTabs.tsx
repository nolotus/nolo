import React, { useLayoutEffect, useRef, useState } from "react";

export type SlidingTabOption<T extends string> = {
  v: T;
  i: React.ReactNode;
  l: string;
};

/**
 * 独立纯叶子滑块标签切换组件，供首屏侧边栏（DarkModeSwitch）与懒加载设置页（DensitySwitch）共享，
 * 避免侧边栏首屏 chunk 引入设置页 store 或图标依赖。
 */
export function SlidingModeTabs<T extends string>({
  active,
  options,
  onSelect,
  showLabel = true,
  className,
}: {
  active: T;
  options: readonly SlidingTabOption<T>[];
  onSelect: (value: T) => void;
  showLabel?: boolean;
  className?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [slider, setSlider] = useState({ left: 0, width: 0 });

  useLayoutEffect(() => {
    const activeEl = containerRef.current?.querySelector<HTMLElement>(`[data-active="true"]`);
    if (activeEl) {
      setSlider({ left: activeEl.offsetLeft, width: activeEl.offsetWidth });
    }
  }, [active]);

  return (
    <div
      className={["mode-tabs-container", className].filter(Boolean).join(" ")}
      ref={containerRef}
      style={{ "--s-left": `${slider.left}px`, "--s-width": `${slider.width}px` } as any}
    >
      {options.map((opt) => (
        <button
          type="button"
          key={opt.v}
          className="mode-tab-item"
          data-active={active === opt.v}
          onClick={() => onSelect(opt.v)}
          aria-label={opt.l}
        >
          {opt.i}
          {showLabel && <span>{opt.l}</span>}
        </button>
      ))}
    </div>
  );
}
