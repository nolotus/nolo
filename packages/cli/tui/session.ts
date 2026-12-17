/**
 * TUI session — stable public surface.
 *
 * Most implementation lives in focused modules. This barrel also hosts the
 * very small `/learn` wrapper so the command can reuse the existing chat
 * action/current dialog without growing a second runtime or Evolution path.
 */

import type { TuiInputResult, TuiState } from "./sessionTypes";
import type { ConversationLinksTarget } from "./conversationLinks";
import { handleTuiInput as handleBaseTuiInput } from "./sessionDispatch";
import { resolveTuiLearnReviewPrompt } from "./learnPrompt";
import { resolveAgentContextWindow, resolveAgentModelIdentity } from "../client/tokenUsage";
import { estimateDefaultCliContextTokens } from "../client/estimateCliContext";
import { TUI_RESPONSE_VIEWPORT } from "./responseViewport";

/** Apply an already validated target; runtime cache/persistence belong to the host. */
export function applyAgentSwitchState(
  state: TuiState,
  target: { name: string; key: string; model?: string },
  messages?: readonly { role?: string; content?: unknown }[],
  /**
   * 宿主 env（可选）：估算器要按同一份 env 判断工具面（`NOLO_EXPOSE_MCP_TOOLS`
   * / `NOLO_EXPOSE_INSTABOX_PARAMS`），不传就退回 `process.env`。
   */
  env?: Record<string, string | undefined>,
): TuiState {
  const resolvedModel =
    target.model ??
    resolveAgentModelIdentity({
      agentKey: target.key,
      agentName: target.name,
    }).model;
  return {
    ...state,
    agentName: target.name,
    agentKey: target.key,
    agentModel: resolvedModel,
    contextWindow: resolveAgentContextWindow({ agentKey: target.key, agentName: target.name, model: target.model }),
    estimatedContextTokens: estimateDefaultCliContextTokens({
      cwd: state.cwd, agentKey: target.key, agentName: target.name,
      model: target.model, userLanguage: state.userLanguage,
      responseViewport: TUI_RESPONSE_VIEWPORT,
      messages,
      env: env ?? process.env,
    }),
    turnTokens: undefined,
    lastAuthorityTurnCount: undefined,
    liveTurnEstimatedTokens: undefined,
    cachedMemoryOverlay: undefined,
  };
}

// Types
export type {
  TuiState,
  TuiAction,
  TuiInputResult,
  TuiKeyInfo,
  TuiInputKeyResult,
} from "./sessionTypes";

// Rendering
export {
  renderStatusLine,
  renderCreditsDebug,
  renderWelcome,
  renderPrompt,
  renderTuiHelp,
  renderContextPanel,
  renderKnownAgents,
  formatElapsedSeconds,
} from "./sessionRender";

const LEARN_COMMAND = "/learn" as const;
const LEARN_USAGE = "Usage: /learn or /learn <1-100>";
const LEARN_NOTHING_TO_REVIEW = "Nothing to review yet. Finish at least one chat turn first.";

// Input handling
export {
  PASTE_TOKEN_PREFIX,
  applyTuiInputKey,
  SLASH_COMMANDS,
  completeSlashPrefix,
  completeSlashCommand,
  isBackspaceSequence,
  isLikelySlashCommand,
  stripImageTokens,
} from "./sessionInput";

// Dispatch & state
export {
  DEFAULT_TUI_AGENT_KEY,
  DEFAULT_TUI_SERVER_URL,
  createInitialTuiState,
} from "./sessionDispatch";

/**
 * `/learn` is deliberately just another chat turn in the same dialog.
 * That keeps provider/context cache reuse possible and gives the current agent
 * access to the work it just did. It never creates a new dialog and never
 * mutates Evolution state by itself.
 *
 * `/learn` has a single entry: the review flavor follows the authenticated
 * operator (developer review for the platform operator, plain-user review for
 * everyone else, plain review when the identity is unknown).
 * `/learn <1-100>` keeps the Evolution history triage.
 */
export function handleTuiInput(
  input: string,
  state: TuiState,
  historyTurns?: ReadonlyArray<{ role?: string; content?: string }>,
  deps?: {
    env?: Record<string, string | undefined>;
    /** Live env for identity resolution (the post-`/login` token lives here). */
    authEnv?: Record<string, string | undefined>;
    /**
     * Context-estimate env: must be the same env the agent turn actually runs
     * with (`options.env ?? process.env`). It is separate from `env` because
     * `env` is the merged startup/task snapshot: an explicit `{}` host env must
     * not be backfilled with `process.env`, or the estimate counts MCP/Instabox
     * tool schemas (≈612 tokens) the real turn never sends.
     */
    estimateEnv?: Record<string, string | undefined>;
    /**
     * Output channel for `/links`' copy hint: "history" when the caller renders
     * it as a transcript turn (Ctrl+left-click and selection copy work there),
     * "pipe" when the text is written straight to the stream. Forwarded as-is
     * to the dispatcher; the type lives in conversationLinks so the call sites
     * cannot drift.
     */
    linksTarget?: ConversationLinksTarget;
  },
): TuiInputResult {
  const trimmed = input.trim();

  if (trimmed === LEARN_COMMAND) {
    if (!state.dialogId) {
      return {
        nextState: state,
        output: LEARN_NOTHING_TO_REVIEW,
      };
    }
    return {
      nextState: state,
      output: "",
      action: {
        type: "chat",
        // The review flavor follows the authenticated operator, not the agent.
        // `deps.env` is the startup snapshot; `deps.authEnv` carries the live
        // login token.
        message: resolveTuiLearnReviewPrompt(deps?.env ?? process.env, deps?.authEnv),
        agentKey: state.agentKey,
        runtimeMode: state.runtimeMode,
        continueDialogId: state.dialogId,
      },
    };
  }

  if (trimmed.match(new RegExp(`^${LEARN_COMMAND}(?:\\s|$)`)) && trimmed !== LEARN_COMMAND) {
    const value = trimmed.slice(LEARN_COMMAND.length).trim();
    if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 100) {
      return { nextState: state, output: LEARN_USAGE };
    }
    return { nextState: state, output: "", action: { type: "learn-history", limit: Number(value) } };
  }

  const result = handleBaseTuiInput(input, state, historyTurns, deps);
  const switchMatch = trimmed.match(/^\/agents\s+(.+)$/s);
  if (switchMatch && !["list", "builtin", "current", "show"].includes(switchMatch[1]!)) {
    const target = switchMatch[1]!;
    // Unknown names and unverified raw keys must resolve in the catalog before
    // any state/cache/profile changes. The base resolver accepts arbitrary keys.
    if (result.nextState === state || result.nextState.agentName === result.nextState.agentKey) {
      return { nextState: state, output: "", action: { type: "switch-agent", target } };
    }
    return {
      ...result,
      nextState: {
        ...applyAgentSwitchState(state, {
          key: result.nextState.agentKey, name: result.nextState.agentName,
        }, historyTurns, deps?.estimateEnv ?? deps?.env),
        // The synchronous platform resolver already has the model identity.
        contextWindow: result.nextState.contextWindow,
        estimatedContextTokens: result.nextState.estimatedContextTokens,
      },
    };
  }
  return result;
}
