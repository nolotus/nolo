import { toTrimmedString } from "core/toTrimmedString";
import { asTrimmedLowercaseString } from "core/trimmedLowercaseString";

export interface EmailStatRow {
  dayKey: string;
  tag: string;
  sent: number;
  failed: number;
  retried: number;
  queued: number;
}

export interface EmailFailureSample {
  id: string;
  userId?: string;
  server?: string;
  timestamp: number;
  tag: string;
  to: string;
  subject: string;
  attempt: number;
  error?: string;
}

export interface EmailRecentRecord {
  id: string;
  userId?: string;
  timestamp: number;
  status: "sent" | "failed";
  tag: string;
  to: string;
  subject: string;
  attempt: number;
  error?: string;
}

export interface EmailFailureDiagnostics {
  totalFailures: number;
  cloudflare401: {
    count: number;
    servers: string[];
    tags: string[];
  };
}

export interface EmailReportData {
  generatedAt: number;
  days?: number;
  totals?: {
    sent: number;
    failed: number;
    retried: number;
    queued: number;
    pendingRetryCount: number;
  };
  stats?: EmailStatRow[];
  recentFailures?: EmailFailureSample[];
  totalFailureSamples?: number;
  diagnostics?: EmailFailureDiagnostics;
  recent?: EmailRecentRecord[];
}

export interface EmailTagUsageRow {
  tag: string;
  sent: number;
  failed: number;
  retried: number;
  queued: number;
}

export interface EmailDailyTrendRow {
  dayKey: string;
  sent: number;
  failed: number;
  retried: number;
  queued: number;
  tags: EmailStatRow[];
}

const KNOWN_TAG_TRANSLATION_KEYS: Readonly<Record<string, string>> = {
  reengagement: "userProfile.emailTags.reengagement.label",
  "low-balance-reminder": "userProfile.emailTags.low-balance-reminder.label",
};

export const getEmailTagTranslationKey = (tag: string): string | null =>
  KNOWN_TAG_TRANSLATION_KEYS[tag] ?? null;

export const toSafeNumber = (value: unknown): number => {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
};

const getFailureKey = (item: {
  id?: string;
  timestamp?: number;
  tag?: string;
  to?: string;
  subject?: string;
  attempt?: number;
}) =>
  item.id ||
  `${toSafeNumber(item.timestamp)}:${String(item.tag || "")}:${String(item.to || "")}:${String(
    item.subject || ""
  )}:${toSafeNumber(item.attempt)}`;

export const isCloudflareAuthFailure = (error?: string): boolean => {
  const text = String(error || "").trim();
  return /^Cloudflare\b[^:]*\(\s*401\s*\)\s*:/i.test(text);
};

export const summarizeFailureDiagnostics = (
  recentFailures: EmailReportData["recentFailures"]
): EmailFailureDiagnostics => {
  const list = Array.isArray(recentFailures) ? recentFailures : [];
  const cfServers = new Set<string>();
  const cfTags = new Set<string>();
  let cfCount = 0;

  for (const item of list) {
    if (!isCloudflareAuthFailure(item?.error)) continue;
    cfCount += 1;
    if (item?.server) cfServers.add(String(item.server));
    cfTags.add(String(item?.tag || "untagged"));
  }

  return {
    totalFailures: list.length,
    cloudflare401: {
      count: cfCount,
      servers: Array.from(cfServers).sort(),
      tags: Array.from(cfTags).sort(),
    },
  };
};

export const mergeEmailReports = (
  reports: Array<{ server: string; data: EmailReportData }>,
  maxFailures = 200
): EmailReportData => {
  const totals = {
    sent: 0,
    failed: 0,
    retried: 0,
    queued: 0,
    pendingRetryCount: 0,
  };
  const statsMap = new Map<string, EmailStatRow>();
  const failureMap = new Map<string, EmailFailureSample>();

  let latestGeneratedAt = 0;

  for (const item of reports) {
    const report = item.data || {};
    latestGeneratedAt = Math.max(latestGeneratedAt, toSafeNumber(report.generatedAt));
    totals.sent += toSafeNumber(report.totals?.sent);
    totals.failed += toSafeNumber(report.totals?.failed);
    totals.retried += toSafeNumber(report.totals?.retried);
    totals.queued += toSafeNumber(report.totals?.queued);
    totals.pendingRetryCount += toSafeNumber(report.totals?.pendingRetryCount);

    if (Array.isArray(report.stats)) {
      for (const stat of report.stats) {
        const dayKey = String(stat?.dayKey || "");
        const tag = String(stat?.tag || "untagged");
        if (!dayKey) continue;
        const key = `${dayKey}:${tag}`;
        const current = statsMap.get(key) || {
          dayKey,
          tag,
          sent: 0,
          failed: 0,
          retried: 0,
          queued: 0,
        };
        current.sent += toSafeNumber(stat?.sent);
        current.failed += toSafeNumber(stat?.failed);
        current.retried += toSafeNumber(stat?.retried);
        current.queued += toSafeNumber(stat?.queued);
        statsMap.set(key, current);
      }
    }

    if (Array.isArray(report.recentFailures)) {
      for (const failure of report.recentFailures) {
        const normalized: EmailFailureSample = {
          id: String(failure?.id || ""),
          userId: failure?.userId ? String(failure.userId) : undefined,
          server: item.server,
          timestamp: toSafeNumber(failure?.timestamp),
          tag: String(failure?.tag || "untagged"),
          to: String(failure?.to || ""),
          subject: String(failure?.subject || ""),
          attempt: toSafeNumber(failure?.attempt),
          error: failure?.error ? String(failure.error) : undefined,
        };
        if (!normalized.id && !normalized.timestamp) continue;
        const key = getFailureKey(normalized);
        const existing = failureMap.get(key);
        if (!existing || normalized.timestamp > existing.timestamp) {
          failureMap.set(key, normalized);
        }
      }
    }
  }

  const stats = Array.from(statsMap.values()).sort((a, b) =>
    a.dayKey === b.dayKey ? a.tag.localeCompare(b.tag) : a.dayKey.localeCompare(b.dayKey)
  );
  const allSortedFailures = Array.from(failureMap.values()).sort(
    (a, b) => b.timestamp - a.timestamp
  );
  const diagnostics = summarizeFailureDiagnostics(allSortedFailures);
  const recentFailures = allSortedFailures.slice(0, Math.max(1, maxFailures));

  return {
    generatedAt: latestGeneratedAt || Date.now(),
    totals,
    stats,
    recentFailures,
    totalFailureSamples: allSortedFailures.length,
    diagnostics,
  };
};

const isRecordNewer = (
  next: { timestamp: number; status: string; id: string },
  current: { timestamp: number; status: string; id: string }
) => {
  if (next.timestamp !== current.timestamp) {
    return next.timestamp > current.timestamp;
  }
  if (next.status !== current.status) {
    return next.status === "sent";
  }
  return next.id > current.id;
};

export const buildReengagementReplayPlan = (
  reports: Array<{ server: string; data: EmailReportData }>
) => {
  const latestByUser = new Map<
    string,
    {
      server: string;
      record: { id: string; timestamp: number; status: string };
    }
  >();

  for (const item of reports) {
    const recent = Array.isArray(item.data?.recent) ? item.data.recent : [];
    for (const record of recent) {
      const tag = asTrimmedLowercaseString(record?.tag);
      const userId = toTrimmedString(record?.userId);
      if (tag !== "reengagement" || !userId) continue;
      const normalized = {
        id: String(record?.id || ""),
        timestamp: toSafeNumber(record?.timestamp),
        status: asTrimmedLowercaseString(record?.status),
      };
      const existing = latestByUser.get(userId);
      if (!existing || isRecordNewer(normalized, existing.record)) {
        latestByUser.set(userId, {
          server: item.server,
          record: normalized,
        });
      }
    }
  }

  const plan = new Map<string, string[]>();
  for (const [userId, value] of latestByUser.entries()) {
    if (value.record.status !== "failed") continue;
    const list = plan.get(value.server) || [];
    list.push(userId);
    plan.set(value.server, list);
  }
  return plan;
};

export const aggregateUsageByTag = (
  stats: EmailReportData["stats"]
): EmailTagUsageRow[] => {
  if (!Array.isArray(stats) || stats.length === 0) return [];
  const byTag = new Map<string, EmailTagUsageRow>();

  for (const stat of stats) {
    const tag = String(stat?.tag || "untagged");
    const row = byTag.get(tag) || {
      tag,
      sent: 0,
      failed: 0,
      retried: 0,
      queued: 0,
    };
    row.sent += toSafeNumber(stat?.sent);
    row.failed += toSafeNumber(stat?.failed);
    row.retried += toSafeNumber(stat?.retried);
    row.queued += toSafeNumber(stat?.queued);
    byTag.set(tag, row);
  }

  return Array.from(byTag.values()).sort((a, b) => {
    if (b.sent !== a.sent) return b.sent - a.sent;
    if (b.failed !== a.failed) return b.failed - a.failed;
    return a.tag.localeCompare(b.tag);
  });
};

export const aggregateDailyTrend = (
  stats: EmailReportData["stats"]
): EmailDailyTrendRow[] => {
  if (!Array.isArray(stats) || stats.length === 0) return [];
  const byDay = new Map<string, EmailDailyTrendRow>();

  for (const stat of stats) {
    const dayKey = String(stat?.dayKey || "").trim();
    if (!dayKey) continue;
    const tag = String(stat?.tag || "untagged");
    const sent = toSafeNumber(stat?.sent);
    const failed = toSafeNumber(stat?.failed);
    const retried = toSafeNumber(stat?.retried);
    const queued = toSafeNumber(stat?.queued);

    const row = byDay.get(dayKey) || {
      dayKey,
      sent: 0,
      failed: 0,
      retried: 0,
      queued: 0,
      tags: [],
    };
    row.sent += sent;
    row.failed += failed;
    row.retried += retried;
    row.queued += queued;
    row.tags.push({ dayKey, tag, sent, failed, retried, queued });
    byDay.set(dayKey, row);
  }

  for (const row of byDay.values()) {
    row.tags.sort((a, b) => {
      if (b.failed !== a.failed) return b.failed - a.failed;
      if (b.sent !== a.sent) return b.sent - a.sent;
      return a.tag.localeCompare(b.tag);
    });
  }

  return Array.from(byDay.values()).sort((a, b) => b.dayKey.localeCompare(a.dayKey));
};
