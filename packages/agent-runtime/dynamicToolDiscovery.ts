import { isHotEagerTool } from "./toolDiscovery";

export const DYNAMIC_DISCOVER_TOOLS_NAME = "discoverTools";

/**
 * Only fold cold tools behind `discoverTools` when at least this many cold
 * tools exist. Specialized agents with 1–2 custom tools keep them eagerly
 * exposed with zero extra discovery round.
 */
export const MIN_COLD_TOOLS_FOR_DYNAMIC_DISCOVERY = 3;

const COLD_TOOL_HINTS: Record<string, string> = {
  manageMemory: "长期记忆(query/remember/delete)",
  queryMemory: "查长期记忆",
  rememberMemory: "保存长期记忆",
  deleteMemory: "删除长期记忆",
  listAgents: "查可用agent与额度",
  startAgentRun: "异步派发子agent",
  controlAgentRun: "查/停/续后台run",
  runStreamingAgent: "前台流式调用子agent",
  manageProcess: "后台进程启/查/停",
  launchProcess: "启动后台进程",
  taskWait: "等待后台任务终态",
  taskStop: "停止后台任务",
  exa_search: "联网搜索",
  fetchWebpage: "抓URL网页正文（禁curl）",
  read_image: "读取本地图片",
  readAgent: "读取指定agent详情",
  listRuntimes: "查看可用执行后端",
  createTable: "创建结构化数据表",
  createAgent: "创建新agent",
  updateAgent: "更新agent配置",
  updateSelf: "更新自身配置",
  queryModelUsage: "查询模型用量与费用",
  createAgentAutomation: "创建定时/事件自动化",
  updateAgentAutomation: "更新自动化规则",
  ask_user: "结构化澄清提问与多方案拍板",
  show_interaction: "展示交互式卡片/选择",
  applyEdit: "按精确片段局部编辑文件",
  materializeWorkspaceFile: "物化Space/Artifact文件到沙箱input/",
  materializeSkillAssets: "物化内置/Space技能到沙箱work/skills/",
  commitSandboxArtifact: "校验并持久化沙箱output/产物",
};

export function getOpenAiToolName(tool: unknown): string {
  if (!tool || typeof tool !== "object") return "";
  const t = tool as any;
  return String(t?.function?.name ?? t?.name ?? "").trim();
}

export function extractColdCatalogDescriptions(allTools: readonly unknown[]): Map<string, string> {
  const descriptions = new Map<string, string>();
  for (const t of allTools) {
    const name = getOpenAiToolName(t);
    if (!name || isHotEagerTool(name) || name === "readPastedText") continue;
    const rawDesc = String((t as any)?.function?.description ?? (t as any)?.description ?? "");
    const hint = COLD_TOOL_HINTS[name] || rawDesc.split("\n")[0].trim().slice(0, 64);
    if (hint) descriptions.set(name, hint);
  }
  return descriptions;
}

export function buildDynamicDiscoverToolsSchema(coldTools: readonly unknown[]) {
  const catalogLines = coldTools
    .map((t) => {
      const name = getOpenAiToolName(t);
      if (!name) return "";
      const rawDesc = String((t as any)?.function?.description ?? (t as any)?.description ?? "");
      const hint = COLD_TOOL_HINTS[name] || rawDesc.split("\n")[0].trim().slice(0, 32);
      return hint ? `${name}(${hint})` : name;
    })
    .filter(Boolean);

  return {
    type: "function",
    function: {
      name: DYNAMIC_DISCOVER_TOOLS_NAME,
      description:
        `加载未预装工具 schema（已在当前可调用列表中的工具直接调用；仅未加载工具才调用本工具，调用后下轮可用，禁猜参或用 execShell 绕道）：${catalogLines.join("、")}`,
      parameters: {
        type: "object",
        properties: {
          names: {
            type: "array",
            items: { type: "string" },
            description: "从目录精确选择工具名",
          },
          query: {
            type: "string",
            description: "按关键词搜未预装工具",
          },
        },
      },
    },
  };
}

/**
 * Pre-seed `loadedColdTools` from prior conversation turns so multi-turn
 * resumes keep previously loaded cold tools active without re-discovering.
 */
export function seedLoadedColdToolsFromMessages(
  messages: readonly unknown[],
  availableColdNames: readonly string[],
  loadedColdTools: Set<string>,
): void {
  if (availableColdNames.length === 0 || messages.length === 0) return;
  const coldLowerMap = new Map<string, string>();
  for (const name of availableColdNames) {
    coldLowerMap.set(name.toLowerCase(), name);
  }
  const addIfCold = (candidate: unknown) => {
    const s = String(candidate ?? "").trim();
    if (!s) return;
    const canonical = coldLowerMap.get(s.toLowerCase());
    if (canonical) loadedColdTools.add(canonical);
  };

  for (const msg of messages) {
    if (!msg || typeof msg !== "object") continue;
    const m = msg as any;
    if (Array.isArray(m.tool_calls)) {
      for (const tc of m.tool_calls) {
        const fnName = String(tc?.function?.name ?? tc?.name ?? "").trim();
        addIfCold(fnName);
        if (fnName === DYNAMIC_DISCOVER_TOOLS_NAME) {
          try {
            const rawArgs = tc?.function?.arguments ?? tc?.arguments;
            const parsed = typeof rawArgs === "string" ? JSON.parse(rawArgs) : rawArgs;
            if (parsed && typeof parsed === "object" && Array.isArray(parsed.names)) {
              for (const n of parsed.names) addIfCold(n);
            }
          } catch {}
        }
      }
    }
    // Restore cold tools previously loaded via `discoverTools({ query })` from tool result payloads
    if (m.role === "tool" && typeof m.content === "string" && m.content.includes('"loaded"')) {
      try {
        const parsed = JSON.parse(m.content);
        if (parsed && typeof parsed === "object" && parsed.ok === true) {
          if (Array.isArray(parsed.loaded)) {
            for (const n of parsed.loaded) addIfCold(n);
          }
          if (Array.isArray(parsed.alreadyLoaded)) {
            for (const n of parsed.alreadyLoaded) addIfCold(n);
          }
        }
      } catch {}
    }
  }
}

export function markNewlyGrantedColdToolsLoaded(
  prevTools: readonly unknown[] | undefined,
  nextTools: readonly unknown[] | undefined,
  loadedColdTools: Set<string>,
): void {
  if (!nextTools || nextTools.length === 0) return;
  const prevNames = new Set((prevTools ?? []).map(getOpenAiToolName).filter(Boolean));
  for (const tool of nextTools) {
    const name = getOpenAiToolName(tool);
    if (!name || isHotEagerTool(name) || name === "readPastedText") continue;
    if (!prevNames.has(name)) {
      loadedColdTools.add(name);
    }
  }
}

export function filterToolsWithDynamicDiscovery<T>(
  allTools: readonly T[],
  loadedColdTools: ReadonlySet<string>,
): T[] {
  const hot: T[] = [];
  const cold: T[] = [];
  for (const tool of allTools) {
    const name = getOpenAiToolName(tool);
    if (!name || isHotEagerTool(name) || name === "readPastedText") {
      hot.push(tool);
    } else {
      cold.push(tool);
    }
  }
  if (cold.length < MIN_COLD_TOOLS_FOR_DYNAMIC_DISCOVERY) {
    return [...allTools];
  }
  const loaded = cold.filter((t) => loadedColdTools.has(getOpenAiToolName(t)));
  const remaining = cold.filter((t) => !loadedColdTools.has(getOpenAiToolName(t)));
  if (remaining.length === 0) {
    return [...hot, ...loaded];
  }
  return [...hot, buildDynamicDiscoverToolsSchema(remaining) as unknown as T, ...loaded];
}

export function resolveDynamicToolsForMessages<T>(
  allTools: readonly T[],
  messages: readonly unknown[] | undefined,
  loadedColdTools: Set<string>,
): T[] {
  if (allTools.length === 0) return [];
  if (messages && messages.length > 0) {
    const coldNames = allTools
      .map(getOpenAiToolName)
      .filter((n) => n && !isHotEagerTool(n) && n !== "readPastedText");
    seedLoadedColdToolsFromMessages(messages, coldNames, loadedColdTools);
  }
  return filterToolsWithDynamicDiscovery(allTools, loadedColdTools);
}

export function executeDynamicDiscoverTools(
  rawArgs: unknown,
  availableColdNames: readonly string[],
  loadedColdTools: Set<string>,
  coldCatalogDescriptions?: ReadonlyMap<string, string>,
): { ok: true; loaded: string[]; alreadyLoaded: string[]; available: string[]; note: string } {
  let parsed: any = {};
  if (typeof rawArgs === "string") {
    try { parsed = JSON.parse(rawArgs); } catch {}
  } else if (rawArgs && typeof rawArgs === "object") {
    parsed = rawArgs;
  }
  if (!parsed || typeof parsed !== "object") {
    parsed = {};
  }
  const reqNames: string[] = Array.isArray(parsed.names)
    ? parsed.names.map((x: unknown) => String(x ?? "").trim()).filter(Boolean)
    : [];
  const q = typeof parsed.query === "string" ? parsed.query.trim().toLowerCase() : "";

  const matched = new Set<string>();
  const availSet = new Set(availableColdNames);
  for (const n of reqNames) {
    if (availSet.has(n)) {
      matched.add(n);
    } else {
      const ci = availableColdNames.find((a) => a.toLowerCase() === n.toLowerCase());
      if (ci) matched.add(ci);
    }
  }
  if (q) {
    for (const a of availableColdNames) {
      const hint = (COLD_TOOL_HINTS[a] ?? "").toLowerCase();
      const catalogDesc = (coldCatalogDescriptions?.get(a) ?? "").toLowerCase();
      if (a.toLowerCase().includes(q) || hint.includes(q) || catalogDesc.includes(q)) {
        matched.add(a);
      }
    }
  }

  const newlyLoaded: string[] = [];
  const alreadyLoaded: string[] = [];
  for (const name of matched) {
    if (loadedColdTools.has(name)) {
      alreadyLoaded.push(name);
    } else {
      loadedColdTools.add(name);
      newlyLoaded.push(name);
    }
  }

  return {
    ok: true,
    loaded: newlyLoaded,
    alreadyLoaded,
    available: availableColdNames.filter((n) => !loadedColdTools.has(n)),
    note: newlyLoaded.length > 0 || alreadyLoaded.length > 0
      ? "Loaded tool schemas are now active. Call them directly on your next step."
      : "No matching tool name found; pick exact names from `available`.",
  };
}
