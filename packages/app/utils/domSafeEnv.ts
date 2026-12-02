// ── DOM 安全的环境探测（Web / RN-Hermes 共用）─────────────────────────────
// RN（Hermes，无 DOM）里 `window.location` 与 `localStorage` 可能完全不存在，
// 直接读会抛 ReferenceError / TypeError。共享 hook（如 useMyContentItems）在两端
// 都会跑，所以探测逻辑收在这里一处，杜绝各写一遍守卫而漂移。
//
// 语义：探测不到 == 无该能力（不是错误），调用方按「关闭」处理。

/** 是否存在可读的 window.location.hostname（RN 下为 false）。 */
export const hasWindowLocation = (): boolean =>
  typeof window !== "undefined" &&
  !!window.location &&
  typeof window.location.hostname === "string";

/** 本机环回地址判定；无 window/location 时一律 false。 */
export const isLoopbackHostname = (): boolean =>
  hasWindowLocation() &&
  /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname);

/**
 * 读 localStorage 值。无 localStorage（RN）或访问抛错（隐私模式/被禁用）
 * 时按「未设置」返回 null，绝不抛出。
 */
export const readLocalStorageItem = (key: string): string | null => {
  try {
    if (typeof localStorage === "undefined" || !localStorage) return null;
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

/** 调试开关：localStorage 值为字符串 "1" 才算开启。 */
export const isDebugFlagEnabled = (key: string): boolean =>
  readLocalStorageItem(key) === "1";
