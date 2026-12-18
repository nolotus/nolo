import type React from "react";

export interface ParsedShortcut {
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
}

/**
 * Checks if the current platform is macOS / Apple keyboard convention.
 */
export const getIsMac = (): boolean => {
  return (
    typeof window !== "undefined" &&
    /Mac|iPod|iPhone|iPad/.test(window.navigator?.platform ?? "")
  );
};

export const getDeleteShortcut = (isMac = getIsMac()): string =>
  isMac ? "meta+backspace" : "ctrl+backspace";

function normalizePhysicalOrKeyToken(token: string): string {
  if (token.startsWith("[") && token.endsWith("]") && token.length > 2) {
    const code = token.slice(1, -1);
    if (/^key[a-z]$/i.test(code)) return code.slice(3).toLowerCase();
    if (/^digit[0-9]$/i.test(code)) return code.slice(5);
    if (code.toLowerCase() === "slash") return "/";
    if (code.toLowerCase() === "backslash") return "\\";
    if (code.toLowerCase() === "bracketleft") return "[";
    if (code.toLowerCase() === "bracketright") return "]";
    if (code.toLowerCase() === "backquote") return "`";
    if (code.toLowerCase() === "minus") return "-";
    if (code.toLowerCase() === "equal") return "=";
    return code.toLowerCase();
  }
  return token;
}

/**
 * Parses a shortcut string into a structured ParsedShortcut object.
 * Format: "ctrl+shift+delete", "Mod+K", "meta+backspace", etc.
 * "mod" maps to "meta" on Mac and "ctrl" on others.
 */
export const parseShortcut = (
  shortcutStr: string,
  isMac: boolean = getIsMac(),
): ParsedShortcut => {
  const parsed: ParsedShortcut = {
    ctrl: false,
    meta: false,
    alt: false,
    shift: false,
    key: "",
  };
  if (!shortcutStr) return parsed;

  const trimmedInput = shortcutStr.trim();
  if (trimmedInput === "+") {
    parsed.key = "+";
    return parsed;
  }

  const hasTrailingPlusKey = trimmedInput.endsWith("++");
  const normalizedInput = hasTrailingPlusKey
    ? trimmedInput.slice(0, -2)
    : trimmedInput;
  const parts = normalizedInput.toLowerCase().split("+");
  if (hasTrailingPlusKey) parts.push("+");

  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;

    if (trimmed === "ctrl" || trimmed === "control") {
      parsed.ctrl = true;
    } else if (
      trimmed === "meta" ||
      trimmed === "command" ||
      trimmed === "cmd" ||
      trimmed === "⌘"
    ) {
      parsed.meta = true;
    } else if (trimmed === "alt" || trimmed === "option" || trimmed === "opt") {
      parsed.alt = true;
    } else if (trimmed === "shift") {
      parsed.shift = true;
    } else if (trimmed === "mod") {
      if (isMac) {
        parsed.meta = true;
      } else {
        parsed.ctrl = true;
      }
    } else {
      parsed.key = normalizePhysicalOrKeyToken(trimmed);
    }
  }

  return parsed;
};

const SHIFTED_PUNCTUATION_KEYS = new Set([
  "?",
  "!",
  "@",
  "#",
  "$",
  "%",
  "^",
  "&",
  "*",
  "(",
  ")",
  "_",
  "+",
  "{",
  "}",
  "|",
  ":",
  '"',
  "<",
  ">",
  "~",
]);

/**
 * Matches a React or DOM KeyboardEvent against a shortcut string.
 */
export const matchShortcut = (
  event: KeyboardEvent | React.KeyboardEvent,
  shortcutStr: string,
  isMac: boolean = getIsMac(),
): boolean => {
  if (!shortcutStr) return false;

  const parsed = parseShortcut(shortcutStr, isMac);

  if (event.ctrlKey !== parsed.ctrl) return false;
  if (event.metaKey !== parsed.meta) return false;
  if (event.altKey !== parsed.alt) return false;

  const allowImplicitShift =
    !parsed.shift && SHIFTED_PUNCTUATION_KEYS.has(parsed.key);
  if (!allowImplicitShift && event.shiftKey !== parsed.shift) return false;

  const eventKey = (event.key ?? "").toLowerCase();

  if (parsed.key === "backspace" && eventKey === "backspace") return true;
  if (parsed.key === "delete" && eventKey === "delete") return true;
  if (parsed.key === "del" && eventKey === "delete") return true;
  if (parsed.key === "enter" && eventKey === "enter") return true;
  if (parsed.key === "esc" && eventKey === "escape") return true;
  if (parsed.key === "escape" && eventKey === "escape") return true;
  if (parsed.key === "space" && (eventKey === " " || eventKey === "spacebar")) {
    return true;
  }

  return eventKey === parsed.key;
};

function formatKeyCapDisplay(rawKey: string, resolvedIsMac: boolean): string {
  if (rawKey === "backspace") return resolvedIsMac ? "⌫" : "Backspace";
  if (rawKey === "delete" || rawKey === "del") return "Delete";
  if (rawKey === "enter") return "Enter";
  if (rawKey === "escape" || rawKey === "esc") return "Esc";
  if (rawKey === "space") return "Space";
  if (rawKey === "arrowup") return "↑";
  if (rawKey === "arrowdown") return "↓";
  if (rawKey === "arrowleft") return "←";
  if (rawKey === "arrowright") return "→";
  return rawKey.charAt(0).toUpperCase() + rawKey.slice(1);
}

/**
 * Formats a single chord string into a user-friendly display string (e.g. "⌘ + ⌫" or "Ctrl + Backspace").
 */
export const formatShortcut = (
  shortcutStr: string,
  isMac?: boolean,
): string => {
  if (!shortcutStr) return "";

  const resolvedIsMac = isMac ?? getIsMac();
  const parsed = parseShortcut(shortcutStr, resolvedIsMac);
  const parts: string[] = [];

  if (parsed.ctrl) parts.push("Ctrl");
  if (parsed.alt) parts.push(resolvedIsMac ? "Option" : "Alt");
  if (parsed.shift) parts.push("Shift");
  if (parsed.meta) parts.push(resolvedIsMac ? "⌘" : "Win");

  if (parsed.key) {
    parts.push(formatKeyCapDisplay(parsed.key, resolvedIsMac));
  }

  return parts.join(" + ");
};

/**
 * Formats either a single chord or a multi-step sequence (e.g. ["G", "C"] -> "G → C").
 */
export const formatHotkeyBinding = (
  binding: string | readonly string[] | null | undefined,
  isMac?: boolean,
): string => {
  if (!binding) return "";
  if (typeof binding === "string") {
    return formatShortcut(binding, isMac);
  }
  return binding
    .map((step) => formatShortcut(step, isMac))
    .filter(Boolean)
    .join(" → ");
};

/**
 * Compact badge string for tight chrome surfaces like sidebar search pill ("⌘K" / "Ctrl+K" / "G → C").
 */
export const formatCompactHotkeyBadge = (
  binding: string | readonly string[] | null | undefined,
  isMac?: boolean,
): string => {
  if (!binding) return "";
  const resolvedIsMac = isMac ?? getIsMac();
  const formatCompactStep = (chord: string): string => {
    const parsed = parseShortcut(chord, resolvedIsMac);
    const keyLabel = parsed.key
      ? formatKeyCapDisplay(parsed.key, resolvedIsMac)
      : "";
    if (resolvedIsMac) {
      const prefix = [
        parsed.ctrl ? "⌃" : "",
        parsed.alt ? "⌥" : "",
        parsed.shift ? "⇧" : "",
        parsed.meta ? "⌘" : "",
      ].join("");
      return `${prefix}${keyLabel}`;
    }
    return [
      parsed.ctrl ? "Ctrl" : "",
      parsed.alt ? "Alt" : "",
      parsed.shift ? "Shift" : "",
      parsed.meta ? "Win" : "",
      keyLabel,
    ]
      .filter(Boolean)
      .join("+");
  };

  if (typeof binding === "string") return formatCompactStep(binding);
  return binding.map(formatCompactStep).filter(Boolean).join(" → ");
};
