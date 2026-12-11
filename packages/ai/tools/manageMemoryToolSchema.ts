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
      "query: 查长期记忆（保留来源，inferred 标存疑）或 mode=work 查工作接续（状态非验收/授权）。",
    );
  }
  if (hasRemember) {
    descParts.push(
      "remember: 记长期偏好/纠正/Space 共识（个人偏好用 content+scope=user；工作进度用 mode=work+patch）；同事实复用 topicKey 覆盖，禁存易过期快照。",
    );
  }
  if (hasDelete) {
    descParts.push(
      "delete: 仅用户明确要求才删（须 reason+≥1 过滤项）；先 confirmed:false 预检获确认再带 deletionToken+confirmed:true。",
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
      description: "CLI 存储（默认 local，两端不同步）。",
    };
    properties.mode = {
      type: "string",
      enum: ["work"],
      description: "省略=长期记忆；work=工作接续。",
    };
    properties.activityId = {
      type: "string",
      description: "work 精确 ID。",
    };
  }

  if (hasQuery) {
    properties.query = {
      type: "string",
      description: "query：关键词/问题，或 work 字面子串（忽略大小写）。",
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
      description: "query(仅 archive/work，普通记忆禁传)：默认 20，archive≤100。",
    };
    properties.cursor = {
      type: "string",
      description: "query(archive)：续查原样传上页 cursor，query 不变。",
    };
  }

  if (hasRemember) {
    properties.content = {
      type: "string",
      description: "remember：长期可读的一句话。",
    };
    properties.scope = {
      type: "string",
      enum: ["auto", "user", "space"],
      description: "remember：user=个人偏好；space=共识；auto=助手偏好。",
    };
    properties.kind = {
      type: "string",
      enum: ["episodic", "semantic", "procedural"],
      description: "remember：默认 episodic；procedural 限≥2次流程（须 recurrenceEvidence）。",
    };
    properties.provenance = {
      type: "string",
      enum: ["verified", "stated", "inferred"],
      description: "remember 必填来源：verified/stated/inferred。",
    };
    properties.recurrenceEvidence = {
      type: "string",
      description: "remember(procedural)：上次时间/场景/对话。",
    };
    properties.topicKey = {
      type: "string",
      description: "remember：稳定键（[a-z0-9._:-]，≤128）覆盖旧版。",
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
      description: "remember(work)：新建须 goal（≤4096）；未变则省。",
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
      description: "delete：false 预检；确认后带 deletionToken 传 true。",
    };
    properties.deletionToken = {
      type: "string",
      description: "delete：原样回传预检 token。",
    };
    properties.reason = {
      type: "string",
      description: "delete 必填：删除原因。",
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
