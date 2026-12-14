import { existsSync, mkdirSync, readFileSync, writeFileSync, cpSync, openSync, readSync, closeSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildPublishArtifactCompiled,
  buildPublishArtifactBunJs,
} from "../../packages/cli/buildPublish";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(SCRIPT_DIR, "../..");
const CLI_SOURCE_DIR = join(REPO_ROOT, "packages/cli");

export type CliNativeBundleFormat = "compiled" | "bun-js";

export type CliNativePlatform = {
  os: string;
  cpu: string;
  binaryName: string;
  bundleFormat?: CliNativeBundleFormat;
};

export const SUPPORTED_NATIVE_PLATFORMS: CliNativePlatform[] = [
  { os: "darwin", cpu: "arm64", binaryName: "nolo", bundleFormat: "compiled" },
  { os: "linux", cpu: "x64", binaryName: "nolo", bundleFormat: "compiled" },
  { os: "win32", cpu: "x64", binaryName: "index.js", bundleFormat: "bun-js" },
];

export function resolveCurrentNativePlatform(): CliNativePlatform | null {
  const platform = process.platform;
  const arch = process.arch;
  return (
    SUPPORTED_NATIVE_PLATFORMS.find((p) => p.os === platform && p.cpu === arch) ||
    null
  );
}

export function buildNativePackageName(platform: CliNativePlatform): string {
  return `nolo-cli-${platform.os}-${platform.cpu}`;
}

/**
 * 校验编译产物 magic bytes，确保平台标签与实际二进制一致。
 * darwin-arm64: Mach-O 64-bit little-endian (`cf fa ed fe`) 或 fat binary (`ca fe ba be`)
 * linux-x64:    ELF (`7f 45 4c 46`), e_machine offset 18 低字节 `0x3e` = EM_X86_64
 * win32-x64:    PE (`4d 5a` MZ header + `50 45 00 00` PE\0\0 at e_lfanew), Machine `0x8664` = AMD64
 */
export function assertBinaryMagicBytes(
  binaryPath: string,
  platform: CliNativePlatform,
): void {
  // 只读文件头（二进制可达 ~120MB，全量 readFileSync 浪费内存）
  const fd = openSync(binaryPath, "r");
  let header: Buffer;
  try {
    header = Buffer.alloc(64);
    const bytesRead = readSync(fd, header, 0, 64, 0);
    header = header.subarray(0, bytesRead);
    if (platform.os === "win32") {
      if (header.length < 64) {
        throw new Error(
          `win32 binary too small (${header.length} bytes) for PE header validation: ${binaryPath}`,
        );
      }
      if (header[0] !== 0x4d || header[1] !== 0x5a) {
        const magic = `${header[0].toString(16).padStart(2, "0")} ${header[1].toString(16).padStart(2, "0")}`;
        throw new Error(
          `win32 binary magic-byte mismatch: expected MZ (4d 5a), got ${magic} at ${binaryPath}`,
        );
      }
      const peOffset = header.readUInt32LE(0x3c);
      const peHeader = Buffer.alloc(6);
      const peRead = readSync(fd, peHeader, 0, 6, peOffset);
      if (
        peRead < 6 ||
        peHeader[0] !== 0x50 ||
        peHeader[1] !== 0x45 ||
        peHeader[2] !== 0x00 ||
        peHeader[3] !== 0x00
      ) {
        throw new Error(
          `win32 binary missing PE signature at offset 0x${peOffset.toString(16)} in ${binaryPath}`,
        );
      }
      const machine = peHeader.readUInt16LE(4);
      if (machine !== 0x8664) {
        throw new Error(
          `win32 binary is PE but not x86-64 (machine=0x${machine.toString(16)}) at ${binaryPath}`,
        );
      }
      return;
    }
  } finally {
    closeSync(fd);
  }
  if (header.length < 20) {
    throw new Error(
      `Binary too small (${header.length} bytes) for magic-byte validation: ${binaryPath}`,
    );
  }

  const hex = (offset: number) => header[offset].toString(16).padStart(2, "0");

  if (platform.os === "darwin") {
    const magic = `${hex(0)} ${hex(1)} ${hex(2)} ${hex(3)}`;
    const isMachO64LE = magic === "cf fa ed fe";
    const isFat = magic === "ca fe ba be";
    if (!isMachO64LE && !isFat) {
      throw new Error(
        `darwin binary magic-byte mismatch: expected Mach-O (cf fa ed fe) or fat (ca fe ba be), got ${magic} at ${binaryPath}`,
      );
    }
    // fat binary header cputype at offset 4; Mach-O 64-bit cputype at offset 4
    if (isMachO64LE) {
      // cputype is a 4-byte LE int at offset 4; 0x0100000c = CPU_TYPE_ARM64
      const cputype = header.readUInt32LE(4);
      if (cputype !== 0x0100000c) {
        throw new Error(
          `darwin binary is Mach-O but not arm64 (cputype=0x${cputype.toString(16)}) at ${binaryPath}`,
        );
      }
    }
    // fat binary arch detection is more complex; skip cputype check for fat
  } else if (platform.os === "linux") {
    const magic = `${hex(0)} ${hex(1)} ${hex(2)} ${hex(3)}`;
    if (magic !== "7f 45 4c 46") {
      throw new Error(
        `linux binary magic-byte mismatch: expected ELF (7f 45 4c 46), got ${magic} at ${binaryPath}`,
      );
    }
    // offset 18 = e_machine (2 bytes, LE); 0x3e = EM_X86_64
    const eMachine = header.readUInt16LE(18);
    if (eMachine !== 0x3e) {
      throw new Error(
        `linux binary is ELF but not x86-64 (e_machine=0x${eMachine.toString(16)}) at ${binaryPath}`,
      );
    }
  }
}

export async function prepareCliNativePackage(input: {
  repoRoot: string;
  outDir: string;
  platform?: CliNativePlatform;
  version?: string;
}): Promise<{ packageDir: string; binaryPath: string }> {
  const { repoRoot, outDir, platform, version } = input;
  const resolvedPlatform = platform ?? resolveCurrentNativePlatform();
  if (!resolvedPlatform) {
    throw new Error(
      `Unsupported native platform: ${process.platform}-${process.arch}. ` +
        `Supported: ${SUPPORTED_NATIVE_PLATFORMS.map((p) => `${p.os}-${p.cpu}`).join(", ")}`,
    );
  }

  const sourceDir = join(repoRoot, "packages/cli");
  const packageName = buildNativePackageName(resolvedPlatform);
  const packageDir = join(outDir, packageName);
  mkdirSync(packageDir, { recursive: true });

  const bundleFormat: CliNativeBundleFormat =
    resolvedPlatform.bundleFormat ?? (resolvedPlatform.os === "win32" ? "bun-js" : "compiled");

  const sourceManifest = JSON.parse(
    readFileSync(join(sourceDir, "package.json"), "utf8"),
  );

  if (bundleFormat === "bun-js") {
    await buildPublishArtifactBunJs(sourceDir, packageDir);
    const entryPath = join(packageDir, "index.js");
    if (!existsSync(entryPath)) {
      throw new Error(`Bundled JS entrypoint not found at ${entryPath}`);
    }
    const nativeManifest = {
      name: packageName,
      version: version ?? sourceManifest.version,
      description: `Pre-bundled ${resolvedPlatform.os}-${resolvedPlatform.cpu} Bun JS package for nolo-cli`,
      type: "module",
      main: "index.js",
      noloBundleFormat: "bun-js",
      bunVersion: typeof Bun !== "undefined" ? Bun.version : "1.4.4",
      os: [resolvedPlatform.os],
      cpu: [resolvedPlatform.cpu],
      files: ["index.js", "package.json"],
      publishConfig: { access: "public" },
      license: sourceManifest.license,
    };
    writeFileSync(
      join(packageDir, "package.json"),
      JSON.stringify(nativeManifest, null, 2) + "\n",
    );
    return { packageDir, binaryPath: entryPath };
  }

  const distDir = join(outDir, ".build-dist");
  mkdirSync(distDir, { recursive: true });

  const needsCrossCompile =
    resolvedPlatform.os !== process.platform ||
    resolvedPlatform.cpu !== process.arch;
  const bunOs = resolvedPlatform.os === "win32" ? "windows" : resolvedPlatform.os;
  const target = needsCrossCompile
    ? `bun-${bunOs}-${resolvedPlatform.cpu}`
    : undefined;
  await buildPublishArtifactCompiled(sourceDir, distDir, target);

  const binarySource = join(distDir, resolvedPlatform.binaryName);
  const binaryDest = join(packageDir, resolvedPlatform.binaryName);
  if (!existsSync(binarySource)) {
    throw new Error(`Compiled binary not found at ${binarySource}`);
  }
  cpSync(binarySource, binaryDest, { force: true });

  // Bug B guard: verify the binary matches the requested platform before
  // it leaves the staging pipeline. Fail fast rather than ship a mislabeled
  // ELF inside a darwin tarball (or vice versa).
  assertBinaryMagicBytes(binaryDest, resolvedPlatform);

  // CLI local authority store now uses built-in bun:sqlite (no classic-level
  // native .node prebuilds or node_modules directory needed alongside binary).

  const nativeManifest = {
    name: packageName,
    version: version ?? sourceManifest.version,
    description: `Native ${resolvedPlatform.os}-${resolvedPlatform.cpu} binary for nolo-cli`,
    os: [resolvedPlatform.os],
    cpu: [resolvedPlatform.cpu],
    bin: { nolo: resolvedPlatform.binaryName },
    files: [resolvedPlatform.binaryName, "package.json"],
    publishConfig: { access: "public" },
    license: sourceManifest.license,
  };
  writeFileSync(
    join(packageDir, "package.json"),
    JSON.stringify(nativeManifest, null, 2) + "\n",
  );

  return { packageDir, binaryPath: binaryDest };
}

// CLI entry point
if (import.meta.main) {
  const args = process.argv.slice(2);
  const outDirIndex = args.indexOf("--out-dir");
  const outDir =
    outDirIndex >= 0 && outDirIndex + 1 < args.length
      ? args[outDirIndex + 1]
      : ".tmp/nolo-cli-native";

  const versionIndex = args.indexOf("--version");
  const version =
    versionIndex >= 0 && versionIndex + 1 < args.length
      ? args[versionIndex + 1]
      : undefined;

  const repoRoot = join(import.meta.dir, "../..");

  const { packageDir } = await prepareCliNativePackage({
    repoRoot,
    outDir,
    version,
  });
  console.log(`Staged native CLI package prepared at ${packageDir}`);
}