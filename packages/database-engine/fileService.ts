// 文件路径: database/server/fileService.ts

import path from "path";
import { ulid } from "ulid";
import { KeyedAsyncLock } from "core/boundedMap";
import { asOptionalTrimmedString } from "core/optionalString";
import serverDb from "./db";
import type { AuthorityBatchOperation } from "./authorityStoreTypes";
import { blobKey, fileKey, fileIdIndexKey, fileStatKey } from "core/db/keys";
import { isLevelNotFoundError } from "core/db/levelNotFoundError";
import { buildTombstoneRecord, isTombstoneRecord } from "core/db/tombstones";
import { DataType } from "create/types";
import {
    BlobNotFoundError,
    BlobStorageRegistry,
    DEFAULT_LOCAL_PROFILE_ID,
    DEFAULT_LOCAL_STORAGE_DOMAIN,
    LocalFsBlobAdapter,
    canonicalizeLocalDir,
    computeLegacyLexicalLocalFsPhysicalLocationId,
    createBlobStorageRegistryFromEnv,
    encodeStorageDomainSegment,
    isBlobNotFoundError,
    isStrongBlobEtag,
    isUniqueBlobVersionId,
    type BlobByteRange,
    type BlobStorageAdapter,
    type BlobStorageDriver,
} from "./blobStorageAdapter";

const UPLOAD_DIR =
    process.env.NOLO_UPLOAD_DIR?.trim() ||
    (process.env.NOLO_DATA_DIR?.trim()
        ? path.join(process.env.NOLO_DATA_DIR.trim(), "uploads")
        : path.join(process.cwd(), "data", "uploads"));

const defaultLocalAdapter = new LocalFsBlobAdapter({
    profileId: DEFAULT_LOCAL_PROFILE_ID,
    baseDir: UPLOAD_DIR,
});

const blobStorageRegistry: BlobStorageRegistry = createBlobStorageRegistryFromEnv(
    process.env,
    defaultLocalAdapter
);

export const getBlobStorageRegistry = (): BlobStorageRegistry => blobStorageRegistry;

export const registerBlobStorageAdapter = (
    adapter: BlobStorageAdapter,
    options?: { setDefault?: boolean }
): void => {
    blobStorageRegistry.register(adapter, options);
};

export const setDefaultBlobStorageProfile = (profileId: string): void => {
    blobStorageRegistry.setDefaultProfile(profileId);
};

export const resetBlobStorageRegistry = (): void => {
    blobStorageRegistry.resetToLocalDefault();
};

type JsonRecord = Record<string, any>;

export type BlobOrigin = "nolo-managed" | "external-ref";

export interface BlobRecord {
    sha256: string;
    path: string;
    size: number;
    mimeType: string;
    refCount: number;
    createdAt: string;
    /** Storage profile ID; omitted on legacy Local FS records (always resolves to Local FS). */
    storageProfileId?: string;
    /** Storage driver used to persist this blob; omitted on legacy Local FS records. */
    storageDriver?: BlobStorageDriver;
    /** Physical location bound at creation; never inferred for historical remote rows. */
    physicalLocationId?: string;
    /** Physical object key within the storage adapter (for S3/R2, strictly under objectPrefix). */
    objectKey?: string;
    /** Strong validator from our conditional PUT response, never adopted from HEAD. */
    objectEtag?: string;
    /** Unique version from our PUT response, independent of the content ETag. */
    objectVersionId?: string;
    /** Logical deduplication and security isolation domain. */
    storageDomain?: string;
    /** Provenance marker: only "nolo-managed" (or legacy omitted) blobs may be physically deleted. */
    origin?: BlobOrigin;
    /** Durable intent set at zero refs before any physical delete, including Local FS. */
    pendingRemoteDelete?: boolean;
    /** Last physical deletion failure for diagnostics; not part of the intent. */
    lastDeleteError?: string;
    /** null = provably unsent; absent on older intents = unknown. */
    deleteAttemptedAt?: string | null;
    manualReconcileRequired?: boolean;
    /** Compatibility with previous pending records. */
    deleteNeedsManualReview?: boolean;
}

/**
 * 文件元数据（服务器端）
 *
 * 注意：
 * - File 自己在 LevelDB 中的主键是 file-{tenantId}-{fileId}，和 ownerDbKey 无关。
 * - ownerDbKey 表示“这个文件属于哪条业务记录”，例如某个 profile/page 的 dbKey。
 */
export interface FileMetadata {
    id: string;
    tenantId: string;
    sha256: string;
    size: number;
    mimeType: string;
    filePath: string;

    originalName: string;

    // 归属信息
    ownerType?: string; // "user" | "space" | "system" | ...
    ownerId?: string;
    uploadedBy?: string;

    /**
     * 指向业务记录的主键（例如 profile/page 等的 dbKey），
     * 不是 File 自己在 LevelDB 中的主键。
     */
    ownerDbKey?: string;

    tags?: string[];

    // AI 信息
    source?: string; // "user-upload" | "ai-generated" | "system" | ...
    model?: string;
    prompt?: string;

    // 生命周期
    createdAt: string;
    deletedAt?: string;

    // 存储定位（可选，缺省按 legacy Local FS 兼容解析）
    storageProfileId?: string;
    storageDriver?: BlobStorageDriver;
    storageDomain?: string;
    objectKey?: string;
    blobOrigin?: BlobOrigin;

    // 去重 / 变体等预留
    duplicateOf?: string;
    variants?: {
        thumb?: string;
        medium?: string;
        origin?: string;
        [key: string]: string | undefined;
    };

    // 允许扩展
    [key: string]: any;
}

export interface SaveFileOptions {
    tenantId: string;

    originalName: string;
    mimeType?: string;

    ownerType?: string;
    ownerId?: string;
    uploadedBy?: string;

    /**
     * 业务记录的 dbKey，例如 createUserKey.profile(userId)、
     * PAGE-... / DIALOG-... 等。
     */
    ownerDbKey?: string;

    source?: string;
    model?: string;
    prompt?: string;
    tags?: string[];

    /**
     * 客户端传来的原始 metadata（例如前端 uploadFileAction 生成的）
     * 服务端会以自己计算的 sha256/size/filePath/createdAt 覆盖同名字段。
     * 若其中有 dbKey，则会映射为 ownerDbKey 并删除 dbKey 字段。
     */
    clientMetadata?: JsonRecord | null;

    /**
     * 若客户端已经生成了全局唯一 ID（例如前端 ulid()），可以传入，
     * 服务端则不再重新生成。
     */
    clientProvidedId?: string;

    /** Explicit physical file record key; when provided, client metadata cannot override it. */
    mainKeyOverride?: string;

    /** Trusted server callers only: publish related records with the file and its ID index. */
    publicationOps?: (fileId: string, metadata: FileMetadata) => AuthorityBatchOperation[];

    /** Optional explicit storage profile ID (defaults to registry default adapter). */
    storageProfileId?: string;

    /** Optional explicit deduplication/isolation domain. */
    storageDomain?: string;
}

export type DecrementBlobStatus =
    | "not-found"
    | "decremented"
    | "deleted"
    | "pending-remote-delete"
    | "external-ref-retained";

export interface DecrementBlobResult {
    status: DecrementBlobStatus;
    refCount: number;
    blobKey: string;
    error?: string;
}

/**
 * 租户 ID 兜底：避免出现空字符串
 */
const normalizeTenantId = (tenantId?: string): string =>
    asOptionalTrimmedString(tenantId) ?? "default";

/**
 * 使用 Bun.CryptoHasher 计算 sha256
 */
const calculateSha256 = (buffer: Buffer | Uint8Array): string => {
    const hasher = new Bun.CryptoHasher("sha256");
    hasher.update(buffer);
    return hasher.digest("hex");
};

const sanitizeErrorMessage = (err: unknown): string => {
    const raw = err instanceof Error ? err.message : String(err);
    return raw.slice(0, 300);
};

/**
 * Computes the LevelDB key for a BlobRecord scoped by `(storageDomain, sha256)`.
 * Preserves exact legacy `blob-{sha256}` key for the default Local FS domain.
 */
export const scopedBlobKey = (storageDomain: string | undefined, sha256: string): string => {
    const normalized = storageDomain?.trim();
    if (!normalized || normalized === DEFAULT_LOCAL_STORAGE_DOMAIN) {
        return blobKey(sha256);
    }
    return `blob-domain-${encodeStorageDomainSegment(normalized)}-${sha256}`;
};

const resolveWriteStorageDomain = (
    adapter: BlobStorageAdapter,
    tenantId: string,
    explicitDomain?: string
): string => {
    const trimmed = explicitDomain?.trim();
    if (trimmed) return trimmed;
    if (adapter.driver === "local-fs" && adapter.profileId === DEFAULT_LOCAL_PROFILE_ID) {
        return DEFAULT_LOCAL_STORAGE_DOMAIN;
    }
    return `${adapter.profileId}:${tenantId}`;
};

const formatBlobDisplayPath = (adapter: BlobStorageAdapter, objectKey: string): string => {
    if (adapter instanceof LocalFsBlobAdapter) {
        return adapter.resolvePath(objectKey);
    }
    return `${adapter.driver}://${adapter.profileId}/${objectKey}`;
};

/**
 * Resolves the storage adapter for an existing BlobRecord.
 * Legacy records without `storageProfileId` ALWAYS resolve to Local FS,
 * even after the default write provider changes to S3/R2.
 */
const resolveAdapterForBlobRecord = (
    record?: Pick<BlobRecord, "storageProfileId"> | null,
    registry: BlobStorageRegistry = blobStorageRegistry
): BlobStorageAdapter => {
    if (!record?.storageProfileId) {
        return registry.getLocalAdapter();
    }
    return registry.getAdapter(record.storageProfileId);
};

const LEGACY_RELEASE_UPLOADS_DIR_RE = /(?:^|\/)(?:nolo-releases\/[^/]+|nolo-current)\/data\/uploads$/;
const UPLOADS_SUFFIX_RE = /(?:^|\/)data\/uploads$/;

function isUnboundLegacyLocalBlob(record: BlobRecord): boolean {
    return record.physicalLocationId === undefined
        && (record.storageProfileId === undefined || record.storageProfileId === DEFAULT_LOCAL_PROFILE_ID)
        && (record.storageDriver === undefined || record.storageDriver === "local-fs");
}

/**
 * Compatibility for `local-default` records created before `LocalFsBlobAdapter.physicalLocationId()`
 * resolved symlinks via `realpathSync`: those records hashed the lexical release symlink path
 * (e.g. `.../nolo-releases/<sha>/data/uploads`) instead of the shared physical `data/uploads` dir.
 */
function isLegacySymlinkBoundLocalDefaultBlob(
    record: BlobRecord,
    adapter: BlobStorageAdapter
): boolean {
    if (
        !(adapter instanceof LocalFsBlobAdapter)
        || adapter.driver !== "local-fs"
        || adapter.profileId !== DEFAULT_LOCAL_PROFILE_ID
        || (record.storageProfileId !== undefined && record.storageProfileId !== DEFAULT_LOCAL_PROFILE_ID)
        || (record.storageDriver !== undefined && record.storageDriver !== "local-fs")
        || typeof record.physicalLocationId !== "string"
        || typeof record.path !== "string"
        || !record.path
    ) {
        return false;
    }

    const objectKey = record.objectKey ?? adapter.buildObjectKey(record.sha256, record.storageDomain);
    const suffix = path.sep + objectKey.split("/").join(path.sep);
    if (!record.path.endsWith(suffix)) {
        return false;
    }
    const recordedBaseDir = record.path.slice(0, record.path.length - suffix.length);
    if (!recordedBaseDir || !path.isAbsolute(recordedBaseDir)) {
        return false;
    }

    if (record.physicalLocationId !== computeLegacyLexicalLocalFsPhysicalLocationId(recordedBaseDir)) {
        return false;
    }

    const currentCanonicalDir = canonicalizeLocalDir(adapter.getBaseDir());
    if (canonicalizeLocalDir(recordedBaseDir) === currentCanonicalDir) {
        return true;
    }

    const normalizedRecorded = recordedBaseDir.replace(/\\/g, "/");
    const normalizedCurrent = currentCanonicalDir.replace(/\\/g, "/");
    const normalizedRawCurrent = path.resolve(adapter.getBaseDir()).replace(/\\/g, "/");
    return LEGACY_RELEASE_UPLOADS_DIR_RE.test(normalizedRecorded)
        && (UPLOADS_SUFFIX_RE.test(normalizedCurrent) || UPLOADS_SUFFIX_RE.test(normalizedRawCurrent));
}

function assertBlobPhysicalLocation(record: BlobRecord, adapter: BlobStorageAdapter): void {
    const matches = record.physicalLocationId === adapter.physicalLocationId();
    const legacyLocal = (isUnboundLegacyLocalBlob(record) && adapter.driver === "local-fs"
        && adapter.profileId === DEFAULT_LOCAL_PROFILE_ID)
        || isLegacySymlinkBoundLocalDefaultBlob(record, adapter);
    if ((!matches && !legacyLocal) || (record.storageDriver && record.storageDriver !== adapter.driver)) {
        throw new Error("Blob physical storage location is missing or no longer matches the registered profile");
    }
}

async function createOwnedBlob(adapter: BlobStorageAdapter, key: string, bytes: Buffer, mimeType: string) {
    if (!adapter.putIfAbsent) throw new Error("Storage profile does not support conditional creation");
    const result = await adapter.putIfAbsent(key, bytes, { contentType: mimeType });
    if (result.status === "exists") {
        throw new Error("Untracked object already exists in the managed namespace (conditional creation conflict)");
    }
    return { objectEtag: result.etag, objectVersionId: result.objectVersionId };
}

/** Returns null only for an absent record. */
const dbGetOrNull = async <T = any>(key: string): Promise<T | null> => {
    try {
        const value = await serverDb.get(key);
        return (value ?? null) as T | null;
    } catch (err: any) {
        if (isLevelNotFoundError(err)) {
            return null;
        }
        throw err;
    }
};

/**
 * 今天的 dateKey: "YYYYMMDD"
 */
const getTodayDateKey = (): string => {
    const iso = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
    return iso.replace(/-/g, "");
};

/**
 * 更新按租户的日统计（最小版本）
 */
const updateTenantDailyStatsOnCreate = async (
    tenantId: string,
    size: number,
    isAi: boolean
): Promise<void> => {
    const dateKey = getTodayDateKey();
    const statKey = fileStatKey.tenantPerDay(tenantId, dateKey);

    const existing =
        (await dbGetOrNull<JsonRecord>(statKey)) ??
        ({
            tenantId,
            dateKey,
            filesCreated: 0,
            bytesAdded: 0,
            aiFilesCreated: 0,
        } satisfies JsonRecord);

    existing.filesCreated = (existing.filesCreated || 0) + 1;
    existing.bytesAdded = (existing.bytesAdded || 0) + size;
    if (isAi) {
        existing.aiFilesCreated = (existing.aiFilesCreated || 0) + 1;
    }

    await serverDb.put(statKey, existing);
};

/**
 * 更新按模型的日统计（仅对有 model 的记录）
 */
const updateModelDailyStatsOnCreate = async (
    modelName: string,
    size: number
): Promise<void> => {
    const dateKey = getTodayDateKey();
    const statKey = fileStatKey.modelPerDay(modelName, dateKey);

    const existing =
        (await dbGetOrNull<JsonRecord>(statKey)) ??
        ({
            modelName,
            dateKey,
            filesCreated: 0,
            bytesAdded: 0,
        } satisfies JsonRecord);

    existing.filesCreated = (existing.filesCreated || 0) + 1;
    existing.bytesAdded = (existing.bytesAdded || 0) + size;

    await serverDb.put(statKey, existing);
};

/**
 * 处理 Blob 记录（按 (storageDomain, sha256) 查重 + refCount）
 * 返回 BlobRecord（包含 path / size / mimeType / storage locator）
 */
const ensureBlobRecord = async (
    buffer: Buffer,
    mimeType: string,
    options?: {
        tenantId?: string;
        storageProfileId?: string;
        storageDomain?: string;
    }
): Promise<BlobRecord> => {
    const sha256 = calculateSha256(buffer);
    const tenantId = normalizeTenantId(options?.tenantId);
    const adapter = options?.storageProfileId
        ? blobStorageRegistry.getAdapter(options.storageProfileId)
        : blobStorageRegistry.getDefaultAdapter();
    const storageDomain = resolveWriteStorageDomain(adapter, tenantId, options?.storageDomain);
    const key = scopedBlobKey(storageDomain, sha256);

    return blobLocks.runExclusive(key, async () => {
        const existing = await dbGetOrNull<BlobRecord>(key);
        if (existing) {
            const existingAdapter = resolveAdapterForBlobRecord(existing);
            const expectedSize = buffer.byteLength;
            const objectKey = existingAdapter.buildObjectKey(sha256, existing.storageDomain ?? storageDomain);
            if (existing.sha256 !== sha256 || scopedBlobKey(existing.storageDomain, sha256) !== key
                || existing.origin === "external-ref" || (existing.objectKey !== undefined && existing.objectKey !== objectKey)
                || (existingAdapter.driver !== "local-fs" && existing.origin !== "nolo-managed")) {
                throw new Error("Existing blob is not managed by this storage domain");
            }

            assertBlobPhysicalLocation(existing, existingAdapter);
            let identity = { objectEtag: existing.objectEtag, objectVersionId: existing.objectVersionId };
            const stats = await existingAdapter.stat(objectKey);
            if (!stats) {
                identity = await createOwnedBlob(existingAdapter, objectKey, buffer, mimeType);
            } else {
                // Do not turn a replacement into one of our owned objects, even
                // if it happens to contain the same bytes.
                if (existingAdapter.driver !== "local-fs" && existing.pendingRemoteDelete
                    && (existing.deleteAttemptedAt !== null || existing.manualReconcileRequired || existing.deleteNeedsManualReview)) {
                    throw new Error("Pending remote deletion needs reconciliation before reusing this object");
                }
                const { objectEtag } = identity;
                if (objectEtag && stats.etag !== objectEtag && `"${stats.etag}"` !== objectEtag) {
                    throw new Error("Existing blob object ETag no longer matches the stored identity");
                }
                const bytes = await existingAdapter.read(objectKey);
                if (stats.size !== expectedSize || bytes.byteLength !== expectedSize || calculateSha256(bytes) !== sha256) {
                    throw new Error("Existing blob failed SHA256/size verification");
                }
            }

            const nextRefCount = existing.pendingRemoteDelete
                ? 1
                : (existing.refCount || 0) + 1;

            const updated: BlobRecord = {
                ...existing,
                path: formatBlobDisplayPath(existingAdapter, objectKey),
                size: expectedSize,
                refCount: nextRefCount,
                storageProfileId: existing.storageProfileId ?? existingAdapter.profileId,
                storageDriver: existing.storageDriver ?? existingAdapter.driver,
                physicalLocationId: existingAdapter.physicalLocationId(),
                ...identity,
                objectKey,
                storageDomain: existing.storageDomain ?? storageDomain,
                origin: existing.origin ?? "nolo-managed",
            };
            delete updated.pendingRemoteDelete;
            delete updated.lastDeleteError;
            delete updated.deleteNeedsManualReview;
            delete updated.deleteAttemptedAt;
            delete updated.manualReconcileRequired;
            await serverDb.put(key, updated);
            return updated;
        }

        // 新建 Blob
        const objectKey = adapter.buildObjectKey(sha256, storageDomain);
        const identity = await createOwnedBlob(adapter, objectKey, buffer, mimeType);

        const record: BlobRecord = {
            sha256,
            path: formatBlobDisplayPath(adapter, objectKey),
            size: buffer.byteLength,
            mimeType,
            refCount: 1,
            createdAt: new Date().toISOString(),
            storageProfileId: adapter.profileId,
            storageDriver: adapter.driver,
            physicalLocationId: adapter.physicalLocationId(),
            ...identity,
            objectKey,
            storageDomain,
            origin: "nolo-managed",
        };
        await serverDb.put(key, record);
        return record;
    });
};

class RemoteDeleteIdentityError extends Error {}

/** Under the blob lock, only run after the zero-ref intent is durable. */
const executePhysicalBlobDelete = async (existing: BlobRecord, dbKey: string): Promise<DecrementBlobResult> => {
    if (existing.origin === "external-ref" || !SHA256_HEX.test(existing.sha256)) {
        await serverDb.del(dbKey);
        return { status: "external-ref-retained", refCount: 0, blobKey: dbKey };
    }
    let intent = existing;
    let persistingAttempt = false;
    try {
        const adapter = resolveAdapterForBlobRecord(existing);
        assertBlobPhysicalLocation(existing, adapter);
        const objectKey = adapter.buildObjectKey(existing.sha256, existing.storageDomain);
        if (scopedBlobKey(existing.storageDomain, existing.sha256) !== dbKey
            || (existing.objectKey !== undefined && existing.objectKey !== objectKey)
            || (adapter.driver !== "local-fs" && existing.origin !== "nolo-managed")) {
            throw new Error("Blob delete refused: locator or provenance mismatch");
        }
        if (adapter.driver === "local-fs") {
            await adapter.delete(objectKey);
        } else {
            const version = existing.objectVersionId;
            const deleteVersion = isUniqueBlobVersionId(version) && adapter.deleteVersion
                ? () => adapter.deleteVersion!(objectKey, version)
                : undefined;
            if (!deleteVersion && existing.deleteAttemptedAt !== null) {
                throw new RemoteDeleteIdentityError("Remote delete may already have run; reconcile manually without a unique version delete");
            }
            if (!deleteVersion && (!isStrongBlobEtag(existing.objectEtag) || !adapter.deleteIfMatch)) {
                throw new RemoteDeleteIdentityError("Remote blob deletion needs manual review: no reliable object validator or conditional delete");
            }
            if (typeof existing.deleteAttemptedAt !== "string") {
                const attempted = { ...existing, deleteAttemptedAt: new Date().toISOString() };
                persistingAttempt = true;
                await serverDb.put(dbKey, attempted);
                persistingAttempt = false;
                intent = attempted;
            }
            if (deleteVersion) {
                await deleteVersion();
            } else {
                const result = await adapter.deleteIfMatch!(objectKey, existing.objectEtag!);
                if (result === "unsupported" || result === "mismatch") {
                    throw new RemoteDeleteIdentityError(`Remote conditional delete needs manual review: ${result}`);
                }
            }
        }
    } catch (err) {
        if (persistingAttempt) throw err; // No request was sent. Do not overwrite an ambiguous DB commit.
        // The intent was already persisted. Preserve it (and the original
        // fingerprint) even if this best-effort diagnostic write fails.
        const error = sanitizeErrorMessage(err);
        await serverDb.put(dbKey, {
            ...intent, lastDeleteError: error,
            ...(err instanceof RemoteDeleteIdentityError ? { manualReconcileRequired: true } : {}),
        }).catch(() => {});
        return { status: "pending-remote-delete", refCount: 0, blobKey: dbKey, error };
    }
    await serverDb.del(dbKey);
    return { status: "deleted", refCount: 0, blobKey: dbKey };
};

async function releaseBlobReference(
    sha256: string,
    storageDomain: string | undefined,
    relatedOps: AuthorityBatchOperation[] = [],
): Promise<DecrementBlobResult> {
    const key = scopedBlobKey(storageDomain, sha256);
    return blobLocks.runExclusive(key, async () => {
        const existing = await dbGetOrNull<BlobRecord>(key);
        if (!existing || existing.pendingRemoteDelete) {
            if (relatedOps.length) await serverDb.batch(relatedOps);
            return { status: existing ? "pending-remote-delete" : "not-found", refCount: 0, blobKey: key };
        }
        const refCount = Math.max(0, existing.refCount - 1);
        const updated: BlobRecord = refCount > 0
            ? { ...existing, refCount }
            : {
                ...existing, refCount: 0, pendingRemoteDelete: true, deleteAttemptedAt: null,
                ...(isUnboundLegacyLocalBlob(existing)
                    ? { physicalLocationId: blobStorageRegistry.getLocalAdapter().physicalLocationId() }
                    : {}),
            };
        await serverDb.batch([...relatedOps, { type: "put", key, value: updated }]);
        if (refCount > 0) return { status: "decremented", refCount, blobKey: key };
        return executePhysicalBlobDelete(updated, key);
    });
}

export const decrementBlobRefCount = (sha256: string, options?: { storageDomain?: string }) =>
    releaseBlobReference(sha256, options?.storageDomain);

/** Retry a durable zero-ref intent (remote or local) without decrementing again. */
export const retryPendingRemoteBlobDelete = async (
    sha256: string,
    options?: { storageDomain?: string },
): Promise<DecrementBlobResult> => {
    const key = scopedBlobKey(options?.storageDomain, sha256);
    return blobLocks.runExclusive(key, async () => {
        const existing = await dbGetOrNull<BlobRecord>(key);
        if (!existing) return { status: "not-found", refCount: 0, blobKey: key };
        if (!existing.pendingRemoteDelete || existing.refCount !== 0) {
            if (existing.pendingRemoteDelete && existing.refCount > 0) {
                const { pendingRemoteDelete: _pending, deleteAttemptedAt: _attempt, manualReconcileRequired: _reconcile,
                    deleteNeedsManualReview: _manual, lastDeleteError: _error, ...live } = existing;
                await serverDb.put(key, live);
            }
            return { status: "decremented", refCount: existing.refCount, blobKey: key };
        }
        if (existing.manualReconcileRequired || existing.deleteNeedsManualReview) {
            return { status: "pending-remote-delete", refCount: 0, blobKey: key, error: existing.lastDeleteError };
        }
        return executePhysicalBlobDelete(existing, key);
    });
};

/**
 * 保存二进制内容为 File（统一入口）
 */
export const saveBufferAsFile = async (
    buffer: Buffer,
    options: SaveFileOptions
): Promise<{ fileId: string; metadata: FileMetadata }> => {
    const tenantId = normalizeTenantId(options.tenantId);
    const mimeType = options.mimeType || "application/octet-stream";

    // 1) Blob 处理（查重 + refCount）
    const blob = await ensureBlobRecord(buffer, mimeType, {
        tenantId,
        storageProfileId: options.storageProfileId,
        storageDomain: options.storageDomain,
    });

    // 2) FileId
    const fileId = options.clientProvidedId || ulid();

    // 3) 处理 clientMetadata
    const clientMetaSanitized: JsonRecord = {
        ...(options.clientMetadata || {}),
    };
    const targetDbKey = options.mainKeyOverride ?? (options.ownerDbKey || clientMetaSanitized.dbKey);
    for (const serverOwnedField of [
        "dbKey",
        "id",
        "tenantId",
        "uploadedBy",
        "filePath",
        "sha256",
        "storageProfileId",
        "storageDriver",
        "storageDomain",
        "objectKey",
        "blobOrigin",
    ]) {
        delete clientMetaSanitized[serverOwnedField];
    }

    // 4) 组装 FileMetadata（以服务端字段覆盖 clientMetadata）
    const base: FileMetadata = {
        id: fileId,
        type: DataType.FILE,
        tenantId,
        sha256: blob.sha256,
        size: blob.size,
        // Space dedup shares bytes, not MIME: its entry and older sync clients
        // use this upload's type, not whichever type first created the blob.
        mimeType: options.ownerType === "space" || options.publicationOps ? mimeType : blob.mimeType,
        filePath: blob.path,

        originalName: options.originalName,

        ownerType: options.ownerType,
        ownerId: options.ownerId,
        uploadedBy: options.uploadedBy,

        ownerDbKey: options.ownerDbKey ?? clientMetaSanitized.ownerDbKey,
        tags: options.tags,

        source: options.source,
        model: options.model,
        prompt: options.prompt,

        createdAt: new Date().toISOString(),
        ...(blob.storageProfileId && blob.storageProfileId !== DEFAULT_LOCAL_PROFILE_ID
            ? {
                  storageProfileId: blob.storageProfileId,
                  storageDriver: blob.storageDriver,
                  storageDomain: blob.storageDomain,
                  objectKey: blob.objectKey,
                  blobOrigin: blob.origin,
              }
            : blob.storageDomain && blob.storageDomain !== DEFAULT_LOCAL_STORAGE_DOMAIN
              ? {
                    storageProfileId: blob.storageProfileId,
                    storageDriver: blob.storageDriver,
                    storageDomain: blob.storageDomain,
                    objectKey: blob.objectKey,
                    blobOrigin: blob.origin,
                }
              : {}),
    };

    const merged: FileMetadata = {
        ...clientMetaSanitized,
        ...base,
    };

    // 5) 写入 File 主记录
    // 如果 targetDbKey 符合 file- 规则，优先直接用（保持跨机一致性）
    const mainKey =
        targetDbKey && targetDbKey.startsWith("file-")
            ? targetDbKey
            : fileKey.single(tenantId, fileId);

    const record = { ...merged, dbKey: mainKey };
    const indexKey = fileIdIndexKey(fileId);
    const index = { tenantId, fileId, mainKey, createdAt: base.createdAt };
    if (options.publicationOps) {
        try {
            await serverDb.batch([
                { type: "put", key: mainKey, value: record },
                { type: "put", key: indexKey, value: index },
                ...options.publicationOps(fileId, record),
            ]);
        } catch (error) {
            await decrementBlobRefCount(blob.sha256, { storageDomain: blob.storageDomain }).catch(
                () => undefined
            );
            throw error;
        }
        // Stats are not part of publication and must not turn a durable commit into a failed response.
        await updateTenantDailyStatsOnCreate(tenantId, merged.size, merged.source === "ai-generated")
            .catch(() => console.warn("[fileService] publication stats update failed"));
    } else {
        await serverDb.put(mainKey, record);
        await serverDb.put(indexKey, index);
        await updateTenantDailyStatsOnCreate(tenantId, merged.size, merged.source === "ai-generated");
        if (merged.model) await updateModelDailyStatsOnCreate(merged.model, merged.size);
    }

    return { fileId, metadata: merged };
};

/**
 * 通过 fileId 查到 { tenantId, fileId, mainKey }
 */
const resolveTenantAndFileId = async (
    fileId: string
): Promise<{ tenantId: string; fileId: string; mainKey?: string } | null> => {
    const indexKey = fileIdIndexKey(fileId);
    const index = await dbGetOrNull<{ tenantId: string; fileId: string; mainKey?: string }>(
        indexKey
    );
    if (!index) return null;
    return { tenantId: index.tenantId, fileId: index.fileId, mainKey: index.mainKey };
};

export type LocalFileLookup =
    | { kind: "missing" }
    | { kind: "deleted" }
    | { kind: "found"; fileKey: string; metadata: FileMetadata };

const classifyLocalFile = (fileKey: string, metadata: FileMetadata | null): LocalFileLookup => {
    if (metadata === null) return { kind: "missing" };
    if (isTombstoneRecord(metadata)) return { kind: "deleted" };
    return { kind: "found", fileKey, metadata };
};

/** A direct key takes precedence over the ID index, including on deletion. */
export async function lookupLocalFileById(fileId: string): Promise<LocalFileLookup> {
    if (fileId.startsWith("file-")) {
        const direct = classifyLocalFile(fileId, await dbGetOrNull<FileMetadata>(fileId));
        if (direct.kind !== "missing") return direct;
    }

    const index = await resolveTenantAndFileId(fileId);
    if (!index) return { kind: "missing" };
    const mainKey = index.mainKey || fileKey.single(index.tenantId, index.fileId);
    return classifyLocalFile(mainKey, await dbGetOrNull<FileMetadata>(mainKey));
}

export const getFileMetadataById = async (fileId: string): Promise<FileMetadata | null> => {
    const lookup = await lookupLocalFileById(fileId);
    return lookup.kind === "found" ? lookup.metadata : null;
};

export const hasFileTombstoneById = async (fileId: string): Promise<boolean> =>
    (await lookupLocalFileById(fileId)).kind === "deleted";

/**
 * tombstoneFileById 的进程内串行锁：防止并发调用同时观察到"活文件"、
 * 各自写 tombstone 并各减一次 blob refCount，导致共享 blob 被提前删除。
 * 与写入共用的锁仅在单实例内有效；多写入进程需要跨进程协调。
 */
const tombstoneLocks = new KeyedAsyncLock();
// 锁顺序固定为 fileId → blobKey：tombstone 先持有 fileId 锁再进入 blob 锁；
// 不允许任何路径持有 blob 锁后再获取 fileId 锁，避免锁顺序反转死锁。
// 与 tombstone 锁相同，进程内互斥依赖单实例部署。
const blobLocks = new KeyedAsyncLock();

export function getFileServiceLockCountsForTests(): {
    tombstoneLocks: number;
    blobLocks: number;
} {
    return {
        tombstoneLocks: tombstoneLocks.activeKeyCount,
        blobLocks: blobLocks.activeKeyCount,
    };
}

/**
 * 按 fileId 将文件标记为已删除（tombstone）。
 *
 * 用途：内容审核拦截已落盘文件时使用（例如生图机先上传、服务端审核后
 * 判定违规的图片）。写 tombstone 后 getFileMetadataById / getFileContentById
 * 均返回 null，文件不再可读；blob 引用计数减一，归零时物理清除。
 *
 * 只做"不可访问"语义，不删除 fileId 索引（保留审计线索，与仓库既有
 * tombstone 语义一致）。返回 false 表示文件不存在或已是 tombstone。
 * 并发调用按 fileId 串行化，保证只有首个成功者释放 blob 引用。
 */
export const tombstoneFileById = async (
    fileId: string,
    options?: { removeFileIdIndex?: boolean },
): Promise<boolean> => {
    if (!fileId?.trim()) return false;
    const lookup = await lookupLocalFileById(fileId);
    if (lookup.kind !== "found") return false;
    const { fileKey: mainKey } = lookup;
    return tombstoneLocks.runExclusive(mainKey, async () => {
        const metadata = await dbGetOrNull<FileMetadata>(mainKey);
        if (!metadata || isTombstoneRecord(metadata)) return false;

        const ops: AuthorityBatchOperation[] = [{
            type: "put", key: mainKey, value: buildTombstoneRecord(metadata, new Date().toISOString()),
        }];
        if (options?.removeFileIdIndex && metadata.id) {
            const index = await resolveTenantAndFileId(metadata.id);
            const indexTarget = index && (index.mainKey || fileKey.single(index.tenantId, index.fileId));
            if (indexTarget === mainKey) ops.push({ type: "del", key: fileIdIndexKey(metadata.id) });
        }
        if (metadata.sha256) await releaseBlobReference(metadata.sha256, metadata.storageDomain, ops);
        else await serverDb.batch(ops);
        return true;
    });
};

export const SHA256_HEX = /^[a-f0-9]{64}$/;

/**
 * 校验 sha256 格式
 */
export function assertValidSha256(sha256: unknown): asserts sha256 is string {
    if (typeof sha256 !== "string" || !SHA256_HEX.test(sha256)) {
        throw new Error("Invalid sha256");
    }
}

export const getBlobPathBySha256 = (sha256: string): string => {
    assertValidSha256(sha256);
    return path.join(UPLOAD_DIR, sha256);
};

interface ResolvedBlobLocation {
    adapter: BlobStorageAdapter;
    objectKey: string;
    blobRecord: BlobRecord | null;
}

const resolveBlobLocationForMetadata = async (
    metadata: Pick<FileMetadata, "sha256" | "storageProfileId" | "storageDomain" | "objectKey">
): Promise<ResolvedBlobLocation> => {
    assertValidSha256(metadata.sha256);
    const dbKey = scopedBlobKey(metadata.storageDomain, metadata.sha256);
    const blobRecord = await dbGetOrNull<BlobRecord>(dbKey);

    // Legacy records had no profile. A non-local file must resolve through a
    // server-owned BlobRecord; never trust a free-form FileMetadata locator.
    if (!blobRecord && (metadata.storageProfileId || metadata.storageDomain || metadata.objectKey)) {
        throw new BlobNotFoundError("Managed blob record is missing");
    }
    if (blobRecord?.pendingRemoteDelete) throw new BlobNotFoundError("Managed blob is pending deletion");
    const profileId = blobRecord?.storageProfileId;
    const adapter = profileId
        ? blobStorageRegistry.getAdapter(profileId)
        : blobStorageRegistry.getLocalAdapter();

    if (blobRecord) assertBlobPhysicalLocation(blobRecord, adapter);

    const objectKey =
        blobRecord?.objectKey ??
        adapter.buildObjectKey(metadata.sha256, blobRecord?.storageDomain ?? metadata.storageDomain);

    return { adapter, objectKey, blobRecord };
};

/**
 * 通过 fileId 获取文件内容（二进制）+ Metadata
 */
export const getFileContentById = async (
    fileId: string
): Promise<{ buffer: Buffer; metadata: FileMetadata }> => {
    const metadata = await getFileMetadataById(fileId);
    if (!metadata) {
        throw new Error(`File not found: ${fileId}`);
    }

    return { buffer: await readFileBytesForMetadata(metadata), metadata };
};

/** Read bytes for an already authorized metadata snapshot; do not resolve the ID again. */
export async function readFileBytesForMetadata(metadata: FileMetadata): Promise<Buffer> {
    const fileId = metadata.id;
    const { adapter, objectKey } = await resolveBlobLocationForMetadata(metadata);

    let buffer: Buffer;
    try {
        buffer = await adapter.read(objectKey);
    } catch (err) {
        if (isBlobNotFoundError(err)) {
            if (adapter.driver === "local-fs") {
                throw new Error(`File content missing on disk: ${fileId}`);
            }
            throw new Error(`File content missing in storage (${adapter.profileId}): ${fileId}`);
        }
        throw err;
    }

    // 完整性校验：实际字节数必须与记录一致，否则上层会静默返回空 body 的 200。
    if (buffer.byteLength !== metadata.size) {
        throw new Error(
            `File content size mismatch for ${fileId}: metadata.size=${metadata.size}, diskBytes=${buffer.byteLength}`
        );
    }

    return buffer;
}

/**
 * Opens a genuine streaming read (optional byte range) for an already authorized FileMetadata.
 * Never wraps a full Buffer in a fake stream.
 */
export async function readFileStreamForMetadata(
    metadata: FileMetadata,
    range?: BlobByteRange
): Promise<{ stream: ReadableStream<Uint8Array>; size: number; adapter: BlobStorageAdapter }> {
    const fileId = metadata.id;
    const { adapter, objectKey } = await resolveBlobLocationForMetadata(metadata);
    if (!adapter.readStream || !adapter.capabilities.streamingRead) {
        throw new Error(`Storage profile "${adapter.profileId}" does not support streaming reads`);
    }
    const stats = await adapter.stat(objectKey);
    if (!stats) {
        if (adapter.driver === "local-fs") {
            throw new Error(`File content missing on disk: ${fileId}`);
        }
        throw new Error(`File content missing in storage (${adapter.profileId}): ${fileId}`);
    }
    return {
        stream: adapter.readStream(objectKey, range),
        size: stats.size,
        adapter,
    };
}

/**
 * 按 sha256 读取 blob 的前 maxBytes 字节（流式/Range 截断，不整包入内存）。
 *
 * 路径只由服务端常量 UPLOAD_DIR + 校验过的 64 位十六进制 sha256（或受管 adapter locator）推导，
 * 不读取任何记录里的 filePath（filePath 曾可被客户端写入 → 任意文件读）。
 * 调用方必须先经鉴权拿到 file 记录，再把记录里的 sha256 传进来。
 */
export const readBlobHeadBySha256 = async (
    sha256: string,
    maxBytes: number,
    options?: {
        storageProfileId?: string;
        storageDomain?: string;
        objectKey?: string;
    }
): Promise<{ bytes: Uint8Array; truncated: boolean; size: number }> => {
    assertValidSha256(sha256);
    const limit = Math.max(0, Math.floor(maxBytes));
    const { adapter, objectKey } = await resolveBlobLocationForMetadata({
        sha256,
        storageProfileId: options?.storageProfileId,
        storageDomain: options?.storageDomain,
        objectKey: options?.objectKey,
    });

    const stats = await adapter.stat(objectKey);
    if (!stats) {
        throw new Error(
            adapter.driver === "local-fs"
                ? "File content missing on disk"
                : `File content missing in storage (${adapter.profileId})`
        );
    }

    const size = stats.size;
    if (limit === 0 || size === 0) {
        return { bytes: new Uint8Array(0), truncated: size > limit, size };
    }
    const head = await adapter.read(objectKey, { start: 0, endExclusive: Math.min(limit, size) });
    return { bytes: new Uint8Array(head), truncated: size > limit, size };
};

export interface MigrateBlobItemInput {
    sha256: string;
    storageDomain?: string;
}

export interface MigrateManagedBlobsOptions {
    items: MigrateBlobItemInput[];
    targetProfileId: string;
    /** Must preserve the source domain: File rows reference the existing domain key. */
    targetStorageDomain?: string | ((source: BlobRecord) => string);
    /** Opt-in Local FS source deletion AFTER verification. Remote sources are always retained. */
    deleteSourceAfterVerify?: boolean;
    /** Plan only without copying or modifying records. Default: false. */
    dryRun?: boolean;
    registry?: BlobStorageRegistry;
}

export type MigrateBlobItemStatus =
    | "migrated"
    | "planned"
    | "skipped-missing"
    | "skipped-pending-delete"
    | "skipped-external-ref"
    | "skipped-already-on-target"
    | "failed";

export interface MigrateBlobItemResult {
    sha256: string;
    sourceBlobKey: string;
    targetBlobKey?: string;
    sourceProfileId?: string;
    targetProfileId: string;
    targetObjectKey?: string;
    status: MigrateBlobItemStatus;
    sourceDeleted: boolean;
    error?: string;
    sourceCleanupWarning?: string;
}

export interface MigrateManagedBlobsReport {
    dryRun: boolean;
    deleteSourceAfterVerify: boolean;
    targetProfileId: string;
    counts: {
        total: number;
        migrated: number;
        planned: number;
        skipped: number;
        failed: number;
    };
    items: MigrateBlobItemResult[];
}

/**
 * Safe managed-blob migration helper:
 *   copy -> SHA256/size verify on target -> atomic DB reference switch -> verify read -> optional source cleanup.
 *
 * Guarantees:
 * - No default dual-write and no auto-delete (`deleteSourceAfterVerify` defaults to `false`).
 * - Never migrates or deletes `origin: "external-ref"` records.
 * - Rolls back DB reference if post-switch read verification fails.
 */
export async function migrateManagedBlobs(
    options: MigrateManagedBlobsOptions
): Promise<MigrateManagedBlobsReport> {
    const registry = options.registry ?? blobStorageRegistry;
    const targetAdapter = registry.getAdapter(options.targetProfileId);
    const deleteSourceAfterVerify = options.deleteSourceAfterVerify === true;
    const dryRun = options.dryRun === true;

    const results: MigrateBlobItemResult[] = [];
    const counts = { total: options.items.length, migrated: 0, planned: 0, skipped: 0, failed: 0 };

    for (const item of options.items) {
        const sourceBlobKey = scopedBlobKey(item.storageDomain, item.sha256);
        const result = await blobLocks.runExclusive(
            sourceBlobKey,
            async (): Promise<MigrateBlobItemResult> => {
                const source = await dbGetOrNull<BlobRecord>(sourceBlobKey);
                if (!source) {
                    return {
                        sha256: item.sha256,
                        sourceBlobKey,
                        targetProfileId: targetAdapter.profileId,
                        status: "skipped-missing",
                        sourceDeleted: false,
                    };
                }
                if (source.pendingRemoteDelete || (source.refCount || 0) <= 0) {
                    return {
                        sha256: source.sha256,
                        sourceBlobKey,
                        sourceProfileId: source.storageProfileId ?? DEFAULT_LOCAL_PROFILE_ID,
                        targetProfileId: targetAdapter.profileId,
                        status: "skipped-pending-delete",
                        sourceDeleted: false,
                    };
                }
                if (source.origin === "external-ref") {
                    return {
                        sha256: source.sha256,
                        sourceBlobKey,
                        sourceProfileId: source.storageProfileId ?? DEFAULT_LOCAL_PROFILE_ID,
                        targetProfileId: targetAdapter.profileId,
                        status: "skipped-external-ref",
                        sourceDeleted: false,
                    };
                }

                const sourceAdapter = resolveAdapterForBlobRecord(source, registry);
                const sourceDomain = source.storageDomain ?? item.storageDomain ?? DEFAULT_LOCAL_STORAGE_DOMAIN;
                const targetDomain =
                    typeof options.targetStorageDomain === "function"
                        ? options.targetStorageDomain(source)
                        : options.targetStorageDomain?.trim() || sourceDomain;
                const targetBlobKey = scopedBlobKey(targetDomain, source.sha256);
                const sourceObjectKey = sourceAdapter.buildObjectKey(source.sha256, sourceDomain);
                if (targetBlobKey !== sourceBlobKey
                    || (source.objectKey !== undefined && source.objectKey !== sourceObjectKey)
                    || (sourceAdapter.driver !== "local-fs" && source.origin !== "nolo-managed")) {
                    return {
                        sha256: item.sha256,
                        sourceBlobKey,
                        targetProfileId: targetAdapter.profileId,
                        status: "failed",
                        sourceDeleted: false,
                        error: "Migration requires an unchanged reference domain and a canonical, managed source",
                    };
                }
                const targetObjectKey = targetAdapter.buildObjectKey(source.sha256, targetDomain);

                if (
                    sourceAdapter.profileId === targetAdapter.profileId &&
                    sourceObjectKey === targetObjectKey &&
                    sourceBlobKey === targetBlobKey
                ) {
                    return {
                        sha256: source.sha256,
                        sourceBlobKey,
                        targetBlobKey,
                        sourceProfileId: sourceAdapter.profileId,
                        targetProfileId: targetAdapter.profileId,
                        targetObjectKey,
                        status: "skipped-already-on-target",
                        sourceDeleted: false,
                    };
                }

                if (dryRun) {
                    return {
                        sha256: source.sha256,
                        sourceBlobKey,
                        targetBlobKey,
                        sourceProfileId: sourceAdapter.profileId,
                        targetProfileId: targetAdapter.profileId,
                        targetObjectKey,
                        status: "planned",
                        sourceDeleted: false,
                    };
                }

                try {
                    // Step 1: Read & verify source integrity
                    assertBlobPhysicalLocation(source, sourceAdapter);
                    const sourceBytes = await sourceAdapter.read(sourceObjectKey);
                    if (
                        sourceBytes.byteLength !== source.size ||
                        calculateSha256(sourceBytes) !== source.sha256
                    ) {
                        throw new Error("Source blob failed SHA256/size verification before copy");
                    }

                    // Step 2: Copy to target and verify SHA256 + size on target
                    const identity = await createOwnedBlob(targetAdapter, targetObjectKey, sourceBytes, source.mimeType);
                    const targetReadBack = await targetAdapter.read(targetObjectKey);
                    if (
                        targetReadBack.byteLength !== source.size ||
                        calculateSha256(targetReadBack) !== source.sha256
                    ) {
                        throw new Error("Target blob failed SHA256/size verification after copy");
                    }

                    // Step 3: Atomic reference switch in DB
                    const switchedRecord: BlobRecord = {
                        ...source,
                        path: formatBlobDisplayPath(targetAdapter, targetObjectKey),
                        storageProfileId: targetAdapter.profileId,
                        storageDriver: targetAdapter.driver,
                        physicalLocationId: targetAdapter.physicalLocationId(),
                        ...identity,
                        objectKey: targetObjectKey,
                        storageDomain: targetDomain,
                        origin: "nolo-managed",
                    };
                    delete switchedRecord.pendingRemoteDelete;
                    delete switchedRecord.lastDeleteError;
                    delete switchedRecord.deleteNeedsManualReview;
                    delete switchedRecord.deleteAttemptedAt;
                    delete switchedRecord.manualReconcileRequired;

                    await serverDb.put(sourceBlobKey, switchedRecord);

                    // Step 4: Verify read through switched record; rollback if read fails
                    try {
                        const persisted = await dbGetOrNull<BlobRecord>(targetBlobKey);
                        if (!persisted || persisted.storageProfileId !== targetAdapter.profileId) {
                            throw new Error("Switched BlobRecord not readable after DB commit");
                        }
                        const verifyAdapter = resolveAdapterForBlobRecord(persisted, registry);
                        const verifiedBytes = await verifyAdapter.read(
                            persisted.objectKey ?? targetObjectKey
                        );
                        if (
                            verifiedBytes.byteLength !== source.size ||
                            calculateSha256(verifiedBytes) !== source.sha256
                        ) {
                            throw new Error("Post-switch read verification failed SHA256/size check");
                        }
                    } catch (verifyErr) {
                        // Roll back reference switch to source record
                        await serverDb.put(sourceBlobKey, source);
                        throw verifyErr;
                    }

                    // Step 5: Optional source cleanup (opt-in only)
                    let sourceDeleted = false;
                    let sourceCleanupWarning: string | undefined;
                    if (deleteSourceAfterVerify && sourceAdapter.driver === "local-fs" && targetAdapter.driver !== "local-fs") {
                        try {
                            await sourceAdapter.delete(sourceObjectKey);
                            sourceDeleted = true;
                        } catch (cleanupErr) {
                            sourceCleanupWarning = sanitizeErrorMessage(cleanupErr);
                        }
                    }

                    return {
                        sha256: source.sha256,
                        sourceBlobKey,
                        targetBlobKey,
                        sourceProfileId: sourceAdapter.profileId,
                        targetProfileId: targetAdapter.profileId,
                        targetObjectKey,
                        status: "migrated",
                        sourceDeleted,
                        sourceCleanupWarning,
                    };
                } catch (err) {
                    return {
                        sha256: source.sha256,
                        sourceBlobKey,
                        targetBlobKey,
                        sourceProfileId: sourceAdapter.profileId,
                        targetProfileId: targetAdapter.profileId,
                        targetObjectKey,
                        status: "failed",
                        sourceDeleted: false,
                        error: sanitizeErrorMessage(err),
                    };
                }
            }
        );

        results.push(result);
        if (result.status === "migrated") counts.migrated += 1;
        else if (result.status === "planned") counts.planned += 1;
        else if (result.status === "failed") counts.failed += 1;
        else counts.skipped += 1;
    }

    return {
        dryRun,
        deleteSourceAfterVerify,
        targetProfileId: targetAdapter.profileId,
        counts,
        items: results,
    };
}
