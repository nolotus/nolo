// database/client/db.ts
// Web 版数据库 - 零依赖 IndexedDB KV 适配器（与 browser-level@3 库名/编码 100% 兼容，
// 非浏览器测试环境自动回落到内存有序 KV 存储，不触盘、不依赖 level / classic-level）

import {
    createClientKvStore,
    IndexedDbKvStore,
    MemoryKvStore,
    type ClientKvStore,
    type IndexedDbKvStoreOptions,
    type KvBatchOperation,
    type KvIterator,
    type KvIteratorOptions,
    type KvStoreStatus,
    type KvSubIterator,
    type LevelNotFoundError,
} from "./indexedDbKvStore";

export {
    createClientKvStore,
    IndexedDbKvStore,
    MemoryKvStore,
    type ClientKvStore,
    type IndexedDbKvStoreOptions,
    type KvBatchOperation,
    type KvIterator,
    type KvIteratorOptions,
    type KvStoreStatus,
    type KvSubIterator,
    type LevelNotFoundError,
};

// 数据库单例
let dbInstance: ClientKvStore<any> | null = null;

/**
 * 数据库位置。
 *
 * 浏览器里 `"nolo"` 映射到 IndexedDB 库名 `level-js-nolo` / objectStore `nolo`
 * （与原 browser-level@3 完全一致，零迁移成本）。
 * 非浏览器测试环境（`typeof indexedDB === "undefined"`）自动使用 `MemoryKvStore`，
 * 不触盘也不依赖 `classic-level`；保留 `NOLO_LOCAL_DB_PATH` 读取仅用于保持位置名一致。
 */
const resolveLocalDbLocation = (): string => {
    // ⚠️ 浏览器构建里没有 `process`（esbuild platform:browser 不注入 shim），而
    // `browserDb = getDb()` 在**模块加载时**就会跑。所以必须先判 `process` 存在性。
    if (typeof process === "undefined" || !process.env) return "nolo";
    return process.env.NOLO_LOCAL_DB_PATH?.trim() || "nolo";
};

/**
 * 获取或创建数据库实例
 */
export function getDb(): ClientKvStore<any> {
    if (!dbInstance) {
        dbInstance = createClientKvStore(resolveLocalDbLocation());
    }
    return dbInstance;
}

/**
 * 创建数据库实例（用于 store 初始化）
 */
export function createDb(): ClientKvStore<any> {
    return getDb();
}

/**
 * 关闭数据库
 */
export async function closeDb(): Promise<void> {
    if (dbInstance) {
        await dbInstance.close();
        dbInstance = null;
    }
}

/**
 * 关闭所有数据库（Web 版只有一个实例）
 */
export async function closeAllDatabases(): Promise<void> {
    await closeDb();
}

/**
 * 检查是否为 React Native 环境
 */
export const isNative = false;

// 导出数据库实例（兼容旧代码）
export const browserDb = getDb();

export default IndexedDbKvStore;
