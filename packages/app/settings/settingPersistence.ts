// packages/app/settings/settingPersistence.ts
//
// 单一职责:settings 的 hydrate 与持久化计划。
// 负责把远端存储的 settings record 转换成运行时 state(hydrate),以及把本地 state
// 变化转换成 settings record + register-backed write(persistence plan)。
//
// 不直接 dispatch settings slice action;只产出数据。调用方(如 setSettings thunk)
// 负责把 normalized changes 应用到 state。

import { selectById } from "database/dbSlice";
import { stripRetiredSettingsFields } from "database/retiredSettings";
import { asRecordOrEmpty } from "core/recordOrEmpty";
import { createUserKey, createUserPreferenceKey } from "database/keys";
import {
  USER_PREFERENCE_NAMES,
  buildDefaultAgentPreferenceRegisterRecord,
  readUserPreferenceRegisterValue,
  type UserPreferenceRegisterRecord,
} from "database/userPreferenceRegister";
import { USER_PREFERENCE_KEYS, pickUserPreferences, type UserPreferencePatch } from "./userPreferencesStore";
import { getSettingDbActionThunks } from "./dbActionThunks";
import { withSettingsRecordSchema } from "./settingsRecord";
import {
  hasOwn,
  normalizeAuthorityHomeServerSetting,
  normalizeDefaultAgentIdSetting,
  omitKeys,
} from "./settingNormalizers";
import type { UiPlugins } from "app/plugins/uiPlugins";
import { SYSTEM_DEFAULT_AGENT_ID, type SettingState } from "./settingTypes";
import { normalizeUiPlugins } from "app/plugins/uiPlugins";
import { normalizeEnabledPromptSkills } from "ai/skills/userPromptSkillSlugs";
import { normalizeEnabledSkills } from "ai/skills/userSkills";

// Old records and untyped callers may still send fields that no longer belong
// to account settings. Never hydrate them (including into device storage) or write them back.
const LEGACY_DEVICE_SETTING_FIELDS = [
  "themeName", "themeMode", "isDark", "density", "fontPreset",
  "sidebarWidth", "headerHeight", "deleteShortcut", "desktopChromeConnectorEnabled",
] as const;

/**
 * Run every field-level normalizer that may apply to a `setSettings` payload.
 * Returned object contains only keys that survived normalization.
 */
export type SettingsPayload = Partial<SettingState> & { uiPlugins?: UiPlugins; autoApproveCredits?: number };

export const normalizeSettingChanges = (
  changes: object,
): SettingsPayload => {
  // Retired account fields and legacy paths never enter local state or writes.
  let normalizedChanges: SettingsPayload = omitKeys(stripRetiredSettingsFields(changes as Record<string, unknown>), [
    // 本地意图世代只活在本地：既不能从服务端 record 写回，也不能写云。
    "localIntentEpoch",
    "defaultSpaceId",
    ...USER_PREFERENCE_KEYS,
    // 每个键的本地意图世代同理：纯本地判据，不入云端 record、不被远端回灌。
    "localIntentKeyEpochs",
    // 权威回显世代同理：纯本地世代标记，不入云端 record、不被远端回灌。
    "serverAuthorityEchoSeq",
    // 写失败状态同样是纯本地 observability：绝不进入云端 settings record。
    "lastWriteFailure",
    // uiPlugins 的归属账号同样只活在本地：不写云端、不被 record 回灌。
    "uiPluginsOwnerAccountId",
    "uiPluginsGeneration",
    ...LEGACY_DEVICE_SETTING_FIELDS,
  ]) as Partial<SettingState>;

  // UI 插件启用状态：写入口一律补全为完整映射，非法/缺失键归 absent。
  // 放在这里而不是只在 hydrate 里，保证 `setSettings({ uiPlugins: { music: "enabled" } })`
  // 落盘的也是完整映射（读回时不需要再猜缺的键代表什么）。
  if (hasOwn(normalizedChanges, "uiPlugins")) {
    normalizedChanges = {
      ...normalizedChanges,
      uiPlugins: normalizeUiPlugins(normalizedChanges.uiPlugins),
    };
  }

  return normalizedChanges;
};

export const stripRegisterBackedFieldsFromSettingsWrite = (
  changes: Partial<SettingState>,
): Partial<SettingState> => {
  return omitKeys(stripRetiredSettingsFields(changes as Record<string, unknown>), [
    "autoApproveCredits",
    "defaultSpaceId",
    "userAuthorityRegistry",
    ...LEGACY_DEVICE_SETTING_FIELDS,
  ]) as Partial<SettingState>;
};

/**
 * Drop schema-managed keys and any key that isn't supposed to be persisted on
 * the server. Returns null if nothing remains.
 */
export const sanitizeStoredSettingsRecord = (
  settingsRecord: unknown,
): Record<string, unknown> | null => {
  if (!settingsRecord || typeof settingsRecord !== "object") {
    return null;
  }

  const record = settingsRecord as Record<string, unknown>;
  const sanitizedSettings = omitKeys(stripRetiredSettingsFields(record), [
    "autoApproveCredits",
    "defaultSpaceId",
    "schemaVersion",
    // 归属标记只活在本地；远端 record 里的同名键一律丢弃。
    "uiPluginsOwnerAccountId",
    "uiPluginsGeneration",
    ...LEGACY_DEVICE_SETTING_FIELDS,
  ]);
  return Object.keys(sanitizedSettings).length > 0 ? sanitizedSettings : null;
};

export const hydrateStoredSettings = ({
  userId,
  settingsRecord,
  authorityHomeServer,
}: {
  userId?: string | null;
  settingsRecord: unknown;
  authorityHomeServer?: string | null;
}): Record<string, unknown> | null => {
  const record = (settingsRecord ?? {}) as Record<string, unknown>;
  const resolvedDefaultAgentId =
    normalizeDefaultAgentIdSetting(record.defaultAgentId) ??
    SYSTEM_DEFAULT_AGENT_ID;
  const resolvedEnabledPromptSkills = normalizeEnabledPromptSkills(
    record.enabledPromptSkills,
  );

  const baseSettings = sanitizeStoredSettingsRecord(settingsRecord) ?? {};
  const normalizedAuthorityHome =
    normalizeAuthorityHomeServerSetting(authorityHomeServer);
  const existingRegistry = asRecordOrEmpty(
    baseSettings.userAuthorityRegistry
  ) as Record<string, string>;
  const userAuthorityRegistry =
    userId && normalizedAuthorityHome
      ? { ...existingRegistry, [userId]: normalizedAuthorityHome }
      : existingRegistry;
  const userAuthorityRegistryIsEmpty = Object.keys(userAuthorityRegistry).length === 0;
  const hasRecordEnabledSkills = hasOwn(record, "enabledSkills");
  const hydratedSettings: Record<string, unknown> = {
    ...baseSettings,
    enabledPromptSkills: resolvedEnabledPromptSkills,
    // UI 插件启用状态**无条件**归一化：记录里没有该键（旧记录 / 另一个从未开启过
    // 插件的账号）也必须显式回落到全 absent，否则 Redux 会保留上一个账号的启用
    // 状态——这正是跨账号泄漏的入口。
    uiPlugins: normalizeUiPlugins(record.uiPlugins),
    ...(hasRecordEnabledSkills
      ? { enabledSkills: normalizeEnabledSkills(record.enabledSkills) }
      : {}),
    // 服务端独占字段：只读回显（缺失时沿用初始值 0，非法值按 0）
    ...(hasOwn(record, "autoApproveCredits")
      ? { autoApproveCredits: typeof record.autoApproveCredits === "number" && Number.isFinite(record.autoApproveCredits) && record.autoApproveCredits >= 0 ? record.autoApproveCredits : 0 }
      : {}),
    ...(userAuthorityRegistryIsEmpty ? {} : { userAuthorityRegistry }),
    defaultAgentId: resolvedDefaultAgentId,
  };

  if (!hasRecordEnabledSkills && "enabledSkills" in hydratedSettings) {
    delete hydratedSettings.enabledSkills;
  }

  return Object.keys(hydratedSettings).length > 0 ? hydratedSettings : null;
};

/**
 * 服务端权威字段：只读回显，不由用户意图驱动。
 *
 * 它们既不在 `stripRegisterBackedFieldsFromSettingsWrite` / `sanitizeStoredSettingsRecord`
 * 的放行口径里（用户永远写不上去），也不该跟着用户偏好一起被丢弃——因此即使一次
 * hydrate 因 epoch 不一致被整体丢弃，这两个字段仍要落到 Redux。
 *
 * 这里**显式列出**，不写成「除用户偏好以外的全部」：以后新增的字段默认不进入
 * 权威集合，必须在这里被单独确认。
 */
const SERVER_AUTHORITATIVE_SETTINGS_KEYS = [
  "autoApproveCredits",
  "userAuthorityRegistry",
] as const satisfies ReadonlyArray<keyof SettingsPayload>;

/**
 * 从 hydrate 结果里挑出服务端权威字段，作为可独立应用的最小 payload。
 *
 * 语义保证（与 `hydrateStoredSettings` 一致）：
 *  - `autoApproveCredits` 在 `hydrateStoredSettings` 里是**先于 sanitize** 从原始
 *    record 取的（`sanitizeStoredSettingsRecord` 会剥掉它），因此这里拿到的是权威值；
 *  - record 里没有该键 → hydrate 结果里也没有该键 → 整项不写，绝不写 0 覆盖当前值；
 *  - `userAuthorityRegistry` 为空时不出现 → 同样不写空对象覆盖。
 */
export const pickServerAuthoritativeSettings = (
  hydrated: Record<string, unknown>,
): SettingsPayload => {
  const picked: Record<string, unknown> = {};
  for (const key of SERVER_AUTHORITATIVE_SETTINGS_KEYS) {
    if (hasOwn(hydrated, key)) {
      picked[key] = hydrated[key];
    }
  }
  return picked as SettingsPayload;
};

export const buildSettingsPersistencePlan = ({
  userId,
  currentSettings,
  changes,
  previousDefaultAgentRecord,
}: {
  userId: string;
  currentSettings: SettingsPayload & UserPreferencePatch;
  changes: SettingsPayload & UserPreferencePatch;
  previousDefaultAgentRecord: Partial<UserPreferenceRegisterRecord<string>> | null | undefined;
}) => {
  const preferences = pickUserPreferences(changes);
  const normalizedChanges = { ...normalizeSettingChanges(changes), ...preferences };
  const persistedChanges = {
    ...stripRegisterBackedFieldsFromSettingsWrite(normalizedChanges),
    ...preferences,
  };
  const previousDefaultAgentId =
    normalizeDefaultAgentIdSetting(currentSettings.defaultAgentId) ??
    SYSTEM_DEFAULT_AGENT_ID;
  const nextDefaultAgentId =
    normalizeDefaultAgentIdSetting(normalizedChanges.defaultAgentId) ?? null;

  const previousDefaultAgentValue =
    readUserPreferenceRegisterValue<string>(
      previousDefaultAgentRecord,
      USER_PREFERENCE_NAMES.DEFAULT_AGENT,
    ) ?? null;

  const defaultAgentRegisterWrite =
    hasOwn(normalizedChanges, "defaultAgentId") &&
    previousDefaultAgentId !==
      (nextDefaultAgentId ?? SYSTEM_DEFAULT_AGENT_ID) &&
    (!previousDefaultAgentRecord ||
      previousDefaultAgentValue !== nextDefaultAgentId)
      ? {
          customKey: createUserPreferenceKey.defaultAgent(userId),
          data: buildDefaultAgentPreferenceRegisterRecord({
            userId,
            defaultAgentId: nextDefaultAgentId,
            previousRecord: previousDefaultAgentRecord,
          }),
        }
      : null;

  const settingsPatch =
    Object.keys(persistedChanges).length > 0
      ? {
          dbKey: createUserKey.settings(userId),
          changes: withSettingsRecordSchema(
            persistedChanges as Record<string, unknown>,
          ),
        }
      : null;

  return {
    normalizedChanges,
    defaultAgentRegisterWrite,
    settingsPatch,
  };
};

/**
 * Read the cached default-agent preference record from the in-memory db entities.
 * Returns null if the record is missing or not an object.
 */
export const getCachedDefaultAgentRegisterRecord = (
  getState: () => { db: { entities: Record<string, unknown> } },
  registerKey: string,
): Partial<UserPreferenceRegisterRecord<string>> | null => {
  const record = selectById(getState(), registerKey);
  if (!record || typeof record !== "object") return null;
  return record as Partial<UserPreferenceRegisterRecord<string>>;
};

/**
 * Persist the user's default-agent id to the dedicated register, skipping the
 * write when the value already matches the previous one. The dispatcher is
 * typed loosely because the readAndWait / write thunks come from a swappable
 * layer (see `./dbActionThunks`) and full thunk type inference here would
 * require importing the full ThunkApi.
 */
export const persistDefaultAgentRegister = async (
  dispatch: (action: unknown) => { unwrap: () => Promise<unknown> },
  getState: () => { db: { entities: Record<string, unknown> } },
  userId: string,
  value: string | null,
  /**
   * 发写前最后一次守卫：本函数会先 await 一次远端读，期间账号/会话代次或该键
   * 的归属可能已经变了。返回 false 就**不写**（调用方会在 await 之后自行重核，
   * 不会把旧值写进 register）。
   */
  canWrite?: () => boolean,
): Promise<void> => {
  const registerKey = createUserPreferenceKey.defaultAgent(userId);
  let previousRecord: Partial<UserPreferenceRegisterRecord<string>> | null =
    getCachedDefaultAgentRegisterRecord(getState, registerKey);
  if (!previousRecord) {
    previousRecord = (await dispatch(
      getSettingDbActionThunks().readAndWait(registerKey),
    )
      .unwrap()
      .catch(() => null)) as Partial<UserPreferenceRegisterRecord<string>> | null;
  }

  const previousValue =
    readUserPreferenceRegisterValue<string>(
      previousRecord,
      USER_PREFERENCE_NAMES.DEFAULT_AGENT,
    ) ?? null;
  if (previousRecord && previousValue === value) {
    return;
  }

  // 远端读之后的最便宜收紧：不要再把 await 前的意图写出去。
  if (canWrite && !canWrite()) return;

  await dispatch(
    getSettingDbActionThunks().write({
      customKey: registerKey,
      data: buildDefaultAgentPreferenceRegisterRecord({
        userId,
        defaultAgentId: value,
        previousRecord,
      }),
    }),
  ).unwrap();
};
