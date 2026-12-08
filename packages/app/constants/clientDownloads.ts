import {
  resolveDesktopManifestChannelFromOrigin,
  type DesktopReleaseManifest,
} from "./desktopReleaseManifest";

/**
 * 无 manifest 时的兜底下载地址。
 *
 * 关键约束（改这里前先读）：这些地址**必须指向内容正确的位置**，因为 manifest
 * 读取失败时用户会直接下到这里的包。历史上它们指向主站 `/public/downloads/*`，
 * 而主站磁盘副本没有任何写入者维护（发布器只写 R2），实测已腐烂成 2026-10-31 的
 * 53MB 旧包（R2 同名文件是 43MB 的 0.236.0），用户会静默拿到旧版本且无从察觉。
 *
 * 但**不能一律直连海外 R2（`downloads.nolo.chat`）**：国内直连实测约 1~11 KB/s，
 * 因此统一走零出口费高带宽反代 `https://dl.nolo.chat`（实测 ~3.85 MB/s），
 * 涵盖所有安装包与 deb/rpm/apk 兜底地址。
 */
const STABLE_CLIENT_DOWNLOAD_URLS = {
  android: "https://dl.nolo.chat/nolo-latest.apk",
  windows: "https://dl.nolo.chat/stable-win-x64-NoloDesktop-Setup.exe",
  linux: "https://dl.nolo.chat/stable-linux-x64-NoloDesktop.tar.zst",
  // installer 在 R2 上没有对象（实测 404），保留主站 302 兜底。
  linuxInstaller: "/public/downloads/nolo-desktop-linux-installer.tar.gz",
  linuxDeb: "https://dl.nolo.chat/nolo-desktop_amd64.deb",
  linuxRpm: "https://dl.nolo.chat/nolo-desktop_x86_64.rpm",
  macos: "https://dl.nolo.chat/stable-macos-arm64-NoloDesktop.dmg",
} as const;

const ALPHA_CLIENT_DOWNLOAD_URLS = {
  android: "https://dl.nolo.chat/nolo-latest-alpha.apk",
  windows: "https://dl.nolo.chat/canary-win-x64-NoloDesktop-Setup-canary.exe",
  linux: "https://dl.nolo.chat/canary-linux-x64-NoloDesktop-canary.tar.zst",
  linuxInstaller: "/public/downloads/nolo-desktop-canary-linux-installer.tar.gz",
  linuxDeb: "https://dl.nolo.chat/nolo-desktop-canary_amd64.deb",
  linuxRpm: "https://dl.nolo.chat/nolo-desktop-canary_x86_64.rpm",
  macos: "https://dl.nolo.chat/canary-macos-arm64-NoloDesktop-canary.dmg",
} as const;

const hasHttpOrigin = (value?: string | null): boolean => {
  if (typeof value !== "string") return false;
  return /^https?:\/\//.test(value.trim());
};

export const getClientDownloadChannel = (origin?: string | null) => {
  return resolveDesktopManifestChannelFromOrigin(origin);
};

export const getClientDownloadUrls = (
  origin?: string | null,
  manifest?: DesktopReleaseManifest | null,
) => {
  const channel =
    !hasHttpOrigin(origin) && manifest
      ? manifest.channel
      : getClientDownloadChannel(origin);
  const fallback =
    channel === "alpha" ? ALPHA_CLIENT_DOWNLOAD_URLS : STABLE_CLIENT_DOWNLOAD_URLS;
  const manifestArtifacts = manifest?.channel === channel ? manifest.artifacts : undefined;
  return {
    android: fallback.android,
    windows: manifestArtifacts?.windows?.url ?? fallback.windows,
    linux: manifestArtifacts?.linux?.url ?? fallback.linux,
    linuxInstaller: fallback.linuxInstaller,
    linuxDeb: fallback.linuxDeb,
    linuxRpm: fallback.linuxRpm,
    macos: manifestArtifacts?.macos?.url ?? fallback.macos,
  };
};

export type ClientDownloadPlatform = keyof typeof STABLE_CLIENT_DOWNLOAD_URLS;

/**
 * Stable URL for the signed Firefox add-on. The file lives in public/downloads/ and is
 * uploaded by the release pipeline (same mechanism as install-nolo.sh and the CLI
 * tarballs). Keeping a version-stable name means this link never goes stale across
 * connector releases — the file on the server is always the latest signed build.
 */
export const CONNECTOR_DOWNLOAD_URL =
  "/public/downloads/nolo-browser-connector.xpi";

export const CLIENT_DOWNLOAD_META: Record<ClientDownloadPlatform, string> = {
  android: "APK · Android 8+",
  windows: "EXE · x64 · Win 10+",
  linux: "TAR.GZ / TAR.ZST / DEB / RPM · x64",
  linuxInstaller: "TAR.GZ · 自解压安装器 · 支持应用内自动更新",
  linuxDeb: "DEB · Debian/Ubuntu · 由包管理器更新",
  linuxRpm: "RPM · Fedora/RHEL · 由包管理器更新",
  macos: "DMG · Apple Silicon",
};

export const CONNECTOR_DOWNLOAD_META = "XPI · Firefox 140+";
