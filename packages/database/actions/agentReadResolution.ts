import { normalizeKnownServerOrigin } from "database/config";
import { isBuiltinPlatformAgentKey as isCoreBuiltinPlatformAgentKey } from "core/builtinAgents";
export { BUILTIN_PLATFORM_AGENT_KEYS } from "core/builtinAgents";
import { normalizeServerOrigin } from "core/serverOrigin";

const normalizeServer = (server: string): string =>
  normalizeKnownServerOrigin(server) ?? normalizeServerOrigin(server);

export const isBuiltinPlatformAgentKey = (dbKey: string): boolean =>
  isCoreBuiltinPlatformAgentKey(dbKey);

export const resolveAgentReadServers = ({
  configuredServers,
}: {
  dbKey: string;
  configuredServers: string[];
}): string[] => {
  const normalized = configuredServers
    .filter((server): server is string => typeof server === "string" && server.trim().length > 0)
    .map(normalizeServer);
  return normalized.length > 0 ? [normalized[0]] : [];
};
