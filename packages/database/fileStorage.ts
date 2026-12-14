// 文件路径: database/fileStorage.ts

import type { LocalBlobBinaryStore } from "./sync/clientBlobCache";

/**
 * 浏览器端文件存储（IndexedDB）
 *
 * 设计：
 * - 库名: "nolo-file-storage"
 * - 表名: "files"
 * - 主键: "id" (即 fileId / BlobId)
 *
 * 存储内容:
 * {
 *   id: string;         // fileId
 *   blob: Blob;         // 文件数据
 *   size: number;
 *   type: string;       // MIME
 *   createdAt: string;  // ISO 时间
 * }
 */

const DB_NAME = "nolo-file-storage";
const STORE_NAME = "files";
const DB_VERSION = 1;

export interface StoredFileRecord {
    id: string;
    blob: Blob;
    size: number;
    type: string;
    createdAt: string;
}

let dbPromise: Promise<IDBDatabase> | null = null;
let dbFactoryRef: IDBFactory | undefined;

const isClosedConnectionError = (err: unknown): boolean =>
    Boolean(
        err &&
            typeof err === "object" &&
            "name" in err &&
            (err as { name?: unknown }).name === "InvalidStateError"
    );

const openFileDb = (): Promise<IDBDatabase> => {
    if (typeof indexedDB === "undefined") {
        dbPromise = null;
        dbFactoryRef = undefined;
        console.warn(
            "[fileStorage] indexedDB is not available in this environment. File caching is disabled."
        );
        return Promise.reject(
            new Error("indexedDB is not available in this environment")
        );
    }

    if (dbPromise && dbFactoryRef === indexedDB) return dbPromise;

    let request: IDBOpenDBRequest;
    try {
        request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (err) {
        dbPromise = null;
        return Promise.reject(err);
    }

    dbFactoryRef = indexedDB;
    const currentPromise: Promise<IDBDatabase> = new Promise((resolve, reject) => {

        request.onerror = () => {
            console.error("[fileStorage] Failed to open IndexedDB:", request.error);
            if (dbPromise === currentPromise) dbPromise = null;
            reject(request.error ?? new Error("Failed to open IndexedDB"));
        };

        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
                const store = db.createObjectStore(STORE_NAME, {
                    keyPath: "id",
                });
                store.createIndex("createdAt", "createdAt", { unique: false });
            }
        };

        request.onsuccess = () => {
            const db = request.result;
            db.onversionchange = () => {
                db.close();
                if (dbPromise === currentPromise) dbPromise = null;
                console.warn(
                    "[fileStorage] IndexedDB version change detected, closing old connection."
                );
            };
            db.onclose = () => {
                if (dbPromise === currentPromise) dbPromise = null;
            };
            resolve(db);
        };
    });

    dbPromise = currentPromise;
    return currentPromise;
};

const openStoreTransaction = async (
    mode: IDBTransactionMode
): Promise<IDBTransaction> => {
    const currentDbPromise = openFileDb();
    const db = await currentDbPromise;
    try {
        return db.transaction(STORE_NAME, mode);
    } catch (err) {
        if (!isClosedConnectionError(err)) throw err;
        // Browser may close idle IndexedDB connections without firing onclose.
        // Drop only the stale handle we observed so concurrent callers share one reopen.
        if (dbPromise === currentDbPromise) {
            dbPromise = null;
        }
        const reopened = await openFileDb();
        return reopened.transaction(STORE_NAME, mode);
    }
};

const awaitRequestAndTx = (
    request: IDBRequest,
    tx: IDBTransaction,
    options: {
        onSuccess?: () => void;
        onError?: (error: unknown) => void;
    } = {}
): Promise<void> => {
    const reqDone = new Promise<void>((resolve, reject) => {
        request.onsuccess = () => {
            options.onSuccess?.();
            resolve();
        };
        request.onerror = () => {
            const err = request.error ?? new Error("IndexedDB request failed");
            options.onError?.(err);
            reject(err);
        };
    });

    const txDone = new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
        tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
    });

    return Promise.all([reqDone, txDone]).then(() => undefined);
};

/**
 * 将文件 (File/Blob) 存入 IndexedDB
 * - key = fileId
 */
export const saveFileToIndexedDb = async (
    fileId: string,
    file: File | Blob
): Promise<void> => {
    try {
        const tx = await openStoreTransaction("readwrite");
        const store = tx.objectStore(STORE_NAME);

        const blob = file instanceof Blob ? file : new Blob([file]);

        const record: StoredFileRecord = {
            id: fileId,
            blob,
            size: blob.size,
            type: blob.type || "application/octet-stream",
            createdAt: new Date().toISOString(),
        };

        const request = store.put(record);
        await awaitRequestAndTx(request, tx, {
            onSuccess: () => {
                console.debug(
                    "[fileStorage] Saved file to IndexedDB:",
                    fileId,
                    "size=",
                    record.size,
                    "type=",
                    record.type
                );
            },
            onError: (err) => {
                console.error(
                    "[fileStorage] Failed to save file to IndexedDB:",
                    fileId,
                    err
                );
            },
        });
    } catch (err) {
        console.warn(
            "[fileStorage] saveFileToIndexedDb error (non-fatal, caching disabled for this file):",
            err
        );
    }
};

/**
 * 从 IndexedDB 中读取文件
 * - key = fileId
 */
export const loadFileFromIndexedDb = async (
    fileId: string
): Promise<StoredFileRecord | null> => {
    try {
        const tx = await openStoreTransaction("readonly");
        const store = tx.objectStore(STORE_NAME);

        const request = store.get(fileId);

        const record = await new Promise<StoredFileRecord | null>(
            (resolve, reject) => {
                request.onsuccess = () => {
                    const result = request.result as StoredFileRecord | undefined;
                    if (result) {
                        console.debug(
                            "[fileStorage] Loaded file from IndexedDB:",
                            fileId,
                            "size=",
                            result.size,
                            "type=",
                            result.type
                        );
                    } else {
                        console.debug(
                            "[fileStorage] No local file found in IndexedDB for id:",
                            fileId
                        );
                    }
                    resolve(result ?? null);
                };
                request.onerror = () => {
                    const err = request.error ?? new Error("IndexedDB read failed");
                    console.error(
                        "[fileStorage] Failed to load file from IndexedDB:",
                        fileId,
                        err
                    );
                    reject(err);
                };
            }
        );

        return record ?? null;
    } catch (err) {
        console.warn(
            "[fileStorage] loadFileFromIndexedDb error, treat as cache miss:",
            err
        );
        return null;
    }
};

/**
 * 从 IndexedDB 中删除文件
 * - key = fileId
 */
export const deleteFileFromIndexedDb = async (fileId: string): Promise<void> => {
    try {
        const tx = await openStoreTransaction("readwrite");
        const store = tx.objectStore(STORE_NAME);

        const request = store.delete(fileId);
        await awaitRequestAndTx(request, tx, {
            onSuccess: () => {
                console.debug("[fileStorage] Deleted file from IndexedDB:", fileId);
            },
            onError: (err) => {
                console.error(
                    "[fileStorage] Failed to delete file from IndexedDB:",
                    fileId,
                    err
                );
            },
        });
    } catch (err) {
        console.warn("[fileStorage] deleteFileFromIndexedDb error:", err);
    }
};

/**
 * 清空 IndexedDB 中所有本地缓存文件（登出 / 远程设备吊销时调用）
 * - 无 indexedDB 环境静默返回，不产生 unhandled rejection
 * - 非致命异常仅 warn 不抛错
 */
export const clearAllFilesFromIndexedDb = async (): Promise<void> => {
    if (typeof indexedDB === "undefined") {
        return;
    }
    try {
        const tx = await openStoreTransaction("readwrite");
        const store = tx.objectStore(STORE_NAME);

        const request = store.clear();
        await awaitRequestAndTx(request, tx, {
            onSuccess: () => {
                console.debug("[fileStorage] Cleared all files from IndexedDB");
            },
            onError: (err) => {
                console.error(
                    "[fileStorage] Failed to clear files from IndexedDB:",
                    err
                );
            },
        });
    } catch (err) {
        console.warn("[fileStorage] clearAllFilesFromIndexedDb error:", err);
    }
};

/**
 * 创建基于 IndexedDB fileStorage 的 LocalBlobBinaryStore 适配器，供 ClientBlobCache 使用
 */
export const createIndexedDbBlobBinaryStore = (): LocalBlobBinaryStore => ({
    async get(sha256: string): Promise<Uint8Array | null> {
        const record = await loadFileFromIndexedDb(sha256);
        if (!record?.blob) return null;
        const buf = await record.blob.arrayBuffer();
        return new Uint8Array(buf);
    },
    async put(sha256: string, data: Uint8Array): Promise<void> {
        const blob = new Blob([data.slice()], { type: "application/octet-stream" });
        await saveFileToIndexedDb(sha256, blob);
    },
    async deleteLocal(sha256: string): Promise<void> {
        await deleteFileFromIndexedDb(sha256);
    },
});