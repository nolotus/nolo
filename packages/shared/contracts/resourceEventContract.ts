/** Bounded table event payload; execution state belongs to Scheduler/Receipt/AgentThread. */
export const TABLE_RESOURCE_EVENT_TYPES = ["row_created", "row_updated", "row_deleted"] as const;
export type TableResourceEventType = (typeof TABLE_RESOURCE_EVENT_TYPES)[number];
export const RESOURCE_EVENT_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_RESOURCE_EVENT_DEPTH = 3;

export interface ResourceEventRecord {
  ownerId: string;
  tableId: string;
  rowId: string;
  kind: TableResourceEventType;
  automationId: string;
  /** Fingerprint of the matched subscription, not a copy of its condition value. */
  subscriptions: string[];
  expiresAt: number;
  /** Ordered ancestry, passed through the existing run dialog. */
  ancestors: string[];
}

export const APP_AUTOMATION_CAPABILITIES = ["run", "status"] as const;
export type AppAutomationCapability = (typeof APP_AUTOMATION_CAPABILITIES)[number];

/**
 * Explicit, server-enforced binding from a Managed App alias to an existing
 * AgentAutomation record. Does not create a new AppAutomation DB or allow
 * Apps to create/modify schedules or raise budgets.
 */
export interface AppAutomationBinding {
  alias: string;
  automationId: string;
  ownerUserId: string;
  spaceId?: string;
  allowedCapabilities: ReadonlyArray<AppAutomationCapability>;
  /** Optional per-app-binding rate limit window. */
  maxRunsPerWindow?: number;
  windowMs?: number;
}

export interface AppAutomationRunOptions {
  idempotencyKey?: string;
  correlationId?: string;
  causationId?: string;
}

export interface AppAutomationRunResult {
  alias: string;
  automationId: string;
  runId: string;
  dialogId: string;
  dialogKey: string;
  spaceId?: string;
  status: string;
  idempotentReplay: boolean;
  subjectRefs: Array<{ kind: string; id: string; role?: string }>;
  executionPromise?: Promise<void>;
}

export interface AppAutomationStatusResult {
  alias: string;
  automationId: string;
  title: string;
  status: "active" | "paused" | "cancelled" | "completed";
  runStatus: "idle" | "running" | "done" | "failed";
  runCount: number;
  lastRunAt?: number;
  lastRunThreadId?: string;
  lastRunError?: string;
  nextWakeAt?: number;
  subjectRefs: Array<{ kind: string; id: string; role?: string }>;
}

export interface AppAutomationHandle {
  readonly alias: string;
  run(options?: AppAutomationRunOptions): Promise<AppAutomationRunResult>;
  getStatus(): Promise<AppAutomationStatusResult>;
}
