import { asOptionalTrimmedString } from "core/optionalString";
import { asTrimmedNonEmptyStringArray } from "core/stringArray";

export type MachineNodeKind = "desktop" | "server" | "sandbox";

export type MachineResourceTelemetry = {
  memoryCurrentBytes?: number;
  memoryMaxBytes?: number;
  loadAvg1m?: number;
};

export type MachineHeartbeatInput = {
  machineId?: unknown;
  name?: unknown;
  platform?: unknown;
  arch?: unknown;
  connectorVersion?: unknown;
  capabilities?: unknown;
  nodeKind?: unknown;
  telemetry?: unknown;
  defaultWorkspacePath?: unknown;
};

export type MachineHeartbeat = {
  machineId: string;
  name: string;
  platform: string;
  arch: string;
  connectorVersion?: string;
  capabilities: string[];
  nodeKind?: MachineNodeKind;
  telemetry?: MachineResourceTelemetry;
  defaultWorkspacePath?: string;
};

function normalizeNonNegInt(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  const floored = Math.floor(value);
  return Number.isSafeInteger(floored) ? floored : undefined;
}

export function normalizeMachineTelemetry(input: unknown): MachineResourceTelemetry | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const raw = input as Record<string, unknown>;
  const memoryCurrentBytes = normalizeNonNegInt(raw.memoryCurrentBytes);
  const memoryMaxBytes = normalizeNonNegInt(raw.memoryMaxBytes);
  const loadAvg1m =
    typeof raw.loadAvg1m === "number" && Number.isFinite(raw.loadAvg1m) && raw.loadAvg1m >= 0
      ? Math.round(raw.loadAvg1m * 100) / 100
      : undefined;
  const out: MachineResourceTelemetry = {
    ...(memoryCurrentBytes !== undefined ? { memoryCurrentBytes } : {}),
    ...(memoryMaxBytes !== undefined ? { memoryMaxBytes } : {}),
    ...(loadAvg1m !== undefined ? { loadAvg1m } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

const normalizeRequiredString = (value: unknown, field: string) => {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${field} is required`);
  }
  return value.trim();
};

export function normalizeMachineNodeKind(value: unknown): MachineNodeKind | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === "desktop" || normalized === "server" || normalized === "sandbox") {
    return normalized;
  }
  return undefined;
}


const MAX_DEFAULT_WORKSPACE_PATH_CHARS = 512;
const WORKSPACE_PATH_CONTROL_RE = /[\u0000-\u001f\u007f]/;
const ABSOLUTE_WORKSPACE_PATH_RE = /^(?:\/|\\{2}|[A-Za-z]:[\\/])/;

export function normalizeDefaultWorkspacePath(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_DEFAULT_WORKSPACE_PATH_CHARS) return undefined;
  if (WORKSPACE_PATH_CONTROL_RE.test(trimmed)) return undefined;
  if (!ABSOLUTE_WORKSPACE_PATH_RE.test(trimmed)) return undefined;
  return trimmed;
}

export function normalizeCapabilityList(value: unknown): string[] {
  return [...new Set(asTrimmedNonEmptyStringArray(value))];
}

export function normalizeMachineHeartbeat(input: MachineHeartbeatInput): MachineHeartbeat {
  const heartbeat: MachineHeartbeat = {
    machineId: normalizeRequiredString(input.machineId, "machineId"),
    name: normalizeRequiredString(input.name, "name"),
    platform: normalizeRequiredString(input.platform, "platform"),
    arch: normalizeRequiredString(input.arch, "arch"),
    capabilities: normalizeCapabilityList(input.capabilities),
  };
  const connectorVersion = asOptionalTrimmedString(input.connectorVersion);
  if (connectorVersion) heartbeat.connectorVersion = connectorVersion;
  const nodeKind = normalizeMachineNodeKind(input.nodeKind);
  if (nodeKind) heartbeat.nodeKind = nodeKind;
  const telemetry = normalizeMachineTelemetry(input.telemetry);
  if (telemetry) heartbeat.telemetry = telemetry;
  const defaultWorkspacePath = normalizeDefaultWorkspacePath(input.defaultWorkspacePath);
  if (defaultWorkspacePath) heartbeat.defaultWorkspacePath = defaultWorkspacePath;
  return heartbeat;
}

/** Opt-in foreground agent.run events. Tool progress is intentionally not raw tool I/O. */
export type ConnectorRunStreamEvent =
  | { type: "text" | "reasoning"; content: string }
  | { type: "tool-call" | "tool-result" | "tool-error"; toolCallId: string; toolName: string };
