import { existsSync } from "node:fs";
import { join } from "node:path";
import { MCP_TOOL_NAMES } from "../../agent-runtime/mcpConnectionSpecs";
import { buildManageProcessTool } from "../../agent-runtime/localWorkspaceToolDefs";
import {
  assembleLocalTurnSurface,
  expandConsolidatedLocalPolicyToolNames,
  resolveHostOsKind,
  type AssembledLocalTurnSurface,
} from "../../agent-runtime/assembleLocalTurnSurface";
import type {
  AgentRuntimeAgentConfig,
} from "../agentRuntimeLocal";
import type { EnvLike } from "./localRuntimeHelpers";
import {
  summarizeOpenAiToolNames,
} from "./localRuntimeDiagnostics";
import {
  shouldUseDeclaredOnlyLocalWorkspaceTools,
} from "./cliWorkspaceToolVariants";
import {
  buildLocalWorkspaceOpenAiTools,
  collapseLegacyProcessToolNames,
  buildLocalWorkspaceToolset,
} from "../../agent-runtime/localWorkspaceTools";
import {
  LOCAL_SERVER_TABLE_TOOL_NAME_SET,
  LOCAL_SERVER_WEB_TOOL_NAME_SET,
} from "./cliToolClassification";
import {
  FORCED_TOOLS,
  applyDisabledTools,
  expandEnabledPacks,
  resolveEffectiveEnabledPacks,
  addDefaultSystemCapabilityTools,
  applySystemBuiltinSkillFilter,
  appendEnabledPackPromptPatches,
  addDefaultLightWebToolsForConfiguredAgents,
} from "../../ai/tools/toolPacks";
import { resolveAgentRequiredPackIds } from "../../ai/tools/agentSkillConfig";
import { prepareTools } from "../../ai/tools/prepareTools";
import {
  filterToolNamesForRunKind,
  hasRunWakeChannel,
  isSubtaskRun,
} from "../../agent-runtime/agentRunIsolation";
import {
  CONTROL_AGENT_RUN_ACTIONS,
  buildControlAgentRunFunctionSchema,
} from "../../ai/tools/agent/controlAgentRunTool";
import { buildStartAgentRunFunctionSchema } from "../../ai/tools/agent/startAgentRunTool";
import { canonicalizeToolNames } from "../../ai/tools/toolNameAliases";
import {
  buildNoloWorkspaceOpenAiTools,
  filterClientNoloWorkspaceToolNames,
} from "../../agent-runtime/noloWorkspaceTools";
import {
  buildClientChromeConnectorOpenAiTools,
  buildClientServerPlatformOpenAiTools,
} from "../../ai/tools/clientPlatformTools";
import {
  parseJsonObject,
  buildDelegatedTaskContent,
} from "./cliProviderHelpers";
import { resolveRequestedRuntimeToolNames } from "../agentRuntimeLocal";

/**
 * CLI projection of the Nolo Browser Connector (`chrome_*`) schemas.
 *
 * Mirrors desktop's `buildDesktopChromeConnectorOpenAiTools`: schemas come from
 * the shared tool registry through `prepareTools` (never hand-copied), and
 * explicit declaration is the only gate — no host switch. This projection is
 * also what `buildLocalPolicyToolNames` summarizes, and `resolveLocalToolPolicy`
 * allows any agent-declared tool in default mode (`NOLO_LOCAL_TOOL_MODE` not
 * `restricted`); in restricted mode `chrome_*` follows the existing
 * `NOLO_LOCAL_ALLOWED_TOOLS` rule like every other non-default tool.
 *
 * Before this existed, `buildOpenAiTools` dropped the declared `chrome_*`
 * names, so the policy set never contained them and every call was denied
 * ("not enabled for local runtime runs") even though `cliLocalToolExecutors`
 * already registered real connector executors.
 */
export function buildCliChromeConnectorOpenAiTools(args: {
  toolNames?: string[];
}) {
  return buildClientChromeConnectorOpenAiTools({
    toolNames: args.toolNames,
    stripActivityMetadata: false,
  });
}

export function buildOpenAiTools(args: {
  agentKey?: string;
  toolNames?: string[];
  env: EnvLike;
  /** Explicit final run surface; when set, no host defaults may be re-added. */
  effectiveToolNames?: string[];
}) {
  const toolset = buildLocalWorkspaceToolsetForEnv(args);
  const workspaceToolNames = toolset.toolNames;
  // Interactive TUI sessions have a terminal wake channel: promoted execShell
  // tasks resume the conversation automatically with terminal facts + result
  // capsule, so exposing taskWait only invites an expensive polling round-trip.
  // Keep the schema on non-wake/headless hosts as the explicit fallback; the
  // executor/runtime capability itself remains available in both cases.
  const rawModelWorkspaceToolNames = (
    args.effectiveToolNames ?? workspaceToolNames
  ).filter((toolName) =>
    toolName !== "taskWait" || !hasRunWakeChannel(args.env)
  );
  // Shared SSOT consolidation with Desktop (Wave G): collapse the full writable
  // legacy process suite into single static manageProcess.
  const modelWorkspaceToolNames = collapseLegacyProcessToolNames(
    rawModelWorkspaceToolNames,
  );
  const toolNameSet = new Set(args.toolNames ?? []);
  const uiAskChoiceTools = toolNameSet.has("ask_user")
    ? prepareTools(["ask_user"])
    : [];
  const readPastedTextTools = toolNameSet.has("readPastedText")
    ? [
        {
          type: "function",
          function: {
            name: "readPastedText",
            description:
              "Read a chunk of a large TUI paste by pasteId. Use startLine and endLine to page through the full content. " +
              "A truncated read appends the exact next startLine; a range already delivered earlier in this session " +
              "answers with a short notice instead of resending (pass force:true to refetch after context compaction).",
            parameters: {
              type: "object",
              properties: {
                pasteId: {
                  type: "integer",
                  minimum: 1,
                  description: "The paste id from the user message reference.",
                },
                startLine: {
                  type: "integer",
                  minimum: 1,
                  description: "First 1-based line to return; defaults to 1.",
                },
                endLine: {
                  type: "integer",
                  minimum: 1,
                  description:
                    "Last 1-based line to return; each call is bounded to a 200-line chunk (a slightly larger explicit range is honored in one call).",
                },
                force: {
                  type: "boolean",
                  description:
                    "Refetch even when the requested range was already delivered earlier in this session.",
                },
              },
              required: ["pasteId"],
              additionalProperties: false,
            },
          },
        },
      ]
    : [];
  return [
    ...uiAskChoiceTools,
    ...readPastedTextTools,
    ...buildLocalWorkspaceOpenAiTools({
      toolNames: modelWorkspaceToolNames,
      exposeShellTools: toolset.exposeShellTools,
    }).map((tool: any) =>
      tool?.function?.name === "manageProcess"
        ? buildManageProcessTool({
            includeWait:
              rawModelWorkspaceToolNames.includes("taskWait") &&
              !hasRunWakeChannel(args.env),
          })
        : tool,
    ),
    ...buildCliChromeConnectorOpenAiTools({ toolNames: args.toolNames }),
    ...buildServerPlatformOpenAiTools({ toolNames: args.toolNames }),
    ...buildNoloWorkspaceOpenAiTools({
      toolNames: filterClientNoloWorkspaceToolNames(args.toolNames),
    }),
    ...buildOrchestrationOpenAiTools({
      toolNameSet,
      env: args.env,
    }),
  ];
}

/**
 * 编排工具（startAgentRun / controlAgentRun）的 cli-local 投影。
 *
 * 两处裁剪，动机不同，别合并：
 *
 * - startAgentRun 的 `wait` / `resultMode` **无条件**去掉。cli-local 的执行器
 *   （createCliStartAgentRunExecutor）永远 spawn 后立即返回，从不读这两个参数。
 *   留着就是 schema 在替执行器撒谎。这不是策略，是对齐事实。
 * - controlAgentRun 的 `wait` 动作**按唤醒通道**去掉。执行器是支持它的，但有
 *   终态唤醒时它是纯冗余：唤醒会把对话接回来。留着的实际代价是模型拿连续
 *   `wait` 当轮询用，而 wait 超时与 run 进程超时在返回载荷里共用 `status`
 *   字段，于是「我等超时了」被渲染成「它失败了」。有唤醒时同时把 status 收缩
 *   成诊断语义（wakeEnabled），顶层「跟进度」affordance 一并移除。
 */
function buildOrchestrationOpenAiTools(args: {
  toolNameSet: Set<string>;
  env: EnvLike;
}) {
  const names = ["startAgentRun", "controlAgentRun"].filter((name) =>
    args.toolNameSet.has(name),
  );
  // typed review 工具（requestTaskReview / recordTaskReviewDecision）已整块移除
  // （2026-11-15 owner 决定放弃 typed review）。它们此前已从默认注册与能力包
  // 撤下，只剩一条需 hostTaskRef + scope 三重校验的显式通道；那条通道从未
  // 接上生产完成度生产者，实际不可用，故连同 schema 一起删除。
  if (names.length === 0) return [];
  const waitCapableActions = CONTROL_AGENT_RUN_ACTIONS.filter(
    (action) => action !== "wait",
  );
  const wakeChannel = hasRunWakeChannel(args.env);
  const controlSchema = buildControlAgentRunFunctionSchema({
    actions: [...(wakeChannel ? waitCapableActions : CONTROL_AGENT_RUN_ACTIONS), "recoverPreparedWriter"],
    wakeEnabled: wakeChannel,
  });
  const startSchema = buildStartAgentRunFunctionSchema({
    supportsWait: false,
    wakeEnabled: wakeChannel,
    includeInstabox: hostExposesInstaboxParams(args.env),
    includeResourcePointers: false,
  });
  // prepareTools 的返回值与其内部缓存共享对象，只能替换不能就地改写。
  return [
    ...prepareTools(names).map((tool: any) => {
      if (tool?.function?.name === "controlAgentRun") {
        return { ...tool, function: controlSchema };
      }
      if (tool?.function?.name === "startAgentRun") {
        return { ...tool, function: startSchema };
      }
      return tool;
    }),
  ];
}

const CLI_DEFAULT_TOOLS = [
  "exa_search",
  "fetchWebpage",
  // ask_user 回到 CLI/TUI 默认面，但在 toolDiscovery 中归入冷工具（COLD_TOOL_HINTS），
  // 平时折叠在 discoverTools 目录里（0 闲置 schema token），进入 grill-me/plan/boost/goal
  // 或需要向用户拍板时按需加载。
  "ask_user",
  // 凭据请求面板（Block 1a）：抬 kind:"input" gate，宿主面板输入后在宿主进程内写 store。
  "secret-request",
] as const;

function addDefaultCliCoreTools(
  toolNames: string[],
  env?: EnvLike,
  args?: { skipHostDefaults?: boolean },
): string[] {
  // FORCED_TOOLS 当前为空。CLI 默认注入 LIGHT_WEB（exa_search/fetchWebpage）、
  // ask_user（冷发现，0 闲置 token）与 secret-request；不再包含 CLI 侧未兑现 schema
  // 的 show_interaction。headless/declared-only 与 subtask（skipHostDefaults）
  // 跳过交互便利默认，叶子任务只保留显式声明（见 agentRunIsolation.ts 裁剪契约）。
  const declaredOnly =
    args?.skipHostDefaults === true ||
    (env ? shouldUseDeclaredOnlyLocalWorkspaceTools(env) : false);
  const injected = declaredOnly
    ? [...FORCED_TOOLS]
    : [...FORCED_TOOLS, ...CLI_DEFAULT_TOOLS];
  return [...new Set([...toolNames, ...injected])];
}

export function resolveCliEffectiveEnabledPacks(args: {
  enabledPacks?: string[] | null;
  /** 新三态字段；存在时以它为准，缺失则回落 enabledPacks。 */
  skills?: Record<string, unknown> | null;
  declaredOnly?: boolean;
  /** Subtask/leaf run：跳过 ALWAYS_ON（memory/skills）交互默认包。 */
  isSubtask?: boolean;
}): string[] {
  return resolveEffectiveEnabledPacks({
    enabledPacks: resolveAgentRequiredPackIds(args),
    declaredOnly: args.declaredOnly,
    // 子任务不继承 ALWAYS_ON 交互默认（memory/skills）——agent 显式声明
    // （enabledPacks / required skill packs）的包照常展开；code 兜底是
    // host-required，子任务保留（否则零声明叶子上没有任何文件/shell 工具）。
    includeAlwaysOnPacks: args.isSubtask !== true,
    emptyFallbackPacks: ["code"],
  });
}

export function withRuntimeEnabledPacksAndPrompt(
  config: AgentRuntimeAgentConfig,
): AgentRuntimeAgentConfig {
  const rawRecord = (config as unknown as { rawRecord?: Record<string, unknown> })
    .rawRecord ?? {};
  const enabledPacks =
    (config as unknown as { enabledPacks?: string[] }).enabledPacks ??
    (rawRecord.enabledPacks as string[] | undefined);
  const prompt = appendEnabledPackPromptPatches(
    (config as { prompt?: string }).prompt,
    enabledPacks,
  );
  if (
    prompt === (config as { prompt?: string }).prompt &&
    !enabledPacks?.length
  ) {
    return config;
  }
  return {
    ...config,
    ...(enabledPacks?.length ? { enabledPacks } : {}),
    ...(prompt ? { prompt } : {}),
  };
}

/**
 * MCP 三工具（`listMcpConnections` / `listMcpTools` / `callMcpTool`，约 385 token）
 * 的**按需暴露**开关。
 *
 * 默认不常驻：CLI/TUI 默认会话里根本没配 MCP 连接时，这三个 schema 只会白占
 * 上下文——执行器存在不等于模型该看到它们。暴露只有两条来路：
 *  1. **Agent 显式声明**（`agent.tools` 里写了名字）：声明即意图，且只有声明过的
 *     名字才会进到这一层的候选列表里；
 *  2. **宿主显式开启** `NOLO_EXPOSE_MCP_TOOLS=1`：宿主已经知道这个账号/这台机器
 *     上有可用连接（它才拿得到异步的 LevelDB 连接仓库），替模型把三个 schema 补上；
 *  3. **本机已有连接存储**（`hostHasLocalMcpConnections`）：调用方 env 给出
 *     `NOLO_HOME`（或 `HOME`）且其 `data/` 下存在 LevelDB/SQLite 时也暴露——
 *     用户配过连接后无需再记 env 开关，对话里直接可用。接受的取舍：交互 TUI 传的
 *     env 就是完整进程环境（含 `HOME`），共用库由任意本地使用创建，因此凡给过
 *     本机库的机器上这三个 schema 常驻（约 385 token），探针测「库存在」而非
 *     「确有连接」；探针刻意只认 env 里显式的 home、不回退进程 `homedir()`，使得
 *     curated env（测试/消融的 `env:{}`）仍严格表示「没开」。declared-only 面不吃
 *     本条自动暴露（见 `resolveCliRequestedToolNames` 内的门控）。
 *
 * 三条来路都在**会话开始时**按 env + agent 记录算一次，落到 tool-NAME 层，于是
 * prepareTools 的缓存键在同一会话内保持稳定——按需暴露不会击穿 provider 前缀缓存。
 */
export const MCP_EXPOSURE_ENV = "NOLO_EXPOSE_MCP_TOOLS";

function hostExposesMcpTools(env: EnvLike): boolean {
  return String(env[MCP_EXPOSURE_ENV] ?? "").trim() === "1";
}

/**
 * 宿主已知的本地 MCP 连接是否存在（同步探针，仅存在性）。
 *
 * `resolveCliRequestedToolNames` 是同步纯函数、没有 authority 读取能力，因此
 * 探针只做文件系统存在性判断：本地 MCP 连接的权威存储是 LevelDB/SQLite，
 * `<NOLO_HOME>/data/`（或注入 `HOME` 的 `<HOME>/.nolo/data/`）下只要有任何数据库
 * 文件，就说明本机可能有过连接记录。该库是 CLI 全部本地状态共用库，探针测的是
 * 「库存在」而非「确有 MCP 连接」，误报时最多多暴露三个 schema（约 385 token），
 * 且执行层仍要求真实连接存在 + 逐次宿主确认，所以误报的代价只有上下文开销；
 * 漏报则退化为现状（不暴露），不会破坏任何已有行为。
 * 刻意只认调用方 env 里显式给出的 `NOLO_HOME`/`HOME`、不回退进程 `homedir()`：
 * 一是让 curated env（测试/消融的 `env:{}`）严格表示「没开」；二是因为交互 TUI
 * 传入的 env 本就是完整进程环境（含 `HOME`），真实会话下凡给过本机库就会常驻
 * 这三 schema（约 385 token，已接受的取舍），回退 `homedir()` 则会让连 curated
 * env 也得替进程背书。无显式 home 时返回 false。解析全程在 try 内。
 */
export function hostHasLocalMcpConnections(env: EnvLike): boolean {
  try {
    const noloHome = String(env.NOLO_HOME ?? "").trim();
    const stateHome = String(env.HOME ?? "").trim();
    const home = noloHome || (stateHome ? join(stateHome, ".nolo") : "");
    if (!home) return false;
    return existsSync(join(home, "data", "leveldb.sqlite")) || existsSync(join(home, "data", "leveldb"));
  } catch {
    return false;
  }
}

export const INSTABOX_SCHEMA_EXPOSURE_ENV = "NOLO_EXPOSE_INSTABOX_PARAMS";

function hostExposesInstaboxParams(env: EnvLike): boolean {
  return String(env[INSTABOX_SCHEMA_EXPOSURE_ENV] ?? "").trim() === "1";
}

export function resolveCliRequestedToolNames(
  agentConfig: AgentRuntimeAgentConfig,
  env: EnvLike,
  systemBuiltinSkills?: Record<string, boolean> | null,
): string[] {
  const declaredOnly = shouldUseDeclaredOnlyLocalWorkspaceTools(env);
  const isSubtask = isSubtaskRun(env);
  // Subtask capability-surface trimming（契约见 agentRunIsolation.ts）：
  // 子任务跳过隐式交互便利默认——ALWAYS_ON memory/skills 包、CLI 默认
  // web 工具（ask_user 本就只在显式声明时出现）、默认挂载的系统能力（agent-orchestration，反正最后
  // 也会被 run-kind 过滤剥掉，源头跳过避免先加后减）、LIGHT_WEB 同包伴随注入。
  // 显式 enabledPacks/direct tools、host-required 的 code 兜底、disabledTools
  // 最终优先、declared-only 语义、末尾的 run-kind 隔离过滤全部不变。
  const coreExpanded = addDefaultCliCoreTools(
    canonicalizeToolNames(
      expandEnabledPacks(
        resolveCliEffectiveEnabledPacks({
          enabledPacks: (agentConfig as any)?.enabledPacks,
          skills: (agentConfig as any)?.skills,
          declaredOnly,
          isSubtask,
        }),
        resolveRequestedRuntimeToolNames({ agentConfig }),
      ),
    ),
    env,
    { skipHostDefaults: isSubtask },
  );
  // 子任务不做 LIGHT_WEB 伴随注入：显式声明的 web 工具本身照常保留，
  // 只是隐式补齐的同包伙伴（如只声明 fetchWebpage 时的 exa_search）不再出现。
  const expanded = isSubtask
    ? coreExpanded
    : addDefaultLightWebToolsForConfiguredAgents(coreExpanded, agentConfig);
  const filtered = applySystemBuiltinSkillFilter(
    // Default-on system capabilities (agent-orchestration) are mounted for
    // every non-declared-only interactive agent before the global filter runs,
    // so the user's global "off" still wins. declared-only (ablation) and
    // subtask runs keep their strict surface.
    declaredOnly || isSubtask ? expanded : addDefaultSystemCapabilityTools(expanded),
    systemBuiltinSkills,
  );
  const afterDisabled = applyDisabledTools(
    filtered,
    (agentConfig as any)?.disabledTools,
  );
  // Agent-run isolation: dispatched subtasks (NOLO_AGENT_RUN_CHILD=1) lose
  // orchestration tools (startAgentRun/controlAgentRun/listAgents/... ) and
  // interaction tools (ask_user). The subtask keeps all "干活" tools.
  // Interactive runs unchanged. Applied at the tool-NAME layer so the
  // prepareTools cache key (built from this final list) stays coherent across
  // run kinds.
  //
  // MCP 三工具按需暴露（见上方 `MCP_EXPOSURE_ENV`）：声明过的名字本来就在
  // `afterDisabled` 里，原样放行；没声明就不补——除非宿主显式开启，此时才把
  // 三个名字补进最终面。`disabledTools` 在补齐之后重放一遍，保证「用户禁用」
  // 永远压过「宿主开启」。自动暴露受 declaredOnly 门控：消融面本就不吃任何
  // 默认注入（含 LIGHT_WEB 伴随与系统能力），MCP 自动补齐同样不得污染，
  // 否则消融在生产形状 env（完整进程环境）下也保不住。
  const mcpSurface = !declaredOnly && (hostExposesMcpTools(env) || hostHasLocalMcpConnections(env))
    ? applyDisabledTools(
      [...new Set([...afterDisabled, ...MCP_TOOL_NAMES])],
      (agentConfig as any)?.disabledTools,
    )
    : afterDisabled;
  return filterToolNamesForRunKind(mcpSurface, isSubtask);
}

export function resolveProviderOpenAiToolBundle(
  agentConfig: AgentRuntimeAgentConfig,
  env: EnvLike,
  buildTools: typeof buildOpenAiTools = buildOpenAiTools,
  additionalToolNames: string[] = [],
) {
  const requestedToolNames = [
    ...new Set([
      ...(Array.isArray((agentConfig as any).runScopedToolSurface?.finalToolNames)
        ? (agentConfig as any).runScopedToolSurface.finalToolNames
        : resolveCliRequestedToolNames(agentConfig, env, null)),
      ...additionalToolNames,
    ]),
  ];
  const tools = buildTools({
    agentKey: agentConfig.key,
    toolNames: requestedToolNames,
    ...(Array.isArray((agentConfig as any).runScopedToolSurface?.finalToolNames)
      ? { effectiveToolNames: requestedToolNames }
      : {}),
    env,
  } as Parameters<typeof buildTools>[0]);
  return { requestedToolNames, tools };
}

export function buildLocalWorkspaceToolsetForEnv(args: {
  toolNames?: string[];
  env: EnvLike;
  useDeclaredToolNamesOnly?: boolean;
}) {
  const toolset = buildLocalWorkspaceToolset({
    declaredToolNames: args.toolNames,
    exposeShellTools: true,
    // The requested list is already the effective run surface. Re-expanding
    // shell/workspace defaults here would bypass run-scoped constraints.
    useDeclaredToolNamesOnly: args.useDeclaredToolNamesOnly === true ||
      (args.useDeclaredToolNamesOnly === undefined &&
        shouldUseDeclaredOnlyLocalWorkspaceTools(args.env)),
  });
  return toolset;
}

export function buildLocalPolicyToolNames(args: {
  agentKey?: string;
  toolNames?: string[];
  env: EnvLike;
  buildProviderOpenAiTools?: typeof buildOpenAiTools;
}) {
  if (args.toolNames?.length === 0) return [];
  const schemaBuilder = args.buildProviderOpenAiTools ?? buildOpenAiTools;
  const tools = schemaBuilder({
    agentKey: args.agentKey,
    toolNames: args.toolNames,
    env: args.env,
  });
  const policyNames = summarizeOpenAiToolNames(
    tools as Array<Record<string, unknown>>,
  );
  return expandConsolidatedLocalPolicyToolNames({
    policyNames,
    requestedToolNames: args.toolNames,
    includeTaskWait: !hasRunWakeChannel(args.env),
  });
}

export function buildServerPlatformOpenAiTools(args: { toolNames?: string[] }) {
  return buildClientServerPlatformOpenAiTools({
    toolNames: args.toolNames,
    tableToolNameSet: LOCAL_SERVER_TABLE_TOOL_NAME_SET,
    webToolNameSet: LOCAL_SERVER_WEB_TOOL_NAME_SET,
    includeManageMemory: true,
    includeStartAgentRun: false,
  });
}

export function buildCliLocalTurnSurface(args: {
  grantId: string;
  agentKey: string;
  actorId?: string | null;
  isSubtask?: boolean;
  readOnly?: boolean;
  background?: boolean;
  exposeShellTools?: boolean;
  processControl?: boolean;
  effectiveToolNames: readonly string[];
  allowedToolNames?: readonly string[];
  blockedToolNames?: readonly string[];
  disabledToolNames?: readonly string[];
  platform?: string;
}): AssembledLocalTurnSurface {
  const trimmedActor = typeof args.actorId === "string" ? args.actorId.trim() : "";
  const actorId = trimmedActor && trimmedActor !== "local" ? trimmedActor : null;
  const visibility = actorId ? "private" : "anonymous";
  const runKind = args.readOnly
    ? "readonly-subtask"
    : args.isSubtask
      ? "subtask"
      : "top-level";
  const exposeShellTools = args.exposeShellTools ?? true;
  const processControl = args.processControl ?? exposeShellTools;
  return assembleLocalTurnSurface({
    grantId: args.grantId,
    uiHost: "cli",
    os: resolveHostOsKind(args.platform),
    agentKey: args.agentKey,
    actorId,
    visibility,
    runKind,
    trustedPrivateInvocation: visibility === "private" && runKind !== "readonly-subtask",
    exposeShellTools,
    processControl,
    interactiveApproval: !args.background,
    explicitToolNames: args.effectiveToolNames,
    ...(args.allowedToolNames !== undefined ? { allowedToolNames: args.allowedToolNames } : {}),
    ...(args.blockedToolNames !== undefined ? { blockedToolNames: args.blockedToolNames } : {}),
    ...(args.disabledToolNames !== undefined ? { disabledToolNames: args.disabledToolNames } : {}),
  });
}
