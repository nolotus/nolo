import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import {
  DESKTOP_AUTOSTART_FLAG,
  DESKTOP_START_MINIMIZED_FLAG,
  type DesktopAutostartChannel,
  type DesktopAutostartPlatform,
  type DesktopAutostartStatus,
  type DesktopAutostartUpdateInput,
  type DesktopAutostartUpdateResult,
} from "./desktopAutostartTypes";

export {
  DESKTOP_AUTOSTART_FLAG,
  DESKTOP_START_MINIMIZED_FLAG,
  parseDesktopStartupFlags,
  type DesktopAutostartChannel,
  type DesktopAutostartPlatform,
  type DesktopAutostartStatus,
  type DesktopAutostartUnsupportedReason,
  type DesktopAutostartUpdateInput,
  type DesktopAutostartUpdateResult,
  type DesktopStartupFlags,
} from "./desktopAutostartTypes";

const DESKTOP_APP_ID = "chat.nolo.desktop";
const WINDOWS_RUN_REG_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const WINDOWS_LAUNCH_SCRIPT_NAME = "Nolo Desktop.vbs";

export type CommandRunResult = {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
};

export type DesktopAutostartDeps = {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  homeDir?: string;
  execPath?: string;
  packagedResourcesDir?: string;
  channel?: string;
  isDev?: boolean;
  pathExists?: (filePath: string) => boolean;
  readText?: (filePath: string) => string | null;
  writeText?: (filePath: string, content: string) => void;
  ensureDir?: (dirPath: string) => void;
  removeFile?: (filePath: string) => void;
  runCommand?: (command: string, args: string[]) => CommandRunResult;
};

function normalizeChannel(raw?: string): DesktopAutostartChannel {
  const normalized = (raw ?? "").trim().toLowerCase();
  if (normalized === "canary" || normalized === "alpha") return "canary";
  if (normalized === "stable") return "stable";
  return "dev";
}

function normalizePlatform(platform: NodeJS.Platform): DesktopAutostartPlatform {
  if (platform === "darwin" || platform === "win32" || platform === "linux") {
    return platform;
  }
  return "unsupported";
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function unescapeXml(value: string): string {
  return value
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&");
}

function hasUnsafePathChars(value: string): boolean {
  return /[\r\n\0]/.test(value);
}

export function resolveDesktopAutostartEntryIdentity(channel: DesktopAutostartChannel): {
  macLabel: string;
  windowsValueName: string;
  linuxDesktopFileName: string;
  displayName: string;
} {
  const isCanary = channel === "canary";
  return {
    macLabel: isCanary ? `${DESKTOP_APP_ID}.canary` : DESKTOP_APP_ID,
    windowsValueName: isCanary ? "Nolo Desktop (Canary)" : "Nolo Desktop",
    linuxDesktopFileName: isCanary ? "nolo-desktop-canary.desktop" : "nolo-desktop.desktop",
    displayName: isCanary ? "Nolo Desktop (Canary)" : "Nolo Desktop",
  };
}

export function buildMacLaunchAgentPlist(options: {
  label: string;
  executablePath: string;
  startMinimized: boolean;
}): string {
  const args = [
    options.executablePath,
    DESKTOP_AUTOSTART_FLAG,
    ...(options.startMinimized ? [DESKTOP_START_MINIMIZED_FLAG] : []),
  ];
  const argsXml = args.map((arg) => `    <string>${escapeXml(arg)}</string>`).join("\n");
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  <string>${escapeXml(options.label)}</string>`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    argsXml,
    "  </array>",
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <key>KeepAlive</key>",
    "  <false/>",
    "  <key>ProcessType</key>",
    "  <string>Interactive</string>",
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

export function parseMacLaunchAgentPlist(content: string): {
  enabled: boolean;
  startMinimized: boolean;
  targetPath: string | null;
} {
  const hasRunAtLoadTrue = /<key>RunAtLoad<\/key>\s*<true\s*\/>/i.test(content);
  const isDisabled = /<key>Disabled<\/key>\s*<true\s*\/>/i.test(content);
  const arrayMatch = content.match(
    /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/i,
  );
  const args: string[] = [];
  if (arrayMatch?.[1]) {
    for (const match of arrayMatch[1].matchAll(/<string>([\s\S]*?)<\/string>/gi)) {
      if (match[1] !== undefined) args.push(unescapeXml(match[1].trim()));
    }
  }
  const targetPath = args[0] || null;
  const startMinimized = args.includes(DESKTOP_START_MINIMIZED_FLAG);
  return {
    enabled: hasRunAtLoadTrue && !isDisabled && Boolean(targetPath),
    startMinimized,
    targetPath,
  };
}

export function buildLinuxAutostartDesktopEntry(options: {
  displayName: string;
  launcherPath: string;
  startMinimized: boolean;
}): string {
  const safeDisplayName = options.displayName.replace(/[\r\n\0]/g, "");
  const safePath = options.launcherPath
    .replace(/["\r\n\0]/g, "")
    .replace(/([\\$`])/g, "\\$1")
    .replace(/%/g, "%%");
  const flags = [
    DESKTOP_AUTOSTART_FLAG,
    ...(options.startMinimized ? [DESKTOP_START_MINIMIZED_FLAG] : []),
  ].join(" ");
  return [
    "[Desktop Entry]",
    "Type=Application",
    `Name=${safeDisplayName}`,
    "Comment=Nolo Desktop Application",
    `Exec="${safePath}" ${flags}`,
    "Icon=nolo-desktop",
    "StartupWMClass=Nolo Desktop",
    "Terminal=false",
    "Categories=Utility;",
    "X-GNOME-Autostart-enabled=true",
    "",
  ].join("\n");
}

export function parseLinuxAutostartDesktopEntry(content: string): {
  enabled: boolean;
  startMinimized: boolean;
  targetPath: string | null;
} {
  const lines = content.split(/\r?\n/);
  let hidden = false;
  let gnomeEnabled = true;
  let execLine = "";
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (/^Hidden\s*=\s*true$/i.test(line)) hidden = true;
    if (/^X-GNOME-Autostart-enabled\s*=\s*false$/i.test(line)) gnomeEnabled = false;
    if (/^Exec\s*=/i.test(line)) {
      execLine = line.slice(line.indexOf("=") + 1).trim();
    }
  }
  const quotedMatch = execLine.match(/^"([^"]+)"/);
  const targetPath = quotedMatch?.[1] || execLine.split(/\s+/)[0] || null;
  const startMinimized = new RegExp(`(?:^|\\s)${DESKTOP_START_MINIMIZED_FLAG}(?:\\s|$)`).test(
    execLine,
  );
  return {
    enabled: !hidden && gnomeEnabled && Boolean(targetPath),
    startMinimized,
    targetPath,
  };
}

export function buildWindowsRunCommand(options: {
  targetPath: string;
  isVbsScript: boolean;
  startMinimized: boolean;
}): string {
  const safePath = options.targetPath.replace(/["\r\n\0]/g, "");
  const flags = [
    DESKTOP_AUTOSTART_FLAG,
    ...(options.startMinimized ? [DESKTOP_START_MINIMIZED_FLAG] : []),
  ].join(" ");
  if (options.isVbsScript) {
    return `wscript.exe "${safePath}" ${flags}`;
  }
  return `"${safePath}" ${flags}`;
}

export function parseWindowsRegQueryOutput(
  stdout: string,
  valueName: string,
): {
  enabled: boolean;
  startMinimized: boolean;
  targetPath: string | null;
} {
  const lines = stdout.split(/\r?\n/);
  for (const rawLine of lines) {
    const match = rawLine.match(/^\s*(.+?)\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/i);
    if (!match) continue;
    const foundName = match[1]?.trim();
    const rawValue = match[2]?.trim();
    if (foundName?.toLowerCase() !== valueName.toLowerCase() || !rawValue) continue;
    const quotedMatch = rawValue.match(/"([^"]+)"/);
    const targetPath = quotedMatch?.[1] || rawValue.split(/\s+/)[0] || null;
    const startMinimized = new RegExp(`(?:^|\\s)${DESKTOP_START_MINIMIZED_FLAG}(?:\\s|$)`).test(
      rawValue,
    );
    return {
      enabled: Boolean(targetPath),
      startMinimized,
      targetPath,
    };
  }
  return { enabled: false, startMinimized: false, targetPath: null };
}

function defaultRunCommand(command: string, args: string[]): CommandRunResult {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    windowsHide: true,
  });
  return {
    status: result.status,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : "",
    ...(result.error ? { error: result.error } : {}),
  };
}

function defaultReadText(filePath: string): string | null {
  try {
    return readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

type ResolvedAutostartTarget =
  | {
      supported: true;
      platform: "darwin" | "win32" | "linux";
      channel: "stable" | "canary";
      targetPath: string;
      entryPath: string;
      isWindowsVbs?: boolean;
      identity: ReturnType<typeof resolveDesktopAutostartEntryIdentity>;
    }
  | {
      supported: false;
      platform: DesktopAutostartPlatform;
      channel: DesktopAutostartChannel;
      reason: "dev-build" | "unsupported-platform" | "missing-launcher";
    };

function resolveAutostartTarget(deps: DesktopAutostartDeps = {}): ResolvedAutostartTarget {
  const rawPlatform = deps.platform ?? process.platform;
  const platform = normalizePlatform(rawPlatform);
  const env = deps.env ?? process.env;
  const channel = normalizeChannel(deps.channel ?? env.NOLO_DESKTOP_CHANNEL);
  const isDev = deps.isDev ?? (env.NOLO_DESKTOP_IS_DEV === "1" || channel === "dev");
  const pathExists = deps.pathExists ?? existsSync;

  if (platform === "unsupported") {
    return { supported: false, platform, channel, reason: "unsupported-platform" };
  }

  if (isDev || channel === "dev") {
    return { supported: false, platform, channel, reason: "dev-build" };
  }

  const packagedResourcesDir =
    deps.packagedResourcesDir ?? env.NOLO_DESKTOP_PACKAGED_RESOURCES_DIR?.trim();
  const versionJsonPath = platform === "win32" ? win32.join(packagedResourcesDir ?? "", "version.json") : posix.join(packagedResourcesDir ?? "", "version.json");
  if (packagedResourcesDir && !pathExists(versionJsonPath)) {
    return { supported: false, platform, channel, reason: "dev-build" };
  }

  const execPath = (deps.execPath ?? process.execPath).trim();
  if (!execPath || hasUnsafePathChars(execPath)) {
    return { supported: false, platform, channel, reason: "missing-launcher" };
  }

  const homeDir = deps.homeDir ?? homedir();
  const identity = resolveDesktopAutostartEntryIdentity(channel);

  if (platform === "darwin") {
    const execDir = posix.dirname(execPath);
    const launcherPath = posix.join(execDir, "launcher");
    if (!pathExists(launcherPath)) {
      return { supported: false, platform, channel, reason: "missing-launcher" };
    }
    const targetPath = launcherPath;
    const entryPath = posix.join(
      homeDir,
      "Library",
      "LaunchAgents",
      `${identity.macLabel}.plist`,
    );
    return {
      supported: true,
      platform,
      channel,
      targetPath,
      entryPath,
      identity,
    };
  }

  if (platform === "win32") {
    const execDir = win32.dirname(execPath);
    const appDir = win32.dirname(execDir);
    const vbsPath = win32.join(appDir, WINDOWS_LAUNCH_SCRIPT_NAME);
    const launcherPath = win32.join(execDir, "launcher.exe");
    const entryPath = `${WINDOWS_RUN_REG_KEY}\\${identity.windowsValueName}`;
    if (pathExists(vbsPath)) {
      return {
        supported: true,
        platform,
        channel,
        targetPath: vbsPath,
        entryPath,
        isWindowsVbs: true,
        identity,
      };
    }
    if (pathExists(launcherPath)) {
      return {
        supported: true,
        platform,
        channel,
        targetPath: launcherPath,
        entryPath,
        isWindowsVbs: false,
        identity,
      };
    }
    return { supported: false, platform, channel, reason: "missing-launcher" };
  }

  // Linux XDG autostart
  const launcherPath = posix.join(posix.dirname(execPath), "launcher");
  if (!pathExists(launcherPath)) {
    return { supported: false, platform, channel, reason: "missing-launcher" };
  }
  const configHome = env.XDG_CONFIG_HOME?.trim() || posix.join(homeDir, ".config");
  const entryPath = posix.join(configHome, "autostart", identity.linuxDesktopFileName);
  return {
    supported: true,
    platform,
    channel,
    targetPath: launcherPath,
    entryPath,
    identity,
  };
}

export function getDesktopAutostartStatus(
  deps: DesktopAutostartDeps = {},
): DesktopAutostartStatus {
  const resolved = resolveAutostartTarget(deps);
  if (!resolved.supported) {
    return {
      supported: false,
      enabled: false,
      startMinimized: true,
      platform: resolved.platform,
      channel: resolved.channel,
      targetPath: null,
      entryPath: null,
      reason: resolved.reason,
    };
  }

  const readText = deps.readText ?? defaultReadText;
  const runCommand = deps.runCommand ?? defaultRunCommand;
  const buildStatus = (parsed?: {
    enabled: boolean;
    startMinimized: boolean;
    targetPath: string | null;
  }): DesktopAutostartStatus => ({
    supported: true,
    enabled: parsed?.enabled ?? false,
    startMinimized: parsed?.enabled ? parsed.startMinimized : true,
    platform: resolved.platform,
    channel: resolved.channel,
    targetPath: parsed?.targetPath ?? resolved.targetPath,
    entryPath: resolved.entryPath,
  });

  if (resolved.platform === "win32") {
    const queryResult = runCommand("reg.exe", [
      "query",
      WINDOWS_RUN_REG_KEY,
      "/v",
      resolved.identity.windowsValueName,
    ]);
    if (queryResult.error || queryResult.status !== 0) {
      return buildStatus();
    }
    return buildStatus(
      parseWindowsRegQueryOutput(queryResult.stdout, resolved.identity.windowsValueName),
    );
  }

  const content = readText(resolved.entryPath);
  if (!content) {
    return buildStatus();
  }
  return buildStatus(
    resolved.platform === "darwin"
      ? parseMacLaunchAgentPlist(content)
      : parseLinuxAutostartDesktopEntry(content),
  );
}

export function setDesktopAutostart(
  input: DesktopAutostartUpdateInput,
  deps: DesktopAutostartDeps = {},
): DesktopAutostartUpdateResult {
  const resolved = resolveAutostartTarget(deps);
  if (!resolved.supported) {
    const status = getDesktopAutostartStatus(deps);
    return {
      ok: false,
      status,
      error:
        resolved.reason === "dev-build"
          ? "Autostart is only supported in packaged Nolo Desktop builds."
          : resolved.reason === "missing-launcher"
            ? "Could not locate the installed Nolo Desktop launcher."
            : "Autostart is not supported on this operating system.",
    };
  }

  const writeText =
    deps.writeText ?? ((filePath: string, content: string) => writeFileSync(filePath, content, "utf8"));
  const ensureDir =
    deps.ensureDir ?? ((dirPath: string) => mkdirSync(dirPath, { recursive: true }));
  const removeFile =
    deps.removeFile ?? ((filePath: string) => rmSync(filePath, { force: true }));
  const runCommand = deps.runCommand ?? defaultRunCommand;

  const startMinimized = input.startMinimized ?? true;

  try {
    if (resolved.platform === "darwin") {
      if (input.enabled) {
        ensureDir(posix.dirname(resolved.entryPath));
        writeText(
          resolved.entryPath,
          buildMacLaunchAgentPlist({
            label: resolved.identity.macLabel,
            executablePath: resolved.targetPath,
            startMinimized,
          }),
        );
      } else {
        removeFile(resolved.entryPath);
      }
    } else if (resolved.platform === "win32") {
      if (input.enabled) {
        const command = buildWindowsRunCommand({
          targetPath: resolved.targetPath,
          isVbsScript: Boolean(resolved.isWindowsVbs),
          startMinimized,
        });
        const addResult = runCommand("reg.exe", [
          "add",
          WINDOWS_RUN_REG_KEY,
          "/v",
          resolved.identity.windowsValueName,
          "/t",
          "REG_SZ",
          "/d",
          command,
          "/f",
        ]);
        if (addResult.error || addResult.status !== 0) {
          throw new Error(
            addResult.stderr.trim() ||
              addResult.error?.message ||
              `reg.exe add failed with exit code ${addResult.status}`,
          );
        }
      } else {
        const delResult = runCommand("reg.exe", [
          "delete",
          WINDOWS_RUN_REG_KEY,
          "/v",
          resolved.identity.windowsValueName,
          "/f",
        ]);
        // reg.exe returns 1 when the value is already absent; verify via readback below.
        if (delResult.error) {
          throw delResult.error;
        }
      }
    } else {
      // Linux
      if (input.enabled) {
        ensureDir(posix.dirname(resolved.entryPath));
        writeText(
          resolved.entryPath,
          buildLinuxAutostartDesktopEntry({
            displayName: resolved.identity.displayName,
            launcherPath: resolved.targetPath,
            startMinimized,
          }),
        );
      } else {
        removeFile(resolved.entryPath);
      }
    }
  } catch (error) {
    const status = getDesktopAutostartStatus(deps);
    return {
      ok: false,
      status,
      error: error instanceof Error ? error.message : String(error),
    };
  }

  // C8: Write-then-verify against OS truth source.
  const verifiedStatus = getDesktopAutostartStatus(deps);
  if (verifiedStatus.enabled !== input.enabled) {
    return {
      ok: false,
      status: verifiedStatus,
      error: input.enabled
        ? "Autostart setting could not be verified in the operating system."
        : "Autostart entry could not be removed from the operating system.",
    };
  }
  if (input.enabled && verifiedStatus.startMinimized !== startMinimized) {
    return {
      ok: false,
      status: verifiedStatus,
      error: "Autostart launch mode could not be verified in the operating system.",
    };
  }

  return {
    ok: true,
    status: verifiedStatus,
  };
}
