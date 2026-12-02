import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { arch, hostname, homedir, platform } from "node:os";
import { randomUUID } from "node:crypto";

import { detectRuntimeCapabilities } from "./capabilities";
import type { MachineHeartbeat } from "./protocol";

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

function defaultMachineIdPath() {
  return machineIdPath();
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

export function resolveMachineId(path = defaultMachineIdPath()) {
  try {
    if (existsSync(path)) {
      const existing = readFileSync(path, "utf8").trim();
      if (existing) return existing;
    }
    const next = `machine-${randomUUID()}`;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${next}\n`, "utf8");
    return next;
  } catch {
    return `machine-${hostname().toLowerCase()}`;
  }
}

export function detectMachineInfo(overrides?: {
  machineId?: string;
  name?: string;
  capabilities?: string[];
  probeLaunchable?: boolean;
}): MachineHeartbeat {
  return {
    machineId: overrides?.machineId ?? resolveMachineId(),
    name: overrides?.name ?? hostname(),
    platform: platform(),
    arch: arch(),
    connectorVersion: CONNECTOR_VERSION,
    capabilities: overrides?.capabilities ?? detectRuntimeCapabilities({
      probeLaunchable: overrides?.probeLaunchable,
    }),
  };
}
