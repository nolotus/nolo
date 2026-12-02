import { useMemo } from "react";
import { useAccountSession } from "identity/useAccountSession";
import { getRuntimeServerSnapshot, useRuntimeServers } from "app/settings/storeRuntimeServer";
import { googleSessionServer, scopeGoogleSessionServers } from "core/googleSessionScope";
import type { RuntimeServerSnapshot } from "app/settings/runtimeServerStore";
import {
  selectIdentityToken,
  selectIdentityUserId,
} from "identity/selectors";
import { getIsDesktopApp } from "app/utils/env";
import { isLocalServerUrl } from "core/localOrigins";
import { getAllServers } from "database/actions/common";
import { SERVERS, normalizeKnownServerOrigin } from "database/config";

export type RuntimeSnapshot = {
  currentToken?: string;
  currentUserId?: string;
  currentServer?: string;
  syncServers: string[];
  localRuntimeOrigin?: string;
};

// 经 identity 读取，而不是自己读 Redux state 形状：identity 是 edition 注入点，
// 这里若另起一套直读，开源换 edition 时就有两个地方要改，必然漏一个。
// 外层的类型收窄（非 string 一律 undefined）是本模块 RuntimeSnapshot 的既有契约，
// 予以保留。
// Phase 5：identity selector 读显式绑定的 AccountSessionCore，不依赖 Redux auth
// slice（该 slice 已删除）。未绑定运行时的环境（SSR、局部 state）返回未登录值。
const selectCurrentToken = (state: object) => {
  const token = selectIdentityToken(state as never);
  return typeof token === "string" ? token : undefined;
};

const selectCurrentUserId = (state: object) => {
  const userId = selectIdentityUserId(state as never);
  return typeof userId === "string" ? userId : undefined;
};

const EMPTY_SYNC_SERVERS: string[] = [];

const normalizeServer = (currentServer: string): string => {
  const configured = normalizeKnownServerOrigin(currentServer) ?? undefined;
  return (getIsDesktopApp() && isLocalServerUrl(configured) ? undefined : configured) || SERVERS.MAIN;
};

const normalizeSyncServers = (syncServers: readonly string[]): string[] => {
  if (!syncServers.length) return EMPTY_SYNC_SERVERS;
  return syncServers.map(normalizeKnownServerOrigin).filter((server): server is string =>
    !!server && (!getIsDesktopApp() || !isLocalServerUrl(server)));
};

const selectLocalRuntimeOrigin = (): string | undefined => {
  if (
    typeof window !== "undefined" &&
    typeof window.location?.origin === "string" &&
    /^https?:\/\//.test(window.location.origin)
  ) {
    return window.location.origin.replace(/\/+$/, "");
  }
  return undefined;
};

function resolveRuntimeSnapshot(
  servers: RuntimeServerSnapshot,
  currentToken?: string,
  currentUserId?: string,
  localRuntimeOrigin?: string,
): RuntimeSnapshot {
  const currentServer = normalizeServer(servers.currentServer);
  const googleServer = googleSessionServer(currentToken, currentServer);
  return {
    currentToken, currentUserId,
    currentServer: googleServer ?? currentServer,
    syncServers: googleServer === undefined ? normalizeSyncServers(servers.syncServers) : EMPTY_SYNC_SERVERS,
    localRuntimeOrigin,
  };
}

export const selectRuntimeSnapshot = (state: object) => resolveRuntimeSnapshot(
  getRuntimeServerSnapshot(state), selectCurrentToken(state), selectCurrentUserId(state), selectLocalRuntimeOrigin(),
);
export const selectRuntimeCurrentServer = (state: object) => selectRuntimeSnapshot(state).currentServer;

function remoteServers(runtime: RuntimeSnapshot) {
  return scopeGoogleSessionServers(runtime.currentToken, runtime.currentServer, getAllServers(runtime.currentServer, runtime.syncServers));
}
export const selectRuntimeRemoteServers = (state: object) => remoteServers(selectRuntimeSnapshot(state));

export function useRuntimeSnapshot() {
  const servers = useRuntimeServers();
  const session = useAccountSession();
  const token = session.transition === "idle" ? session.activeToken ?? undefined : undefined;
  const userId = session.transition === "idle" ? session.activeAccountId ?? undefined : undefined;
  const local = selectLocalRuntimeOrigin();
  return useMemo(() => resolveRuntimeSnapshot(servers, token, userId, local), [servers, token, userId, local]);
}
export const useRuntimeCurrentServer = () => useRuntimeSnapshot().currentServer;
export function useRuntimeRemoteServers() {
  const runtime = useRuntimeSnapshot();
  return useMemo(() => remoteServers(runtime), [runtime]);
}
