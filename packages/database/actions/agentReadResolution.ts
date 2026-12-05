import {
  NOLO_CLUSTER_SERVERS,
  normalizeKnownServerOrigin,
} from "database/config";
import { isBuiltinPlatformAgentKey as isCoreBuiltinPlatformAgentKey } from "core/builtinAgents";
export { BUILTIN_PLATFORM_AGENT_KEYS } from "core/builtinAgents";
import { normalizeServerOrigin } from "core/serverOrigin";

const normalizeServer = (server: string): string =>
  normalizeKnownServerOrigin(server) ?? normalizeServerOrigin(server);

export const isBuiltinPlatformAgentKey = (dbKey: string): boolean =>
  isCoreBuiltinPlatformAgentKey(dbKey);

export const resolveAgentReadServers = ({
  dbKey,
  configuredServers,
}: {
  dbKey: string;
  configuredServers: string[];
}): string[] => {
  const normalized = configuredServers
    .filter((server): server is string => typeof server === "string" && server.trim().length > 0)
    .map(normalizeServer);
  const home = normalized.length > 0 ? [normalized[0]] : [];
  if (!isBuiltinPlatformAgentKey(dbKey)) {
    return home;
  }
  const publicCatalogFallback = NOLO_CLUSTER_SERVERS[0];
  return publicCatalogFallback
    ? Array.from(new Set([...home, publicCatalogFallback]))
    : home;
};
