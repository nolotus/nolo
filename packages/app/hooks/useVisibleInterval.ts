// packages/app/hooks/useVisibleInterval.ts
//
// 统一的页面可见性感知轮询 Hook：
// - 标签页处于 hidden 状态时自动跳过回调，避免后台空转请求与电池/CPU 消耗
// - 通过 ref 持有最新 callback，不因闭包变化频繁重建定时器
// - 组件卸载自动清理定时器

import { useEffect, useRef } from "react";

export function useVisibleInterval(
  callback: () => void,
  delayMs: number | null | undefined,
  options?: { immediate?: boolean },
): void {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;
  const immediate = options?.immediate ?? false;

  useEffect(() => {
    if (delayMs == null || !Number.isFinite(delayMs) || delayMs <= 0) return;

    const runIfVisible = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      callbackRef.current();
    };

    if (immediate) {
      runIfVisible();
    }

    const id = setInterval(runIfVisible, delayMs);
    return () => clearInterval(id);
  }, [delayMs, immediate]);
}
