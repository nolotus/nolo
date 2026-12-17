import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  buildPublishArtifactAssembly,
  inlineWorkspaceDependencies,
} from "./buildPublishArtifactAssembly";
import {
  collectTypeScriptSourceFiles,
  collectWorkspaceDependencies,
  extractBareSubpathSpecifiers,
  extractExternalImports,
  rewriteCrossPackageImports,
} from "./buildPublishImportAnalysis";
import { buildPublishManifest } from "./publishPackage";

const BUILD_PUBLISH_DIR = dirname(fileURLToPath(import.meta.url));
const REAL_REPO_ROOT = join(BUILD_PUBLISH_DIR, "..", "..");

/**
 * Build a publish-safe CLI artifact in the dist directory.
 *
 * This function:
 * 1. Creates a dist directory
 * 2. Copies source files specified in package.json "files" array
 * 3. Generates a publish-safe package.json (no workspace deps)
 * 4. Inlines workspace dependencies from monorepo packages
 *
 * The output can be published to npm and installed outside the monorepo.
 *
 * @param sourceDir - The CLI package source directory (packages/cli)
 * @param distDir - The output directory (packages/cli/dist)
 */
/**
 * Phase 1 denylist: React Native packages must never enter nolo-cli npm
 * dependencies. React/Redux/Web UI packages are still present in the CLI
 * bundle today and are scheduled for phase 2 detachment; do not add them
 * here until the CLI reachable graph no longer imports them.
 */
export const CLI_PUBLISH_DEPENDENCY_DENYLIST = [
  /^react-native$/,
  /^react-native-.+/,
  /^@react-native-community\//,
  /^@react-native\//,
  /^react$/,
  /^react-dom$/,
  /^slate$/,
  /^level$/,
  /^classic-level$/,
];

export const CLI_PUBLISH_DEPENDENCY_ALLOWLIST = [
  "@modelcontextprotocol/client",
  "clipboardy",
  "detect-libc",
  "diff",
  "ulid",
  "tweetnacl",
  "selfsigned",
  "js-yaml",
  "pino",
  "zod",
  "sharp",
];

export function isDeniedCliDependency(depName: string): boolean {
  return CLI_PUBLISH_DEPENDENCY_DENYLIST.some((pattern) => pattern.test(depName));
}

export function isAllowedCliDependency(depName: string): boolean {
  return CLI_PUBLISH_DEPENDENCY_ALLOWLIST.includes(depName);
}

export function filterDeniedCliDependencies(
  deps: Record<string, string>
): Record<string, string> {
  const filtered: Record<string, string> = {};
  for (const [name, version] of Object.entries(deps)) {
    if (!isDeniedCliDependency(name)) {
      filtered[name] = version;
    }
  }
  return filtered;
}

export async function buildPublishArtifact(
  sourceDir: string,
  distDir: string
): Promise<void> {
  const pkgPath = join(sourceDir, "package.json");
  if (!existsSync(pkgPath)) {
    throw new Error(`package.json not found at ${pkgPath}`);
  }

  const sourceManifest = JSON.parse(readFileSync(pkgPath, "utf8"));
  const filesToCopy = sourceManifest.files || [];
  const warn = (message: string, error?: unknown): void => {
    if (error === undefined) {
      console.warn(message);
      return;
    }
    console.warn(message, error);
  };

  const {
    resolvedFilesToCopy,
    inlinedDeps,
    inlinedFiles = [],
    externalDeps,
  } = await buildPublishArtifactAssembly({
    sourceDir,
    distDir,
    filesToCopy,
    extractExternalImports,
    rewriteCrossPackageImports,
    collectWorkspaceDependencies: (entrySourceDir, resolvedFiles) =>
      collectWorkspaceDependencies(entrySourceDir, sourceManifest, resolvedFiles),
    inlineWorkspaceDependencies,
    warn,
  });

  const publishManifest = buildPublishManifest(sourceManifest);
  const repoRoot = join(sourceDir, "..", "..");
  const rootManifest = existsSync(join(repoRoot, "package.json"))
    ? JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"))
    : {};
  const cliExternalDeps = discoverExternalImportsFromCliSourceFiles(
    sourceDir,
    resolvedFilesToCopy,
    rootManifest
  );

  if (inlinedFiles.length > 0) {
    publishManifest.files = Array.from(new Set([...resolvedFilesToCopy, ...inlinedFiles]));
  } else if (inlinedDeps.length > 0) {
    publishManifest.files = Array.from(new Set(resolvedFilesToCopy));
    for (const dep of inlinedDeps) {
      publishManifest.files.push(`${dep}/**/*.ts`);
    }
  } else {
    publishManifest.files = Array.from(new Set(resolvedFilesToCopy));
  }

  if (publishManifest.dependencies) {
    for (const key of Object.keys(publishManifest.dependencies)) {
      if (isDeniedCliDependency(key) || !isAllowedCliDependency(key)) {
        delete publishManifest.dependencies[key];
      }
    }
  }

  if (Object.keys(externalDeps).length > 0) {
    publishManifest.dependencies = publishManifest.dependencies || {};
    for (const [name, version] of Object.entries(externalDeps)) {
      if (!isDeniedCliDependency(name) && !publishManifest.dependencies[name]) {
        publishManifest.dependencies[name] = version;
      }
    }
  }

  if (Object.keys(cliExternalDeps).length > 0) {
    publishManifest.dependencies = publishManifest.dependencies || {};
    for (const [name, version] of Object.entries(cliExternalDeps)) {
      if (!isDeniedCliDependency(name) && isAllowedCliDependency(name) && !publishManifest.dependencies[name]) {
        publishManifest.dependencies[name] = version;
      }
    }
  }

  writeFileSync(
    join(distDir, "package.json"),
    JSON.stringify(publishManifest, null, 2) + "\n"
  );
}

/**
 * Build the publishable CLI artifact as a single Node-runnable bundle.
 *
 * Runs the source assembly (for dependency discovery and a fallback raw-TS
 * tree), then esbuild-bundles `index.ts` into `index.js` with a
 * `#!/usr/bin/env node` shebang and rewrites the publish manifest so the
 * shipped package only carries the bundled entry plus README.
 */
export async function buildPublishArtifactBundled(
  sourceDir: string,
  distDir: string
): Promise<void> {
  await buildPublishArtifact(sourceDir, distDir);

  const distPkgPath = join(distDir, "package.json");
  const distPkg = JSON.parse(readFileSync(distPkgPath, "utf8"));

  // Phase 2: 只保留含 native prebuild 的包为 external（npm 安装时需要平台 prebuild）。
  // 纯 JS 包全部 inline 进 bundle，配合 code splitting 进独立 chunk，
  // 主入口 --help 不再加载 @reduxjs/toolkit / i18next 等 web/RN 依赖。
  //
  // ulid 必须保持 external：其 UMD 入口在初始化时调用 require("crypto") 获取安全
  // 随机数。一旦被 esbuild inline 进纯 ESM chunk，require 在 ESM 顶层不可用，
  // detectPrng 的 try/catch 吞掉该异常后抛出
  // "secure crypto unusable, insecure Math.random not allowed"，导致 Node（含
  // Windows Node 26）加载 ulid chunk 即崩。保持 external 后 Node 通过包解析加载
  // ulid 的 CJS/UMD，require("crypto") 在其 CJS 上下文中可用，安全随机数正常工作。
  await bundleCliEntry({ sourceDir, distDir });

  // 发布依赖只留 bundle 产物实际引用的 external 包；其余纯 JS 已 inline。
  // 不能只依据源码可达图保留依赖，因为 tree shaking 可能移除整个 external import。
  const emittedExternalDeps = new Set<string>();
  const emittedArtifacts: Array<{ path: string; content: string }> = [];
  for (const entry of readdirSync(distDir)) {
    if (!entry.endsWith(".js")) continue;
    const content = readFileSync(join(distDir, entry), "utf8");
    emittedArtifacts.push({ path: entry, content });
    for (const dependency of extractExternalImports(content)) {
      emittedExternalDeps.add(dependency);
    }
    // Scan createRequire calls emitted in split chunks so any real runtime
    // external require is accounted for in emittedExternalDeps.
    const requirePattern = /\b(?:require|_require|require\d+)\(\s*["']([^"']+)["']\s*\)/g;
    let requireMatch: RegExpExecArray | null;
    while ((requireMatch = requirePattern.exec(content)) !== null) {
      const [dependency] = extractExternalImports(`import ${JSON.stringify(requireMatch[1])}`);
      if (dependency) emittedExternalDeps.add(dependency);
    }
  }
  // external 包的裸子路径不会被 Node 自动补扩展名：产物必须能被纯 Node 加载，
  // 否则 Windows（没有 native 二进制、只能走 JS bundle）启动即崩。
  assertNodeResolvableBareImports(sourceDir, emittedArtifacts);

  // Guard against static top-level imports of unshipped optional/legacy packages
  // (e.g. `level` / `classic-level`): dynamic `import("level")` in legacy
  // recovery paths stays lazy and unreachable for SQLite CLI, whereas a static
  // `from "level"` would fail eagerly under Node with ERR_MODULE_NOT_FOUND.
  const staticUnshippedImportPattern = /(?:import|export)\s+[^;]*?\bfrom\s*["'](level|classic-level)(?:\/[^"']*)?["']/;
  for (const artifact of emittedArtifacts) {
    const match = staticUnshippedImportPattern.exec(artifact.content);
    if (match) {
      throw new Error(
        `Bundled CLI artifact ${artifact.path} contains a static import of unshipped dependency "${match[1]}". ` +
          `CLI storage uses built-in SQLite; keep legacy LevelDB references lazy/dynamic.`
      );
    }
  }

  const publishVersionMap = buildPublishVersionMap(sourceDir);
  const keptDeps: Record<string, string> = {};
  for (const name of ["ulid", "tweetnacl", "selfsigned", "pino", "clipboardy", "detect-libc", "sharp", "@modelcontextprotocol/client"]) {
    if (!emittedExternalDeps.has(name)) continue;
    const declaredVersion = distPkg.dependencies?.[name] ?? publishVersionMap[name];
    if (declaredVersion) {
      keptDeps[name] = declaredVersion;
      continue;
    }
    // detect-libc 是 sharp/lightningcss 的传递依赖（我们 manifest 里根本没有声明），
    // 只能按「已安装版本」pin，避免 tarball 依赖没测过的区间。
    // 读不到就必须失败：external 只是「不打进 bundle」，manifest 没版本的话安装侧
    // 直接 ERR_MODULE_NOT_FOUND —— 静默跳过等于把故障推给用户。
    const installedVersion = resolveInstalledPackageVersion(name);
    if (!installedVersion) {
      throw new Error(
        `Cannot pin external publish dependency "${name}": it is emitted by the bundle and ` +
          `externalized, but is neither declared in the publish manifest/version map nor installed ` +
          `at node_modules/${name}. Install it (or declare it) so the tarball can carry a version, ` +
          `otherwise installs fail with ERR_MODULE_NOT_FOUND.`
      );
    }
    keptDeps[name] = installedVersion;
  }
  distPkg.dependencies = keptDeps;

  // external 只负责「不打进 bundle」，运行时仍要靠安装者解析到它。产物里实际发出的
  // external import 必须在发布 manifest 里有版本，否则用户侧 ERR_MODULE_NOT_FOUND。
  // Optional/legacy externals (`level`, `classic-level`, `react-native`) are
  // intentionally unshipped because CLI uses built-in SQLite and pure-TS
  // LevelDB-to-SQLite migration.
  for (const name of PUBLISH_EXTERNAL) {
    if (
      name.includes("*") ||
      name.startsWith("bun:") ||
      name.startsWith("node:") ||
      OPTIONAL_UNSHIPPED_PUBLISH_EXTERNAL.has(name)
    ) {
      continue;
    }
    if (emittedExternalDeps.has(name) && !keptDeps[name]) {
      throw new Error(
        `Published manifest is missing an external dependency: "${name}" is imported by the ` +
          `bundle but has no version in package.json dependencies.`
      );
    }
  }
  distPkg.files = ["*.js", "README.md"];
  distPkg.bin = { nolo: "index.js" };
  distPkg.module = "index.js";
  delete distPkg.devDependencies;
  delete distPkg.peerDependencies;
  delete distPkg.bundledDependencies;

  writeFileSync(distPkgPath, JSON.stringify(distPkg, null, 2) + "\n");
}

/**
 * Resolve a package directory the way Node would from `fromDir`: check
 * `fromDir/node_modules/<name>` first, then walk up ancestor directories
 * (appending `node_modules`, or using the directory directly when it is
 * already a node_modules), stopping after `stopDir`. Returns the package
 * directory (the one containing package.json) or undefined.
 */
function resolveInstalledPackageDir(
  fromDir: string,
  name: string,
  stopDir: string
): string | undefined {
  const searchDirs: string[] = [join(fromDir, "node_modules")];
  // Walk ancestors of fromDir but never above stopDir — deps must come from
  // this repo's install, not from some enclosing checkout's node_modules.
  let dir = dirname(fromDir);
  while (dir === stopDir || dir.startsWith(stopDir + sep)) {
    searchDirs.push(basename(dir) === "node_modules" ? dir : join(dir, "node_modules"));
    if (dir === stopDir) break;
    dir = dirname(dir);
  }
  for (const modulesDir of searchDirs) {
    const candidate = join(modulesDir, name);
    if (existsSync(join(candidate, "package.json"))) {
      return candidate;
    }
  }
  return undefined;
}

/**
 * Resolve a package's installed version regardless of node_modules layout.
 *
 * `node_modules/<name>` is the common case, but hoisting/workspace/worktree
 * layouts can put a package one or more levels up (e.g. the aliased dep is only
 * installed in the enclosing repo root). Fall back to Bun's resolver so a
 * transitive-only dependency still gets pinned instead of silently skipped.
 */
function resolveInstalledPackageVersion(name: string): string | undefined {
  const direct = readInstalledPackageVersion(join(REAL_REPO_ROOT, "node_modules", name));
  if (direct) return direct;
  try {
    const pkgJsonPath = Bun.resolveSync(`${name}/package.json`, REAL_REPO_ROOT);
    const version = JSON.parse(readFileSync(pkgJsonPath, "utf8")).version;
    return typeof version === "string" ? version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Read the installed version of a package from a node_modules directory.
 * Returns undefined when the package is not present there.
 */
function readInstalledPackageVersion(packageDir: string): string | undefined {
  const pkgPath = join(packageDir, "package.json");
  if (!existsSync(pkgPath)) return undefined;
  try {
    const version = JSON.parse(readFileSync(pkgPath, "utf8")).version;
    return typeof version === "string" ? version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Build the publishable CLI artifact as a standalone compiled binary.
 *
 * This produces a Bun `--compile` executable named `nolo` (or `nolo.exe` on
 * Windows) inside `distDir`.
 *
 * Native-only dynamic imports (React Native, Playwright, Electron) are left
 * external because they are unreachable in CLI mode and cannot be parsed by
 * the Bun bundler.
 */
export async function buildPublishArtifactCompiled(
  sourceDir: string,
  distDir: string,
  target?: string,
): Promise<void> {
  mkdirSync(distDir, { recursive: true });

  const sourceEntryPath = join(sourceDir, "index.ts");
  const isWindowsTarget = target
    ? target.includes("windows")
    : process.platform === "win32";
  const binaryPath = join(distDir, isWindowsTarget ? "nolo.exe" : "nolo");
  if (!existsSync(sourceEntryPath)) {
    throw new Error(`CLI source entry not found: ${sourceEntryPath}`);
  }

  const external = [
    "level",
    "classic-level",
    "node:sqlite",
    "react-native",
    "react-native/*",
    "react-native-blob-util",
    "playwright",
    "playwright-core",
    "electron",
    "chromium-bidi",
    "chromium-bidi/*",
  ];

  const compileRunnerPath = join(BUILD_PUBLISH_DIR, "compileRunner.ts");
  const tsconfigPath = join(REAL_REPO_ROOT, "tsconfig.json");

  // Bun.build compile: use CompileBuildOptions object form so outfile
  // is honored (boolean true ignores top-level outfile and writes to ./cli).
  // target format requires "bun-" prefix (e.g. "bun-linux-x64").
  const compileEnv = {
    ...process.env,
    NOLO_COMPILE_ENTRY: sourceEntryPath,
    NOLO_COMPILE_OUTFILE: binaryPath,
    NOLO_COMPILE_TARGET: target ?? "",
    NOLO_COMPILE_EXTERNAL: JSON.stringify(external),
    NOLO_COMPILE_TSCONFIG: tsconfigPath,
  };

  const result = spawnSync("bun", [compileRunnerPath], {
    cwd: REAL_REPO_ROOT,
    encoding: "utf8",
    env: compileEnv,
  });

  if (result.status !== 0) {
    throw new Error(
      `bun compile failed (status ${result.status}): ${result.stderr || result.stdout || "unknown error"}`,
    );
  }

  if (!isWindowsTarget) {
    chmodSync(binaryPath, 0o755);
  }
}

/**
 * Build a single-file minified Bun JS bundle (`index.js`).
 *
 * Used for Windows standalone distribution alongside a pinned, officially signed
 * `bun.exe` in `~/.nolo/runtime/bun.exe`. Single-file output (splitting: false)
 * ensures Windows Defender scans only one JS file during installer `-v` warmup
 * instead of 350+ chunk files on first TUI launch (first TUI: 480ms vs 8.1s),
 * while shrinking update tarballs from ~55MB to ~2.4MB.
 */
export async function buildPublishArtifactBunJs(
  sourceDir: string,
  distDir: string,
): Promise<void> {
  mkdirSync(distDir, { recursive: true });

  const sourceEntryPath = join(sourceDir, "index.ts");
  if (!existsSync(sourceEntryPath)) {
    throw new Error(`CLI source entry not found: ${sourceEntryPath}`);
  }

  const external = [
    "level",
    "classic-level",
    "node:sqlite",
    "react-native",
    "react-native/*",
    "react-native-blob-util",
    "playwright",
    "playwright-core",
    "electron",
    "chromium-bidi",
    "chromium-bidi/*",
  ];

  const compileRunnerPath = join(BUILD_PUBLISH_DIR, "compileRunner.ts");
  const tsconfigPath = join(REAL_REPO_ROOT, "tsconfig.json");

  const result = spawnSync("bun", [compileRunnerPath], {
    cwd: REAL_REPO_ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      NOLO_COMPILE_MODE: "bun-js",
      NOLO_COMPILE_ENTRY: sourceEntryPath,
      NOLO_COMPILE_OUTDIR: distDir,
      NOLO_COMPILE_EXTERNAL: JSON.stringify(external),
      NOLO_COMPILE_TSCONFIG: tsconfigPath,
    },
  });

  if (result.status !== 0) {
    throw new Error(
      `bun-js build failed (status ${result.status}): ${result.stderr || result.stdout || "unknown error"}`,
    );
  }
}

const OPTIONAL_UNSHIPPED_PUBLISH_EXTERNAL = new Set([
  "level",
  "classic-level",
  "react-native",
]);

const PUBLISH_EXTERNAL = [
  "bun:sqlite",      // Bun 内置 SQLite，供 bunx 运行时动态加载
  "node:sqlite",     // Node >= 22.13 内置 SQLite，供 Node 运行时动态加载
  "level",           // 可选/遗留路径（仅共享库懒加载），CLI 使用内置 SQLite，不打进产物也不随包发布
  "classic-level",   // 同上，绝不打进产物也不随包发布
  "ulid",            // UMD 初始化需 require("crypto")，不能 inline 进 ESM chunk
  "tweetnacl",       // CJS 入口 require("crypto")，inline 进 ESM chunk 会触发 Dynamic require 崩溃
  "selfsigned",      // Its CommonJS entry loads crypto on first broker startup.
  "pino",            // pino（经 sonic-boom）在 CJS 里 require("node:os")，被 inline 进 ESM chunk 后 esbuild 的 __require shim 会抛 Dynamic require of "node:os" is not supported（Node 26 实测崩溃）
  "clipboardy",      // 虽然只被 TUI 粘贴流 await import，但它带着 CJS 依赖簇（fs/path/os/child_process…）一起 inline 后全是 __require("fs") 这类 shim 调用，一旦触发即同一类崩溃
  "detect-libc",     // sharp/lightningcss 的传递依赖，CJS 里 require("fs")/require("child_process")，同上
  "sharp",           // 原生可选依赖（@img/sharp-<platform>）不能 inline；Windows 靠安装侧解析 @img/sharp-win32-x64
  "@modelcontextprotocol/client",     // MCP stdio client 的 CJS 依赖簇（cross-spawn → which → isexe/windows.js）在 CJS 里 require("fs")/("path")/("child_process")，inline 进 ESM chunk 后全变成 __require("<builtin>") shim，Node 执行到即抛 Dynamic require 崩溃
  "@modelcontextprotocol/client/*",   // 子路径入口（/stdio）同样必须 external：只 external 顶层包会让 /stdio 入口重新 inline 同一簇
  "react-native",
  "react-native/*",
];

function cliPublishBundleConfig(sourceDir: string, distDir: string) {
  const absSourceDir = resolve(sourceDir);
  return {
    entrypoints: [join(absSourceDir, "index.ts")],
    outdir: resolve(distDir),
    splitting: true,
    target: "node" as const,
    format: "esm" as const,
    external: PUBLISH_EXTERNAL,
    sourcemap: "none" as const,
  };
}

/** Repository source inputs of the real npm JS bundle (including split chunks). */
export function cliPublishBundleInputs(repoRoot: string): string[] {
  const sourceDir = join(repoRoot, "packages/cli");
  const config = cliPublishBundleConfig(sourceDir, join(sourceDir, "dist"));
  const result = spawnSync(process.execPath, ["-e", `
    const { outdir: _outdir, ...rest } = JSON.parse(process.env.NOLO_CLI_BUILD_CONFIG);
    const built = await Bun.build({
      ...rest,
      metafile: true,
    });
    if (!built.success) {
      console.error((built.logs ?? []).map((l) => l?.message ?? String(l)).join("\\n"));
      process.exit(1);
    }
    console.log(JSON.stringify(Object.keys(built.metafile?.inputs ?? {})));
  `], {
    cwd: repoRoot,
    env: { ...process.env, NOLO_CLI_BUILD_CONFIG: JSON.stringify(config) },
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(`Unable to resolve CLI publish bundle inputs: ${result.error ?? result.stderr}`);
  }
  return (JSON.parse(result.stdout) as string[])
    .map((path) => relative(repoRoot, resolve(repoRoot, path)).replaceAll(sep, "/"))
    .filter((path) => !path.startsWith("../") && !path.split("/").includes("node_modules"));
}

async function bundleCliEntry(args: {
  sourceDir: string;
  distDir: string;
}): Promise<void> {
  const entryPath = join(args.sourceDir, "index.ts");
  if (!existsSync(entryPath)) {
    throw new Error(`CLI entry not found: ${entryPath}`);
  }

  const built = await Bun.build(cliPublishBundleConfig(args.sourceDir, args.distDir));

  if (!built.success) {
    const detail = (built.logs ?? []).map((l) => l?.message ?? String(l)).join("\n") || "no output";
    throw new Error(`Bun.build CLI bundle failed:\n${detail}`);
  }

  // code splitting 的 banner 会污染 chunk；手动给入口加 shebang
  const entryOut = join(args.distDir, "index.js");
  if (existsSync(entryOut)) {
    const content = readFileSync(entryOut, "utf8");
    if (!content.startsWith("#!")) {
      writeFileSync(entryOut, "#!/usr/bin/env node\n" + content);
    }
  }
}

/**
 * Node 的 ESM 解析器不会像 CJS/bun 那样给裸子路径补扩展名：目标包没有
 * "exports" 字段时，`import "pkg/sub"` 会按字面路径找文件，即使 `pkg/sub.js`
 * 存在也报 ERR_MODULE_NOT_FOUND（"Did you mean to import ...sub.js?"）。
 * esbuild 会把 external 包的裸子路径原样留在产物里，所以这类 import 只在纯
 * Node 运行时炸——本地与 CI 用 bun 跑永远绿。nolo-cli 0.157.0 即因此启动崩溃：
 * chunk 里留着 `import SHA256 from "crypto-js/sha256"`，而 crypto-js@4.2.0
 * 的 package.json 没有 exports map。
 */
const JS_FILE_EXTENSION = /\.(?:js|mjs|cjs|json|node)$/;

function splitBareSpecifier(specifier: string): {
  packageName: string;
  subpath: string;
} {
  const segments = specifier.split("/");
  const nameSegmentCount = specifier.startsWith("@") ? 2 : 1;
  return {
    packageName: segments.slice(0, nameSegmentCount).join("/"),
    subpath: segments.slice(nameSegmentCount).join("/"),
  };
}

/**
 * 目标包的 exports map 是否覆盖 `./<subpath>`（支持 `*` 通配）。
 * `exports` 是字符串/数组时只描述包根，不覆盖任何子路径。
 */
function exportsCoversSubpath(
  manifest: Record<string, any>,
  subpath: string
): boolean {
  const exported = manifest.exports;
  if (!exported || typeof exported !== "object" || Array.isArray(exported)) {
    return false;
  }
  const target = `./${subpath}`;
  return Object.keys(exported).some((key) => {
    if (key === target) return true;
    if (!key.includes("*")) return false;
    const [prefix, suffix] = key.split("*");
    return (
      target.length >= prefix.length + suffix.length &&
      target.startsWith(prefix) &&
      target.endsWith(suffix)
    );
  });
}

/**
 * 产物里的裸子路径 import 必须能被纯 Node 的 ESM 解析器加载。三种会崩的形态：
 * - 目标包没有 exports map，且 specifier 没写扩展名 → Node 按字面路径找文件
 *   （ERR_MODULE_NOT_FOUND，"Did you mean ...sub.js?"）。这就是 0.157.0 的崩溃；
 * - 目标包有 exports map，但没导出该子路径（**带扩展名也一样**）→
 *   ERR_PACKAGE_PATH_NOT_EXPORTED；
 * - 目标包在构建机上无法验证（没装）→ 同样按失败处理（fail-closed），
 *   否则「声明了 external 却没装」会静默带着裸子路径发给用户。
 */
export function assertNodeResolvableBareImports(
  sourceDir: string,
  artifacts: Array<{ path: string; content: string }>
): void {
  const problems: string[] = [];
  for (const artifact of artifacts) {
    for (const specifier of extractBareSubpathSpecifiers(artifact.content)) {
      const { packageName, subpath } = splitBareSpecifier(specifier);
      const manifest = readInstalledPackageManifest(packageName, sourceDir);
      if (!manifest) {
        problems.push(
          `${artifact.path}: "${specifier}" — cannot verify: "${packageName}" is not installed under node_modules`
        );
        continue;
      }
      if (manifest.exports) {
        if (!exportsCoversSubpath(manifest, subpath)) {
          problems.push(
            `${artifact.path}: "${specifier}" — not exported by "${packageName}"`
          );
        }
        continue;
      }
      if (!JS_FILE_EXTENSION.test(subpath)) {
        problems.push(
          `${artifact.path}: "${specifier}" — missing file extension`
        );
      }
    }
  }
  if (problems.length === 0) return;
  throw new Error(
    [
      "Bundled CLI artifact keeps bare subpath imports that Node's ESM resolver cannot load:",
      "  (missing file extension without an exports map / exports map without that subpath / unverifiable package)",
      ...problems.map((problem) => `  ${problem}`),
      'Fix: import the concrete file with its extension (e.g. "crypto-js/sha256.js"), or inline the dependency.',
    ].join("\n")
  );
}

function readInstalledPackageManifest(
  packageName: string,
  sourceDir: string
): Record<string, any> | undefined {
  const packageDir = resolveInstalledPackageDir(
    sourceDir,
    packageName,
    REAL_REPO_ROOT
  );
  if (!packageDir) return undefined;
  const manifestPath = join(packageDir, "package.json");
  try {
    return JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    throw new Error(
      `Cannot parse installed package manifest ${manifestPath}: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }
}

/**
 * Resolve a name → version map from the repo-root and CLI package manifests,
 * skipping workspace: ranges. Used to attach publish versions to external
 * packages that reach the bundle through inlined workspace dependencies.
 */
function buildPublishVersionMap(sourceDir: string): Record<string, string> {
  const versionMap: Record<string, string> = {};
  const repoRoot = join(sourceDir, "..", "..");
  const manifestPaths = [
    join(repoRoot, "package.json"),
    join(sourceDir, "package.json"),
  ];

  for (const manifestPath of manifestPaths) {
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
      const entries = manifest[field];
      if (entries && typeof entries === "object") {
        for (const [name, version] of Object.entries(entries)) {
          if (typeof version === "string" && !version.startsWith("workspace:") && !versionMap[name]) {
            versionMap[name] = version;
          }
        }
      }
    }
  }

  return versionMap;
}

function discoverExternalImportsFromCliSourceFiles(
  sourceDir: string,
  filesToCopy: string[],
  rootManifest: Record<string, any>
): Record<string, string> {
  const versionMap: Record<string, string> = {};
  const pkgPath = join(sourceDir, "package.json");
  const sourceManifest = existsSync(pkgPath) ? JSON.parse(readFileSync(pkgPath, "utf8")) : {};

  for (const manifest of [rootManifest, sourceManifest]) {
    for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
      const entries = manifest[field];
      if (entries && typeof entries === "object") {
        for (const [name, version] of Object.entries(entries)) {
          if (typeof version === "string" && !version.startsWith("workspace:") && !versionMap[name]) {
            versionMap[name] = version;
          }
        }
      }
    }
  }

  const discoveredNames = new Set<string>();
  for (const filePath of collectTypeScriptSourceFiles(sourceDir, filesToCopy)) {
    const content = readFileSync(filePath, "utf8");
    for (const importName of extractExternalImports(content)) {
      discoveredNames.add(importName);
    }
  }

  const finalDeps: Record<string, string> = {};
  for (const name of Array.from(discoveredNames).sort()) {
    if (!isDeniedCliDependency(name) && isAllowedCliDependency(name) && versionMap[name]) {
      finalDeps[name] = versionMap[name];
    }
  }

  return finalDeps;
}

export { rewriteCrossPackageImports } from "./buildPublishImportAnalysis";
