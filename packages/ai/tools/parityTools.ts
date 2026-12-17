import * as v from "valibot";
import { parseAuthTokenUserId } from "core/authToken";
import { buildParityToolSteps, type ParityToolName } from "core/parityToolRequests";
import { RESOURCE_KINDS } from "shared/contracts/resourceRef";
import { callToolApi, getToolRequestContext } from "./toolApiClient";
import { formatValibotIssues, valibotToolSchema } from "./valibotTool";

const str = (desc?: string) => (desc ? v.pipe(v.string(), v.description(desc)) : v.string());

type ParityToolSpec = {
  name: ParityToolName;
  category: string;
  description: string;
  schema: v.BaseSchema<unknown, unknown, v.BaseIssue<unknown>>;
  format: (args: Record<string, any>, data: any) => { rawData: any; displayData: string };
};

const SPECS: readonly ParityToolSpec[] = [
  // ─── App lifecycle (11) ───
  {
    name: "appCreate",
    category: "应用部署",
    description: "初始化私有托管 Git 应用（不立即部署），支持 empty / nolo-react / worker-html 模板、初始文件或外链 Git 导入。",
    schema: v.object({
      name: str("应用名称"),
      spaceId: v.optional(str("可选，归属 Space ID")),
      templateId: v.optional(v.picklist(["empty", "worker-html", "nolo-react"])),
      initialFiles: v.optional(v.array(v.object({ path: v.string(), content: v.string() }))),
      externalGitUrl: v.optional(str("可选，公开 HTTPS Git 仓库地址")),
      externalGitRef: v.optional(str("可选，Git 分支或标签")),
      externalGitPinnedCommit: v.optional(str("可选，固定 commit SHA")),
      idempotencyKey: v.optional(v.string()),
    }),
    format: (a, d) => ({ rawData: d, displayData: `✅ 已创建应用 **${String(a.name)}** (appId: \`${d.appId}\`, commit: \`${d.commit ?? "-"}\`)` }),
  },
  {
    name: "appFileDelete",
    category: "应用部署",
    description: "从托管 Git 应用中原子删除一个或多个源码文件并提交新 commit。",
    schema: v.object({
      appId: str("应用 ID"),
      paths: v.pipe(v.array(v.string()), v.minLength(1)),
      expectedCommit: v.optional(v.string()),
      message: v.optional(v.string()),
      idempotencyKey: v.optional(v.string()),
    }),
    format: (a, d) => ({ rawData: d, displayData: `🗑 已删除 ${(a.paths ?? []).length} 个文件，新提交 \`${d.commit ?? "-"}\`` }),
  },
  {
    name: "appDeployStatus",
    category: "应用部署",
    description: "查询应用部署状态、阶段、增量构建日志与访问 URL。",
    schema: v.object({
      appId: v.optional(v.string()),
      deploymentId: str("部署任务 ID（jobId / deploymentId）"),
      logCursor: v.optional(v.string()),
      logLimit: v.optional(v.number()),
    }),
    format: (a, d) => {
      const dep = d.deployment ?? d.result ?? d;
      const url = dep.customUrl ?? dep.url;
      return { rawData: d, displayData: `📦 部署 \`${a.deploymentId}\` 状态：**${d.status ?? dep.state ?? "unknown"}**${url ? `\n🔗 ${url}` : ""}` };
    },
  },
  {
    name: "appDeployList",
    category: "应用部署",
    description: "列出应用的历史部署记录（含线上当前版本、预览版本 URL 与健康体检回执）。",
    schema: v.object({
      appId: str("应用 ID"),
      limit: v.optional(v.number()),
    }),
    format: (a, d) => {
      const items = Array.isArray(d.deployments) ? d.deployments : [];
      return {
        rawData: d,
        displayData: items.length
          ? `📋 应用 \`${a.appId}\` 最近 ${items.length} 次部署（线上：\`${d.activeDeploymentId ?? "-"}\`）：\n${items.map((item: any) => `- \`${item.deploymentId}\` [${item.target ?? "production"}] ${item.state}${item.isActive ? " (live)" : ""}`).join("\n")}`
          : `📭 应用 \`${a.appId}\` 暂无部署记录。`,
      };
    },
  },
  {
    name: "appDeployPromote",
    category: "应用部署",
    description: "0ms 零重构建将指定的历史部署或预览版本切换为应用线上生产版本（可用于发布预览版或秒级回滚）。",
    schema: v.object({
      appId: str("应用 ID"),
      deploymentId: str("要提升/回滚到的目标部署 ID"),
    }),
    format: (a, d) => {
      const liveUrl = d.active?.url ?? d.url;
      return {
        rawData: d,
        displayData: `🚀 已将应用 \`${a.appId}\` 线上版本切换至 \`${a.deploymentId}\`${liveUrl ? `\n🔗 ${liveUrl}` : ""}`,
      };
    },
  },
  {
    name: "appMetadataUpdate",
    category: "应用部署",
    description: "更新应用名称和/或归属 Space（传 spaceId: null 可移出 Space）。",
    schema: v.object({
      appId: str("应用 ID"),
      name: v.optional(v.string()),
      spaceId: v.optional(v.nullable(v.string())),
    }),
    format: (a, d) => ({ rawData: d, displayData: `✅ 已更新应用 \`${a.appId}\` 元数据${a.name ? `（名称：${a.name}）` : ""}` }),
  },
  {
    name: "appVisibilityConfigure",
    category: "应用部署",
    description: "查看或更新应用可见性（含源码公开 sourceAccess）与发布预检报告。省略修改项即只读体检；传入任意项则更新并返回最新体检报告。",
    schema: v.object({
      appId: str("应用 ID"),
      access: v.optional(v.picklist(["device", "private", "space", "link", "public"])),
      listedIn: v.optional(v.picklist(["none", "space", "explore"])),
      status: v.optional(v.picklist(["draft", "running", "broken", "archived"])),
      sourceAccess: v.optional(v.picklist(["private", "public"])),
    }),
    format: (a, d) => {
      const mut = a.access !== undefined || a.listedIn !== undefined || a.status !== undefined || a.sourceAccess !== undefined;
      const vis = d.visibility;
      const ready = typeof d.ready === "boolean" ? `，publishReady=${d.ready}` : "";
      const src = vis?.sourceAccess ? `, sourceAccess=${vis.sourceAccess}` : "";
      return { rawData: d, displayData: `🔐 应用 \`${a.appId}\` ${mut ? "可见性已更新" : "发布预检完成"}${vis ? `（access=${vis.access}, listedIn=${vis.listedIn}${src}${ready}）` : ""}` };
    },
  },
  {
    name: "appShareLinks",
    category: "应用部署",
    description: "管理私有/空间应用的可撤销分享链接（支持列表查询、创建并设可选口令/有效期、立即作废）。",
    schema: v.object({
      appId: str("应用 ID"),
      action: v.picklist(["list", "create", "revoke"]),
      label: v.optional(v.string()),
      passcode: v.optional(v.string()),
      expiresInHours: v.optional(v.number()),
      passId: v.optional(v.string()),
    }),
    format: (a, d) => {
      if (a.action === "create") {
        return { rawData: d, displayData: `🔗 已生成应用 \`${a.appId}\` 分享链接：${d.shareUrl ?? ""}` };
      }
      if (a.action === "revoke") {
        return { rawData: d, displayData: `🗑️ 已作废应用 \`${a.appId}\` 分享链接 \`${a.passId ?? ""}\`` };
      }
      const count = Array.isArray(d.shareLinks) ? d.shareLinks.length : 0;
      return { rawData: d, displayData: `🔗 应用 \`${a.appId}\` 共有 ${count} 条分享链接` };
    },
  },
  {
    name: "appBindingsList",
    category: "应用部署",
    description: "查看应用的 nolo.app.json 资源声明、当前绑定状态与生效权限。",
    schema: v.object({ appId: str("应用 ID"), revisionScope: v.optional(v.picklist(["active", "head"])) }),
    format: (a, d) => ({
      rawData: d,
      displayData: `🔗 应用 \`${a.appId}\` 共有 ${Array.isArray(d.bindings) ? d.bindings.length : 0} 个资源绑定项（manifest=${d.manifestStatus ?? "unknown"}）`,
    }),
  },
  {
    name: "appResourceBind",
    category: "应用部署",
    description: "将真实 Nolo 资源（table/page/attachment/agent 等）授权并绑定到 nolo.app.json 声明的固定 alias。",
    schema: v.object({
      appId: str("应用 ID"),
      alias: str("nolo.app.json 声明的固定 alias"),
      targetKind: v.picklist(RESOURCE_KINDS),
      targetId: str("目标资源 ID"),
      targetTableId: v.optional(v.string()),
      targetSpaceId: v.optional(v.string()),
      targetAuthorityServer: v.optional(v.string()),
      grantedOperations: v.optional(v.array(v.string())),
      revisionScope: v.optional(v.picklist(["active", "head"])),
      allowAppUsersRead: v.optional(v.boolean()),
    }),
    format: (a, d) => ({ rawData: d, displayData: `✅ 已将 ${a.targetKind}:\`${a.targetId}\` 绑定到应用 \`${a.appId}\` 的别名 \`${a.alias}\`` }),
  },
  {
    name: "appResourceUnbind",
    category: "应用部署",
    description: "解除应用对某个 alias 的资源绑定（不删除目标资源本身）。",
    schema: v.object({ appId: str("应用 ID"), alias: str("资源别名") }),
    format: (a, d) => ({ rawData: d, displayData: `🔓 已解除应用 \`${a.appId}\` 的资源绑定 \`${a.alias}\`` }),
  },
  {
    name: "appMigrate",
    category: "应用部署",
    description: "预览或执行旧版应用到托管 Git 仓库的就地迁移。",
    schema: v.object({
      appId: str("应用 ID"),
      mode: v.picklist(["preview", "execute"]),
      expectedSourceRevision: v.optional(v.string()),
      idempotencyKey: v.optional(v.string()),
      activateCandidate: v.optional(v.boolean()),
    }),
    format: (a, d) => ({ rawData: d, displayData: `🔄 应用 \`${a.appId}\` 迁移（${a.mode}）已完成。` }),
  },

  // ─── Automation lifecycle (5) ───
  {
    name: "listAgentAutomations",
    category: "自动化",
    description: "列出当前用户的云端自动化（支持 status / triggerKind / agentKey / executionTarget / enabled 筛选与分页）。",
    schema: v.object({
      status: v.optional(v.picklist(["active", "paused", "cancelled", "completed"])),
      triggerKind: v.optional(v.picklist(["cron", "once", "email"])),
      agentKey: v.optional(v.string()),
      executionTarget: v.optional(v.picklist(["server", "machine", "local"])),
      enabled: v.optional(v.boolean()),
      limit: v.optional(v.number()),
      offset: v.optional(v.number()),
    }),
    format: (_, d) => {
      const items = Array.isArray(d.automations) ? d.automations : [];
      return {
        rawData: d,
        displayData: items.length
          ? `⏰ 找到 ${items.length} 个自动化：\n${items.map((a: any) => `- **${a.name ?? a.title ?? a.automationId}** (\`${a.automationId}\`, ${a.status ?? (a.enabled ? "active" : "paused")})`).join("\n")}`
          : "📭 当前没有匹配的自动化。",
      };
    },
  },
  {
    name: "getAgentAutomation",
    category: "自动化",
    description: "读取单个自动化的完整配置、触发器与 revision。",
    schema: v.object({ automationId: v.string() }),
    format: (a, d) => ({ rawData: d, displayData: `⏰ 自动化 \`${a.automationId}\`（${d.automation?.name ?? "-"}，revision: \`${d.revision ?? "-"}\`）` }),
  },
  {
    name: "preflightAgentAutomation",
    category: "自动化",
    description: "对指定自动化执行静态能力预检（不触发实际运行）。",
    schema: v.object({ automationId: v.string() }),
    format: (a, d) => ({ rawData: d, displayData: `🩺 自动化 \`${a.automationId}\` 预检完成（ready=${String(d.ready ?? d.ok ?? "unknown")}）。` }),
  },
  {
    name: "runAgentAutomationNow",
    category: "自动化",
    description: "手动立即触发一次 cron/once 自动化（传 allowPaused=true 可试跑已暂停任务而不激活）。",
    schema: v.object({ automationId: v.string(), idempotencyKey: v.optional(v.string()), allowPaused: v.optional(v.boolean()) }),
    format: (a, d) => ({ rawData: d, displayData: `▶️ 已触发自动化 \`${a.automationId}\`（runId: \`${d.runId ?? "-"}\`）` }),
  },
  {
    name: "listAgentAutomationRuns",
    category: "自动化",
    description: "分页读取指定自动化的历史运行记录与对话证据。",
    schema: v.object({ automationId: v.string(), limit: v.optional(v.number()), offset: v.optional(v.number()) }),
    format: (a, d) => ({ rawData: d, displayData: `📜 自动化 \`${a.automationId}\` 返回 ${Array.isArray(d.runs) ? d.runs.length : 0} 条运行记录。` }),
  },

  // ─── Table parity (3) ───
  {
    name: "tableList",
    category: "数据表格",
    description: "列出当前账号拥有的数据表（可选按 spaceId 过滤），返回表 ID、标题与列数。",
    schema: v.object({ spaceId: v.optional(v.string()), limit: v.optional(v.number()) }),
    format: (_, d) => {
      const raw = Array.isArray(d?.data?.data) ? d.data.data : Array.isArray(d?.data) ? d.data : [];
      const rows = raw.filter((r: any) => r && !r.deletedAt);
      return {
        rawData: rows,
        displayData: rows.length
          ? `📊 共找到 ${rows.length} 张数据表：\n${rows.map((t: any) => `- **${t.displayName ?? t.title ?? t.tableId ?? t.dbKey}** (\`${t.tableId ?? t.dbKey}\`, ${Array.isArray(t.columns) ? t.columns.length : 0} 列)`).join("\n")}`
          : "📭 当前没有匹配的数据表。",
      };
    },
  },
  {
    name: "tableGetSchema",
    category: "数据表格",
    description: "读取指定数据表的完整 Schema（列定义、类型、必填项、选项、用途与标签）。",
    schema: v.object({ tableId: v.string() }),
    format: (a, d) => {
      const rawData = d?.rawData ?? d;
      const meta = rawData?.tableMeta ?? rawData;
      const cols = Array.isArray(meta?.columns) ? meta.columns : [];
      return {
        rawData,
        displayData: `📐 表 **${meta?.displayName ?? a.tableId}** (\`${meta?.tableId ?? a.tableId}\`) 共 ${cols.length} 列：${cols.map((c: any) => `${c.name}(${c.type ?? "text"}${c.required ? "*" : ""})`).join(", ")}`,
      };
    },
  },
  {
    name: "tableUpsertRows",
    category: "数据表格",
    description: "按 uniqueBy 键列原子插入或更新 1-100 行记录，避免重复插入。",
    schema: v.object({
      tableId: v.string(),
      uniqueBy: v.pipe(v.array(v.string()), v.minLength(1), v.maxLength(8)),
      rows: v.pipe(v.array(v.record(v.string(), v.unknown())), v.minLength(1), v.maxLength(100)),
      updateExisting: v.optional(v.boolean()),
    }),
    format: (a, d) => ({ rawData: d, displayData: `✅ 已对表 \`${a.tableId}\` 完成 ${(a.rows ?? []).length} 行幂等 Upsert。` }),
  },

  // ─── Memory portability (3) ───
  {
    name: "listMemories",
    category: "记忆管理",
    description: "分页列出当前用户的活跃长期记忆（不含工作上下文与归档）。",
    schema: v.object({ limit: v.optional(v.number()), cursor: v.optional(v.string()) }),
    format: (_, d) => {
      const items = Array.isArray(d.items) ? d.items : [];
      return { rawData: d, displayData: items.length ? `🧠 列出 ${items.length} 条长期记忆${d.nextCursor ? "（还有下一页）" : ""}。` : "📭 当前没有长期记忆。" };
    },
  },
  {
    name: "exportMemories",
    category: "记忆管理",
    description: "以 Portable Memory Exchange v1 JSON 格式导出个人长期记忆。",
    schema: v.object({
      category: v.optional(v.picklist(["fact", "preference", "decision", "goal", "work-context"])),
      topic: v.optional(v.string()),
      status: v.optional(v.picklist(["current", "historical", "all"])),
      since: v.optional(v.string()),
      until: v.optional(v.string()),
      limit: v.optional(v.number()),
      cursor: v.optional(v.string()),
    }),
    format: (_, d) => ({
      rawData: d,
      displayData: `📤 已导出 ${Array.isArray(d.entries) ? d.entries.length : 0} 条记忆（Portable Memory Exchange v1）${d.hasMore ? "，还有更多分页" : ""}。`,
    }),
  },
  {
    name: "importMemories",
    category: "记忆管理",
    description: "预览或导入最多 200 条个人记忆。默认 mode=preview 只读分析重复/冲突；mode=apply 必须传匹配的 previewDigest 并获用户确认。",
    schema: v.object({
      itemsJson: v.string(),
      mode: v.optional(v.picklist(["preview", "apply"])),
      previewDigest: v.optional(v.string()),
      selectedExternalIds: v.optional(v.array(v.string())),
      selectedIndices: v.optional(v.array(v.number())),
    }),
    format: (_, d) => ({
      rawData: d,
      displayData:
        d.mode === "apply"
          ? `📥 记忆导入完成：写入 ${d.saved ?? 0} 条，重复 ${d.duplicates ?? 0} 条，需人工审阅 ${d.skippedReviewRequired ?? 0} 条。`
          : `🔍 记忆导入预览完成（previewDigest: \`${d.previewDigest ?? "-"}\`），请确认后再以 mode='apply' 执行。`,
    }),
  },
];

export async function runParityTool(
  name: ParityToolName,
  args: Record<string, any>,
  thunkApi: any,
): Promise<{ rawData: any; displayData: string }> {
  const spec = SPECS.find((s) => s.name === name);
  if (!spec) throw new Error(`Unknown parity tool: ${name}`);
  const parsed = v.safeParse(spec.schema, args ?? {});
  if (!parsed.success) {
    const formatted = formatValibotIssues(parsed.issues);
    throw new Error(`Invalid arguments for ${name}: ${formatted}`);
  }
  const validArgs = parsed.output as Record<string, any>;
  const { token } = getToolRequestContext(thunkApi);
  const userId = token ? parseAuthTokenUserId(token, { allowSub: true }) : undefined;
  const steps = buildParityToolSteps(name, validArgs, { userId });
  let lastData: any;
  for (const step of steps) {
    lastData = await callToolApi<any>(thunkApi, step.path, step.body ?? {}, {
      withAuth: true,
      method: step.method,
    });
  }
  return spec.format(validArgs, lastData);
}

export const parityToolDefinitions = SPECS.map((spec) => {
  const schema = valibotToolSchema(spec.name, spec.description, spec.schema);
  return {
    id: spec.name,
    schema,
    executor: (args: Record<string, any>, thunkApi: any) => runParityTool(spec.name, args, thunkApi),
    description: { name: spec.name, description: spec.description, category: spec.category },
    behavior: "data" as const,
    uiGroup: "general" as const,
  };
});

export const parityToolSchemasByName = Object.fromEntries(
  parityToolDefinitions.map((d) => [d.id, d.schema]),
) as Record<ParityToolName, (typeof parityToolDefinitions)[number]["schema"]>;
