import { formatLocalDate } from "core/dateDisplay";

import type { Agent, DialogConfig } from "app-contracts/types";
import type {
  AgentThreadKind,
  AgentThreadListSection,
  AgentThreadPresentationIntent,
  AgentThreadStatus,
} from "agent-runtime/agentThread";
import { resolveAvatarUrl } from "ai/agent/avatarUtils";
import {
  type AgentPriceHint,
  formatModelCostPerMillion,
} from "ai/llm/getPricing";
import { isRecord } from "core/isRecord";
import { asOptionalFiniteNumber } from "core/optionalNumber";
import { asOptionalTrimmedString } from "core/optionalString";
import { asRecordOrEmpty } from "core/recordOrEmpty";
import { asNonEmptyStringArray } from "core/stringArray";
import { toTimestampMs } from "core/timestamp";

type AgentCreatorRecord = Pick<
  Agent,
  "creatorName" | "originServer" | "userId" | "userName"
> & {
  authorAvatar?: unknown;
  creator?: {
    avatar?: unknown;
    avatarFileId?: unknown;
  };
  creatorAvatar?: unknown;
  userAvatar?: unknown;
};

type CreatorProfileRecord = {
  avatar?: unknown;
  avatarFileId?: unknown;
  avatarUrl?: unknown;
  name?: unknown;
  nickname?: unknown;
  username?: unknown;
};

export interface AgentDialogHistoryEntry {
  dbKey: string;
  spaceId: string | null;
  spaceName: string | null;
  title: string;
  updatedAt: unknown;
}

export type { AgentThreadListSection };

export interface AgentThreadOverviewEntry extends AgentDialogHistoryEntry {
  agentKey: string | null;
  listSection: AgentThreadListSection;
  status: string | null;
  threadKind: string | null;
  runtimeEvidence?: AgentThreadRuntimeEvidence;
}

export interface AgentThreadOverviewGroups {
  running: AgentThreadOverviewEntry[];
  future: AgentThreadOverviewEntry[];
  recent: AgentThreadOverviewEntry[];
}

export type ClientAgentThreadStatus = AgentThreadStatus;

export type ClientAgentThreadKind = AgentThreadKind;

export type ClientAgentThreadPresentationIntent = AgentThreadPresentationIntent;

export interface ClientAgentThread {
  threadId: string;
  dialogId?: string;
  dialogKey?: string;
  title?: string;
  summary?: string;
  primaryAgentKey: string;
  status: ClientAgentThreadStatus;
  threadKind: ClientAgentThreadKind;
  presentationIntent?: ClientAgentThreadPresentationIntent;
  parentThreadId?: string;
  rootThreadId?: string;
  section: AgentThreadListSection;
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  finishedAt?: number;
  runtimeEvidence?: AgentThreadRuntimeEvidence;
  queued?: number;
}

export interface AgentThreadRuntimeEvidence {
  status?: string;
  lastToolNames: string[];
  toolCallCount?: number;
  lastAssistantText?: string;
  errorMessage?: string;
  workspaceLease?: {
    source?: string;
    artifactKind?: string;
  };
  /**
   * F1: server-projected run execution location (RunSummary.executionLocation
   * shape, ToolExecutionLocation contract). Optional — old servers omit it, and
   * the UI must render "未知" rather than crash or guess. Raw unknown here; the
   * renderer passes it through projectToolExecutionLocation before display.
   */
  executionLocation?: unknown;
  hasRuntimeToolPolicySnapshot: boolean;
}

export interface ClientAgentThreadsResponse {
  ok: boolean;
  data: {
    threads: ClientAgentThread[];
    bySection: Record<AgentThreadListSection, string[]>;
  };
}

export const buildAgentThreadOverviewFromApi = ({
  threads,
  untitledDialogLabel,
}: {
  threads: readonly ClientAgentThread[];
  untitledDialogLabel: string;
}): AgentThreadOverviewGroups => {
  const groups: AgentThreadOverviewGroups = {
    running: [],
    future: [],
    recent: [],
  };

  for (const thread of threads) {
    const section: AgentThreadListSection = Object.hasOwn(groups, thread.section)
      ? thread.section
      : "recent";
    const entry: AgentThreadOverviewEntry = {
      agentKey: thread.primaryAgentKey,
      dbKey:
        toNonEmptyString(thread.dialogKey) ||
        toNonEmptyString(thread.dialogId) ||
        thread.threadId,
      listSection: section,
      spaceId: null,
      spaceName: null,
      status: thread.status,
      threadKind: thread.threadKind,
      ...(thread.runtimeEvidence ? { runtimeEvidence: thread.runtimeEvidence } : {}),
      title: toNonEmptyString(thread.title) || untitledDialogLabel,
      updatedAt: thread.updatedAt,
    };
    groups[section].push(entry);
  }

  return groups;
};

export const formatCliProviderLabel = (provider?: string) => {
  if (provider === "codex") return "OpenAI Codex CLI (codex exec)";
  if (provider === "gemini") return "Gemini CLI (gemini)";
  if (provider === "claude") return "Claude CLI (claude)";
  if (provider === "agy") return "Google Antigravity CLI (agy)";
  if (provider === "qoder") return "Qoder CLI (qoder)";
  if (provider === "opencode") return "OpenCode CLI (opencode)";
  if (provider === "grok") return "Grok CLI (grok)";
  if (provider === "kimi") return "Kimi Code CLI (kimi)";
  return "GitHub Copilot CLI (gh copilot)";
};

export const formatRuntimeLocationLabel = (
  machineId?: string,
  localLabel = "默认环境"
) => (machineId ? `远程电脑 (${machineId})` : localLabel);

export const toNonEmptyString = (value: unknown): string | null =>
  asOptionalTrimmedString(value) ?? null;

export const toTimestamp = toTimestampMs;

const MAX_JS_DATE_MS = 8.64e15;

export const formatDateValue = (value: unknown, pattern: string): string => {
  const timestamp = toTimestamp(value);
  return Number.isFinite(timestamp) && timestamp > 0 && timestamp <= MAX_JS_DATE_MS
    ? formatLocalDate(new Date(timestamp), pattern)
    : "--";
};

export const shouldShowAgentTokenCost = (
  agent: Pick<Agent, "apiSource" | "inputPrice" | "outputPrice"> | null | undefined,
  priceHint: AgentPriceHint | null | undefined
) =>
  !!agent &&
  agent.apiSource !== "cli" &&
  priceHint?.type === "per_turn" &&
  (asOptionalFiniteNumber(agent.inputPrice) !== undefined ||
    asOptionalFiniteNumber(agent.outputPrice) !== undefined);

export const formatAgentOutputPrice = (outputPrice?: number, creditsUnit = "积分") => {
  const finite = asOptionalFiniteNumber(outputPrice);
  if (finite === undefined || finite === 0) {
    return formatModelCostPerMillion(finite, creditsUnit);
  }
  return `1M / ${formatModelCostPerMillion(finite, creditsUnit)}`;
};

/**
 * 计算缓存命中相对无缓存输入的节省百分比（四舍五入整数）。
 * 输入非法、负价、无折扣或四舍五入后 <= 0% 时返回 null，避免展示「约省 0%」或 >100% 失真值。
 */
export const computeCacheHitSavingsPercent = (
  inputPrice?: number,
  cacheReadPrice?: number,
): number | null => {
  const input = asOptionalFiniteNumber(inputPrice);
  const cacheRead = asOptionalFiniteNumber(cacheReadPrice);
  if (input === undefined || cacheRead === undefined || input <= 0 || cacheRead < 0 || cacheRead >= input) {
    return null;
  }
  const savings = Math.round((1 - cacheRead / input) * 100);
  return savings > 0 ? savings : null;
};

const isAutomationRunDialog = (dialog: DialogConfig): boolean =>
  dialog.triggerType === "automation_run" ||
  dialog.triggerType === "scheduled_run" ||
  Boolean((dialog as { parentAutomationKey?: unknown }).parentAutomationKey) ||
  Boolean((dialog as { parentTaskKey?: unknown }).parentTaskKey);

export const resolveAgentCreatorSummary = ({
  item,
  creatorProfile,
  server,
  unknownUserLabel,
}: {
  creatorProfile?: CreatorProfileRecord | null;
  item: AgentCreatorRecord;
  server?: string | null;
  unknownUserLabel: string;
}) => {
  const name =
    toNonEmptyString(creatorProfile?.nickname) ||
    toNonEmptyString(creatorProfile?.name) ||
    toNonEmptyString(creatorProfile?.username) ||
    toNonEmptyString(item.userName) ||
    toNonEmptyString(item.creatorName) ||
    toNonEmptyString(item.userId) ||
    unknownUserLabel;

  const creatorAvatarRaw = toNonEmptyString(
    creatorProfile?.avatarFileId ||
      creatorProfile?.avatar ||
      creatorProfile?.avatarUrl ||
      item.creator?.avatarFileId ||
      item.creator?.avatar ||
      item.creatorAvatar ||
      item.userAvatar ||
      item.authorAvatar
  );

  return {
    avatarUrl: creatorAvatarRaw
      ? resolveAvatarUrl(creatorAvatarRaw, item.originServer || server)
      : null,
    name,
  };
};

export const buildAgentDialogHistory = ({
  historyAgentKeys,
  historySpaceNameById,
  limit = 8,
  records,
  untitledDialogLabel,
}: {
  historyAgentKeys: ReadonlySet<string>;
  historySpaceNameById: ReadonlyMap<string, string>;
  limit?: number;
  records: readonly unknown[];
  untitledDialogLabel: string;
}): AgentDialogHistoryEntry[] =>
  records
    .flatMap((record) => {
      const dialog = record as DialogConfig & {
        dbKey?: unknown;
      };
      if (isAutomationRunDialog(dialog)) return [];
      const agentKeys = asNonEmptyStringArray(dialog.agentKeys);
      if (!agentKeys.some((dialogAgentKey) => historyAgentKeys.has(dialogAgentKey))) {
        return [];
      }

      const dbKey = toNonEmptyString(dialog.dbKey);
      if (!dbKey) return [];

      return [
        {
          dbKey,
          spaceId: toNonEmptyString(dialog.spaceId),
          title: toNonEmptyString(dialog.title) || untitledDialogLabel,
          updatedAt: dialog.updatedAt ?? dialog.createdAt,
        },
      ];
    })
    .sort((left, right) => toTimestamp(right.updatedAt) - toTimestamp(left.updatedAt))
    .slice(0, limit)
    .map((dialog) => ({
      ...dialog,
      spaceName: dialog.spaceId
        ? historySpaceNameById.get(dialog.spaceId) ?? dialog.spaceId
        : null,
    }));

const readAgentThreadSummary = (
  dialog: DialogConfig & { agentThread?: unknown; threadKind?: unknown }
) => {
  const summary = asRecordOrEmpty(dialog.agentThread);
  const listSection: AgentThreadListSection =
    summary.listSection === "running" ||
    summary.listSection === "future" ||
    summary.listSection === "recent"
      ? summary.listSection
      : dialog.status === "running" || dialog.status === "pending"
        ? "running"
        : "recent";

  return {
    agentKey:
      toNonEmptyString(summary.agentKey) ||
      toNonEmptyString(dialog.primaryAgentKey) ||
      null,
    listSection,
    status: toNonEmptyString(summary.status) || toNonEmptyString(dialog.status),
    threadKind: toNonEmptyString(summary.threadKind) || toNonEmptyString(dialog.threadKind),
  };
};

const buildRuntimeEvidenceFromCheckpoint = (
  checkpoint: unknown
): AgentThreadRuntimeEvidence | undefined => {
  if (!isRecord(checkpoint)) return undefined;

  const runtimeBinding = isRecord(checkpoint.runtimeBinding)
    ? checkpoint.runtimeBinding
    : undefined;
  const workspaceLease = isRecord(runtimeBinding?.workspaceLease)
    ? runtimeBinding.workspaceLease
    : undefined;
  const evidence = isRecord(workspaceLease?.evidence)
    ? workspaceLease.evidence
    : undefined;
  const lastToolNames = asNonEmptyStringArray(checkpoint.lastToolNames);
  const rawToolCallCount = checkpoint.toolCallCount;
  const toolCallCount = asOptionalFiniteNumber(rawToolCallCount);
  const runtimeToolPolicySnapshot = runtimeBinding?.runtimeToolPolicySnapshot;

  if (
    lastToolNames.length === 0 &&
    toolCallCount === undefined &&
    !workspaceLease &&
    !runtimeToolPolicySnapshot &&
    !toNonEmptyString(checkpoint.status)
  ) {
    return undefined;
  }

  return {
    ...(toNonEmptyString(checkpoint.status)
      ? { status: toNonEmptyString(checkpoint.status) ?? undefined }
      : {}),
    lastToolNames,
    ...(toolCallCount !== undefined ? { toolCallCount } : {}),
    ...(workspaceLease
      ? {
          workspaceLease: {
            ...(toNonEmptyString(workspaceLease.source)
              ? { source: toNonEmptyString(workspaceLease.source) ?? undefined }
              : {}),
            ...(toNonEmptyString(evidence?.artifactKind)
              ? { artifactKind: toNonEmptyString(evidence?.artifactKind) ?? undefined }
              : {}),
          },
        }
      : {}),
    hasRuntimeToolPolicySnapshot: isRecord(runtimeToolPolicySnapshot),
  };
};

export const buildAgentThreadOverview = ({
  historyAgentKeys,
  historySpaceNameById,
  limitPerSection = 6,
  records,
  untitledDialogLabel,
}: {
  historyAgentKeys: ReadonlySet<string>;
  historySpaceNameById: ReadonlyMap<string, string>;
  limitPerSection?: number;
  records: readonly unknown[];
  untitledDialogLabel: string;
}): AgentThreadOverviewGroups => {
  const groups: AgentThreadOverviewGroups = {
    running: [],
    future: [],
    recent: [],
  };

  const entries = records
    .flatMap((record) => {
      const dialog = record as DialogConfig & {
        agentThread?: any;
        dbKey?: unknown;
      };
      if (isAutomationRunDialog(dialog)) return [];
      const thread = readAgentThreadSummary(dialog);
      const agentKeys = asNonEmptyStringArray(dialog.agentKeys);
      const matchesAgent =
        (thread.agentKey && historyAgentKeys.has(thread.agentKey)) ||
        agentKeys.some((dialogAgentKey) => historyAgentKeys.has(dialogAgentKey));
      if (!matchesAgent) return [];

      const dbKey = toNonEmptyString(dialog.dbKey);
      if (!dbKey) return [];
      const runtimeEvidence = buildRuntimeEvidenceFromCheckpoint(
        (dialog as { runtimeCheckpoint?: unknown }).runtimeCheckpoint
      );

      return [
        {
          agentKey: thread.agentKey,
          dbKey,
          listSection: thread.listSection,
          spaceId: toNonEmptyString(dialog.spaceId),
          status: thread.status,
          threadKind: thread.threadKind,
          title: toNonEmptyString(dialog.title) || untitledDialogLabel,
          updatedAt: dialog.updatedAt ?? dialog.createdAt,
          ...(runtimeEvidence ? { runtimeEvidence } : {}),
        },
      ];
    })
    .sort((left, right) => toTimestamp(right.updatedAt) - toTimestamp(left.updatedAt))
    .map((dialog) => ({
      ...dialog,
      spaceName: dialog.spaceId
        ? historySpaceNameById.get(dialog.spaceId) ?? dialog.spaceId
        : null,
    }));

  for (const entry of entries) {
    groups[entry.listSection].push(entry);
  }

  return {
    running: groups.running.slice(0, limitPerSection),
    future: groups.future.slice(0, limitPerSection),
    recent: groups.recent.slice(0, limitPerSection),
  };
};

export type AgentEmailReadinessStatus =
  | "created"
  | "warming"
  | "ready"
  | "failed_warmup";

export interface AgentEmailBindingRow {
  emailAddress: string;
  isPrimary: boolean;
  provider?: string;
  purpose?: string;
  source?: string;
  readinessStatus?: AgentEmailReadinessStatus | null;
}

export interface AgentEmailBindingSummary {
  primaryEmail: string | null;
  provider: string | null;
  identities: AgentEmailBindingRow[];
}

const normalizeAgentEmailAddress = (value: unknown): string | null => {
  const trimmed = toNonEmptyString(value);
  return trimmed ? trimmed.toLowerCase() : null;
};

export const formatAgentEmailReadinessLabel = (
  status?: AgentEmailReadinessStatus | string | null
): string => {
  switch (status) {
    case "ready":
      return "可收信";
    case "warming":
      return "预热中";
    case "failed_warmup":
      return "收信未就绪";
    case "created":
      return "已创建";
    default:
      return "";
  }
};

export const buildAgentEmailBindingSummary = (
  agent: { meta?: Record<string, unknown> } | null | undefined
): AgentEmailBindingSummary => {
  const meta = agent?.meta;
  const primaryEmail = normalizeAgentEmailAddress(meta?.emailAddress);
  const provider = toNonEmptyString(meta?.emailProvider);
  const identities: AgentEmailBindingRow[] = [];
  const seen = new Set<string>();

  const push = (raw: Record<string, unknown> | null | undefined) => {
    if (!raw || raw.disabledAt) return;
    const emailAddress = normalizeAgentEmailAddress(raw.emailAddress);
    if (!emailAddress || seen.has(emailAddress)) return;
    seen.add(emailAddress);
    identities.push({
      emailAddress,
      isPrimary: primaryEmail === emailAddress,
      provider: toNonEmptyString(raw.provider) || undefined,
      purpose: toNonEmptyString(raw.purpose) || undefined,
      source: toNonEmptyString(raw.source) || undefined,
      readinessStatus:
        typeof raw.readinessStatus === "string"
          ? (raw.readinessStatus as AgentEmailReadinessStatus)
          : null,
    });
  };

  if (primaryEmail) {
    push({
      emailAddress: primaryEmail,
      provider: meta?.emailProvider,
      readinessStatus: meta?.emailReadinessStatus,
      source: "bound",
    });
  }

  if (Array.isArray(meta?.emailIdentities)) {
    for (const entry of meta.emailIdentities) {
      if (isRecord(entry)) {
        push(entry);
      }
    }
  }

  return {
    primaryEmail,
    provider: provider || identities[0]?.provider || null,
    identities,
  };
};

/**
 * Client-side automation trigger shape. Mirrors the server contract in
 * `ai/tools/agentAutomationTypes.ts` — kept as a local structural type so
 * the web bundle doesn't import the server-side tool registry. Runtime
 * values come from `/api/agent/automations` and are narrowed defensively
 * in `describeAutomationTrigger`.
 */
export type ClientAutomationTrigger =
  | {
      type: "cron";
      expression: string;
      timezone?: string;
      nextWakeAt?: number;
    }
  | {
      type: "email";
      acceptAll?: boolean;
      fromContains?: string;
      subjectContains?: string;
      fromContainsAny?: string[];
      subjectContainsAny?: string[];
    };

const quoteList = (values: string[]) =>
  values.map((v) => `"${v}"`).join(" / ");

/**
 * Human-readable one-liner describing when an automation fires.
 * Accepts `unknown` because the payload crosses the network boundary —
 * a malformed trigger should render as "邮件" rather than crash the page.
 */
export const describeAutomationTrigger = (raw: unknown): string => {
  const trigger = asRecordOrEmpty(raw);
  const type = toNonEmptyString(trigger.type);
  if (type === "cron") {
    const expression = toNonEmptyString(trigger.expression) ?? "";
    const timezone = toNonEmptyString(trigger.timezone);
    return timezone ? `定时 ${expression} (${timezone})` : `定时 ${expression}`;
  }
  if (type === "once") {
    const timezone = toNonEmptyString(trigger.timezone);
    return timezone ? `单次执行 (${timezone})` : "单次执行";
  }
  if (type !== "email") return "邮件";

  if (trigger.acceptAll === true) return "所有收到的邮件";

  const parts: string[] = [];
  const fromContains = toNonEmptyString(trigger.fromContains);
  if (fromContains) parts.push(`发件人包含 "${fromContains}"`);
  const subjectContains = toNonEmptyString(trigger.subjectContains);
  if (subjectContains) parts.push(`主题包含 "${subjectContains}"`);
  const fromAny = asNonEmptyStringArray(trigger.fromContainsAny);
  if (fromAny.length > 0) parts.push(`发件人包含 ${quoteList(fromAny)} 之一`);
  const subjectAny = asNonEmptyStringArray(trigger.subjectContainsAny);
  if (subjectAny.length > 0) parts.push(`主题包含 ${quoteList(subjectAny)} 之一`);

  return parts.length > 0 ? parts.join(" 且 ") : "邮件（未设置条件）";
};

/** Trigger kinds that schedule themselves (have a `nextWakeAt`). */
export const automationTriggerHasSchedule = (raw: unknown): boolean => {
  const type = toNonEmptyString(asRecordOrEmpty(raw).type);
  return type === "cron" || type === "once";
};
