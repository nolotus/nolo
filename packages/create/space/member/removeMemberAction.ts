import type { ULID } from "app/types";
import type { SpaceData } from "app/types";
import { selectIdentityUserId } from "identity/selectors";
import { createSpaceKey } from "create/space/spaceKeys";
import { isDeviceLocalOwnerId, isDeviceLocalSpaceBody } from "database/authority/deviceLocal";
import { read, write, remove, upsertSSREntity, removeCachedEntity } from "database/dbSlice";
import { canUseRemoteSpaceApi, spaceApiClient } from "../spaceApiClient";

/**
 * 从空间中删除成员
 *
 * 说明：
 * 1. 远端账号空间优先走统一原子领域接口 `DELETE /api/v1/spaces/:spaceId/members/:memberUserId`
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
  const spaceData: SpaceData | null = await dispatch(read({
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
    await spaceApiClient.removeMember(state, spaceId, memberId);
    const localDb = thunkAPI?.extra?.db;
    if (localDb && typeof localDb.put === "function") {
      await localDb.put(spaceKey, updatedSpaceData).catch(() => {});
    }
    if (localDb && typeof localDb.del === "function") {
      await localDb.del(memberKey).catch(() => {});
    }
    dispatch(upsertSSREntity(updatedSpaceData));
    dispatch(removeCachedEntity(memberKey));
    return { spaceId, updatedSpaceData };
  }

  // 本地或离线路径保留严格 owner 校验
  if (spaceData.ownerId !== currentUserId) {
    throw new Error("只有空间所有者才能删除成员");
  }

  await Promise.all([
    dispatch(write({ data: updatedSpaceData, customKey: spaceKey })).unwrap(),
    dispatch(remove(memberKey)).unwrap(),
  ]);

  return { spaceId, updatedSpaceData };
};
