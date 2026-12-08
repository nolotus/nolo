/**
 * Unified user-scoped Shortcuts (快捷方式) contract shared across
 * Server, Web/Desktop Rail, RN Mobile, and CLI/TUI.
 */

export const USER_SHORTCUTS_PATH = "/api/v1/users/me/shortcuts";
export const USER_SHORTCUTS_MAX_ITEMS = 12;
export const USER_SHORTCUTS_DB_KEY_PREFIX = "user-shortcuts:";

export const USER_SHORTCUT_TYPES = ["agent", "page", "table", "app", "dialog"] as const;
export type UserShortcutType = (typeof USER_SHORTCUT_TYPES)[number];

export interface UserShortcutIcon {
  kind: "emoji" | "lucide";
  value: string;
}

export interface UserShortcut {
  key: string;
  type: string;
  title: string;
  path: string;
  avatarFileId?: string | null;
  icon?: UserShortcutIcon | null;
  updatedAt?: number;
}

function normalizeShortcutIcon(raw: unknown): UserShortcutIcon | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const kind = obj.kind;
  const value = typeof obj.value === "string" ? obj.value.trim() : "";
  if ((kind === "emoji" || kind === "lucide") && value.length > 0 && value.length <= 64) {
    return { kind, value };
  }
  return undefined;
}

export interface UserShortcutsResponse {
  items: UserShortcut[];
  updatedAt: number | null;
}

export function userShortcutsDbKey(userId: string): string {
  return `${USER_SHORTCUTS_DB_KEY_PREFIX}${userId}`;
}

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const DOT_DOT_SEGMENT_RE = /(^|\/)\.\.(\/|$)/;

export function isValidShortcutPath(path: unknown): path is string {
  if (typeof path !== "string") return false;
  if (!path.startsWith("/") || path.startsWith("//")) return false;
  if (path.includes("\\") || CONTROL_CHAR_RE.test(path)) return false;
  const pathname = path.split(/[?#]/, 1)[0] ?? "";
  if (DOT_DOT_SEGMENT_RE.test(pathname)) return false;
  return true;
}

/**
 * Normalizes and deduplicates an untrusted shortcut list into at most
 * USER_SHORTCUTS_MAX_ITEMS clean UserShortcut entries.
 */
export function normalizeUserShortcuts(value: unknown): UserShortcut[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: UserShortcut[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    const key = typeof entry.key === "string" ? entry.key.trim() : "";
    const type = typeof entry.type === "string" ? entry.type.trim().toLowerCase() : "";
    const title = typeof entry.title === "string" ? entry.title.trim() : "";
    const path = typeof entry.path === "string" ? entry.path.trim() : "";
    if (!key || !type || !isValidShortcutPath(path)) continue;
    if (seen.has(key)) continue;
    seen.add(key);

    const normalized: UserShortcut = {
      key,
      type,
      title: title || key,
      path,
    };
    if (typeof entry.avatarFileId === "string" && entry.avatarFileId.trim().length > 0) {
      normalized.avatarFileId = entry.avatarFileId.trim();
    } else if (entry.avatarFileId === null) {
      normalized.avatarFileId = null;
    }
    const normalizedIcon = normalizeShortcutIcon(entry.icon);
    if (normalizedIcon !== undefined) {
      normalized.icon = normalizedIcon;
    }
    if (typeof entry.updatedAt === "number" && Number.isFinite(entry.updatedAt)) {
      normalized.updatedAt = entry.updatedAt;
    }
    result.push(normalized);
    if (result.length >= USER_SHORTCUTS_MAX_ITEMS) break;
  }
  return result;
}

/** Soft pastel palettes with legible foreground contrast, hashed deterministically by key. */
export const SHORTCUT_PASTEL_PALETTES: ReadonlyArray<{ bg: string; fg: string }> = [
  { bg: "#E8F0FE", fg: "#1A56DB" }, // soft blue
  { bg: "#FCE8F3", fg: "#9D174D" }, // soft rose
  { bg: "#E6F4EA", fg: "#137333" }, // soft green
  { bg: "#FEF3C7", fg: "#92400E" }, // soft amber
  { bg: "#EDE9FE", fg: "#5B21B6" }, // soft violet
  { bg: "#E0F2FE", fg: "#0369A1" }, // soft sky
  { bg: "#FFEDD5", fg: "#9A3412" }, // soft orange
  { bg: "#CCFBF1", fg: "#115E59" }, // soft teal
];

/** FNV-1a 32-bit hash for deterministic palette selection. */
export function hashShortcutKey(key: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function getShortcutPastelPalette(key: string): { bg: string; fg: string } {
  const index = hashShortcutKey(key || "shortcut") % SHORTCUT_PASTEL_PALETTES.length;
  return SHORTCUT_PASTEL_PALETTES[index]!;
}

/**
 * Extracts a crisp 1-2 character monogram from a shortcut title.
 * - For CJK / non-ASCII titles: first visible code point (e.g. "代码助手" -> "代").
 * - For multi-word ASCII titles: first two initials (e.g. "Code Helper" -> "CH").
 * - For single-word ASCII titles: first 1-2 characters uppercased (e.g. "Nolo" -> "NO" or "A" -> "A").
 */
export function getShortcutMonogram(title: string): string {
  const trimmed = (title ?? "").trim();
  if (!trimmed) return "?";
  const chars = Array.from(trimmed);
  const first = chars[0] ?? "?";
  // Non-ASCII (CJK, emoji, etc.) reads cleanly as a single glyph.
  if (first.charCodeAt(0) > 127) {
    return first;
  }
  const words = trimmed.split(/[\s_-]+/).filter(Boolean);
  if (words.length >= 2) {
    const a = Array.from(words[0]!)[0] ?? "";
    const b = Array.from(words[1]!)[0] ?? "";
    return `${a}${b}`.toUpperCase();
  }
  return chars.slice(0, 2).join("").toUpperCase();
}
