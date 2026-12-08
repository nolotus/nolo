import type { ULID } from "app-contracts/types";
import type { SpaceData } from "app-contracts/types";
import { selectIdentityUserId } from "identity/selectors";
import { createSpaceKey } from "create/space/spaceKeys";
import { isDeviceLocalOwnerId, isDeviceLocalSpaceBody } from "database/authority/deviceLocal";
import * as dbSlice from "database/dbSlice";
import { canUseRemoteSpaceApi } from "../spaceApiClient";
import { mutateDbOps, spMemKey } from "../dbMutateClient";
import { syncLocalSpaceEntityCache } from "../spaceRemoteSync";

/**
 * 从空间中删除成员
 *
 * 说明：
 * 1. 远端账号空间优先走统一 C1+ 原子元操作 `POST /api/v1/db/mutate` (`tombstone sp:{spaceId}:mem:{memberId}`)
 *    （由服务端权威校验 owner / admin / self-leave 权限），成功后同步刷新本地持久化与内存实体缓存；
 * 2. 设备本地空间或无远端会话时走本地 DB 更新，保持 owner 校验。
 */
export const removeMemberAction = async (
  input: { spaceId: ULID; memberId: string },
  thunkAPI: any
): Promise<{ spaceId: ULID; updatedSpaceData: SpaceData }> => {
  const { spaceId, memberId } = input;
  const { dispatch, getState } = thunkAPI;
  const state = getState();
  const currentUserId = selectIdentityUserId(state);

  const spaceKey = createSpaceKey.space(spaceId);
  const spaceData: SpaceData | null = await dispatch(dbSlice.read({
    dbKey: spaceKey
  })).unwrap();

  if (!spaceData) {
    throw new Error("Space not found");
  }

  const members = Array.isArray(spaceData.members) ? spaceData.members : [];
  if (!members.includes(memberId)) {
    throw new Error("待删除的成员不存在");
  }

  const updatedSpaceData: SpaceData = {
    ...spaceData,
    members: members.filter((id) => id !== memberId),
    updatedAt: Date.now(),
  };

  const isLocalSpace =
    isDeviceLocalSpaceBody(spaceData) || isDeviceLocalOwnerId(spaceData.ownerId);
  const memberKey = createSpaceKey.member(memberId, spaceId);

  if (!isLocalSpace && canUseRemoteSpaceApi(state)) {
    const res = await mutateDbOps(state, [
      { op: "tombstone", key: spMemKey(spaceId, memberId) },
    ]);
    const effectiveUpdatedAt = res?.applied?.[0]?.updatedAt ?? updatedSpaceData.updatedAt;
    const syncedSpace = await syncLocalSpaceEntityCache(thunkAPI, spaceKey, {
      ...updatedSpaceData,
      updatedAt: effectiveUpdatedAt,
    });
    const localDb = thunkAPI?.extra?.db;
    if (localDb && typeof localDb.del === "function") {
      await localDb.del(memberKey).catch(() => {});
    }
    if (typeof dbSlice.removeCachedEntity === "function") {
      dispatch(dbSlice.removeCachedEntity(memberKey));
    }
    return { spaceId, updatedSpaceData: syncedSpace };
  }

  // 本地或离线路径保留严格 owner 校验
  if (spaceData.ownerId !== currentUserId) {
    throw new Error("只有空间所有者才能删除成员");
  }

  await Promise.all([
    dispatch(dbSlice.write({ data: updatedSpaceData, customKey: spaceKey })).unwrap(),
    dispatch(dbSlice.remove(memberKey)).unwrap(),
  ]);

  return { spaceId, updatedSpaceData };
};
