import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";
import { buildCliProcessEnv } from "./cliProcessEnv";
import { resolveLaunchableCodexCommand } from "./codexBinary";

type EnvLike = Record<string, string | undefined>;

type DetectRuntimeCapabilitiesOptions = {
  commandExists?: (command: string) => boolean;
  commandLaunchable?: (command: string, args: string[]) => boolean;
  env?: EnvLike;
  probeLaunchable?: boolean;
};

type CommandProbe = {
  command: string;
  args: string[];
};

const COMMAND_CAPABILITIES: Array<[probes: CommandProbe[], capabilities: string[]]> = [
  [[{ command: "codex", args: ["--version"] }], ["codex-cli"]],
  [[{ command: "claude", args: ["--version"] }], ["claude-code"]],
  [
    [
      { command: "gh", args: ["--version"] },
      { command: "gh", args: ["copilot", "--", "--help"] },
    ],
    ["copilot-cli"],
  ],
  [[{ command: "gemini", args: ["--version"] }], ["gemini-cli"]],
  [[{ command: "kimi", args: ["--version"] }], ["kimi-cli"]],
  [[{ command: "agy", args: ["--help"] }], ["agy-cli"]],
  [[{ command: "qoder", args: ["--version"] }], ["qoder-cli"]],
  [[{ command: "opencode", args: ["--version"] }], ["opencode-cli"]],
  [[{ command: "grok", args: ["--version"] }], ["grok-cli"]],
];

function isExistingRegularFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function defaultCommandExists(command: string, processEnv: Record<string, string>) {
  const pathEntries = (processEnv.PATH ?? "")
    .split(process.platform === "win32" ? ";" : ":")
    .map((entry) => entry.trim())
    .filter(Boolean);
  const extensions = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  return pathEntries.some((entry) =>
    extensions.some((extension) => isExistingRegularFile(join(entry, `${command}${extension}`)))
  );
}

function defaultCommandLaunchable(
  command: string,
  args: string[],
  processEnv: Record<string, string>,
) {
  const executable = command === "codex" ? resolveLaunchableCodexCommand(processEnv) : command;
  const result = spawnSync(executable, args, {
    env: processEnv,
    stdio: "pipe",
    timeout: 3_000,
    windowsHide: true,
  });
  return !result.error && result.status === 0;
}

export function detectRuntimeCapabilities(
  options: DetectRuntimeCapabilitiesOptions = {}
): string[] {
  const env = options.env ?? process.env;
  let cachedProcessEnv: Record<string, string> | undefined;
  const getProcessEnv = () => (cachedProcessEnv ??= buildCliProcessEnv(env));
  const commandExists = options.commandExists ?? ((command) => defaultCommandExists(command, getProcessEnv()));
  const commandLaunchable = options.commandLaunchable ??
    ((command, args) => defaultCommandLaunchable(command, args, getProcessEnv()));
  const capabilities: string[] = [];

  for (const [probes, detectedCapabilities] of COMMAND_CAPABILITIES) {
    if (!probes.every((probe) => commandExists(probe.command))) continue;
    if (options.probeLaunchable && !probes.every((probe) => commandLaunchable(probe.command, probe.args))) {
      continue;
    }
    capabilities.push(...detectedCapabilities);
  }

  if (env.NOLO_LOCAL_LLM_ENDPOINT?.trim() || env.LLAMA_SERVER_URL?.trim()) {
    capabilities.push("local-llm");
  }

  return capabilities;
}
