import { chmodSync, cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareCliNativePackage, type CliNativePlatform } from "./prepareCliNativePackage";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(SCRIPT_DIR, "../..");
const PUBLIC_DOWNLOADS_DIR = join(REPO_ROOT, "public/downloads");
const TMP_DIR = join(REPO_ROOT, ".tmp/cli-downloads-staging");

export async function stageCliDownloads(repoRoot: string): Promise<void> {
  const publicDownloadsDir = join(repoRoot, "public/downloads");
  mkdirSync(publicDownloadsDir, { recursive: true });

  if (existsSync(TMP_DIR)) {
    rmSync(TMP_DIR, { recursive: true, force: true });
  }
  mkdirSync(TMP_DIR, { recursive: true });

  const stagePlatform = async (
    platform: CliNativePlatform,
    tarballName: string,
    binaryOutputName: string,
  ) => {
    const platformOutDir = join(TMP_DIR, `${platform.os}-${platform.cpu}`);
    mkdirSync(platformOutDir, { recursive: true });
    const { packageDir } = await prepareCliNativePackage({
      repoRoot,
      outDir: platformOutDir,
      platform,
    });

    const tarballPath = join(publicDownloadsDir, tarballName);
    const tarProc = Bun.spawn(
      ["tar", "-czf", tarballPath, "-C", packageDir, "."],
      { cwd: repoRoot, stdout: "pipe", stderr: "pipe" },
    );
    const [tarStderr, tarExitCode] = await Promise.all([
      new Response(tarProc.stderr).text(),
      tarProc.exited,
    ]);
    if (tarExitCode !== 0) {
      throw new Error(
        `tar failed for ${platform.os}-${platform.cpu} (status ${tarExitCode}): ${tarStderr.trim() || "unknown error"}`,
      );
    }

    let destBinaryPath: string | null = null;
    if (binaryOutputName) {
      destBinaryPath = join(publicDownloadsDir, binaryOutputName);
      cpSync(join(packageDir, platform.binaryName), destBinaryPath, { force: true });
      if (platform.os !== "win32") {
        chmodSync(destBinaryPath, 0o755);
      }
    }
    return { tarballPath, destBinaryPath };
  };

  const [darwinResult, linuxResult, win32Result] = await Promise.all([
    stagePlatform(
      { os: "darwin", cpu: "arm64", binaryName: "nolo", bundleFormat: "compiled" },
      "nolo-darwin-arm64.tar.gz",
      "nolo-darwin-arm64",
    ),
    stagePlatform(
      { os: "linux", cpu: "x64", binaryName: "nolo", bundleFormat: "compiled" },
      "nolo-linux-x64.tar.gz",
      "nolo-linux-x64",
    ),
    stagePlatform(
      { os: "win32", cpu: "x64", binaryName: "index.js", bundleFormat: "bun-js" },
      "nolo-win32-x64.tar.gz",
      "",
    ),
  ]);

  console.log(`Staged Linux CLI tarball at ${linuxResult.tarballPath}`);
  if (linuxResult.destBinaryPath) {
    console.log(`Staged Linux CLI binary at ${linuxResult.destBinaryPath}`);
  }
  console.log(`Staged Windows CLI tarball at ${win32Result.tarballPath}`);
  if (win32Result.destBinaryPath) {
    console.log(`Staged Windows CLI binary at ${win32Result.destBinaryPath}`);
  }

  const installScriptSource = join(repoRoot, "public/downloads/install-nolo.sh");
  if (existsSync(installScriptSource)) {
    chmodSync(installScriptSource, 0o755);
  }

  console.log(`Staged CLI tarball at ${darwinResult.tarballPath}`);
  console.log(`Staged CLI binary at ${darwinResult.destBinaryPath}`);
}

// CLI entry point
if (import.meta.main) {
  await stageCliDownloads(REPO_ROOT);
}
