import { toTimestampMs } from "core/timestamp";
import { SpaceData } from "app-contracts/types";
import { normalizeSpaceId } from "./spaceKeys";
import { fetchSpaceSidebarStateAction } from "./fetchSpaceSidebarStateAction";
import { fetchSpaceAction } from "./fetchSpaceAction";
import { applyFetchSpaceFulfilled } from "./applyFetchSpaceFulfilled";
// Wave E: state.space 已随 spaceSlice 删除，当前空间改读 module store。
import {
  getCurrentSpaceIdRaw,
  getCurrentSpaceRaw,
} from "./spaceCurrentStore";

interface ChangeSpaceResponse {
  spaceId: string;
  spaceData: SpaceData;
  sidebarState: { collapsedCategories: Record<string, boolean> };
}

const getSpaceUpdatedAt = (space: SpaceData | null | undefined): number => {
  if (!space) return 0;
  return toTimestampMs((space as any).updatedAt);
};

/**
 * Open a space for the sidebar as fast as possible:
 * 1) read local body (no remote wait)
 * 2) if missing, fall back to fresh (may hit remote)
 * 3) when local hit, soft-revalidate in the background and patch if still current
 */
export const changeSpaceAction = async (
  spaceId: string,
  thunkAPI: any,
): Promise<ChangeSpaceResponse> => {
  const normalizedSpaceId = normalizeSpaceId(spaceId);

  const sidebarPromise = fetchSpaceSidebarStateAction(
    normalizedSpaceId,
    thunkAPI,
  ).catch(() => ({ collapsedCategories: {} as Record<string, boolean> }));

  let spaceData: SpaceData | null = null;
  let usedLocal = false;

  // 空间正文仍是本地优先内容：冷启动直链时本地 body 命中就能立刻渲染，不应为了
  // 「账号 actor 不读本地成员索引」把 body 也一起砍掉（实测会导致整页卡在加载态，
  // 因为远端 fresh 拿不到时没有兜底）。这里的本地读已被 withTimeout 限时，卡住的
  // 存储会退化成远端路径，不会挂死。
  try {
    const local = await fetchSpaceAction(
      { spaceId: normalizedSpaceId, fresh: false },
      thunkAPI,
    );
    if (local?.spaceData) {
      spaceData = local.spaceData as SpaceData;
      usedLocal = true;
    }
  } catch {
    // fall through to fresh path
  }

  if (!spaceData) {
    const fresh = await fetchSpaceAction(
      { spaceId: normalizedSpaceId, fresh: true },
      thunkAPI,
    );
    if (!fresh?.spaceData) {
      throw new Error("空间不存在或加载失败");
    }
    spaceData = fresh.spaceData as SpaceData;
  } else if (usedLocal) {
    // Soft revalidate: do not block first paint. Apply only if still on this space
    // and remote body is at least as new as the local snapshot.
    void fetchSpaceAction({ spaceId: normalizedSpaceId, fresh: true }, thunkAPI)
      .then((result) => {
        if (!result?.spaceData) return;
        if (
          normalizeSpaceId(getCurrentSpaceIdRaw() || "") !== normalizedSpaceId
        ) {
          return;
        }
        if (
          getSpaceUpdatedAt(result.spaceData) <
          getSpaceUpdatedAt(getCurrentSpaceRaw())
        ) {
          return;
        }
        // Wave E: spaceSlice 已删除。原先靠手写 "space/fetchSpace/fulfilled"
        // action 触发 case reducer，现在直接执行同一段 module store 写入。
        applyFetchSpaceFulfilled({
          spaceId: normalizedSpaceId,
          spaceData: result.spaceData,
        });
      })
      .catch(() => {
        /* ignore background refresh failures */
      });
  }

  const sidebarState = await sidebarPromise;

  return {
    spaceId: normalizedSpaceId,
    spaceData,
    sidebarState,
  };
};
