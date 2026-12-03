// packages/app/settings/settingTypes.ts
//
// 单一职责：声明 settings slice 的 Redux state 形状 + 共享常量。
// 不依赖任何业务模块,只 import 主题/字体/策略相关类型。

/**
 * 写失败后「对账」的结论：
 *  - not-attempted：本次失败已被更新的本地意图取代（或尚未对账），没有结论可给；
 *  - unavailable  ：重读服务端 settings record 失败，无法判定；
 *  - matched      ：服务端已包含本次意图（例如写已落地但响应失败）；
 *  - mismatched   ：服务端仍是别的值，差异键见 unresolvedKeys（本地乐观值保留，
 *                   绝不自动回滚）。
 */
export type SettingsWriteReconciliation =
  | "not-attempted"
  | "unavailable"
  | "matched"
  | "mismatched";

/**
 * 一次「设置写云端失败」的最小可读状态。只活在本地：`normalizeSettingChanges`
 * 会剥掉它，因此既不会写进云端 settings record，也不会从 record 回灌。
 * null = 当前没有未消解的写失败。
 *
 * 只有「重试仍失败」这一条路径才会构造它（此时必然已尝试两次），因此不额外
 * 携带 attempts 之类恒量字段。生命周期见 useLastWriteFailure 的注释：
 * 设置写成功后按「覆盖了哪些键」清除或收窄。
 */
export interface SettingsWriteFailure {
  /** 失败写入所属账号（跨账号互不影响：其它账号的成功写不清它）。 */
  accountId: string;
  /** 仍未确认落地到云端的设置键（已排序；成功写会剔除已覆盖的键）。 */
  keys: string[];
  /** 首次失败的时间戳（epoch ms）。 */
  at: number;
  /** 对账结论，见 SettingsWriteReconciliation。 */
  reconciliation: SettingsWriteReconciliation;
  /** 对账后仍与服务端不一致的键（matched 时为空）。 */
  unresolvedKeys: string[];
}

export interface SettingState {
  isAutoSync: boolean;
  currentServer: string;
  syncServers: string[];

  userAuthorityRegistry?: Record<string, string>;
}

export const SYSTEM_DEFAULT_AGENT_ID = "system-default";
