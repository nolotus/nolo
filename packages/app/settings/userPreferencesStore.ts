import { ReactReduxContext } from "core/plainStoreReact";
import { MEDIA_ALLOWANCE_MAX } from "./mediaAllowanceClient";
import type { SettingsWriteFailure } from "./settingTypes";
import { createContext, useContext, useMemo, useSyncExternalStore } from "react";

import { DEFAULT_CHAT_UI_PREFERENCES, type ChatUiPreferences } from "./accountChatDisplayOwner";
export { CHAT_UI_PREFERENCE_KEYS, type ChatUiPreferences } from "./accountChatDisplayOwner";

import { DEFAULT_AUTO_APPROVED_SELF_UPDATE_FIELDS, normalizeAgentUpdateFieldList, type AgentUpdateField } from "ai/policy/selfUpdateFields";
import { DEFAULT_SYSTEM_AGENT_CAPABILITIES } from "ai/tools/agentCapabilities";
import { normalizeEnabledPromptSkills } from "ai/skills/userPromptSkillSlugs";
import { normalizeEnabledSkills, resolveUserEnabledSkills } from "ai/skills/userSkills";
import { normalizeSystemBuiltinSkills, resolveDefaultAgentIdSetting } from "./settingNormalizers";
import { SYSTEM_DEFAULT_AGENT_ID } from "./settingTypes";
import {
  DEFAULT_SEND_KEY_MODE,
  EMPTY_CUSTOM_HOTKEYS,
  normalizeCustomHotkeysRecord,
  type CustomHotkeysRecord,
  type SendKeyMode,
} from "./appHotkeysContract";

export type QuickChatRuntimeTarget = Readonly<{
  kind: "server" | "machine";
  machineId?: string;
  serverOrigin?: string;
}>;

type AccountPolicy = {
  enabledPromptSkills: readonly string[];
  // Absence (not an own property) enables the legacy prompt-skill fallback.
  enabledSkills?: readonly string[];
  autoApproveSelfUpdateFields: readonly AgentUpdateField[];
  aiRecentContentLimit: number;
  systemBuiltinSkills: Readonly<Record<string, boolean>>;
  maxExecutionTime: number;
  maxCost: number;
  defaultAgentId: string;
  quickChatAutoAgentId: string;
  quickChatRuntimeTarget?: QuickChatRuntimeTarget;
};

const policyDefaults: AccountPolicy = {
  enabledPromptSkills: Object.freeze([]),
  autoApproveSelfUpdateFields: Object.freeze([...DEFAULT_AUTO_APPROVED_SELF_UPDATE_FIELDS]),
  aiRecentContentLimit: 50,
  systemBuiltinSkills: Object.freeze({ ...DEFAULT_SYSTEM_AGENT_CAPABILITIES }),
  maxExecutionTime: 600_000,
  maxCost: 1,
  defaultAgentId: SYSTEM_DEFAULT_AGENT_ID,
  quickChatAutoAgentId: "",
};

export const ACCOUNT_POLICY_KEYS: readonly (keyof AccountPolicy)[] = [
  ...Object.keys(policyDefaults) as (keyof AccountPolicy)[], "enabledSkills", "quickChatRuntimeTarget",
];

const DEFAULT_SHORTCUTS = Object.freeze({
  heading: true, ulist: true, olist: true, quote: true, code: true, tasklist: true,
});

type Widen<T> = T extends boolean ? boolean : T extends number ? number :
  T extends object ? { readonly [K in keyof T]: Widen<T[K]> } : T;

const defaults = Object.freeze({
  ...DEFAULT_CHAT_UI_PREFERENCES,
  editorDefaultMode: "markdown" as "markdown" | "block",
  editorLightCodeTheme: "default" as string,
  editorDarkCodeTheme: "okaidia" as string,
  editorWordCountEnabled: true,
  editorShortcuts: DEFAULT_SHORTCUTS,
  editorFontSize: 14,
  editorAutoSave: true,
  editorAutoSaveInterval: 30,
  editorLineNumbers: false,
  editorWordWrap: true,
  editorSpellCheck: true,
  editorTabSize: 2,
  editorFontFamily: "SF Mono, Monaco, Cascadia Code, Roboto Mono, monospace" as string,
  ocrModel: "google_document_ocr" as "none" | "google_document_ocr" | "olm_ocr",
  sendKeyMode: DEFAULT_SEND_KEY_MODE as SendKeyMode,
  customHotkeys: EMPTY_CUSTOM_HOTKEYS as CustomHotkeysRecord,
  hotkeyHintsEnabled: true,
  suspendCharacterKeys: false,
  developerModeEnabled: false,
  diagnosticModeEnabled: false,
});

export type UserPreferences = Omit<Widen<typeof defaults>, "sendKeyMode" | "customHotkeys"> & {
  readonly sendKeyMode: SendKeyMode;
  readonly customHotkeys: CustomHotkeysRecord;
} & Readonly<AccountPolicy>;
export const DEFAULT_USER_PREFERENCES: UserPreferences = Object.freeze({ ...defaults, ...policyDefaults });
export type UserPreferencePatch = Partial<UserPreferences>;
export type EditorPreferences = Pick<UserPreferences, Extract<keyof UserPreferences, `editor${string}`>>;
export const USER_PREFERENCE_KEYS = [...Object.keys(defaults) as (keyof UserPreferences)[], ...ACCOUNT_POLICY_KEYS];

export function pickUserPreferences(record: unknown): UserPreferencePatch {
  if (!record || typeof record !== "object") return {};
  const source = record as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  for (const key of USER_PREFERENCE_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
    const value = source[key];
    switch (key) {
      case "enabledPromptSkills":
        patch[key] = Object.freeze(normalizeEnabledPromptSkills(value));
        break;
      case "enabledSkills":
        patch[key] = Object.freeze(normalizeEnabledSkills(value));
        break;
      case "defaultAgentId":
        patch[key] = resolveDefaultAgentIdSetting(value);
        break;
      case "autoApproveSelfUpdateFields":
        patch[key] = Object.freeze(normalizeAgentUpdateFieldList(value, DEFAULT_AUTO_APPROVED_SELF_UPDATE_FIELDS));
        break;
      case "systemBuiltinSkills":
        patch[key] = Object.freeze(normalizeSystemBuiltinSkills(value, DEFAULT_SYSTEM_AGENT_CAPABILITIES));
        break;
      case "quickChatRuntimeTarget": {
        const target = value as Partial<QuickChatRuntimeTarget> | null | undefined;
        if (target?.kind === "server" || target?.kind === "machine") {
          patch[key] = Object.freeze({
            kind: target.kind,
            ...(typeof target.machineId === "string" ? { machineId: target.machineId } : {}),
            ...(typeof target.serverOrigin === "string" ? { serverOrigin: target.serverOrigin } : {}),
          });
        }
        break;
      }
      case "editorDefaultMode":
        if (value === "markdown" || value === "block") patch[key] = value;
        break;
      case "ocrModel":
        if (value === "none" || value === "olm_ocr" || value === "google_document_ocr") patch[key] = value;
        break;
      case "sendKeyMode":
        if (value === "enter" || value === "mod+enter") patch[key] = value;
        break;
      case "customHotkeys":
        if (value && typeof value === "object") patch[key] = normalizeCustomHotkeysRecord(value);
        break;
      case "editorShortcuts": {
        if (!value || typeof value !== "object" || Array.isArray(value)) break;
        const shortcuts: Record<keyof typeof DEFAULT_SHORTCUTS, boolean> = { ...DEFAULT_SHORTCUTS };
        for (const name of Object.keys(shortcuts) as (keyof typeof shortcuts)[]) {
          const candidate = (value as Record<string, unknown>)[name];
          if (typeof candidate === "boolean") shortcuts[name] = candidate;
        }
        patch[key] = Object.freeze(shortcuts);
        break;
      }
      default:
        if (typeof value === typeof DEFAULT_USER_PREFERENCES[key] &&
            (typeof value !== "number" || Number.isFinite(value))) patch[key] = value;
    }
  }
  return patch;
}

export type UserPreferencesSession = Readonly<{ accountId: string; generation?: number }>;
const sameSession = (a: UserPreferencesSession | null, b: UserPreferencesSession | null) =>
  a?.accountId === b?.accountId && a?.generation === b?.generation;

type PersistPreferences = (patch: UserPreferencePatch, expected: UserPreferencesSession) => Promise<unknown>;

type PreferenceRuntime = {
  autoApproveCredits: number;
  serverAuthorityEchoSeq: number;
  localIntentEpoch: number;
  localIntentKeyEpochs: Readonly<Record<string, number>>;
  lastWriteFailure: SettingsWriteFailure | null;
};
const DEFAULT_RUNTIME: PreferenceRuntime = Object.freeze({
  autoApproveCredits: 0, serverAuthorityEchoSeq: 0,
  localIntentEpoch: 0, localIntentKeyEpochs: Object.freeze({}), lastWriteFailure: null,
});

export function createUserPreferencesStore(initialPersist?: PersistPreferences) {
  let session: UserPreferencesSession | null = null;
  let snapshot = DEFAULT_USER_PREFERENCES;
  let runtime = DEFAULT_RUNTIME;
  let persist = initialPersist;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  const publishRuntime = (patch: Partial<PreferenceRuntime>) => {
    runtime = Object.freeze({ ...runtime, ...patch });
    notify();
  };
  const publish = (expected: UserPreferencesSession | null, record: unknown) => {
    if (!sameSession(session, expected)) return;
    const changes = pickUserPreferences(record);
    const next = { ...snapshot };
    let changed = false;
    for (const [key, value] of Object.entries(changes)) {
      const previous = snapshot[key as keyof UserPreferences];
      if (previous === value || (value && previous && typeof value === "object" && typeof previous === "object" &&
        Object.keys(previous).length === Object.keys(value).length &&
        Object.entries(value).every(([name, item]) => {
          if (!Object.hasOwn(previous, name)) return false;
          const prevItem = Reflect.get(previous, name);
          if (prevItem === item) return true;
          return Array.isArray(prevItem) && Array.isArray(item) && prevItem.length === item.length && prevItem.every((x, i) => x === item[i]);
        }))) continue;
      Object.assign(next, { [key]: value });
      changed = true;
    }
    if (!changed) return;
    snapshot = Object.freeze(next);
    notify();
  };
  const update = async (changes: UserPreferencePatch) => {
    const expected = session;
    if (!expected) throw new Error("User not found for persisting settings.");
    if (!persist) throw new Error("User preferences persistence is not bound.");
    const patch = pickUserPreferences(changes);
    if (Object.keys(patch).length === 0) return;
    const before = snapshot;
    const pending = persist(patch, expected);
    if (snapshot === before) publish(expected, patch);
    await pending;
  };
  return {
    getSnapshot: () => snapshot,
    getRuntimeSnapshot: () => runtime,
    bumpLocalIntentEpoch: (keys: readonly string[]) => {
      const localIntentEpoch = runtime.localIntentEpoch + 1;
      const localIntentKeyEpochs = { ...runtime.localIntentKeyEpochs };
      for (const key of keys) Object.defineProperty(localIntentKeyEpochs, key, {
        value: localIntentEpoch, enumerable: true, configurable: true,
      });
      publishRuntime({ localIntentEpoch, localIntentKeyEpochs: Object.freeze(localIntentKeyEpochs) });
      return localIntentEpoch;
    },
    recordSettingsWriteFailure: (lastWriteFailure: SettingsWriteFailure | null) => publishRuntime({ lastWriteFailure }),
    recordServerAuthorityEcho: (autoApproveCredits: number) => {
      if (Number.isFinite(autoApproveCredits)) publishRuntime({
        autoApproveCredits, serverAuthorityEchoSeq: runtime.serverAuthorityEchoSeq + 1,
      });
    },
    hydrateAutoApproveCredits: (autoApproveCredits: number, expectedSeq: number) => {
      if (runtime.serverAuthorityEchoSeq === expectedSeq) publishRuntime({ autoApproveCredits });
    },
    getServerSnapshot: () => DEFAULT_USER_PREFERENCES,
    getSession: () => session,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setSession: (next: UserPreferencesSession | null) => {
      if (sameSession(session, next)) return;
      runtime = Object.freeze({ ...runtime, ...(session ? { autoApproveCredits: 0 } : {}) });
      session = next;
      snapshot = DEFAULT_USER_PREFERENCES;
      notify();
    },
    bindPersistence: (write: PersistPreferences) => { persist = write; },
    hydrate: publish,
    applyLocalPatch: publish,
    updatePolicy: (changes: Partial<AccountPolicy>) => update(changes),
    setSystemBuiltinSkill: (id: string, enabled: boolean) => update({
      systemBuiltinSkills: { ...snapshot.systemBuiltinSkills, [id]: enabled },
    }),
    updateEditor: (changes: Partial<EditorPreferences>) => update(changes),
    updateChatUi: (changes: Partial<ChatUiPreferences>) => update(changes),
    setOcrModel: (ocrModel: UserPreferences["ocrModel"]) => update({ ocrModel }),
    setSendKeyMode: (sendKeyMode: SendKeyMode) => update({ sendKeyMode }),
    setCustomHotkeys: (customHotkeys: CustomHotkeysRecord) => update({ customHotkeys: normalizeCustomHotkeysRecord(customHotkeys) }),
    setHotkeyHintsEnabled: (hotkeyHintsEnabled: boolean) => update({ hotkeyHintsEnabled }),
    setSuspendCharacterKeys: (suspendCharacterKeys: boolean) => update({ suspendCharacterKeys }),
    setDeveloperMode: (enabled: boolean) => update(enabled
      ? { developerModeEnabled: true }
      : { developerModeEnabled: false, diagnosticModeEnabled: false }),
    setDiagnosticMode: (diagnosticModeEnabled: boolean) => snapshot.developerModeEnabled
      ? update({ diagnosticModeEnabled }) : Promise.resolve(),
    toggleEditorShortcut: (key: keyof typeof DEFAULT_SHORTCUTS) => update({
      editorShortcuts: { ...snapshot.editorShortcuts, [key]: !snapshot.editorShortcuts[key] },
    }),
  };
}

export type UserPreferencesStore = ReturnType<typeof createUserPreferencesStore>;
// The legacy thunk host and React's Redux-provider fallback share one owner.
const owners = new WeakMap<Function, UserPreferencesStore>();
export function getUserPreferencesStore(getState: Function): UserPreferencesStore {
  let owner = owners.get(getState);
  if (!owner) {
    owner = createUserPreferencesStore();
    owners.set(getState, owner);
  }
  return owner;
}

const defaultStore = createUserPreferencesStore();
export const UserPreferencesContext = createContext<UserPreferencesStore | null>(null);
export function useUserPreferencesActions(): UserPreferencesStore {
  const owner = useContext(UserPreferencesContext);
  const store = useContext(ReactReduxContext)?.store;
  return owner ?? (store ? getUserPreferencesStore(store.getState) : defaultStore);
}
export function useUserPreferencesSession() {
  const store = useUserPreferencesActions();
  return useSyncExternalStore(store.subscribe, store.getSession, () => null);
}
export function useUserPreference<T>(select: (value: UserPreferences) => T): T {
  const store = useUserPreferencesActions();
  return useSyncExternalStore(store.subscribe,
    () => select(store.getSnapshot()), () => select(store.getServerSnapshot()));
}
export const useChatUiPreferences = (): ChatUiPreferences => useUserPreference((value) => value);
export const useEditorWordCountEnabled = () => useUserPreference((value) => value.editorWordCountEnabled);
export const useOcrModel = () => useUserPreference((value) => value.ocrModel);
export const useSendKeyMode = (): SendKeyMode => useUserPreference((value) => value.sendKeyMode);
export const useCustomHotkeysPreference = (): CustomHotkeysRecord => useUserPreference((value) => value.customHotkeys);
export const useHotkeyHintsEnabled = (): boolean => useUserPreference((value) => value.hotkeyHintsEnabled);
export const useSuspendCharacterKeysPreference = (): boolean => useUserPreference((value) => value.suspendCharacterKeys);
export const useCopyDiagnosticsEnabled = () => useUserPreference((value) =>
  value.developerModeEnabled && value.diagnosticModeEnabled);

export function useEnabledSkills(): string[] {
  const enabledPromptSkills = useUserPreference((value) => value.enabledPromptSkills);
  const enabledSkills = useUserPreference((value) => value.enabledSkills);
  return useMemo(() => resolveUserEnabledSkills(enabledSkills === undefined
    ? { enabledPromptSkills }
    : { enabledSkills }), [enabledPromptSkills, enabledSkills]);
}

export function useAutoApproveCredits(): number {
  const owner = useUserPreferencesActions();
  return useSyncExternalStore(owner.subscribe, () => {
    const value = owner.getRuntimeSnapshot().autoApproveCredits;
    return Number.isFinite(value) && value >= 0 ? Math.min(value, MEDIA_ALLOWANCE_MAX) : 0;
  }, () => 0);
}

export function useLastWriteFailure(): SettingsWriteFailure | null {
  const owner = useUserPreferencesActions();
  return useSyncExternalStore(owner.subscribe, () => {
    const failure = owner.getRuntimeSnapshot().lastWriteFailure;
    return failure?.accountId === owner.getSession()?.accountId ? failure : null;
  }, () => null);
}
