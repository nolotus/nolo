import {
  defineAppHotkeys,
  validateHotkey,
  type CustomHotkeys,
  type Hotkey,
} from "@tanstack/react-hotkeys";
import {
  APP_HOTKEY_IDS,
  normalizeCustomHotkeysRecord,
  type AppHotkeyId,
  type CustomHotkeysRecord,
} from "./appHotkeysContract";

/**
 * Lazy-loaded TanStack Hotkeys 1.0 declaration catalog.
 * Only import this module inside lazy chunks (GlobalHotkeysRuntime, Productivity)
 * so `@tanstack/hotkeys` stays 100% out of the initial SSR/home entry bundle.
 */
export const noloAppHotkeys = defineAppHotkeys({
  "nav.commandPalette": {
    hotkey: "Mod+K",
    meta: { name: "搜索与命令面板", group: "navigation" },
  },
  "nav.toggleSidebar": {
    hotkey: "Mod+B",
    meta: { name: "切换侧边栏", group: "navigation" },
  },
  "help.cheatSheet": {
    hotkey: { default: "Mod+/", alternates: ["?"] },
    meta: { name: "快捷键速查面板", group: "navigation" },
  },
  "chat.new": {
    hotkey: { default: "Mod+Shift+O", alternates: ["Mod+N"] },
    meta: { name: "新建对话", group: "chat" },
  },
  "chat.toggleObjectAssistant": {
    hotkey: "Mod+J",
    meta: { name: "切换页面 AI 助手", group: "chat" },
  },
  "chat.deleteCurrent": {
    hotkey: "Mod+Backspace",
    meta: { name: "删除当前会话", group: "chat" },
    options: { ignoreInputs: true },
  },
  "chat.stopGeneration": {
    hotkey: "Escape",
    meta: { name: "停止 AI 生成", group: "chat" },
  },
  "doc.save": {
    hotkey: "Mod+S",
    meta: { name: "保存当前文档", group: "document" },
  },
  "nav.goChat": {
    hotkey: ["G", "C"],
    meta: { name: "前往新建对话", group: "sequences" },
    options: { timeout: 1000 },
  },
  "nav.goExplore": {
    hotkey: ["G", "E"],
    meta: { name: "前往 AI 广场", group: "sequences" },
    options: { timeout: 1000 },
  },
  "nav.goMemory": {
    hotkey: ["G", "M"],
    meta: { name: "前往长期记忆", group: "sequences" },
    options: { timeout: 1000 },
  },
  "nav.goAutomations": {
    hotkey: ["G", "A"],
    meta: { name: "前往自动化", group: "sequences" },
    options: { timeout: 1000 },
  },
  "nav.goSettings": {
    hotkey: ["G", "S"],
    meta: { name: "前往快捷键设置", group: "sequences" },
    options: { timeout: 1000 },
  },
});

export type NoloAppHotkeys = typeof noloAppHotkeys;

declare module "@tanstack/react-hotkeys" {
  interface Register {
    appHotkeys: NoloAppHotkeys;
  }
}

function isValidRuntimeHotkey(
  candidate: string | readonly string[],
): candidate is Hotkey {
  if (typeof candidate === "string") {
    return validateHotkey(candidate).valid;
  }
  return (
    candidate.length > 0 &&
    candidate.every((step) => validateHotkey(step).valid)
  );
}

export function toTanstackCustomHotkeys(
  record: CustomHotkeysRecord,
): CustomHotkeys<NoloAppHotkeys> {
  const out: CustomHotkeys<NoloAppHotkeys> = {};
  for (const id of APP_HOTKEY_IDS) {
    if (!Object.prototype.hasOwnProperty.call(record, id)) continue;
    const raw = record[id];
    if (raw === null) {
      out[id] = null;
      continue;
    }
    if (raw !== undefined && isValidRuntimeHotkey(raw)) {
      out[id] = Array.isArray(raw) ? [...raw] : raw;
    }
  }
  return out;
}

export function fromTanstackCustomHotkeys(
  custom: CustomHotkeys<NoloAppHotkeys>,
): CustomHotkeysRecord {
  const plain: Partial<Record<AppHotkeyId, string | readonly string[] | null>> =
    {};
  for (const id of APP_HOTKEY_IDS) {
    if (!Object.prototype.hasOwnProperty.call(custom, id)) continue;
    const val = custom[id];
    if (val === undefined) continue;
    plain[id] = Array.isArray(val) ? [...val] : (val as string | null);
  }
  return normalizeCustomHotkeysRecord(plain);
}
