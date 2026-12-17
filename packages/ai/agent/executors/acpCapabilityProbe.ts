/**
 * Fast cached ACP capability probe (`configOptions` / `models`) for local desktop UI discovery.
 *
 * Spawns any ACP-capable CLI (`agy`, `gemini`, `opencode`, `kimi`, `copilot`, `qoder`, `grok`),
 * runs `initialize` + `session/new`, extracts advertised `models` and `thoughtLevels`,
 * then immediately terminates the child process.
 * Always soft-returns `null` on timeout or error so UI discovery degrades gracefully.
 */
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { StringDecoder } from "node:string_decoder";
import { buildCliProcessEnv } from "../cliExecutor";
import {
  ACP_CLI_PROVIDERS,
  buildAcpProviderSpawnSpec,
  isAcpCliProvider,
  parseConfigOptions,
  pickModelOption,
  pickThoughtLevelOption,
  resolveAcpSpawnInvocation,
  type AcpCliProvider,
} from "./agyAcpClient";

export { ACP_CLI_PROVIDERS, isAcpCliProvider, type AcpCliProvider };

export interface AcpProbedModelOption {
  value: string;
  label: string;
}

export interface AcpProbedCapabilities {
  models: AcpProbedModelOption[];
  thoughtLevels: string[];
  currentModel?: string;
  currentThoughtLevel?: string;
}

export interface ProbeAcpCapabilitiesOptions {
  binPath?: string;
  binArgs?: string[];
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  cwd?: string;
  bypassCache?: boolean;
  /** Injectable spawn for unit tests. */
  spawnFn?: typeof spawn;
}

export const ACP_CAPABILITY_PROBE_TIMEOUT_MS = 3_500;
export const ACP_CAPABILITY_PROBE_TTL_MS = 300_000;

interface CacheEntry {
  expiresAt: number;
  value: AcpProbedCapabilities;
}

const probeCache = new Map<string, CacheEntry>();

export function clearAcpCapabilityProbeCache(): void {
  probeCache.clear();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function resolveProbeCommand(
  provider: AcpCliProvider,
  options: ProbeAcpCapabilitiesOptions,
  probeCwd: string,
): { command: string; args: string[] } {
  const spec = buildAcpProviderSpawnSpec(provider, {
    binPath: options.binPath,
    cwd: probeCwd,
    env: options.env,
  });
  return resolveAcpSpawnInvocation(spec, options.binArgs ?? []);
}

function buildCacheKey(
  provider: AcpCliProvider,
  command: string,
  args: readonly string[],
): string {
  return args.length > 0
    ? `${provider}:${command}:${args.join("\0")}`
    : `${provider}:${command}`;
}

/**
 * Extract `models`, `thoughtLevels`, `currentModel`, and `currentThoughtLevel`
 * from an ACP `session/new` result payload.
 */
export function extractAcpCapabilitiesFromSessionResult(
  result: unknown,
): AcpProbedCapabilities {
  const configOptions = parseConfigOptions(result);
  const modelOption =
    configOptions.find(
      (opt) => opt.id === "model" || opt.category === "model",
    ) ?? pickModelOption(configOptions);

  const models: AcpProbedModelOption[] = [];
  const seenValues = new Set<string>();

  if (modelOption) {
    for (const opt of modelOption.options) {
      const value = asNonEmptyString(opt.value);
      if (!value || seenValues.has(value)) continue;
      seenValues.add(value);
      models.push({
        value,
        label: asNonEmptyString(opt.name) ?? value,
      });
    }
  }

  const record = asRecord(result);
  const modelsRecord = asRecord(record?.models);
  const availableModels = Array.isArray(modelsRecord?.availableModels)
    ? modelsRecord.availableModels
    : [];
  for (const raw of availableModels) {
    const item = asRecord(raw);
    if (!item) continue;
    const value =
      asNonEmptyString(item.modelId) ??
      asNonEmptyString(item.value) ??
      asNonEmptyString(item.id);
    if (!value || seenValues.has(value)) continue;
    seenValues.add(value);
    models.push({
      value,
      label: asNonEmptyString(item.name) ?? value,
    });
  }

  const thoughtOption =
    configOptions.find(
      (opt) => opt.id === "thought_level" || opt.category === "thought_level",
    ) ?? pickThoughtLevelOption(configOptions);

  const thoughtLevels: string[] = [];
  const seenThoughts = new Set<string>();
  if (thoughtOption) {
    for (const opt of thoughtOption.options) {
      const value = asNonEmptyString(opt.value);
      if (!value || seenThoughts.has(value)) continue;
      seenThoughts.add(value);
      thoughtLevels.push(value);
    }
  }

  const currentModel =
    asNonEmptyString(modelOption?.currentValue) ??
    asNonEmptyString(modelsRecord?.currentModelId);
  const currentThoughtLevel = asNonEmptyString(thoughtOption?.currentValue);

  return {
    models,
    thoughtLevels,
    ...(currentModel ? { currentModel } : {}),
    ...(currentThoughtLevel ? { currentThoughtLevel } : {}),
  };
}

function killChildProcess(proc: ReturnType<typeof spawn>): void {
  try {
    proc.stdin?.end();
  } catch {
    // ignore
  }
  const pid = proc.pid;
  if (pid && process.platform !== "win32") {
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      // ignore ESRCH / EPERM
    }
  }
  try {
    proc.kill("SIGTERM");
  } catch {
    // ignore
  }
  const forceTimer = setTimeout(() => {
    if (proc.exitCode !== null || proc.signalCode !== null) return;
    if (pid && process.platform !== "win32") {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // ignore
      }
    }
    try {
      proc.kill("SIGKILL");
    } catch {
      // ignore
    }
  }, 300);
  (forceTimer as { unref?: () => void }).unref?.();
}

/**
 * Probe ACP capabilities (`models` and `thoughtLevels`) for any ACP-capable CLI provider.
 * Cached in-memory for 5 minutes; returns `null` on spawn error, RPC error, or timeout.
 */
export async function probeAcpCapabilities(
  provider: AcpCliProvider,
  options: ProbeAcpCapabilitiesOptions = {},
): Promise<AcpProbedCapabilities | null> {
  if (!isAcpCliProvider(provider)) {
    return null;
  }

  const probeCwd = options.cwd || tmpdir();
  const { command, args } = resolveProbeCommand(provider, options, probeCwd);
  const cacheKey = buildCacheKey(provider, command, args);

  if (!options.bypassCache) {
    const cached = probeCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
    if (cached) {
      probeCache.delete(cacheKey);
    }
  }

  const timeoutMs =
    typeof options.timeoutMs === "number" && options.timeoutMs > 0
      ? options.timeoutMs
      : ACP_CAPABILITY_PROBE_TIMEOUT_MS;
  const spawnFn = options.spawnFn ?? spawn;

  return new Promise<AcpProbedCapabilities | null>((resolvePromise) => {
    let settled = false;
    let proc: ReturnType<typeof spawn> | null = null;
    let buffer = "";
    const decoder = new StringDecoder("utf8");

    const finish = (result: AcpProbedCapabilities | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      if (proc) {
        proc.removeAllListeners("error");
        proc.removeAllListeners("exit");
        proc.stdout?.removeAllListeners("data");
        proc.stdout?.removeAllListeners("error");
        proc.stdin?.removeAllListeners("error");
        killChildProcess(proc);
      }
      resolvePromise(result);
    };

    const timeoutTimer = setTimeout(() => {
      finish(null);
    }, timeoutMs);
    (timeoutTimer as { unref?: () => void }).unref?.();

    try {
      proc = spawnFn(command, args, {
        cwd: probeCwd,
        env: buildCliProcessEnv(options.env),
        stdio: ["pipe", "pipe", "ignore"],
        detached: process.platform !== "win32",
      });
    } catch {
      finish(null);
      return;
    }

    if (!proc.stdin || !proc.stdout) {
      finish(null);
      return;
    }

    const sendRpc = (payload: Record<string, unknown>): void => {
      if (settled || !proc?.stdin) return;
      try {
        proc.stdin.write(`${JSON.stringify(payload)}\n`);
      } catch {
        finish(null);
      }
    };

    const handleLine = (line: string): void => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        return;
      }
      const message = asRecord(parsed);
      if (!message) return;

      const id = typeof message.id === "number" ? message.id : undefined;
      if (id === undefined || typeof message.method === "string") {
        return;
      }

      if (message.error !== undefined) {
        finish(null);
        return;
      }

      if (id === 1) {
        sendRpc({
          jsonrpc: "2.0",
          id: 2,
          method: "session/new",
          params: { cwd: probeCwd, mcpServers: [] },
        });
        return;
      }

      if (id === 2) {
        const capabilities = extractAcpCapabilitiesFromSessionResult(message.result);
        if (!options.bypassCache) {
          probeCache.set(cacheKey, {
            expiresAt: Date.now() + ACP_CAPABILITY_PROBE_TTL_MS,
            value: capabilities,
          });
        }
        finish(capabilities);
      }
    };

    proc.on("error", () => finish(null));
    proc.on("exit", () => finish(null));
    proc.stdin.on("error", () => finish(null));
    proc.stdout.on("error", () => finish(null));
    proc.stdout.on("data", (chunk: Buffer) => {
      buffer += decoder.write(chunk);
      while (true) {
        const newlineIndex = buffer.indexOf("\n");
        if (newlineIndex === -1) break;
        const line = buffer.slice(0, newlineIndex).trim();
        buffer = buffer.slice(newlineIndex + 1);
        if (line) handleLine(line);
        if (settled) return;
      }
    });

    sendRpc({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: 1,
        clientInfo: { name: "nolo", version: "1.0.0" },
        clientCapabilities: {},
      },
    });
  });
}
