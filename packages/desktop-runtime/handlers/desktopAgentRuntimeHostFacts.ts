import {
  buildAgentRuntimeDecisionInput,
  canUsePlatformChatProvider,
  hasDirectOpenAiCompatibleProvider,
  type AgentRuntimeDecisionInput,
} from "agent-runtime";
import type { AgentRuntimeCapabilityFacts } from "agent-runtime/runtimeFacts";

export type DesktopAgentRuntimeEnv = Record<string, string | undefined>;

function hasDesktopLocalPersistence(env: DesktopAgentRuntimeEnv) {
  const driver = env.NOLO_SERVER_AUTHORITY_DRIVER?.trim().toLowerCase();
  if (driver && driver !== "sqlite" && driver !== "level") {
    return false;
  }
  return Boolean(env.NOLO_SERVER_DB_PATH?.trim());
}

function hasDesktopProviderRequestEndpoint(env: DesktopAgentRuntimeEnv) {
  return hasDirectOpenAiCompatibleProvider(env) || canUsePlatformChatProvider(env);
}

export function describeDesktopAgentRuntimeHostFacts(
  env: DesktopAgentRuntimeEnv
): AgentRuntimeCapabilityFacts {
  const hasLocalPersistence = hasDesktopLocalPersistence(env);
  const hasProviderRequestEndpoint = hasDesktopProviderRequestEndpoint(env);

  return {
    host: "desktop",
    capabilities: [
      // Retain historical `leveldb-*` capability identifiers for backward
      // compatibility with `agent-runtime/runtimeFacts` and existing callers
      // across both default SQLite (`authority.sqlite`) and rollback LevelDB.
      ...(hasLocalPersistence ? ["leveldb-agent-config"] : []),
      ...(hasProviderRequestEndpoint ? ["local-provider"] : []),
      ...(hasLocalPersistence ? ["leveldb-persistence"] : []),
    ],
    serverFallbackAvailable: true,
  };
}

export function buildDesktopAgentRuntimeDecisionInput(
  env: DesktopAgentRuntimeEnv
): AgentRuntimeDecisionInput {
  return buildAgentRuntimeDecisionInput(describeDesktopAgentRuntimeHostFacts(env));
}
