// 文件: database/keys.ts

/* ===========================================================================
 *  keys.ts —— 统一的 Key 辅助函数集合
 *  1) 通用存储键（row / idx / dir / meta / view / 
 *  2) 现有业务键（user / tx / token / dialog / page / agent …）
 *  3) 收藏（favorite）相关键（区分 id / key）
 * =========================================================================*/

import { asOptionalFiniteNumber } from "core/optionalNumber";
import { asOptionalTrimmedString } from "core/optionalString";
import { asTrimmedString } from "core/trimmedString";
import { ulid } from "./ulid";
function curry2<A, B, R>(fn: (a: A, b: B) => R): {
  (a: A, b: B): R;
  (a: A): (b: B) => R;
} {
  function curried(a: A): (b: B) => R;
  function curried(a: A, b: B): R;
  function curried(a: A, b?: B) {
    return arguments.length >= 2 ? fn(a, b as B) : (b2: B) => fn(a, b2);
  }
  return curried;
}
import { DataType } from "./dataType";

/* --------------------------------------------------------------------------
 * 基础工具
 * ------------------------------------------------------------------------*/

export const SEPARATOR = "-";

export const createKey = (...parts: (string | number)[]) =>
  parts.join(SEPARATOR);

export const splitKey = (key: string) => key.split(SEPARATOR);

/**
 * Builds a half-open `{ gte, lt }` range matching every key with the given `prefix`,
 * including 3-byte CJK and 4-byte UTF-8 supplementary characters (`🚀`, `𠮷`),
 * with identical boundary ordering across UTF-8 (SQLite `BINARY` / LevelDB)
 * and UTF-16 code units (Web IndexedDB).
 */
export function prefixRange(prefix: string): { gte: string; lt: string } {
  if (typeof prefix !== "string" || prefix.length === 0) {
    throw new RangeError("prefixRange requires a non-empty prefix string");
  }
  const lastCodeUnit = prefix.charCodeAt(prefix.length - 1);
  if (lastCodeUnit >= 0xd7ff) {
    throw new RangeError(
      `prefixRange requires prefix ending below U+D7FF for UTF-8/UTF-16 parity (got U+${lastCodeUnit.toString(16).toUpperCase().padStart(4, "0")})`,
    );
  }
  return {
    gte: prefix,
    lt: `${prefix.slice(0, -1)}${String.fromCharCode(lastCodeUnit + 1)}`,
  };
}

/* --------------------------------------------------------------------------
 * Type → Storage Prefix 映射（唯一权威数据源）
 *
 * 每种 DataType 在 LevelDB 里的物理 key prefix。大多数 type 的 prefix 就是
 * type 名本身（如 dialog-{userId}-...），但 table 的定义存在 meta- 下
 * （metaKey: meta-{userId}-{tableId}），而非 table- 下。
 *
 * 部分类型可能有多个合法 prefix（如 table 同时存在 meta- 和 table- 格式，
 * 后者来自远端返回或旧数据迁移）。getUserDataPrefixes 会扫描所有列出的 prefix。
 *
 * 这个映射是 query 层（getUserDataPrefixes）和缓存层共享的唯一数据源——
 * 添加新类型或修改 key 布局时，只需改这里，查询和缓存都会自动覆盖。
 * ------------------------------------------------------------------------*/
export const TYPE_STORAGE_PREFIXES: Record<string, string[]> = {
  [DataType.APP]: ["app"],
  [DataType.DOC]: ["page"],
  [DataType.DIALOG]: ["dialog"],
  [DataType.IMAGE]: ["image"],
  [DataType.FILE]: ["file"],
  [DataType.TABLE]: ["meta", "table"],
  [DataType.AGENT]: ["agent"],
};

/**
 * 反向映射：从 dbKey 的物理 prefix 推断逻辑 DataType。
 * 用于缓存写入时验证 key 格式，以及调试不匹配的 key。
 *
 * 返回 null 表示 key 的 prefix 不属于任何已知 type（可能是基础设施 key
 * 如 row-/idx-/meta- 等，或是未注册的新 type）。
 */
const _PREFIX_TO_TYPE: Map<string, string> = (() => {
  const map = new Map<string, string>();
  for (const [type, prefixes] of Object.entries(TYPE_STORAGE_PREFIXES)) {
    for (const prefix of prefixes) {
      // 第一个注册的 type 赢（meta→table，不会 meta→其他）
      if (!map.has(prefix)) map.set(prefix, type);
    }
  }
  return map;
})();

export function inferTypeFromDbKey(dbKey: string): string | null {
  if (!dbKey) return null;
  const firstSep = dbKey.indexOf(SEPARATOR);
  if (firstSep < 0) return null;
  const prefix = dbKey.slice(0, firstSep);
  return _PREFIX_TO_TYPE.get(prefix) ?? null;
}

/**
 * 判断一个 dbKey 是否是「表定义（TableMeta）」的 key
 * 形如：meta-{tenantId}-{tableId}
 */
export const isTableMetaKey = (key: string): boolean => {
  const parts = splitKey(key);
  return parts.length >= 3 && parts[0] === "meta";
};

/**
 * 判断一个 dbKey 是否是 Page 的 key
 * 形如：PAGE-{userId}-{pageId}
 */
export const isPageKey = (key: string): boolean => {
  const parts = splitKey(key);
  return parts.length >= 3 && parts[0] === DataType.DOC;
};

/**
 * 判断一个 dbKey 是否是 Dialog 的 key
 * 形如：dialog-{userId}-{dialogId} 或 dialog-{dialogId}-msg-{messageId}
 */

/**
 * 判断是否为 dialog **记录** key（排除消息 key）。
 * 记录：dialog-{userId}-{dialogId}
 * 消息：dialog-{dialogId}-msg-{messageId}
 */

/**
 * 判断 key 是否为指定 dialogId 的记录 key（非消息）。
 * 形如：dialog-{userId}-{dialogId}
 */

export const isTaskKey = (key: string): boolean => {
  const parts = splitKey(key);
  return parts.length >= 3 && parts[0] === DataType.TASK;
};

export const isAgentAutomationKey = (key: string): boolean => {
  return key.startsWith(`${DataType.AGENT_AUTOMATION}-`);
};

/**
 * 判断一个 dbKey 是否是 File/Image 的 key
 * 形如：file-{userId}-{fileId} 或 image-{userId}-{imageId}
 */
export const isFileKey = (key: string): boolean => {
  const parts = splitKey(key);
  return (
    parts.length >= 3 &&
    (parts[0] === DataType.FILE || parts[0] === DataType.IMAGE)
  );
};

/**
 * 判断一个 dbKey 是否是 Agent 的 key
 * 形如：agent-{userId}-{agentId} 或 agent-pub-{agentId}
 */
export const isAgentKey = (key: string): boolean => {
  const parts = splitKey(key);
  return parts.length >= 3 && parts[0] === DataType.AGENT;
};

/**
 * 判断一个 dbKey 是否是 App 的 key
 * 形如：app-{userId}-{appId}
 */
export const isAppKey = (key: string): boolean => {
  const parts = splitKey(key);
  return parts.length >= 2 && parts[0] === DataType.APP;
};

/* --------------------------------------------------------------------------
 * 1. 通用存储键 —— 行 / 索引 / 目录 / 元数据 / 视图 / 触发器
 * ------------------------------------------------------------------------*/

/**
 * 行主键（表行）
 *
 * 形如：
 *   row-{tenantId}-{tableId}-{rowId}
 *
 * 设计原则：
 * - 统一以 "row" 前缀标识实体类型，便于全库扫描时按前缀过滤
 * - 以 tenantId 在前、tableId 在后，便于：
 *   - 按租户导出/删除：row-{tenantId}-
 *   - 按 (tenantId, tableId) 扫描整张表：row-{tenantId}-{tableId}-
 */
export const rowKey = {
  /** 生成新行主键 + rowId */
  create: (tenantId: string, tableId: string) => {
    const rowId = ulid();
    return { dbKey: createKey("row", tenantId, tableId, rowId), rowId };
  },

  /** 单行键 */
  single: (tenantId: string, tableId: string, rowId: string) =>
    createKey("row", tenantId, tableId, rowId),

  /** 整张表的范围（gte / lte）—— 供批量操作使用 */
  range: (tenantId: string, tableId: string) => {
    const start = createKey("row", tenantId, tableId, "");
    return {
      gte: start,
      lte: start + "\uffff",
    };
  },

  /** 旧接口（start / end）—— 与早期代码兼容 */
  rangeOfTable: (tenantId: string, tableId: string) => {
    const start = createKey("row", tenantId, tableId, "");
    return {
      start,
      end: start + "\uffff",
    };
  },

  /** 某个租户的所有行范围 */
  rangeOfTenant: (tenantId: string) => {
    const start = createKey("row", tenantId, "");
    return {
      start,
      end: start + "\uffff",
    };
  },
};

/**
 * 二级索引键（表行索引用）
 *
 * 形如：
 *   idx-{tenantId}-{tableId}-{indexName}-{indexKey}-{rowId}
 *
 * 说明：
 * - 与 rowKey 一致，tenantId 在前、tableId 在后
 * - 某表所有索引：
 *     prefix: idx-{tenantId}-{tableId}-
 * - 某索引名前缀：
 *     idx-{tenantId}-{tableId}-{indexName}-{indexKeyPrefix}
 */
export const idxKey = {
  /** 写入单条索引 */
  put: (
    tenantId: string,
    tableId: string,
    indexName: string,
    indexKey: string,
    rowId: string
  ) => createKey("idx", tenantId, tableId, indexName, indexKey, rowId),

  /** 某一索引名前缀的范围（start / end）—— 供前缀扫描 */
  range: (
    tenantId: string,
    tableId: string,
    indexName: string,
    indexKeyPrefix = ""
  ) => {
    const start = createKey(
      "idx",
      tenantId,
      tableId,
      indexName,
      indexKeyPrefix
    );
    return { start, end: start + "\uffff" };
  },

  /** 整张表所有索引的范围（gte / lte）—— 供整表删除 */
  prefix: (tenantId: string, tableId: string) => {
    const start = createKey("idx", tenantId, tableId, "");
    return {
      gte: start,
      lte: start + "\uffff",
    };
  },

  /** 某个租户的所有索引范围 */
  rangeOfTenant: (tenantId: string) => {
    const start = createKey("idx", tenantId, "");
    return {
      start,
      end: start + "\uffff",
    };
  },
};

/**
 * 元数据键（表定义 TableMeta）
 *
 * 形如：
 *   meta-{tenantId}-{tableId}
 */
export const metaKey = Object.assign(
  (tenantId: string, tableId: string) => createKey("meta", tenantId, tableId),
  {
    /** 某个租户的所有表定义范围 */
    rangeOfTenant: (tenantId: string) => {
      const start = createKey("meta", tenantId, "");
      return {
        start,
        end: start + "\uffff",
      };
    },
  }
);

/**
 * 视图键（TableView）
 *
 * 形如：
 *   view-{tenantId}-{tableId}-{viewId}
 *
 * 用途：
 * - 为某张表定义多个视图（grid / kanban / calendar 等）
 * - 视图本身作为独立实体存储，便于按表/租户管理
 */
export const viewKey = {
  /** 创建一个新视图 key + viewId（由调用方生成或传入） */
  create: (tenantId: string, tableId: string, viewId?: string) => {
    const id = viewId || ulid();
    const dbKey = createKey("view", tenantId, tableId, id);
    return { dbKey, id };
  },

  /** 某一视图的单键 */
  single: (tenantId: string, tableId: string, viewId: string) =>
    createKey("view", tenantId, tableId, viewId),

  /** 某张表下面的所有视图范围 */
  rangeOfTable: (tenantId: string, tableId: string) => {
    const start = createKey("view", tenantId, tableId, "");
    return {
      start,
      end: start + "\uffff",
    };
  },

  /** 某个租户的所有视图范围 */
  rangeOfTenant: (tenantId: string) => {
    const start = createKey("view", tenantId, "");
    return {
      start,
      end: start + "\uffff",
    };
  },
};



/* --------------------------------------------------------------------------
 * 2. 业务侧原有键（保持完全兼容）
 * ------------------------------------------------------------------------*/

export const DB_PREFIX = {
  USER: "user:",
} as const;

/* ---- OAuth Credential ---- */
export const createOAuthCredentialKey = (userId: string, provider: string) =>
  createKey("oauth", userId, provider);

/* ---- User ---- */
// TODO(keys): 目前 user 相关 key 没有统一的前缀（如 "user-settings-"），
//             将来如果需要按实体类型/租户范围扫描，可以考虑加前缀做一次轻量重构。
/** user settings key 后缀：`${userId}-settings`（与 createKey 分隔符一致） */
export const USER_SETTINGS_KEY_SUFFIX = `${SEPARATOR}settings`;
export const createUserKey = {
  settings: (userId: string) => `${userId}${USER_SETTINGS_KEY_SUFFIX}`,
  profile: (userId: string) => createKey(userId, "profile"),
};

/**
 * 用户级“寄存器 / 指针”key。
 *
 * 用于存放跨服务器 sticky 的小型决策状态（如默认 space 指针），
 * 避免把这类高价值字段长期埋在整份 settings blob 里做粗粒度 LWW。
 */
export const createUserPreferenceKey = {
  single: (userId: string, preferenceName: string) =>
    createKey("user", "pref", userId, preferenceName),
  authorityHome: (userId: string) =>
    createKey("user", "pref", userId, "authority_home"),
  defaultAgent: (userId: string) =>
    createKey("user", "pref", userId, "agent_default"),
  rangeOfUser: (userId: string) => ({
    start: createKey("user", "pref", userId, ""),
    end: createKey("user", "pref", userId, "\uffff"),
  }),
};

/* ---- Memory ---- */
export const createMemoryKey = (
  ownerType: "user" | "space" | "system",
  ownerId: string,
  memoryId: string
) => createKey("mem", ownerType, ownerId, memoryId);

export const createMemoryOwnerIndexKey = (
  ownerType: "user" | "space" | "system",
  ownerId: string,
  createdAt: string,
  memoryId: string
) => createKey("memidx", "owner", ownerType, ownerId, createdAt, memoryId);

export const createMemorySubjectKindIndexKey = (
  subjectType: "user" | "agent" | "space" | "project" | "system",
  subjectId: string,
  kind: "episodic" | "semantic" | "procedural",
  createdAt: string,
  memoryId: string
) =>
  createKey(
    "memidx",
    "subject",
    subjectType,
    subjectId,
    kind,
    createdAt,
    memoryId
  );

export const memoryOwnerRange = (
  ownerType: "user" | "space" | "system",
  ownerId: string
) => ({
  start: createKey("memidx", "owner", ownerType, ownerId, ""),
  end: createKey("memidx", "owner", ownerType, ownerId, "\uffff"),
});

export const memorySubjectKindRange = (
  subjectType: "user" | "agent" | "space" | "project" | "system",
  subjectId: string,
  kind: "episodic" | "semantic" | "procedural"
) => ({
  start: createKey("memidx", "subject", subjectType, subjectId, kind, ""),
  end: createKey("memidx", "subject", subjectType, subjectId, kind, "\uffff"),
});

/* ---- Transaction ---- */
// 结构为 tx-{userId}-{txId}，与表 key 的租户在前原则一致
export const createTransactionKey = {
  record: curry2((userId: string, txId: string) =>
    createKey("tx", userId, txId)
  ),
  index: (txId: string) => createKey("tx", "index", txId),
  range: (userId: string) => ({
    start: createKey("tx", userId, ""),
    end: createKey("tx", userId, "\uffff"),
  }),
};

/* ---- Token ---- */
// TODO(keys): token 统计相关 key 已经带有 "token" 前缀，整体结构还算统一，
//             将来如果需要按 tenant 维度聚合，再考虑是否引入 tenantId 作为前缀第二位。
export const createTokenKey = {
  record: curry2((userId: string, timestamp: number) =>
    createKey("token", userId, timestamp.toString())
  ),
  /**
   * 单次计费记录：`token/<user>/<timestamp>/<chargeId>`。
   *
   * 与 `record` 的唯一区别是把「本次计费自己的唯一 id」作为额外一段拼在末尾
   * —— 同一用户同一毫秒内的两笔合法计费因此各占一个 key，不再互相覆盖，
   * 也不会共用同一个账本 txId / 幂等键（`token-<tokenKey>` / `token:<tokenKey>`）
   * 而被账本判为 duplicate 静默漏扣。
   *
   * 兼容性：timestamp 仍是第二段且保持首位排序，因此
   *   - `rangeOfUser(userId)`（usage/统计等读取路径用的全前缀范围）照常覆盖；
   *   - `range(userId, ts)` 的 `token/<user>/<ts>` … `token/<user>/<ts+1d>`
   *     区间同样覆盖新 key（`<ts>-xxx` > `<ts>` 且 < `<ts+1>`），历史数据
   *     与新数据可以在同一区间里混扫。
   * 幂等键的稳定性由调用方决定：需要「重试同一笔」时传稳定的 chargeId。
   */
  recordForCharge: (userId: string, timestamp: number, chargeId: string) =>
    createKey("token", userId, timestamp.toString(), encodeURIComponent(chargeId)),
  /** Server provider-call record: retry-stable even when the retry clock changes. */
  recordForStableCall: (userId: string, callId: string) =>
    createKey("token", userId, "call", encodeURIComponent(callId)),
  /** Server provider-call failure audit record: preserved separately from retry success in a collision-free namespace. */
  recordForFailedStableCall: (userId: string, callId: string) =>
    createKey("token", userId, "failed-call", encodeURIComponent(callId)),
  range: (userId: string, timestamp: number) => ({
    start: createKey("token", userId, timestamp.toString()),
    end: createKey("token", userId, (timestamp + 86_400_000).toString()),
  }),
  /** 某个用户的所有 Token 记录范围 */
  rangeOfUser: (userId: string) => ({
    start: createKey("token", userId, ""),
    end: createKey("token", userId, "\uffff"),
  }),
};

/* ---- Token dialog secondary index ----
 *
 * 用途：按 dialogId 查「某个对话的全部 token 明细」，不再全量扫 `token-<userId>-`
 * 前缀（本机 27.7 万条 = 2.3s / 峰值 700MB）。
 *
 * 键布局：`idx-token-dialog-<enc(userId)>-<enc(dialogId)>-<enc(callId)>`
 *   1. **前缀固定** → 同一对话的索引项在 LevelDB 字典序里连续聚簇，
 *      范围扫描的代价 = O(匹配条数)，与该用户的总记录数无关；
 *   2. **callId 放后缀**（不是「一个 dialogId 存一个 callId 数组」）→ 每次写入是
 *      独立原子 Put，不存在读-改-写竞争；
 *   3. 主记录键存在索引 value 里 → 读取时不必从键里反解 callId。
 *
 * ⚠️ 段内**不允许出现分隔符 `-`**（见 encodeTokenIndexSegment）：否则
 * `dialogId = "chat"` 与 `dialogId = "chat-feature"` 的键空间会重叠——
 * 前者的扫描范围（`…-chat-` … `…-chat-\uffff`）会把后者的索引键一起扫进来，
 * 污染计数（触发「索引异常」误判 → 退回全量扫描），跨 userId 段同理。
 * 段编码（百分号转义）让「键 = 固定前缀 + 若干不含分隔符的段」成为
 * **前缀无关码**：不同 (userId, dialogId) 的扫描范围互不相交。
 *
 * 索引项与主记录在**同一次 batchWrite** 里落库 → 两者不脱节。
 */
export const TOKEN_DIALOG_INDEX_PREFIX = "idx-token-dialog";

/**
 * 索引键段编码：只保留 [A-Za-z0-9]，其余字符（含 `-`、`%`、`_`）一律按 UTF-8
 * 字节转义成 %XX。
 *
 * 目的只有一个：**段内永远不含分隔符 `-`**。这样
 * `idx-token-dialog-<user>-<dialog>-` 这个前缀就唯一确定了一个 (user, dialog)，
 * 任何别的 (user', dialog') 的键都不可能落进它的范围（编码是前缀无关的：
 * 短的段先遇到分隔符 `-`（0x2D），长的段在该位置是编码后的字符，两者不等 →
 * 范围互斥）。
 *
 * 用 %XX 转义而不是 \x00 / `|`：键保持 ASCII 可打印，日志/grep/遥测里可读。
 */
export const encodeTokenIndexSegment = (segment: string): string => {
  let out = "";
  for (const ch of segment) {
    if (/[A-Za-z0-9]/.test(ch)) {
      out += ch;
      continue;
    }
    for (const byte of new TextEncoder().encode(ch)) {
      out += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
    }
  }
  return out;
};

export type TokenDialogIndexValue = {
  userId: string;
  dialogId: string;
  callId: string;
  /** 主记录键：`token-<userId>-call-<callId>` */
  recordKey: string;
};

export const createTokenDialogIndexKey = Object.assign(
  (userId: string, dialogId: string, callId: string): string =>
    createKey(
      TOKEN_DIALOG_INDEX_PREFIX,
      encodeTokenIndexSegment(userId),
      encodeTokenIndexSegment(dialogId),
      encodeTokenIndexSegment(callId),
    ),
  {
    /** 某个用户在某个对话下的全部索引项范围（范围扫描用） */
    rangeOfDialog: (userId: string, dialogId: string) => ({
      start: createKey(
        TOKEN_DIALOG_INDEX_PREFIX,
        encodeTokenIndexSegment(userId),
        encodeTokenIndexSegment(dialogId),
        "",
      ),
      end: createKey(
        TOKEN_DIALOG_INDEX_PREFIX,
        encodeTokenIndexSegment(userId),
        encodeTokenIndexSegment(dialogId),
        "\uffff",
      ),
    }),
  }
);

/**
 * 索引键格式版本：写进回填标记里，读取路径据此判断「这个索引是不是当前格式」。
 *
 * 格式变了（段编码规则改了）但用户还没重新回填时，旧标记不带当前版本 →
 * 读取路径不信任索引 → 退回全量扫描（慢但**不会静默查不到**）。
 */
export const TOKEN_DIALOG_INDEX_FORMAT = "v2";


/**
 * 回填完成标记：`idx-tokendlg-backfill-<userId>`。
 *
 * 存在 = 该用户的 token 明细**已全部**带索引 → 读取路径可以只走索引。
 * 缺失 = 还没回填（老数据没有索引）→ 读取路径退回全量扫描（带 40 万条上限兜底），
 * 否则会出现「索引里没有 → 查不到」的静默数据缺失。
 *
 * 标记单独用 `idx-tokendlg-` 前缀：既不落在 `token-<userId>-`（明细扫描范围）里，
 * 也不落在 `idx-token-dialog-<userId>-<dialogId>-`（索引扫描范围）里。
 *
 * 标记值里带 `format`（当前索引键格式版本）：读取路径**只信任**当前格式的标记，
 * 格式变更后没重新回填的用户 → 标记版本不匹配 → 退回全量扫描（慢但不会静默
 * 查不到）。见 TOKEN_DIALOG_INDEX_FORMAT。
 *
 * ⚠️ 标记的含义是「**回填那一刻为止**的明细已全部带索引」。之后由**旧版写入
 * 路径**（没写索引的旧二进制）落盘的记录不会自动有索引项 → 按 dialogId 查会
 * 少报。升级到带索引写入的版本后重跑一次回填脚本即可补齐（幂等）。
 */
export const createTokenDialogBackfillKey = (userId: string): string =>
  createKey("idx-tokendlg-backfill", encodeTokenIndexSegment(userId));

/* ---- Token Stats ---- */
export const createTokenStatsKey = Object.assign(
  (userId: string, dateKey: string) =>
    createKey("token", "stats", "day", "user", userId, dateKey),
  {
    /** 某个用户的所有统计记录范围 */
    rangeOfUser: (userId: string) => ({
      start: createKey("token", "stats", "day", "user", userId, ""),
      end: createKey("token", "stats", "day", "user", userId, "\uffff"),
    }),
  }
);

/**
 * 「这笔计费的 day stats 已计入」的幂等标记：`token-charge-stats-<userId>-<chargeKey>`。
 *
 * 与 day stats 值在同一次 batchWrite 里落库（见 externalToolCost.applyDayStatsOncePerCharge），
 * 因此「标记存在」⟺「这笔已计入统计」：账本判 duplicate 的重放只有在该标记缺失时才补计，
 * 保证「同一 chargeKey 重试任意次 → 只扣一次钱、只计一次 stats」。
 *
 * 命名刻意避开两个既有扫描范围，不会被误当成记录或统计条目：
 *   - usage 明细扫描 `token-<userId>-…`（createTokenKey.rangeOfUser）；
 *   - day stats 扫描 `token-stats-day-user-<userId>-…`（createTokenStatsKey.rangeOfUser）。
 * 标记值也不带 timestamp / dateKey / model，按时间过滤的读取路径会直接跳过它。
 *
 * 但「不被上面两个范围扫到」也意味着删号不会顺带清掉它——必须用下面自带的
 * rangeOfUser 显式清理（见 auth/server/delete.ts 的 deleteTokenData），
 * 否则标记会成为删除死角；残留标记会让该用户被重建后的同一 chargeKey 永远不再计费。
 *
 * ⚠️ rangeOfUser 只能当**粗筛**：key 段用 `-` 拼接、userId 段没有边界编码，
 * `userId = "u"` 的范围会圈住 `"u-next"` 的标记（`token-charge-stats-u-` ≤
 * `token-charge-stats-u-next-charge-abc` ≤ `token-charge-stats-u-\uffff` 成立）。
 * 调用方必须再用 `value.userId === userId` 精确筛选后才删（旧值缺 userId 就不删）。
 */
export const createTokenStatsAppliedKey = Object.assign(
  (userId: string, chargeKey: string) =>
    createKey("token", "charge-stats", userId, encodeURIComponent(chargeKey)),
  {
    /** 某个用户的全部计费幂等标记范围：token-charge-stats-<userId>-* */
    rangeOfUser: (userId: string) => ({
      start: createKey("token", "charge-stats", userId, ""),
      end: createKey("token", "charge-stats", userId, "\uffff"),
    }),
  }
);

/**
 * 日聚合重建的**原值备份**：`usage-backup-<userId>-<dateKey>-<unixMs>`。
 *
 * 写方：`nolo usage rebuild --apply` 覆盖某日 DayStats 前把原值整体存一份（值就是原 DayStats）。
 * 读方：只有人工回滚（把值写回 `token-stats-day-user-<userId>-<dateKey>`），没有任何自动读取路径。
 *
 * 命名刻意落在 `token-*` 命名空间之外（`usage-` 在字典序上大于 `token-…\uffff`），否则备份会被
 * 日/月统计扫描当成一条真实统计再累加一次（月成本翻倍）。代价与 `token-charge-stats` 完全相同：
 * 「不在统计范围里」也意味着删号不会顺带清掉它 → 必须由删号链路显式按用户清理。
 *
 * ⚠️ userId 段同样没有边界编码，范围 `[usage-backup-u- , usage-backup-u-\uffff]` 会圈住
 * `usage-backup-u-next-…`（公共前缀之后 `-` < `n` < `\uffff`）。
 * 调用方必须再用 `value.userId === userId` 精确筛选后才删：备份值就是原 DayStats，带 userId；
 * 缺 userId 或值是别人的记录一律不删（宁可留下可人工清理的残留，也不能误删他人）。
 */
export const createUsageBackupKey = Object.assign(
  (userId: string, dateKey: string, nowMs: number) =>
    createKey("usage", "backup", userId, dateKey, nowMs),
  {
    /** 某个用户的全部日聚合备份范围：usage-backup-<userId>-* */
    rangeOfUser: (userId: string) => ({
      start: createKey("usage", "backup", userId, ""),
      end: createKey("usage", "backup", userId, "\uffff"),
    }),
  }
);

/**
 * 判断一个 dbKey 是否是 Token Stats 的 key
 * 形如：token-stats-day-user-{userId}-{dateKey} 或任何 token-stats-* 统计 key
 */
export const isTokenStatsKey = (key: string): boolean => {
  const parts = splitKey(key);
  return parts.length >= 2 && parts[0] === "token" && parts[1] === "stats";
};

/* ---- Dialog ---- */
// TODO(keys): Dialog 相关 key 使用 DataType.DIALOG 前缀，结构为
//             dialog-{userId}-{dialogId} / dialog-{dialogId}-msg-{messageId}，
//             已经与其它实体类型的前缀策略对齐，可以保持。

/* ---- Dialog agent list index (write-path secondary index) ---- */
//
// Reverse-chrono list of a user's non-automation dialogs for one agentKey:
//   dialogidx-agent-{userId}-{agentKey}-{invertedUpdatedAt13}-{dialogId}
//
// invertedUpdatedAt = pad(TIMESTAMP_MAX - updatedAtMs, 13) so lexicographic
// ascending scan = newest updatedAt first (exact sort for index-backed lists).
// Value points at the dialog record key for O(1) get per page row.
export const DIALOG_AGENT_LIST_INDEX_PREFIX = "dialogidx";
const DIALOG_LIST_TIMESTAMP_MAX = 9_999_999_999_999;

export type DialogAgentListIndexValue = {
  dialogKey: string;
  dialogId: string;
  updatedAtMs: number;
};

export type DialogAgentListIndexOp =
  | { type: "put"; key: string; value: DialogAgentListIndexValue }
  | { type: "del"; key: string };

export function parseDialogUpdatedAtMs(value: unknown): number {
  const finite = asOptionalFiniteNumber(value);
  if (finite !== undefined) {
    return Math.max(0, Math.floor(finite));
  }
  if (typeof value === "string" && value) {
    const asNumber = Number(value);
    if (Number.isFinite(asNumber) && /^\d+(\.\d+)?$/.test(value.trim())) {
      return Math.max(0, Math.floor(asNumber));
    }
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : 0;
  }
  return 0;
}

/** Lexicographic ascending = newest first when used as key segment. */
export function toDialogListInvertedTimestamp(updatedAt: unknown): string {
  const ms = Math.min(
    DIALOG_LIST_TIMESTAMP_MAX,
    parseDialogUpdatedAtMs(updatedAt),
  );
  return String(DIALOG_LIST_TIMESTAMP_MAX - ms).padStart(13, "0");
}

export function createDialogAgentListIndexKey(args: {
  userId: string;
  agentKey: string;
  updatedAt: unknown;
  dialogId: string;
}): string {
  const userId = args.userId.trim();
  const agentKey = args.agentKey.trim();
  const dialogId = args.dialogId.trim();
  if (!userId || !agentKey || !dialogId) return "";
  return createKey(
    DIALOG_AGENT_LIST_INDEX_PREFIX,
    "agent",
    userId,
    agentKey,
    toDialogListInvertedTimestamp(args.updatedAt),
    dialogId,
  );
}

export function createDialogAgentListIndexRange(
  userId: string,
  agentKey: string,
): { start: string; end: string } {
  const normalizedUserId = userId.trim();
  const normalizedAgentKey = agentKey.trim();
  if (!normalizedUserId || !normalizedAgentKey) {
    return { start: "", end: "" };
  }
  const start = createKey(
    DIALOG_AGENT_LIST_INDEX_PREFIX,
    "agent",
    normalizedUserId,
    normalizedAgentKey,
    "",
  );
  return { start, end: `${start}\uffff` };
}

/**
 * Normalize a dialog agent key for list-index membership.
 * Only agent-* keys are supported.
 */
export function expandDialogAgentListIndexAliases(agentKey: string): string[] {
  const key = agentKey.trim();
  if (!key) return [];
  return [key];
}

/** Agent keys that should own a list-index row for this dialog. */
export function collectDialogAgentListIndexAgentKeys(record: {
  primaryAgentKey?: unknown;
  agentKeys?: unknown;
}): string[] {
  const keys = new Set<string>();
  const add = (raw: unknown) => {
    if (typeof raw !== "string") return;
    const trimmed = raw.trim();
    if (!trimmed) return;
    for (const alias of expandDialogAgentListIndexAliases(trimmed)) {
      keys.add(alias);
    }
  };
  add(record.primaryAgentKey);
  if (Array.isArray(record.agentKeys)) {
    for (const item of record.agentKeys) add(item);
  }
  return Array.from(keys);
}

/**
 * Whether a dialog should appear in agent dialog lists (mirrors list filter:
 * exclude automation evidence).
 */
export function isDialogAgentListIndexable(
  record: Record<string, unknown> | null | undefined,
): boolean {
  if (!record || typeof record !== "object") return false;
  if (
    record.triggerType === "automation_run" ||
    record.triggerType === "scheduled_run"
  ) {
    return false;
  }
  if (record.parentAutomationKey) return false;
  if (record.parentTaskKey) return false;
  return true;
}

function resolveDialogIdForIndex(
  dialogKey: string,
  dialogId: string | undefined,
  record: Record<string, unknown> | null | undefined,
): string {
  const fromDialogId = asOptionalTrimmedString(dialogId);
  if (fromDialogId) return fromDialogId;
  const fromRecordId = asOptionalTrimmedString(record?.id);
  if (fromRecordId) return fromRecordId;
  // dialog-{userId}-{dialogId} — dialogId is the final segment for record keys.
  const parts = splitKey(dialogKey);
  if (parts.length >= 3 && parts[0] === DataType.DIALOG && !dialogKey.includes("-msg-")) {
    return parts[parts.length - 1] ?? "";
  }
  return "";
}

function buildDialogAgentListIndexKeySet(args: {
  userId: string;
  dialogKey: string;
  dialogId: string;
  record: Record<string, unknown>;
}): Map<string, DialogAgentListIndexValue> {
  const map = new Map<string, DialogAgentListIndexValue>();
  if (!args.userId.trim() || !args.dialogKey.trim() || !args.dialogId.trim()) {
    return map;
  }
  if (!isDialogAgentListIndexable(args.record)) return map;
  const updatedAtMs = parseDialogUpdatedAtMs(args.record.updatedAt);
  const value: DialogAgentListIndexValue = {
    dialogKey: args.dialogKey,
    dialogId: args.dialogId,
    updatedAtMs,
  };
  for (const agentKey of collectDialogAgentListIndexAgentKeys(args.record)) {
    const key = createDialogAgentListIndexKey({
      userId: args.userId,
      agentKey,
      updatedAt: updatedAtMs,
      dialogId: args.dialogId,
    });
    if (key) map.set(key, value);
  }
  return map;
}

/**
 * Maintain reverse-chrono agent list index rows when a dialog is written.
 * Deletes stale (agent, invertedTs) keys when membership or updatedAt changes.
 */
/**
 * Build only delete ops for agent-list index rows of a dialog about to be removed.
 * Equivalent to buildDialogAgentListIndexOps({ ..., nextRecord: null, previousRecord }).
 */
export function buildDialogAgentListIndexDeleteOps(args: {
  userId: string | null | undefined;
  dialogKey: string;
  dialogId?: string;
  previousRecord: Record<string, unknown> | null | undefined;
}): Array<{ type: "del"; key: string }> {
  return buildDialogAgentListIndexOps({
    userId: args.userId,
    dialogKey: args.dialogKey,
    dialogId: args.dialogId,
    nextRecord: null,
    previousRecord: args.previousRecord,
  }).filter((op): op is { type: "del"; key: string } => op.type === "del");
}

export function buildDialogAgentListIndexOps(args: {
  userId: string | null | undefined;
  dialogKey: string;
  dialogId?: string;
  nextRecord: Record<string, unknown> | null | undefined;
  previousRecord?: Record<string, unknown> | null;
}): DialogAgentListIndexOp[] {
  const userId = asTrimmedString(args.userId);
  const dialogKey = args.dialogKey.trim();
  if (!userId || !dialogKey) return [];

  const dialogId = resolveDialogIdForIndex(
    dialogKey,
    args.dialogId,
    args.nextRecord ?? args.previousRecord ?? null,
  );
  if (!dialogId) return [];

  const previousMap =
    args.previousRecord && typeof args.previousRecord === "object"
      ? buildDialogAgentListIndexKeySet({
          userId,
          dialogKey,
          dialogId: resolveDialogIdForIndex(
            dialogKey,
            args.dialogId,
            args.previousRecord,
          ) || dialogId,
          record: args.previousRecord,
        })
      : new Map<string, DialogAgentListIndexValue>();

  const nextMap =
    args.nextRecord && typeof args.nextRecord === "object"
      ? buildDialogAgentListIndexKeySet({
          userId,
          dialogKey,
          dialogId,
          record: args.nextRecord,
        })
      : new Map<string, DialogAgentListIndexValue>();

  const ops: DialogAgentListIndexOp[] = [];
  for (const key of previousMap.keys()) {
    if (!nextMap.has(key)) {
      ops.push({ type: "del", key });
    }
  }
  for (const [key, value] of nextMap) {
    ops.push({ type: "put", key, value });
  }
  return ops;
}

export const createAgentAutomationKey = Object.assign(
  (userId: string) => createKey(DataType.AGENT_AUTOMATION, userId, ulid()),
  {
    rangeOfUser: (userId: string) => ({
      start: createKey(DataType.AGENT_AUTOMATION, userId, ""),
      end: createKey(DataType.AGENT_AUTOMATION, userId, "\uffff"),
    }),
  }
);

/**
 * Secondary index: agent automations by ownerAgentKey.
 *
 *   agent-automation-owner-idx-{userId}-{ownerAgentKey}-{automationId}
 *
 * Value points at the primary automation key so list-by-agent is O(agent)
 * instead of user-range scan + value filter.
 */
export const AGENT_AUTOMATION_OWNER_INDEX_PREFIX =
  "agent-automation-owner-idx";

export type AgentAutomationOwnerIndexValue = {
  automationKey: string;
  automationId: string;
  userId: string;
  ownerAgentKey: string;
};

export const createAgentAutomationOwnerIndexKey = Object.assign(
  (userId: string, ownerAgentKey: string, automationId: string) =>
    createKey(
      AGENT_AUTOMATION_OWNER_INDEX_PREFIX,
      userId,
      ownerAgentKey,
      automationId,
    ),
  {
    rangeOfAgent: (userId: string, ownerAgentKey: string) => {
      const start = createKey(
        AGENT_AUTOMATION_OWNER_INDEX_PREFIX,
        userId,
        ownerAgentKey,
        "",
      );
      return { start, end: `${start}\uffff` };
    },
  },
);

export function buildAgentAutomationOwnerIndexValue(args: {
  userId: string;
  ownerAgentKey: string;
  automationId: string;
  automationKey: string;
}): AgentAutomationOwnerIndexValue {
  return {
    automationKey: args.automationKey,
    automationId: args.automationId,
    userId: args.userId,
    ownerAgentKey: args.ownerAgentKey,
  };
}

export function isAgentAutomationOwnerIndexKey(key: string): boolean {
  return key.startsWith(`${AGENT_AUTOMATION_OWNER_INDEX_PREFIX}-`);
}

/**
 * `agent-automation-{userId}-{automationId}` → automationId（**末段**）。
 * userId 自身可能含 `-`，故只能取最后一段：写入端 createAgentAutomationKey 用
 * createKey 拼的就是这个布局，与下面 delete ops 的解析同一条约定。
 * 非 agent-automation 键或解析不出末段时返回 ""（调用方按「无内嵌 id 可比对」处理）。
 */
export function parseAgentAutomationIdFromKey(key: string): string {
  if (typeof key !== "string") return "";
  const trimmed = key.trim();
  if (!trimmed || !isAgentAutomationKey(trimmed)) return "";
  const withoutPrefix = trimmed.slice(`${DataType.AGENT_AUTOMATION}-`.length);
  const lastDash = withoutPrefix.lastIndexOf("-");
  return lastDash >= 0 ? withoutPrefix.slice(lastDash + 1) : "";
}

/**
 * Owner secondary index delete ops for an agent-automation primary record.
 * Safe no-op when ownerAgentKey / automationId cannot be resolved.
 */
export function buildAgentAutomationOwnerIndexDeleteOps(args: {
  userId: string | null | undefined;
  automationKey: string;
  record?: {
    id?: unknown;
    ownerAgentKey?: unknown;
    createdBy?: unknown;
  } | null;
}): Array<{ type: "del"; key: string }> {
  const automationKey = args.automationKey.trim();
  if (!automationKey || !isAgentAutomationKey(automationKey)) return [];

  const userIdFromRecord = asTrimmedString(args.record?.createdBy);
  const userIdFromArg = asTrimmedString(args.userId);
  // agent-automation-{userId}-{automationId}; automationId is the final segment.
  const withoutPrefix = automationKey.startsWith(`${DataType.AGENT_AUTOMATION}-`)
    ? automationKey.slice(`${DataType.AGENT_AUTOMATION}-`.length)
    : "";
  const lastDash = withoutPrefix.lastIndexOf("-");
  const userIdFromKey =
    lastDash > 0 ? withoutPrefix.slice(0, lastDash) : "";
  const automationIdFromKey =
    lastDash > 0 ? withoutPrefix.slice(lastDash + 1) : "";

  const userId = userIdFromArg || userIdFromRecord || userIdFromKey;
  const automationId =
    asOptionalTrimmedString(args.record?.id) || automationIdFromKey;
  const ownerAgentKey = asTrimmedString(args.record?.ownerAgentKey);

  if (!userId || !automationId || !ownerAgentKey) return [];

  return [
    {
      type: "del",
      key: createAgentAutomationOwnerIndexKey(userId, ownerAgentKey, automationId),
    },
  ];
}

/* ---- Billing budget (US-4.2) ---- */
export const createBudgetKey = (userId: string) =>
  createKey("budget", userId, "monthly");

/* ---- Notification ---- */
export const createNotificationKey = {
  single: (userId: string, notificationId: string) =>
    createKey(DataType.NOTIFICATION, userId, notificationId),
  rangeOfUser: (userId: string) => ({
    start: createKey(DataType.NOTIFICATION, userId, ""),
    end: createKey(DataType.NOTIFICATION, userId, "\uffff"),
  }),
};

export const emailKey = {
  create: (ownerId: string) => {
    const emailId = ulid();
    return { dbKey: createKey(DataType.EMAIL, ownerId, emailId), emailId };
  },
  single: (ownerId: string, emailId: string) =>
    createKey(DataType.EMAIL, ownerId, emailId),
  rangeOfOwner: (ownerId: string) => ({
    start: createKey(DataType.EMAIL, ownerId, ""),
    end: createKey(DataType.EMAIL, ownerId, "\uffff"),
  }),
};


/**
 * 某个对话下所有消息的 key 范围
 * 形如：DIALOG-{dialogId}-msg-{messageId}
 */

/* ---- Page ---- */
// TODO(keys): Page key 目前为 PAGE-{userId}-{pageId}，与 Dialog 一致，
//             后续如果有“空间 Space 维度”的独立前缀，可以评估是否要引入 spaceId。
export const createPageKey = {
  create: (userId: string) => {
    const id = ulid();
    return { dbKey: createKey(DataType.DOC, userId, id), id };
  },
  rangeOfUser: (userId: string) => ({
    start: createKey(DataType.DOC, userId, ""),
    end: createKey(DataType.DOC, userId, "\uffff"),
  }),
};

/* ---- Agent ---- */
// 仅使用 DataType.AGENT ("agent") 前缀。
export const createAgentKey = {
  private: curry2((userId: string, agentId: string) =>
    createKey(DataType.AGENT, userId, agentId)
  ),
  public: (agentId: string) => createKey(DataType.AGENT, "pub", agentId),
  rangeOfUser: (userId: string) => ({
    start: createKey(DataType.AGENT, userId, ""),
    end: createKey(DataType.AGENT, userId, "\uffff"),
  }),
};

/**
 * 公开 Agent 列表范围：agent-pub-{id}
 */
export const pubAgentKeys = {
  single: (agentId: string) => createAgentKey.public(agentId),
  list: () => ({
    start: createKey(DataType.AGENT, "pub", ""),
    end: createKey(DataType.AGENT, "pub", "\uffff"),
  }),
  allPublicRanges: () => [
    {
      start: createKey(DataType.AGENT, "pub", ""),
      end: createKey(DataType.AGENT, "pub", "\uffff"),
    },
  ],
};

/**
 * Agent 凭证授权（Grant）键
 *
 * 显式授权表项（点对点授权）：
 *   key: grant-agent-{ownerUserId}-{agentId}-{granteeUserId}
 *
 * key 结构中 ownerUserId 必须位于 agentId 与 granteeUserId 之前，
 * 确保 resolveKeyOwnerId 解析结果为 ownerUserId，且天然通过写鉴权校验。
 */
export const createAgentGrantKey = {
  single: (ownerUserId: string, agentId: string, granteeUserId: string) =>
    createKey("grant", "agent", ownerUserId, agentId, granteeUserId),
  rangeOfAgent: (ownerUserId: string, agentId: string) => ({
    start: createKey("grant", "agent", ownerUserId, agentId, ""),
    end: createKey("grant", "agent", ownerUserId, agentId, "\uffff"),
  }),
};

/* ---- Share (re-exported from share/keys) ---- */



/* --------------------------------------------------------------------------
 * 3. 收藏（Favorite）相关键 —— 显式区分 id / key
 * ------------------------------------------------------------------------*/

const FAV_PREFIX = "fav";

// 类型区分：AgentId 是“逻辑 ID”，AgentKey 是“存储键 / dbKey”
export type AgentId = string;
export type AgentKey = string;
// TODO(keys): 将来如果 Page/File 也有单独逻辑 ID，可以在这里增加 PageId/FileId 类型。

/**
 * 收藏关系：
 *
 * 当前实际使用的是「按 agentKey 存」的版本（byKey）：
 *   - Agent：fav-agent-key-{userId}-{agentKey}
 *   - Page ：fav-page-key-{userId}-{pageKey}
 *
 * 预留了一套「按逻辑 ID 存」的前缀（byId），将来如果有更抽象的逻辑 ID，可以切换到该版本。
 */
export const createFavoriteKey = {
  /* ---------- Agent 收藏（按 agentKey 存，当前使用） ---------- */

  /**
   * 某个用户收藏了某个 Agent 实例（用完整的 agentKey/dbKey）
   * key: fav-agent-key-{userId}-{agentKey}
   */
  agentByKey: (userId: string, agentKey: AgentKey) =>
    createKey(FAV_PREFIX, "agent", "key", userId, agentKey),

  /**
   * 查询某用户收藏的所有 Agent（基于 agentKey 版本）
   * 范围: [fav-agent-key-{userId}-, fav-agent-key-{userId}-\uffff]
   */
  agentKeyRangeOfUser: (userId: string) => ({
    start: createKey(FAV_PREFIX, "agent", "key", userId, ""),
    end: createKey(FAV_PREFIX, "agent", "key", userId, "\uffff"),
  }),

  userRangeOfAgentKey: (agentKey: AgentKey) => ({
    start: createKey(FAV_PREFIX, "agent", "key", "by-agent", agentKey, ""),
    end: createKey(FAV_PREFIX, "agent", "key", "by-agent", agentKey, "\uffff"),
  }),
  agentByKeyReverse: (agentKey: AgentKey, userId: string) =>
    createKey(FAV_PREFIX, "agent", "key", "by-agent", agentKey, userId),

  /* ---------- Agent 收藏（按 agentId 存，预留，将来可用） ---------- */

  /**
   * 某个用户收藏了某个逻辑 AgentId（当前未使用，预留）
   * key: fav-agent-id-{userId}-{agentId}
   */
  agentById: (userId: string, agentId: AgentId) =>
    createKey(FAV_PREFIX, "agent", "id", userId, agentId),

  /** 查询某用户收藏的所有 AgentId（预留） */
  agentIdRangeOfUser: (userId: string) => ({
    start: createKey(FAV_PREFIX, "agent", "id", userId, ""),
    end: createKey(FAV_PREFIX, "agent", "id", userId, "\uffff"),
  }),

  userRangeOfAgentId: (agentId: AgentId) => ({
    start: createKey(FAV_PREFIX, "agent", "id", "by-agent", agentId, ""),
    end: createKey(FAV_PREFIX, "agent", "id", "by-agent", agentId, "\uffff"),
  }),
  agentByIdReverse: (agentId: AgentId, userId: string) =>
    createKey(FAV_PREFIX, "agent", "id", "by-agent", agentId, userId),

  /* ---------- Page 收藏（同样区分 key / id，当前可以只用 byKey） ---------- */

  // Page byKey: fav-page-key-{userId}-{pageKey}
  pageByKey: (userId: string, pageKey: string) =>
    createKey(FAV_PREFIX, "page", "key", userId, pageKey),

  pageKeyRangeOfUser: (userId: string) => ({
    start: createKey(FAV_PREFIX, "page", "key", userId, ""),
    end: createKey(FAV_PREFIX, "page", "key", userId, "\uffff"),
  }),

  userRangeOfPageKey: (pageKey: string) => ({
    start: createKey(FAV_PREFIX, "page", "key", "by-page", pageKey, ""),
    end: createKey(FAV_PREFIX, "page", "key", "by-page", pageKey, "\uffff"),
  }),
  pageByKeyReverse: (pageKey: string, userId: string) =>
    createKey(FAV_PREFIX, "page", "key", "by-page", pageKey, userId),

  // Page byId（预留）
  pageById: (userId: string, pageId: string) =>
    createKey(FAV_PREFIX, "page", "id", userId, pageId),

  pageIdRangeOfUser: (userId: string) => ({
    start: createKey(FAV_PREFIX, "page", "id", userId, ""),
    end: createKey(FAV_PREFIX, "page", "id", userId, "\uffff"),
  }),

  userRangeOfPageId: (pageId: string) => ({
    start: createKey(FAV_PREFIX, "page", "id", "by-page", pageId, ""),
    end: createKey(FAV_PREFIX, "page", "id", "by-page", pageId, "\uffff"),
  }),

  pageByIdReverse: (pageId: string, userId: string) =>
    createKey(FAV_PREFIX, "page", "id", "by-page", pageId, userId),

  /** 从 dbKey 中解析出目标标识符 (agentKey/agentId/pageKey/pageId) */
  getIdentifierFromKey: (key: string) => {
    const parts = key.split(SEPARATOR);
    // 结构: fav-{type}-{mode}-{userId}-{targetIdentifier...}
    return parts.slice(4).join(SEPARATOR);
  },
};

/**
 * 收藏统计：
 * - Agent byKey：fav-agent-count-key-{agentKey}（当前实际使用）
 * - Agent byId ：fav-agent-count-id-{agentId}（预留）
 * - Page 同理
 */
export const createFavoriteStatsKey = {
  // 被多少人收藏的 Agent（按 agentKey 统计，当前实际使用）
  agentByKey: (agentKey: AgentKey) =>
    createKey(FAV_PREFIX, "agent-count", "key", agentKey),

  // 预留：按逻辑 AgentId 统计
  agentById: (agentId: AgentId) =>
    createKey(FAV_PREFIX, "agent-count", "id", agentId),

  // Page：按 pageKey 统计（预留）
  pageByKey: (pageKey: string) =>
    createKey(FAV_PREFIX, "page-count", "key", pageKey),

  pageById: (pageId: string) =>
    createKey(FAV_PREFIX, "page-count", "id", pageId),
};


export const jobKey = {
  create: (tenantId: string, jobId?: string) => {
    const id = jobId || ulid();
    const dbKey = createKey("job", tenantId, id);
    return { dbKey, id };
  },
  single: (tenantId: string, jobId: string) =>
    createKey("job", tenantId, jobId),
  rangeOfTenant: (tenantId: string) => {
    const start = createKey("job", tenantId, "");
    return { start, end: start + "\uffff" };
  },
};

/* --------------------------------------------------------------------------
 * 4. 文件（Blob / File / Stats）相关 key
 * ------------------------------------------------------------------------*/

/**
 * Blob 主记录：
 *   blob-{sha256}
 *
 * 说明：
 * - 以 sha256 唯一标识物理内容
 * - 用于查重和 refCount 管理
 */
export const blobKey = (sha256: string): string => createKey("blob", sha256);

/**
 * File 主记录：
 *   file-{tenantId}-{fileId}
 *
 * 说明：
 * - tenantId 在前，便于按租户范围扫描 / 清理
 * - fileId 通常为 ulid
 */
export const fileKey = {
  single: (tenantId: string, fileId: string): string =>
    createKey("file", tenantId, fileId),

  rangeOfTenant: (tenantId: string): { start: string; end: string } => {
    const start = createKey("file", tenantId, "");
    return {
      start,
      end: start + "\uffff",
    };
  },
};

/**
 * File 反查索引：
 *   file-id-{fileId} -> { tenantId, fileId }
 *
 * 说明：
 * - 便于通过 fileId（URL 里只有这个）快速找到 tenant 维度的主记录
 * - 避免通过全库扫描来反查 tenantId
 */
export const fileIdIndexKey = (fileId: string): string =>
  createKey("file", "id", fileId);

/** 从 fileKey 中解析出 fileId */
export const getFileIdFromKey = (key: string) => {
  const parts = key.split(SEPARATOR);
  return parts[2]; // file-{userId}-{fileId}
};


/**
 * 文件统计：
 *
 * - 按租户 + 日：
 *   file-stat-tenant-{tenantId}-{dateKey}
 *
 * - 按模型 + 日（AI 生成）：
 *   file-stat-model-{modelName}-{dateKey}
 *
 * 说明：
 * - 仅存聚合数字，不重复存 metadata
 * - dateKey 建议使用 "YYYYMMDD"
 */
export const fileStatKey = {
  tenantPerDay: (tenantId: string, dateKey: string): string =>
    createKey("file", "stat", "tenant", tenantId, dateKey),

  modelPerDay: (modelName: string, dateKey: string): string =>
    createKey("file", "stat", "model", modelName, dateKey),
};

export {
  buildDialogKey,
  parseDialogKey,
  isDialogKey,
  isDialogRecordKey,
  isDialogRecordKeyForId,
  createDialogKey,
  dialogMessageKey,
  createDialogMessageKeyAndId,
  dialogMessageRange,
  dialogMessagePrefix,
} from "./dialogKey";
