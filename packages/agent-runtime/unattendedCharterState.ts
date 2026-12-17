/**
 * Zero-dependency, browser-safe Unattended Charter state & constants (`A2`).
 *
 * Kept free of `node:*` and sibling runtime imports so both browser bundles
 * (`packages/ai/tools/uiAskChoiceTool.ts`) and early leaf modules
 * (`packages/agent-runtime/runtimeToolSurface.ts`, `packages/cli/agentRunArgs.ts`)
 * can import it without circular ESM TDZ or Node built-in bundling errors.
 * Node/Bun `AsyncLocalStorage` hooks are registered by `unattendedCharter.ts`.
 */

export const UNATTENDED_ENV_FLAG = "NOLO_UNATTENDED";

export const UNATTENDED_INTERACTIVE_TOOL_NAMES = [
  "ask_user",
  "ui_ask_choice",
] as const;

export const UNATTENDED_AUTONOMOUS_GUIDANCE = [
  "[Unattended Execution Charter]",
  "You are running in unattended autonomous mode with no human operator watching the screen:",
  "- Do not wait for human confirmation or ask clarifying questions mid-run; make conservative, reversible engineering decisions within the workspace and note key assumptions concisely.",
  "- Keep file edits and cleanup strictly inside the active workspace root.",
  "- If any tool returns `blocked_in_unattended_mode`, read its `alternativeHint` and pivot immediately to an autonomous workspace-local alternative rather than retrying the blocked action or aborting the run.",
].join("\n");

export interface UnattendedCharter {
  readonly enabled: boolean;
  readonly workspaceRoot?: string;
  readonly allowWorkspaceWrites?: boolean;
  readonly allowWorkspaceCleanup?: boolean;
}

export interface UnattendedSoftDenialPayload {
  readonly ok: false;
  readonly error: "blocked_in_unattended_mode";
  readonly tool: string;
  readonly action: string;
  readonly reason: string;
  readonly alternativeHint: string;
}

type UnattendedScopeHooks = {
  getStore: () => UnattendedCharter | undefined;
  run: <T>(charter: UnattendedCharter, fn: () => T) => T;
};

const fallbackCharterStack: UnattendedCharter[] = [];
let activeScopeHooks: UnattendedScopeHooks | null = null;

export function registerUnattendedCharterScopeHooks(hooks: UnattendedScopeHooks): void {
  activeScopeHooks = hooks;
}

function getDefaultProcessEnv(): Record<string, string | undefined> | undefined {
  return typeof process !== "undefined" && process && typeof process.env === "object"
    ? (process.env as Record<string, string | undefined>)
    : undefined;
}

export function withUnattendedCharter<T>(
  charter: UnattendedCharter,
  run: () => T,
): T {
  if (activeScopeHooks) {
    return activeScopeHooks.run(charter, run);
  }
  fallbackCharterStack.push(charter);
  try {
    return run();
  } finally {
    fallbackCharterStack.pop();
  }
}

export function getActiveUnattendedCharterStore(): UnattendedCharter | undefined {
  if (activeScopeHooks) {
    return activeScopeHooks.getStore();
  }
  return fallbackCharterStack.length > 0
    ? fallbackCharterStack[fallbackCharterStack.length - 1]
    : undefined;
}

export function isUnattendedEnvEnabled(
  env: Record<string, string | undefined> | undefined = getDefaultProcessEnv(),
): boolean {
  const raw = env?.[UNATTENDED_ENV_FLAG]?.trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

export function resolveActiveUnattendedCharter(
  env: Record<string, string | undefined> | undefined = getDefaultProcessEnv(),
  explicitCharter?: UnattendedCharter | null,
): UnattendedCharter | null {
  if (explicitCharter !== undefined) {
    return explicitCharter?.enabled ? explicitCharter : null;
  }
  const scoped = getActiveUnattendedCharterStore();
  if (scoped) {
    return scoped.enabled ? scoped : null;
  }
  if (isUnattendedEnvEnabled(env)) {
    return {
      enabled: true,
      allowWorkspaceWrites: true,
      allowWorkspaceCleanup: true,
    };
  }
  return null;
}

export function isUnattendedExecutionActive(
  env: Record<string, string | undefined> | undefined = getDefaultProcessEnv(),
  explicitFlag?: boolean,
): boolean {
  if (explicitFlag === true) return true;
  if (explicitFlag === false) return false;
  return resolveActiveUnattendedCharter(env) !== null;
}

export function buildUnattendedSoftDenialPayload(args: {
  tool: string;
  action: string;
  reason: string;
  alternativeHint: string;
}): UnattendedSoftDenialPayload {
  return {
    ok: false,
    error: "blocked_in_unattended_mode",
    tool: args.tool,
    action: args.action,
    reason: args.reason,
    alternativeHint: args.alternativeHint,
  };
}
