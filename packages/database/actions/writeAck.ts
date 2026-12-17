// 文件路径: database/actions/writeAck.ts
//
// 单条写入的「服务端确认（ACK）」注册表（A2-Thin 单 home 权威版本）。
//
// 复用而不是另建协议：注册进来的 Promise 就是 scheduleWriteReplication
// 里那一次 POST /database/write/ 的响应（noloWriteRequest → response.ok）。

import { normalizeServerOrigin } from "core/serverOrigin";
import { normalizeKnownServerOrigin } from "database/config";

export const DEFAULT_WRITE_ACK_TIMEOUT_MS = 1500;

const ACK_ENTRY_RETENTION_MS = 10_000;
const ACK_ENTRY_MAX = 256;

export type WriteAckOutcomeStatus =
  | "acked"
  | "failed"
  | "not-replicated"
  | "aborted"
  | "pending"
  | "unknown";

export type WriteAckWaitTarget =
  | "run-target"
  | "primary-fallback"
  | "primary"
  | "none";

export interface WriteAckWaitResult {
  outcome: { status: WriteAckOutcomeStatus };
  timedOut: boolean;
  waitedMs: number;
  waitTarget: WriteAckWaitTarget;
}

export const replicationTargetKey = (server: unknown): string =>
  normalizeKnownServerOrigin(server) ?? normalizeServerOrigin(server);

export interface WriteReplicationAckHandle {
  servers: string[];
  primary: Promise<boolean>;
  targets: Map<string, Promise<boolean>>;
}

interface WriteAckEntry {
  promise: Promise<WriteAckOutcomeStatus>;
  status: WriteAckOutcomeStatus;
  settle: (status: WriteAckOutcomeStatus) => void;
  settledAt: number | null;
  servers: string[];
  primaryTargetKey: string | null;
  planRegistered: boolean;
  targetAcks: Map<string, Promise<WriteAckOutcomeStatus>>;
}

const ackEntries = new Map<string, WriteAckEntry>();

const nowMs = (): number =>
  typeof performance !== "undefined" ? performance.now() : Date.now();

const sweepAckEntries = (): void => {
  const wallClock = Date.now();
  for (const [key, entry] of ackEntries) {
    if (
      entry.settledAt !== null &&
      wallClock - entry.settledAt > ACK_ENTRY_RETENTION_MS
    ) {
      ackEntries.delete(key);
    }
  }
  while (ackEntries.size > ACK_ENTRY_MAX) {
    const oldest = ackEntries.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    ackEntries.delete(oldest);
  }
};

const isReplicationAckHandle = (
  value: unknown
): value is WriteReplicationAckHandle => {
  if (!value || typeof value !== "object") return false;
  const handle = value as Partial<WriteReplicationAckHandle>;
  return typeof handle.primary?.then === "function" && Array.isArray(handle.servers);
};

const asAckStatus = (
  ack: Promise<boolean>
): Promise<WriteAckOutcomeStatus> =>
  ack.then(
    (ok) => (ok ? "acked" : "failed"),
    () => "failed"
  );

export interface PendingWriteAck {
  settleWithReplication: (
    replication:
      | Promise<boolean>
      | WriteReplicationAckHandle
      | null
      | undefined
  ) => void;
  markNotReplicated: () => void;
  markAborted: () => void;
}

/**
 * 为一次写入登记待确认槽位（必须在 writeAction 第一个 await 之前调用）。
 */
export const beginWriteAck = (dbKey: string): PendingWriteAck => {
  let resolveOutcome: (status: WriteAckOutcomeStatus) => void = () => {};
  const promise = new Promise<WriteAckOutcomeStatus>((resolve) => {
    resolveOutcome = resolve;
  });
  const entry: WriteAckEntry = {
    promise,
    status: "pending",
    settledAt: null,
    servers: [],
    primaryTargetKey: null,
    planRegistered: false,
    targetAcks: new Map(),
    settle: (status) => {
      if (entry.settledAt !== null) return;
      entry.status = status;
      entry.settledAt = Date.now();
      resolveOutcome(status);
    },
  };
  ackEntries.delete(dbKey);
  ackEntries.set(dbKey, entry);
  sweepAckEntries();

  return {
    settleWithReplication: (replication) => {
      if (isReplicationAckHandle(replication)) {
        entry.planRegistered = true;
        entry.servers = [...replication.servers];
        const primaryKey = replicationTargetKey(replication.servers[0]) || null;
        entry.primaryTargetKey = primaryKey;
        const primaryStatus = asAckStatus(replication.primary);
        if (replication.targets instanceof Map && replication.targets.size > 0) {
          for (const [key, ack] of replication.targets) {
            entry.targetAcks.set(key, asAckStatus(ack));
          }
        } else if (primaryKey) {
          entry.targetAcks.set(primaryKey, primaryStatus);
        }
        void primaryStatus.then((status) => entry.settle(status));
        return;
      }
      if (
        replication &&
        typeof (replication as Promise<boolean>).then === "function"
      ) {
        void asAckStatus(replication as Promise<boolean>).then((status) =>
          entry.settle(status)
        );
        return;
      }
      entry.settle("not-replicated");
    },
    markNotReplicated: () => entry.settle("not-replicated"),
    markAborted: () => entry.settle("aborted"),
  };
};

export const waitForWriteAck = async (
  dbKey: string,
  options: { timeoutMs?: number; targetServer?: string | null } = {}
): Promise<WriteAckWaitResult> => {
  const timeoutMs =
    typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs)
      ? Math.min(300_000, Math.max(0, Math.floor(options.timeoutMs)))
      : DEFAULT_WRITE_ACK_TIMEOUT_MS;
  const entry = ackEntries.get(dbKey);
  if (!entry) {
    return {
      outcome: { status: "unknown" },
      timedOut: false,
      waitedMs: 0,
      waitTarget: "none",
    };
  }

  const targetKey = replicationTargetKey(options.targetServer);
  let ack = entry.promise;
  let waitTarget: WriteAckWaitTarget = "primary";
  if (targetKey) {
    const targetAck = entry.targetAcks.get(targetKey);
    if (targetAck) {
      ack = targetAck;
      waitTarget = "run-target";
    } else if (entry.planRegistered) {
      waitTarget = "primary-fallback";
      console.warn(
        `[WriteAck] run target ${targetKey} is not in this write's replication plan [${entry.servers.join(
          ", "
        )}] for ${dbKey}; waiting on primary ${
          entry.primaryTargetKey ?? "unknown"
        } instead`
      );
    }
  }

  const startedAt = nowMs();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const raced = await Promise.race<WriteAckOutcomeStatus | null>([
    ack,
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    }),
  ]);
  if (timer !== undefined) clearTimeout(timer);

  const waitedMs = nowMs() - startedAt;
  if (raced === null) {
    return {
      outcome: { status: "pending" },
      timedOut: true,
      waitedMs,
      waitTarget,
    };
  }
  return { outcome: { status: raced }, timedOut: false, waitedMs, waitTarget };
};

/** Capture the pending primary ACK for this write, even if the registry slot is later replaced. */
export const capturePendingWriteAck = (dbKey: string) => {
  const entry = ackEntries.get(dbKey);
  if (!entry || entry.status !== "pending") return undefined;
  return {
    get status() { return entry.status; },
    outcome: entry.promise,
  };
};

export const __getPendingWriteAckCount = (): number => ackEntries.size;

export const __peekWriteAck = (
  dbKey: string
):
  | {
      registered: true;
      settled: boolean;
      planRegistered: boolean;
      servers: string[];
      targetKeys: string[];
    }
  | null => {
  const entry = ackEntries.get(dbKey);
  if (!entry) return null;
  return {
    registered: true,
    settled: entry.settledAt !== null,
    planRegistered: entry.planRegistered,
    servers: [...entry.servers],
    targetKeys: [...entry.targetAcks.keys()],
  };
};
