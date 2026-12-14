import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { ReadStream } from "node:tty";
import { detectSystemBrightnessFromEnv, type TuiBrightness } from "./theme";

/**
 * Terminal background detection via OSC 11.
 *
 * Why this exists: brightness used to be guessed from COLORFGBG, which almost
 * no terminal emits, so resolution fell through to a hardcoded "dark" default.
 * On a light terminal that painted the dark palette's pastels (#89B4FA,
 * #F9E2AF) onto white — legible but visibly washed out.
 *
 * OSC 11 asks the terminal for its actual background color. iTerm2, Ghostty,
 * WezTerm, Kitty, Alacritty, Apple Terminal and modern xterm all answer it.
 * Terminals that don't simply stay silent, so the probe is bounded by a short
 * timeout and the caller keeps whatever default it had.
 */

/** Query: OSC 11 ; ? BEL — "what is your background color?" */
export const OSC11_QUERY = "\x1b]11;?\x07";

/** DECSET 2031 unsolicited/queried DSR color-scheme report: CSI ? 997 ; 1|2 n */
const COLOR_SCHEME_REPORT_RE = /^\x1b\[\?997;([12])n$/;

/** Parse a DECSET 2031 color-scheme report (`1` = dark, `2` = light). */
export function parseColorSchemeReport(sequence: string): TuiBrightness | null {
  const match = sequence.match(COLOR_SCHEME_REPORT_RE);
  if (!match) return null;
  return match[1] === "1" ? "dark" : "light";
}

/**
 * Reply shape: `ESC ] 11 ; rgb:RRRR/GGGG/BBBB` terminated by BEL or ST (ESC \).
 * Components are hex of 1–4 digits; 4-digit (16-bit per channel) is the common
 * case, but Apple Terminal replies with fewer, so widths are normalized.
 */
const OSC11_REPLY_RE = /\x1b\]11;rgb:([0-9a-f]+)\/([0-9a-f]+)\/([0-9a-f]+)/i;

/** Scale a variable-width hex component to 0–255. */
function componentToByte(raw: string): number {
  const value = Number.parseInt(raw, 16);
  const max = 16 ** raw.length - 1;
  return max === 0 ? 0 : Math.round((value / max) * 255);
}

/**
 * Perceived brightness (ITU-R BT.601 luma). The 0.5 cut is deliberately at the
 * midpoint: terminals in the ambiguous middle (solarized-style backgrounds) are
 * rare, and either palette stays readable there.
 */
export function brightnessFromRgb(r: number, g: number, b: number): TuiBrightness {
  const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luma >= 0.5 ? "light" : "dark";
}

/** Parse an OSC 11 reply into a brightness, or null if it isn't one. */
export function parseOsc11Reply(reply: string): TuiBrightness | null {
  const match = reply.match(OSC11_REPLY_RE);
  if (!match) return null;
  return brightnessFromRgb(
    componentToByte(match[1]),
    componentToByte(match[2]),
    componentToByte(match[3])
  );
}

/**
 * Parse an OSC 11 reply into brightness + the terminal's exact background RGB
 * (6-digit uppercase hex, no "#"), or null if it isn't one.
 */
export function parseOsc11Background(reply: string): { brightness: TuiBrightness; hex: string } | null {
  const match = reply.match(OSC11_REPLY_RE);
  if (!match) return null;
  const channels = [
    componentToByte(match[1]),
    componentToByte(match[2]),
    componentToByte(match[3]),
  ];
  return {
    brightness: brightnessFromRgb(channels[0], channels[1], channels[2]),
    hex: channels
      .map((v) => v.toString(16).padStart(2, "0").toUpperCase())
      .join(""),
  };
}

/** Separate terminal replies from user bytes; paste contents are always literal. */
function splitProbeInput(buffer: string): {
  pending: string;
  detected: DetectedTerminalBackground | null;
} {
  let pending = "";
  let detected: DetectedTerminalBackground | null = null;
  for (let i = 0; i < buffer.length;) {
    if (buffer.startsWith("\x1b[200~", i)) {
      const end = buffer.indexOf("\x1b[201~", i + 6);
      const next = end === -1 ? buffer.length : end + 6;
      pending += buffer.slice(i, next);
      i = next;
    } else if (buffer.startsWith("\x1b]11;", i)) {
      // Only reply-shaped bytes belong to an incomplete OSC 11. An ordinary
      // key that ends its RGB grammar is still user input, not a terminator.
      const reply = buffer.slice(i).match(/^\x1b\]11;(?:rgb:)?[0-9a-f/]*(?:\x07|\x1b\\)?/i)![0];
      const complete = /(?:\x07|\x1b\\)$/.test(reply);
      if (complete) detected ??= parseOsc11Background(reply);
      i += reply.length;
    } else if (buffer.startsWith("\x1b]", i)) {
      const reply = buffer.slice(i).match(/^\x1b\][\s\S]*?(?:\x07|\x1b\\)/)?.[0];
      // An unfinished control prefix must not become a draft keystroke.
      i += reply?.length ?? (buffer.length - i);
    } else {
      pending += buffer[i++];
    }
  }
  return { pending, detected };
}

type Stdin = NodeJS.ReadStream & { setRawMode?: (mode: boolean) => void };

/**
 * Is this an actual terminal device, as opposed to something merely wearing
 * `isTTY = true`?
 *
 * This distinction matters because the probe has to borrow stdin: it resumes
 * the stream and attaches a data listener. On a real tty.ReadStream that is
 * safe — the device buffers, and the TUI's reader picks up where we left off.
 * On a plain duplex stream (a PassThrough test double, a piped stream) resuming
 * puts it in flowing mode and any bytes that arrive during the probe window are
 * consumed and discarded, so whatever attaches next silently receives nothing.
 */
export function isTerminalDevice(stream: unknown): boolean {
  return stream instanceof ReadStream;
}

/** Strip the single quotes `gsettings get` wraps string values in. */
function readGsettingsValue(raw: string | null): string {
  return (raw ?? "")
    .trim()
    .replace(/^'([\s\S]*)'$/, "$1")
    .trim()
    .toLowerCase();
}

/** Read one gsettings key; null when the binary, schema or key is missing. */
type GsettingsReader = (schema: string, key: string) => string | null;

const readGsettingsKey: GsettingsReader = (schema, key) => {
  try {
    return execFileSync("gsettings", ["get", schema, key], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 200,
    }).trim();
  } catch {
    return null;
  }
};

/**
 * GNOME `org.gnome.desktop.interface color-scheme` enum → brightness.
 *
 * `default` is GNOME's own spelling of "no preference", i.e. the light theme.
 * Matching only the words dark/light made the Linux fallback return null on a
 * stock GNOME install, which is why it never corrected a wrong guess.
 */
export function parseGnomeColorScheme(
  value: string | null | undefined,
): TuiBrightness | null {
  const scheme = readGsettingsValue(value ?? null);
  if (scheme === "prefer-dark") return "dark";
  if (scheme === "prefer-light" || scheme === "default") return "light";
  return null;
}

/** Ptyxis exports PTYXIS_VERSION / PTYXIS_PROFILE to its children. */
export function isPtyxisTerminal(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return Boolean(
    (env.PTYXIS_VERSION ?? "").trim() || (env.PTYXIS_PROFILE ?? "").trim(),
  );
}

/**
 * Canvas brightness of a Ptyxis terminal, or null when this is not Ptyxis.
 *
 * Ptyxis paints its light theme above VTE instead of through VTE's palette, so
 * VTE keeps answering `rgb:0000/0000/0000` for OSC 11 and `997;1` for the
 * color-scheme query on a white canvas. Measured 2026-11-22 (VTE 0.84, Ptyxis
 * 50.1, GNOME light): replies identical at 0 s / 1 s / 3 s / 6 s after mount,
 * so this is not a cold-start race — the terminal's self-report is simply not
 * the canvas. The canvas follows Ptyxis' own `interface-style`, and when that
 * says `system` it follows the desktop scheme.
 *
 * Cached for the process lifetime: the polled OSC 11 path must not fork
 * gsettings every few seconds. `resetPtyxisCanvasCache` drops it when the
 * terminal reports a color-scheme change.
 */
let ptyxisCanvasCache: { value: TuiBrightness | null } | null = null;

export function resetPtyxisCanvasCache(): void {
  ptyxisCanvasCache = null;
}

export function detectPtyxisCanvasBrightness(
  env: Record<string, string | undefined> = process.env,
  read: GsettingsReader = readGsettingsKey,
): TuiBrightness | null {
  if (ptyxisCanvasCache) return ptyxisCanvasCache.value;
  if (!isPtyxisTerminal(env)) return null;
  const style = readGsettingsValue(read("org.gnome.Ptyxis", "interface-style"));
  const value =
    style === "light"
      ? "light"
      : style === "dark"
        ? "dark"
        : parseGnomeColorScheme(
            read("org.gnome.desktop.interface", "color-scheme"),
          );
  ptyxisCanvasCache = { value };
  return value;
}

export type DetectTerminalBackgroundArgs = {
  stdin?: Stdin;
  stdout?: NodeJS.WritableStream & { isTTY?: boolean };
  timeoutMs?: number;
  /** Startup owns the next reader: buffer non-OSC input until it mounts. */
  preserveInput?: boolean;
  /** Override the terminal-device check. Tests use this to drive a fake pair. */
  isTerminal?: (stream: unknown) => boolean;
  /** Environment to inspect for host identity (defaults to `process.env`). */
  env?: Record<string, string | undefined>;
  /**
   * Let a host that disagrees with its terminal decide the canvas (see
   * detectPtyxisCanvasBrightness). Opt-in because the probe's own contract —
   * "ask the terminal" — stays the default for callers and tests that drive a
   * fake terminal pair.
   */
  trustHostCanvas?: boolean;
  /** Test seam for the gsettings reads behind trustHostCanvas. */
  readGsettings?: GsettingsReader;
  /** Platform override for testing platform-specific defaults/detectors. */
  platform?: NodeJS.Platform;
  /** Test seam for reading Windows Terminal settings.json contents. */
  readWindowsTerminalSettings?: () => string | null;
  /**
   * When the terminal probe returns null (silent / non-TTY), fall back to the
   * system dark/light preference (reads macOS `defaults` / Linux `gsettings`).
   * Opt-in so the hot rendering path (which calls resolveTuiBrightness → pure
   * env check) never forks a subprocess; only the low-frequency probe callers
   * (startup / 30s poll / `/theme refresh`) pass this.
   */
  allowSystemFallback?: boolean;
};

/**
 * Built-in Windows Terminal color schemes → exact background hex (6-digit uppercase).
 */
const WINDOWS_TERMINAL_BUILTIN_SCHEMES: Record<string, string> = {
  campbell: "0C0C0C",
  "campbell powershell": "012456",
  vintage: "000000",
  "one half dark": "282C34",
  "one half light": "FAFAFA",
  "solarized dark": "002B36",
  "solarized light": "FDF6E3",
  "tango dark": "000000",
  "tango light": "FFFFFF",
  frost: "FFFFFF",
  "dark+": "1E1E1E",
  "light+": "FFFFFF",
  ottosson: "1B1B1B",
};

function parseHexBackground(raw: unknown): DetectedTerminalBackground | null {
  if (typeof raw !== "string") return null;
  const hex = raw.trim().replace(/^#/, "").toUpperCase();
  if (!/^[0-9A-F]{6}$/.test(hex)) return null;
  const r = Number.parseInt(hex.slice(0, 2), 16);
  const g = Number.parseInt(hex.slice(2, 4), 16);
  const b = Number.parseInt(hex.slice(4, 6), 16);
  return { brightness: brightnessFromRgb(r, g, b), hex };
}

/** Strip JSONC comments and trailing commas so WT settings.json parses cleanly. */
function parseJsonc(raw: string): unknown {
  const cleaned = raw.replace(/^\uFEFF/, "");
  try {
    return JSON.parse(cleaned);
  } catch {
    // Strip // and /* */ comments outside double-quoted strings, then trailing commas.
    let out = "";
    let inString = false;
    for (let i = 0; i < cleaned.length; i++) {
      const ch = cleaned[i]!;
      const next = cleaned[i + 1];
      if (inString) {
        out += ch;
        if (ch === "\\" && next !== undefined) {
          out += next;
          i++;
        } else if (ch === '"') {
          inString = false;
        }
      } else if (ch === '"') {
        inString = true;
        out += ch;
      } else if (ch === "/" && next === "/") {
        i += 2;
        while (i < cleaned.length && cleaned[i] !== "\n") i++;
        if (i < cleaned.length) out += "\n";
      } else if (ch === "/" && next === "*") {
        i += 2;
        while (i < cleaned.length && !(cleaned[i] === "*" && cleaned[i + 1] === "/")) i++;
        i++;
      } else {
        out += ch;
      }
    }
    return JSON.parse(out.replace(/,\s*([}\]])/g, "$1"));
  }
}

function resolveWtSchemeName(colorScheme: unknown, settingsTheme: unknown): string | null {
  if (typeof colorScheme === "string") {
    const trimmed = colorScheme.trim();
    return trimmed || null;
  }
  if (colorScheme && typeof colorScheme === "object") {
    const obj = colorScheme as { light?: unknown; dark?: unknown };
    const themeStr = typeof settingsTheme === "string" ? settingsTheme.trim().toLowerCase() : "";
    const preferred = themeStr === "light" ? obj.light : themeStr === "dark" ? obj.dark : undefined;
    if (typeof preferred === "string" && preferred.trim()) return preferred.trim();
    const light = typeof obj.light === "string" ? obj.light.trim() : "";
    const dark = typeof obj.dark === "string" ? obj.dark.trim() : "";
    if (light && !dark) return light;
    if (dark && !light) return dark;
    if (light && dark && light.toLowerCase() === dark.toLowerCase()) return light;
  }
  return null;
}

/** Parse Windows Terminal settings.json text into its active background hex + brightness. */
export function parseWindowsTerminalSettingsBackground(
  raw: string,
  env: Record<string, string | undefined> = process.env,
): DetectedTerminalBackground | null {
  let parsed: unknown;
  try {
    parsed = parseJsonc(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const settings = parsed as {
    theme?: unknown;
    defaultProfile?: unknown;
    profiles?: {
      defaults?: { background?: unknown; colorScheme?: unknown };
      list?: Array<{ guid?: unknown; background?: unknown; colorScheme?: unknown }>;
    };
    schemes?: Array<{ name?: unknown; background?: unknown }>;
  };

  const profileList = Array.isArray(settings.profiles?.list) ? settings.profiles.list : [];
  const findProfileByGuid = (guid: string | undefined) => {
    const target = (guid ?? "").trim().toLowerCase();
    if (!target) return undefined;
    return profileList.find(
      (p) => typeof p?.guid === "string" && p.guid.trim().toLowerCase() === target,
    );
  };

  const candidates = [
    findProfileByGuid(env.WT_PROFILE_ID),
    settings.profiles?.defaults,
    typeof settings.defaultProfile === "string"
      ? findProfileByGuid(settings.defaultProfile)
      : undefined,
  ];

  let schemeName: string | null = null;
  for (const candidate of candidates) {
    if (!candidate) continue;
    const directBg = parseHexBackground(candidate.background);
    if (directBg) return directBg;
    schemeName = resolveWtSchemeName(candidate.colorScheme, settings.theme);
    if (schemeName) break;
  }
  if (!schemeName) return null;

  const targetScheme = schemeName.toLowerCase();
  if (Array.isArray(settings.schemes)) {
    const matched = settings.schemes.find(
      (s) => typeof s?.name === "string" && s.name.trim().toLowerCase() === targetScheme,
    );
    const schemeBg = parseHexBackground(matched?.background);
    if (schemeBg) return schemeBg;
  }

  const builtinHex = WINDOWS_TERMINAL_BUILTIN_SCHEMES[targetScheme];
  return builtinHex ? parseHexBackground(builtinHex) : null;
}

function readWindowsTerminalSettingsFromDisk(
  env: Record<string, string | undefined>,
): string | null {
  const localAppData = (env.LOCALAPPDATA ?? "").trim();
  if (!localAppData) return null;

  const packagesDir = path.join(localAppData, "Packages");
  try {
    const entries = readdirSync(packagesDir)
      .filter((name) => name.toLowerCase().startsWith("microsoft.windowsterminal"))
      .sort((a, b) => {
        // Prefer stable Windows Terminal over Preview/Canary when multiple are installed.
        const aStable = a.toLowerCase().startsWith("microsoft.windowsterminal_") ? 0 : 1;
        const bStable = b.toLowerCase().startsWith("microsoft.windowsterminal_") ? 0 : 1;
        return aStable !== bStable ? aStable - bStable : a.localeCompare(b);
      });
    for (const entry of entries) {
      const settingsPath = path.join(packagesDir, entry, "LocalState", "settings.json");
      try {
        return readFileSync(settingsPath, "utf8");
      } catch {
        // Try next package directory.
      }
    }
  } catch {
    // Packages directory unreadable or absent.
  }

  // Fallback for unpackaged Windows Terminal installations.
  try {
    return readFileSync(
      path.join(localAppData, "Microsoft", "Windows Terminal", "settings.json"),
      "utf8",
    );
  } catch {
    return null;
  }
}

/**
 * Fast, synchronous Windows Terminal canvas detector.
 *
 * When running inside Windows Terminal (`WT_SESSION` set on `win32`) and OSC 11
 * didn't reply in time, read Windows Terminal's own `settings.json` to extract
 * the exact configured canvas background hex and brightness.
 */
export function detectWindowsTerminalBackground(
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
  readSettings?: () => string | null,
): DetectedTerminalBackground | null {
  if (platform !== "win32") return null;
  if (!(env.WT_SESSION ?? "").trim()) return null;
  const raw = readSettings ? readSettings() : readWindowsTerminalSettingsFromDisk(env);
  if (!raw) return null;
  return parseWindowsTerminalSettingsBackground(raw, env);
}

export type DetectedTerminalBackground = {
  brightness: TuiBrightness;
  hex: string;
  /**
   * True when the brightness comes from the terminal itself or its host
   * windowing layer (e.g. Ptyxis `interface-style` or DECSET 2031 push)
   * without an exact RGB hex, as opposed to an OS-level appearance guess.
   */
  trustedCanvas?: boolean;
};

/**
 * Probe the terminal for its background color.
 *
 * Resolves null when the terminal is not a TTY, does not answer in time, or
 * answers with something unparseable — callers treat null as "keep the current
 * default" rather than guessing.
 */
async function probeTerminalBackground(
  args: DetectTerminalBackgroundArgs = {},
): Promise<DetectedTerminalBackground | null> {
  const stdin = (args.stdin ?? process.stdin) as Stdin;
  const stdout = args.stdout ?? process.stdout;
  const platform = args.platform ?? process.platform;
  const timeoutMs = args.timeoutMs ?? (platform === "win32" ? 250 : 100);
  const isTerminal = args.isTerminal ?? isTerminalDevice;

  if (!stdout || !(stdout as { isTTY?: boolean }).isTTY) return null;
  if (!stdin || !(stdin as { isTTY?: boolean }).isTTY) return null;
  if (typeof stdin.setRawMode !== "function") return null;
  if (!isTerminal(stdin)) return null;

  const wasRaw = Boolean((stdin as { isRaw?: boolean }).isRaw);

  return await new Promise<DetectedTerminalBackground | null>((resolve) => {
    let buffer = "";
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = (result: DetectedTerminalBackground | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      stdin.off("data", onData);
      if (args.preserveInput && stdin instanceof ReadStream) {
        // Leave ordinary keystrokes in the stream for the startup reader. Do
        // not replay a terminal reply as text, including unsupported OSCs.
        stdin.pause();
        const { pending } = splitProbeInput(buffer);
        if (pending) stdin.unshift(Buffer.from(pending, "latin1"));
      }
      // Restore raw mode to exactly what the caller had. The TUI sets raw mode
      // itself later; leaving the terminal flipped would swallow first keys.
      //
      // Other callers do not own the next reader, so leave their flowing
      // state alone; only startup explicitly resumes the buffered handoff.
      try {
        if (!wasRaw) stdin.setRawMode?.(false);
      } catch {
        // A closed or non-TTY stdin cannot be restored — nothing to do.
      }
      resolve(result);
    };

    const onData = (chunk: Buffer | string) => {
      buffer += chunk.toString("latin1");
      const { detected } = splitProbeInput(buffer);
      if (detected) finish(detected);
      // Guard against a terminal streaming unrelated input at us forever.
      else if (buffer.length > 256) finish(null);
    };

    try {
      stdin.setRawMode(true);
      stdin.resume();
      stdin.on("data", onData);
      timer = setTimeout(() => finish(null), timeoutMs);
      stdout.write(OSC11_QUERY);
    } catch {
      finish(null);
      return;
    }
  });
}

/**
 * Probe the terminal for its background color, with an optional system
 * dark/light fallback when the probe yields nothing.
 *
 * When `args.allowSystemFallback` is set and the probe returns null (non-TTY,
 * silent terminal, unparseable reply), this resolves from the OS dark/light
 * preference (macOS `defaults` / Linux `gsettings`). The brightness is used as
 * the detected value; the base hex is left empty so the palette's per-theme
 * default hex applies. Low-frequency callers (startup / 30s poll / `/theme
 * refresh`) pass this flag; the hot rendering path never does.
 */
export async function detectTerminalBackground(
  args: DetectTerminalBackgroundArgs = {},
): Promise<DetectedTerminalBackground | null> {
  // A host that reports a canvas its terminal disagrees with must be asked the
  // host, not the terminal: see detectPtyxisCanvasBrightness. `hex` stays empty
  // because the host reports a scheme, not a color — the palette's own base hex
  // then applies instead of blending surfaces toward a made-up black.
  const hostCanvas = args.trustHostCanvas
    ? detectPtyxisCanvasBrightness(
        args.env ?? process.env,
        args.readGsettings ?? readGsettingsKey,
      )
    : null;
  if (hostCanvas) return { brightness: hostCanvas, hex: "", trustedCanvas: true };
  const r = await probeTerminalBackground(args);
  if (r) return r;
  // Windows Terminal settings.json gives the terminal's own configured canvas
  // hex (not an OS guess), so it applies even in "terminal" mode without
  // allowSystemFallback.
  const wtCanvas = detectWindowsTerminalBackground(
    args.env ?? process.env,
    args.platform ?? process.platform,
    args.readWindowsTerminalSettings,
  );
  if (wtCanvas) return wtCanvas;
  if (!args.allowSystemFallback) return null;
  const brightness = detectSystemBrightness(args.env ?? process.env, {
    allowSubprocess: true,
  });
  return brightness ? { brightness, hex: "" } : null;
}

/**
 * Probe the terminal for its background brightness.
 *
 * Thin wrapper over detectTerminalBackground returning only the brightness,
 * kept for callers that just need light/dark (existing tests depend on it).
 */
export async function detectTerminalBrightness(
  args: DetectTerminalBackgroundArgs & { allowSubprocess?: boolean } = {},
): Promise<TuiBrightness | null> {
  const r = await detectTerminalBackground({
    ...args,
    // Preserve legacy `allowSubprocess` semantics through the wrapper's
    // system fallback.
    allowSystemFallback: args.allowSystemFallback ?? args.allowSubprocess,
  });
  return r ? r.brightness : null;
}

/**
 * Detect system dark/light mode preference via environment variables or OS-level signals.
 *
 * Strategy (first match wins):
 * 1. Pure env signals via detectSystemBrightnessFromEnv (AppleInterfaceStyle, COLOR_SCHEME, GTK_THEME, etc.).
 * 2. OS subprocess fallback (macOS `defaults read -g AppleInterfaceStyle` or Linux `gsettings`).
 *    Subprocess check is disabled by default (allowSubprocess=false) and only runs when opted in.
 */
export function detectSystemBrightness(
  env: Record<string, string | undefined> = process.env,
  options: { allowSubprocess?: boolean } = {},
): TuiBrightness | null {
  const envResult = detectSystemBrightnessFromEnv(env);
  if (envResult) return envResult;

  const allowSubprocess = options.allowSubprocess ?? false;
  if (!allowSubprocess) {
    return null;
  }

  if (process.platform === "darwin") {
    try {
      const out = execFileSync("defaults", ["read", "-g", "AppleInterfaceStyle"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 200,
      }).trim();
      if (out.toLowerCase() === "dark") return "dark";
    } catch {
      // Key doesn't exist when macOS is in light mode, or defaults read failed
    }
  } else if (process.platform === "linux") {
    try {
      const out = execFileSync(
        "gsettings",
        ["get", "org.gnome.desktop.interface", "color-scheme"],
        {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          timeout: 200,
        },
      ).trim();
      const scheme = parseGnomeColorScheme(out);
      if (scheme) return scheme;
      const val = out.toLowerCase();
      if (/(?:^|[\s\-_:])dark(?:$|[\s\-_:])/i.test(val)) return "dark";
      if (/(?:^|[\s\-_:])light(?:$|[\s\-_:])/i.test(val)) return "light";
    } catch {
      // gsettings binary missing or failed
    }
  }

  return null;
}

