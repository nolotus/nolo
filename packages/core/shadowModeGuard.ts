/**
 * Wave 7/8/9 — External Side-Effect Air-Gap for Shadow / Overlay Mode (`NOLO_SHADOW_MODE=1`)
 *
 * When `alpha` runs against a read-only `main` snapshot + Copy-on-Write overlay,
 * real production user records exist in memory. Any outbound real-world side effect
 * (email, billing charge, webhook, external notification, remote git push,
 * remote R2/S3 mutations, or background cron/automation schedulers) MUST be
 * physically intercepted and routed into a bounded local audit sink so zero real
 * users are ever contacted, billed, or mutated.
 */

export type ExternalSideEffectChannel =
  | "email"
  | "billing-charge"
  | "webhook"
  | "notification"
  | "git-push"
  | "outbound-http"
  | "object-storage-write"
  | "scheduler";

export interface ShadowSideEffectAuditEntry {
  timestamp: string;
  channel: ExternalSideEffectChannel;
  target: string;
  summary: string;
}

export type ShadowGuardResult =
  | { blocked: false }
  | {
      blocked: true;
      reason: "shadow_mode_sink";
      auditEntry: ShadowSideEffectAuditEntry;
    };

const MAX_AUDIT_ENTRIES = 512;
const auditSink: ShadowSideEffectAuditEntry[] = [];

export function isShadowModeEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = env.NOLO_SHADOW_MODE?.trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

export function guardExternalSideEffect(
  params: {
    channel: ExternalSideEffectChannel;
    target: string;
    summary: string;
  },
  env: Record<string, string | undefined> = process.env,
): ShadowGuardResult {
  if (!isShadowModeEnabled(env)) {
    return { blocked: false };
  }

  const auditEntry: ShadowSideEffectAuditEntry = {
    timestamp: new Date().toISOString(),
    channel: params.channel,
    target: params.target,
    summary: params.summary,
  };
  auditSink.push(auditEntry);
  if (auditSink.length > MAX_AUDIT_ENTRIES) {
    auditSink.splice(0, auditSink.length - MAX_AUDIT_ENTRIES);
  }
  return {
    blocked: true,
    reason: "shadow_mode_sink",
    auditEntry,
  };
}

export function getShadowModeAuditLog(): readonly ShadowSideEffectAuditEntry[] {
  return [...auditSink];
}

export function clearShadowModeAuditLogForTest(): void {
  auditSink.length = 0;
}
