import { MCP_TOOL_NAMES } from "../../agent-runtime/mcpConnectionSpecs";
import { buildManageProcessTool } from "../../agent-runtime/localWorkspaceToolDefs";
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
  buildLocalWorkspaceToolset,
} from "../agentRuntimeLocal";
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
  CHROME_CONNECTOR_ACCEPTED_TOOL_NAMES,
  canonicalizeChromeConnectorToolNames,
} from "../../ai/tools/chromeConnectorTools";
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
import { readXhsProfileFunctionSchema } from "../../ai/tools/readXhsProfileTool";
import { readXPostFunctionSchema } from "../../ai/tools/readXPostTool";
import {
  buildManageMemoryFunctionSchema,
  type ManageMemoryAction,
} from "../../ai/tools/manageMemoryToolSchema";
import {
  parseJsonObject,
  buildDelegatedTaskContent,
} from "./cliProviderHelpers";
import { resolveRequestedRuntimeToolNames } from "../agentRuntimeLocal";

const CLI_CHROME_CONNECTOR_TOOL_NAME_SET = new Set<string>(
  CHROME_CONNECTOR_ACCEPTED_TOOL_NAMES,
);

/** Declared `chrome_*` names (agent manifest / run surface), order-preserving. */
export function filterCliChromeConnectorToolNames(toolNames?: string[]) {
  // Declared legacy `chrome_*` names project to canonical `browser_*`.
  return canonicalizeChromeConnectorToolNames(toolNames);
}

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
  return prepareTools(filterCliChromeConnectorToolNames(args.toolNames));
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
  const LEGACY_PROCESS_SCHEMA_TOOLS = new Set([
    "launchProcess",
    "listProcesses",
    "readProcessOutput",
    "taskWait",
    "taskStop",
  ]);
  const rawModelWorkspaceToolNames = (
    args.effectiveToolNames ?? workspaceToolNames
  ).filter((toolName) =>
    toolName !== "taskWait" || !hasRunWakeChannel(args.env)
  );
  // Collapse the full 4-5 legacy process schemas into single static manageProcess
  // whenever the complete writable process suite is present (including real CLI runs
  // where effectiveToolNames is populated). Read-only subsets (missing launchProcess/taskStop)
  // and narrow explicit ablations (missing listProcesses/readProcessOutput) are preserved as-is.
  const shouldCollapseProcessSchemas =
    rawModelWorkspaceToolNames.includes("launchProcess") &&
    rawModelWorkspaceToolNames.includes("listProcesses") &&
    rawModelWorkspaceToolNames.includes("readProcessOutput") &&
    rawModelWorkspaceToolNames.includes("taskStop");
  const modelWorkspaceToolNames = shouldCollapseProcessSchemas
    ? [
        ...rawModelWorkspaceToolNames.filter(
          (name) => !LEGACY_PROCESS_SCHEMA_TOOLS.has(name) && name !== "manageProcess",
        ),
        "manageProcess",
      ]
    : rawModelWorkspaceToolNames;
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
  // ask_user 不在默认面：它只在 agent 显式声明（direct tool 或 enabledPacks
  // 展开）时才暴露。默认常驻白占 schema/菜单指令上下文，而多轮里真正需要向
  // 用户提问的比例很低；TUI 的 AskChoice dialog、headless 的编号菜单降级、
  // executor 与 policy 通道全部照旧，只是不再「未声明也可见」。
  // 凭据请求面板（Block 1a）：抬 kind:"input" gate，宿主面板输入后在宿主进程内写 store。
  "secret-request",
  // 非阻塞展示型交互（与 ask_user 的阻塞提问区分）
  "show_interaction",
] as const;

function addDefaultCliCoreTools(
  toolNames: string[],
  env?: EnvLike,
  args?: { skipHostDefaults?: boolean },
): string[] {
  // FORCED_TOOLS 当前为空。CLI 默认只注入 LIGHT_WEB（exa_search/fetchWebpage）
  // 与 secret-request/show_interaction；ask_user 需 agent 显式声明才注入（TUI 有
  // AskChoice dialog 交互通道，但不再默认常驻）。headless/declared-only 模式
  // 既不注入 ask_user，也没有 requestUserChoice 通道（调用时走编号菜单降级）。
  // subtask（skipHostDefaults）同样跳过——exa_search/fetchWebpage 是交互便利
  // 默认，叶子任务只保留显式声明（见 agentRunIsolation.ts 裁剪契约）。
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
 *     上有可用连接（它才拿得到异步的 LevelDB 连接仓库），替模型把三个 schema 补上。
 *
 * 两者都在**会话开始时**按 env + agent 记录算一次，落到 tool-NAME 层，于是
 * prepareTools 的缓存键在同一会话内保持稳定——按需暴露不会击穿 provider 前缀缓存。
 */
export const MCP_EXPOSURE_ENV = "NOLO_EXPOSE_MCP_TOOLS";

function hostExposesMcpTools(env: EnvLike): boolean {
  return String(env[MCP_EXPOSURE_ENV] ?? "").trim() === "1";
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
  // 永远压过「宿主开启」。
  const mcpSurface = hostExposesMcpTools(env)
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
  if (policyNames.includes("manageProcess")) {
    const requestedSet = new Set(args.toolNames ?? []);
    const legacyFallbacks = [
      "launchProcess",
      "listProcesses",
      "readProcessOutput",
      "taskStop",
      ...(!hasRunWakeChannel(args.env) || requestedSet.has("taskWait") ? ["taskWait"] : []),
    ];
    for (const legacy of legacyFallbacks) {
      if (!args.toolNames || requestedSet.has(legacy)) {
        policyNames.push(legacy);
      }
    }
  }
  if (policyNames.includes("manageMemory")) {
    const requestedSet = new Set(args.toolNames ?? []);
    for (const legacy of ["queryMemory", "rememberMemory", "deleteMemory"]) {
      if (!args.toolNames || requestedSet.has(legacy)) {
        policyNames.push(legacy);
      }
    }
  }
  return [...new Set(policyNames)];
}

export function buildServerPlatformOpenAiTools(args: { toolNames?: string[] }) {
  const toolNameSet = new Set(args.toolNames ?? []);
  const tableTools = prepareTools(
    Array.from(toolNameSet).filter((name) =>
      LOCAL_SERVER_TABLE_TOOL_NAME_SET.has(name),
    ),
  );
  const webTools = prepareTools(
    Array.from(toolNameSet).filter((name) =>
      LOCAL_SERVER_WEB_TOOL_NAME_SET.has(name),
    ),
  );
  const memoryActions: ManageMemoryAction[] = [
    ...(toolNameSet.has("queryMemory") ? (["query"] as const) : []),
    ...(toolNameSet.has("rememberMemory") ? (["remember"] as const) : []),
    ...(toolNameSet.has("deleteMemory") ? (["delete"] as const) : []),
  ];
  return [
    ...(memoryActions.length > 0
      ? [
          {
            type: "function",
            function: buildManageMemoryFunctionSchema({ actions: memoryActions }),
          },
        ]
      : []),
    ...(toolNameSet.has("read_xhs_profile")
      ? [
          {
            type: "function",
            function: readXhsProfileFunctionSchema,
          },
        ]
      : []),
    ...(toolNameSet.has("read_x_post")
      ? [
          {
            type: "function",
            function: readXPostFunctionSchema,
          },
        ]
      : []),
    ...tableTools,
    ...webTools,
  ];
}
