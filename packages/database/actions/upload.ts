import type { DbDataAccessContext } from "../dbDataAccess";
// 文件路径: database/actions/upload.ts

import { getRuntimeServerContext } from "database/runtimeServerContext";
import { ulid } from "../utils/ulid";
import { normalizeTimeFields, logger } from "./common";
import { saveFileToIndexedDb } from "../fileStorage";
import { fileKey } from "../keys";
import { recordWebSpaceUploadFileId as recordSpaceUploadFileId } from "../spaceUploadFileMapping";
import {
  resolveUploadReplicationServers,
  uploadToCurrentServer,
} from "./replication";
import { DataType } from "create/types";
import { isMediaFile, resolveFileCategory } from "app/utils/fileUtils";
import type { UploadOwnershipClaim, UploadProgressHandler } from "../requests";

/**
 * 辅助函数：保存文件元数据到客户端数据库
 */
const saveToClientDb = async (
  clientDb: any,
  dbKey: string,
  metadata: any
): Promise<void> => {
  if (!clientDb) {
    logger.error({ dbKey }, "Client database is undefined in saveToClientDb");
    throw new Error("Client database instance is required");
  }

  try {
    await clientDb.put(dbKey, metadata);
    logger.debug(
      { dbKey },
      "File metadata saved successfully to local database."
    );
  } catch (err: any) {
    logger.error(
      { err, dbKey },
      "Failed to save file metadata to local database"
    );
    throw new Error(`Local database put failed for ${dbKey}: ${err.message}`);
  }
};

/**
 * Upload File Action: 上传文件并保存元数据。
 *
 * 设计要点：
 * - 以 fileId 作为文件唯一 ID；
 * - 本地 IndexedDB 完整缓存一份（离线可用）；
 * - A2-Thin 单 home 权威：仅上传到单个权威主服务器（resolveUploadReplicationServers / uploadToCurrentServer），不再向次级 syncServers fan-out。
 */
export const uploadFileAction = async (
  uploadConfig: UploadOwnershipClaim & {
    file: File;
    customKey?: string;
    userId?: string;
    /** 可选：主副本上传进度（Web 走 XHR）。不传时维持原 fetch 路径。 */
    onProgress?: UploadProgressHandler;
    /** 可选：取消主副本上传（例如用户移除了上传中的卡片）。 */
    signal?: AbortSignal;
  },
  thunkApi: DbDataAccessContext
): Promise<any> => {
  const { db: clientDb } = thunkApi.extra as import("app/store").AppExtra;
  const state = thunkApi.getState() as import("app/store").RootState;
  const { currentServer, syncServers, currentUserId } =
    getRuntimeServerContext(state);

  const { file, customKey, onProgress, signal, ownerType, spaceId } = uploadConfig;
  const userId = uploadConfig.userId || currentUserId;
  // 1. 验证参数
  if (!file) {
    const errorMsg =
      "Invalid arguments for uploadFileAction: file is required.";
    logger.error({ uploadConfig }, errorMsg);
    throw new Error(errorMsg);
  }

  try {
    // 2. 生成文件 ID 和文件名（fileId 将作为逻辑 ID，服务端会沿用）
    const fileId = ulid();
    const fileExtension = file.name.split(".").pop() || "";
    const fileName = `${fileId}${fileExtension ? "." + fileExtension : ""}`;

    // 决定最终的 dbKey (强制使用 file-userId-ulid 模式)
    let finalDbKey = customKey;
    if (!finalDbKey || !finalDbKey.startsWith("file-")) {
      const actualUserId = userId || "unknown";
      if (actualUserId === "unknown") {
        console.warn("[uploadFileAction] User ID is unknown during upload. Key will be file-unknown.");
      }
      finalDbKey = fileKey.single(actualUserId, fileId);
    }

    // 3. 准备文件元数据（添加时间戳、dbKey、userId 等）
    const fileMetadata = normalizeTimeFields({
      id: fileId,
      title: file.name,
      originalName: file.name,
      fileName,
      filePath: "",
      size: file.size,
      mimeType: file.type || "application/octet-stream",
      type: DataType.FILE,
      fileCategory: resolveFileCategory({
        mimeType: file.type,
        fileName: file.name,
      }),
      dbKey: finalDbKey,
      userId,
    });

    // 本地结构化元数据：key = finalDbKey（供 dbSlice 等使用）
    await saveToClientDb(clientDb, finalDbKey, fileMetadata);

    // 4. 将原始文件存入 IndexedDB / Native Storage
    const cacheLocally = async () => {
      try {
        await saveFileToIndexedDb(fileId, file);
      } catch (err) {
        logger.warn(
          { err, fileId },
          "[uploadFileAction] Failed to cache file locally."
        );
      }
    };
    const localCachePromise = isMediaFile(file) ? cacheLocally() : null;
    if (!localCachePromise) {
      await cacheLocally();
    }

    // 5. 解析单个权威主服务器并直接上传（无次级 syncServers fan-out）
    const tenantId = userId || "default";
    const uploadReplicationConfig = {
      file,
      metadata: fileMetadata,
      customKey: finalDbKey,
      userId,
      // 归属声明一律由调用方显式给出（例如 Space 上传传 ownerType:"space"）；
      // 服务端 uploadOwnership.ts 会重新校验，声明本身不构成授权。
      ...(ownerType ? { ownerType } : {}),
      ...(spaceId ? { spaceId } : {}),
    };

    const uploadServers = resolveUploadReplicationServers({
      currentServer,
      syncServers,
      tenantId,
      uploadConfig: uploadReplicationConfig,
      state,
    });
    const primaryUploadServer = uploadServers[0] ?? currentServer;
    const primaryUploadSucceeded = await uploadToCurrentServer({
      currentServer: primaryUploadServer,
      uploadConfig: uploadReplicationConfig,
      state,
      ...(onProgress ? { onProgress } : {}),
      ...(signal ? { signal } : {}),
    });
    if (localCachePromise) {
      await localCachePromise;
    }
    if (primaryUploadServer && !primaryUploadSucceeded) {
      if (ownerType === "space") {
        throw new Error(
          `Upload into Space "${spaceId}" failed on ${primaryUploadServer}: ` +
            `the Space may not be synced to that server, or you are not allowed to upload into it there. ` +
            `Sync the Space to ${primaryUploadServer} (or use another upload server) and retry. ` +
            `Ownership is server-decided and is never downgraded to a personal file.`,
        );
      }
      throw new Error(`Primary upload failed on authority server ${primaryUploadServer}`);
    }

    // Record only a successful Space upload, never metadata copied from a replica.
    if (ownerType === "space" && userId && finalDbKey === customKey) {
      await recordSpaceUploadFileId(clientDb, userId, finalDbKey, fileId);
    }

    if (!primaryUploadServer) {
      logger.warn(
        { finalDbKey, fileName, tenantId },
        "[uploadFileAction] No upload server available, file metadata only saved locally."
      );
      return fileMetadata;
    }

    logger.debug(
      { primaryUploadServer, currentServer, tenantId },
      `[uploadFileAction] Uploaded copy for ${fileName} to authoritative home server.`
    );
    return fileMetadata;
  } catch (error: any) {
    const errorMessage = `Upload action failed for ${customKey}: ${error?.message || "Unknown error"
      }`;
    logger.error({ error }, "[uploadFileAction] Error");
    throw new Error(errorMessage);
  }
};
