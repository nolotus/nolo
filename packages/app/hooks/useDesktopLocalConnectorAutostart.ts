import { useCurrentServer } from "app/settings/storeRuntimeServer";
import { useEffect } from "react";
import { useToken } from "identity";
import { getIsDesktopApp } from "app/utils/env";
import type { DesktopLocalConnectorStartResult } from "app/utils/desktopLocalConnectorClient";
import { normalizeServerOrigin } from "core/serverOrigin";

type UseDesktopLocalConnectorAutostartOptions = {
  onResult?: (result: DesktopLocalConnectorStartResult) => void;
};

export function useDesktopLocalConnectorAutostart(
  options: UseDesktopLocalConnectorAutostartOptions = {}
) {
  const onResult = options.onResult;
  const currentToken = useToken();
  const currentServer = useCurrentServer();
  const serverBase =
    normalizeServerOrigin(currentServer) ||
    (typeof window !== "undefined" ? window.location.origin : "");

  useEffect(() => {
    if (!getIsDesktopApp() || !currentToken || !serverBase) return;
    let cancelled = false;
    void import("app/utils/desktopLocalConnectorClient")
      .then(({ startDesktopLocalConnectorFromSession }) => {
        if (cancelled) return;
        return startDesktopLocalConnectorFromSession({
          serverUrl: serverBase,
          authToken: currentToken,
        });
      })
      .then((result) => {
        if (!cancelled && result) onResult?.(result);
      })
      .catch(() => {
        // non-fatal desktop connector autostart failure
      });
    return () => {
      cancelled = true;
    };
  }, [currentToken, onResult, serverBase]);
}
