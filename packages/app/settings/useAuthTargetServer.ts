import { useCurrentServer, useStoreRuntimeServer } from "app/settings/storeRuntimeServer";

/** Shared read and write seam for the server used by authentication. */
export function useAuthTargetServer() {
  const runtimeServer = useStoreRuntimeServer();
  return { currentServer: useCurrentServer(), setAuthTargetServer: runtimeServer.addHostToCurrentServer };
}
