import type { FontPreset } from "./types";

export const FONT_PRESET_VALUES = [
  "system",
  "hei",
  "song",
  "kai",
  "fang-song",
] as const;

export const DEFAULT_FONT_PRESET: FontPreset = "hei";
export const FONT_PRESET_STORAGE_KEY = "nolo-font-preset";

export const FONT_PRESET_ALIASES: Record<string, FontPreset> = {
  system: "system",
  default: "system",
  hei: "hei",
  heiti: "hei",
  sans: "hei",
  song: "song",
  songti: "song",
  serif: "song",
  kai: "kai",
  kaiti: "kai",
  "kai-ti": "kai",
  "fang-song": "fang-song",
  fangsong: "fang-song",
  "fang song": "fang-song",
};

export const MONO_FONT_STACK =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace';

export const FONT_PRESET_STACKS: Record<FontPreset, string> = {
  system:
    '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif',
  hei:
    '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  song:
    '"Songti SC", "STSong", "Noto Serif CJK SC", "SimSun", Georgia, "Times New Roman", serif',
  kai:
    '"Kaiti SC", "STKaiti", "LXGW WenKai", "KaiTi", Georgia, serif',
  "fang-song":
    '"FangSong", "STFangsong", "Noto Serif CJK SC", Georgia, serif',
};

export const normalizeFontPreset = (value: unknown): FontPreset | undefined => {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(FONT_PRESET_ALIASES, normalized)) {
    return undefined;
  }
  return FONT_PRESET_ALIASES[normalized];
};

export const FONT_ROOT_VARIABLES = [
  { name: "--font-ui", key: "ui" },
  { name: "--font-sans-zh", key: "sans-zh" },
  { name: "--font-sans-en", key: "sans-en" },
  { name: "--font-sans-ja", key: "sans-ja" },
  { name: "--font-sans-ko", key: "sans-ko" },
] as const;

export const FONT_PRESET_CSS_VARIABLES: Record<FontPreset, Record<string, string>> = {
  system: {
    ui: "var(--font-ui-system)",
    "sans-zh": "var(--font-sans-zh-system)",
    "sans-en": "var(--font-sans-en-system)",
    "sans-ja": "var(--font-sans-ja-system)",
    "sans-ko": "var(--font-sans-ko-system)",
  },
  hei: {
    ui: "var(--font-ui-hei)",
    "sans-zh": "var(--font-sans-zh-hei)",
    "sans-en": "var(--font-sans-en-hei)",
    "sans-ja": "var(--font-sans-ja-system)",
    "sans-ko": "var(--font-sans-ko-system)",
  },
  song: {
    ui: "var(--font-ui-song)",
    "sans-zh": "var(--font-sans-zh-song)",
    "sans-en": "var(--font-sans-en-song)",
    "sans-ja": "var(--font-sans-ja-system)",
    "sans-ko": "var(--font-sans-ko-system)",
  },
  kai: {
    ui: "var(--font-ui-kai)",
    "sans-zh": "var(--font-sans-zh-kai)",
    "sans-en": "var(--font-sans-en-kai)",
    "sans-ja": "var(--font-sans-ja-system)",
    "sans-ko": "var(--font-sans-ko-system)",
  },
  "fang-song": {
    ui: "var(--font-ui-fang-song)",
    "sans-zh": "var(--font-sans-zh-fang-song)",
    "sans-en": "var(--font-sans-en-fang-song)",
    "sans-ja": "var(--font-sans-ja-system)",
    "sans-ko": "var(--font-sans-ko-system)",
  },
};

/** `--font-ui:var(--font-ui-song); …` declarations for the given preset (alias-safe). */
export const buildRootFontCss = (preset: unknown): string => {
  const resolved = normalizeFontPreset(preset) ?? DEFAULT_FONT_PRESET;
  const variables = FONT_PRESET_CSS_VARIABLES[resolved];
  return FONT_ROOT_VARIABLES.map(
    ({ name, key }) => `${name}:${variables[key]};`,
  ).join(" ");
};

/** Removes only the bootstrap-injected font variables, keeping unrelated inline styles. */
export const clearInlineFontVariables = (
  element: {
    style?: { removeProperty?: (name: string) => unknown };
  } | null | undefined,
): void => {
  const style = element?.style;
  const removeProperty = style?.removeProperty;
  if (!style || typeof removeProperty !== "function") return;
  for (const { name } of FONT_ROOT_VARIABLES) {
    removeProperty.call(style, name);
  }
};
