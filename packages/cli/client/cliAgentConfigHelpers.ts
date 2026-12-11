/**
 * Agent config inspection + tool surface resolution helpers.
 *
 * Extracted from localRuntimeAdapter.ts. Pure functions for detecting builtin
 * nolo agents, resolving the effective tool surface for an agent config, and
 * extracting user text / subject refs from runtime inputs.
 */
import type {
  AgentRuntimeAgentConfig,
  AgentRuntimeSaveTurnInput,
} from "../../agent-runtime";
import { resolveRuntimeToolSurfaceForAgent } from "../../agent-runtime/runtimeToolSurface";
import { asOptionalTrimmedString } from "core/optionalString";
import { isSystemBuiltinTrustedAgentKey } from "core/builtinAgents";
import type { EnvLike } from "./localRuntimeHelpers";
import { resolveLocalUserId } from "../../agent-runtime/localUserId";
import { NOLO_DEFAULT_AGENT_ID, NOLO_DEFAULT_AGENT_KEY } from "../agentAliases";

export { resolveLocalUserId };
export const BUILTIN_NOLO_AGENT_KEY = NOLO_DEFAULT_AGENT_KEY;
const BUILTIN_NOLO_AGENT_ID = NOLO_DEFAULT_AGENT_ID;

export function isBuiltinNoloAgentRef(ref: unknown) {
  if (typeof ref !== "string") return false;
  const normalized = ref.trim();
  return (
    normalized === BUILTIN_NOLO_AGENT_KEY ||
    normalized === BUILTIN_NOLO_AGENT_ID ||
    normalized.endsWith(`-${BUILTIN_NOLO_AGENT_ID}`)
  );
}

export function isBuiltinNoloAgentConfig(
  agentConfig: AgentRuntimeAgentConfig | null | undefined,
) {
  const key =
    agentConfig?.key ||
    agentConfig?.rawRecord?.dbKey ||
    agentConfig?.rawRecord?.agentKey;
  const id = agentConfig?.rawRecord?.id;
  return isBuiltinNoloAgentRef(key) || isBuiltinNoloAgentRef(id);
}

/**
 * Resolve the effective tool surface for an agent config, accounting for
 * builtin nolo agents (trusted), public agents (sharing), and private agents
 * owned by the current user.
 */
export function withResolvedRuntimeToolSurface(
  agentConfig: AgentRuntimeAgentConfig | null,
  env: EnvLike,
) {
  if (!agentConfig) return agentConfig;
  const currentUserId = resolveLocalUserId(env);
  const rawRecord = (agentConfig as any).rawRecord ?? {};
  const ownerId = asOptionalTrimmedString(rawRecord.userId) ?? null;
  const agentKey = rawRecord.dbKey ?? agentConfig.key;
  const toolSurface = resolveRuntimeToolSurfaceForAgent({
    explicitToolNames: agentConfig.toolNames,
    currentUserId,
    agentOwnerId: ownerId,
    agentKey,
    isPublic:
      !isBuiltinNoloAgentConfig(agentConfig) && rawRecord.isPublic === true,
    sharingLevel:
      typeof rawRecord.sharingLevel === "string"
        ? rawRecord.sharingLevel
        : null,
    trustedPrivateInvocation:
      isBuiltinNoloAgentConfig(agentConfig) ||
      isSystemBuiltinTrustedAgentKey(agentKey),
    runtimeHost: "cli",
  });
  return {
    ...agentConfig,
    toolNames: toolSurface.finalToolNames,
    toolSurface,
    prompt: agentConfig.prompt,
  };
}

export function localTurnHasSubjectRefs(input: AgentRuntimeSaveTurnInput) {
  return (
    Array.isArray(input.runtimeContext?.subjectRefs) &&
    input.runtimeContext.subjectRefs.length > 0
  );
}