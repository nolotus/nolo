// 文件路径: app/actions/syncAppRecord.ts
//
// 将 app record 同步到客户端本地 DB，以及（在显式要求时）单一权威 currentServer。
// 适用场景：
//   - 应用部署成功后（currentServer 已由服务端写入，仅更新本地 DB 缓存）
//   - 远端回读后本地收敛（includeCurrentServer: true，补齐 currentServer）

import type { AppDispatch, RootState } from "app/store";
import { selectCurrentServer } from "app/settings/serverSelectors";
import { DataType } from "create/types";
import { noloWriteRequest } from "database/requests";

interface SyncAppRecordOptions {
  includeCurrentServer?: boolean;
}

export const syncAppRecord =
  (
    appKey: string,
    appRecord: Record<string, any>,
    options: SyncAppRecordOptions = {}
  ) =>
  async (_dispatch: AppDispatch, getState: () => RootState, extra: any): Promise<void> => {
    if (!appKey || !appRecord) return;

    const state = getState();
    const currentServer = selectCurrentServer(state);
    const { db: clientDb } = extra ?? {};

    const normalizedRecord: Record<string, any> = {
      ...appRecord,
      dbKey: appKey,
      type: DataType.APP,
    };

    // 1. 写本地 DB（供离线读 / local-first 查询）
    if (clientDb) {
      await clientDb.put(appKey, normalizedRecord).catch((err: unknown) => {
        console.warn("[syncAppRecord] local DB write failed:", appKey, err);
      });
    }

    // 2. 仅在显式要求时同步到单一权威 currentServer（不做 multi-server fan-out）。
    if (!options.includeCurrentServer || !currentServer) return;

    await Promise.allSettled([
      noloWriteRequest(
        currentServer,
        { data: normalizedRecord, customKey: appKey, userId: normalizedRecord.userId },
        state
      ),
    ]);
  };
