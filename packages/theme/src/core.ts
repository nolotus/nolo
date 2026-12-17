import {
  DEFAULT_FONT_PRESET,
  FONT_PRESET_CSS_VARIABLES,
  FONT_PRESET_STACKS,
  FONT_PRESET_STORAGE_KEY,
  MONO_FONT_STACK,
  normalizeFontPreset,
} from "./fonts";
import {
  DEFAULT_THEME_NAME,
  THEME_COLORS,
  THEME_NAME_ALIASES,
  alphaColor,
  hexToRgbString,
} from "./palettes";
import type {
  CreateThemeStoreOptions,
  FontPreset,
  GenerateThemeCssOptions,
  PaletteModeTokens,
  RadiusTokens,
  ResolvedTheme,
  ResolvedThemeMode,
  ResolveThemeOptions,
  SemanticColorTokens,
  SpaceTokens,
  ThemeBootstrapScriptOptions,
  ThemeDensity,
  ThemeMode,
  ThemeName,
  ThemePalette,
  ThemeStorageLike,
  ThemeStore,
  ToCssVariablesOptions,
} from "./types";

export const THEME_MODE_VALUES = ["system", "light", "dark"] as const;
export const THEME_DENSITY_VALUES = ["compact", "spacious"] as const;
export const SYSTEM_DARK_MEDIA_QUERY = "(prefers-color-scheme: dark)";
export const SYSTEM_HIGH_CONTRAST_MEDIA_QUERY = "(prefers-contrast: more)";

export const THEME_STORAGE_KEYS = {
  mode: "nolo-theme-mode",
  name: "nolo-theme-name",
  density: "nolo-density",
  fontPreset: FONT_PRESET_STORAGE_KEY,
} as const;

const DEFAULT_MOTION_EASE = "cubic-bezier(0.33, 0, 0.2, 1)";
const FALLBACK_PRIMARY_RGB = "59, 130, 246";
const FALLBACK_SUCCESS_GHOST = "rgba(16, 185, 129, 0.12)";
const FALLBACK_WARNING_GHOST = "rgba(245, 158, 11, 0.12)";
const FALLBACK_INFO_GHOST = "rgba(59, 130, 246, 0.12)";
const FALLBACK_ERROR_GHOST = "rgba(239, 68, 68, 0.12)";

export const COMPACT_SPACE: SpaceTokens = {
  0: 0,
  1: 4,
  2: 8,
  3: 12,
  4: 16,
  5: 20,
  6: 24,
  7: 28,
  8: 32,
  10: 40,
  12: 48,
  14: 56,
  16: 64,
  20: 80,
  24: 96,
};

export const SPACIOUS_SPACE: SpaceTokens = {
  0: 0,
  1: 5,
  2: 10,
  3: 14,
  4: 20,
  5: 24,
  6: 30,
  7: 34,
  8: 40,
  10: 50,
  12: 60,
  14: 70,
  16: 80,
  20: 100,
  24: 120,
};

// ─── Normalizers & Mode Resolution ──────────────────────────────────────────

export const isThemeMode = (value: unknown): value is ThemeMode =>
  value === "system" || value === "light" || value === "dark";

export const isThemeDensity = (value: unknown): value is ThemeDensity =>
  value === "compact" || value === "spacious";

export const normalizeThemeMode = (value: unknown): ThemeMode | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().toLowerCase();
  return isThemeMode(trimmed) ? trimmed : undefined;
};

export const normalizeThemeDensity = (value: unknown): ThemeDensity | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().toLowerCase();
  return isThemeDensity(trimmed) ? trimmed : undefined;
};

export const normalizeThemeName = (value: unknown): ThemeName | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().toLowerCase();
  const canonicalName = Object.prototype.hasOwnProperty.call(THEME_NAME_ALIASES, trimmed)
    ? THEME_NAME_ALIASES[trimmed as keyof typeof THEME_NAME_ALIASES]
    : trimmed;
  return Object.prototype.hasOwnProperty.call(THEME_COLORS, canonicalName)
    ? (canonicalName as ThemeName)
    : undefined;
};

export const resolveThemeModeIsDark = (
  themeMode: ThemeMode,
  systemPrefersDark: boolean,
): boolean =>
  themeMode === "dark"
    ? true
    : themeMode === "light"
      ? false
      : Boolean(systemPrefersDark);

export const resolveThemeMode = (
  mode: ThemeMode = "system",
  systemPrefersDark = false,
): ResolvedThemeMode => (resolveThemeModeIsDark(mode, systemPrefersDark) ? "dark" : "light");

// ─── Storage helpers (no DOM globals) ───────────────────────────────────────

export function readStoredThemeMode(
  storage: ThemeStorageLike | null | undefined,
  key: string = THEME_STORAGE_KEYS.mode,
): ThemeMode {
  try {
    return normalizeThemeMode(storage?.getItem(key)) ?? "system";
  } catch {
    return "system";
  }
}

export function readStoredThemeDensity(
  storage: ThemeStorageLike | null | undefined,
  key: string = THEME_STORAGE_KEYS.density,
): ThemeDensity | undefined {
  try {
    return normalizeThemeDensity(storage?.getItem(key));
  } catch {
    return undefined;
  }
}

export function readStoredThemeName(
  storage: ThemeStorageLike | null | undefined,
  key: string = THEME_STORAGE_KEYS.name,
): ThemeName | undefined {
  try {
    return normalizeThemeName(storage?.getItem(key));
  } catch {
    return undefined;
  }
}

export function readStoredFontPreset(
  storage: ThemeStorageLike | null | undefined,
  key: string = THEME_STORAGE_KEYS.fontPreset,
): FontPreset | undefined {
  try {
    return normalizeFontPreset(storage?.getItem(key));
  } catch {
    return undefined;
  }
}

// ─── Semantic Token Builder ─────────────────────────────────────────────────

function resolvePaletteEntry(
  name: string | undefined,
  customPalettes?: Readonly<Record<string, ThemePalette>>,
): { resolvedName: string; palette: ThemePalette } {
  if (typeof name === "string" && customPalettes) {
    const trimmed = name.trim();
    if (trimmed && Object.prototype.hasOwnProperty.call(customPalettes, trimmed)) {
      const candidate = customPalettes[trimmed];
      if (candidate && candidate.light && candidate.dark) {
        return { resolvedName: trimmed, palette: candidate };
      }
    }
  }
  const canonical = normalizeThemeName(name) ?? DEFAULT_THEME_NAME;
  return { resolvedName: canonical, palette: THEME_COLORS[canonical] };
}

function buildSemanticColors(
  c: PaletteModeTokens,
  isDark: boolean,
): SemanticColorTokens {
  const inset = isDark
    ? c.backgroundSecondary
    : alphaColor(c.borderHover, 0.05, c.codeBackground);

  return {
    bg: {
      canvas: c.background,
      subtle: c.backgroundSecondary,
      muted: c.backgroundTertiary,
      elevated: c.backgroundElevated,
      hover: c.backgroundHover,
      selected: c.backgroundSelected,
      ghost: c.backgroundGhost,
      card: c.messageBackground,
      code: c.codeBackground,
      inset,
    },
    surface: {
      default: c.backgroundSecondary,
      raised: isDark ? c.backgroundTertiary : c.backgroundSecondary,
      elevated: c.backgroundTertiary,
      panel: c.backgroundSecondary,
      card: c.messageBackground,
      inset,
      code: c.codeBackground,
      interactive: c.backgroundTertiary,
      interactiveHover: c.backgroundHover,
    },
    text: {
      primary: c.text,
      secondary: c.textSecondary,
      muted: c.textSecondary,
      subtle: c.textTertiary,
      faint: c.textQuaternary,
      heading: c.textHeading ?? c.text,
      placeholder: c.placeholder,
      onAccent: c.textOnPrimary,
      disabled: c.textTertiary,
    },
    border: {
      default: c.border,
      subtle: c.borderLight,
      faint: alphaColor(c.border, isDark ? 0.22 : 0.35, c.borderLight),
      strong: c.borderHover,
      muted: alphaColor(c.borderHover, isDark ? 0.3 : 0.24, c.borderLight),
      accent: c.borderAccent ?? c.primary,
    },
    accent: {
      primary: c.primary,
      light: c.primaryLight,
      dark: c.primaryDark,
      soft: alphaColor(c.primary, isDark ? 0.18 : 0.1, c.primaryGhost),
      ghost: c.primaryGhost,
      hover: c.primaryHover,
      gradient: c.primaryGradient,
      border: c.borderAccent ?? c.primary,
      rgb: hexToRgbString(c.primary) ?? FALLBACK_PRIMARY_RGB,
      focusRing: alphaColor(c.primary, isDark ? 0.3 : 0.22, c.primaryGhost),
      selectionBg: alphaColor(c.primary, isDark ? 0.2 : 0.15, c.primaryGhost),
    },
    status: {
      success: c.success,
      warning: c.warning,
      info: c.info,
      error: c.error,
      successGhost: alphaColor(c.success, isDark ? 0.2 : 0.12, FALLBACK_SUCCESS_GHOST),
      warningGhost: alphaColor(c.warning, isDark ? 0.2 : 0.12, FALLBACK_WARNING_GHOST),
      infoGhost: alphaColor(c.info, isDark ? 0.2 : 0.12, FALLBACK_INFO_GHOST),
      errorGhost: alphaColor(c.error, isDark ? 0.2 : 0.12, FALLBACK_ERROR_GHOST),
    },
    shadow: {
      light: c.shadowLight,
      medium: c.shadowMedium,
      heavy: c.shadowHeavy,
      sm: `0 1px 2px ${c.shadowLight}`,
      md: `0 8px 24px -12px ${c.shadowMedium}`,
      lg: `0 18px 44px -24px ${c.shadowHeavy}`,
    },
  };
}

function buildRadiusTokens(
  density: ThemeDensity,
  radiusBoost = 0,
): RadiusTokens {
  const compact = density === "compact";
  const safeBoost =
    typeof radiusBoost === "number" && Number.isFinite(radiusBoost)
      ? radiusBoost
      : 0;
  const xs = compact ? 10 : 12;
  const sm = Math.max(0, (compact ? 14 : 16) + safeBoost);
  const md = compact ? 20 : 24;
  return {
    xs,
    sm,
    md,
    lg: sm,
    xl: md,
    full: 9999,
  };
}

/**
 * Pure, cross-platform theme resolver.
 * Returns plain JS/TS token objects suitable for both React Native `StyleSheet`
 * (numeric `radius`/`space`, string hex/rgba colors) and Web CSS variables.
 */
export function resolveTheme(options: ResolveThemeOptions = {}): ResolvedTheme {
  const mode: ThemeMode = isThemeMode(options.mode) ? options.mode : "system";
  const resolvedMode = resolveThemeMode(mode, Boolean(options.systemPrefersDark));
  const isDark = resolvedMode === "dark";
  const density: ThemeDensity = isThemeDensity(options.density)
    ? options.density
    : "compact";
  const fontPreset: FontPreset =
    normalizeFontPreset(options.fontPreset) ?? DEFAULT_FONT_PRESET;

  const { resolvedName, palette: themePalette } = resolvePaletteEntry(
    options.name,
    options.customPalettes,
  );
  const modePalette = themePalette[resolvedMode];
  const meta = themePalette.meta;

  return {
    name: resolvedName,
    mode,
    resolvedMode,
    isDark,
    density,
    fontPreset,
    colors: buildSemanticColors(modePalette, isDark),
    palette: modePalette,
    radius: buildRadiusTokens(density, meta?.radiusBoost ?? 0),
    space: density === "compact" ? COMPACT_SPACE : SPACIOUS_SPACE,
    font: {
      preset: fontPreset,
      sans: FONT_PRESET_STACKS[fontPreset],
      mono: MONO_FONT_STACK,
      cssVariables: FONT_PRESET_CSS_VARIABLES[fontPreset],
    },
    motion: {
      ease: meta?.motionEase ?? DEFAULT_MOTION_EASE,
      duration: "0.32s",
      durationSlow: "0.52s",
    },
  };
}

// ─── Web CSS Variables & Stylesheet Generator (pure string, zero DOM) ───────

function sanitizeCssPrefix(prefix: string | undefined): string {
  const raw = prefix === undefined ? "nolo" : prefix;
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, "");
  return cleaned.length > 0 ? `--${cleaned}-` : "--";
}

export function toCssVariables(
  theme: ResolvedTheme,
  options: ToCssVariablesOptions = {},
): Record<string, string> {
  const p = sanitizeCssPrefix(options.prefix);
  const { colors, radius, space, font, motion } = theme;
  const vars: Record<string, string> = {
    // Background & Surface
    [`${p}bg`]: colors.bg.canvas,
    [`${p}bg-subtle`]: colors.bg.subtle,
    [`${p}bg-muted`]: colors.bg.muted,
    [`${p}bg-elevated`]: colors.bg.elevated,
    [`${p}bg-hover`]: colors.bg.hover,
    [`${p}bg-selected`]: colors.bg.selected,
    [`${p}bg-ghost`]: colors.bg.ghost,
    [`${p}surface`]: colors.surface.default,
    [`${p}surface-raised`]: colors.surface.raised,
    [`${p}surface-elevated`]: colors.surface.elevated,
    [`${p}surface-card`]: colors.surface.card,
    [`${p}surface-inset`]: colors.surface.inset,
    [`${p}surface-code`]: colors.surface.code,
    [`${p}surface-interactive`]: colors.surface.interactive,
    [`${p}surface-interactive-hover`]: colors.surface.interactiveHover,

    // Text
    [`${p}text`]: colors.text.primary,
    [`${p}text-secondary`]: colors.text.secondary,
    [`${p}muted`]: colors.text.muted,
    [`${p}text-subtle`]: colors.text.subtle,
    [`${p}text-faint`]: colors.text.faint,
    [`${p}text-heading`]: colors.text.heading,
    [`${p}text-placeholder`]: colors.text.placeholder,
    [`${p}text-on-accent`]: colors.text.onAccent,

    // Border
    [`${p}border`]: colors.border.default,
    [`${p}border-subtle`]: colors.border.subtle,
    [`${p}border-faint`]: colors.border.faint,
    [`${p}border-strong`]: colors.border.strong,
    [`${p}border-muted`]: colors.border.muted,
    [`${p}border-accent`]: colors.border.accent,

    // Accent
    [`${p}accent`]: colors.accent.primary,
    [`${p}accent-light`]: colors.accent.light,
    [`${p}accent-dark`]: colors.accent.dark,
    [`${p}accent-soft`]: colors.accent.soft,
    [`${p}accent-ghost`]: colors.accent.ghost,
    [`${p}accent-hover`]: colors.accent.hover,
    [`${p}accent-gradient`]: colors.accent.gradient,
    [`${p}accent-rgb`]: colors.accent.rgb,
    [`${p}focus-ring`]: colors.accent.focusRing,
    [`${p}selection-bg`]: colors.accent.selectionBg,

    // Status
    [`${p}status-success`]: colors.status.success,
    [`${p}status-warning`]: colors.status.warning,
    [`${p}status-info`]: colors.status.info,
    [`${p}status-error`]: colors.status.error,
    [`${p}status-success-ghost`]: colors.status.successGhost,
    [`${p}status-warning-ghost`]: colors.status.warningGhost,
    [`${p}status-info-ghost`]: colors.status.infoGhost,
    [`${p}status-error-ghost`]: colors.status.errorGhost,

    // Shadow
    [`${p}shadow-sm`]: colors.shadow.sm,
    [`${p}shadow-md`]: colors.shadow.md,
    [`${p}shadow-lg`]: colors.shadow.lg,

    // Radius
    [`${p}radius-xs`]: `${radius.xs}px`,
    [`${p}radius-sm`]: `${radius.sm}px`,
    [`${p}radius-md`]: `${radius.md}px`,
    [`${p}radius-lg`]: `${radius.lg}px`,
    [`${p}radius-xl`]: `${radius.xl}px`,
    [`${p}radius-full`]: `${radius.full}px`,

    // Font & Motion
    [`${p}font-sans`]: font.sans,
    [`${p}font-mono`]: font.mono,
    [`${p}motion-ease`]: motion.ease,
    [`${p}motion-duration`]: motion.duration,
    [`${p}motion-duration-slow`]: motion.durationSlow,
  };

  for (const [k, v] of Object.entries(space)) {
    vars[`${p}space-${k}`] = v === 0 ? "0" : `${v}px`;
  }

  return vars;
}

export function toHighContrastCssVariables(
  theme: ResolvedTheme,
  options: ToCssVariablesOptions = {},
): Record<string, string> {
  const p = sanitizeCssPrefix(options.prefix);
  const { colors, palette, isDark } = theme;
  const vars: Record<string, string> = {
    [`${p}border`]: colors.border.strong,
    [`${p}border-subtle`]: colors.border.default,
    [`${p}border-faint`]: alphaColor(
      palette.border,
      isDark ? 0.45 : 0.6,
      colors.border.default,
    ),
    [`${p}text-subtle`]: colors.text.secondary,
    [`${p}text-faint`]: colors.text.subtle,
    [`${p}text-placeholder`]: colors.text.subtle,
  };
  if (isDark) {
    // Under strong ambient diffuse reflection, dark drop shadows vanish; a subtle 1px
    // top hairline keeps elevated surfaces and cards legible against the canvas.
    vars[`${p}shadow-sm`] = `inset 0 1px 0 rgba(255, 255, 255, 0.12), ${colors.shadow.sm}`;
    vars[`${p}shadow-md`] = `inset 0 1px 0 rgba(255, 255, 255, 0.14), ${colors.shadow.md}`;
  }
  return vars;
}

function formatCssBlock(
  selector: string,
  declarations: Record<string, string>,
  colorScheme?: ResolvedThemeMode,
): string {
  const lines: string[] = [];
  if (colorScheme) {
    lines.push(`  color-scheme: ${colorScheme};`);
  }
  for (const [key, value] of Object.entries(declarations)) {
    lines.push(`  ${key}: ${value};`);
  }
  return `${selector} {\n${lines.join("\n")}\n}`;
}

/**
 * Generates a complete CSS string with light and dark theme variable blocks,
 * plus an optional `@media (prefers-color-scheme: dark)` fallback for zero-JS SSR.
 */
export function generateThemeCss(options: GenerateThemeCssOptions = {}): string {
  const lightTheme = resolveTheme({
    name: options.name,
    mode: "light",
    density: options.density,
    fontPreset: options.fontPreset,
    customPalettes: options.customPalettes,
  });
  const darkTheme = resolveTheme({
    name: options.name,
    mode: "dark",
    density: options.density,
    fontPreset: options.fontPreset,
    customPalettes: options.customPalettes,
  });

  const lightVars = toCssVariables(lightTheme, { prefix: options.prefix });
  const darkVars = toCssVariables(darkTheme, { prefix: options.prefix });

  const lightSelector = options.lightSelector ?? ':root, [data-theme="light"]';
  const darkSelector = options.darkSelector ?? ':root[data-theme="dark"], [data-theme="dark"]';
  const includeColorScheme = options.includeColorScheme ?? true;
  const includeSystemMediaQuery = options.includeSystemMediaQuery ?? true;
  const includeHighContrastMediaQuery = options.includeHighContrastMediaQuery ?? true;

  const blocks = [
    formatCssBlock(lightSelector, lightVars, includeColorScheme ? "light" : undefined),
    formatCssBlock(darkSelector, darkVars, includeColorScheme ? "dark" : undefined),
  ];

  if (includeSystemMediaQuery) {
    const mediaBody = formatCssBlock(
      ':root:not([data-theme="light"])',
      darkVars,
      includeColorScheme ? "dark" : undefined,
    )
      .split("\n")
      .map((line) => `  ${line}`)
      .join("\n");
    blocks.push(`@media ${SYSTEM_DARK_MEDIA_QUERY} {\n${mediaBody}\n}`);
  }

  if (includeHighContrastMediaQuery) {
    const lightHcVars = toHighContrastCssVariables(lightTheme, { prefix: options.prefix });
    const darkHcVars = toHighContrastCssVariables(darkTheme, { prefix: options.prefix });
    const hcBlocks = [
      formatCssBlock(lightSelector, lightHcVars),
      formatCssBlock(darkSelector, darkHcVars),
    ]
      .join("\n\n")
      .split("\n")
      .map((line) => (line ? `  ${line}` : ""))
      .join("\n");
    blocks.push(`@media ${SYSTEM_HIGH_CONTRAST_MEDIA_QUERY} {\n${hcBlocks}\n}`);

    if (includeSystemMediaQuery) {
      const systemDarkHcBody = formatCssBlock(':root:not([data-theme="light"])', darkHcVars)
        .split("\n")
        .map((line) => `  ${line}`)
        .join("\n");
      blocks.push(
        `@media ${SYSTEM_HIGH_CONTRAST_MEDIA_QUERY} and ${SYSTEM_DARK_MEDIA_QUERY} {\n${systemDarkHcBody}\n}`,
      );
    }
  }

  return blocks.join("\n\n");
}

// ─── XSS-Safe SSR/SSG Anti-Flash Bootstrap Script Generator ─────────────────

const SAFE_ATTR_RE = /^[a-zA-Z][a-zA-Z0-9:_-]*$/;

function serializeJsValueForInlineScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\//g, "\\u002f")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function sanitizeAttributeName(value: string | undefined, fallback: string): string {
  if (typeof value !== "string" || !SAFE_ATTR_RE.test(value)) {
    return fallback;
  }
  // Reject inline event handler attributes (e.g. onload, onclick)
  if (/^on/i.test(value)) {
    return fallback;
  }
  return value;
}

/**
 * Generates an XSS-safe inline blocking bootstrap script (without `<script>` tags)
 * for SSR/SSG `<head>` injection to prevent first-paint light/dark flash (FOUC).
 */
export function getThemeBootstrapScript(
  options: ThemeBootstrapScriptOptions = {},
): string {
  const storageKey = serializeJsValueForInlineScript(
    options.storageKey ?? THEME_STORAGE_KEYS.mode,
  );
  const attribute = serializeJsValueForInlineScript(
    sanitizeAttributeName(options.attribute, "data-theme"),
  );
  const defaultMode = serializeJsValueForInlineScript(
    isThemeMode(options.defaultMode) ? options.defaultMode : "system",
  );
  const setColorScheme = options.setColorScheme ?? true;

  const parts: string[] = [
    "(function(){try{",
    "var r=document.documentElement;",
    `var k=${storageKey},a=${attribute},d=${defaultMode},m;`,
    "try{m=localStorage.getItem(k);}catch(_){}",
    "m=typeof m==='string'?m.trim().toLowerCase():'';",
    "if(m!=='light'&&m!=='dark'&&m!=='system')m=d;",
    "var mq;try{mq=window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)');}catch(_){}",
    "var t=m==='system'?(mq&&mq.matches?'dark':'light'):m;",
    "r.setAttribute(a,t);",
  ];

  if (setColorScheme) {
    parts.push("r.style.colorScheme=t;");
  }

  if (options.themeNameStorageKey) {
    const nameKey = serializeJsValueForInlineScript(options.themeNameStorageKey);
    const nameAttr = serializeJsValueForInlineScript(
      sanitizeAttributeName(options.themeNameAttribute, "data-theme-name"),
    );
    const defaultName = serializeJsValueForInlineScript(
      options.defaultThemeName ?? DEFAULT_THEME_NAME,
    );
    parts.push(
      `var nk=${nameKey},na=${nameAttr},dn=${defaultName},n;`,
      "try{n=localStorage.getItem(nk);}catch(_){}",
      "n=typeof n==='string'?n.trim().toLowerCase():'';",
      "r.setAttribute(na,(n&&/^[a-z0-9-]+$/.test(n))?n:dn);",
    );
  }

  parts.push("}catch(_){}})();");
  return parts.join("");
}

// ─── Observable Theme Store (SSR-safe, useSyncExternalStore compatible) ─────

export function createThemeStore(options: CreateThemeStoreOptions = {}): ThemeStore {
  const storage = options.storage ?? null;
  const modeKey = options.storageKey ?? THEME_STORAGE_KEYS.mode;
  const nameKey = options.themeNameStorageKey ?? THEME_STORAGE_KEYS.name;
  const densityKey = options.densityStorageKey ?? THEME_STORAGE_KEYS.density;
  const fontKey = options.fontPresetStorageKey ?? THEME_STORAGE_KEYS.fontPreset;

  const customPalettes = options.customPalettes;

  let currentMode: ThemeMode =
    options.mode !== undefined
      ? (normalizeThemeMode(options.mode) ?? "system")
      : storage
        ? readStoredThemeMode(storage, modeKey)
        : "system";

  const resolveWritableThemeName = (value: unknown): string | undefined => {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    if (customPalettes && Object.prototype.hasOwnProperty.call(customPalettes, trimmed)) {
      return trimmed;
    }
    return normalizeThemeName(trimmed);
  };

  let currentName: string = (() => {
    if (options.name !== undefined) {
      return resolveWritableThemeName(options.name) ?? DEFAULT_THEME_NAME;
    }
    if (storage) {
      try {
        const stored = resolveWritableThemeName(storage.getItem(nameKey));
        if (stored) return stored;
      } catch {
        // Ignore storage read failures
      }
    }
    return DEFAULT_THEME_NAME;
  })();

  let currentDensity: ThemeDensity =
    options.density !== undefined
      ? (normalizeThemeDensity(options.density) ?? "compact")
      : (storage ? readStoredThemeDensity(storage, densityKey) : undefined) ??
        "compact";

  let currentFontPreset: FontPreset =
    options.fontPreset !== undefined
      ? (normalizeFontPreset(options.fontPreset) ?? DEFAULT_FONT_PRESET)
      : (storage ? readStoredFontPreset(storage, fontKey) : undefined) ??
        DEFAULT_FONT_PRESET;

  let currentSystemPrefersDark = Boolean(options.systemPrefersDark);

  const compute = (): ResolvedTheme =>
    resolveTheme({
      name: currentName,
      mode: currentMode,
      systemPrefersDark: currentSystemPrefersDark,
      density: currentDensity,
      fontPreset: currentFontPreset,
      customPalettes,
    });

  const serverSnapshot = compute();
  let snapshot = serverSnapshot;
  const listeners = new Set<() => void>();

  const persist = (key: string, value: string) => {
    try {
      storage?.setItem?.(key, value);
    } catch {
      // Ignore storage quota / privacy mode failures
    }
  };

  const commit = () => {
    const next = compute();
    if (
      next.name === snapshot.name &&
      next.mode === snapshot.mode &&
      next.resolvedMode === snapshot.resolvedMode &&
      next.density === snapshot.density &&
      next.fontPreset === snapshot.fontPreset
    ) {
      return;
    }
    snapshot = next;
    for (const listener of listeners) {
      listener();
    }
  };

  return {
    getState: () => snapshot,
    getServerSnapshot: () => serverSnapshot,
    setMode(mode: ThemeMode) {
      const normalized = normalizeThemeMode(mode);
      if (!normalized) return;
      currentMode = normalized;
      persist(modeKey, normalized);
      commit();
    },
    setName(name: string) {
      const resolved = resolveWritableThemeName(name);
      if (!resolved) return;
      currentName = resolved;
      persist(nameKey, resolved);
      commit();
    },
    setDensity(density: ThemeDensity) {
      const normalized = normalizeThemeDensity(density);
      if (!normalized) return;
      currentDensity = normalized;
      persist(densityKey, normalized);
      commit();
    },
    setFontPreset(preset: string) {
      const normalized = normalizeFontPreset(preset);
      if (!normalized) return;
      currentFontPreset = normalized;
      persist(fontKey, normalized);
      commit();
    },
    setSystemPrefersDark(isDark: boolean) {
      const nextBool = Boolean(isDark);
      if (nextBool === currentSystemPrefersDark) return;
      currentSystemPrefersDark = nextBool;
      commit();
    },
    toggleMode() {
      const nextMode: ThemeMode = snapshot.isDark ? "light" : "dark";
      currentMode = nextMode;
      persist(modeKey, nextMode);
      commit();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
