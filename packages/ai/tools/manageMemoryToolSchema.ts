/**
 * Unified static memory tool schema (`manageMemory`) for CLI/local hosts.
 *
 * Consolidates `queryMemory` + `rememberMemory` + `deleteMemory` into a single
 * action-dispatched schema to eliminate duplicated descriptions and shared
 * parameters (`storage`, `mode`, `activityId`) on every round, while preserving
 * read-only narrowing (e.g., `actions: ["query"]` omits all write/delete params).
 *
 * Legacy individual schemas (`queryMemoryFunctionSchema`,
 * `rememberMemoryFunctionSchema`, `deleteMemoryFunctionSchema`) remain intact
 * for backward compatibility and web/server callers.
 */
export const MANAGE_MEMORY_ACTIONS = ["query", "remember", "delete"] as const;
export type ManageMemoryAction = (typeof MANAGE_MEMORY_ACTIONS)[number];

export function buildManageMemoryFunctionSchema(opts?: {
  actions?: readonly ManageMemoryAction[];
}) {
  const actions: ManageMemoryAction[] =
    opts?.actions && opts.actions.length > 0
      ? Array.from(new Set(opts.actions))
      : [...MANAGE_MEMORY_ACTIONS];
  const hasQuery = actions.includes("query");
  const hasRemember = actions.includes("remember");
  const hasDelete = actions.includes("delete");

  const descParts: string[] = [];
  if (hasQuery) {
    descParts.push(
      "action=query: 按需查长期记忆（预载不足或提及既往约定/偏好/未完事项时查，普通事实不查、不换近义词反复查；保留来源/置信度，inferred 标存疑）或 mode=work+status 查工作接续（completed/cancelled 为记录者判断，非验收/授权；historicalSteps 非当前待办）。",
    );
  }
  if (hasRemember) {
    descParts.push(
      "action=remember: 记长期偏好/纠正/Space 共识（「记住/以后都/别再/下次」默认静默写；个人表达/语气偏好用 content+scope=user 省略 mode；真实任务进度才用 mode=work+patch）。同一事实沿用 topicKey 退役旧版，严禁自行删记忆维护版本；禁存易过期快照（配额/冷却/部署状态）；procedural 须 recurrenceEvidence；须标 provenance。",
    );
  }
  if (hasDelete) {
    descParts.push(
      "action=delete: 仅用户明确要求才可物理删除当前用户自有记忆（不可逆、禁全量清空，须 reason + ≥1 过滤项）；先 confirmed:false 预检展示完整清单获确认，再带 deletionToken 传 confirmed:true 执行。",
    );
  }

  const properties: Record<string, unknown> = {
    action: {
      type: "string",
      enum: actions,
      description: `操作类型：${actions.join(" | ")}。`,
    },
  };

  if (hasQuery || hasRemember) {
    properties.storage = {
      type: "string",
      enum: ["local", "server"],
      description: "CLI 工作存储（默认 local，两端不同步）。",
    };
    properties.mode = {
      type: "string",
      enum: ["work"],
      description: "省略=长期记忆；work=工作接续（状态可能过时，非验收/授权）。",
    };
    properties.activityId = {
      type: "string",
      description: "work 精确工作 ID（query 查询 / remember 更新）。",
    };
  }

  if (hasQuery) {
    properties.query = {
      type: "string",
      description: "query：长期记忆关键词/问题，或 work 字面子串（忽略大小写，不判状态）。",
    };
    properties.status = {
      type: "string",
      enum: ["active", "paused", "completed", "cancelled", "all"],
      description: "query(work)：无 activityId 默认 active；有 ID 省略不过滤；paused 单独查。",
    };
    properties.discovery = {
      type: "string",
      enum: ["dialog", "scope"],
      description: "query：当前对话 / 同用户同空间。",
    };
    properties.source = {
      type: "string",
      enum: ["archive"],
      description: "query：archive 只读当前用户旧史（非当前结论，不支持 Space）。",
    };
    properties.limit = {
      type: "integer",
      minimum: 1,
      maximum: 100,
      description: "query(仅 source=archive 或 mode=work，普通长期记忆禁传)：每页默认 20，archive 最多 100。",
    };
    properties.cursor = {
      type: "string",
      description: "query(archive)：首查省略，续查原样传上页非空 cursor，query 不变。",
    };
  }

  if (hasRemember) {
    properties.content = {
      type: "string",
      description: "remember：一句能长期读懂的话。",
    };
    properties.scope = {
      type: "string",
      enum: ["auto", "user", "space"],
      description: "remember：user=个人身份/偏好；space=协作共识；auto=助手相关偏好。",
    };
    properties.kind = {
      type: "string",
      enum: ["episodic", "semantic", "procedural"],
      description: "remember：默认 episodic；procedural 限重复≥2次稳定流程。",
    };
    properties.provenance = {
      type: "string",
      enum: ["verified", "stated", "inferred"],
      description: "remember：verified=实测；stated=用户陈述；inferred=推断。",
    };
    properties.recurrenceEvidence = {
      type: "string",
      description: "remember(procedural)：上次时间/场景/对话。",
    };
    properties.topicKey = {
      type: "string",
      description: "remember：稳定键（小写字母/数字/._:-，≤128），同事实覆盖旧版。",
    };
    properties.itemKey = {
      type: "string",
      description: "remember(work 新建)：稳定项目键。",
    };
    properties.expectedRevision = {
      type: "integer",
      minimum: 1,
      description: "remember(work 更新)：上次读取版本。",
    };
    properties.changeId = {
      type: "string",
      description: "remember(work)：每逻辑请求新 ID，重试复用。",
    };
    properties.patch = {
      type: "object",
      description: "remember(work)：新建须非空 goal（≤4096）；更新目标未变则省略 goal。",
      properties: {
        goal: { type: "string" },
        constraints: { type: "array", items: { type: "string" } },
        openItems: { type: "array", items: { type: "string" } },
        nextStep: { type: "string" },
        status: {
          type: "string",
          enum: ["active", "paused", "completed", "cancelled"],
        },
      },
    };
  }

  if (hasDelete) {
    properties.ids = {
      type: "array",
      items: { type: "string" },
      description: "delete：精确记忆 ID。",
    };
    properties.contentKeyword = {
      type: "string",
      description: "delete：内容子串。",
    };
    properties.kinds = {
      type: "array",
      items: { type: "string", enum: ["episodic", "semantic", "procedural"] },
      description: "delete：类型过滤。",
    };
    properties.tags = {
      type: "array",
      items: { type: "string" },
      description: "delete：标签过滤。",
    };
    properties.confirmed = {
      type: "boolean",
      default: false,
      description: "delete：默认 false 预检；获用户确认后带 deletionToken 传 true。",
    };
    properties.deletionToken = {
      type: "string",
      description: "delete：原样回传预检 token。",
    };
    properties.reason = {
      type: "string",
      description: "delete 必填：用户提出删除的原因。",
    };
  }

  return {
    name: "manageMemory",
    // Responses may make optional properties required when strict is omitted.
    strict: false,
    description: descParts.join("\n"),
    parameters: {
      type: "object",
      properties,
      required: ["action"],
    },
  } as const;
}

export const LEGACY_MEMORY_TOOL_NAMES = [
  "queryMemory",
  "rememberMemory",
  "deleteMemory",
] as const;

/**
 * Resolve which `manageMemory` actions are permitted for a given tool-name list.
 * Fail-closed: if `manageMemory` is absent, only actions whose legacy tool name
 * is explicitly present (and not disabled) are returned.
 */
export function resolveAllowedManageMemoryActions(
  toolNames: readonly string[],
  disabledToolNames?: ReadonlySet<string>,
): ManageMemoryAction[] {
  const disabled = disabledToolNames ?? new Set<string>();
  const hasUnified = toolNames.includes("manageMemory") && !disabled.has("manageMemory");
  const actions: ManageMemoryAction[] = [];
  if ((hasUnified || toolNames.includes("queryMemory")) && !disabled.has("queryMemory")) {
    actions.push("query");
  }
  if ((hasUnified || toolNames.includes("rememberMemory")) && !disabled.has("rememberMemory")) {
    actions.push("remember");
  }
  if ((hasUnified || toolNames.includes("deleteMemory")) && !disabled.has("deleteMemory")) {
    actions.push("delete");
  }
  return actions;
}

/**
 * Consolidate legacy memory tools into a single `manageMemory` tool schema when
 * `manageMemory` itself is requested or >= 2 legacy memory tools are active.
 * Single-tool read-only agents (e.g. `queryMemory` alone) keep their single schema.
 */
export function shouldConsolidateMemoryTools(
  toolNames: readonly string[],
  disabledToolNames?: ReadonlySet<string>,
): boolean {
  const disabled = disabledToolNames ?? new Set<string>();
  if (toolNames.includes("manageMemory") && !disabled.has("manageMemory")) return true;
  const legacyCount = LEGACY_MEMORY_TOOL_NAMES.filter(
    (name) => toolNames.includes(name) && !disabled.has(name),
  ).length;
  return legacyCount >= 2;
}

export const manageMemoryFunctionSchema = buildManageMemoryFunctionSchema();
