import { useRemoteServer } from "app/settings/storeRuntimeServer";
import { useCallback, useEffect, useRef, useState } from "react";
import { useToken } from "identity";
import { fetchAppVersionsCurrentServerFirst } from "create/version/appVersionReplication";

export interface AppVersionEntry {
  versionId: string;
  entityId: string;
  type: "app";
  snapshot: any;
  label?: string;
  pinned?: boolean;
  createdAt: string;
}

export function useAppVersions(appId?: string, sourceServerOrigin?: string | null) {
  const server = useRemoteServer();
  const token = useToken();
  const [versions, setVersions] = useState<AppVersionEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const requestIdRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
    };
  }, []);

  const fetchVersions = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    if (!appId || !token) {
      setVersions([]);
      setError(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const data = await fetchAppVersionsCurrentServerFirst({
        currentServer: server,
        sourceServer: sourceServerOrigin,
        token,
        appId,
      });
      if (!mountedRef.current || requestId !== requestIdRef.current) return;
      setVersions(Array.isArray(data) ? (data as AppVersionEntry[]) : []);
    } catch (err: any) {
      if (!mountedRef.current || requestId !== requestIdRef.current) return;
      setError(err?.message ?? "加载版本失败");
    } finally {
      if (mountedRef.current && requestId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, [appId, server, sourceServerOrigin, token]);

  useEffect(() => {
    void fetchVersions();
  }, [fetchVersions]);

  return { versions, loading, error, refetch: fetchVersions };
}
