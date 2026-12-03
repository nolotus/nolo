// create/space/member/memberThunks.ts
// Wave E: 从 slice 工厂改为模块顶层 createAsyncThunk 直出，typePrefix 保持不变。
import { createPlainAsyncThunk as createAsyncThunk } from "core/plainAsyncThunk";
// Wave D: currentSpaceId/currentSpace 已剥至 module store。
import {
  getCurrentSpaceIdRaw,
  updateCurrentSpaceIfMatch,
} from "../spaceCurrentStore";
import { fetchUserSpaceMembershipsAction } from "./fetchUserSpaceMembershipsAction";
import { addMemberAction } from "./addMemberAction";
import { removeMemberAction } from "./removeMemberAction";
import { isSpaceMembershipRemoteUnavailableError } from "./isSpaceMembershipRemoteUnavailableError";
import { applyMembershipResponse } from "./applyMembershipResponse";
import {
  beginMembershipRequest,
  getLatestMembershipRequestId,
} from "./membershipRequestGeneration";
import { selectIdentityIsLoggedIn, selectIdentityUserId } from "identity/selectors";
import { getSessionSnapshotForState } from "identity/sessionSource";
// Wave C: memberSpaces/loading/membershipStatus 已剥至 module store。
import {
  setMembershipLoading,
  setMembershipRejected,
} from "../spaceMembershipStore";

interface MembershipSessionView {
  currentUserId?: string;
  /** 会话快照是否可读（不可读 = 无法判定身份）。 */
  sessionKnown: boolean;
  /** 会话可读时是否已登录。 */
  currentLoggedIn?: boolean;
}

const readMembershipSession = (thunkAPI: any): MembershipSessionView => {
  try {
    const state = thunkAPI?.getState?.();
    const snapshot = getSessionSnapshotForState(state);
    return {
      currentUserId: selectIdentityUserId(state),
      sessionKnown: Boolean(snapshot),
      currentLoggedIn: snapshot ? selectIdentityIsLoggedIn(state) : undefined,
    };
  } catch {
    // 最小 store / SSR：身份不可判定时按既有行为放行。
    return { sessionKnown: false };
  }
};

const readRequestedUserId = (arg: any): string => {
  if (typeof arg === "string") return arg;
  if (arg && typeof arg === "object") {
    return String(arg.userId ?? arg.uid ?? "");
  }
  return "";
};

export const fetchUserSpaceMemberships = createAsyncThunk(
  "space/fetchUserSpaceMemberships",
  async (arg: any, thunkAPI: any) => {
    // pending 副作用：同步执行，保持原 pending reducer 的即时性。
    // Wave C: loading/membershipStatus 已剥至 module store。
    const requestId = beginMembershipRequest();
    setMembershipLoading();
    try {
      const payload = await fetchUserSpaceMembershipsAction(arg, thunkAPI);
      // Wave C: memberSpaces/loading/membershipStatus/initialized 已剥至 module store。
      // 写回前核对：仍是最新请求（会话重置也会作废代次），且会话仍是发起时的账号。
      const session = readMembershipSession(thunkAPI);
      applyMembershipResponse({
        payload,
        requestId,
        latestRequestId: getLatestMembershipRequestId(),
        requestedUserId: readRequestedUserId(arg),
        ...session,
      });
      return payload;
    } catch (error) {
      // 过期请求（被新请求或会话重置取代）的失败同样不得改写状态：
      // 登出后绝不能再出现上一账号的错误提示/loading 残留。
      if (requestId !== getLatestMembershipRequestId()) return undefined as any;
      // Wave C: error/membershipStatus 已剥至 module store。
      setMembershipRejected(
        (error as { message?: string } | undefined)?.message || "Failed to fetch space memberships",
        isSpaceMembershipRemoteUnavailableError(error)
      );
      throw error;
    }
  }
);

export const addMember = createAsyncThunk(
  "space/addMember",
  async (arg: any, thunkAPI: any) => {
    const payload = await addMemberAction(arg, thunkAPI);
    if (getCurrentSpaceIdRaw() === payload.spaceId) {
      updateCurrentSpaceIfMatch(payload.spaceId, payload.updatedSpaceData);
    }
    return payload;
  }
);

export const removeMember = createAsyncThunk(
  "space/removeMember",
  async (arg: any, thunkAPI: any) => {
    const payload = await removeMemberAction(arg, thunkAPI);
    if (getCurrentSpaceIdRaw() === payload.spaceId) {
      updateCurrentSpaceIfMatch(payload.spaceId, payload.updatedSpaceData);
    }
    return payload;
  }
);
