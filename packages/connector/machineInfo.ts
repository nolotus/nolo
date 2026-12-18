import { existsSync, statSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { resolve as resolvePath } from "node:path";
import { arch, freemem, hostname, homedir, loadavg, platform, totalmem } from "node:os";
import { randomUUID } from "node:crypto";

import { detectRuntimeCapabilities } from "./capabilities";
import { normalizeMachineNodeKind, type MachineHeartbeat, type MachineNodeKind, type MachineResourceTelemetry } from "./protocol";

const CONNECTOR_VERSION = "0.1.0-experimental";

/** Env shape for machine-id path resolution (`NOLO_HOME`-aware, like every nolo path). */
type MachineIdEnv = Readonly<Record<string, string | undefined>>;

function machineIdPath(env: MachineIdEnv = process.env) {
  // NOLO_HOME-aware like every other nolo path, so a test process cannot mint
  // (or inherit) the developer's real machine identity.
  const noloHome = env.NOLO_HOME?.trim();
  return noloHome
    ? join(noloHome, "machine-id")
    : join(homedir(), ".nolo", "machine-id");
}

/**
 * A machine id is an opaque, single-line device identity
 * (`machine-<uuid>` since 0.1; legacy ids are hostname-derived).
 * Deliberately permissive on the alphabet so old ids keep resolving, strict on
 * shape so a corrupted/merged file cannot leak whitespace or log noise into a
 * dialog record.
 */
const MACHINE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@+#-]{0,127}$/;

/**
 * Strictly read-only sibling of {@link resolveMachineId}: report the machine id
 * that *already exists* on this device.
 *
 * Contract (P3 dialog origin metadata — zero side effects):
 *  - reads the same file as `resolveMachineId` (`NOLO_HOME/machine-id`, else
 *    `~/.nolo/machine-id`);
 *  - never creates a directory or file, never writes;
 *  - never invents an id from the hostname: missing / empty / malformed /
 *    unreadable all resolve to `undefined`;
 *  - describes the device only — it is not a login or cloud-account identity, so
 *    pure-local and signed-out users keep saving dialogs with no machineId.
 */
export function readExistingMachineId(
  env: MachineIdEnv = process.env,
  path = machineIdPath(env),
): string | undefined {
  try {
    if (!existsSync(path)) return undefined;
    const existing = readFileSync(path, "utf8").trim();
    return MACHINE_ID_PATTERN.test(existing) ? existing : undefined;
  } catch {
    return undefined;
  }
}

export function sanitizeFallbackMachineId(rawHostname: string): string {
  const slug = rawHostname
    .toLowerCase()
    .replace(/[^a-z0-9._:@+#-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const candidate = `machine-${slug || "unknown"}`.slice(0, 128);
  return MACHINE_ID_PATTERN.test(candidate) ? candidate : "machine-unknown";
}

export function resolveMachineId(path = machineIdPath()) {
  try {
    if (existsSync(path)) {
      const existing = readFileSync(path, "utf8").trim();
      if (MACHINE_ID_PATTERN.test(existing)) return existing;
    }
    const next = `machine-${randomUUID()}`;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${next}\n`, "utf8");
    return next;
  } catch {
    return sanitizeFallbackMachineId(hostname());
  }
}


function readPositiveCgroupBytes(
  filePath: string,
  readText: (path: string) => string,
): number | undefined {
  try {
    const raw = readText(filePath).trim();
    if (!raw || raw === "max" || !/^[0-9]+$/.test(raw)) return undefined;
    const parsed = Number.parseInt(raw, 10);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export type MachineTelemetrySampleDeps = {
  platform?: () => string;
  readText?: (filePath: string) => string;
  totalmem?: () => number;
  freemem?: () => number;
  loadavg?: () => number[];
};

/**
 * Best-effort host/cgroup resource snapshot for connector heartbeats.
 * Never throws; prefers Linux cgroup v2 memory limits when both current and max
 * are explicitly bounded, and otherwise falls back consistently to host memory.
 */
export function sampleMachineResourceTelemetry(
  deps?: MachineTelemetrySampleDeps,
): MachineResourceTelemetry {
  const getPlatform = deps?.platform ?? platform;
  const readText = deps?.readText ?? ((filePath: string) => readFileSync(filePath, "utf8"));
  const getTotalmem = deps?.totalmem ?? totalmem;
  const getFreemem = deps?.freemem ?? freemem;
  const getLoadavg = deps?.loadavg ?? loadavg;

  let memoryCurrentBytes: number | undefined;
  let memoryMaxBytes: number | undefined;
  try {
    if (getPlatform() === "linux") {
      const cgroupLine = readText("/proc/self/cgroup")
        .split(/\r?\n/)
        .find((line) => line.startsWith("0::"));
      const rawRelPath = cgroupLine ? cgroupLine.slice(3).trim() : "";
      const hasTraversal = rawRelPath.split("/").some((segment) => segment === "..");
      const relPath =
        rawRelPath.startsWith("/") && !hasTraversal ? posix.normalize(rawRelPath) : "";
      if (relPath && relPath.startsWith("/")) {
        const cgroupCurrent = readPositiveCgroupBytes(
          join("/sys/fs/cgroup", relPath, "memory.current"),
          readText,
        );
        // Walk up (including container root "/") to find an explicit numeric memory.max cap.
        let cursor = relPath;
        for (let depth = 0; depth < 6 && cursor; depth += 1) {
          const cap = readPositiveCgroupBytes(
            join("/sys/fs/cgroup", cursor, "memory.max"),
            readText,
          );
          if (cap !== undefined) {
            memoryMaxBytes = cap;
            break;
          }
          if (cursor === "/") break;
          const parent = dirname(cursor);
          if (parent === cursor) break;
          cursor = parent;
        }
        // Only use cgroup memory.current when paired with a numeric cgroup memory.max
        // so numerator and denominator stay on the same accounting scope.
        if (cgroupCurrent !== undefined && memoryMaxBytes !== undefined) {
          memoryCurrentBytes = cgroupCurrent;
        } else {
          memoryMaxBytes = undefined;
        }
      }
    }
  } catch {
    // Fall back to host memory below.
  }

  try {
    const total = getTotalmem();
    const free = getFreemem();
    if (memoryCurrentBytes === undefined && Number.isFinite(total) && Number.isFinite(free) && free >= 0 && total >= free) {
      const used = Math.floor(total - free);
      if (Number.isSafeInteger(used) && used >= 0) memoryCurrentBytes = used;
    }
    if (memoryMaxBytes === undefined && Number.isFinite(total) && total > 0) {
      const max = Math.floor(total);
      if (Number.isSafeInteger(max) && max > 0) memoryMaxBytes = max;
    }
  } catch {
    // Ignore os memory errors.
  }

  let loadAvg1m: number | undefined;
  try {
    const load1m = getLoadavg()[0];
    if (typeof load1m === "number" && Number.isFinite(load1m) && load1m >= 0) {
      loadAvg1m = Math.round(load1m * 100) / 100;
    }
  } catch {
    // Ignore os loadavg errors.
  }

  return {
    ...(memoryCurrentBytes !== undefined ? { memoryCurrentBytes } : {}),
    ...(memoryMaxBytes !== undefined ? { memoryMaxBytes } : {}),
    ...(loadAvg1m !== undefined ? { loadAvg1m } : {}),
  };
}

export function detectMachineNodeKind(
  env: MachineIdEnv = process.env,
  deps?: { platform?: () => string; exists?: (path: string) => boolean },
): MachineNodeKind {
  const fromEnv = normalizeMachineNodeKind(env.NOLO_NODE_KIND);
  if (fromEnv) return fromEnv;
  if (env.NOLO_SANDBOX === "1" || env.NOLO_SANDBOX === "true") return "sandbox";
  const plat = (deps?.platform ?? platform)();
  if (plat === "darwin" || plat === "win32") return "desktop";
  const checkExists = deps?.exists ?? existsSync;
  if (plat === "linux" && checkExists("/.dockerenv")) return "sandbox";
  return "server";
}


function isExistingDirectoryPath(dirPath: string): boolean {
  try {
    return statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

export function detectDefaultWorkspacePath(
  env: Record<string, string | undefined> = process.env,
  deps?: {
    cwd?: () => string;
    homedir?: () => string;
    isDirectory?: (dirPath: string) => boolean;
  },
): string | undefined {
  const checkDir = deps?.isDirectory ?? isExistingDirectoryPath;
  // NOLO_CONNECTOR_WORKDIR is the host-configured boundary; never advertise an outside fallback if it is missing.
  const hostConfigured = typeof env.NOLO_CONNECTOR_WORKDIR === "string"
    ? env.NOLO_CONNECTOR_WORKDIR.trim()
    : "";
  if (hostConfigured) {
    try {
      const normalized = resolvePath(hostConfigured);
      return checkDir(normalized) ? normalized : undefined;
    } catch {
      return undefined;
    }
  }

  const rawCandidates: Array<string | undefined> = [
    env.NOLO_AGENT_WORKDIR,
  ];
  try {
    rawCandidates.push((deps?.cwd ?? process.cwd)());
  } catch {
    // ignore deleted/inaccessible cwd
  }
  rawCandidates.push(env.HOME, env.USERPROFILE);
  try {
    rawCandidates.push((deps?.homedir ?? homedir)());
  } catch {
    // ignore homedir lookup errors
  }
  const seen = new Set<string>();
  for (const raw of rawCandidates) {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (!trimmed) continue;
    let normalized: string;
    try {
      normalized = resolvePath(trimmed);
    } catch {
      continue;
    }
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    if (checkDir(normalized)) return normalized;
  }
  return undefined;
}

export function detectMachineInfo(overrides?: {
  machineId?: string;
  name?: string;
  capabilities?: string[];
  nodeKind?: MachineNodeKind;
  probeLaunchable?: boolean;
  includeTelemetry?: boolean;
  defaultWorkspacePath?: string;
}): MachineHeartbeat {
  return {
    machineId: overrides?.machineId ?? resolveMachineId(),
    name: overrides?.name ?? hostname(),
    platform: platform(),
    arch: arch(),
    connectorVersion: CONNECTOR_VERSION,
    nodeKind: overrides?.nodeKind ?? detectMachineNodeKind(),
    capabilities: overrides?.capabilities ?? detectRuntimeCapabilities({
      probeLaunchable: overrides?.probeLaunchable,
    }),
    ...(overrides?.includeTelemetry === false ? {} : { telemetry: sampleMachineResourceTelemetry() }),
    ...(() => {
      const defaultWorkspacePath = overrides?.defaultWorkspacePath ?? detectDefaultWorkspacePath();
      return defaultWorkspacePath ? { defaultWorkspacePath } : {};
    })(),
  };
}
