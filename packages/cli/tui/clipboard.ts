/**
 * 剪贴板写入使用一条明确的传输腿：
 * - 本地会话写系统剪贴板（pbcopy / powershell / wl-copy / xclip / clipboardy）；
 * - SSH 交互会话只发 OSC 52，由终端写客户端剪贴板。
 *
 * 同一次复制不能先写系统剪贴板、再补发 OSC 52。终端消费输出是异步的，晚到的
 * OSC 52 会把用户随后在浏览器中复制的新内容覆盖成旧内容。
 */

import { execFile, spawn } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

const execClipboard = promisify(execFile);

function resolveWindowsPowerShell(env: NodeJS.ProcessEnv = process.env): string {
  const sysRoot = env.SystemRoot || env.WINDIR || "C:\\Windows";
  return join(sysRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

/** Read system text without preferring a potentially lossy XWayland text/plain offer. */
export async function readClipboardText(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  if (process.platform === "win32") {
    // Avoid clipboardy's bundled clipboard_x86_64.exe which cannot be executed
    // directly from Bun's virtual bunfs in compiled Windows binaries.
    const { stdout } = await execClipboard(
      resolveWindowsPowerShell(env),
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $v = Get-Clipboard -Raw; if ($null -ne $v) { [Console]::Out.Write($v) }",
      ],
      {
        env,
        encoding: "utf8",
        timeout: 3000,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
      },
    );
    return stdout;
  }
  if (process.platform === "linux" && (env.WAYLAND_DISPLAY || env.XDG_SESSION_TYPE === "wayland")) {
    for (const mime of ["text/plain;charset=utf-8", "UTF8_STRING"]) {
      try {
        const { stdout } = await execClipboard("wl-paste", ["--no-newline", "--type", mime], {
          env,
          encoding: "utf8",
          timeout: 1500,
          maxBuffer: 16 * 1024 * 1024,
        });
        return stdout;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        // A missing command or timed-out compositor won't be fixed by another MIME request.
        if (code === "ENOENT" || (error as { killed?: boolean }).killed) break;
      }
    }
  }
  const { default: clipboard } = await import("clipboardy");
  return clipboard.read();
}

/** Write text to the local OS clipboard without relying on external .exe fallbacks on Windows. */
export async function writeSystemClipboardText(
  text: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  if (process.platform === "win32") {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        resolveWindowsPowerShell(env),
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "[Console]::InputEncoding = [System.Text.Encoding]::UTF8; $v = [Console]::In.ReadToEnd(); Set-Clipboard -Value $v",
        ],
        {
          env,
          windowsHide: true,
          stdio: ["pipe", "ignore", "pipe"],
        },
      );
      const MAX_STDERR_CHARS = 4096;
      let stderr = "";
      let settled = false;
      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      };
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* ignore kill errors if process already exited */
        }
        finish(new Error("PowerShell Set-Clipboard timed out"));
      }, 3000);
      child.stdin?.on("error", () => {
        /* ignore EPIPE when PowerShell exits early or fails to spawn */
      });
      child.stderr?.on("data", (chunk: Buffer | string) => {
        if (stderr.length < MAX_STDERR_CHARS) {
          stderr += String(chunk).slice(0, MAX_STDERR_CHARS - stderr.length);
        }
      });
      child.on("error", (err) => {
        finish(err);
      });
      child.on("close", (code) => {
        if (code === 0) finish();
        else finish(new Error(stderr.trim() || `PowerShell Set-Clipboard exited with code ${code}`));
      });
      child.stdin?.end(text, "utf8");
    });
    return;
  }
  const { default: clipboard } = await import("clipboardy");
  await clipboard.write(text);
}

export type ClipboardWriteTransport = "system" | "osc52" | "unavailable";

export type ClipboardTarget = {
  /** 系统剪贴板写入器（由调用方注入，默认 clipboardy）。 */
  systemWrite: (text: string) => Promise<void>;
  /** 终端输出流，用于发送 OSC 52 序列。 */
  output: { write: (chunk: string) => unknown };
  /** 本次复制唯一允许使用的传输腿。 */
  transport: ClipboardWriteTransport;
};

/**
 * 发送 OSC 52 剪贴板序列。base64 编码的文本会被写进终端剪贴板；
 * 远程 SSH、tmux、现代终端（iTerm2 / Kitty / Ghostty 等）都支持。
 */
export function osc52SetClipboard(text: string, output: { write: (chunk: string) => unknown }): void {
  const payload = Buffer.from(text, "utf8").toString("base64");
  // OSC 52, 剪贴板目标 c (clipboard), payload base64, BEL 结尾。
  output.write(`\x1b]52;c;${payload}\x07`);
}

/**
 * 统一的剪贴板写入入口。每次调用只走选定的一条腿，且失败向调用方报告；绝不在
 * 已完成的系统写入后排队补发同一份旧内容。
 */
export async function writeClipboard(
  text: string,
  target: ClipboardTarget,
): Promise<void> {
  if (target.transport === "system") {
    await target.systemWrite(text);
    return;
  }
  if (target.transport === "osc52") {
    osc52SetClipboard(text, target.output);
    return;
  }
  throw new Error(
    "Client clipboard is unavailable in a non-interactive remote session.",
  );
}
