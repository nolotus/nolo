// 文件: render/web/ui/toastStore.ts
//
// Toast 的状态存储（无 JSX、无样式、无 DOM 依赖的纯 TS）。
//
// 为什么单独成文件：app/utils/toast.ts 这类非 UI 模块（以及它的下游
// ai/token/saveTokenRecord → CLI / agent run worker）只需要 toastManager，
// 不需要组件。此前 toastManager 住在 Toast.tsx，而它静态 import
// toast.styles.ts——StyleX 的 create/keyframes 是编译期 API，bun 裸运行时
// （非 test、非 esbuild bundle）加载即崩：
// "Unexpected 'stylex.keyframes' call at runtime"。
// 2026-09-02 stylex-phase3 合入 alpha 后，本地 run worker 经
// cli → saveTokenRecord → app/utils/toast → Toast.tsx → toast.styles.ts
// 链条启动即崩（review 通道整体不可用）。拆分后非 UI 下游只接本文件，
// StyleX 载体留在组件侧。

import { atom } from "nanostores";
import type { ReactNode } from "react";

export type ToastType = "success" | "error" | "loading" | "default";

export interface InternalToast {
  id: string;
  title: ReactNode;
  description?: ReactNode;
  action?: { label: string; onClick: () => void };
  position?: { x: number; y: number };
  type?: ToastType;
  icon?: ReactNode;
  timeout?: number;
  phase: "entering" | "visible" | "exiting";
}

type Listener = () => void;

// Must match the CSS transition duration (.toast-root transition) so exits
// finish before the node is removed.
const EXIT_MS = 320;
// 32-bit signed max for setTimeout; larger values overflow to ~1ms in JS runtimes.
const MAX_TIMEOUT_MS = 2_147_483_647;

// requestAnimationFrame 在裸 bun（CLI / run worker）里不存在；这些环境下
// toast 永远不会被渲染，用 setTimeout 兜底保证调用方不崩。
const raf = (cb: () => void): void => {
  if (typeof globalThis.requestAnimationFrame === "function") {
    try {
      globalThis.requestAnimationFrame(cb);
      return;
    } catch {
      // Partial DOM shims may expose a non-callable stub; fall back to setTimeout.
    }
  }
  setTimeout(cb, 16);
};

export class ToastStore {
  readonly $toasts = atom<InternalToast[]>([]);
  private nextId = 0;
  private autoDismissTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private exitTimers = new Map<string, ReturnType<typeof setTimeout>>();

  private clearTimer(map: Map<string, ReturnType<typeof setTimeout>>, id: string) {
    const timer = map.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      map.delete(id);
    }
  }

  private scheduleRemoval(id: string) {
    this.clearTimer(this.exitTimers, id);
    const timer = setTimeout(() => {
      this.exitTimers.delete(id);
      const current = this.$toasts.get();
      if (current.some((t) => t.id === id)) {
        this.$toasts.set(current.filter((t) => t.id !== id));
      }
    }, EXIT_MS);
    this.exitTimers.set(id, timer);
  }

  subscribe = (listener: Listener): (() => void) =>
    this.$toasts.listen(() => listener());

  getSnapshot = (): InternalToast[] => this.$toasts.get();

  add(item: {
    id?: string;
    title: ReactNode;
    description?: ReactNode;
    action?: { label: string; onClick: () => void };
    position?: { x: number; y: number };
    type?: ToastType;
    icon?: ReactNode;
    timeout?: number;
  }): string {
    const id = item.id ?? `toast-${++this.nextId}`;
    this.clearTimer(this.autoDismissTimers, id);
    this.clearTimer(this.exitTimers, id);

    const filtered = this.$toasts.get().filter((t) => t.id !== id);
    const entry: InternalToast = { ...item, id, phase: "entering" };
    this.$toasts.set([...filtered, entry]);

    // entering → visible next frame; removing data-starting-style fires the
    // CSS enter transition. Only transition if still entering so an immediate
    // close(id) is never overwritten back to "visible".
    raf(() =>
      raf(() => {
        const current = this.$toasts.get();
        if (!current.some((t) => t.id === id && t.phase === "entering")) return;
        this.$toasts.set(
          current.map((t) =>
            t.id === id && t.phase === "entering" ? { ...t, phase: "visible" } : t,
          ),
        );
      }),
    );

    if (
      typeof item.timeout === "number" &&
      Number.isFinite(item.timeout) &&
      item.timeout > 0
    ) {
      const delay = Math.min(item.timeout, MAX_TIMEOUT_MS);
      const timer = setTimeout(() => {
        this.autoDismissTimers.delete(id);
        this.close(id);
      }, delay);
      this.autoDismissTimers.set(id, timer);
    }

    return id;
  }

  close(id?: string) {
    const current = this.$toasts.get();
    if (id !== undefined) {
      if (!id) return;
      const target = current.find((t) => t.id === id);
      if (!target || target.phase === "exiting") return;
      this.clearTimer(this.autoDismissTimers, id);
      this.$toasts.set(
        current.map((t) => (t.id === id ? { ...t, phase: "exiting" } : t)),
      );
      this.scheduleRemoval(id);
      return;
    }

    const active = current.filter((t) => t.phase !== "exiting");
    if (active.length === 0) return;
    const closingIds = active.map((t) => t.id);
    this.$toasts.set(
      current.map((t) => (t.phase === "exiting" ? t : { ...t, phase: "exiting" })),
    );
    for (const closingId of closingIds) {
      this.clearTimer(this.autoDismissTimers, closingId);
      this.scheduleRemoval(closingId);
    }
  }
}

// Module-level toast manager — usable from outside React (toast.ts adapter).
export const toastManager = new ToastStore();
