// create/space/member/applyMembershipResponse.ts
// memberships 请求结果的写回裁决（账号切换 / 登出竞态防护）。
//
// 竞态场景：
//   - 账号 A 的 `fetchUserSpaceMemberships` 仍在途，用户切到账号 B；
//   - 账号 A 的请求仍在途，用户登出（尤其是登出**最后一个**账号）；
//   - 期间还可能有「A 被更新的 A 请求取代」的同账号竞态（快速重试/重挂载）。
//
// 裁决与写回分离：
//   - `decideMembershipWrite` 是纯函数，便于单测穷举；
//   - `applyMembershipResponse` 负责按裁决调用 module store（真值单一入口）。

import type { SpaceMemberWithSpaceInfo } from "app-contracts/types";
import { isDeviceLocalOwnerId } from "database/authority/deviceLocal";
import {
  setMemberSpaces,
  setMembershipDiscarded,
} from "../spaceMembershipStore";

export type MembershipWriteDecision = "apply" | "discard" | "ignore";

export type MembershipWriteOutcome = "applied" | "discarded" | "ignored";

const trim = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

/**
 * - `ignore`：本次请求已被更晚的请求（或会话重置）取代 →
 *   连 loading 都不该动，交给最新请求/新会话；
 * - `discard`：本次仍是最新请求，但会话已不是它请求时的账号
 *   （切号，或已登出——包括登出最后一个账号）→ 收敛 loading，丢弃 payload；
 * - `apply`：身份一致，正常写入。
 *
 * 关键区分（不得混为一谈）：
 *   - 「会话可读但已登出」= 明确的否定事实 → 必须 `discard`；
 *   - 「会话不可读/未绑定」（最小 store、SSR、测试夹具）= 无法判定 →
 *     保持既有行为 `apply`，不制造回归。
 */
export function decideMembershipWrite({
  requestId,
  latestRequestId,
  requestedUserId,
  currentUserId,
  sessionKnown,
  currentLoggedIn,
}: {
  requestId: number;
  latestRequestId: number;
  requestedUserId: string;
  currentUserId?: string | null;
  /** 当前状态是否能读出会话快照。false/undefined = 无法判定。 */
  sessionKnown?: boolean;
  /** 当前会话是否已登录（会话可读时才有意义）。 */
  currentLoggedIn?: boolean;
}): MembershipWriteDecision {
  if (requestId !== latestRequestId) return "ignore";

  const requested = trim(requestedUserId);
  if (!requested) return "apply";
  // 设备本地（"local"）成员身份与登录账号无关，登出后仍属本机。
  if (isDeviceLocalOwnerId(requested)) return "apply";

  // 会话可读且明确未登录：请求发起时的账号已不在，绝不允许写回。
  if (sessionKnown && currentLoggedIn === false) return "discard";

  const current = trim(currentUserId);
  // 登录态但读不到当前 userId：无法判定，保持既有行为。
  if (!current) return "apply";
  return requested === current ? "apply" : "discard";
}

/** 按裁决写回 memberships：过期结果绝不落库。 */
export function applyMembershipResponse({
  payload,
  requestId,
  latestRequestId,
  requestedUserId,
  currentUserId,
  sessionKnown,
  currentLoggedIn,
}: {
  payload: SpaceMemberWithSpaceInfo[];
  requestId: number;
  latestRequestId: number;
  requestedUserId: string;
  currentUserId?: string | null;
  sessionKnown?: boolean;
  currentLoggedIn?: boolean;
}): MembershipWriteOutcome {
  const decision = decideMembershipWrite({
    requestId,
    latestRequestId,
    requestedUserId,
    currentUserId,
    sessionKnown,
    currentLoggedIn,
  });
  if (decision === "ignore") return "ignored";
  if (decision === "discard") {
    setMembershipDiscarded();
    return "discarded";
  }
  setMemberSpaces(payload);
  return "applied";
}
