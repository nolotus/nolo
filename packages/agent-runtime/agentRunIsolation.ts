/**
 * Agent run isolation — subtask vs interactive run-kind discrimination and
 * tool/context filtering.
 *
 * Background
 * ----------
 * `startAgentRun` dispatches subtask agent runs that were historically treated
 * identically to interactive dialog runs: they received the full project
 * context stack (AGENTS.md + skill-discovery + memory-overlay + dialog-summary
 * + space-context + user-global-prompt) AND the orchestration tool surface
 * (startAgentRun/controlAgentRun/listAgents/readAgent/...).
 *
 * User-confirmed contract:
 *  1. Orchestration tools are only for interactive agents, never for subtasks.
 *  2. Subtasks default to ZERO project context — all context comes from the
 *     caller's `task` / `input` payload.
 *  3. Subtasks lose orchestration and interaction-required tools; the remaining
 *     workspace tools (readFile/writeFile/editFile/execShell/globFiles/...) are
 *     kept so the subtask can do its work.
 *  4. Defense in depth: run-layer filtering (code) + config-layer trimming
 *     (platform config, documented separately).
 *
 * runKind signal
 * --------------
 * CLI child-process dispatch (`agentRunControl.spawnLocalBackgroundRun`) sets
 * `NOLO_AGENT_RUN_CHILD=1` on the spawned env. Interactive `nolo agent run`
 * invoked from the TUI/foreground has no such env. This module centralizes the
 * detection so every runtime surface (localLoop tool resolution, context-block
 * assembly, server-side TODO hook) reads the same signal.
 *
 * Server path: there is no spawned child env, so subtask discrimination on the
 * server must come from `runtimeContext`. The config-layer trimming note in
 * this file's companion doc describes how platform config supplies that signal
 * via the existing `runtimeContext.allowedToolNames` / `blockedToolNames`
 * mechanism plus a future `runtimeContext.runKind` field.
 */

/** A remote MCP operation is not proven read-only merely by its name. */
export const UNCLASSIFIED_MCP_CALL_TOOL = "callMcpTool";

/** The run's deny list is carried all the way to the execution context. */
export function isMcpCallBlocked(blockedToolNames?: readonly string[] | null): boolean {
  return blockedToolNames?.some((name) => name.trim() === UNCLASSIFIED_MCP_CALL_TOOL) ?? false;
}

/** Env-like record — minimal shape so this module is reusable across hosts. */
export type RunIsolationEnvLike = Record<string, string | undefined>;

/**
 * Orchestration tool names — interactive-only. A subtask must never see these
 * because it would let a dispatched agent recursively dispatch more agents
 * (unbounded fan-out) or introspect other agents' configs.
 *
 * `agent-orchestration` capability pack contributes the first three; the rest
 * are agent-related tools that either dispatch (startAgentRun, runStreamingAgent)
 * or introspect (readAgent, listAgents).
 */
export const ORCHESTRATION_TOOL_NAMES: ReadonlySet<string> = new Set([
  "startAgentRun",
  "controlAgentRun",
  "listAgents",
  "readAgent",
  "runStreamingAgent",
]);

/**
 * 需要用户交互通道才能闭环的工具。无交互通道的环境一律剥离：
 * - 子任务（NOLO_AGENT_RUN_CHILD=1）：executor 只会回退成问题回显载荷
 *   （raw JSON payload），模型拿到也无法闭环——即使父 agent 显式声明也剥离；
 * - desktop 本地 runtime（无 requestUserChoice/AskChoice 面板）：见
 *   desktopAgentRuntimeTurnService.ts 的过滤处，复用本集合。
 * 未来新增交互类工具时加入此集合，各端剥离点自动生效。
 */
export const INTERACTION_REQUIRED_TOOL_NAMES: ReadonlySet<string> = new Set([
  "ask_user",
  // 凭据请求：需要宿主交互面板（Block 1a）；desktop 无通道时同 ask_user 剥离。
  "secret-request",
]);

/**
 * 自身突变工具 — 仅限主交互会话使用。子任务必须剥离：
 * - 防止自身作为 subagent 派发时，并发修改同一份 Agent 配置（updateSelf / updateAgent）。
 */
export const SELF_MUTATION_TOOL_NAMES: ReadonlySet<string> = new Set([
  "updateSelf",
  "updateAgent",
]);

/** All tool names a subtask must NOT receive (orchestration + interaction + self-mutation). */
export const SUBTASK_REMOVED_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...ORCHESTRATION_TOOL_NAMES,
  ...INTERACTION_REQUIRED_TOOL_NAMES,
  ...SELF_MUTATION_TOOL_NAMES,
]);

/**
 * Detect whether the current process is a dispatched subtask agent run.
 *
 * `NOLO_AGENT_RUN_CHILD=1` is set by `agentRunControl.spawnLocalBackgroundRun`
 * on every CLI child-process dispatch. Interactive foreground `nolo agent run`
 * does not set it. Any truthy non-empty string counts (defensive: a stray
 * "0" or empty value means "not a child").
 *
 * Server path has no spawned child; server-side subtask detection must come
 * from `runtimeContext` (TODO — see config-layer trimming note).
 */
export function isSubtaskRun(env: RunIsolationEnvLike | undefined): boolean {
  if (!env) return false;
  const value = env.NOLO_AGENT_RUN_CHILD;
  return typeof value === "string" && value.length > 0 && value !== "0";
}

/**
 * 终态唤醒通道的环境标记。
 *
 * 由交互式宿主在**真正接上投递通道那一刻**写入（TUI 的 readlineWorkspace 在
 * 绑定 runWakeHandler 时设置）——不是「我是 TUI」，而是「后台 run 到终态时，
 * 确实有人能把对话接回来」。非交互模式（管道 / print）走同一份 TUI 代码但
 * runWakeHandler 保持 null，所以这个标记必须由赋值点来写，不能由代码路径推断。
 *
 * 唯一消费者是工具表裁剪：有唤醒就不给 controlAgentRun 的 `wait` 动作。
 *
 * 子进程会继承这个环境变量，但无害——子任务的编排工具整组被
 * SUBTASK_REMOVED_TOOL_NAMES 剥离，它压根拿不到 controlAgentRun。
 */
export const RUN_WAKE_CHANNEL_ENV = "NOLO_RUN_WAKE";

export function hasRunWakeChannel(env: RunIsolationEnvLike | undefined): boolean {
  if (!env) return false;
  const value = env[RUN_WAKE_CHANNEL_ENV];
  return typeof value === "string" && value.length > 0 && value !== "0";
}

/**
 * Filter a tool-name list for the resolved run kind.
 *
 * - Interactive runs (`isSubtask=false`): returned unchanged — zero behavior
 *   change for the existing interactive path.
 * - Subtask runs: orchestration + interaction-required tools removed. The
 *   remaining "干活" tools (readFile/writeFile/editFile/execShell/globFiles/...)
 *   are kept so the subtask can actually do its work.
 *
 * This filter is applied at the tool-NAME layer (before prepareTools), so the
 * existing prepareTools cache key (built from the final name list) stays
 * coherent — different run kinds produce different cache keys naturally.
 */
export function filterToolNamesForRunKind(
  toolNames: ReadonlyArray<string>,
  isSubtask: boolean,
): string[] {
  if (!isSubtask) return [...toolNames];
  return toolNames.filter((name) => !SUBTASK_REMOVED_TOOL_NAMES.has(name));
}

/**
 * Compute the set of tool names to block for a subtask, expressed as a
 * `disabledToolNames`-style array. Useful for the server path where the
 * existing `runtimeContext.blockedToolNames` mechanism is the config-layer
 * trim point: a platform can union this list with any caller-supplied blocks.
 */
export function subtaskBlockedToolNames(): string[] {
  return [...SUBTASK_REMOVED_TOOL_NAMES];
}

/**
 * Run-kind discrimination for request-based hosts (server `AgentRunRequest.runKind`).
 * Anything that is not exactly "subtask" is interactive — the safe default,
 * because every existing interactive entry point predates the field.
 */
export type AgentRunKind = "interactive" | "subtask";

export function normalizeAgentRunKind(value: unknown): AgentRunKind {
  return value === "subtask" ? "subtask" : "interactive";
}

/**
 * Subtask capability-surface trimming contract
 * --------------------------------------------
 * Beyond the orchestration/interaction removal above, a dispatched subtask
 * (leaf) must not inherit the *implicit convenience defaults* that exist to
 * make interactive runs useful out of the box:
 *
 * - ALWAYS_ON capability packs (long-term-memory, skills) — dropped unless the
 *   agent explicitly declared them (enabledPacks / required skill packs).
 * - Host default tools (CLI `exa_search`/`fetchWebpage`/`ask_user`) — dropped;
 *   `ask_user` is also interaction-required and stripped either way.
 * - Default-mounted system capabilities (agent-orchestration) — dropped;
 *   orchestration tools are subtask-removed anyway, so skipping the mount at
 *   the source keeps the final surface identical without add-then-remove.
 * - Companion web/browser pack padding (LIGHT_WEB / FULL_BROWSER) — dropped;
 *   explicitly declared tools and reference-required tools still come through
 *   untouched, only the implicit same-pack companions are skipped.
 *
 * Explicit declarations (enabledPacks, direct tools, required skill packs),
 * the host-required CLI `code` fallback, reference-required tools, and the
 * creator's `disabledTools` (which keep final precedence) are all unchanged.
 * Interactive runs never skip any of these — interactive behavior is
 * byte-identical before/after.
 */

/**
 * Pure debug/evidence helper — NOT on the production tool-resolution path.
 *
 * Classifies each retained tool name against the subtask trimming contract so
 * tests and debugging can show WHY a tool survived a subtask trim: it was
 * explicitly declared, host-required, reference-required, or a mounted system
 * capability. Tools with no legitimate source are flagged `unexplained` —
 * under the trimming contract a minimal leaf should not carry them.
 */
export type SubtaskToolSource =
  | "explicit"
  | "host-required"
  | "reference-required"
  | "system";

export function classifySubtaskToolSources(args: {
  toolNames: ReadonlyArray<string>;
  explicitToolNames?: ReadonlyArray<string> | null;
  hostRequiredToolNames?: ReadonlyArray<string> | null;
  referenceRequiredToolNames?: ReadonlyArray<string> | null;
  systemToolNames?: ReadonlyArray<string> | null;
}): Array<{ toolName: string; sources: SubtaskToolSource[]; unexplained: boolean }> {
  const bySource: Array<[SubtaskToolSource, ReadonlyArray<string> | null | undefined]> = [
    ["explicit", args.explicitToolNames],
    ["host-required", args.hostRequiredToolNames],
    ["reference-required", args.referenceRequiredToolNames],
    ["system", args.systemToolNames],
  ];
  const sourceSets = bySource.map(([source, names]) => ({
    source,
    names: new Set(names ?? []),
  }));
  return args.toolNames.map((toolName) => {
    const sources = sourceSets
      .filter(({ names }) => names.has(toolName))
      .map(({ source }) => source);
    return { toolName, sources, unexplained: sources.length === 0 };
  });
}