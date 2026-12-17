import type { IdentityUser, User } from "./types";
import {
  getSessionSnapshotForState,
  identityFromSessionSnapshot,
} from "./sessionSource";
import { LOCAL_USER, LOCAL_USER_ID } from "./localUser";

export type { IdentityUser, User };

export const selectIdentityUserId = (state: any): string | undefined => {
  // A bound/stamped session wins — including the logged-out bound state
  // (activeAccountId null → undefined). Only a completely unbound runtime
  // (local CLI/scripts, minimal stores) falls back to the pinned local user.
  const snapshot = getSessionSnapshotForState(state);
  return snapshot ? snapshot.activeAccountId ?? undefined : LOCAL_USER_ID;
};

export const selectIdentityToken = (state: any): string | null | undefined =>
  getSessionSnapshotForState(state)?.activeToken ?? undefined;

export const selectIdentityIsLoggedIn = (_state: any): boolean => true;

export const selectIdentityIsInitialized = (_state: any): boolean => true;

export const selectIdentityUser = (state: any): IdentityUser | null => {
  // Surface the logged-in account when a session is bound (see
  // selectIdentityUserId); the pinned local user is the unbound default.
  const snapshot = getSessionSnapshotForState(state);
  return snapshot ? identityFromSessionSnapshot(snapshot).currentUser : LOCAL_USER;
};

// balance 是云端专属能力（无账号模式下无意义）。local edition 返回 undefined。
export const selectIdentityUserBalance = (_state: any): number | undefined => undefined;
