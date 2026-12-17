// packages/agent-runtime/executionAudit.ts
//
// Provider-agnostic audit + billing model for execution backends.
//
// Why this exists: sbx (Docker Agentic Platform), Instabox, Cloudflare
// Containers, GCP Cloud Run jobs and Vultr all expose the same lifecycle
// (create → run → stop) but bill and report timing differently. Rather than one
// abstraction per provider, the run is described once here:
//
//   requestedAt → readyAt → finishedAt
//   bootMs = readyAt - requestedAt      (cold start, the number users feel)
//   runMs  = finishedAt - readyAt       (what the provider bills for)
//
// `source` is deliberately explicit: Docker's sbx has no usage API, so its cost
// is a local estimate and must never be presented as measured.

export type ExecutionBillingUnit =
  | "second"
  | "vcpu-second"
  | "gib-second"
  | "hour"
  | "free";

/**
 * How strong the isolation actually is. Declared per run so no surface can
 * present host execution as a "sandbox":
 *   none       → plain host process (today's macOS desktop path)
 *   seatbelt   → macOS sandbox-exec profile (best effort, deprecated by Apple)
 *   os-sandbox → Linux user namespaces + seccomp (linux-bubblewrap-v1)
 *   container  → container/VM boundary (Instabox, sbx, CF, Cloud Run, Vultr)
 */
export type ExecutionIsolation = "none" | "seatbelt" | "os-sandbox" | "container";

/** How a backend charges. Every provider maps onto exactly one of these. */
export type ExecutionBillingModel =
  | { kind: "free" }
  /** Fixed price per wall-clock second (e.g. a shape-priced sandbox). */
  | { kind: "per-second"; rateNanoUsd: string }
  /** CPU + memory priced separately, per second of runtime. */
  | {
      kind: "vcpu-gib-second";
      /**
       * vCPU in millionths (1_000_000 = 1 vCPU). Integer so that the smallest
       * real shapes stay exact: Cloudflare Containers runs 0.0625 vCPU, which a
       * thousandths field cannot express (62.5 milli).
       */
      vcpuMicro: number;
      /** GiB in millionths (500_000 = 0.5 GiB). */
      gibMicro: number;
      vcpuRateNanoUsd: string;
      gibRateNanoUsd: string;
    }
  /** Billed by the hour with per-hour rounding (typical VM). */
  | { kind: "per-hour"; rateNanoUsd: string };

export type ExecutionCost = {
  unit: ExecutionBillingUnit;
  /** Integer micro-units of `unit` (never a float). */
  quantityMicros: string;
  rateNanoUsd: string;
  /** Integer nanoUSD. */
  costNanoUsd: string;
  source: "provider-usage" | "local-estimate";
};

export type ExecutionAuditTimes = {
  /** When we asked the provider to create the workload. */
  requestedAt: number;
  /** When the workload became executable (cold start end). Absent = never ready. */
  readyAt?: number;
  /** When release/stop was confirmed. Absent = still running or unconfirmed. */
  finishedAt?: number;
};

export type ExecutionAuditTerminalStatus = "done" | "failed" | "cancelled";

/** 凭据解析/注入发生在哪一步。 */
export type CredentialAuditPhase = "resolve" | "inject";

/** 解析结果。失败必须也记一条——安全事件恰恰出现在这里。 */
export type CredentialAuditOutcome = "ok" | "denied" | "not_found" | "expired";

/**
 * 作用域或凭据形态标签：`local|user|space` 是作用域（D1），`oauth` 是凭据形态，
 * `unknown` 表示无法判定或不适用（不是第四个作用域）。
 */
export type CredentialAuditKind = "local" | "user" | "space" | "oauth" | "unknown";

/**
 * 一次凭据使用的审计条目（三条轨道共享的字段契约）。
 *
 * 硬规则：
 * - **只记 ref 与元数据**：任何字段都不得包含密钥值、Authorization 原文、cookie；
 * - **失败必记**：denied / not_found / expired 同样落一条；
 * - **每次 resolve 一条**，不是每次 run 一条；`callId` 留空即等价于「按 run 记账」；
 * - `inject` 阶段只在确实发生了注入时记录（用于区分「解析成功但没注入」）；
 * - `[]` 与缺省同义（都表示未使用凭据）。
 */
export type CredentialAuditEntry = {
  /** 规范句柄（原样记录；命名空间收敛未定稿前同时存 kind，避免解释歧义）。 */
  ref: string;
  kind: CredentialAuditKind;
  /** epoch ms。 */
  at: number;
  phase: CredentialAuditPhase;
  outcome: CredentialAuditOutcome;
  /** 谁发起（服务端可信身份，不接受客户端自报）。 */
  actorUserId?: string;
  /** 用途（新字段，命名空间收敛定稿后与 ref 一起定）。 */
  purpose?: string;
  /** 预留：审计粒度从「按 run」升级到「按调用」时填充。 */
  callId?: string;
  /** 注入目标（provider 名 / 域名），**绝不含密钥或 header 原文**。 */
  target?: string;
};

export type ExecutionAuditRecord = {
  runId: string;
  backendId: string;
  provider: string;
  /** Provider-side identity: sandbox name, machine id, container id. */
  externalId?: string;
  times: ExecutionAuditTimes;
  /** requestedAt → readyAt: the number that matters to a user waiting. */
  bootMs?: number;
  /** readyAt → finishedAt: the interval providers bill for. */
  runMs?: number;
  billingModel: ExecutionBillingModel;
  cost?: ExecutionCost;
  /** Measured isolation strength. Absent is treated as "none" by consumers. */
  isolation: ExecutionIsolation;
  /**
   * 本次 run 期间发生过的凭据使用。缺省 = 该 run 未使用凭据。
   * 消费者不认这个字段时必须忽略，不得因此排除记录（见 §10 的只加不换）。
   */
  credentialUses?: CredentialAuditEntry[];
  /**
   * Set when the LOCAL TIMING WINDOW is unknown (the run finished without ever
   * being observed ready). This is about observability, not about money:
   * `cost` may still be present, sourced from provider usage.
   * Consumers must not exclude such a record from billing sums; conversely, a
   * missing `cost` only means "0" when this field is absent as well AND
   * `finishedAt` is defined (an unfinished record has no cost yet, which is not
   * the same as costing nothing).
   */
  billingGap?: "no-ready-at";
  status: ExecutionAuditTerminalStatus | "running";
  errorCode?: string;
  cleanupStatus: "released" | "cleanup_pending" | "not-created";
};

/** Micro-units per one base unit. */
const MICROS_PER_UNIT = 1_000_000n;
/** Millionths of one billing unit (vCPU / GiB). Same scale, different subject. */
const UNIT_MICROS = 1_000_000n;

function toBigInt(value: string | number | bigint): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("non-finite billing input");
    return BigInt(Math.round(value));
  }
  if (!/^-?\d+$/.test(value)) throw new Error(`not an integer: ${value}`);
  return BigInt(value);
}

function toNonNegativeBigInt(value: string | number | bigint): bigint {
  const n = toBigInt(value);
  if (n < 0n) throw new Error(`negative billing rate: ${value}`);
  return n;
}

/** Ceiling division for positive bigints (no float, no silent truncation). */
function ceilDiv(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new Error("denominator must be positive");
  if (numerator <= 0n) return 0n;
  return (numerator + denominator - 1n) / denominator;
}

/**
 * Compute the billed cost for a duration under a given model.
 *
 * `elapsedMs` is the interval the provider bills (readyAt → finishedAt), not the
 * whole call. Rounding is always upward so a multi-provider total never
 * under-reports; per-hour and granular-second billing both round up.
 */
export function computeExecutionCost(args: {
  model: ExecutionBillingModel;
  elapsedMs: number;
  /** Provider-reported usage overrides the local estimate when present. */
  source?: ExecutionCost["source"];
}): ExecutionCost {
  const source = args.source ?? "local-estimate";
  const elapsedMs = Number.isFinite(args.elapsedMs)
    ? Math.max(0, Math.floor(args.elapsedMs))
    : 0;
  // Microseconds, exact.
  const durationMicros = BigInt(elapsedMs) * 1000n;

  const finish = (
    unit: ExecutionBillingUnit,
    quantityMicros: bigint,
    rateNanoUsd: bigint,
  ): ExecutionCost => ({
    unit,
    quantityMicros: quantityMicros.toString(),
    rateNanoUsd: rateNanoUsd.toString(),
    // rate is per whole unit; quantity is in micro-units.
    costNanoUsd: ceilDiv(quantityMicros * rateNanoUsd, MICROS_PER_UNIT).toString(),
    source,
  });

  switch (args.model.kind) {
    case "free":
      return {
        unit: "free",
        quantityMicros: durationMicros.toString(),
        rateNanoUsd: "0",
        costNanoUsd: "0",
        source,
      };
    case "per-second":
      return finish("second", durationMicros, toNonNegativeBigInt(args.model.rateNanoUsd));
    case "vcpu-gib-second": {
      const vcpuMicro = BigInt(
        Number.isFinite(args.model.vcpuMicro) ? Math.max(0, Math.round(args.model.vcpuMicro)) : 0,
      );
      const gibMicro = BigInt(
        Number.isFinite(args.model.gibMicro) ? Math.max(0, Math.round(args.model.gibMicro)) : 0,
      );
      const vcpuRate = toNonNegativeBigInt(args.model.vcpuRateNanoUsd);
      const gibRate = toNonNegativeBigInt(args.model.gibRateNanoUsd);
      // size = micro-seconds × millionths-of-a-unit → seconds scaled by 1e12.
      const denom = UNIT_MICROS * UNIT_MICROS;
      const vcpuCost = ceilDiv(
        durationMicros * vcpuMicro * vcpuRate,
        denom,
      );
      const gibCost = ceilDiv(
        durationMicros * gibMicro * gibRate,
        denom,
      );
      return {
        unit: "vcpu-second",
        // Quantity reported in vCPU-seconds (rounded up to a micro-unit).
        quantityMicros: ceilDiv(durationMicros * vcpuMicro, UNIT_MICROS).toString(),
        rateNanoUsd: vcpuRate.toString(),
        costNanoUsd: (vcpuCost + gibCost).toString(),
        source,
      };
    }
    case "per-hour": {
      const hoursMicro = ceilDiv(durationMicros, MICROS_PER_UNIT * 3600n) * MICROS_PER_UNIT;
      return finish("hour", hoursMicro, toNonNegativeBigInt(args.model.rateNanoUsd));
    }
  }
}

/**
 * Assemble the audit record. Times are kept separate on purpose: collapsing
 * them into a single "duration" is what makes cold starts invisible.
 */
export function buildExecutionAuditRecord(args: {
  runId: string;
  backendId: string;
  provider: string;
  externalId?: string;
  times: ExecutionAuditTimes;
  billingModel: ExecutionBillingModel;
  /** Isolation strength actually provided. Defaults to "none": never claim more. */
  isolation?: ExecutionIsolation;
  status: ExecutionAuditRecord["status"];
  errorCode?: string;
  cleanupStatus: ExecutionAuditRecord["cleanupStatus"];
  /** Only for providers that expose a usage API. */
  providerUsageMs?: number;
  /** 本次 run 观察到的凭据使用；不传或空数组都表示「未使用凭据」。 */
  credentialUses?: CredentialAuditEntry[];
}): ExecutionAuditRecord {
  const { requestedAt, readyAt, finishedAt } = args.times;
  const finiteRequestedAt = Number.isFinite(requestedAt) ? requestedAt : undefined;
  const finiteReadyAt = typeof readyAt === "number" && Number.isFinite(readyAt) ? readyAt : undefined;
  const finiteFinishedAt = typeof finishedAt === "number" && Number.isFinite(finishedAt) ? finishedAt : undefined;
  const bootMs = finiteReadyAt !== undefined && finiteRequestedAt !== undefined
    ? Math.max(0, finiteReadyAt - finiteRequestedAt)
    : undefined;
  const runMs = finiteReadyAt !== undefined && finiteFinishedAt !== undefined
    ? Math.max(0, finiteFinishedAt - finiteReadyAt)
    : undefined;

  // Provider-reported usage is billable even when we never observed readyAt
  // (a machine can be created and billed before its boot fails). Dropping it
  // would silently under-count, so provider usage wins over the local window.
  const finiteProviderUsageMs =
    typeof args.providerUsageMs === "number" && Number.isFinite(args.providerUsageMs)
      ? args.providerUsageMs
      : undefined;
  const billableMs = finiteProviderUsageMs ?? runMs;
  const cost = billableMs === undefined
    ? undefined
    : computeExecutionCost({
        model: args.billingModel,
        elapsedMs: billableMs,
        ...(finiteProviderUsageMs !== undefined ? { source: "provider-usage" as const } : {}),
      });

  // The gap is about the local window, not about money: an execution can finish
  // without ever being observed ready, in which case bootMs/runMs are unknown
  // even when the provider reported billable usage.
  const billingGap = args.times.readyAt === undefined && args.times.finishedAt !== undefined
    ? ("no-ready-at" as const)
    : undefined;

  return {
    runId: args.runId,
    backendId: args.backendId,
    provider: args.provider,
    ...(args.externalId ? { externalId: args.externalId } : {}),
    times: args.times,
    ...(bootMs !== undefined ? { bootMs } : {}),
    ...(runMs !== undefined ? { runMs } : {}),
    billingModel: args.billingModel,
    ...(cost ? { cost } : {}),
    // Conservative default: a caller that forgets to declare isolation gets
    // "none", never an implied sandbox.
    isolation: args.isolation ?? "none",
    ...(billingGap ? { billingGap } : {}),
    status: args.status,
    ...(args.errorCode ? { errorCode: args.errorCode } : {}),
    cleanupStatus: args.cleanupStatus,
    // 只在真有记录时写这个字段：`[]` 与缺省同义，不制造「记过账但为空」的二义。
    ...(args.credentialUses?.length ? { credentialUses: args.credentialUses } : {}),
  };
}

/** NanoUSD → a human string for logs/dashboards (never used for storage). */
export function formatNanoUsd(nanoUsd: string): string {
  const n = toBigInt(nanoUsd);
  const sign = n < 0n ? "-" : "";
  const abs = n < 0n ? -n : n;
  const whole = abs / 1_000_000_000n;
  const frac = (abs % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return `${sign}$${whole.toString()}${frac ? `.${frac}` : ""}`;
}
