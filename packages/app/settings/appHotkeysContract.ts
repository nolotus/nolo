export type SendKeyMode = "enter" | "mod+enter";

export const DEFAULT_SEND_KEY_MODE: SendKeyMode = "enter";

export type HotkeyGroupId = "navigation" | "chat" | "document" | "sequences";

export const HOTKEY_GROUP_ORDER: readonly HotkeyGroupId[] = [
  "navigation",
  "chat",
  "document",
  "sequences",
];

export const HOTKEY_GROUP_META: Readonly<
  Record<HotkeyGroupId, { readonly labelKey: string; readonly defaultLabel: string }>
> = {
  navigation: {
    labelKey: "settings.productivity.shortcuts.groups.navigation",
    defaultLabel: "全局与导航",
  },
  chat: {
    labelKey: "settings.productivity.shortcuts.groups.chat",
    defaultLabel: "对话与 AI",
  },
  document: {
    labelKey: "settings.productivity.shortcuts.groups.document",
    defaultLabel: "文档编辑",
  },
  sequences: {
    labelKey: "settings.productivity.shortcuts.groups.sequences",
    defaultLabel: "双键极速跳转",
  },
};

export const APP_HOTKEY_IDS = [
  "nav.commandPalette",
  "nav.toggleSidebar",
  "help.cheatSheet",
  "chat.new",
  "chat.toggleObjectAssistant",
  "chat.deleteCurrent",
  "chat.stopGeneration",
  "doc.save",
  "nav.goChat",
  "nav.goExplore",
  "nav.goMemory",
  "nav.goAutomations",
  "nav.goSettings",
] as const;

export type AppHotkeyId = (typeof APP_HOTKEY_IDS)[number];

/**
 * Custom binding stored in user preferences:
 * - string: single chord (e.g. "Mod+K", "Alt+N")
 * - readonly string[]: multi-step sequence (e.g. ["G", "C"])
 * - null: explicitly unbound/disabled by user
 */
export type CustomHotkeyValue = string | readonly string[] | null;

export type CustomHotkeysRecord = Readonly<
  Partial<Record<AppHotkeyId, CustomHotkeyValue>>
>;

/**
 * Tuple representation used when persisting `customHotkeys` through `patchAction` / `/api/v1/db/patch`.
 * Storing an array (rather than a plain object) guarantees atomic replacement in `deepMerge`:
 * - `[]` atomically clears all overrides on Reset All
 * - `[id, null]` preserves explicit disabled bindings instead of triggering `deepMerge`'s `null -> delete key`
 * - omitted reset keys do not resurrect from older persisted object properties
 */
export type SerializedCustomHotkeyEntry = readonly [
  AppHotkeyId,
  CustomHotkeyValue,
];

export const EMPTY_CUSTOM_HOTKEYS: CustomHotkeysRecord = Object.freeze({});

export interface AppHotkeyCatalogEntry {
  readonly id: AppHotkeyId;
  readonly group: HotkeyGroupId;
  readonly labelKey: string;
  readonly defaultLabel: string;
  readonly defaultBinding: string | readonly string[];
  readonly alternates?: readonly string[];
  readonly customizable: boolean;
  readonly ignoreInputs?: boolean | "auto";
}

export const APP_HOTKEY_CATALOG: readonly AppHotkeyCatalogEntry[] =
  Object.freeze([
    {
      id: "nav.commandPalette",
      group: "navigation",
      labelKey: "settings.productivity.shortcuts.commandPalette",
      defaultLabel: "搜索与命令面板",
      defaultBinding: "Mod+K",
      customizable: true,
    },
    {
      id: "nav.toggleSidebar",
      group: "navigation",
      labelKey: "toggleSidebar",
      defaultLabel: "切换侧边栏",
      defaultBinding: "Mod+B",
      customizable: true,
    },
    {
      id: "help.cheatSheet",
      group: "navigation",
      labelKey: "settings.productivity.shortcuts.cheatSheet",
      defaultLabel: "快捷键速查面板",
      defaultBinding: "Mod+/",
      alternates: Object.freeze(["?"]),
      customizable: true,
    },
    {
      id: "chat.new",
      group: "chat",
      labelKey: "settings.productivity.shortcuts.newChat",
      defaultLabel: "新建对话",
      defaultBinding: "Mod+Shift+O",
      alternates: Object.freeze(["Mod+N"]),
      customizable: true,
    },
    {
      id: "chat.toggleObjectAssistant",
      group: "chat",
      labelKey: "settings.productivity.shortcuts.objectAssistant",
      defaultLabel: "切换页面 AI 助手",
      defaultBinding: "Mod+J",
      customizable: true,
    },
    {
      id: "chat.deleteCurrent",
      group: "chat",
      labelKey: "settings.productivity.shortcuts.deleteDialog",
      defaultLabel: "删除当前会话",
      defaultBinding: "Mod+Backspace",
      customizable: true,
      ignoreInputs: true,
    },
    {
      id: "chat.stopGeneration",
      group: "chat",
      labelKey: "settings.productivity.shortcuts.stopGeneration",
      defaultLabel: "停止 AI 生成",
      defaultBinding: "Escape",
      customizable: false,
    },
    {
      id: "doc.save",
      group: "document",
      labelKey: "settings.productivity.shortcuts.saveDoc",
      defaultLabel: "保存当前文档",
      defaultBinding: "Mod+S",
      customizable: true,
    },
    {
      id: "nav.goChat",
      group: "sequences",
      labelKey: "settings.productivity.shortcuts.goChat",
      defaultLabel: "前往新建对话",
      defaultBinding: Object.freeze(["G", "C"]),
      customizable: true,
    },
    {
      id: "nav.goExplore",
      group: "sequences",
      labelKey: "settings.productivity.shortcuts.goExplore",
      defaultLabel: "前往 AI 广场",
      defaultBinding: Object.freeze(["G", "E"]),
      customizable: true,
    },
    {
      id: "nav.goMemory",
      group: "sequences",
      labelKey: "settings.productivity.shortcuts.goMemory",
      defaultLabel: "前往长期记忆",
      defaultBinding: Object.freeze(["G", "M"]),
      customizable: true,
    },
    {
      id: "nav.goAutomations",
      group: "sequences",
      labelKey: "settings.productivity.shortcuts.goAutomations",
      defaultLabel: "前往自动化",
      defaultBinding: Object.freeze(["G", "A"]),
      customizable: true,
    },
    {
      id: "nav.goSettings",
      group: "sequences",
      labelKey: "settings.productivity.shortcuts.goSettings",
      defaultLabel: "前往快捷键设置",
      defaultBinding: Object.freeze(["G", "S"]),
      customizable: true,
    },
  ]);

export const APP_HOTKEY_BY_ID: Readonly<
  Record<AppHotkeyId, AppHotkeyCatalogEntry>
> = Object.freeze(
  Object.fromEntries(
    APP_HOTKEY_CATALOG.map((entry) => [entry.id, entry]),
  ) as Record<AppHotkeyId, AppHotkeyCatalogEntry>,
);

const MAX_CHORD_LENGTH = 48;
const MAX_SEQUENCE_STEPS = 4;
const CONTROL_OR_SPACE_ONLY_RE = /[\x00-\x1f\x7f]/;

export function isAppHotkeyId(value: string): value is AppHotkeyId {
  return Object.prototype.hasOwnProperty.call(APP_HOTKEY_BY_ID, value);
}

export function sanitizeHotkeyChordString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_CHORD_LENGTH ||
    CONTROL_OR_SPACE_ONLY_RE.test(trimmed) ||
    /\s/.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

export function areHotkeyBindingsEqual(
  a: CustomHotkeyValue | undefined,
  b: CustomHotkeyValue | undefined,
): boolean {
  if (a === b) return true;
  if (a == null || b == null) return false;
  if (typeof a === "string" && typeof b === "string") {
    return a.toLowerCase() === b.toLowerCase();
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every(
      (step, idx) =>
        typeof step === "string" &&
        typeof b[idx] === "string" &&
        step.toLowerCase() === b[idx]!.toLowerCase(),
    );
  }
  return false;
}

export function normalizeCustomHotkeyValue(
  raw: unknown,
): CustomHotkeyValue | undefined {
  if (raw === null) return null;
  if (typeof raw === "string") {
    const chord = sanitizeHotkeyChordString(raw);
    return chord ?? undefined;
  }
  if (Array.isArray(raw)) {
    if (raw.length === 0 || raw.length > MAX_SEQUENCE_STEPS) return undefined;
    const steps: string[] = [];
    for (const item of raw) {
      const chord = sanitizeHotkeyChordString(item);
      if (!chord) return undefined;
      steps.push(chord);
    }
    if (steps.length === 1) return steps[0]!;
    return Object.freeze(steps);
  }
  return undefined;
}

export function normalizeCustomHotkeysRecord(
  raw: unknown,
): CustomHotkeysRecord {
  if (!raw || typeof raw !== "object") {
    return EMPTY_CUSTOM_HOTKEYS;
  }

  const next: Partial<Record<AppHotkeyId, CustomHotkeyValue>> = {};
  let count = 0;

  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!Array.isArray(entry) || entry.length !== 2) continue;
      const [idCandidate, rawValue] = entry;
      if (typeof idCandidate !== "string" || !isAppHotkeyId(idCandidate)) {
        continue;
      }
      const def = APP_HOTKEY_BY_ID[idCandidate];
      if (!def.customizable) continue;
      const normalized = normalizeCustomHotkeyValue(rawValue);
      if (normalized === undefined) continue;
      if (areHotkeyBindingsEqual(normalized, def.defaultBinding)) {
        if (Object.prototype.hasOwnProperty.call(next, idCandidate)) {
          delete next[idCandidate];
          count -= 1;
        }
        continue;
      }
      if (!Object.prototype.hasOwnProperty.call(next, idCandidate)) {
        count += 1;
      }
      next[idCandidate] = normalized;
    }
    return count === 0 ? EMPTY_CUSTOM_HOTKEYS : Object.freeze(next);
  }

  const source = raw as Record<string, unknown>;
  for (const id of APP_HOTKEY_IDS) {
    if (!Object.prototype.hasOwnProperty.call(source, id)) continue;
    const def = APP_HOTKEY_BY_ID[id];
    if (!def.customizable) continue;
    const normalized = normalizeCustomHotkeyValue(source[id]);
    if (normalized === undefined) continue;
    if (areHotkeyBindingsEqual(normalized, def.defaultBinding)) continue;
    next[id] = normalized;
    count += 1;
  }

  return count === 0 ? EMPTY_CUSTOM_HOTKEYS : Object.freeze(next);
}

export function serializeCustomHotkeysForStorage(
  raw: unknown,
): readonly SerializedCustomHotkeyEntry[] {
  const normalized = normalizeCustomHotkeysRecord(raw);
  const entries: SerializedCustomHotkeyEntry[] = [];
  for (const id of APP_HOTKEY_IDS) {
    if (!Object.prototype.hasOwnProperty.call(normalized, id)) continue;
    const value = normalized[id];
    if (value === undefined) continue;
    entries.push(
      Object.freeze([
        id,
        Array.isArray(value) ? Object.freeze([...value]) : value,
      ] as const),
    );
  }
  return Object.freeze(entries);
}

export function resolveEffectiveHotkeyBinding(
  id: AppHotkeyId,
  customHotkeys?: CustomHotkeysRecord | null,
): CustomHotkeyValue {
  const def = APP_HOTKEY_BY_ID[id];
  if (
    def.customizable &&
    customHotkeys &&
    Object.prototype.hasOwnProperty.call(customHotkeys, id)
  ) {
    const override = customHotkeys[id];
    if (override !== undefined) return override;
  }
  return def.defaultBinding;
}

export function resolveEffectiveHotkeyCandidates(
  id: AppHotkeyId,
  customHotkeys?: CustomHotkeysRecord | null,
): readonly (string | readonly string[])[] {
  const def = APP_HOTKEY_BY_ID[id];
  if (
    def.customizable &&
    customHotkeys &&
    Object.prototype.hasOwnProperty.call(customHotkeys, id)
  ) {
    const override = customHotkeys[id];
    if (override === null) return [];
    if (override !== undefined) return [override];
  }
  return def.alternates && def.alternates.length > 0
    ? [def.defaultBinding, ...def.alternates]
    : [def.defaultBinding];
}

export function isCustomHotkeyModified(
  id: AppHotkeyId,
  customHotkeys?: CustomHotkeysRecord | null,
): boolean {
  if (
    !customHotkeys ||
    !Object.prototype.hasOwnProperty.call(customHotkeys, id)
  ) {
    return false;
  }
  const override = customHotkeys[id];
  if (override === undefined) return false;
  return !areHotkeyBindingsEqual(override, APP_HOTKEY_BY_ID[id].defaultBinding);
}

export function resolvePrimaryModPressed(
  event: { metaKey?: boolean; ctrlKey?: boolean },
  isMac: boolean = typeof window !== "undefined" &&
    /Mac|iPod|iPhone|iPad/.test(window.navigator?.platform ?? ""),
): boolean {
  const meta = Boolean(event.metaKey);
  const ctrl = Boolean(event.ctrlKey);
  return isMac ? meta && !ctrl : ctrl && !meta;
}

export function matchesSendKeyMode({
  key,
  shiftKey,
  altKey = false,
  modKey = false,
  sendKeyMode = DEFAULT_SEND_KEY_MODE,
}: {
  key: string;
  shiftKey: boolean;
  altKey?: boolean;
  modKey?: boolean;
  sendKeyMode?: SendKeyMode;
}): boolean {
  if (key !== "Enter" || shiftKey || altKey) return false;
  if (sendKeyMode === "mod+enter") {
    return Boolean(modKey);
  }
  return true;
}
