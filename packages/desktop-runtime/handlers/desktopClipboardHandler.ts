import { toErrorMessage } from "core/errorMessage";
import { isTrustedDesktopSameOriginRequest } from "../desktopRequestTrust";

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
};

const DEFAULT_CLIPBOARD_TIMEOUT_MS = 5_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

export function normalizeClipboardTimeoutMs(timeoutMs?: number): number {
  if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return DEFAULT_CLIPBOARD_TIMEOUT_MS;
  }
  return Math.min(MAX_TIMEOUT_MS, Math.max(1, Math.trunc(timeoutMs)));
}

type HandlerDeps = {
  env?: Record<string, string | undefined>;
  writeClipboard?: (text: string) => Promise<void>;
  timeoutMs?: number;
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: JSON_HEADERS,
  });

async function writeProcessInput(proc: any, input: string) {
  const stdin = proc.stdin;
  if (!stdin) return;
  const encoded = new TextEncoder().encode(input);
  if (typeof stdin.getWriter === "function") {
    const writer = stdin.getWriter();
    try {
      await writer.write(encoded);
      await writer.close();
    } finally {
      writer.releaseLock();
    }
    return;
  }
  if (typeof stdin.write === "function") {
    await stdin.write(encoded);
    await stdin.end?.();
  }
}

export const runClipboardCommand = async (
  command: string[],
  text: string,
  options: { ignoreOutput?: boolean; timeoutMs?: number } = {},
) => {
  const timeoutMs = normalizeClipboardTimeoutMs(options.timeoutMs);
  const proc = Bun.spawn(command, {
    stdin: "pipe",
    // xclip / wl-copy fork a background daemon that inherits open stdout/stderr pipes
    // until another app claims the clipboard; piping stderr would hang waiting for EOF.
    stdout: options.ignoreOutput ? "ignore" : "pipe",
    stderr: options.ignoreOutput ? "ignore" : "pipe",
  });

  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      try {
        proc.kill();
      } catch {
        // Best-effort cleanup if process already exited.
      }
      reject(new Error(`Clipboard command timed out: ${command[0]} (${timeoutMs}ms)`));
    }, timeoutMs);
  });

  const execPromise = (async () => {
    await writeProcessInput(proc, text);
    if (options.ignoreOutput) {
      const exitCode = await proc.exited;
      if (exitCode !== 0) {
        throw new Error(`Clipboard command failed: ${command[0]} (exit ${exitCode})`);
      }
      return;
    }
    const [stderr, exitCode] = await Promise.all([
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (exitCode !== 0) {
      throw new Error(stderr.trim() || `Clipboard command failed: ${command[0]}`);
    }
  })();

  try {
    await Promise.race([execPromise, timeoutPromise]);
  } finally {
    if (timer !== null) clearTimeout(timer);
    if (timedOut) {
      // Prevent unhandled rejection from the killed process's execPromise.
      execPromise.catch(() => {});
    }
  }
};

const writeNativeClipboard = async (text: string, timeoutMs = DEFAULT_CLIPBOARD_TIMEOUT_MS) => {
  if (process.platform === "darwin") {
    await runClipboardCommand(["pbcopy"], text, { timeoutMs });
    return;
  }
  if (process.platform === "win32") {
    // clip.exe interprets stdin using the OEM ANSI codepage and corrupts UTF-8 CJK/emoji;
    // PowerShell Set-Clipboard with explicit UTF-8 InputEncoding preserves full Unicode.
    await runClipboardCommand(
      [
        "powershell",
        "-NoProfile",
        "-Command",
        "[Console]::InputEncoding = [System.Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())",
      ],
      text,
      { timeoutMs },
    );
    return;
  }
  if (process.env.WAYLAND_DISPLAY) {
    const wlCopy = Bun.which("wl-copy");
    if (wlCopy) {
      await runClipboardCommand([wlCopy], text, { ignoreOutput: true, timeoutMs });
      return;
    }
  }
  const xsel = Bun.which("xsel");
  if (xsel) {
    await runClipboardCommand([xsel, "--clipboard", "--input"], text, { timeoutMs });
    return;
  }
  const xclip = Bun.which("xclip");
  if (xclip) {
    await runClipboardCommand([xclip, "-selection", "clipboard"], text, { ignoreOutput: true, timeoutMs });
    return;
  }
  const wlCopyFallback = Bun.which("wl-copy");
  if (wlCopyFallback) {
    await runClipboardCommand([wlCopyFallback], text, { ignoreOutput: true, timeoutMs });
    return;
  }
  throw new Error("No native clipboard command is available.");
};

export async function handleDesktopClipboardPost(
  req: Request,
  deps: HandlerDeps = {},
) {
  const env = deps.env ?? process.env;
  if (env.NOLO_DESKTOP !== "1") {
    return json({ error: "Desktop clipboard is only available inside Nolo Desktop." }, 404);
  }
  if (!isTrustedDesktopSameOriginRequest(req, env)) {
    return json({ error: "Forbidden: trusted desktop same-origin required" }, 403);
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const text = typeof body?.text === "string" ? body.text : "";
  if (!text) {
    return json({ error: "text_required" }, 400);
  }

  try {
    await (deps.writeClipboard ?? ((value: string) => writeNativeClipboard(value, deps.timeoutMs)))(text);
    return json({ ok: true });
  } catch (error) {
    return json(
      { ok: false, error: toErrorMessage(error) },
      500,
    );
  }
}
