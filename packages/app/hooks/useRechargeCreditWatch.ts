/**
 * useRechargeCreditWatch — 「确认中」余额轮询 + 到账广播。
 *
 * 设计：
 * - 纯 hook、可挂在任何页面；Recharge 用它做 confirming→credited/delayed，
 *   全局（如 MainLayout）也可复用做「余额增加 → toast」。
 * - 轮询不依赖 Redux：直接调 fetchAccountProfile 拿最新余额，命中后由
 *   onCredited 决定是否 updateAccountProfile（避免与 useAccountProfileRefresh
 *   的写入语义重复）。
 * - 每 3s 一次、最多 13 次（≈40s），与 rechargeOrderState 的常量一致。
 */

import { useEffect, useRef } from "react";

import { fetchAccountProfile } from "identity/accountProfile";
import { useAccountSessionService } from "app/store";
import { useSessionSnapshot } from "app/sessionSnapshot";
import { useUserId } from "identity";

export interface CreditWatchOptions {
  /** 为 true 时启动/继续轮询 */
  active: boolean;
  /** 基线余额；轮询中余额 > baseline 即判定到账 */
  baseline?: number;
  intervalMs?: number;
  maxAttempts?: number;
  /** 命中到账：参数为新余额与增量 */
  onCredited?: (balance: number, delta: number) => void;
  /** 次数用尽仍未到账 */
  onTimeout?: () => void;
}

export const useRechargeCreditWatch = (options: CreditWatchOptions): void => {
  const {
    active,
    baseline,
    intervalMs = 3_000,
    maxAttempts = 13,
    onCredited,
    onTimeout,
  } = options;
  // 会话 Core（非 Redux 读端）：service.getSnapshot()/updateAccountProfile 都直接
  // 委托给它，这里读 activeToken、到账后写回 profile 与旧 service 路径等价。
  const accountSession = useAccountSessionService();
  const userId = useUserId();
  // 远端服务器改走会话快照桥（server = selectRemoteServer 输出），不经 Redux。
  const serverUrl = useSessionSnapshot().server;
  // 回调用 ref 持有，避免父组件每次渲染重建导致轮询重启
  const callbacksRef = useRef({ onCredited, onTimeout });
  callbacksRef.current = { onCredited, onTimeout };

  useEffect(() => {
    if (!active || !accountSession || !userId) return;
    const token = accountSession.getSnapshot().activeToken;
    if (!token || !serverUrl) return;

    const safeIntervalMs =
      Number.isFinite(intervalMs) && intervalMs > 0
        ? Math.min(Math.floor(intervalMs), 2_147_483_647)
        : 3_000;
    const safeMaxAttempts =
      Number.isFinite(maxAttempts) && maxAttempts >= 1
        ? Math.floor(maxAttempts)
        : 13;

    let cancelled = false;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const tick = async () => {
      if (cancelled) return;
      attempts += 1;
      try {
        const profile = await fetchAccountProfile({
          serverUrl,
          token,
          userId,
        });
        if (cancelled) return;
        const next = profile?.balance;
        if (
          typeof next === "number" &&
          Number.isFinite(next) &&
          typeof baseline === "number" &&
          Number.isFinite(baseline) &&
          next > baseline
        ) {
          accountSession.updateAccountProfile(profile);
          callbacksRef.current.onCredited?.(next, next - baseline);
          return;
        }
      } catch {
        /* 单次失败静默，继续下一轮 */
      }
      if (cancelled) return;
      if (attempts >= safeMaxAttempts) {
        callbacksRef.current.onTimeout?.();
        return;
      }
      timer = setTimeout(tick, safeIntervalMs);
    };

    timer = setTimeout(tick, safeIntervalMs);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [accountSession, active, baseline, intervalMs, maxAttempts, serverUrl, userId]);
};
