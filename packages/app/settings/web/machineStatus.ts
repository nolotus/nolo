export type MachineConnectionStatus = "connected" | "disconnected";
export type MachineAvailabilityStatus = "online" | "offline";
export type MachineNodeKind = "desktop" | "server" | "sandbox";

export type MachineResourceTelemetrySummary = {
  memoryCurrentBytes?: number;
  memoryMaxBytes?: number;
  loadAvg1m?: number;
};

export type MachineStatusSummary = {
  connectorStatus?: MachineConnectionStatus;
  status: MachineAvailabilityStatus;
  lastSeenAt: number;
  nodeKind?: MachineNodeKind;
  platform?: string;
  name?: string;
  capabilities?: string[];
  telemetry?: MachineResourceTelemetrySummary;
};

export const MACHINE_OFFLINE_AFTER_MS = 90_000;

export function projectMachineSummary<T extends MachineStatusSummary>(
  machine: T,
  now = Date.now()
): T {
  if (!Number.isFinite(machine.lastSeenAt) || machine.lastSeenAt <= 0) return machine;
  if (now - machine.lastSeenAt <= MACHINE_OFFLINE_AFTER_MS) return machine;
  return {
    ...machine,
    status: "offline",
    connectorStatus: "disconnected",
  };
}

export function inferMachineNodeKind(machine: {
  nodeKind?: MachineNodeKind;
  platform?: string;
  name?: string;
  capabilities?: string[];
}): MachineNodeKind {
  if (
    machine.nodeKind === "desktop" ||
    machine.nodeKind === "server" ||
    machine.nodeKind === "sandbox"
  ) {
    return machine.nodeKind;
  }
  const caps = new Set((machine.capabilities ?? []).map((c) => c.toLowerCase()));
  const name = (machine.name ?? "").toLowerCase();
  if (
    caps.has("sandbox") ||
    caps.has("docker-sandbox") ||
    name.includes("sandbox")
  ) {
    return "sandbox";
  }
  const plat = (machine.platform ?? "").toLowerCase();
  if (
    plat === "darwin" ||
    plat === "win32" ||
    caps.has("desktop-app") ||
    caps.has("browser")
  ) {
    return "desktop";
  }
  return "server";
}

function formatGiB(bytes: number): string {
  const gib = bytes / (1024 ** 3);
  return gib >= 10 ? `${gib.toFixed(0)}` : `${gib.toFixed(1)}`;
}

export function formatMachineTelemetry(
  telemetry?: MachineResourceTelemetrySummary,
): string | null {
  if (!telemetry) return null;
  const parts: string[] = [];
  if (
    typeof telemetry.memoryCurrentBytes === "number" &&
    typeof telemetry.memoryMaxBytes === "number" &&
    telemetry.memoryMaxBytes > 0
  ) {
    parts.push(
      `内存 ${formatGiB(telemetry.memoryCurrentBytes)} / ${formatGiB(telemetry.memoryMaxBytes)} GB`,
    );
  }
  if (typeof telemetry.loadAvg1m === "number" && Number.isFinite(telemetry.loadAvg1m)) {
    parts.push(`负载 ${telemetry.loadAvg1m.toFixed(2)}`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}
