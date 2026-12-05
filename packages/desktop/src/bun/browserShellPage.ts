// packages/desktop/src/bun/browserShellPage.ts
//
// Nolo Browser 壳页的承载方式（宿主与 electrobun.config.ts 的唯一真值）。
//
// 承载方式：**`data:text/html` URL**，壳页 HTML 作为打包资源随 copy 落到
// `Resources/app/browser-shell/index.html`，宿主启动时用 readFileSync 读入并构造
// data: URL 给 BrowserWindow。
//
// 为什么不是 `views://`（2026-12-02 真机实测推翻静态推理）：
// - 产物里确实有 Resources/app/views/browser/index.html，但 `views://` 在原生库
//   里是 `ViewsSchemeHandlerFactory` 从 **ASAR 归档**读取的
//   （`libNativeWrapper_cef.so` / `libNativeWrapper.so` 里的
//   `ERROR CEF loadViewsFile: Failed to open ASAR archive at %s`）；
// - 我们的打包是 flat files（launcher 日志 `Loading app code from flat files`，
//   `hutch-engine` 的 `useAsar: false`），安装产物里没有任何 `.asar`；
// - 实测现象：窗口创建后 25s 内没有 `[desktop] browser shell dom-ready`。
// 不要为此改成 `useAsar: true`：那会动整条打包链路（native 模块、LevelDB
// prebuild、post-wrap 重定位），风险远超壳页本身。
//
// 为什么不是内嵌服务器路由：壳页会拿到应用 origin，从而天然获得
// `/api/desktop*` 的「可信同源」身份（isTrustedDesktopSameOriginRequest）。
// data: URL 的 origin 是 opaque（`null`），永远不等于应用 origin，因此拿不到
// 可信同源身份——安全效果与原本想要的 `views://` 一致。

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** 仓库内源文件（相对 packages/desktop）。 */
export const BROWSER_SHELL_SOURCE_PATH = "src/views/browser/index.html";

/** 打包产物内路径（相对 Resources/app）。 */
export const BROWSER_SHELL_PACKAGED_PATH = "browser-shell/index.html";

/** 壳页 HTML 在安装产物里的绝对路径（dev 构建与正式安装同一层级）。 */
export function resolveBrowserShellHtmlPath(packagedResourcesDir: string): string {
  return join(packagedResourcesDir, "app", BROWSER_SHELL_PACKAGED_PATH);
}

/** 壳页 HTML 的来源：打包资源，还是仓库源码（dev 模式）。 */
export type BrowserShellHtmlOrigin = "packaged" | "source";

export type BrowserShellHtmlSource = { path: string; origin: BrowserShellHtmlOrigin };

/**
 * 仓库源码路径候选（M7：`bun run desktop:dev` 没有打包产物，只认打包路径会取不到）。
 *
 * 两个候选，按顺序：
 * 1. 模块相对：`src/bun` → `src/views/browser/index.html`（直接跑源码时命中）；
 * 2. cwd 相对：`process.cwd()/src/views/browser/index.html`（dev 把 bun 入口打包到
 *    临时目录时 import.meta.dir 不再是 src/bun，而 dev 的 cwd 是 packages/desktop）。
 *
 * 只读源码路径，不读 `process.execPath`——dev 下没有 Resources 目录。
 */
export function resolveBrowserShellSourceHtmlPaths(): string[] {
  const candidates = [join(import.meta.dir, "../views/browser/index.html")];
  try {
    candidates.push(join(process.cwd(), BROWSER_SHELL_SOURCE_PATH));
  } catch {
    // process.cwd() 可能抛（cwd 被删）；取不到就只用模块相对候选。
  }
  return [...new Set(candidates)];
}

/**
 * 壳页 HTML 路径判定（纯函数，exists 可注入以便单测）。
 *
 * 顺序：打包路径存在 → 用打包；否则依次试源码候选；都没有 → null。
 * null 是"资源缺失"的唯一信号，调用方据此显示错误窗（M6），不要开空白窗。
 */
export function resolveBrowserShellHtmlSource(input: {
  packagedPath: string;
  sourcePaths?: readonly string[];
  exists?: (path: string) => boolean;
}): BrowserShellHtmlSource | null {
  const exists = input.exists ?? ((path: string) => existsSync(path));
  if (exists(input.packagedPath)) {
    return { path: input.packagedPath, origin: "packaged" };
  }
  for (const candidate of input.sourcePaths ?? []) {
    if (exists(candidate)) return { path: candidate, origin: "source" };
  }
  return null;
}

/**
 * 壳页 URL：`data:text/html;charset=utf-8,<encodeURIComponent(html)>`。
 * origin 为 opaque(null)，不是应用 origin，因此不会获得 desktop API 的可信同源身份。
 */
export function buildBrowserShellUrl(html: string): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

/**
 * 读取壳页 HTML。返回来源路径与来源（packaged/source）便于日志诊断；
 * 全都读不到时返回 null（调用方必须显示错误窗并记录诊断，见 M6）。
 */
export function loadBrowserShellHtml(
  packagedResourcesDir: string,
  options: { sourceHtmlPaths?: readonly string[] } = {},
): { html: string; path: string; origin: BrowserShellHtmlOrigin } | null {
  const source = resolveBrowserShellHtmlSource({
    packagedPath: resolveBrowserShellHtmlPath(packagedResourcesDir),
    sourcePaths: options.sourceHtmlPaths ?? resolveBrowserShellSourceHtmlPaths(),
  });
  if (!source) return null;
  try {
    const html = readFileSync(source.path, "utf8");
    if (html.trim().length === 0) return null;
    return { html, path: source.path, origin: source.origin };
  } catch {
    return null;
  }
}

/**
 * 读取壳页 HTML（只要内容）。读不到时返回 null，调用方必须放弃开窗并记录诊断，
 * 不要开一个没有 UI 的空白浏览器窗口。
 */
export function readBrowserShellHtml(
  packagedResourcesDir: string,
  options: { sourceHtmlPaths?: readonly string[] } = {},
): string | null {
  return loadBrowserShellHtml(packagedResourcesDir, options)?.html ?? null;
}

// ---------------------------------------------------------------------------
// 错误页（M6）
// ---------------------------------------------------------------------------
//
// 壳页资源缺失 / 壳页在窗口里超时不起来时，用户看到的不能是"点了没反应"或一张
// 空白窗。错误页因此**必须**是内联字符串常量：它不能依赖任何一个打包资源，
// 资源缺失时它还得能显示。任何外部输入（路径、原因）都要先转义再拼进 HTML。

export const BROWSER_SHELL_ERROR_TITLE = "Nolo Browser — 无法加载界面";

/**
 * 壳页 dom-ready 的就绪等待窗口（P3）。
 *
 * 为什么不是 10s：10s 是按"data: URL 静态文档应当瞬间就绪"取的直觉值，没有实测
 * 支撑；CEF 首窗冷启动（首次创建 + 原生库加载 + 首帧合成）在冷缓存/慢盘/安全软件
 * 扫描的机器上很容易占用十几秒，10s 会把"只是慢"判成"坏了"，然后永久切到错误页。
 *
 * 20–30s 的依据（均为机制推理，未在慢机上实测具体秒数，真机只验证了"正常机器上
 * dom-ready 会出现"）：data: URL 壳页本身是秒级的，超出部分几乎全是 CEF/原生库
 * 冷启动与首帧合成的一次性成本——它随磁盘与安全软件抖动，不随我们的代码变化，
 * 所以宁可选一个偏大的值；同时用下面的"重载一次 + 短窗口"把一次性慢启动和真的
 * 坏掉区分开，避免把等待窗口无限拉长。
 */
export const BROWSER_SHELL_READY_TIMEOUT_MS = 25_000;

/**
 * 首次超时后自动重载壳页，再给的短等待窗口（P3）。
 * 重载已排除"这一次没起来"（首帧/进程抖动），所以这里只需要覆盖正常就绪时间。
 */
export const BROWSER_SHELL_RELOAD_GRACE_MS = 10_000;

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** 最小 HTML 转义（& < > " '）。拼错误页里的路径/原因必须走这里。 */
export function escapeHtmlText(value: unknown): string {
  const text = typeof value === "string" ? value : String(value ?? "");
  return text.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

/** 错误页模板：占位符替换后就是完整文档，不引用任何外部资源。 */
const BROWSER_SHELL_ERROR_TEMPLATE = `<!doctype html>
<html lang="zh">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>__TITLE__</title>
    <style>
      :root { color-scheme: light dark; }
      html, body { margin: 0; height: 100%; }
      body {
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 32px;
        background: #f8fafc;
        color: #0f172a;
        font: 14px/1.55 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      @media (prefers-color-scheme: dark) {
        body { background: #111318; color: #e6e8ee; }
        .card { border-color: rgba(255, 255, 255, 0.12); background: #1b1e25; }
        code { background: rgba(255, 255, 255, 0.08); }
        .muted { color: #9aa3b2; }
      }
      .card {
        max-width: 620px;
        width: 100%;
        padding: 24px 26px;
        border: 1px solid rgba(15, 23, 42, 0.12);
        border-radius: 12px;
        background: #ffffff;
      }
      h1 { margin: 0 0 12px; font-size: 17px; line-height: 1.35; }
      p { margin: 0 0 10px; }
      .muted { color: #64748b; font-size: 12px; }
      code {
        display: block;
        margin: 0 0 12px;
        padding: 8px 10px;
        border-radius: 8px;
        background: rgba(15, 23, 42, 0.06);
        font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
        word-break: break-all;
        white-space: pre-wrap;
      }
      ul { margin: 0 0 10px; padding-left: 20px; }
      li { margin: 0 0 4px; }
      .retry {
        display: inline-block;
        margin: 0 0 12px;
        padding: 7px 14px;
        border: 1px solid rgba(15, 23, 42, 0.18);
        border-radius: 8px;
        background: rgba(15, 23, 42, 0.04);
        color: inherit;
        font: inherit;
        text-decoration: none;
        cursor: pointer;
      }
      .retry:hover { background: rgba(15, 23, 42, 0.09); }
      .retry[aria-busy="true"] { opacity: 0.6; cursor: progress; }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>__TITLE__</h1>
      <p>__SUMMARY__</p>
      <code>__DETAIL__</code>
      <p class="muted">恢复动作</p>
      <ul>
        <li>__RECOVERY__</li>
      </ul>
      __RETRY__
      <p class="muted">这是一个内置错误页：它不依赖任何打包资源，所以即使资源缺失也能显示。</p>
    </div>
  </body>
</html>`;

/**
 * 错误页里的重试入口（P3）。
 *
 * 超时/失败后如果只给一张静态错误页，用户唯一的出路是关窗再开——但宿主 side 的
 * `browserWindow` 仍然指向那个窗口，再点"浏览器"只是 show 出来，于是就成了"永久
 * 死窗"。这里给一个可点的重试：它只发一条 `retry-shell` 意图（与壳页同一条
 * `__electrobunSendToHost` 通道），由宿主重新 loadURL 壳页并重启就绪等待。
 *
 * 安全性：错误页与壳页同属 `data:text/html`（origin = opaque/null），脚本拿不到
 * 应用 origin，也就拿不到 `/api/desktop*` 的可信同源身份；这段脚本除了发一条
 * 意图之外不做任何事，所有外部输入都已在上面转义。
 *
 * 取舍：脚本只在需要重试时（retry: true）才注入，缺资源那条路径仍保持"纯静态
 * 文档、零脚本"——那里重试会立刻以同样原因再失败，给按钮等于骗人。
 */
const BROWSER_SHELL_ERROR_RETRY_BLOCK = `<a href="#" class="retry" id="nolo-shell-retry" data-action="retry" role="button">重新加载界面</a>
      <script>
        (function () {
          var button = document.getElementById("nolo-shell-retry");
          if (!button) return;
          var label = button.textContent;
          button.addEventListener("click", function (event) {
            event.preventDefault();
            if (button.getAttribute("aria-busy") === "true") return;
            button.setAttribute("aria-busy", "true");
            button.textContent = "正在重新加载…";
            try {
              var send = globalThis.__electrobunSendToHost;
              if (typeof send !== "function") throw new Error("host bridge unavailable");
              send({ type: "nolo-browser-intent", intent: { kind: "retry-shell" } });
            } catch (error) {
              button.removeAttribute("aria-busy");
              button.textContent = label;
              button.setAttribute("title", "无法请求宿主重新加载：" + String(error));
              return;
            }
            // 宿主会重载壳页替换本页；只有失败时才会留在这一页，此时放开按钮。
            setTimeout(function () {
              button.removeAttribute("aria-busy");
              button.textContent = label;
            }, 5000);
          });
        })();
      </script>`;

/**
 * 构造错误页 HTML。全部字段先转义再替换（`$&` 之类的替换模式也走函数形式）。
 */
export function buildBrowserShellErrorHtml(input: {
  /** 缺省为 BROWSER_SHELL_ERROR_TITLE。 */
  title?: string;
  /** 一句话说明发生了什么（不可省略：用户要能判断这不是他点错了）。 */
  summary: string;
  /** 等宽展示的细节：缺失的资源路径、来源等。 */
  detail: string;
  /** 用户能做的一步恢复动作。 */
  recovery: string;
  /** true：渲染"重新加载界面"按钮（宿主必须处理 retry-shell 意图）。 */
  retry?: boolean;
}): string {
  const replacements: Record<string, string> = {
    __TITLE__: escapeHtmlText(input.title ?? BROWSER_SHELL_ERROR_TITLE),
    __SUMMARY__: escapeHtmlText(input.summary),
    __DETAIL__: escapeHtmlText(input.detail),
    __RECOVERY__: escapeHtmlText(input.recovery),
    __RETRY__: input.retry ? BROWSER_SHELL_ERROR_RETRY_BLOCK : "",
  };
  return BROWSER_SHELL_ERROR_TEMPLATE.replace(
    /__TITLE__|__SUMMARY__|__DETAIL__|__RECOVERY__|__RETRY__/g,
    (marker) => replacements[marker] ?? "",
  );
}

/** 错误页的 data: URL（与壳页同一承载方式，origin = opaque/null）。 */
export function buildBrowserShellErrorUrl(input: Parameters<typeof buildBrowserShellErrorHtml>[0]): string {
  return buildBrowserShellUrl(buildBrowserShellErrorHtml(input));
}
