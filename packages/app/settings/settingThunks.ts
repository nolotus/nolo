// packages/app/settings/settingThunks.ts
//
// 单一职责:设置持久化 async thunk(getSettings / setSettings /
// 各种细粒度 setXxx / toggleXxx / changeXxx)。
//
// thunk 必须放在 settingSlice 之外定义,避免 reducers 闭包内 thunk 自递归
// 触发的 TS 类型推断失败。

import { createAsyncThunk } from "@reduxjs/toolkit";

import { selectIdentityUserId } from "identity/selectors";
import { getSessionGenerationForState, getSessionSnapshotForState } from "identity/sessionSource";
import { upsertAction } from "database/actions/upsert";
import { upsertSSREntity } from "database/dbSlice";
import { createUserKey, createUserPreferenceKey } from "database/keys";
import {
  USER_PREFERENCE_NAMES,
  readUserPreferenceRegisterValue,
} from "database/userPreferenceRegister";
import { updateSettingsState } from "./settingActions";
import { enqueueAccountSettingsWrite } from "./accountSettingsWriteQueue";
import {
  SETTINGS_WRITE_RETRY_BACKOFF_MS,
  delaySettingsWriteRetry,
  describeSettingsWriteFailure,
  isSettingsWriteSupersededError,
  readLocalIntentKeyEpoch,
  resolveSettingsWriteFailureAfterSuccess,
  SettingsWriteSupersededError,
} from "./settingsWriteRetry";
import { bindUserPreferencesSession, getUserPreferencesStore, preferenceSessionFromSnapshot, type PreferenceSessionSource } from "./storeUserPreferences";
import { ACCOUNT_POLICY_KEYS, USER_PREFERENCE_KEYS, CHAT_UI_PREFERENCE_KEYS, pickUserPreferences, type ChatUiPreferences, type UserPreferencePatch, type UserPreferencesSession } from "./userPreferencesStore";
import { getSettingDbActionThunks } from "./dbActionThunks";
import {
  buildSettingsPersistencePlan,
  hydrateStoredSettings,
  normalizeSettingChanges,
  persistDefaultAgentRegister,
  pickServerAuthoritativeSettings,
  type SettingsPayload,
} from "./settingPersistence";
import {
  hasOwn,
  normalizeDefaultAgentIdSetting,
} from "./settingNormalizers";
import { SYSTEM_DEFAULT_AGENT_ID, type SettingState } from "./settingTypes";

/**
 * Read the persisted settings record for the current user, normalize it, and
 * apply it to local state. Returns the hydrated record (or null when no user).
 */
const latestSettingsHydrations = new WeakMap<Function, object>();

export const getSettings = createAsyncThunk<
  Record<string, unknown> | null,
  void,
  { state: any }
>("settings/getSettings", async (_, { dispatch, getState }) => {
  const userId = selectIdentityUserId(getState() as any);
  if (!userId || (getSessionSnapshotForState(getState()) && getSessionSnapshotForState(getState())?.transition !== "idle")) return null;
  const session = getSessionGenerationForState(getState());
  const hydration = {};
  latestSettingsHydrations.set(getState, hydration);
  // Captured before the cloud read: this hydrate may only be applied when no
  // local user intent was published while the read was in flight.
  const preferenceOwner = getUserPreferencesStore(getState);
  const preferenceSession = { accountId: userId, generation: session };
  const startRuntime = preferenceOwner.getRuntimeSnapshot();
  const startLocalIntentEpoch = startRuntime.localIntentEpoch;
  const settingsKey = createUserKey.settings(userId);
  const authorityHomeKey = createUserPreferenceKey.authorityHome(userId);
  const [settingsRecord, authorityHomeRecord] = await Promise.all([
    dispatch(getSettingDbActionThunks().readAndWait(settingsKey))
      .unwrap()
      .catch(() => null),
    dispatch(getSettingDbActionThunks().readAndWait(authorityHomeKey))
      .unwrap()
      .catch(() => null),
  ]);
  // A pending cloud read must not hydrate a different signed-in account.
  if (selectIdentityUserId(getState() as any) !== userId ||
      (getSessionSnapshotForState(getState()) && getSessionSnapshotForState(getState())?.transition !== "idle") ||
      getSessionGenerationForState(getState()) !== session ||
      latestSettingsHydrations.get(getState) !== hydration) return null;
  preferenceOwner.setSession(preferenceSession);
  if (settingsRecord && typeof settingsRecord === "object") {
    // Merge only keys this read still owns; editing one preference during
    // startup must neither revert that edit nor suppress its siblings.
    const preferences = Object.fromEntries(Object.entries(pickUserPreferences(settingsRecord))
      .filter(([key]) => readLocalIntentKeyEpoch(getState, key) <= startLocalIntentEpoch));
    preferenceOwner.hydrate(preferenceSession, preferences);
  }
  const authorityHomeServer =
    readUserPreferenceRegisterValue<string>(
      authorityHomeRecord,
      USER_PREFERENCE_NAMES.AUTHORITY_HOME,
    ) ?? null;

  const hydrated = hydrateStoredSettings({
    userId,
    settingsRecord,
    authorityHomeServer,
  });
  if (hydrated) {
    const { currentServer: _ignored, autoApproveCredits: _credits, uiPlugins, userAuthorityRegistry: _registry,
      ...settingsToApply } = normalizeSettingChanges(hydrated);
    if (selectIdentityUserId(getState()) !== userId ||
      (getSessionSnapshotForState(getState()) && getSessionSnapshotForState(getState())?.transition !== "idle") ||
      getSessionGenerationForState(getState()) !== session ||
      latestSettingsHydrations.get(getState) !== hydration) return null;
    // Three independent guards: local intent, authority echo, and plugin publication.
    const runtime = preferenceOwner.getRuntimeSnapshot();
    const intentChanged = runtime.localIntentEpoch !== startLocalIntentEpoch;
    const authoritative = pickServerAuthoritativeSettings(hydrated);
    // Clearing a prior session publication is not a newer plugin intent. The
    // session and latest-hydration guards above still reject stale reads.
    if (runtime.plugins === null || runtime.plugins === startRuntime.plugins) {
      preferenceOwner.publishUiPlugins({ value: uiPlugins!, accountId: userId, generation: session });
    }
    if (authoritative.autoApproveCredits !== undefined) {
      preferenceOwner.hydrateAutoApproveCredits(authoritative.autoApproveCredits, startRuntime.serverAuthorityEchoSeq);
    }
    const applied: Partial<SettingState> = intentChanged ? {} : settingsToApply;
    if (hasOwn(authoritative, "userAuthorityRegistry")) {
      applied.userAuthorityRegistry = authoritative.userAuthorityRegistry;
    }
    if (Object.keys(applied).length > 0) updateSettingsState(getState, applied);
    if (intentChanged) return null;
  }
  return hydrated;
});

// Reuse the existing read → patch/write coordinator. Publish the same single
// successful cache write, without dispatching a DB slice upsert thunk.
export const persistSettingsRecord = createAsyncThunk(
  "settings/persistSettingsRecord",
  async (config: Parameters<typeof upsertAction>[0], thunkApi) => {
    const record = await upsertAction(config, thunkApi);
    if (record && record.dbKey && Object.keys(record).length > 0) {
      thunkApi.dispatch(upsertSSREntity(record));
    }
    return record;
  },
);

/**
 * Apply settings changes. The thunk is responsible for:
 *  1. Normalizing the changes
 *  2. Persisting the settings record (via buildSettingsPersistencePlan)
 *  3. Persisting register-backed fields (defaultAgentId)
 *  4. Updating local state via updateSettingsState
 *
 * Device preferences are handled outside Redux. Account writes require a user.
 */
const persistSettingsChanges = createAsyncThunk<
  SettingsPayload & UserPreferencePatch,
  SettingsPayload & UserPreferencePatch,
  { state: any }
>("settings/persistSettingsChanges", async (changes, { dispatch, getState }) => {
  const session = getSessionGenerationForState(getState());
  const owner = getUserPreferencesStore(getState);
  const currentSettings = { defaultAgentId: owner.getSnapshot().defaultAgentId };
  const previousDefaultAgentId =
    normalizeDefaultAgentIdSetting(currentSettings.defaultAgentId) ??
    SYSTEM_DEFAULT_AGENT_ID;
  const userId = selectIdentityUserId(getState() as any);
  if (!userId) throw new Error("User not found for persisting settings.");
  const persistencePlan = buildSettingsPersistencePlan({
    userId,
    currentSettings,
    changes,
    previousDefaultAgentRecord: null,
  });
  const { normalizedChanges } = persistencePlan;
  if (hasOwn(normalizedChanges, "uiPlugins") && getSessionSnapshotForState(getState())?.transition !== "idle") throw new Error("Session is transitioning.");
  if (Object.keys(normalizedChanges).length === 0) return normalizedChanges;
  const identity = getSessionSnapshotForState(getState());
  if (identity && identity.transition !== "idle") throw new Error("Account session is changing.");
  // Publish synchronously alongside the legacy Redux mirror. Waiting for
  // cloud persistence makes the Owner stale and lets older requests overwrite
  // newer user intent when they complete out of order.
  if (selectIdentityUserId(getState() as any) !== userId) return {};
  // Local user intent is being published now: advance the generation so any
  // hydrate that started earlier is discarded instead of overwriting it, and
  // stamp the keys this intent touched so a queued write is only abandoned when
  // a *newer intent on the same keys* supersedes it (an unrelated setting edit
  // must not cancel this write — PLUGIN-PERSIST-UNRELATED-INTENT-001).
  const intentKeys = Object.keys(normalizedChanges);
  const intentEpoch = owner.bumpLocalIntentEpoch(intentKeys);
  // Identifies this intent for the write path: a failure may only be retried
  // while this is still the newest local intent *for these keys*.
  const preferenceSession = { accountId: userId, generation: session };
  if (selectIdentityUserId(getState()) === userId && getSessionGenerationForState(getState()) === session &&
      (!getSessionSnapshotForState(getState()) || getSessionSnapshotForState(getState())?.transition === "idle")) {
    owner.setSession(preferenceSession);
    owner.applyLocalPatch(preferenceSession, normalizedChanges);
  }
  if (hasOwn(persistencePlan.normalizedChanges, "uiPlugins")) {
    owner.publishUiPlugins({ value: persistencePlan.normalizedChanges.uiPlugins!, accountId: userId, generation: session });
  }
  updateSettingsState(getState, normalizedChanges);
  // 账号 / 会话代次守卫：与「某次意图是否仍然有效」是两件事，分开判。
  const isSameAccountSession = () =>
    (!getSessionSnapshotForState(getState()) ||
      getSessionSnapshotForState(getState())?.transition === "idle") &&
    selectIdentityUserId(getState()) === userId &&
    getSessionGenerationForState(getState()) === session;
  // 单个键是否已被更新的本地意图取代（**按键**判定，不按键集合整体判定）。
  const isSupersededKey = (key: string): boolean =>
    readLocalIntentKeyEpoch(getState, key) > intentEpoch;
  /**
   * 本次写真正还可以发的 payload：**每次发写前按当前键 epoch 重算**。
   *
   * 部分重叠的正确语义：被后续意图改过的键丢弃（旧值绝不写回），仍有效的键
   * 照常发出；只有**全部**意图键都被取代才整次放弃。否则「排入
   * {uiPlugins, sidebarWidth:320} → 排入 {sidebarWidth:321}」会连 uiPlugins
   * 一起丢掉，而后续 payload 并不携带它（PLUGIN-PERSIST-PARTIAL-OVERLAP-001）。
   */
  const resolveEffectiveWrite = () => {
    const patchChanges = persistencePlan.settingsPatch?.changes ?? {};
    const effectiveChanges: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patchChanges)) {
      if (!isSupersededKey(key)) effectiveChanges[key] = value;
    }
    const effectiveIntentKeys = intentKeys.filter((key) => !isSupersededKey(key));
    const effectivePersistedKeys = Object.keys(effectiveChanges).filter(
      (key) => key !== "schemaVersion",
    );
    return { effectiveChanges, effectiveIntentKeys, effectivePersistedKeys };
  };
  type EffectiveWrite = ReturnType<typeof resolveEffectiveWrite>;
  const performWrite = async (): Promise<EffectiveWrite> => {
    // 便宜收紧（非原子）：每次真正发写之前重算一次有效 payload —— 首次与重试
    // 各一次。窗口从「退避 200ms + 一次网络往返」缩到一次函数调用。最终一致性
    // 仍由同账号串行队列保证：新意图的写排在队尾、紧接本次之后执行。
    // 抛哨兵错误（而不是普通 Error）：被取代 ≠ 失败，调用方应正常 resolve。
    if (!isSameAccountSession()) {
      throw new SettingsWriteSupersededError();
    }
    const effective = resolveEffectiveWrite();
    // 全部意图键都已被更新的意图接管：本次没有还要负责的键，整次放弃。
    if (effective.effectiveIntentKeys.length === 0) {
      throw new SettingsWriteSupersededError();
    }
    const nextDefaultAgentId =
      normalizeDefaultAgentIdSetting(
        persistencePlan.normalizedChanges.defaultAgentId,
      ) ?? null;
    // defaultAgentId 的 register 副作用也按有效键守卫：被更新意图改过时不得把
    // 旧值写进 register（那条意图自己的写会落新值）。守卫要传进 register 内部：
    // 它自己还会 await 一次远端读，返回后账号/意图可能已经变了，那时才真正发写。
    if (
      hasOwn(changes, "defaultAgentId") &&
      previousDefaultAgentId !== (nextDefaultAgentId ?? SYSTEM_DEFAULT_AGENT_ID) &&
      !isSupersededKey("defaultAgentId")
    ) {
      await persistDefaultAgentRegister(
        dispatch as unknown as (action: unknown) => {
          unwrap: () => Promise<unknown>;
        },
        getState as unknown as () => {
          db: { entities: Record<string, unknown> };
        },
        userId,
        nextDefaultAgentId,
        () => isSameAccountSession() && !isSupersededKey("defaultAgentId"),
      );
    }
    // register 的 await 之后必须重核会话并**重算**有效 payload：await 前的快照
    // 可能已经过期（期间切了账号/代次，或同键被新意图接管）。沿用旧快照会把
    // 失效账号的旧值写出去（SETTINGS-REGISTER-AWAIT-STALE-WRITE-001）。
    if (!isSameAccountSession()) {
      throw new SettingsWriteSupersededError();
    }
    const effectiveAfterAwait = resolveEffectiveWrite();
    if (effectiveAfterAwait.effectiveIntentKeys.length === 0) {
      throw new SettingsWriteSupersededError();
    }
    if (
      persistencePlan.settingsPatch &&
      Object.keys(effectiveAfterAwait.effectiveChanges).length > 0
    ) {
      await dispatch(
        (getSettingDbActionThunks().persistSettingsRecord ?? persistSettingsRecord)({
          dbKey: persistencePlan.settingsPatch.dbKey,
          data: effectiveAfterAwait.effectiveChanges,
        }),
      ).unwrap();
    }
    return effectiveAfterAwait;
  };
  // 写成功即收敛已有的失败状态：本次覆盖了失败状态里剩下的全部键 → 清空；
  // 只覆盖一部分 → 剔除已覆盖的键（剩下的继续可见）；其它账号的状态不动。
  const settleSettingsWriteFailureAfterSuccess = (effective: EffectiveWrite) => {
    if (!isSameAccountSession()) return;
    const existing = owner.getRuntimeSnapshot().lastWriteFailure;
    if (!existing) return;
    const next = resolveSettingsWriteFailureAfterSuccess({
      failure: existing,
      accountId: userId,
      intentKeys: effective.effectiveIntentKeys,
      persistedKeys: effective.effectivePersistedKeys,
    });
    // 同一引用 = 跨账号状态，本次成功与它无关，不 dispatch。
    if (next === existing) return;
    owner.recordSettingsWriteFailure(next);
  };
  // Preserve persistence ordering for overlapping writes by this account.
  // Local UI/Owner publication above remains immediate and optimistic.
  await enqueueAccountSettingsWrite(getState, userId, async () => {
    let firstFailureAt = 0;
    try {
      const effective = await performWrite();
      settleSettingsWriteFailureAfterSuccess(effective);
      return;
    } catch (firstError) {
      // 被更新的本地意图取代（写前复查就已放弃）：不是失败，正常 resolve。
      // 新意图自己的写正在正常进行，调用方 / UI 不该看到「保存失败」。
      if (isSettingsWriteSupersededError(firstError)) return;
      firstFailureAt = Date.now();
      // 账号 / 会话代次变了：这条意图不属于任何账号，放弃重试也不留状态。
      if (!isSameAccountSession()) return;
      await delaySettingsWriteRetry(SETTINGS_WRITE_RETRY_BACKOFF_MS);
      try {
        // 重试前重算有效 payload：只保留仍未被同键新意图接管的键。
        const effective = await performWrite();
        settleSettingsWriteFailureAfterSuccess(effective);
        return;
      } catch (retryError) {
        // 重试本身被世代复查拦下（全部键已被接管）：同样是「被取代」，不是失败。
        if (isSettingsWriteSupersededError(retryError)) return;
        // Retry failed too: keep the optimistic local value (never roll back a
        // newer local edit) and record a readable failure + reconciliation
        // verdict for the UI. The rejection still bubbles to the caller.
        // A newer local intent that arrived in the meantime owns the outcome:
        // do not leave a stale failure state behind for it (and do not reject).
        if (!isSameAccountSession()) return;
        // 对账键集合与真正发出的 payload 同语义：只看本次仍负责的键。
        const effective = resolveEffectiveWrite();
        // 期间全部键都被后续意图接管：这条意图已经没有要负责的键，
        // 既不记失败状态也不 reject（与写前被取代同口径）。
        if (effective.effectiveIntentKeys.length === 0) return;
        const failure = await describeSettingsWriteFailure({
          getState: getState as unknown as () => unknown,
          accountId: userId,
          intentEpoch,
          intentKeys: effective.effectiveIntentKeys,
          persistedKeys: effective.effectivePersistedKeys,
          at: firstFailureAt,
        });
        if (!isSameAccountSession()) return;
        // 对账本身也要 await 远端：返回后必须重新按键核验。期间被新意图接管的键
        // 不属于这条旧请求，不能把它们的过期失败告警发给用户
        // （SETTINGS-RECONCILE-SUPERSEDED-FAILURE-001）。
        const ownedAfterReconcile = new Set(
          resolveEffectiveWrite().effectiveIntentKeys,
        );
        const ownedKeys = failure.keys.filter((key) => ownedAfterReconcile.has(key));
        // 全部键都被接管：不记失败、不 reject（与写前被取代同口径）。
        if (ownedKeys.length === 0) return;
        owner.recordSettingsWriteFailure({
            ...failure,
            keys: ownedKeys,
            unresolvedKeys: failure.unresolvedKeys.filter((key) =>
              ownedAfterReconcile.has(key),
            ),
        });
        throw retryError;
      }
    }
  });
  // No post-await client-state publication: completion order is not intent order.
  return persistencePlan.normalizedChanges;
});

/** Bind the domain writer to the existing per-account queue, retries and DB merge writes. */
export function bindUserPreferencesToSettings(
  store: { getState: () => unknown; dispatch: (action: any) => any },
  core: PreferenceSessionSource | null | undefined,
  allowLocalIdentity = false,
) {
  const owner = getUserPreferencesStore(store.getState);
  const readSession = () => {
    const snapshot = core?.getSnapshot() ?? getSessionSnapshotForState(store.getState());
    if (snapshot) return preferenceSessionFromSnapshot(snapshot);
    const accountId = allowLocalIdentity ? selectIdentityUserId(store.getState()) : undefined;
    return accountId ? { accountId, generation: undefined } : null;
  };
  owner.bindPersistence((patch, expected: UserPreferencesSession) => {
    const current = readSession();
    if (!current || current.accountId !== expected.accountId || current.generation !== expected.generation) {
      throw new Error("Account session is changing.");
    }
    return store.dispatch(persistSettingsChanges(patch)).unwrap();
  });
  if (core?.subscribe) {
    return bindUserPreferencesSession(owner, { getSnapshot: () => core.getSnapshot(), subscribe: core.subscribe.bind(core) });
  }
  owner.setSession(readSession());
  return () => owner.setSession(null);
}

// Compatibility for callers still exercising the legacy thunk transport.
export const setAccountChatDisplayPreferences = createAsyncThunk(
  "settings/setAccountChatDisplayPreferences",
  async (changes: Partial<ChatUiPreferences>, { dispatch }) =>
    dispatch(persistSettingsChanges(changes)).unwrap(),
);

export const setSettings = createAsyncThunk(
  "settings/setSettings",
  async (changes: SettingsPayload & UserPreferencePatch, { dispatch }) => {
    if (USER_PREFERENCE_KEYS.some((key) => !ACCOUNT_POLICY_KEYS.some((policyKey) => policyKey === key) && hasOwn(changes, key))) {
      if (CHAT_UI_PREFERENCE_KEYS.some((key) => hasOwn(changes, key))) {
        throw new Error("Chat display preferences must use setAccountChatDisplayPreferences.");
      }
      throw new Error("User preferences must use userPreferencesStore.");
    }
    return dispatch(persistSettingsChanges(changes)).unwrap();
  },
);

export const setUiPluginState = createAsyncThunk<void, { id: "music" | "calendar"; value: "enabled" | "disabled"; session: ReturnType<typeof getSessionSnapshotForState> }, { state: any }>(
  "settings/setUiPluginState", async ({ id, value, session }, { dispatch, getState }) => {
    const current = getSessionSnapshotForState(getState());
    if (!session || session.transition !== "idle" || current?.transition !== "idle" || current.activeAccountId !== session.activeAccountId || current.sessionGeneration !== session.sessionGeneration) throw new Error("Session changed; reopen plugin configuration.");
    const plugin = getUserPreferencesStore(getState).getRuntimeSnapshot().plugins;
    if (!plugin || plugin.accountId !== current.activeAccountId || plugin.generation !== current.sessionGeneration) throw new Error("Plugin settings are not hydrated for this session.");
    await dispatch(setSettings({ uiPlugins: { ...plugin.value, [id]: value } })).unwrap();
  },
);
