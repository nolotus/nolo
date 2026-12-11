import { getCurrentSpaceId } from "create/space/spaceCurrentStore";
import { requireKnowledgeCaptureConfirmation, checkKnowledgeCaptureTarget } from "ai/tools/knowledgeCaptureConfirmation";
// 文件: ai/tools/table/createTableTool.ts

import { isRecord } from "core/isRecord";
import { asOptionalTrimmedString } from "core/optionalString";
import { asTrimmedNonEmptyStringArray } from "core/stringArray";
import { createTable } from "render/table/tableStore";
import { SEPARATOR } from "database/keys";

type ColumnType =
    | "text"
    | "number"
    | "boolean"
    | "date"
    | "datetime"
    | "select"
    | "multi_select";

interface ToolTableColumnInput {
    name: string;
    label?: string;
    type?: ColumnType;
    description?: string;
    required?: boolean;
    options?: string[];
}

type PublicIntakeConfigInput = {
    enabled: boolean;
    slug?: string;
    appIds?: string[];
    allowedFields: string[];
    requiredFields?: string[];
    honeypotField?: string;
};

type CreateTableToolArgs = {
  __confirmedKnowledgeCapture?: unknown;
    spaceId?: string;
    title?: string;
    purpose?: string;
    description?: string;
    tags?: string[];
    publicIntake?: PublicIntakeConfigInput;
    categoryId?: string;
    columns: ToolTableColumnInput[];
    withDefaultRows?: boolean;
};

type CreateTableResult = {
    rawData: any;
    displayData: string;
};

/**
 * 解析 meta dbKey，得到 tenantId / tableId
 * 约定：meta-{tenantId}-{tableId}
 */
const parseMetaKey = (dbKey: string): { tenantId: string; tableId: string } => {
    const parts = dbKey.split(SEPARATOR);
    if (parts[0] !== "meta" || parts.length < 3) {
        return { tenantId: "", tableId: "" };
    }
    const tenantId = parts[1];
    const tableId = parts.slice(2).join(SEPARATOR);
    return { tenantId, tableId };
};

const toPreviewJson = (value: unknown, maxLength = 400): string => {
    try {
        const json = JSON.stringify(value, null, 2);
        if (json.length <= maxLength) return json;
        return `${json.slice(0, maxLength)}\n…(已截断)…`;
    } catch {
        return "[无法序列化为 JSON]";
    }
};

/**
 * [Schema] createTable：为当前用户创建一张新表
 */
export const createTableFunctionSchema = {
    name: "createTable",
    description:
        "在当前用户下创建结构化数据表（title、description、columns）。字段名用简洁英文/拼音标识符，勿含空格或特殊符号。",
    parameters: {
        type: "object",
        properties: {
            spaceId: {
                type: "string",
                description: "目标 Space ID（省略用当前 Space）。",
            },
            title: {
                type: "string",
                description: "表显示名（可中文）。",
            },
            purpose: {
                type: "string",
                description: "机器可读用途键（如 agent_eval_workbench，非自然语言），用于按用途检索。",
            },
            description: {
                type: "string",
                description: "表用途与单行语义说明。",
            },
            tags: {
                type: "array",
                items: { type: "string" },
                description: "关键词标签（供 AI 选表）。",
            },
            publicIntake: {
                type: "object",
                description:
                    "公开匿名表单提交（仅 append-only；访客仅可写 allowedFields，不可读/改/删）。",
                properties: {
                    enabled: {
                        type: "boolean",
                        description: "是否开启。",
                    },
                    slug: {
                        type: "string",
                        description: "短标识（提交传 table=slug）。",
                    },
                    appIds: {
                        type: "array",
                        items: { type: "string" },
                        description: "允许提交的 appId 白名单。",
                    },
                    allowedFields: {
                        type: "array",
                        items: { type: "string" },
                        description: "访客可写字段名白名单。",
                    },
                    requiredFields: {
                        type: "array",
                        items: { type: "string" },
                        description: "公开提交必填字段名。",
                    },
                    honeypotField: {
                        type: "string",
                        description: "反垃圾蜜罐字段名（被填则忽略提交）。",
                    },
                },
                required: ["enabled", "allowedFields"],
            },
            categoryId: {
                type: "string",
                description: "Space 内分类 ID。",
            },
            columns: {
                type: "array",
                description: "字段列表（至少 1 个，按数组顺序保存）。",
                minItems: 1,
                items: {
                    type: "object",
                    properties: {
                        name: {
                            type: "string",
                            description: "字段 machine 名（单个标识符、无空格）。",
                        },
                        label: {
                            type: "string",
                            description: "显示名（可中文，默认回退 name）。",
                        },
                        type: {
                            type: "string",
                            enum: [
                                "text",
                                "number",
                                "boolean",
                                "date",
                                "datetime",
                                "select",
                                "multi_select",
                            ],
                            description: "字段类型（默认 text）。",
                        },
                        description: {
                            type: "string",
                            description: "字段含义说明。",
                        },
                        required: {
                            type: "boolean",
                            description: "是否必填。",
                        },
                        options: {
                            type: "array",
                            items: { type: "string" },
                            description: "select/multi_select 允许取值列表。",
                        },
                    },
                    required: ["name"],
                },
            },
            withDefaultRows: {
                type: "boolean",
                description: "是否建 2 行示例数据（默认 false）。",
            },
        },
        required: ["columns"],
    },
};

/**
 * [Executor] 创建一张新表（调用 tableStore.createTable）
 */
export async function createTableFunc(
    args: CreateTableToolArgs,
    thunkApi: any
): Promise<CreateTableResult> {
    const spaceId = args.spaceId === "" ? "" : asOptionalTrimmedString(args?.spaceId) ?? getCurrentSpaceId() ?? "";
    const title = asOptionalTrimmedString(args?.title);
    const purpose = asOptionalTrimmedString(args?.purpose);
    const description = asOptionalTrimmedString(args?.description);
    const tags =
        Array.isArray(args?.tags) && args.tags.length
            ? asTrimmedNonEmptyStringArray(args.tags)
            : undefined;
    const publicIntake = isRecord(args?.publicIntake)
        ? args.publicIntake
        : undefined;
    const categoryId = asOptionalTrimmedString(args?.categoryId);
    const withDefaultRows =
        typeof args?.withDefaultRows === "boolean" ? args.withDefaultRows : false;

    const columnsInput = Array.isArray(args?.columns) ? args.columns : [];

    if (columnsInput.length === 0) {
        throw new Error(
            "createTable.columns 至少需要包含一个字段，请根据用户需求设计字段。"
        );
    }

    // 1. 清洗字段：去空白、去重
    const seen = new Set<string>();
    const sanitizedColumns: ToolTableColumnInput[] = [];

    for (const col of columnsInput) {
        if (!col || typeof col.name !== "string") continue;
        const name = col.name.trim();
        if (!name) continue;
        if (seen.has(name)) continue;
        seen.add(name);

        const sanitized: ToolTableColumnInput = { name };

        const label = asOptionalTrimmedString(col.label);
        if (label) {
            sanitized.label = label;
        }
        if (typeof col.type === "string") {
            sanitized.type = col.type as ColumnType;
        }
        const description = asOptionalTrimmedString(col.description);
        if (description) {
            sanitized.description = description;
        }
        if (typeof col.required === "boolean") {
            sanitized.required = col.required;
        }
        if (Array.isArray(col.options)) {
            const opts = asTrimmedNonEmptyStringArray(col.options);
            if (opts.length) sanitized.options = opts;
        }

        sanitizedColumns.push(sanitized);
    }

    if (sanitizedColumns.length === 0) {
        throw new Error(
            "createTable.columns 中没有任何有效的字段名，请为至少一个字段提供非空的 name。"
        );
    }

    // 2. 构造 CreateTableArgs（与 render/table/createTableAction.ts 对齐）
    const createArgs: any = {
        spaceId,
        title,
        purpose,
        description,
        tags,
        publicIntake,
        categoryId,
        columns: sanitizedColumns,
        withDefaultRows,
    };

    requireKnowledgeCaptureConfirmation(args, "createTable", createArgs);

  await checkKnowledgeCaptureTarget(spaceId, thunkApi);

    try {
        const actionResult = await thunkApi.dispatch(createTable(createArgs));

        if (!createTable.fulfilled.match(actionResult)) {
            const msg =
                (actionResult.payload as string) ||
                actionResult.error?.message ||
                "创建表失败";
            throw new Error(msg);
        }

        // createTableAction 返回的是 dbKey（string）
        const dbKey = actionResult.payload as string;

        // 解析出 tenantId / tableId
        const { tenantId, tableId } = parseMetaKey(dbKey);

        const finalTitle = title || "新建表格";
        const colNamesForDisplay = sanitizedColumns.map((c) => c.name).join(", ");

        // 给聊天前端的结构化数据，供 Tool 卡片渲染
        const tableMetaForUi = {
            dbKey, // meta-{tenantId}-{tableId}
            tenantId,
            tableId,
            displayName: finalTitle,
            description,
            tags,
            publicIntake,
            columns: sanitizedColumns, // [{ name, label?, type?, description?, required?, options? }]
        };

        return {
            rawData: tableMetaForUi,
            displayData:
                `已创建新表「${finalTitle}」（tableId: ${tableId}）。\n` +
                `字段列表：${colNamesForDisplay}\n\n` +
                `接下来调用 addTableRow 时，请传入完整结构：\n` +
                `{\n` +
                `  "tenantId": "${tenantId}",\n` +
                `  "tableId": "${tableId}",\n` +
                `  "values": {\n` +
                `    "列名": "字段值"\n` +
                `  }\n` +
                `}\n\n` +
                `服务器返回 dbKey：\n${toPreviewJson(dbKey)}`,
        };
    } catch (error: any) {
        throw new Error(
            `createTable 调用失败：${error?.message ?? "未知错误"}`
        );
    }
}
