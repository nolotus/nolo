/**
 * 本地自动上下文压缩的结构化可观测日志（JSONL）与纯聚合报告。
 *
 * 设计边界：
 * - 只落数字、枚举、模型/provider 名与 dialogId，绝不含任何用户消息、摘要正文或工具输出。
 * - 全程 fail-open：目录创建/写盘失败静默返回 false，绝不阻塞或影响压缩主流程。
 * - 默认路径遵守 `NOLO_HOME`（经 `resolveNoloStateDir("telemetry")` → `$NOLO_HOME/telemetry/compaction.jsonl`）；
 *   在测试环境（NODE_ENV/BUN_ENV=test）未显式给 `logFile`、`NOLO_COMPACTION_LOG_FILE` 或 `NOLO_HOME` 时
 *   返回 null，防止单元测试污染开发者真实 `~/.nolo`。
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveNoloStateDir } from "./noloStateDir";

export const COMPACTION_TELEMETRY_SCHEMA_VERSION = 1;
/** 自动压缩硬超时为 60s；>= 45s 视为逼近超时预算。 */
export const NEAR_TIMEOUT_THRESHOLD_MS = 45_000;

export type CompactionTelemetryOutcome =
  | "success"
  | "empty"
  | "truncated"
  | "timeout"
  | "provider-error"
  | "aborted"
  | "blocked"
  | "unsafe-projection";

export type CompactionTelemetryTrigger =
  | "real-usage"
  | "estimate"
  | "invalid-summary"
  | "item-limit"
  | "budget-rescue"
  | "manual"
  | "unknown";

export type CompactionTelemetryRecord = {
  schemaVersion: 1;
  ts: string;
  dialogId: string;
  outcome: CompactionTelemetryOutcome;
  trigger: CompactionTelemetryTrigger;
  attempts: number | null;
  model: string | null;
  provider: string | null;
  contextWindow: number;
  triggerPromptTokens: number | null;
  realUsageRatio: number | null;
  estimatedTokens: number | null;
  elapsedMs: number | null;
  primaryElapsedMs: number | null;
  saveElapsedMs: number | null;
  summaryInputTokens: number | null;
  summaryInputCapTokens: number | null;
  summaryExpandedMessages: number | null;
  summaryOmittedMessages: number | null;
  pendingMessageCount: number | null;
  compressedCount: number | null;
  retainedCount: number | null;
  compressedTokens: number | null;
  newSummaryTokens: number | null;
  residentReductionTokens: number | null;
  beforeProjectedTokens: number | null;
  afterProjectedTokens: number | null;
  finishReason: string | null;
  // --- P0 扩展归因与质量观测字段（全部可选/可空，向后兼容旧 schemaVersion=1 JSONL） ---
  /** 压缩入口模式：local-auto（本地自动）或 cli-manual（CLI /compact 手动）。 */
  mode?: "local-auto" | "cli-manual" | null;
  /** 摘要执行通道：platform（平台托管）或 current（当前对话模型）。 */
  route?: "platform" | "current" | null;
  /** outcome=blocked 时的具体阻断原因（no-budget / no-safe-group / ...）。 */
  blockedReason?: string | null;
  /** 压缩前旧摘要估算 token（用于诊断 no-budget 是否由旧摘要膨胀引起）。 */
  previousSummaryTokens?: number | null;
  /** 注入摘要请求的文件操作条数（不含路径正文）。 */
  fileOpsCount?: number | null;
  /** trigger=invalid-summary 时的失效分类（hash-mismatch / anchor-not-found / ...）。 */
  invalidationReason?: string | null;
  /** hash-mismatch 时 16 段指纹 diff 原因（segment_hash_changed / count_changed / ...）。 */
  segmentDiffReason?: string | null;
  /** 摘要 LLM 真实消耗 input tokens（来自 provider usage，缺失为 null，绝不造 0）。 */
  summaryLlmInputTokens?: number | null;
  /** 摘要 LLM 真实消耗 output tokens（来自 provider usage，缺失为 null，绝不造 0）。 */
  summaryLlmOutputTokens?: number | null;
  /** 结构自检：命中的三段必填标题数（0..3）。 */
  qualitySectionsPresent?: number | null;
  /** 结构自检：命中的关键事实槽位数（0..5）。 */
  qualitySlotsPresent?: number | null;
  /** 结构自检：增量压缩时「原始目标」是否保留（首次压缩为 null）。 */
  qualityOriginalGoalPreserved?: boolean | null;
  /** 结构自检：待压缩消息中去重后的 write/edit 文件路径总数。 */
  qualityWrittenPathsTotal?: number | null;
  /** 结构自检：上述 write/edit 路径在新摘要中原文命中的条数。 */
  qualityWrittenPathsCovered?: number | null;
};


/** 压缩后下一轮（T+1）provider 真实响应的回填观测记录（append-only，绝不改写历史行）。 */
export type PostCompactionTurnTelemetryRecord = {
  schemaVersion: 1;
  kind: "post-compaction";
  ts: string;
  dialogId: string;
  model: string | null;
  triggerPromptTokens: number | null;
  nextPromptTokens: number;
  nextCacheReadTokens: number | null;
  nextCacheReadRatio: number | null;
  actualTokenDrop: number | null;
  estimatedReductionTokens: number | null;
  /** |actualTokenDrop - estimatedReductionTokens| / triggerPromptTokens */
  dropErrorRatio: number | null;
};

export type PostCompactionSummary = {
  samples: number;
  avgActualTokenDrop: number | null;
  avgNextCacheReadRatio: number | null;
  /** 压缩成功但 T+1 真实 prompt_tokens 不降反升的异常样本数（目标：0）。 */
  regressionsCount: number;
  /** 平均估算误差百分比（|actual - est| / triggerPromptTokens * 100；目标：<= 15%）。 */
  avgDropErrorPct: number | null;
};

export type CompactionTelemetryWriteOptions = {
  logFile?: string;
  /** 仅用于测试或离线工具强制解析默认路径（跳过 test 环境保护）。 */
  allowDefaultInTest?: boolean;
};

const VALID_OUTCOMES = new Set<CompactionTelemetryOutcome>([
  "success",
  "empty",
  "truncated",
  "timeout",
  "provider-error",
  "aborted",
  "blocked",
  "unsafe-projection",
]);

function isTestEnvironment(): boolean {
  if (typeof process === "undefined") return false;
  return process.env?.NODE_ENV === "test" || process.env?.BUN_ENV === "test";
}

export function resolveCompactionTelemetryLogPath(
  opts?: CompactionTelemetryWriteOptions,
): string | null {
  if (typeof process !== "undefined" && process.env?.NOLO_COMPACTION_LOG_DISABLE === "1") {
    return null;
  }
  const explicit = opts?.logFile?.trim();
  if (explicit) return explicit;
  const envFile = typeof process !== "undefined" ? process.env?.NOLO_COMPACTION_LOG_FILE?.trim() : undefined;
  if (envFile) return envFile;
  const noloHome = typeof process !== "undefined" ? process.env?.NOLO_HOME?.trim() : undefined;
  if (isTestEnvironment() && !noloHome && !opts?.allowDefaultInTest) {
    return null;
  }
  return join(resolveNoloStateDir("telemetry"), "compaction.jsonl");
}

function appendJsonlRecord(
  record: CompactionTelemetryRecord | PostCompactionTurnTelemetryRecord,
  opts?: CompactionTelemetryWriteOptions,
): boolean {
  const file = resolveCompactionTelemetryLogPath(opts);
  if (!file) return false;
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, JSON.stringify(record) + "\n", "utf8");
    return true;
  } catch {
    return false;
  }
}

export function appendCompactionTelemetryRecord(
  record: CompactionTelemetryRecord,
  opts?: CompactionTelemetryWriteOptions,
): boolean {
  return appendJsonlRecord(record, opts);
}

export function appendPostCompactionTurnRecord(
  record: PostCompactionTurnTelemetryRecord,
  opts?: CompactionTelemetryWriteOptions,
): boolean {
  return appendJsonlRecord(record, opts);
}

const optFiniteNum = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

const optNonNegativeNum = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;

const optUnitRatio = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1 ? v : null;

const optStr = (v: unknown): string | null =>
  typeof v === "string" && v.length > 0 ? v : null;

const optBool = (v: unknown): boolean | null =>
  typeof v === "boolean" ? v : null;

const optRoute = (v: unknown): "platform" | "current" | null =>
  v === "platform" || v === "current" ? v : null;

const optMode = (v: unknown): "local-auto" | "cli-manual" | null =>
  v === "local-auto" || v === "cli-manual" ? v : null;

export function parseCompactionTelemetryJsonl(raw: string): {
  records: CompactionTelemetryRecord[];
  postCompactionRecords: PostCompactionTurnTelemetryRecord[];
  malformedLines: number;
} {
  const records: CompactionTelemetryRecord[] = [];
  const postCompactionRecords: PostCompactionTurnTelemetryRecord[] = [];
  let malformedLines = 0;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      if (
        obj &&
        typeof obj === "object" &&
        obj.schemaVersion === COMPACTION_TELEMETRY_SCHEMA_VERSION &&
        obj.kind === "post-compaction"
      ) {
        const nextPromptTokens = optFiniteNum(obj.nextPromptTokens);
        if (
          typeof obj.ts === "string" &&
          typeof obj.dialogId === "string" &&
          nextPromptTokens !== null &&
          nextPromptTokens > 0
        ) {
          postCompactionRecords.push({
            schemaVersion: 1,
            kind: "post-compaction",
            ts: obj.ts,
            dialogId: obj.dialogId,
            model: optStr(obj.model),
            triggerPromptTokens: optNonNegativeNum(obj.triggerPromptTokens),
            nextPromptTokens,
            nextCacheReadTokens: optNonNegativeNum(obj.nextCacheReadTokens),
            nextCacheReadRatio: optUnitRatio(obj.nextCacheReadRatio),
            actualTokenDrop: optFiniteNum(obj.actualTokenDrop),
            estimatedReductionTokens: optFiniteNum(obj.estimatedReductionTokens),
            dropErrorRatio: optNonNegativeNum(obj.dropErrorRatio),
          });
        } else {
          malformedLines++;
        }
        continue;
      }
      if (
        !obj ||
        typeof obj !== "object" ||
        obj.schemaVersion !== COMPACTION_TELEMETRY_SCHEMA_VERSION ||
        typeof obj.ts !== "string" ||
        typeof obj.dialogId !== "string" ||
        !VALID_OUTCOMES.has(obj.outcome as CompactionTelemetryOutcome) ||
        typeof obj.contextWindow !== "number" ||
        !Number.isFinite(obj.contextWindow) ||
        obj.contextWindow <= 0
      ) {
        malformedLines++;
        continue;
      }
      records.push({
        schemaVersion: 1,
        ts: obj.ts,
        dialogId: obj.dialogId,
        outcome: obj.outcome as CompactionTelemetryOutcome,
        trigger: (typeof obj.trigger === "string" ? obj.trigger : "unknown") as CompactionTelemetryTrigger,
        attempts: optNonNegativeNum(obj.attempts),
        model: optStr(obj.model),
        provider: optStr(obj.provider),
        contextWindow: obj.contextWindow,
        triggerPromptTokens: optNonNegativeNum(obj.triggerPromptTokens),
        realUsageRatio: optUnitRatio(obj.realUsageRatio),
        estimatedTokens: optNonNegativeNum(obj.estimatedTokens),
        elapsedMs: optNonNegativeNum(obj.elapsedMs),
        primaryElapsedMs: optNonNegativeNum(obj.primaryElapsedMs),
        saveElapsedMs: optNonNegativeNum(obj.saveElapsedMs),
        summaryInputTokens: optFiniteNum(obj.summaryInputTokens),
        summaryInputCapTokens: optFiniteNum(obj.summaryInputCapTokens),
        summaryExpandedMessages: optFiniteNum(obj.summaryExpandedMessages),
        summaryOmittedMessages: optFiniteNum(obj.summaryOmittedMessages),
        pendingMessageCount: optFiniteNum(obj.pendingMessageCount),
        compressedCount: optFiniteNum(obj.compressedCount),
        retainedCount: optFiniteNum(obj.retainedCount),
        compressedTokens: optFiniteNum(obj.compressedTokens),
        newSummaryTokens: optFiniteNum(obj.newSummaryTokens),
        residentReductionTokens: optFiniteNum(obj.residentReductionTokens),
        beforeProjectedTokens: optFiniteNum(obj.beforeProjectedTokens),
        afterProjectedTokens: optFiniteNum(obj.afterProjectedTokens),
        finishReason: optStr(obj.finishReason),
        mode: optMode(obj.mode),
        route: optRoute(obj.route),
        blockedReason: optStr(obj.blockedReason),
        previousSummaryTokens: optFiniteNum(obj.previousSummaryTokens),
        fileOpsCount: optFiniteNum(obj.fileOpsCount),
        invalidationReason: optStr(obj.invalidationReason),
        segmentDiffReason: optStr(obj.segmentDiffReason),
        summaryLlmInputTokens: optFiniteNum(obj.summaryLlmInputTokens),
        summaryLlmOutputTokens: optFiniteNum(obj.summaryLlmOutputTokens),
        qualitySectionsPresent: optFiniteNum(obj.qualitySectionsPresent),
        qualitySlotsPresent: optFiniteNum(obj.qualitySlotsPresent),
        qualityOriginalGoalPreserved: optBool(obj.qualityOriginalGoalPreserved),
        qualityWrittenPathsTotal: optFiniteNum(obj.qualityWrittenPathsTotal),
        qualityWrittenPathsCovered: optFiniteNum(obj.qualityWrittenPathsCovered),
      });
    } catch {
      malformedLines++;
    }
  }
  return { records, postCompactionRecords, malformedLines };
}

export type PromptTokenBucketLabel =
  | "<120k"
  | "120k-200k"
  | "200k-300k"
  | ">=300k"
  | "no-telemetry";

const BUCKET_ORDER: readonly PromptTokenBucketLabel[] = [
  "<120k",
  "120k-200k",
  "200k-300k",
  ">=300k",
  "no-telemetry",
];

function classifyPromptBucket(promptTokens: number | null): PromptTokenBucketLabel {
  if (promptTokens === null || promptTokens <= 0) return "no-telemetry";
  if (promptTokens < 120_000) return "<120k";
  if (promptTokens < 200_000) return "120k-200k";
  if (promptTokens < 300_000) return "200k-300k";
  return ">=300k";
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[idx]!;
}

function average(values: number[]): number | null {
  if (values.length === 0) return null;
  return Math.round(values.reduce((sum, n) => sum + n, 0) / values.length);
}

function averageDecimal(values: number[], digits = 2): number | null {
  if (values.length === 0) return null;
  const avg = values.reduce((sum, n) => sum + n, 0) / values.length;
  return Number(avg.toFixed(digits));
}

export type CompactionBucketSummary = {
  label: string;
  total: number;
  successCount: number;
  failureCount: number;
  truncatedCount: number;
  omittedEvents: number;
  totalOmittedMessages: number;
  omittedRate: number;
  nearTimeoutCount: number;
  avgElapsedMs: number | null;
  p95ElapsedMs: number | null;
  avgResidentReductionTokens: number | null;
  avgTriggerPromptTokens: number | null;
  /** 本地估算 / provider 真实 prompt_tokens 的中位漂移比（1.00 = 精准）。 */
  p50DriftRatio: number | null;
  p95DriftRatio: number | null;
  /** 平均回本轮数：summaryLlmInputTokens / residentReductionTokens（越小越划算）。 */
  avgPaybackTurns: number | null;
  /** 三段标题齐全率（0..1）；无质量观测样本时为 null。 */
  structureComplianceRate: number | null;
  /** 写/改文件路径在摘要中的总召回率（0..1）；无写/改样本时为 null。 */
  writtenPathsRecallRate: number | null;
};

export type CompactionAuditSample = {
  dialogId: string;
  ts: string;
  model: string | null;
  outcome: CompactionTelemetryOutcome;
  triggerPromptTokens: number | null;
  summaryOmittedMessages: number | null;
  elapsedMs: number | null;
  reason: string;
};

export type CompactionTelemetrySummary = {
  total: number;
  successCount: number;
  failureCount: number;
  truncatedCount: number;
  blockedByReason: Record<string, number>;
  invalidatedByReason: Record<string, number>;
  buckets: CompactionBucketSummary[];
  byModel: CompactionBucketSummary[];
  auditSamples: CompactionAuditSample[];
  postCompaction: PostCompactionSummary;
};

function aggregateGroup(
  label: string,
  items: CompactionTelemetryRecord[],
): CompactionBucketSummary {
  const total = items.length;
  const succeeded = items.filter((r) => r.outcome === "success");
  const successCount = succeeded.length;
  const failureCount = total - successCount;
  const truncatedCount = items.filter((r) => r.outcome === "truncated").length;
  // 仅在 outcome=success 时计入「摘要省略率」，避免把 blocked/失败行里
  // 未产出摘要的请求装载计数混入摘要有损率。
  const omittedEvents = succeeded.filter(
    (r) => typeof r.summaryOmittedMessages === "number" && r.summaryOmittedMessages > 0,
  ).length;
  const totalOmittedMessages = succeeded.reduce(
    (sum, r) => sum + (r.summaryOmittedMessages && r.summaryOmittedMessages > 0 ? r.summaryOmittedMessages : 0),
    0,
  );
  const elapsed = items
    .map((r) => r.elapsedMs)
    .filter((n): n is number => typeof n === "number" && Number.isFinite(n));
  const nearTimeoutCount = elapsed.filter((ms) => ms >= NEAR_TIMEOUT_THRESHOLD_MS).length;
  const reductions = succeeded
    .map((r) => r.residentReductionTokens)
    .filter((n): n is number => typeof n === "number" && Number.isFinite(n));
  const triggerTokens = items
    .map((r) => r.triggerPromptTokens)
    .filter((n): n is number => typeof n === "number" && Number.isFinite(n) && n > 0);
  const driftRatios = items
    .filter(
      (r) =>
        typeof r.estimatedTokens === "number" &&
        Number.isFinite(r.estimatedTokens) &&
        r.estimatedTokens > 0 &&
        typeof r.triggerPromptTokens === "number" &&
        Number.isFinite(r.triggerPromptTokens) &&
        r.triggerPromptTokens > 0,
    )
    .map((r) => Number((r.estimatedTokens! / r.triggerPromptTokens!).toFixed(3)));
  const paybackTurns = succeeded
    .filter(
      (r) =>
        typeof r.summaryLlmInputTokens === "number" &&
        Number.isFinite(r.summaryLlmInputTokens) &&
        r.summaryLlmInputTokens > 0 &&
        typeof r.residentReductionTokens === "number" &&
        Number.isFinite(r.residentReductionTokens) &&
        r.residentReductionTokens > 0,
    )
    .map((r) => r.summaryLlmInputTokens! / r.residentReductionTokens!);

  const qualityChecked = succeeded.filter(
    (r) => typeof r.qualitySectionsPresent === "number" && Number.isFinite(r.qualitySectionsPresent),
  );
  const structureComplianceRate =
    qualityChecked.length > 0
      ? Number(
          (
            qualityChecked.filter((r) => r.qualitySectionsPresent === 3).length /
            qualityChecked.length
          ).toFixed(4),
        )
      : null;

  let writtenTotal = 0;
  let writtenCovered = 0;
  for (const r of succeeded) {
    if (
      typeof r.qualityWrittenPathsTotal === "number" &&
      r.qualityWrittenPathsTotal > 0 &&
      typeof r.qualityWrittenPathsCovered === "number" &&
      r.qualityWrittenPathsCovered >= 0
    ) {
      writtenTotal += r.qualityWrittenPathsTotal;
      writtenCovered += Math.min(r.qualityWrittenPathsCovered, r.qualityWrittenPathsTotal);
    }
  }
  const writtenPathsRecallRate =
    writtenTotal > 0 ? Number((writtenCovered / writtenTotal).toFixed(4)) : null;

  const p50Drift = percentile(driftRatios, 0.5);
  const p95Drift = percentile(driftRatios, 0.95);

  return {
    label,
    total,
    successCount,
    failureCount,
    truncatedCount,
    omittedEvents,
    totalOmittedMessages,
    omittedRate: successCount > 0 ? Number((omittedEvents / successCount).toFixed(4)) : 0,
    nearTimeoutCount,
    avgElapsedMs: average(elapsed),
    p95ElapsedMs: percentile(elapsed, 0.95),
    avgResidentReductionTokens: average(reductions),
    avgTriggerPromptTokens: average(triggerTokens),
    p50DriftRatio: p50Drift !== null ? Number(p50Drift.toFixed(2)) : null,
    p95DriftRatio: p95Drift !== null ? Number(p95Drift.toFixed(2)) : null,
    avgPaybackTurns: averageDecimal(paybackTurns, 2),
    structureComplianceRate,
    writtenPathsRecallRate,
  };
}

function auditPriority(r: CompactionTelemetryRecord): { score: number; reason: string } {
  const reasons: string[] = [];
  let score = 0;
  if (r.outcome !== "success") {
    score += 1000;
    const suffix = r.outcome === "blocked" && r.blockedReason ? `:${r.blockedReason}` : "";
    reasons.push(`outcome=${r.outcome}${suffix}`);
  } else {
    if (typeof r.summaryOmittedMessages === "number" && r.summaryOmittedMessages > 0) {
      score += 500 + Math.min(400, r.summaryOmittedMessages);
      reasons.push(`omitted=${r.summaryOmittedMessages}`);
    }
    if (typeof r.qualitySectionsPresent === "number" && r.qualitySectionsPresent < 3) {
      score += 350;
      reasons.push(`sections=${r.qualitySectionsPresent}/3`);
    }
    if (r.qualityOriginalGoalPreserved === false) {
      score += 450;
      reasons.push("goal-drifted");
    }
    if (
      typeof r.qualityWrittenPathsTotal === "number" &&
      r.qualityWrittenPathsTotal > 0 &&
      typeof r.qualityWrittenPathsCovered === "number" &&
      r.qualityWrittenPathsCovered < r.qualityWrittenPathsTotal
    ) {
      score += 250;
      reasons.push(`written=${r.qualityWrittenPathsCovered}/${r.qualityWrittenPathsTotal}`);
    }
  }
  if (typeof r.elapsedMs === "number" && r.elapsedMs >= NEAR_TIMEOUT_THRESHOLD_MS) {
    score += 200;
    reasons.push(`elapsed=${Math.round(r.elapsedMs / 1000)}s`);
  }
  if (typeof r.triggerPromptTokens === "number" && r.triggerPromptTokens >= 200_000) {
    score += 100 + Math.min(99, Math.floor(r.triggerPromptTokens / 10_000));
    reasons.push(`prompt=${Math.round(r.triggerPromptTokens / 1000)}k`);
  }
  if (reasons.length === 0) reasons.push("recent-sample");
  return { score, reason: reasons.join(",") };
}

export function summarizeCompactionTelemetry(
  records: readonly CompactionTelemetryRecord[],
  opts?: {
    maxAuditSamples?: number;
    postCompactionRecords?: readonly PostCompactionTurnTelemetryRecord[];
  },
): CompactionTelemetrySummary {
  const bucketMap = new Map<PromptTokenBucketLabel, CompactionTelemetryRecord[]>();
  for (const label of BUCKET_ORDER) bucketMap.set(label, []);
  const modelMap = new Map<string, CompactionTelemetryRecord[]>();
  const blockedByReason: Record<string, number> = {};
  const invalidatedByReason: Record<string, number> = {};

  for (const r of records) {
    bucketMap.get(classifyPromptBucket(r.triggerPromptTokens))!.push(r);
    const modelKey = r.model ?? "(unknown)";
    const list = modelMap.get(modelKey);
    if (list) list.push(r);
    else modelMap.set(modelKey, [r]);

    if (r.outcome === "blocked") {
      const key = r.blockedReason ?? "unknown";
      blockedByReason[key] = (blockedByReason[key] ?? 0) + 1;
    }
    if (r.trigger === "invalid-summary") {
      const key = r.invalidationReason
        ? r.segmentDiffReason
          ? `${r.invalidationReason}:${r.segmentDiffReason}`
          : r.invalidationReason
        : "unknown";
      invalidatedByReason[key] = (invalidatedByReason[key] ?? 0) + 1;
    }
  }

  const buckets = BUCKET_ORDER.map((label) => aggregateGroup(label, bucketMap.get(label)!)).filter(
    (b) => b.total > 0,
  );
  const byModel = Array.from(modelMap.entries())
    .map(([model, list]) => aggregateGroup(model, list))
    .sort((a, b) => b.total - a.total || a.label.localeCompare(b.label));

  const ranked = records
    .map((r) => ({ r, ...auditPriority(r) }))
    .sort((a, b) => b.score - a.score || b.r.ts.localeCompare(a.r.ts));

  const seenDialogs = new Set<string>();
  const rawMaxSamples = opts?.maxAuditSamples;
  const maxSamples =
    typeof rawMaxSamples === "number" && Number.isFinite(rawMaxSamples)
      ? Math.max(0, Math.floor(rawMaxSamples))
      : 10;
  const auditSamples: CompactionAuditSample[] = [];
  if (maxSamples > 0) {
    for (const item of ranked) {
      if (seenDialogs.has(item.r.dialogId)) continue;
      seenDialogs.add(item.r.dialogId);
      auditSamples.push({
        dialogId: item.r.dialogId,
        ts: item.r.ts,
        model: item.r.model,
        outcome: item.r.outcome,
        triggerPromptTokens: item.r.triggerPromptTokens,
        summaryOmittedMessages: item.r.summaryOmittedMessages,
        elapsedMs: item.r.elapsedMs,
        reason: item.reason,
      });
      if (auditSamples.length >= maxSamples) break;
    }
  }

  const postRows = opts?.postCompactionRecords ?? [];
  const actualDrops = postRows
    .map((r) => r.actualTokenDrop)
    .filter((n): n is number => typeof n === "number" && Number.isFinite(n));
  const cacheRatios = postRows
    .map((r) => r.nextCacheReadRatio)
    .filter((n): n is number => typeof n === "number" && Number.isFinite(n));
  const dropErrors = postRows
    .map((r) => r.dropErrorRatio)
    .filter((n): n is number => typeof n === "number" && Number.isFinite(n));
  const regressionsCount = postRows.filter(
    (r) =>
      typeof r.triggerPromptTokens === "number" &&
      Number.isFinite(r.triggerPromptTokens) &&
      r.triggerPromptTokens > 0 &&
      Number.isFinite(r.nextPromptTokens) &&
      r.nextPromptTokens >= r.triggerPromptTokens,
  ).length;
  const postCompaction: PostCompactionSummary = {
    samples: postRows.length,
    avgActualTokenDrop: average(actualDrops),
    avgNextCacheReadRatio: averageDecimal(cacheRatios, 4),
    regressionsCount,
    avgDropErrorPct: dropErrors.length > 0 ? Number(((dropErrors.reduce((a, b) => a + b, 0) / dropErrors.length) * 100).toFixed(1)) : null,
  };

  const successCount = records.filter((r) => r.outcome === "success").length;
  const truncatedCount = records.filter((r) => r.outcome === "truncated").length;
  return {
    total: records.length,
    successCount,
    failureCount: records.length - successCount,
    truncatedCount,
    blockedByReason,
    invalidatedByReason,
    buckets,
    byModel,
    auditSamples,
    postCompaction,
  };
}

function fmtMs(ms: number | null): string {
  return ms === null ? "-" : `${(ms / 1000).toFixed(1)}s`;
}

function fmtTokens(n: number | null): string {
  if (n === null) return "-";
  return Math.abs(n) >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

function fmtPct(rate: number | null): string {
  return rate === null ? "-" : `${Math.round(rate * 100)}%`;
}

function fmtDrift(p50: number | null, p95: number | null): string {
  if (p50 === null && p95 === null) return "-";
  return `${p50?.toFixed(2) ?? "-"}/${p95?.toFixed(2) ?? "-"}`;
}

export function formatCompactionTelemetryReport(summary: CompactionTelemetrySummary): string {
  const lines: string[] = [];
  lines.push(
    `Compaction Observability Summary: total=${summary.total} success=${summary.successCount} fail/blocked=${summary.failureCount} truncated=${summary.truncatedCount}`,
  );
  if (summary.total === 0) {
    lines.push("No compaction telemetry records found.");
    return lines.join("\n");
  }

  lines.push("");
  lines.push("By triggerPromptTokens bucket:");
  for (const b of summary.buckets) {
    const omitPct = `${Math.round(b.omittedRate * 100)}%`;
    const qualityParts: string[] = [];
    if (b.structureComplianceRate !== null) qualityParts.push(`struct=${fmtPct(b.structureComplianceRate)}`);
    if (b.writtenPathsRecallRate !== null) qualityParts.push(`written=${fmtPct(b.writtenPathsRecallRate)}`);
    if (b.avgPaybackTurns !== null) qualityParts.push(`payback=${b.avgPaybackTurns}t`);
    if (b.p50DriftRatio !== null) qualityParts.push(`drift(p50/p95)=${fmtDrift(b.p50DriftRatio, b.p95DriftRatio)}`);
    const extra = qualityParts.length > 0 ? ` | ${qualityParts.join(" ")}` : "";
    lines.push(
      `  - ${b.label}: n=${b.total} (ok=${b.successCount}, fail=${b.failureCount}, trunc=${b.truncatedCount}) | omitted=${b.omittedEvents}/${b.successCount} (${omitPct}, msgs=${b.totalOmittedMessages}) | avg=${fmtMs(b.avgElapsedMs)} p95=${fmtMs(b.p95ElapsedMs)} near60s=${b.nearTimeoutCount} | avgReduce=${fmtTokens(b.avgResidentReductionTokens)}${extra}`,
    );
  }

  lines.push("");
  lines.push("By model:");
  for (const m of summary.byModel) {
    const omitPct = `${Math.round(m.omittedRate * 100)}%`;
    const qualityParts: string[] = [];
    if (m.structureComplianceRate !== null) qualityParts.push(`struct=${fmtPct(m.structureComplianceRate)}`);
    if (m.avgPaybackTurns !== null) qualityParts.push(`payback=${m.avgPaybackTurns}t`);
    const extra = qualityParts.length > 0 ? ` | ${qualityParts.join(" ")}` : "";
    lines.push(
      `  - ${m.label}: n=${m.total} (ok=${m.successCount}, fail=${m.failureCount}, trunc=${m.truncatedCount}) | avgTrigger=${fmtTokens(m.avgTriggerPromptTokens)} | omitted=${omitPct} (msgs=${m.totalOmittedMessages}) | p95=${fmtMs(m.p95ElapsedMs)} near60s=${m.nearTimeoutCount}${extra}`,
    );
  }

  const blockedEntries = Object.entries(summary.blockedByReason).sort((a, b) => b[1] - a[1]);
  if (blockedEntries.length > 0) {
    lines.push("");
    lines.push(
      `Blocked breakdown: ${blockedEntries.map(([k, v]) => `${k}=${v}`).join(", ")}`,
    );
  }

  const invalidatedEntries = Object.entries(summary.invalidatedByReason).sort((a, b) => b[1] - a[1]);
  if (invalidatedEntries.length > 0) {
    lines.push("");
    lines.push(
      `Invalidated summary breakdown: ${invalidatedEntries.map(([k, v]) => `${k}=${v}`).join(", ")}`,
    );
  }

  if (summary.postCompaction.samples > 0) {
    const pc = summary.postCompaction;
    lines.push("");
    lines.push(
      `Post-compaction T+1 verification: n=${pc.samples} | avgActualDrop=${fmtTokens(pc.avgActualTokenDrop)} | avgCacheRead=${fmtPct(pc.avgNextCacheReadRatio)} | avgEstError=${pc.avgDropErrorPct !== null ? `${pc.avgDropErrorPct}%` : "-"} | regressions=${pc.regressionsCount}`,
    );
  }

  if (summary.auditSamples.length > 0) {
    lines.push("");
    lines.push("Priority dialogs for post-compaction accuracy spot-check:");
    for (const s of summary.auditSamples) {
      lines.push(
        `  - ${s.dialogId} (${s.model ?? "unknown"} | ${s.reason} | ${s.ts})`,
      );
    }
  }
  return lines.join("\n");
}
