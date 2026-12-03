// 文件: render/table/types.ts

import { DataType } from "create/types";
import type { ContentIcon } from "render/contentIcon/types";
import type { TableIndexDefinition } from "./tableIndexTypes";

/* --------------------------------------------------------------------------
 * 1. 列类型（TableColumn）
 * ------------------------------------------------------------------------*/

export type TableColumnType =
    | "text"
    | "number"
    | "boolean"
    | "date"
    | "datetime"
    | "select"
    | "multi_select"
    | "json"
    | "resource_ref";

/** Semantic format hint layered over JSON-compatible column types. */
export type TableColumnFormat = "uri" | "url" | "email" | "geojson" | (string & {});

export type TableResourceRefKind =
    | "page"
    | "file"
    | "image"
    | "attachment"
    | "table"
    | "table_row"
    | "app"
    | "agent";

/**
 * Structured reference to another Nolo resource.
 * Expresses a pointer only — never grants read/write authorization on the target.
 */
export interface TableResourceReference {
    kind: TableResourceRefKind;
    id: string;
    revision?: string;
}

export interface TableColumnItemsConstraint {
    type?: "string" | "number" | "boolean" | "object";
    enum?: string[];
}

/**
 * 表字段定义（列）
 *
 * 说明：
 * - id：列自身的稳定 ID，供公式 / 视图 / 触发器 / Agent 配置引用
 * - name：行数据中的 key（machine name）
 * - label：展示名，可中文；不填时 UI 回退为 name
 * - type + required + options：构成字段的“域约束”
 * - description：给人和 AI 的语义说明
 * - isPrimary：标记“这一行是谁”的主字段（行标题）
 */
export interface TableColumn {
    /** 列内部 ID（稳定，不随 name 改动） */
    id: string;

    /** 行中的字段名（机器名），建议英文/拼音，无空格 */
    name: string;

    /** 字段显示名，可中文；不填时 UI 用 name */
    label?: string;

    /** 字段类型（默认 text） */
    type?: TableColumnType;

    /** 字段说明：给人和 AI 看的描述 */
    description?: string;

    /** 是否为主字段（行标题），类似 Notion 的 Name 列 */
    isPrimary?: boolean;

    /** 是否必填 */
    required?: boolean;

    /** 是否允许显式 null（默认：非 required 列允许 null，required 列不允许 null） */
    nullable?: boolean;

    /** 仅在明确创建（create）且字段未提供（undefined）时应用的默认值 */
    default?: unknown;

    /** 数值下界（含），仅适用于 number 类型 */
    minimum?: number;

    /** 数值上界（含），仅适用于 number 类型 */
    maximum?: number;

    /** 字符串最小长度，仅适用于 text 类型 */
    minLength?: number;

    /** 字符串最大长度，仅适用于 text 类型 */
    maxLength?: number;

    /** 语义格式约束，如 text+uri/url、json+geojson */
    format?: TableColumnFormat;

    /** 数组元素约束（如 multi_select 或 json 数组） */
    items?: TableColumnItemsConstraint;

    /**
     * 离散取值集合，仅在 type 为 select / multi_select 时有意义。
     * 先用 string[] 简化，将来可以扩展为对象数组（带颜色/顺序等）。
     */
    options?: string[];

    /**
     * 自定义列宽（像素），仅影响 UI 展示。
     * - 不设置时由浏览器根据内容自适应宽度；
     * - 设置后在所有视图中保持一致宽度（后续可以细化到 view 级别）。
     */
    width?: number;
}

/**
 * 创建表时，传入的列配置：
 * - id 由系统生成，外部一般不传
 */
export type CreateTableColumnInput = Omit<TableColumn, "id"> & { id?: string };

/* --------------------------------------------------------------------------
 * 2. 视图（TableView）
 * ------------------------------------------------------------------------*/

export type TableViewType =
    | "grid"
    | "kanban"
    | "calendar"
    | "map"
    | "chart"
    | "form"
    | "gallery";

export type SortDirection = "asc" | "desc";

/**
 * 简化版排序规则
 */
export interface TableViewSortRule {
    columnId: string; // 引用 TableColumn.id
    direction: SortDirection;
}

/**
 * 过滤规则：
 * - 这里先保留占位，后续可以演进为一套 DSL / JSON Schema
 */
export interface TableViewFilter {
    // 将来可以改成 { op: "and" | "or"; conditions: Condition[] } 等
    [key: string]: any;
}

/**
 * 分组配置（例如看板分组）
 */
export interface TableViewGroup {
    columnId: string; // 按哪个列分组
}

/**
 * 地图底图 / 瓦片源配置：
 * - 绝不硬编码单一商业地图商；支持 OSM / 商业源 / 自托管 / 离线投影
 */
export type TableMapTileProvider =
    | "osm"
    | "commercial"
    | "self_hosted"
    | "offline"
    | "none";

export type TableMapFallbackMode = "svg_projection" | "offline_grid" | "error";

export interface TableMapLoadBudget {
    maxFeatures?: number;
    maxTiles?: number;
    timeoutMs?: number;
}

export interface TableMapTileSourceConfig {
    provider: TableMapTileProvider;
    tileUrlTemplate?: string;
    attribution?: string;
    minZoom?: number;
    maxZoom?: number;
    fallbackMode?: TableMapFallbackMode;
    loadBudget?: TableMapLoadBudget;
}

export interface TableMapColorRule {
    value: string | number;
    color: string;
    label?: string;
}

export interface TableMapViewport {
    center?: [number, number];
    zoom?: number;
    fitBounds?: boolean;
}

/**
 * 地图视图配置（全部引用稳定的 TableColumn.id，不复制行数据）
 */
export interface TableMapViewConfig {
    geoColumnId: string;
    labelColumnId?: string;
    colorColumnId?: string;
    colorScale?: "categorical" | "sequential";
    colorPalette?: string[];
    colorRules?: TableMapColorRule[];
    defaultColor?: string;
    tileSource?: TableMapTileSourceConfig;
    initialViewport?: TableMapViewport;
}

export type TableChartType = "bar" | "line" | "pie" | "scatter";

export type TableChartAggregation = "sum" | "avg" | "count" | "min" | "max";

/**
 * 图表视图配置（全部引用稳定的 TableColumn.id，不复制行数据）
 */
export interface TableChartViewConfig {
    chartType: TableChartType;
    dimensionColumnId: string;
    metricColumnId?: string;
    aggregation: TableChartAggregation;
    seriesColumnId?: string;
    maxCategories?: number;
    sortByValue?: "asc" | "desc" | "none";
    showLegend?: boolean;
}

/**
 * 数据完整性元信息：
 * - 当查询结果被分页或截断时，显式暴露 isComplete=false 与警告，绝不伪装成全表汇总
 */
export interface TableDataCompleteness {
    isComplete: boolean;
    sampledRowCount: number;
    totalRowCount: number | null;
    queryLimit: number | null;
    truncationWarning: string | null;
}

/**
 * 表单视图配置：
 * - 字段与校验规则完全派生自 TableMeta + tableJsonSchema.ts，不维护平行 FormSchema
 */
export interface TableFormViewConfig {
    fieldColumnIds?: string[];
    submitLabel?: string;
    successMessage?: string;
    allowPublicIntake?: boolean;
    publicIntakeSlug?: string;
    resetAfterSubmit?: boolean;
}

/**
 * 视图定义：
 * - 用来描述“这一张表在某个视角下如何展示/筛选/排序”
 * - 只保存展示/映射配置（引用稳定的 Column ID），绝不复制表行数据
 * - UI 和 Agent 共用同一契约
 */
export interface TableView {
    id: string;
    name: string;
    type: TableViewType;

    /** 是否为默认视图 */
    isDefault?: boolean;

    /** 当前视图中可见的列（按列 id 排序） */
    visibleColumnIds: string[];

    /** 排序规则（可选） */
    sort?: TableViewSortRule[];

    /** 过滤规则（可选） */
    filter?: TableViewFilter;

    /** 分组（看板/分组表格） */
    group?: TableViewGroup | null;

    /** 地图视图配置（type === "map" 时使用） */
    map?: TableMapViewConfig;

    /** 图表视图配置（type === "chart" 时使用） */
    chart?: TableChartViewConfig;

    /** 表单视图配置（type === "form" 时使用） */
    form?: TableFormViewConfig;

    /**
     * 给 AI 的附加说明：
     * - 例如「本视图只展示未完成任务」「按项目分组」等
     */
    aiHint?: string;

    createdAt?: string;
    updatedAt?: string;
}

/* --------------------------------------------------------------------------
 * 3. 触发器（TableTrigger）：行变更 → Agent / Webhook 等
 * ------------------------------------------------------------------------*/

// 目前 Trigger 还没有真正落库和实现逻辑，可以仅保留类型占位，
// 后续如做通用 Trigger 中心建议迁移到 core/events/types.ts。

export type TableTriggerEvent = "row_created" | "row_updated" | "row_deleted";

export type TableTriggerActionType = "agent" | "webhook" | "custom";

export interface TableTriggerCondition {
    kind: "match_column_value";
    columnId: string; // TableColumn.id
    operator: "eq" | "ne" | "in" | "not_in" | "contains";
    value: any;
}

export interface TableTriggerActionConfig {
    agentKey?: string;
    url?: string;
    method?: "GET" | "POST" | "PUT" | "DELETE";
    [key: string]: any;
}

export interface TableTrigger {
    id: string;
    name: string;
    description?: string;
    enabled: boolean;

    event: TableTriggerEvent;
    viewId?: string;
    condition?: TableTriggerCondition;

    actionType: TableTriggerActionType;
    actionConfig?: TableTriggerActionConfig;
}

/* --------------------------------------------------------------------------
 * 4. 表 AI 配置（TableAiConfig）
 * ------------------------------------------------------------------------*/

export interface TableAiConfig {
    enabled: boolean;
    purpose?: string;
    allowedOperations?: {
        createRow?: boolean;
        updateRow?: boolean;
        deleteRow?: boolean;
        modifySchema?: boolean;
    };
    privacy?: {
        maskColumnIds?: string[];
    };
}

export interface TablePublicIntakeConfig {
    enabled: boolean;
    slug?: string;
    appIds?: string[];
    allowedFields: string[];
    requiredFields?: string[];
    honeypotField?: string;
}

/* --------------------------------------------------------------------------
 * 5. 表 Meta（TableMeta）
 * ------------------------------------------------------------------------*/

/**
 * 表的元信息：
 * - 跟具体存储键（meta-{tenantId}-{tableId}）一一对应
 * - 是 schema + 视图 + 触发器 + AI 配置的集中描述
 *
 * Invariant:
 * - 对任意 TableMeta(dbKey = meta-{tenantId}-{tableId})，
 *   所有行必须满足 row.tenantId === tenantId 且 row.tableId === tableId。
 */
export interface TableMeta {
    /** meta dbKey: meta-{tenantId}-{tableId} */
    dbKey: string;

    tenantId: string;
    tableId: string;
    spaceId?: string | null;

    /** 表显示名（可中文） */
    displayName?: string;

    /** 表格自定义图标；未设置时 UI 使用默认表格图标。 */
    icon?: ContentIcon | null;

    /**
     * 机器可读用途，用于在当前用户/space 范围内查找某类表。
     * 例如 agent_eval_workbench。
     */
    purpose?: string;

    /**
     * 表用途说明，给人和 AI 都看的版本：
     * 建议包括：
     * - 每一行代表什么
     * - 这张表大致用来干什么
     */
    description?: string;

    /**
     * 任意关键词标签，仅供 AI / 系统使用：
     * 例如 ["记账","交易","财务"] / ["衣服","穿搭","旅行"]。
     * 用户不必手动维护，可由 Agent 在创建表时自动填入。
     */
    tags?: string[];

    /** schema 版本号，用于将来迁移，起步可以固定为 1 */
    schemaVersion?: number;

    /** 列定义 */
    columns: TableColumn[];

    /** Low-frequency secondary & unique index definitions (state is stored separately). */
    indexes?: TableIndexDefinition[];

    /** 视图列表（可选） */
    views?: TableView[];

    /** 表级触发器列表（可选） */
    triggers?: TableTrigger[];

    /** AI 配置（可选） */
    aiConfig?: TableAiConfig;

    /**
     * 公开匿名写入配置。
     * 只用于 append-only intake 场景；公开提交端点必须按 allowedFields 白名单写入。
     */
    publicIntake?: TablePublicIntakeConfig;

    createdAt: string;
    updatedAt: string;

    /** 软删除标记（tombstone） */
    deletedAt?: string;

    /** 类型标记：table */
    type: DataType.TABLE;
}
