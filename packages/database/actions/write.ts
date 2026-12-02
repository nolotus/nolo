// 文件路径: database/actions/write.ts

import type { DbDataAccessContext } from "../dbDataAccess";
import { getRuntimeServerContext } from "database/runtimeServerContext";
import { DataType } from "create/types";
import { normalizeTimeFields, logger } from "./common";
import {
  resolveAuthorityReplicationServers,
  scheduleWriteReplication,
} from "./replication";
import { beginWriteAck, type PendingWriteAck } from "./writeAck";
import { actionToast as toast } from "./actionToast";

const SPACE_MEMBER_PREFIX = "space-member-";

const getMemberUserIdFromSpaceMemberKey = (dbKey: string): string | null => {
  if (!dbKey.startsWith(SPACE_MEMBER_PREFIX)) return null;
  const rest = dbKey.slice(SPACE_MEMBER_PREFIX.length);
  const lastDash = rest.lastIndexOf("-");
  if (lastDash <= 0) return null;
  return rest.slice(0, lastDash);
};

// 辅助函数：保存到本地 DB
const saveToClientDb = async (
  clientDb: any,
  dbKey: string,
  data: any
): Promise<void> => {
  if (!clientDb) {
    logger.error({ dbKey }, "Client database is undefined in saveToClientDb");
    throw new Error("Client database instance is required");
  }
  try {
    await clientDb.put(dbKey, data);
    logger.debug({ dbKey }, "Data saved successfully to local database.");
  } catch (err: any) {
    logger.error({ err, dbKey }, "Failed to save data to local database");
    throw new Error(`Local database put failed for ${dbKey}: ${err.message}`);
  }
};

/**
 * Write Action: 写入新数据项。
 * 1. 验证数据类型。
 * 2. 规范化数据（添加时间戳、dbKey、userId）。
 * 3. 保存数据到本地数据库。
 * 4. 若在线，异步将完整数据写入所有服务器。
 */
export const writeAction = async (
  writeConfig: { data: any; customKey: string; userId?: string },
  thunkApi: DbDataAccessContext
): Promise<any> => {
  const { db: clientDb } = thunkApi.extra as import("app/store").AppExtra;
  if (!clientDb) {
    throw new Error("Client database instance is required in writeAction");
  }

  const state = thunkApi.getState() as import("app/store").RootState;
  const { currentServer, syncServers, currentUserId } =
    getRuntimeServerContext(state);

  const { data, customKey } = writeConfig;
  const userId = writeConfig.userId || currentUserId;
  const isSpaceMemberRecord = customKey.startsWith(SPACE_MEMBER_PREFIX);
  const recordUserId = isSpaceMemberRecord
    ? data.userId || getMemberUserIdFromSpaceMemberKey(customKey) || userId
    : userId;

  // 1. 基础参数校验
  if (!data || !customKey) {
    const errorMsg =
      "Invalid arguments for writeAction: data and customKey are required.";
    logger.error({ writeConfig }, errorMsg);
    toast.error(errorMsg);
    throw new Error(errorMsg);
  }

  // 2. 类型校验（保持原有行为：非法类型只告警，不阻塞）
  const VALID_TYPES = [
    DataType.MSG,
    DataType.DOC,
    DataType.DIALOG,
    DataType.NOTIFICATION,
    DataType.TOKEN,
    DataType.TRANSACTION,
    DataType.SPACE,
    DataType.SETTING,
    DataType.TABLE,
    DataType.TABLE_ROW,
    DataType.EMAIL,
    DataType.AGENT,
    DataType.AGENT_AUTOMATION,
  ];
  if (!data.type || !VALID_TYPES.includes(data.type)) {
    logger.warn(
      `Invalid data type "${data.type}" for writeAction with key ${customKey}. Proceeding anyway.`
    );
  }

  let writeAck: PendingWriteAck | null = null;
  try {
    // 3. 规范化数据（时间字段 / dbKey / userId）
    const willSaveData = normalizeTimeFields({
      ...data,
      dbKey: customKey,
      userId: recordUserId,
    });

    // 3.5 登记本条写入的服务端 ACK 槽位。
    // 必须在第一个 await 之前：dispatch(write(...)) 同步返回时槽位已存在，
    // 需要 ACK 的调用方（新对话首条消息：发 run 前 await 对话记录的写入确认）
    // 才能拿到这次真实写请求的 Promise，而不是另外轮询服务器。
    writeAck = beginWriteAck(customKey);

    // 4. 本地保存
    await saveToClientDb(clientDb, customKey, willSaveData);

    // 5. 计算远程服务器列表（currentServer + syncServers，带去重 + 离线判断）
    const servers = resolveAuthorityReplicationServers({
      currentServer,
      syncServers,
      dbKey: customKey,
      record: willSaveData,
      state,
    });

    const serverWriteConfig = {
      data: willSaveData,
      customKey,
      userId: recordUserId,
    };

    // 6. 后台异步同步到远程（若在线且有可用服务器）
    if (servers.length > 0) {
      logger.debug(
        `[writeAction] Initiating background sync for key: ${customKey} to ${servers.length} servers.`
      );
      // scheduleWriteReplication 返回的正是主服务器那次写请求的 Promise：
      // 复制本身仍是即发即忘（调用方不 await 它），只是把它交给 ACK 槽位，
      // 让需要服务端确认的路径可以 await 这一次真实请求。
      const replication = scheduleWriteReplication(
        servers,
        serverWriteConfig,
        state
      );
      writeAck.settleWithReplication(replication);
    } else {
      writeAck.markNotReplicated();
      logger.warn(
        { customKey },
        "[writeAction] No available servers, data only saved locally."
      );
    }

    return willSaveData;
  } catch (error: any) {
    writeAck?.markAborted();
    const errorMessage = `Write action failed for ${customKey}: ${error?.message || "Unknown error"
      }`;
    logger.error({ error }, "[writeAction] Error");
    toast.error(`Failed to save data for ${customKey}.`);
    throw new Error(errorMessage);
  }
};
