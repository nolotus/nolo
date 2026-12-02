// Compatibility for thunk and other imperative readers. React callers subscribe
// to the runtime owner directly; Redux updates no longer signal server changes.
import { selectIdentityToken } from "identity/selectors";
import { scopeGoogleSessionServers } from "core/googleSessionScope";
import { getAllServers } from "database/actions/common";
import { getRuntimeServerSnapshot, resolveCurrentServer, resolveSyncServers } from "./storeRuntimeServer";

export const selectCurrentServer = (state: object) =>
  resolveCurrentServer(getRuntimeServerSnapshot(state), selectIdentityToken(state));
export const selectSyncServers = (state: object) =>
  resolveSyncServers(getRuntimeServerSnapshot(state), selectIdentityToken(state));
export const selectRemoteServer = selectCurrentServer;
export const selectRemoteSyncServers = selectSyncServers;
export const selectIsAutoSync = (state: object) => getRuntimeServerSnapshot(state).isAutoSync;
export const selectRemoteServers = (state: object) => {
  const current = selectRemoteServer(state);
  return scopeGoogleSessionServers(selectIdentityToken(state), current, getAllServers(current, selectSyncServers(state)));
};
