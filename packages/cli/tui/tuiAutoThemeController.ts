import {
  detectTerminalBackground,
  isPtyxisTerminal,
  isTerminalDevice,
  OSC11_QUERY,
  resetPtyxisCanvasCache,
  type DetectedTerminalBackground,
} from "./detectBackground";

export interface TuiAutoThemeControllerOptions {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
  env: NodeJS.ProcessEnv;
  colorEnabled: boolean;
  initialSawOsc11Reply: boolean;
  canQuery: () => boolean;
  canWriteColorSchemeQuery: () => boolean;
  applyLiveBackground: (bg: DetectedTerminalBackground) => void;
}

export interface TuiAutoThemeController {
  readonly enabled: boolean;
  setHasPendingInput: (reader: () => boolean) => void;
  requestQuery: () => void;
  requestQueryIfSeen: () => void;
  startIfSeen: () => void;
  retryInitialQueryIfNeeded: () => void;
  handleOsc11Background: (bg: DetectedTerminalBackground) => void;
  handleColorSchemeReport: (scheme: "dark" | "light") => void;
  dispose: () => void;
}

const DEFAULT_AUTO_THEME_POLL_MS = 5_000;
const MIN_AUTO_THEME_POLL_MS = 50;

/**
 * Owns live terminal background detection (OSC 11 polling, CSI 997 color-scheme
 * reports, Ptyxis VTE fallback) for a single TUI workspace session.
 */
export function createTuiAutoThemeController(
  options: TuiAutoThemeControllerOptions,
): TuiAutoThemeController {
  const {
    input,
    output,
    env,
    colorEnabled,
    canQuery,
    canWriteColorSchemeQuery,
    applyLiveBackground,
  } = options;

  const enabled =
    Boolean((output as { isTTY?: boolean }).isTTY) &&
    (env.NOLO_TUI_AUTO_THEME ?? "") !== "0" &&
    colorEnabled;

  const rawPollMs = Number.parseInt(env.NOLO_TUI_AUTO_THEME_POLL_MS ?? "", 10);
  const pollMs =
    Number.isFinite(rawPollMs) && rawPollMs >= MIN_AUTO_THEME_POLL_MS
      ? Math.min(rawPollMs, 2_147_483_647)
      : DEFAULT_AUTO_THEME_POLL_MS;

  let sawOsc11Reply = options.initialSawOsc11Reply;
  let timer: ReturnType<typeof setInterval> | null = null;
  let disposed = false;
  let hasPendingInput: () => boolean = () => false;

  const dispose = () => {
    disposed = true;
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };

  const safeWriteOsc11 = () => {
    if (disposed) return;
    try {
      output.write(OSC11_QUERY);
    } catch {
      dispose();
    }
  };

  const requestQuery = () => {
    if (disposed || !enabled) return;
    if (!canQuery()) return;
    if (hasPendingInput()) return;
    safeWriteOsc11();
  };

  const requestQueryIfSeen = () => {
    if (sawOsc11Reply) requestQuery();
  };

  const startPoll = () => {
    if (disposed || !enabled || timer !== null) return;
    timer = setInterval(requestQuery, pollMs);
    timer.unref?.();
  };

  const startIfSeen = () => {
    if (sawOsc11Reply) startPoll();
  };

  const retryInitialQueryIfNeeded = () => {
    if (!disposed && !sawOsc11Reply && isTerminalDevice(input) && !isPtyxisTerminal(env)) {
      requestQuery();
    }
  };

  const handleOsc11Background = (bg: DetectedTerminalBackground) => {
    if (disposed) return;
    // Ptyxis' VTE answer is the palette default, not the canvas (see
    // detectPtyxisCanvasBrightness). Applying it repaints the wrong
    // palette, and starting its poll would keep re-asserting it.
    sawOsc11Reply = true;
    if (isPtyxisTerminal(env)) return;
    startPoll();
    applyLiveBackground(bg);
  };

  const handleColorSchemeReport = (scheme: "dark" | "light") => {
    if (disposed) return;
    if (isPtyxisTerminal(env)) {
      resetPtyxisCanvasCache();
      void detectTerminalBackground({
        stdin: input as NodeJS.ReadStream & { setRawMode?: (mode: boolean) => void },
        stdout: output as NodeJS.WritableStream & { isTTY?: boolean },
        env,
        allowSystemFallback: true,
        trustHostCanvas: true,
      })
        .then((next) => {
          if (!disposed && next) applyLiveBackground(next);
        })
        .catch(() => {
          /* best-effort background probe */
        });
      return;
    }
    if (!sawOsc11Reply) {
      applyLiveBackground({ brightness: scheme, hex: "", trustedCanvas: true });
    }
    if (canWriteColorSchemeQuery()) {
      safeWriteOsc11();
    }
  };

  return {
    enabled,
    setHasPendingInput: (reader) => {
      hasPendingInput = reader;
    },
    requestQuery,
    requestQueryIfSeen,
    startIfSeen,
    retryInitialQueryIfNeeded,
    handleOsc11Background,
    handleColorSchemeReport,
    dispose,
  };
}
