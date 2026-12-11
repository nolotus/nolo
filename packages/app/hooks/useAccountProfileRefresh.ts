import { useRemoteServer } from "app/settings/storeRuntimeServer";
import { useEffect } from "react";

import { fetchAccountProfile } from "identity/accountProfile";
import { useAccountSessionService } from "app/store";
import { useUserId } from "identity";

/**
 * Profile refresh through the explicit AccountSessionService (Phase 5).
 *
 * Replaces the retired `dispatch(fetchUserProfile())` legacy thunk at the
 * lifecycle call sites (input composer, sidebar/topbar user menus, recharge
 * return): the refresh reads the request context from the owning session
 * runtime (token/userId) plus the selected remote server, and commits the
 * result back through `service.updateAccountProfile`. There is no Redux auth
 * slice anymore — nothing is dispatched and no `state.auth` mirror exists.
 *
 * `refreshVersion` makes the refresh re-triggerable inside one mounted
 * component: bumping the number re-runs the effect, so consecutive requests
 * (e.g. two payment successes without a remount) each fetch fresh data. A
 * boolean `enabled` alone is a React no-op when it flips true a second time.
 * Callers that only need the mount-time refresh keep the default (`0`).
 *
 * No-op when disabled (SSR / local edition / not yet requested) or no
 * signed-in user, matching the semantics of the retired thunk's
 * unavailable-service path. Failures keep the last known profile
 * (fire-and-forget parity with the old unawaited dispatch).
 */
const PROFILE_REFRESH_DEDUP_MS = 5_000;
const inFlightProfileFetches = new Map<string, Promise<Awaited<ReturnType<typeof fetchAccountProfile>>>>();
const recentProfileFetches = new Map<string, { at: number; profile: Awaited<ReturnType<typeof fetchAccountProfile>> }>();

function fetchAccountProfileDeduped(args: {
  serverUrl: string;
  token: string;
  userId: string;
  force: boolean;
}) {
  const cacheKey = `${args.serverUrl}::${args.userId}`;
  if (!args.force) {
    const recent = recentProfileFetches.get(cacheKey);
    if (recent && Date.now() - recent.at < PROFILE_REFRESH_DEDUP_MS) {
      return Promise.resolve(recent.profile);
    }
    const existing = inFlightProfileFetches.get(cacheKey);
    if (existing) return existing;
  }
  const req = fetchAccountProfile({
    serverUrl: args.serverUrl,
    token: args.token,
    userId: args.userId,
  })
    .then((profile) => {
      recentProfileFetches.set(cacheKey, { at: Date.now(), profile });
      return profile;
    })
    .finally(() => {
      if (inFlightProfileFetches.get(cacheKey) === req) {
        inFlightProfileFetches.delete(cacheKey);
      }
    });
  inFlightProfileFetches.set(cacheKey, req);
  return req;
}

export const useAccountProfileRefresh = (
  options: { enabled?: boolean; refreshVersion?: number } = {}
): void => {
  const enabled = options.enabled ?? true;
  const refreshVersion = options.refreshVersion ?? 0;
  const accountSession = useAccountSessionService();
  const userId = useUserId();
  const serverUrl = useRemoteServer();

  useEffect(() => {
    if (!enabled || !accountSession || !userId) return;
    const token = accountSession.getSnapshot().activeToken;
    if (!token) return;

    let cancelled = false;
    fetchAccountProfileDeduped({
      serverUrl: serverUrl ?? "",
      token,
      userId,
      force: refreshVersion > 0,
    })
      .then((profile) => {
        if (!cancelled) accountSession.updateAccountProfile(profile);
      })
      .catch(() => {
        // Fire-and-forget refresh: keep the last known profile on failure.
      });
    return () => {
      cancelled = true;
    };
  }, [accountSession, enabled, refreshVersion, serverUrl, userId]);
};
