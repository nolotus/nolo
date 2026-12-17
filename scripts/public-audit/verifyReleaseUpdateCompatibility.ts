/** Static release/update compatibility gate. It never publishes or contacts npm/S3. */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getCliInstallChannel, buildNpmSelfUpdateCommand } from "../../packages/cli/updateCommands";
import { checkCliDownloadsSource } from "../release/validateCliVersionSource";

export type ReleaseCompatibilityInputs = {
  cliVersion: string;
  cliDownloads: string;
  cliUpdateCommands: string;
  versionBump: string;
};

function fail(message: string): never {
  throw new Error(`[release-compat] ${message}`);
}

// 已删除私有 desktop workflow 的 dispatch tripwire。用组合 regex 而非字面量，
// 避免把已删除的 workflow 名再次作为活跃引用写进源码（release projection P0 引用卫生）。
const REMOVED_DESKTOP_WORKFLOW_DISPATCH = /gh workflow run desktop-(alpha|release)\.yml/;

export function validateReleaseUpdateCompatibility(input: ReleaseCompatibilityInputs): void {
  if (!input.cliVersion) {
    fail("CLI package version is missing from packages/cli/package.json");
  }
  // 2026-10-19：cliDownloads 的版本改为构建期注入（__NOLO_CLI_VERSION__），
  // 文件里已没有可与 package.json 比对的字面量。原先这里比对两个数字，
  // 现在改为复用发布链的同一判据：注入链路必须完好、不得退回硬编码。
  const sourceCheck = checkCliDownloadsSource(input.cliDownloads);
  if (!sourceCheck.ok) fail(sourceCheck.reason);

  if (!input.cliDownloads.includes('export type CliReleaseChannel = "alpha" | "latest"')) {
    fail("CLI release channel type must retain alpha and latest");
  }
  if (!input.cliDownloads.includes("https://us.nolo.chat") || !input.cliDownloads.includes("https://nolo.chat")) {
    fail("CLI installers must retain alpha/stable server origins");
  }

  const alphaCommand = buildNpmSelfUpdateCommand(getCliInstallChannel("https://us.nolo.chat"));
  const stableCommand = buildNpmSelfUpdateCommand(getCliInstallChannel("https://nolo.chat"));
  if (alphaCommand.join(" ") !== "npm install -g nolo-cli@alpha --force --progress") {
    fail(`CLI alpha self-update command changed: ${alphaCommand.join(" ")}`);
  }
  if (stableCommand.join(" ") !== "npm install -g nolo-cli@latest --force --progress") {
    fail(`CLI stable self-update command changed: ${stableCommand.join(" ")}`);
  }
  if (!input.cliUpdateCommands.includes("getCliInstallChannel") || !input.cliUpdateCommands.includes("buildNpmSelfUpdateCommand")) {
    fail("CLI self-update routing functions are missing");
  }

  // Desktop/CLI 发布已迁移到公开镜像仓库 nolotus/nolo。
  // 本 verify 脚本在 bun-nolo（私有）与 nolo（公开）两侧都会运行，两侧 version-bump
  // 的职责不同，需按仓库类型自适应：
  //   - 私有(bun-nolo)：version-bump 跑 semantic-release 决定版本号（单源），
  //     不再 dispatch 已删除的发布 workflow（cli-npm-publish / desktop-alpha / desktop-release）。
  //   - 公开(nolo)：版本号从 bun-nolo 快照同步而来，version-bump 不跑 semantic-release，
  //     只 dispatch cli-publish / desktop-build 完成免费发布。
  const isPublicMirror = !input.versionBump.includes("publishComponents.mts");

  if (isPublicMirror) {
    // 公开镜像：版本号单源自 bun-nolo，不得跑 semantic-release。
    if (input.versionBump.includes("semantic-release")) {
      fail("public repo version-bump must not run semantic-release (version single-sourced from bun-nolo)");
    }
    if (input.versionBump.includes("NOLO_RELEASE_CONFIG")) {
      fail("public repo version-bump must not run component semantic-release passes");
    }
  } else {
    // 私有仓库：版本号由统一的自研组件引擎单源决定。
    if (!input.versionBump.includes("publishComponents.mts")) fail("unified workflow no longer runs the component release engine");
    // 版本号在 bun-nolo 单源，nolo 快照不跑 semantic-release；私有仓不得再 dispatch
    // 已删除的发布 workflow（已迁移到 nolo）。
    if (input.versionBump.includes("gh workflow run cli-npm-publish.yml")) {
      fail("private version-bump must no longer dispatch removed cli-npm-publish workflow");
    }
    if (REMOVED_DESKTOP_WORKFLOW_DISPATCH.test(input.versionBump)) {
      fail("private version-bump must no longer dispatch removed desktop workflows (desktop publishes from nolo mirror)");
    }
  }
}

export function readReleaseDispatchWorkflow(root: string): string {
  for (const rel of [".github/workflows/version-bump.yml", ".github/workflows/ci.yml"]) {
    const abs = resolve(root, rel);
    if (existsSync(abs)) return readFileSync(abs, "utf8");
  }
  fail("neither .github/workflows/version-bump.yml nor .github/workflows/ci.yml exists");
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "../..");
  const read = (path: string) => readFileSync(resolve(root, path), "utf8");
  const cliPackage = JSON.parse(read("packages/cli/package.json")) as { version?: string };
  const cliDownloads = read("packages/app/constants/cliDownloads.ts");
  validateReleaseUpdateCompatibility({
    cliVersion: cliPackage.version?.trim() ?? "",
    cliDownloads,
    cliUpdateCommands: read("packages/cli/updateCommands.ts"),
    versionBump: readReleaseDispatchWorkflow(root),
  });
  console.log(`[release-compat] ok: CLI ${cliPackage.version}, alpha/latest CLI channels`);
}
