// 文件路径: app/hooks/useElementSizeVar.ts
import { useEffect } from "react";

const defaultGetSize = (rect: DOMRectReadOnly) => rect.height;

export function useElementSizeVar(
    ref: React.RefObject<HTMLElement>,
    cssVarName: string,
    getSize: (rect: DOMRectReadOnly) => number = defaultGetSize
) {
    useEffect(() => {
        if (typeof window === "undefined" || typeof ResizeObserver === "undefined") return;
        const el = ref.current;
        if (!el) return;

        const observer = new ResizeObserver((entries) => {
            const entry = entries[0];
            if (!entry) return;
            const size = getSize(entry.contentRect);
            if (Number.isFinite(size)) {
                document.documentElement.style.setProperty(cssVarName, `${size}px`);
            }
        });

        observer.observe(el);

        return () => observer.disconnect();
    }, [ref, cssVarName, getSize]);
}