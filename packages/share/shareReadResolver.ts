import { API_ENDPOINTS, normalizeKnownServerOrigin } from "database/config";
import { isRecord } from "core/isRecord";
import { normalizeServerOrigin } from "core/serverOrigin";

export const normalizeShareReadServerOrigin = (value: unknown): string | null => {
  if (typeof value !== "string" || value.trim().length === 0) return null;
  return normalizeKnownServerOrigin(value) ?? normalizeServerOrigin(value);
};

export const resolveShareReadServer = ({
  currentOrigin,
  currentServer,
  originServer,
}: {
  currentOrigin?: unknown;
  currentServer?: unknown;
  originServer?: unknown;
}): string | null =>
  normalizeShareReadServerOrigin(currentOrigin) ??
  normalizeShareReadServerOrigin(currentServer) ??
  normalizeShareReadServerOrigin(originServer);

export const fetchSharedRecordFromServer = async ({
  dbKey,
  server,
  token,
  fetchImpl = fetch,
}: {
  dbKey: string;
  server: string | null | undefined;
  token?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<{ record: Record<string, unknown>; server: string } | null> => {
  const targetServer = normalizeShareReadServerOrigin(server);
  if (!targetServer) return null;

  try {
    const response = await fetchImpl(
      `${targetServer}${API_ENDPOINTS.DATABASE}/read/${encodeURIComponent(dbKey)}`,
      {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      }
    );
    if (response.status !== 200) return null;
    const payload = await response.json();
    if (isRecord(payload)) {
      return { record: payload, server: targetServer };
    }
  } catch {
    return null;
  }

  return null;
};
