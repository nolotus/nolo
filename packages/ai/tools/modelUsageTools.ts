import { agentAutomationTriggerSchema, agentAutomationExecutionTargetSchema, agentAutomationStopPolicySchema } from "./agentAutomationSchemas";

export const queryModelUsageFunctionSchema = {
  name: "queryModelUsage",
  description:
    "查询模型/API 用量与费用，以及 token 使用量的分析视图（cache hit rate、output/input ratio、"
    + "按模型/agent/入口切片、pricing what-if 模拟、break-even cache hit 计算）。"
    + "普通用户只能查自己的用量；系统管理员可以查指定用户或全站。"
    + "费用默认返回 credits，也可附带 USD 换算。"
    + "数据来源是 TokenRecord 的只读投影，不影响计费。",
  parameters: {
    type: "object",
    properties: {
      analysisType: {
        type: "string",
        enum: ["billing", "workload", "cacheBreakdown", "pricingReplay", "breakEven", "prefixChurn", "dialogCacheHealth"],
        description:
          "分析类型。billing=用量费用统计（默认，向后兼容）；workload=cache hit/output-input ratio 指纹；"
          + "cacheBreakdown=按模型/agent/入口的 cache hit 分组；"
          + "pricingReplay=输入定价方案 × 历史 workload = counterfactual 成本对比；"
          + "breakEven=两个定价方案的 break-even cache hit rate；"
          + "prefixChurn=stable prefix 变更诊断；"
          + "dialogCacheHealth=按对话分组的 cache hit 健康探针（cache_read 钉死/input 持续涨的对话，hitRatio 升序最差在前）。",
        default: "billing",
      },
      scope: {
        type: "string",
        enum: ["user", "all", "space"],
        description:
          "查询范围。user 为个人，all 为全站管理员查询，space 预留给空间范围。",
        default: "user",
      },
      userId: {
        type: "string",
        description: "管理员查询指定用户时使用；普通用户不允许指定他人。",
      },
      spaceId: {
        type: "string",
        description: "空间范围查询预留字段，当前版本会返回未实现。",
      },
      provider: {
        type: "string",
        description: "可选 provider 过滤，例如 google、openai、anthropic。",
      },
      model: {
        type: "string",
        description: "可选模型过滤，例如 gemini-3.8-flash。",
      },
      serviceTier: {
        type: "string",
        description: "可选计费档位过滤，例如 standard、flex。",
      },
      startDate: {
        type: "string",
        description: "开始日期，YYYY-MM-DD。默认今天。",
      },
      endDate: {
        type: "string",
        description: "结束日期，YYYY-MM-DD。默认等于 startDate。",
      },
      dialogId: {
        type: "string",
        description: "可选：按对话 id 过滤 prefixChurn / dialogCacheHealth 诊断",
      },
      minCalls: {
        type: "number",
        description:
          "可选：dialogCacheHealth 的最小调用次数阈值，低于该值的对话会被过滤（避免首轮 0% 噪音）。默认 3。",
      },
      currency: {
        type: "string",
        description: "展示货币/单位标签。默认 CREDITS；可填 USD、CNY 等。",
        default: "CREDITS",
      },
      creditsPerUsd: {
        type: "number",
        description: "credits 与 USD 的换算比例，默认 8 credits = 1 USD。",
        default: 8,
      },
      thresholdCredits: {
        type: "number",
        description:
          "可选阈值，单位 credits；返回 threshold.exceeded 与 0-100 的 threshold.usedPercent。",
      },
      thresholdUsd: {
        type: "number",
        description:
          "可选阈值，单位 USD；会按 creditsPerUsd 换算，并返回 0-100 的 threshold.usedPercent。",
      },
      groupBy: {
        type: "string",
        enum: ["model", "agent", "entry_path", "day"],
        description: "cacheBreakdown 的分组维度。默认 model。",
      },
      pricingScenarios: {
        type: "array",
        description: "pricingReplay 用的定价方案列表。每个方案含 name 和三个单价。",
        items: {
          type: "object",
          properties: {
            name: { type: "string", description: "方案名称，例如 A、B、C 或 provider 名" },
            inputPerMillion: { type: "number", description: "miss input tokens 每百万单价（USD）" },
            cachedInputPerMillion: { type: "number", description: "cache hit tokens 每百万单价（USD）" },
            outputPerMillion: { type: "number", description: "output tokens 每百万单价（USD）" },
          },
          required: ["name", "inputPerMillion", "cachedInputPerMillion", "outputPerMillion"],
        },
      },
      pricingA: {
        type: "object",
        description: "breakEven 分析的方案 A。",
        properties: {
          inputPerMillion: { type: "number" },
          cachedInputPerMillion: { type: "number" },
          outputPerMillion: { type: "number" },
        },
      },
      pricingB: {
        type: "object",
        description: "breakEven 分析的方案 B。",
        properties: {
          inputPerMillion: { type: "number" },
          cachedInputPerMillion: { type: "number" },
          outputPerMillion: { type: "number" },
        },
      },
    },
  },
};

export const queryUserGrowthReportFunctionSchema = {
  name: "queryUserGrowthReport",
  description:
    "查询当前用户有权访问的增长统计报表。返回总用户、今日活跃/新增、7天/30天窗口、激活漏斗和每日趋势。",
  parameters: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
};

export const createAgentAutomationFunctionSchema = {
  name: "createAgentAutomation",
  description:
    "创建长期 agent automation。支持 cron 定时、once 单次定时，以及新邮件事件触发（可设 acceptAll 接收全部邮件，或按发件人/主题过滤；*Any 数组字段内部 OR、字段之间 AND）。email 触发只在代码过滤命中后启动后台 Agent run。",
  parameters: {
    type: "object",
    properties: {
      requiredToolNames: { type: "array", items: { type: "string" }, maxItems: 32,
        description: "可选：Server 定时或手动运行所需工具；仅声明依赖，不授予权限。" },
      title: {
        type: "string",
        description: "automation 标题。",
      },
      instruction: {
        type: "string",
        description:
          "automation 每次执行时交给 agent 的完整任务描述，应包含处理目标和必要的通知方式。",
      },
      trigger: agentAutomationTriggerSchema,
      executionTarget: agentAutomationExecutionTargetSchema,
      stopPolicy: agentAutomationStopPolicySchema,
      ownerAgentKey: {
        type: "string",
        description: "执行该 automation 的 agentKey。默认使用当前 agent。",
      },
      spaceId: {
        type: "string",
        description: "可选空间 ID；automation 运行对话会归属到该空间。",
      },
      subjectRefs: {
        type: "array",
        description: "可选业务关联引用，会追加到每次运行的 subjectRefs。",
        items: {
          type: "object",
          properties: {
            kind: { type: "string" },
            id: { type: "string" },
            role: { type: "string" },
          },
          required: ["kind", "id"],
          additionalProperties: true,
        },
      },
      runOnceNow: {
        type: "boolean",
        description:
          "cron 创建后可立即试运行；once 和 email trigger 不支持（email 创建时没有触发邮件上下文）。",
        default: false,
      },
    },
    required: ["instruction", "trigger"],
  },
};

export const updateAgentAutomationFunctionSchema = {
  name: "updateAgentAutomation",
  description:
    "部分更新一个 agent automation。只允许 owner user（automation 创建者）且 owner agent（automation 的 ownerAgentKey）调用。" +
    "可更新字段：title、instruction、status（active/paused）、trigger、executionTarget、stopPolicy、spaceId、subjectRefs。" +
    "不可更新：id、dbKey、ownerAgentKey、createdBy、createdAt、runStatus、runCount。",
  parameters: {
    type: "object",
    properties: {
      requiredToolNames: { type: "array", items: { type: "string" }, maxItems: 32,
        description: "可选：Server 定时或手动运行所需工具；仅声明依赖，不授予权限。" },
      automationKey: {
        type: "string",
        description: "automation 的 dbKey（agent-automation-{userId}-{id}）。",
      },
      title: { type: "string", description: "新标题。" },
      instruction: { type: "string", description: "新 instruction。" },
      status: {
        type: "string",
        enum: ["active", "paused"],
        description: "automation 状态。paused 时 dispatcher 不再触发 run。",
      },
      trigger: agentAutomationTriggerSchema,
      executionTarget: {
        oneOf: [...agentAutomationExecutionTargetSchema.oneOf, { type: "null" }],
        description: "New execution target, or null to restore the default.",
      },
      stopPolicy: {
        oneOf: [agentAutomationStopPolicySchema, { type: "null" }],
        description: "New stop policy, or null to clear it.",
      },
      spaceId: { type: "string", description: "新的 spaceId；传空字符串清除。" },
      subjectRefs: {
        type: "array",
        description: "新的 subjectRefs；传空数组清除。",
        items: {
          type: "object",
          properties: {
            kind: { type: "string" },
            id: { type: "string" },
            role: { type: "string" },
          },
          required: ["kind", "id"],
          additionalProperties: true,
        },
      },
    },
    required: ["automationKey"],
  },
};

export const deleteAgentAutomationFunctionSchema = {
  name: "deleteAgentAutomation",
  description:
    "删除一个 agent automation（含 owner index）。只允许 owner user（automation 创建者）且 owner agent 调用。" +
    "重复删除已不存在的 automation 返回 deleted:false, reason:not_found —— 是幂等 no-op。",
  parameters: {
    type: "object",
    properties: {
      automationKey: {
        type: "string",
        description: "automation 的 dbKey（agent-automation-{userId}-{id}）。",
      },
    },
    required: ["automationKey"],
  },
};

export const notifyUserFunctionSchema = {
  name: "notifyUser",
  description:
    "发送一条站内通知给当前用户。第一版只支持站内通知，后续可扩展邮件、桌面端、网页和移动端通知。",
  parameters: {
    type: "object",
    properties: {
      title: {
        type: "string",
        description: "通知标题。",
      },
      message: {
        type: "string",
        description: "通知正文。",
      },
      severity: {
        type: "string",
        enum: ["info", "warning", "critical"],
        description: "通知级别。",
        default: "info",
      },
      href: {
        type: "string",
        description: "可选跳转链接。",
      },
      targetUserId: {
        type: "string",
        description:
          "可选目标用户 ID。默认通知当前用户；只有受信任的系统 agent 或管理员可以通知其他用户。",
      },
    },
    required: ["title", "message"],
  },
};

const serverOnlyResult = (toolName: string) => ({
  rawData: {
    error: `${toolName} must run on the server-side agent runtime.`,
  },
  displayData: `${toolName} 需要在服务端 agent runtime 中执行。`,
});

export const queryModelUsageFunc = async () => serverOnlyResult("queryModelUsage");
export const queryUserGrowthReportFunc = async () => serverOnlyResult("queryUserGrowthReport");
export const createAgentAutomationFunc = async () => serverOnlyResult("createAgentAutomation");
export const updateAgentAutomationFunc = async () => serverOnlyResult("updateAgentAutomation");
export const deleteAgentAutomationFunc = async () => serverOnlyResult("deleteAgentAutomation");
export const notifyUserFunc = async () => serverOnlyResult("notifyUser");

export const submitFeedbackFunctionSchema = {
  name: "submitFeedback",
  description:
    "将用户提交的产品反馈、问题报告或功能建议写入 Nolo 官方用户反馈表；当优先级为「紧急」时，服务端会自动同步写入任务看板并通知产品管理员。当前提交者 userId 由服务端从登录态自动补写。",
  parameters: {
    type: "object",
    properties: {
      content: {
        type: "string",
        description: "用户反馈内容的简洁整理版，保留具体对象和症状（必填）。",
      },
      feedbackType: {
        type: "string",
        enum: ["功能需求", "问题反馈", "体验建议", "其他"],
        description: "反馈类型，默认「问题反馈」。",
      },
      priority: {
        type: "string",
        enum: ["紧急", "高", "中", "低"],
        description: "优先级，默认「中」。仅在数据丢失/无法登录/阻断核心流程时填「紧急」。",
      },
      contact: { type: "string", description: "用户主动提供的联系方式，可留空。" },
      environment: { type: "string", description: "端、页面、版本、服务器、浏览器或系统信息，可留空。" },
      reproductionSteps: { type: "string", description: "复现步骤，可留空。" },
      expectedResult: { type: "string", description: "期望行为，可留空。" },
      actualResult: { type: "string", description: "实际异常表现，可留空。" },
      userImpact: { type: "string", description: "对用户流程的影响，可留空。" },
      acceptance: { type: "string", description: "紧急反馈的可验证修复标准（仅 priority=紧急 时可选）。" },
    },
    required: ["content"],
  },
};

export const submitFeedbackFunc = async () => serverOnlyResult("submitFeedback");

