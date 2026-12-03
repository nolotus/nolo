// Compatibility entry point for settings types, persistence and thunks.

// 常量 + 类型
export { SYSTEM_DEFAULT_AGENT_ID, type SettingState } from "./settingTypes";

// 本地 state 写入 action（服务端独占字段保存成功后回写本地状态用）
export { updateSettingsState } from "./settingActions";
// server selectors
export {
  selectCurrentServer,
  selectSyncServers,
  selectRemoteServer,
  selectRemoteSyncServers,
  selectRemoteServers,
} from "./serverSelectors";

// 持久化 / hydrate 工具
export {
  normalizeSettingChanges,
  hydrateStoredSettings,
  buildSettingsPersistencePlan,
  persistDefaultAgentRegister,
  getCachedDefaultAgentRegisterRecord,
  stripRegisterBackedFieldsFromSettingsWrite,
  sanitizeStoredSettingsRecord,
} from "./settingPersistence";

// Skill 元数据与偏好工具
export {
  SUPPORTED_USER_SKILL_SLUGS,
  RECOMMENDED_USER_SKILL_SLUGS,
  isUserSkillToggleable,
  normalizeEnabledSkills,
  resolveUserEnabledSkills,
  type SupportedUserSkillSlug,
  type RecommendedUserSkillSlug,
} from "ai/skills/userSkills";

// thunks
export {
  getSettings,
  setSettings,
  setAccountChatDisplayPreferences,
} from "./settingThunks";
