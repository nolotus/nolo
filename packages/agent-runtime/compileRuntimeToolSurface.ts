/**
 * Monotonic 4-stage Runtime Tool Surface Compiler (B3-Core pure TS layer).
 *
 * Stage 1 (Intent)     : Agent config tools + packs + skill grants - disabled + forced.
 * Stage 2 (Capability) : Intersect with current `CapabilityVector` (none/local/hosted/cloud/remote).
 * Stage 3 (Fence)      : Fail-closed visibility (private/shared/public/anon), readonly-subtask
 *                        mutation blocklist, envelope allowlist/blocklist. (Irreversible!)
 * Stage 4 (Wire)       : Canonical naming (`applyEdit -> editFile`), post-fence action
 *                        consolidation (`manageMemory`, `manageProcess`), hot/cold `discoverTools`
 *                        partitioning (external MCP tools never promoted to hot eager).
 */

import {
  DEFAULT_PRIVATE_NOLO_WORKSPACE_TOOLS,
  HIGH_RISK_MUTATION_TOOL_NAMES,
} from "./runtimeToolSurface";
import { isHotEagerTool } from "./toolDiscovery";
import {
  DYNAMIC_DISCOVER_TOOLS_NAME,
  MIN_COLD_TOOLS_FOR_DYNAMIC_DISCOVERY,
} from "./dynamicToolDiscovery";
import { canonicalizeToolName } from "./toolNameAliases";
import type { RunEnvelope } from "./runEnvelope";

const PRIVATE_WORKSPACE_TOOL_SET = new Set<string>(DEFAULT_PRIVATE_NOLO_WORKSPACE_TOOLS);
const HIGH_RISK_MUTATION_SET = new Set<string>([
  ...HIGH_RISK_MUTATION_TOOL_NAMES,
  "execShell",
  "cloud_exec",
  "commitSandboxArtifact",
  "materializeWorkspaceFile",
  "materializeSkillAssets",
]);

const CANONICAL_FILE_SHELL_TOOLS = new Set([
  "readFile",
  "writeFile",
  "editFile",
  "globFiles",
  "searchFiles",
  "execShell",
]);

const LEGACY_HOSTED_BANNED_TOOLS = new Set([
  "checkEnv",
  "check_env",
  "codeSearch",
  "applyLineEdits",
  "readSkillDoc",
]);

const LEGACY_PROCESS_TOOLS = [
  "launchProcess",
  "listProcesses",
  "readProcessOutput",
  "taskWait",
  "taskStop",
] as const;
const LEGACY_PROCESS_SET = new Set<string>(LEGACY_PROCESS_TOOLS);

const SANDBOX_BRIDGE_TOOLS = new Set([
  "materializeWorkspaceFile",
  "materializeSkillAssets",
  "commitSandboxArtifact",
]);

const LEGACY_MEMORY_TOOLS = ["queryMemory", "rememberMemory", "deleteMemory"] as const;
const LEGACY_MEMORY_SET = new Set<string>(LEGACY_MEMORY_TOOLS);

export type MemoryAction = "query" | "remember" | "delete";

export interface CompileToolSurfaceInput {
  readonly envelope: RunEnvelope;
  readonly explicitToolNames?: readonly string[];
  readonly packToolNames?: readonly string[];
  readonly skillGrantedToolNames?: readonly string[];
  readonly disabledToolNames?: readonly string[];
  readonly forcedToolNames?: readonly string[];
  /** External MCP tool names (C9: never allowed into hot eager surface). */
  readonly externalMcpToolNames?: readonly string[];
  /** Whether to inject private workspace defaults when envelope permits. */
  readonly includePrivateDefaults?: boolean;
}

export interface CompiledToolSurface {
  /** Authorized canonical tool names after Stage 1 -> 2 -> 3 (before Stage 4 wire folding). */
  readonly authorizedToolNames: readonly string[];
  /** Final model-facing tool names after Stage 4 consolidation (manageMemory / manageProcess). */
  readonly wireToolNames: readonly string[];
  /** Round-0 eager tools sent directly to the LLM. */
  readonly hotEagerToolNames: readonly string[];
  /** Cold tools folded behind `discoverTools` when count >= MIN_COLD_TOOLS_FOR_DYNAMIC_DISCOVERY. */
  readonly coldDeferredToolNames: readonly string[];
  readonly usesDynamicDiscovery: boolean;
  /** Narrowed allowed actions for `manageMemory` (empty if memory tools are absent). */
  readonly allowedMemoryActions: readonly MemoryAction[];
  /** Whether the 5 legacy process tools were collapsed into `manageProcess`. */
  readonly consolidatedProcessTool: boolean;
}

/** C11: Canonicalize legacy aliases (including Web Sandbox `applyEdit -> editFile`). */
export function normalizeCanonicalToolName(raw: string): string {
  const base = canonicalizeToolName(raw);
  if (base === "applyEdit") return "editFile";
  return base;
}

function dedupe(list: Iterable<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    if (item && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

export function compileRuntimeToolSurface(input: CompileToolSurfaceInput): CompiledToolSurface {
  const { envelope } = input;
  const externalMcpSet = new Set(
    (input.externalMcpToolNames ?? []).map((t) => t.trim()).filter(Boolean),
  );

  // ── Stage 1: Author Intent ────────────────────────────────────────────────
  const disabledSet = new Set(
    (input.disabledToolNames ?? []).map(normalizeCanonicalToolName).filter(Boolean),
  );
  const forcedList = dedupe((input.forcedToolNames ?? []).map(normalizeCanonicalToolName));

  const intentCandidates = dedupe([
    ...(input.explicitToolNames ?? []).map(normalizeCanonicalToolName),
    ...(input.packToolNames ?? []).map(normalizeCanonicalToolName),
    ...(input.skillGrantedToolNames ?? []).map(normalizeCanonicalToolName),
    ...externalMcpSet,
    ...(input.includePrivateDefaults && envelope.trustedPrivateInvocation
      ? DEFAULT_PRIVATE_NOLO_WORKSPACE_TOOLS.map(normalizeCanonicalToolName)
      : []),
  ]).filter((name) => !disabledSet.has(name));

  const stage1 = dedupe([...intentCandidates, ...forcedList]);

  // ── Stage 2: Execution Capability Intersection ────────────────────────────
  const { execBackend, processControl, sandboxArtifactBridge } = envelope.capabilities;
  const stage2 = stage1.filter((name) => {
    if (LEGACY_HOSTED_BANNED_TOOLS.has(name)) return false;
    if (SANDBOX_BRIDGE_TOOLS.has(name)) {
      return execBackend === "hosted-sandbox" && sandboxArtifactBridge;
    }
    if (LEGACY_PROCESS_SET.has(name) || name === "manageProcess") {
      return execBackend === "local" && processControl;
    }
    if (CANONICAL_FILE_SHELL_TOOLS.has(name)) {
      return execBackend !== "none";
    }
    return true;
  });

  // ── Stage 3: Trust & Security Fence (Fail-Closed, Irreversible) ───────────
  const allowedSet =
    envelope.allowedToolNames !== undefined
      ? new Set(envelope.allowedToolNames.map(normalizeCanonicalToolName))
      : null;
  const blockedSet = new Set(envelope.blockedToolNames.map(normalizeCanonicalToolName));

  const stage3 = stage2.filter((name) => {
    // C2: Non-private runs NEVER receive private workspace defaults.
    if (envelope.visibility !== "private" && PRIVATE_WORKSPACE_TOOL_SET.has(name)) {
      // `loadSkill` is allowed if explicitly configured; all other private workspace tools denied.
      if (name !== "loadSkill") return false;
    }
    // C2: Anonymous runs (no authenticated actorId) NEVER access personal memory tools.
    if (envelope.visibility === "anonymous" && (LEGACY_MEMORY_SET.has(name) || name === "manageMemory")) {
      return false;
    }
    // C2 / C13: readonly-subtask strips ALL mutation / execution tools.
    if (envelope.runKind === "readonly-subtask" && HIGH_RISK_MUTATION_SET.has(name)) {
      return false;
    }
    if (blockedSet.has(name)) return false;
    if (allowedSet !== null && !allowedSet.has(name)) return false;
    return true;
  });

  // ── Stage 4: Wire Projection (Post-Fence Consolidation & Hot/Cold Split) ──
  const stage3Set = new Set(stage3);

  // Memory consolidation (Wave J/P): compute exact surviving actions AFTER Stage 3!
  const allowedMemoryActions: MemoryAction[] = [];
  if (stage3Set.has("queryMemory") || stage3Set.has("manageMemory")) {
    allowedMemoryActions.push("query");
  }
  if (
    (stage3Set.has("rememberMemory") || stage3Set.has("manageMemory")) &&
    envelope.runKind !== "readonly-subtask"
  ) {
    allowedMemoryActions.push("remember");
  }
  if (
    (stage3Set.has("deleteMemory") || stage3Set.has("manageMemory")) &&
    envelope.runKind !== "readonly-subtask"
  ) {
    allowedMemoryActions.push("delete");
  }
  const hasMemoryTools =
    stage3Set.has("manageMemory") || LEGACY_MEMORY_TOOLS.some((t) => stage3Set.has(t));

  // Process consolidation (Wave G): ONLY collapse when full read+write process control survives!
  const canConsolidateProcess =
    envelope.runKind !== "readonly-subtask" &&
    (stage3Set.has("manageProcess") ||
      (stage3Set.has("launchProcess") &&
        stage3Set.has("listProcesses") &&
        stage3Set.has("readProcessOutput") &&
        stage3Set.has("taskStop")));

  const wireList: string[] = [];
  let pushedMemory = false;
  let pushedProcess = false;

  for (const name of stage3) {
    if (hasMemoryTools && (name === "manageMemory" || LEGACY_MEMORY_SET.has(name))) {
      if (!pushedMemory) {
        wireList.push("manageMemory");
        pushedMemory = true;
      }
      continue;
    }
    if (canConsolidateProcess && (name === "manageProcess" || LEGACY_PROCESS_SET.has(name))) {
      if (!pushedProcess) {
        wireList.push("manageProcess");
        pushedProcess = true;
      }
      continue;
    }
    wireList.push(name);
  }

  // Hot / Cold split (Wave V): C9 guarantees external MCP tools NEVER enter hot eager surface.
  const hotEager: string[] = [];
  const coldDeferred: string[] = [];
  for (const name of wireList) {
    if (!externalMcpSet.has(name) && isHotEagerTool(name)) {
      hotEager.push(name);
    } else {
      coldDeferred.push(name);
    }
  }

  const usesDynamicDiscovery = coldDeferred.length >= MIN_COLD_TOOLS_FOR_DYNAMIC_DISCOVERY;
  const round0Hot = usesDynamicDiscovery
    ? [...hotEager, DYNAMIC_DISCOVER_TOOLS_NAME]
    : [...hotEager, ...coldDeferred];

  return Object.freeze({
    authorizedToolNames: Object.freeze(stage3),
    wireToolNames: Object.freeze(wireList),
    hotEagerToolNames: Object.freeze(round0Hot),
    coldDeferredToolNames: Object.freeze(usesDynamicDiscovery ? coldDeferred : []),
    usesDynamicDiscovery,
    allowedMemoryActions: Object.freeze(allowedMemoryActions),
    consolidatedProcessTool: canConsolidateProcess,
  });
}
