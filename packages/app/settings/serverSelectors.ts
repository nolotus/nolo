// Compatibility for thunk and other imperative readers. React callers subscribe
// to the runtime owner directly; Redux updates no longer signal server changes.
import { selectIdentityToken } from "identity/selectors";
import { getRuntimeServerSnapshot, resolveCurrentServer } from "./storeRuntimeServer";

export const selectCurrentServer = (state: object) =>
  resolveCurrentServer(getRuntimeServerSnapshot(state), selectIdentityToken(state));
export const selectRemoteServer = selectCurrentServer;
