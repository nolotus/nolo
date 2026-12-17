/**
 * 用系统默认应用打开正文里的 http(s) URL 与本地文件路径（左键/Ctrl+左键）。
 *
 * 安全边界（review 关注的四条）：
 * - URL 只接受 `http:` / `https:`，其它协议（`javascript:` / `data:` …）一律拒绝；
 * - 文件只接受本地路径与 `file://` URI（见 normalizeLocalTarget），
 *   `file://` 只允许空 host / `localhost`，拒绝 UNC 与远程 host；
 * - 拒绝含控制字符（NUL / 换行等）的目标 —— 参数注入与终端转义都由此挡住；
 * - 命令与参数分开放进数组交给 spawn，**从不拼接 shell 字符串**：
 *   路径里的 `&`、`;`、`|`、空格、`$()` 都不会被解释成 shell 语法；
 * - 子进程 detached + stdio ignore + unref，不占用 TUI 的 stdin/stdout，也不阻塞事件循环。
 *
 * 这里只做纯判定与注入式 spawn，不做任何渲染层改动（不注入 OSC 8）。
 */
import { spawn as nodeSpawn } from "node:child_process";

export type UrlOpenCommand = {
  command: string;
  args: string[];
};

/** 注入点：测试用假的 spawn 断言 argv，不真的开浏览器。 */
export type UrlOpenerSpawn = (
  command: string,
  args: string[],
  options: { detached: true; stdio: "ignore" },
) => {
  unref?: () => void;
  on?: (event: string, listener: (error: unknown) => void) => void;
};

/** 超过这个长度的“URL”几乎必然是误匹配，拒绝打开（同时限制正则/opener 开销）。 */
export const MAX_URL_LENGTH = 2048;

/**
 * 校验并规范化待打开 URL：必须是可解析的绝对 http(s) URL，且不含控制字符。
 * 不合法返回 null（调用方据此拒绝打开）。
 */
export function normalizeHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_URL_LENGTH) return null;
  // 控制字符：换行/NUL/ESC —— 既会污染 argv，也可能被某些 opener 当成额外参数。
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.hostname.length === 0) return null;
  return trimmed;
}


/** 本地文件目标的归一结果：`filePath` 是要传给 opener 的路径（绝对化后）。 */
export type LocalFileTarget = { filePath: string };

const MAX_PATH_LENGTH = 4096;

/**
 * 把 `file://` URI 还原成本地路径。只允许空 host / `localhost`；
 * 带其它 host（含 UNC `server\share`、远程主机）一律拒绝 —— 正文里的
 * 这类 URI 不该被本机 opener 直接消费。百分号解码失败按原样保留
 * （与 pasteImage.fileUriToPath 同口径）。
 */
function fileUriToLocalPath(raw: string): string | null {
  const rest = raw.slice("file://".length);
  // rest 形如 [/path][?query][#frag]；host 段在首个 `/` 之前（也可能是 `localhost/path`）。
  const slashAt = rest.indexOf("/");
  const host = slashAt === -1 ? rest : rest.slice(0, slashAt);
  if (host !== "" && host.toLowerCase() !== "localhost") return null;
  let pathPart = slashAt === -1 ? "" : rest.slice(slashAt);
  // 去掉 query / fragment（本地路径不携带它们）。
  const cutAt = pathPart.search(/[?#]/);
  if (cutAt !== -1) pathPart = pathPart.slice(0, cutAt);
  if (!pathPart) return null;
  try {
    return decodeURIComponent(pathPart);
  } catch {
    return pathPart;
  }
}

/**
 * 校验并归一本地文件目标（绝对路径、相对路径、`file://` URI）。
 *
 * - 拒绝：空、超长、含控制字符、以 `-` 开头（opener 旗标注入，如 `--help`）、
 *   协议相对 `//host/path`、`file://` 远程 host。
 * - `cwd` 用于把相对路径解析为绝对路径（点击时以会话 cwd 为准）；
 *   `platform` 决定 Windows 盘符 / UNC 的识别（注入便于测试）。
 * - UNC（`\\server\share`）在 Windows 上合法；POSIX 上同样按字面
 *   路径拒绝（以双反斜杠开头且无可用语义）。
 */
export function normalizeLocalTarget(
  raw: string,
  options: { cwd?: string; platform?: NodeJS.Platform } = {},
): LocalFileTarget | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_PATH_LENGTH) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f]/.test(trimmed)) return null;
  // 以 - 开头会被 opener 当旗标（--help / -a …），拒绝。
  if (trimmed.startsWith("-")) return null;
  const platform = options.platform ?? process.platform;

  let pathPart = trimmed;
  if (/^file:/i.test(trimmed)) {
    const restored = fileUriToLocalPath(trimmed);
    if (restored === null) return null;
    pathPart = restored;
    if (pathPart.startsWith("-")) return null;
  } else if (trimmed.startsWith("//")) {
    // 协议相对 //host/path 不是本地打开目标。
    return null;
  }

  // 绝对路径判定（各平台）。UNC（\\server\share）在所有平台拒绝：
  // 正文里的 UNC 一次点击就可能向任意主机发起 SMB 认证，应在非 win32
  // 语境同样挡住；Windows 打开文件只走盘符绝对路径与相对路径。
  const isWinAbs =
    platform === "win32" && /^[a-zA-Z]:[\\/]/.test(pathPart);
  const isUnc = pathPart.startsWith("\\\\");
  const isPosixAbs = pathPart.startsWith("/");
  if (isUnc) return null;

  // `~/...` expands against HOME (all platforms; Windows falls back to
  // USERPROFILE). Without a home we cannot resolve it — refuse rather
  // than opening a literal `~` directory under cwd.
  if (pathPart.startsWith("~/") || pathPart === "~") {
    const home =
      platform === "win32"
        ? process.env.USERPROFILE || process.env.HOME
        : process.env.HOME;
    if (!home) return null;
    const rest = pathPart.slice(1); // "/..." or ""
    return { filePath: home + rest };
  }

  // 非 win32 平台的盘符形态（C:\\…）不是本地路径：直接拒绝，
  // 不要拼进 cwd 变成一个不存在的相对路径交给 xdg-open。
  if (platform !== "win32" && /^[a-zA-Z]:[\\/]/.test(pathPart)) return null;

  const cwd = options.cwd;
  let resolved = pathPart;
  if (!isWinAbs && !isUnc && !isPosixAbs) {
    if (!cwd) return null;
    const sep = platform === "win32" ? "\\" : "/";
    resolved = cwd.endsWith(sep) ? cwd + pathPart : cwd + sep + pathPart;
  }
  return { filePath: resolved };
}

/**
 * 解析本地文件的平台 opener 命令（纯函数，便于测试）。
 * - macOS：`open <path>`
 * - Linux/*BSD：`xdg-open <path>`
 * - Windows：`rundll32 url.dll,FileProtocolHandler <path>`（不经 cmd.exe）
 */
export function resolveFileOpenCommand(
  platform: NodeJS.Platform,
  filePath: string,
): UrlOpenCommand | null {
  if (filePath.startsWith("-")) return null;
  if (platform === "darwin") {
    return { command: "open", args: [filePath] };
  }
  if (platform === "win32") {
    return {
      command: "rundll32.exe",
      args: ["url.dll,FileProtocolHandler", filePath],
    };
  }
  return { command: "xdg-open", args: [filePath] };
}

function spawnDetached(
  resolved: UrlOpenCommand,
  spawnImpl: UrlOpenerSpawn,
  onError?: (message: string) => void,
): boolean {
  const report = (error: unknown): void => {
    try {
      onError?.(error instanceof Error ? error.message : String(error));
    } catch {
      /* 诊断回调永不抛出 */
    }
  };
  try {
    const child = spawnImpl(resolved.command, resolved.args, {
      detached: true,
      stdio: "ignore",
    });
    // ENOENT 等 spawn 失败是异步 error 事件：不监听会变成未捕获异常打崩 TUI。
    child.on?.("error", report);
    child.unref?.();
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

/**
 * 用系统默认应用打开本地文件（图片/PDF/文档均按系统关联分发）。
 * 返回是否**已发出**打开请求；校验失败返回 false 且不 spawn。
 */
export function openLocalFile(
  raw: string,
  options: {
    platform?: NodeJS.Platform;
    cwd?: string;
    spawnImpl?: UrlOpenerSpawn;
    onError?: (message: string) => void;
  } = {},
): boolean {
  const target = normalizeLocalTarget(raw, {
    cwd: options.cwd,
    platform: options.platform ?? process.platform,
  });
  if (target === null) return false;
  const resolved = resolveFileOpenCommand(
    options.platform ?? process.platform,
    target.filePath,
  );
  if (!resolved) return false;
  const spawnImpl = options.spawnImpl ?? (nodeSpawn as unknown as UrlOpenerSpawn);
  return spawnDetached(resolved, spawnImpl, options.onError);
}

/**
 * 统一入口：`http(s)://…` 走浏览器，其余按本地文件打开。
 * 调用方（点击命中、OSC 8）只需把命中的原文交给这里。
 */
export function openExternalTarget(
  raw: string,
  options: {
    platform?: NodeJS.Platform;
    cwd?: string;
    spawnImpl?: UrlOpenerSpawn;
    onError?: (message: string) => void;
  } = {},
): boolean {
  if (/^https?:\/\//i.test(raw.trim())) {
    return openExternalUrl(raw, {
      platform: options.platform,
      spawnImpl: options.spawnImpl,
      onError: options.onError,
    });
  }
  return openLocalFile(raw, options);
}

/**
 * 解析平台 opener 命令（纯函数，便于测试）。
 * 命令行始终是 `[command, ...args]` 的数组形式，绝不返回 shell 字符串。
 */
export function resolveUrlOpenCommand(
  platform: NodeJS.Platform,
  url: string,
): UrlOpenCommand | null {
  if (normalizeHttpUrl(url) === null) return null;
  if (platform === "darwin") {
    return { command: "open", args: [url] };
  }
  if (platform === "win32") {
    // 不经 cmd.exe：URL 作为独立 argv 交给 FileProtocolHandler，无 shell 解析。
    return { command: "rundll32.exe", args: ["url.dll,FileProtocolHandler", url] };
  }
  return { command: "xdg-open", args: [url] };
}

/**
 * 用系统默认浏览器打开 URL。返回是否**已发出**打开请求（不代表浏览器一定起来了）。
 * 校验失败一律返回 false 且不 spawn。
 */
export function openExternalUrl(
  raw: string,
  options: {
    platform?: NodeJS.Platform;
    spawnImpl?: UrlOpenerSpawn;
    onError?: (message: string) => void;
  } = {},
): boolean {
  const url = normalizeHttpUrl(raw);
  if (url === null) return false;
  const resolved = resolveUrlOpenCommand(options.platform ?? process.platform, url);
  if (!resolved) return false;

  const spawnImpl = options.spawnImpl ?? (nodeSpawn as unknown as UrlOpenerSpawn);
  return spawnDetached(resolved, spawnImpl, options.onError);
}
