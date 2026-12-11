import type { ElectrobunConfig } from "electrobun";
import { resolve } from "node:path";
import { DESKTOP_APP_VERSION } from "./desktopVersion";
import { resolveMacSigningPlan } from "./scripts/macSigningPlan";

/**
 * Minimum supported electrobun: 2.0.8.
 *
 * 2.0.2 first carried the upstream fix that makes the native websocket server
 * fall through to the next free port instead of crashing on Windows "port
 * already in use" (TCP 50000). We now require 2.0.8 because that is the
 * release we pin, build and test against: its bootstrap pairs with hutch
 * 0.31.0 / cottontail 0.7.3 (build) and cottontail 0.7.9-canary.1 (app runtime), and
 * its devkit is the one projected into `.hutch/devkit`.
 *
 * 2.0.7 moved update checking, download, preparation and apply handoff into
 * the native core, and made checksum validation strict: `<channel>-<os>-<arch>
 * -checksum.json` must agree with the release manifest hash, and inline
 * `artifact.tarSha256` / `artifact.tarSize` still count when present. Legacy
 * hosts that publish neither keep the pre-2.0.7 behavior.
 *
 * Release archives must stay extractor-compatible — the installer/updater
 * extractor cannot read GNU longname records — so every upstream bump has to
 * keep that gate green. `trim-linux-payload.ts` repacks our final Linux
 * payload with `--format=ustar` locally; the compat gate reported below
 * covers those final artifacts, not the upstream archive format.
 *
 * Measured on 2.0.6 (Linux x64, 4K@200% GNOME Wayland, CEF on XWayland):
 * `desktop:build:alpha` completes and the payload extractor-compat gate
 * passes for both final artifacts (tar.zst and Setup.tar.gz); the installed
 * canary build boots to the main window (~2.2s) and the app was accepted for
 * interactive use. The 2.0.7 bump was verified with `build:local`
 * (`NOLO_DESKTOP_SKIP_PATCH=1 NOLO_DESKTOP_SKIP_DMG=1 electrobun build
 * --env=canary`) on Linux x64: build and payload gate passed, while
 * install/boot and update E2E were not re-measured.
 *
 * The npm dependency AND the `electrobun.version` pin in `hutch.config.ts`
 * must move together: the npm package version decides which Hutch release
 * the bootstrap downloads, the pin decides which devkit Hutch projects.
 * Do not lower either below 2.0.8.
 */

/**
 * Repo-root runtime dirs that must never trigger a desktop rebuild.
 *
 * IMPORTANT: electrobun's watcher matches watchIgnore globs against paths
 * RELATIVE to the project root (packages/desktop) — see shouldIgnore() in
 * electrobun's cli, which does path.relative(projectRoot, fullPath) before
 * glob matching. Absolute repo-root globs (e.g. "/repo/data/**") therefore
 * NEVER match a project-relative candidate like "../../data/x.json" and are
 * silently dead config. Repo-root dirs must be ignored via "../../<dir>/**"
 * patterns; package-local trees (packages/<pkg>/data) stay watched because
 * their candidates ("../../packages/<pkg>/data/...") don't match these.
 */
export const resolveRepoRootRuntimeWatchIgnores = (
  _repoRoot = resolve(import.meta.dir, "../..")
) =>
  ["data", "logs", "temp", "tmp", "nolo"].map((dir) => `../../${dir}/**`);

/** Trees handled by the web watcher or unrelated to the Desktop Bun process. */
export const resolveDesktopDevWatchIgnores = (
  _repoRoot = resolve(import.meta.dir, "../..")
) =>
  [
    "../../docs/**",
    "../../public/**",
    "../../packages/render/**",
    "../../packages/rn/**",
    "../../packages/ai-web/**",
  ];

// macOS 签名计划的唯一判定源在 ./scripts/macSigningPlan（postWrap 与 DMG
// 打包链共用同一份），这里只消费它的结论，避免两处判定漂移。
//
// electrobun 的 build.mac.codesign 是 boolean，只能表达「用 Developer ID 签」
// 或「完全不签」，无法表达 ad-hoc 签名。所以：
// - 有 Developer ID → electrobun 原生正式签名（+ 有公证凭据才公证），行为与
//   改造前完全一致。
// - 无 Developer ID → electrobun 不签，由 postWrap / DMG 阶段补 ad-hoc 签名
//   （codesign --force --deep --sign -）。这是过渡方案：让 macOS 用户能安装
//   （首次需右键「打开」放行），不消除 Gatekeeper 警告。Apple 官方明确未签名/
//   自签名分发不能当作正式分发渠道；owner 拿到证书后本判定自动切回正式签名。
const macSigningPlan = resolveMacSigningPlan();

export const resolveGeneratePatch = (
  platform = process.platform,
  env: {
    NOLO_DESKTOP_FORCE_PATCH?: string;
    NOLO_DESKTOP_SKIP_PATCH?: string;
    [key: string]: string | undefined;
  } = process.env
) => {
  if (env.NOLO_DESKTOP_SKIP_PATCH === "1") return false;
  if (platform === "linux") return env.NOLO_DESKTOP_FORCE_PATCH === "1";
  return true;
};

const resolveDefaultReleaseBaseUrl = (): string => {
  const buildEnv = process.env.ELECTROBUN_BUILD_ENV?.trim().toLowerCase();
  if (buildEnv === "stable") {
    return "https://nolo.chat/public/downloads";
  }
  const isCanary =
    buildEnv === "canary" ||
    buildEnv === "alpha" ||
    DESKTOP_APP_VERSION.includes("-alpha") ||
    DESKTOP_APP_VERSION.includes("-canary");
  return isCanary
    ? "https://us.nolo.chat/public/downloads"
    : "https://nolo.chat/public/downloads";
};

export default {
  app: {
    name: "Nolo Desktop",
    identifier: "chat.nolo.desktop",
    version: DESKTOP_APP_VERSION,
  },
  release: {
    baseUrl:
      process.env.ELECTROBUN_RELEASE_BASE_URL ??
      resolveDefaultReleaseBaseUrl(),
    // Linux delta patches for the full CEF payload (~693MB) OOM on the one-core
    // self-hosted runner. Default off there; force with NOLO_DESKTOP_FORCE_PATCH=1.
    // Other platforms still honor NOLO_DESKTOP_SKIP_PATCH=1 to opt out.
    generatePatch: resolveGeneratePatch(),
  },
  build: {
    buildFolder: "build",
    artifactFolder: "artifacts",
    // electrobun 2 defaults build.mainProcess to "cottontail" (its own JSC
    // runtime, ~56MB binary). Leaving it unset during the v1→v2 migration
    // silently (a) swapped the packaged runtime from bun.exe (~98MB) to
    // cottontail.exe, shrinking the Windows installer from ~48.5MB to 37MB —
    // below the 47MB release size gate — and (b) routed the build through the
    // cottontail spec, where build.bun minify/external/sourcemap are dropped.
    // The Nolo desktop main process requires real Bun (bun:ffi dlopen, 
    // bun:sqlite), so pin the Bun main process explicitly.
    mainProcess: "bun",
    bun: {
      entrypoint: "src/bun/index.ts",
      minify: true,
      sourcemap: false, // v2 type: boolean | "inline" | "external" | "linked" ("none" was removed)
      // Desktop bundles never execute React Native upload code or server-side
      // browser automation during normal startup, so keep those optional
      // dependency trees out of Bun's desktop/server bundle graph.
      // NOTE: with mainProcess: "bun", hutch expands the whole build.bun spec
      // into Bun.build (`{ ...input, ... }`), so `external` / `minify` /
      // `sourcemap` / `define` are all honored and reach the bundler — these
      // entries really do keep playwright & friends out of the bundle
      // (verified in the packaged Resources/app/bun/index.js: no
      // playwright-core / chromium-bidi code in the main-process bundle).
      external: [
        "react-native",
        "react-native/*",
        "electron",
        "react-native-blob-util",
        "playwright",
        "playwright-core",
        "playwright-core/*",
        "chromium-bidi",
        "chromium-bidi/*",
        // classic-level loads a native .node prebuild via node-gyp-build.
        // If Bun inlines it, the generated bundle can bake in the build
        // machine's absolute node_modules path and fail after packaging.
        "classic-level",
      ],
    },
    copy: {
      ".generated/public": "public",
      // Nolo Browser 的壳页：宿主读入后用 data:text/html 承载（views:// 在 flat
      // files 打包下不可用，见 src/bun/browserShellPage.ts 的实测记录）。
      // 源/目标路径的唯一真值在 src/bun/browserShellPage.ts，改这里要同步那边。
      "src/views/browser/index.html": "browser-shell/index.html",
      // electrobun 2: copy keys/values may not escape the project root
      // (UnsafeOutputPath) and "../x" destinations are rejected outright.
      // Everything that used to come from repo-root node_modules / workspace
      // packages is staged by scripts/pre-build.ts into .generated/vendor/
      // and copied from there. Workspace packages land under integrations/
      // (→ Resources/app/integrations) and post-wrap relocates them to the
      // v1-parity location (Resources/integrations, sibling of app/).
      ".generated/vendor/node_modules/abstract-level": "node_modules/abstract-level",
      ".generated/vendor/node_modules/classic-level": "node_modules/classic-level",
      ".generated/vendor/node_modules/is-buffer": "node_modules/is-buffer",
      ".generated/vendor/node_modules/level-supports": "node_modules/level-supports",
      ".generated/vendor/node_modules/level-transcoder": "node_modules/level-transcoder",
      ".generated/vendor/node_modules/maybe-combine-errors": "node_modules/maybe-combine-errors",
      ".generated/vendor/node_modules/module-error": "node_modules/module-error",
      ".generated/vendor/node_modules/node-gyp-build": "node_modules/node-gyp-build",
      // 目录名用 integrations/connector（而非 integrations/desktop-chrome-connector）：
      // 打包前缀下的条目路径会进发布 tarball 的 header；短目录名给 USTAR 的
      // prefix+name 拆分留足余量（解包器 fullFileName() 读 prefix(155)+name(100)，
      // 最长 255 字符）。原名会让 native-host 清单路径达到 112 字符
      // （2026-09-16 实测触发 TarUnsupportedFileType）。运行时解析见
      // desktopChromeConnectorHandler 的多路径探测。
      ".generated/vendor/packages/desktop-chrome-connector": "integrations/connector",
      ".generated/vendor/packages/x-reader": "integrations/x-reader",
      ".generated/vendor/packages/xhs-reader": "integrations/xhs-reader",
      // Platform-staged ripgrep (ensure-bundled-ripgrep.ts → vendor/ripgrep/staged)
      "vendor/ripgrep/staged": "bin",
    },
    watch: [
      "../../packages",
      "../../scripts",
      "../../public",
      "../../App.tsx",
      "../../index.js",
      "src",
    ],
    // Electrobun watches parent dirs of relative watch entries (e.g. ../../App.tsx
    // → repo root). Built-in ignoreDirs are relative to packages/desktop only, so
    // ignore repo-root .git / node_modules / runtime dir churn that would otherwise
    // rebuild-storm. Runtime/dev-ignore globs are PROJECT-RELATIVE ("../../x/**")
    // because electrobun matches watchIgnore against path.relative(projectRoot,
    // fullPath) — absolute globs never match and are dead config.
    watchIgnore: [
      // pre-build 每次重建都重写 .generated/ 与 vendor/ripgrep/staged/，
      // electrobun 2 (Hutch) 每次构建也会写入 .hutch/locks/、.cottontail-tmp/、build/、artifacts/；
      // watch 含 "../../packages"（覆盖 packages/desktop 自身），未忽略会触发 rebuild 死循环。
      ".generated/**",
      ".hutch/**",
      ".cottontail-tmp/**",
      "build/**",
      "artifacts/**",
      "vendor/ripgrep/staged/**",
      "**/.git/**",
      "**/node_modules/**",
      "**/*.test.ts",
      "**/*.test.tsx",
      "**/*.tsbuildinfo",
      "**/*.log",
      ...resolveRepoRootRuntimeWatchIgnores(),
      ...resolveDesktopDevWatchIgnores(),
    ],
    mac: {
      bundleCEF: false,
      codesign: macSigningPlan.electrobunCodesign,
      createDmg:
        process.env.NOLO_DESKTOP_SKIP_DMG !== "1" &&
        process.env.NOLO_DESKTOP_BRANDED_DMG === "0",
      defaultRenderer: "native",
      notarize: macSigningPlan.electrobunNotarize,
      // v2 default resolves "icon.iconset" against the project root; the repo
      // keeps the iconset under assets/ (hutch warns when it is missing —
      // post-wrap still injects AppIcon.icns as a fallback, but declare the
      // real source so DMG/app icons come from the iconset directly).
      icons: "assets/icon.iconset",
    },
    linux: {
      bundleCEF: true,
      defaultRenderer: "cef",
      icon: "assets/icon.png",
      // 固化 GPU 加速：electrobun 默认给 Linux CEF 加 --disable-gpu-compositing /
      // disable-accelerated-video-*，在独显机器上把整个 UI 拖到软件光栅化
      // （实测 RX 7900 XT + Mesa 下滚动/动画明显掉帧）。chromiumFlags 的
      // false 值表示跳过对应默认开关（electrobun chromium_flags.h 契约）。
      // 安全边界不变：X11 下 GPU 合成照常走，no-sandbox 等其余默认不动。
      chromiumFlags: {
        "disable-gpu": false,
        "disable-gpu-compositing": false,
        "disable-accelerated-video-decode": false,
        "disable-accelerated-video-encode": false,
        "ignore-gpu-blocklist": true,
        "enable-gpu-rasterization": true,
      },
    },
    win: {
      // The public installer provisions WebView2 before first launch. Keeping
      // the native renderer avoids shipping a multi-GB CEF payload while still
      // preventing end users from manually fixing runtime prerequisites.
      bundleCEF: false,
      defaultRenderer: "native",
      icon: "assets/icon.ico",
    },
  },
  runtime: {
    // Electrobun 2.0.8: route WebView RPC over native IPC instead of opening an
    // extra localhost WebSocket listener, shrinking local attack surface and
    // startup overhead while keeping typed RPC intact on both WebKit and CEF.
    rpcTransport: "native",
  },
  scripts: {
    preBuild: "./scripts/pre-build.ts",
    postWrap: "./scripts/post-wrap.ts",
    postPackage: "./scripts/post-package.ts",
  },
} satisfies ElectrobunConfig;
