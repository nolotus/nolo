// create/space/member/membershipRequestGeneration.ts
// memberships 请求代次（进程内单调递增）。
//
// 单一真源放在独立小模块，让三处共享同一个计数器而互不循环依赖：
//   - memberThunks：每次发起请求 `beginMembershipRequest()`；
//   - 写回裁决：比对 `requestId` 与 `getLatestMembershipRequestId()`；
//   - 会话重置入口（`resetSpaceMembershipState` → resetSpace → 登出/切号）：
//     调 `invalidateMembershipRequests()`，把**所有**在途请求（成功与失败路径）
//     一次性作废——登出后绝不允许上一账号的空间再写回。

let membershipRequestSeq = 0;

/** 开始一次新请求，返回它的代次 id。 */
export function beginMembershipRequest(): number {
  membershipRequestSeq += 1;
  return membershipRequestSeq;
}

/** 当前最新请求代次。 */
export function getLatestMembershipRequestId(): number {
  return membershipRequestSeq;
}

/**
 * 作废所有在途请求（会话重置 / 登出 / 切号）。
 * 之后任何旧请求的成功或失败写回都会因代次不匹配被丢弃。
 */
export function invalidateMembershipRequests(): number {
  membershipRequestSeq += 1;
  return membershipRequestSeq;
}

/** 仅供测试：重置代次，避免用例之间互相串扰。 */
export function __resetMembershipRequestGenerationForTests(): void {
  membershipRequestSeq = 0;
}
