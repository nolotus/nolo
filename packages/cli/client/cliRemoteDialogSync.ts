// packages/cli/client/cliRemoteDialogSync.ts
//
// Remote dialog 同步链——从 localRuntimeAdapter.ts 提取。
//
// 本地 CLI agent 运行后需要把对话记录同步到远程服务器，以及在子对话完成时
// 唤醒父对话。这组函数负责：
// - prepareRemoteDialogEvidenceRecord：消息记录标准化
// - postRemoteRecord / readRemoteRecord：远程 db read/write
// - syncLocalDialogEvidenceToRemote：批量同步本地写入 ops 到远程
// - maybeWakeParentDialogAfterLocalSync：子对话 terminal → 唤醒父对话
//
// 外部依赖：resolveRuntimeServerUrl / resolveRuntimeAuthToken / remoteDialogSyncTimeout /
// parseUserIdFromAuthToken / clipCompactText

import { setTimeout as sleepWithSignal } from "node:timers/promises";
import { normalizeServerOrigin } from "core/serverOrigin";
import {
  DIALOG_AGENT_LIST_INDEX_PREFIX,
  isTokenStatsKey,
  TOKEN_DIALOG_INDEX_PREFIX,
} from "database/keys";
import { isRecord } from "core/isRecord";
import { asOptionalTrimmedString } from "core/optionalString";
import { toErrorMessage } from "core/errorMessage";
import type { CliFetchImpl } from "../cliFetch";
import type { HybridRecordStore } from "./hybridRecordStore";
import { parseUserIdFromAuthToken } from "../cliEnvHelpers";
import {
  resolveRuntimeServerUrl,
  resolveRuntimeAuthToken,
  remoteDialogSyncTimeout,
  type EnvLike,
} from "./localRuntimeHelpers";
import { fetchWithTransientRetry } from "./localRuntimeFetchRetry";
import { clipCompactText } from "core/clipCompactText";
import { runKeyed } from "core/keyedTaskQueue";
import type {
  DialogActiveTurnSummary,
  DialogMetadataPatch,
  DialogTurnRef,
} from "shared/contracts/dialogTurnAuthority";
import { sanitizeDialogTurnIdentifier } from "./localDialogTurnAuthority";
import { formatDuration } from "../../ai/tools/agent/agentRunDisplayHelpers";
import { buildCliNoticeText } from "../tui/completionNoticeDisplay";
import type { AgentRuntimeSaveTurnInput } from "../../agent-runtime";

// ── helpers ──────────────────────────────────────────────────────────────

const RESERVED_AUTHORITY_FIELDS = [
  "userBatchOwner",
  "userBatchPhase",
  "userBatchReceipt",
  "acceptedUserBatchId",
] as const;

function hasReservedBatchAuthority(metadata: unknown): boolean {
  if (!isRecord(metadata)) return false;
  return Object.keys(metadata).some(key => RESERVED_AUTHORITY_FIELDS.some(field =>
    key === field || key.startsWith(`${field}.`) ||
    key === `metadata.${field}` || key.startsWith(`metadata.${field}.`),
  ));
}

const LOCAL_ONLY_EVIDENCE_KEY_PREFIXES = [
  `${TOKEN_DIALOG_INDEX_PREFIX}-`,
  `${DIALOG_AGENT_LIST_INDEX_PREFIX}-`,
  "idx-tokendlg-backfill-",
  "token-charge-stats-",
  "usage-backup-",
  "cli-remote-sync-watermark:",
  "cli-remote-sync-inflight:",
] as const;

export function isRemoteDialogEvidenceExcludedKey(key: string): boolean {
  if (!key) return true;
  if (isTokenStatsKey(key)) return true;
  return LOCAL_ONLY_EVIDENCE_KEY_PREFIXES.some((prefix) =>
    key.startsWith(prefix),
  );
}

const MAX_REMOTE_ERROR_DETAIL_CHARS = 120;
const SAFE_SHORT_ERROR_CODE_RE = /^[A-Za-z0-9_.:-]{1,48}$/;

function sanitizeRemoteDiagnosticText(raw: string): string {
  const singleLine = raw
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, " ")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!singleLine) return "";
  return singleLine
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, "Bearer [REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+)?/g, "[REDACTED]")
    .replace(/\b(?:sk|rk|pk|nolo|tok)_[A-Za-z0-9_-]{8,}/gi, "[REDACTED]")
    .replace(/\bvault-cred-[A-Za-z0-9_-]+/gi, "[REDACTED]");
}

function clampSingleLine(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  if (maxLen <= 3) return text.slice(0, maxLen);
  return `${text.slice(0, maxLen - 3)}...`;
}

export function extractSafeRemoteErrorDetail(
  status: number,
  bodyText: string,
): string {
  if (status < 400 || status >= 500 || !bodyText) return "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return "";
  }
  if (!isRecord(parsed)) return "";

  const rawCodeCandidates = [
    parsed.code,
    isRecord(parsed.error) ? parsed.error.code : undefined,
    typeof parsed.error === "string" ? parsed.error : undefined,
    parsed.reason,
  ];
  let code = "";
  let fallbackMessageFromError = "";
  for (const candidate of rawCodeCandidates) {
    if (typeof candidate !== "string") continue;
    const cleaned = sanitizeRemoteDiagnosticText(candidate);
    if (!cleaned) continue;
    if (SAFE_SHORT_ERROR_CODE_RE.test(cleaned)) {
      code = cleaned;
      break;
    }
    if (!fallbackMessageFromError) {
      fallbackMessageFromError = cleaned;
    }
  }

  const rawMessageCandidates = [
    parsed.message,
    isRecord(parsed.error) ? parsed.error.message : undefined,
    fallbackMessageFromError,
  ];
  let message = "";
  for (const candidate of rawMessageCandidates) {
    if (typeof candidate !== "string") continue;
    const cleaned = sanitizeRemoteDiagnosticText(candidate);
    if (cleaned && cleaned !== code) {
      message = cleaned;
      break;
    }
  }

  if (!code && !message) return "";

  const payload: Record<string, string> = {};
  if (code) payload.code = code;
  if (message) payload.message = message;
  let serialized = JSON.stringify(payload);
  if (serialized.length <= MAX_REMOTE_ERROR_DETAIL_CHARS) {
    return serialized;
  }

  if (code && message) {
    const baseLen = JSON.stringify({ code, message: "" }).length;
    const budget = MAX_REMOTE_ERROR_DETAIL_CHARS - baseLen;
    if (budget >= 8) {
      serialized = JSON.stringify({
        code,
        message: clampSingleLine(message, budget),
      });
      if (serialized.length <= MAX_REMOTE_ERROR_DETAIL_CHARS) return serialized;
    }
    serialized = JSON.stringify({ code });
    return serialized.length <= MAX_REMOTE_ERROR_DETAIL_CHARS
      ? serialized
      : clampSingleLine(serialized, MAX_REMOTE_ERROR_DETAIL_CHARS);
  }

  if (message) {
    const baseLen = JSON.stringify({ message: "" }).length;
    const budget = MAX_REMOTE_ERROR_DETAIL_CHARS - baseLen;
    return budget > 0
      ? JSON.stringify({ message: clampSingleLine(message, budget) })
      : "";
  }

  return clampSingleLine(serialized, MAX_REMOTE_ERROR_DETAIL_CHARS);
}

export function prepareRemoteDialogEvidenceRecord(
  key: string,
  value: any,
  options?: { isAcceptedBatchMember?: boolean; fallbackAgentKey?: string },
) {
  const record = isRecord(value) ? { ...value } : {};
  if (
    key.includes("-msg-") &&
    (typeof record.type !== "string" ||
      !record.type.trim() ||
      record.type === "message")
  ) {
    record.type = "msg";
  }
  if (key.startsWith("token-") && !isTokenStatsKey(key)) {
    if (typeof record.type !== "string" || !record.type.trim()) {
      record.type = "token";
    }
    const hasAgentId =
      typeof record.agentId === "string" && record.agentId.trim().length > 0;
    const fallbackAgent = asOptionalTrimmedString(options?.fallbackAgentKey);
    if (!hasAgentId && fallbackAgent) {
      record.agentId = fallbackAgent;
    }
  }
  // CLI admission is local, not a server-minted user-batch claim. Keep the
  // durable local queue untouched and upload only its evidence. Records carrying
  // server authority fields still go through the server's replication guard.
  const metadata = record.metadata;
  if (key.includes("-msg-") && record.role === "user" && isRecord(metadata) &&
      metadata.queueState === "accepted" &&
      (metadata.cliBatchPhase === "requested" || metadata.cliBatchPhase === "completed" ||
       (typeof metadata.cliBatchId === "string" && metadata.cliBatchId.length > 0) ||
       options?.isAcceptedBatchMember === true) &&
      !hasReservedBatchAuthority(metadata)) {
    const { queueState: _localQueueState, ...evidenceMetadata } = metadata;
    record.metadata = evidenceMetadata;
  }
  return record;
}

async function collectAcceptedUserBatchMessageKeys(
  ops: ReadonlyArray<{ type: string; key: string; value: any }>,
  localStore?: Pick<HybridRecordStore, "iterator">,
): Promise<Set<string>> {
  const memberKeys = new Set<string>();
  const collectReceipt = (op: { type: string; key: string; value: any }) => {
    if (op.type !== "put" || !op.key.includes("-msg-")) return;
    const record = op.value;
    if (!isRecord(record) || record.role !== "user" || !isRecord(record.metadata)) return;
    const metadata = record.metadata;
    if (
      metadata.cliBatchPhase !== "requested" &&
      metadata.cliBatchPhase !== "completed"
    ) {
      return;
    }
    if (hasReservedBatchAuthority(record) || hasReservedBatchAuthority(metadata)) return;
    if (!Array.isArray(metadata.acceptedUserMessageIds)) return;
    const match = /^((?:dialog-[^]+?)-msg-)[^]+$/.exec(op.key);
    if (!match) return;
    const prefix = match[1];
    for (const memberId of metadata.acceptedUserMessageIds) {
      if (typeof memberId === "string" && memberId.length > 0) {
        memberKeys.add(`${prefix}${memberId}`);
      }
    }
  };
  for (const op of ops) collectReceipt(op);
  // saveTurn/replay may select only one legacy member. Its receipt is durable
  // local context, not necessarily part of the current upload. Resolve that
  // context without expanding the upload/capture selection or rewriting history.
  const prefixes = new Set<string>();
  for (const op of ops) {
    const record = op.value;
    if (op.type !== "put" || memberKeys.has(op.key) || record?.role !== "user" ||
        record?.metadata?.queueState !== "accepted" || hasReservedBatchAuthority(record.metadata) ||
        record.metadata.cliBatchPhase === "requested" || record.metadata.cliBatchPhase === "completed" ||
        (typeof record.metadata.cliBatchId === "string" && record.metadata.cliBatchId.length > 0)) continue;
    const prefix = typeof record.dialogId === "string"
      ? `dialog-${record.dialogId}-msg-`
      : /^((?:dialog-[^]+?)-msg-)[^]+$/.exec(op.key)?.[1];
    if (prefix && op.key.startsWith(prefix)) prefixes.add(prefix);
  }
  if (localStore) {
    for (const prefix of prefixes) {
      for await (const [key, value] of localStore.iterator({ gte: prefix, lt: `${prefix}\uffff` })) {
        // Do not trust an iterator implementation to enforce its requested range.
        if (key.startsWith(prefix)) collectReceipt({ type: "put", key, value });
      }
    }
  }
  return memberKeys;
}

function normalizeRemoteSubjectRef(value: unknown) {
  if (!isRecord(value)) return null;
  const kind = asOptionalTrimmedString(value.kind);
  const id = asOptionalTrimmedString(value.id);
  if (!kind || !id) return null;
  const role = asOptionalTrimmedString(value.role);
  return { kind, id, ...(role ? { role } : {}) };
}

function mergeRemoteSubjectRefs(...groups: unknown[]) {
  const refs: Array<{ kind: string; id: string; role?: string }> = [];
  const seen = new Set<string>();
  for (const group of groups) {
    if (!Array.isArray(group)) continue;
    for (const item of group) {
      const ref = normalizeRemoteSubjectRef(item);
      if (!ref) continue;
      const key = `${ref.kind}\0${ref.id}\0${ref.role ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      refs.push(ref);
    }
  }
  return refs;
}

function resolveParentAgentKeyFromDialog(parentDialog: Record<string, any>) {
  const primaryKey = asOptionalTrimmedString(parentDialog.primaryAgentKey);
  if (primaryKey) return primaryKey;
  const agentKey = asOptionalTrimmedString(parentDialog.agentKey);
  if (agentKey) return agentKey;
  if (Array.isArray(parentDialog.agentKeys)) {
    for (const item of parentDialog.agentKeys) {
      const normalized = asOptionalTrimmedString(item);
      if (normalized) return normalized;
    }
  }
  return undefined;
}

function clipLocalWakeEvidence(value: unknown, max = 1200) {
  if (typeof value !== "string") return undefined;
  const compact = clipCompactText(value, max);
  return compact || undefined;
}

export function buildLocalWakeDisplayText(args: {
  label?: string;
  terminalStatus: string;
  durationMs?: number;
}) {
  const title = typeof args.label === "string" ? args.label.trim() : "";
  const duration =
    typeof args.durationMs === "number" && args.durationMs >= 0
      ? formatDuration(args.durationMs)
      : "";
  // 展示措辞与本地 run 终态唤醒同源（共享展示模型 + CLI 后台任务通知），
  // 屏幕上不再出现 run / [done] 这类机器词。
  return buildCliNoticeText([
    { title, status: args.terminalStatus, duration },
  ]);
}

function buildLocalParentWakeMessage(args: {
  childAgentKey: string;
  childDialogId: string;
  childDialogKey: string;
  childEvidenceSummary?: string;
}) {
  return [
    "A child agent dialog you started has reached a terminal status.",
    "",
    `childDialogId: ${args.childDialogId}`,
    `childDialogKey: ${args.childDialogKey}`,
    `childAgentKey: ${args.childAgentKey}`,
    "status: done",
    ...(args.childEvidenceSummary
      ? ["", "childEvidenceSummary:", args.childEvidenceSummary]
      : []),
    "",
    "Read the childEvidenceSummary and decide the next step yourself. This wake came from a local CLI run, so completion evidence is the synced child dialog, subjectRefs, commits, artifacts, and test output rather than a server-side child process.",
  ].join("\n");
}

// ── throttled batch helpers ──────────────────────────────────────────────
//
// 服务端 db write 限流 120 次/分/IP；补同步大差集突发会直接打满。
// 写循环按批执行：每批最多 `EVIDENCE_WRITE_BATCH_SIZE` 条并发，批间 sleep
// `EVIDENCE_WRITE_BATCH_GAP_MS`。批间 fail-fast：某批任一写失败即抛出，
// 后续批不再派发（此前无界 Promise.all 失败时其余写已在途）。失败由调用方
// 的 try/catch 兜底，这里只做节流。
const EVIDENCE_WRITE_BATCH_SIZE = 4;
const EVIDENCE_WRITE_BATCH_GAP_MS = 300;

async function defaultEvidenceSleep(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 按批并发执行写入任务，批间节流。保持输入顺序语义（前一批全部完成后
 * 才开始下一批），避免乱序覆盖。
 */
async function runThrottledBatches<T>(
  items: readonly T[],
  run: (item: T) => Promise<void>,
  options: { batchSize?: number; batchGapMs?: number; sleep?: (ms: number) => Promise<void> } = {},
) {
  const batchSize = options.batchSize ?? EVIDENCE_WRITE_BATCH_SIZE;
  const batchGapMs = options.batchGapMs ?? EVIDENCE_WRITE_BATCH_GAP_MS;
  const sleep = options.sleep ?? defaultEvidenceSleep;
  for (let i = 0; i < items.length; i += batchSize) {
    const batch = items.slice(i, i + batchSize);
    await Promise.all(batch.map((item) => run(item)));
    if (i + batchSize < items.length) {
      await sleep(batchGapMs);
    }
  }
}

// ── remote record I/O ────────────────────────────────────────────────────

export async function postRemoteRecord(args: {
  authToken: string;
  data: any;
  fallbackAgentKey?: string;
  fetchImpl: CliFetchImpl;
  isAcceptedBatchMember?: boolean;
  key: string;
  serverUrl: string;
  userId: string;
}) {
  const signal = AbortSignal.timeout(remoteDialogSyncTimeout());
  const response = await fetchWithTransientRetry(
    args.fetchImpl,
    `${args.serverUrl}/api/v1/db/write/`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${args.authToken}`,
      },
      body: JSON.stringify({
        customKey: args.key,
        userId: args.userId,
        data: prepareRemoteDialogEvidenceRecord(args.key, args.data, {
          fallbackAgentKey: args.fallbackAgentKey,
          isAcceptedBatchMember: args.isAcceptedBatchMember,
        }),
      }),
      signal,
    },
    // evidence 写是 customKey 幂等覆盖写（同 key 重写结果相同），
    // 因此 502 重试安全：即便前一次已被服务端处理，重写结果不变。
    // 402（ledger append conflict）同样幂等可重试：token 记录同 key
    // 覆盖写 + 扣费幂等键（token:<key>）在 prepare 阶段短路 duplicate，
    // 重试不会双扣。服务端 chargeTokenUsageWithLedger 内部已带 conflict
    // 重试，走到 402 说明多重冲突，客户端再退避重试一轮兜底。
    // Effect v4 迁移锚点：白名单重试 ≈ Effect.retry({ while: res =>
    // retryableStatuses.has(res.status), schedule: Schedule.exponential })，
    // 退避/抖动由 Schedule 组合表达，测试用 TestClock 免真实 sleep。
    {
      retryableStatuses: new Set([402, 429, 502, 503]),
      // Share the deadline across the requests and Retry-After backoff.
      sleep: async (ms) => {
        try { await sleepWithSignal(ms, undefined, { signal }); }
        catch (error) { throw signal.aborted ? signal.reason : error; }
      },
    },
  );
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    const detail = extractSafeRemoteErrorDetail(response.status, text);
    throw new Error(
      detail
        ? `remote dialog evidence write failed: HTTP ${response.status} ${detail}`
        : `remote dialog evidence write failed: HTTP ${response.status}`,
    );
  }
}

async function readRemoteRecord(args: {
  authToken: string;
  fetchImpl: CliFetchImpl;
  key: string;
  serverUrl: string;
}) {
  const response = await args.fetchImpl(
    `${args.serverUrl}/api/v1/db/read/${encodeURIComponent(args.key)}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${args.authToken}`,
      },
      signal: AbortSignal.timeout(remoteDialogSyncTimeout()),
    },
  );
  if (!response.ok) return null;
  const payload = await response.json().catch(() => null);
  return payload?.data && typeof payload.data === "object"
    ? payload.data
    : null;
}

// ── parent dialog wake ───────────────────────────────────────────────────

async function maybeWakeParentDialogAfterLocalSync(args: {
  authToken: string;
  childDialogKey: string;
  childDialogRecord: Record<string, any>;
  fetchImpl: CliFetchImpl;
  input: AgentRuntimeSaveTurnInput;
  serverUrl: string;
  userId: string;
}) {
  if (args.input.runtimeContext?.parentWakeOnTerminal !== true) return;
  if (args.childDialogRecord.parentWake?.terminalNotifiedAt) return;
  const parentDialogId = asOptionalTrimmedString(
    args.childDialogRecord.parentDialogId,
  );
  if (!parentDialogId) return;

  const parentDialogKey = `dialog-${args.userId}-${parentDialogId}`;
  const parentDialog = await readRemoteRecord({
    authToken: args.authToken,
    fetchImpl: args.fetchImpl,
    key: parentDialogKey,
    serverUrl: args.serverUrl,
  });
  if (!parentDialog) return;
  const parentAgentKey = resolveParentAgentKeyFromDialog(parentDialog);
  if (!parentAgentKey) return;

  const childDialogId = asOptionalTrimmedString(args.childDialogRecord.id);
  if (!childDialogId) return;
  const subjectRefs = mergeRemoteSubjectRefs(
    args.childDialogRecord.subjectRefs,
    [{ kind: "dialog", id: childDialogId, role: "completed-child-dialog" }],
  );
  const wakeResponse = await args.fetchImpl(`${args.serverUrl}/api/agent/run`, {
    method: "POST",
    signal: AbortSignal.timeout(remoteDialogSyncTimeout()),
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${args.authToken}`,
    },
    body: JSON.stringify({
      agentKey: parentAgentKey,
      userInput: buildLocalParentWakeMessage({
        childAgentKey:
          args.childDialogRecord.primaryAgentKey ?? args.input.agentKey,
        childDialogId,
        childDialogKey: args.childDialogKey,
        childEvidenceSummary: clipLocalWakeEvidence(args.input.result.content),
      }),
      background: true,
      continueDialogId: parentDialogId,
      runtimeContext: {
        surface: "cli",
        host: "terminal",
        runtime: "bun",
        entrypoint: "agent-runtime:parent-child-terminal-wake",
        wakeChildDialogKey: args.childDialogKey,
        wakeTerminalStatus: "done",
        wakeDisplayText: buildLocalWakeDisplayText({
          label: args.childDialogRecord.taskLabel ?? args.childDialogRecord.title,
          terminalStatus: "done",
        }),
        subjectRefs,
      },
    }),
  });
  if (!wakeResponse.ok) {
    const text = await wakeResponse.text().catch(() => "");
    const detail = extractSafeRemoteErrorDetail(wakeResponse.status, text);
    throw new Error(
      detail
        ? `parent dialog wake failed: HTTP ${wakeResponse.status} ${detail}`
        : `parent dialog wake failed: HTTP ${wakeResponse.status}`,
    );
  }

  const notifiedAt = Date.now();
  await postRemoteRecord({
    authToken: args.authToken,
    data: {
      ...args.childDialogRecord,
      parentWake: {
        terminalNotifiedAt: notifiedAt,
        terminalStatus: "done",
        parentDialogId,
        childDialogId,
      },
      updatedAt: new Date(notifiedAt).toISOString(),
    },
    fetchImpl: args.fetchImpl,
    key: args.childDialogKey,
    serverUrl: args.serverUrl,
    userId: args.userId,
  });
}

// ── remote turn authority sync + watermarks ─────────────────────────────

export type RemoteDialogSyncUnsyncedReason =
  | "remote_invalid_request"
  | "remote_commit_unsupported"
  | "remote_commit_uncertain"
  | "remote_conflict"
  | "remote_busy"
  | "remote_payload_too_large"
  | "remote_auth_required"
  | "remote_transient"
  | "remote_forbidden"
  | "remote_not_found";

export type RemoteDialogSyncResult =
  | { attempted: false }
  | { attempted: true; synced: true; dialogRevision?: number }
  | {
      attempted: true;
      synced: false;
      reason: RemoteDialogSyncUnsyncedReason;
      remoteSyncSkippedReason: RemoteDialogSyncUnsyncedReason;
      httpStatus: number;
      serverStatus?: string;
      activeTurn?: DialogActiveTurnSummary | null;
      dialogRevision?: number;
      expectedRevision?: number;
      actualRevision?: number;
      detail?: string;
    };

export type RemoteDialogMetadataPatchResult =
  | { attempted: false }
  | { attempted: true; patched: true; dialogRevision: number; replayed: boolean }
  | {
      attempted: true;
      patched: false;
      reason: RemoteDialogSyncUnsyncedReason;
      httpStatus: number;
      serverStatus?: string;
      detail?: string;
    };

const storeRemoteRevisionWatermarks = new WeakMap<object, Map<string, number>>();
const fallbackRemoteRevisionWatermarks = new Map<string, number>();

export type RemoteIdleSyncCommitPayload = {
  dialogRef: DialogTurnRef;
  mode: "idle_sync";
  baseRevision: number;
  commandId: string;
  dialogRecord: Record<string, unknown>;
  messageRecords: Array<{ key: string; value: Record<string, unknown> }>;
};

export type RemoteSyncInflightRecord = {
  serverOrigin: string;
  payload: RemoteIdleSyncCommitPayload;
  createdAt: number;
};

const storeInflightCommits = new WeakMap<object, Map<string, RemoteSyncInflightRecord>>();
const fallbackInflightCommits = new Map<string, RemoteSyncInflightRecord>();

export function remoteSyncWatermarkRecordKey(serverOrigin: string, dialogKey: string): string {
  const normalizedOrigin = normalizeServerOrigin(serverOrigin);
  return `cli-remote-sync-watermark:${encodeURIComponent(normalizedOrigin)}:${dialogKey}`;
}

export function remoteSyncInflightRecordPrefix(serverOrigin: string, dialogKey: string): string {
  const normalizedOrigin = normalizeServerOrigin(serverOrigin);
  return `cli-remote-sync-inflight:${encodeURIComponent(normalizedOrigin)}:${dialogKey}:`;
}

export function remoteSyncInflightRecordKey(
  serverOrigin: string,
  dialogKey: string,
  commandId: string,
): string {
  return `${remoteSyncInflightRecordPrefix(serverOrigin, dialogKey)}${encodeURIComponent(commandId)}`;
}

function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalJsonStringify(item))).join(",")}]`;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const entries: string[] = [];
    for (const key of Object.keys(obj).sort()) {
      const prop = obj[key];
      if (prop === undefined) continue;
      entries.push(`${JSON.stringify(key)}:${canonicalJsonStringify(prop)}`);
    }
    return `{${entries.join(",")}}`;
  }
  return "null";
}

function fingerprintIdleSyncContent(args: {
  dialogRecord: Record<string, unknown>;
  messageRecords: Array<{ key: string; value: Record<string, unknown> }>;
}): string {
  return canonicalJsonStringify({
    dialogRecord: args.dialogRecord,
    messageRecords: args.messageRecords,
  });
}

function watermarkKey(serverUrl: string, dialogKey: string): string {
  return `${normalizeServerOrigin(serverUrl)}\0${dialogKey}`;
}

function getWatermarkMap(localStore?: object): Map<string, number> {
  if (!localStore || typeof localStore !== "object") {
    return fallbackRemoteRevisionWatermarks;
  }
  let map = storeRemoteRevisionWatermarks.get(localStore);
  if (!map) {
    map = new Map<string, number>();
    storeRemoteRevisionWatermarks.set(localStore, map);
  }
  return map;
}

export function getKnownRemoteDialogRevision(args: {
  serverUrl: string;
  dialogKey: string;
  localStore?: object;
}): number | undefined {
  return getWatermarkMap(args.localStore).get(watermarkKey(args.serverUrl, args.dialogKey));
}

function setKnownRemoteDialogRevision(args: {
  serverUrl: string;
  dialogKey: string;
  revision: number;
  localStore?: object;
}): void {
  if (typeof args.revision !== "number" || !Number.isFinite(args.revision) || args.revision < 0) {
    return;
  }
  // Strictly monotonic over confirmed 200 committed receipts (never downgraded
  // by replaying an older WAL, and never updated from 409 conflict bodies).
  const map = getWatermarkMap(args.localStore);
  const key = watermarkKey(args.serverUrl, args.dialogKey);
  const prev = map.get(key);
  const next = prev !== undefined ? Math.max(prev, args.revision) : args.revision;
  map.set(key, next);
}

export function resetRemoteDialogSyncWatermarksForTest(): void {
  fallbackRemoteRevisionWatermarks.clear();
  fallbackInflightCommits.clear();
}

async function postDialogTurnEndpoint(args: {
  serverUrl: string;
  authToken: string;
  fetchImpl: CliFetchImpl;
  endpoint: "commit" | "metadata";
  body: Record<string, unknown>;
}) {
  const response = await fetchWithTransientRetry(
    args.fetchImpl,
    `${args.serverUrl}/api/v1/dialogs/turn/${args.endpoint}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${args.authToken}`,
      },
      body: JSON.stringify(args.body),
      signal: AbortSignal.timeout(remoteDialogSyncTimeout()),
    },
    // commit(idle_sync)/metadata are idempotent on commandId, so retrying
    // transient 402/429/502/503 is safe; 400/403/404/405/409/413/501 are never retried.
    { retryableStatuses: new Set([402, 429, 502, 503]) },
  );
  let bodyText = "";
  let bodyReadFailed = false;
  try {
    bodyText = await response.text();
  } catch {
    bodyReadFailed = true;
  }
  let parsed: Record<string, unknown> | null = null;
  let jsonInvalid = false;
  if (!bodyReadFailed && bodyText) {
    try {
      const json = JSON.parse(bodyText);
      if (isRecord(json)) parsed = json;
      else jsonInvalid = true;
    } catch {
      parsed = null;
      jsonInvalid = true;
    }
  }
  return { response, bodyText, parsed, bodyReadFailed, jsonInvalid };
}

function classifyRemoteTurnFailure(args: {
  status: number;
  bodyText: string;
  parsed: Record<string, unknown> | null;
}): {
  reason: RemoteDialogSyncUnsyncedReason;
  httpStatus: number;
  serverStatus?: string;
  activeTurn?: DialogActiveTurnSummary | null;
  dialogRevision?: number;
  expectedRevision?: number;
  actualRevision?: number;
  detail?: string;
} | null {
  const { status, bodyText, parsed } = args;
  const serverStatus = typeof parsed?.status === "string" ? parsed.status : undefined;
  const detail = extractSafeRemoteErrorDetail(status, bodyText) || undefined;
  const failure = (reason: RemoteDialogSyncUnsyncedReason) => ({
    reason,
    httpStatus: status,
    ...(serverStatus ? { serverStatus } : {}),
    ...(detail ? { detail } : {}),
  });
  if (status === 401 || status === 403) return failure("remote_auth_required");
  if ((status === 408 || status === 429 || (status >= 500 && status <= 599)) &&
      !(status === 501 && serverStatus === "atomic_batch_unsupported")) {
    return failure("remote_transient");
  }
  if (serverStatus === "forbidden") return failure("remote_forbidden");
  if (status === 400) return failure("remote_invalid_request");
  if (
    status === 404 ||
    status === 405 ||
    serverStatus === "atomic_batch_unsupported"
  ) {
    return {
      reason: status === 404 && serverStatus === "not_found" ? "remote_not_found" : "remote_commit_unsupported",
      httpStatus: status,
      ...(serverStatus ? { serverStatus } : {}),
      ...(detail ? { detail } : {}),
    };
  }
  if (status === 413 || serverStatus === "payload_too_large") {
    return {
      reason: "remote_payload_too_large",
      httpStatus: status,
      ...(serverStatus ? { serverStatus } : {}),
      ...(detail ? { detail } : {}),
    };
  }
  if (status === 409) {
    const activeTurn = parsed && "activeTurn" in parsed
      ? (parsed.activeTurn as DialogActiveTurnSummary | null)
      : undefined;
    const dialogRevision = typeof parsed?.dialogRevision === "number" ? parsed.dialogRevision : undefined;
    const expectedRevision = typeof parsed?.expectedRevision === "number" ? parsed.expectedRevision : undefined;
    const actualRevision = typeof parsed?.actualRevision === "number" ? parsed.actualRevision : undefined;
    return {
      reason: serverStatus === "busy" ? "remote_busy" : "remote_conflict",
      httpStatus: 409,
      ...(serverStatus ? { serverStatus } : {}),
      ...(activeTurn !== undefined ? { activeTurn } : {}),
      ...(dialogRevision !== undefined ? { dialogRevision } : {}),
      ...(expectedRevision !== undefined ? { expectedRevision } : {}),
      ...(actualRevision !== undefined ? { actualRevision } : {}),
      ...(detail ? { detail } : {}),
    };
  }
  return null;
}

export async function patchRemoteDialogMetadata(args: {
  env: EnvLike;
  fetchImpl: CliFetchImpl;
  userId: string;
  dialogId: string;
  patch: DialogMetadataPatch;
  expectedTitleUpdatedAt?: string | null;
  commandId?: string;
  localStore?: Pick<HybridRecordStore, "iterator">;
}): Promise<RemoteDialogMetadataPatchResult> {
  const serverUrl = resolveRuntimeServerUrl(args.env);
  const authToken = resolveRuntimeAuthToken(args.env);
  if (!serverUrl || !authToken || args.userId === "local") {
    return { attempted: false };
  }
  const dialogKey = `dialog-${args.userId}-${args.dialogId}`;
  return runKeyed(`remote-sync:${serverUrl}:${dialogKey}`, async () => {
    const dialogRef: DialogTurnRef = { userId: args.userId, dialogId: args.dialogId };
    const { response, bodyText, parsed } = await postDialogTurnEndpoint({
      serverUrl,
      authToken,
      fetchImpl: args.fetchImpl,
      endpoint: "metadata",
      body: {
        dialogRef,
        ...(args.commandId ? { commandId: sanitizeDialogTurnIdentifier(args.commandId, "meta") } : {}),
        patch: args.patch,
        ...(args.expectedTitleUpdatedAt !== undefined
          ? { expectedTitleUpdatedAt: args.expectedTitleUpdatedAt }
          : {}),
      },
    });
    if (response.ok && parsed?.status === "patched" && typeof parsed.dialogRevision === "number") {
      // Metadata/title PATCH never advances full-turn remoteSyncedRevision / commit baseRevision.
      return {
        attempted: true,
        patched: true,
        dialogRevision: parsed.dialogRevision,
        replayed: parsed.replayed === true,
      };
    }
    const classified = classifyRemoteTurnFailure({
      status: response.status,
      bodyText,
      parsed,
    });
    if (classified) {
      return { attempted: true, patched: false, ...classified };
    }
    if (!response.ok) {
      const detail = extractSafeRemoteErrorDetail(response.status, bodyText);
      throw new Error(
        detail
          ? `remote dialog metadata patch failed: HTTP ${response.status} ${detail}`
          : `remote dialog metadata patch failed: HTTP ${response.status}`,
      );
    }
    return {
      attempted: true,
      patched: false,
      reason: "remote_commit_unsupported",
      httpStatus: response.status,
      ...(typeof parsed?.status === "string" ? { serverStatus: parsed.status } : {}),
    };
  });
}

type LocalSyncMetadataStore = Partial<Pick<HybridRecordStore, "read" | "write" | "batch" | "iterator">> & {
  del?: (key: string) => Promise<unknown>;
  batchWrite?: (
    ops: Array<{ type: "put"; key: string; value: any } | { type: "del"; key: string }>,
  ) => Promise<unknown>;
  conditionalPut?: (
    key: string,
    expectedRevision: number | null,
    value: unknown,
  ) => Promise<{ status: "updated" | "conflict" }>;
};

function getInflightMap(localStore?: object): Map<string, RemoteSyncInflightRecord> {
  if (!localStore || typeof localStore !== "object") {
    return fallbackInflightCommits;
  }
  let map = storeInflightCommits.get(localStore);
  if (!map) {
    map = new Map<string, RemoteSyncInflightRecord>();
    storeInflightCommits.set(localStore, map);
  }
  return map;
}

function parseInflightRecordRow(args: {
  row: unknown;
  normalizedOrigin: string;
  dialogRef: DialogTurnRef;
}): RemoteSyncInflightRecord | null {
  const { row, normalizedOrigin, dialogRef } = args;
  if (
    !isRecord(row) ||
    row.cleared === true ||
    row.serverOrigin !== normalizedOrigin ||
    !isRecord(row.payload) ||
    row.payload.mode !== "idle_sync" ||
    !isRecord(row.payload.dialogRef) ||
    row.payload.dialogRef.userId !== dialogRef.userId ||
    row.payload.dialogRef.dialogId !== dialogRef.dialogId ||
    typeof row.payload.baseRevision !== "number" ||
    typeof row.payload.commandId !== "string" ||
    !row.payload.commandId ||
    !isRecord(row.payload.dialogRecord) ||
    !Array.isArray(row.payload.messageRecords)
  ) {
    return null;
  }
  return {
    serverOrigin: normalizedOrigin,
    payload: row.payload as RemoteIdleSyncCommitPayload,
    createdAt: typeof row.createdAt === "number" ? row.createdAt : Date.now(),
  };
}

async function readInflightRecordsLocally(args: {
  localStore?: LocalSyncMetadataStore;
  serverOrigin: string;
  dialogKey: string;
  dialogRef: DialogTurnRef;
  currentCommandId: string;
}): Promise<RemoteSyncInflightRecord[]> {
  const normalizedOrigin = normalizeServerOrigin(args.serverOrigin);
  const prefix = remoteSyncInflightRecordPrefix(normalizedOrigin, args.dialogKey);
  const byCommandId = new Map<string, RemoteSyncInflightRecord>();

  for (const [key, entry] of getInflightMap(args.localStore)) {
    if (!key.startsWith(prefix)) continue;
    const parsed = parseInflightRecordRow({
      row: entry,
      normalizedOrigin,
      dialogRef: args.dialogRef,
    });
    if (parsed) {
      byCommandId.set(parsed.payload.commandId, parsed);
    }
  }

  if (typeof args.localStore?.iterator === "function") {
    // Do NOT swallow iterator errors: skipping prefix scan on an iterator-capable
    // store could hide an earlier unconfirmed WAL and advance a new commit blindly.
    for await (const [key, row] of args.localStore.iterator({
      gte: prefix,
      lt: `${prefix}\uffff`,
    })) {
      if (!key.startsWith(prefix)) continue;
      const parsed = parseInflightRecordRow({
        row,
        normalizedOrigin,
        dialogRef: args.dialogRef,
      });
      if (parsed) {
        byCommandId.set(parsed.payload.commandId, parsed);
      } else if (isRecord(row) && row.cleared === true) {
        const cmd = decodeURIComponent(key.slice(prefix.length));
        byCommandId.delete(cmd);
      }
    }
  } else if (typeof args.localStore?.read === "function") {
    const pointKey = remoteSyncInflightRecordKey(
      normalizedOrigin,
      args.dialogKey,
      args.currentCommandId,
    );
    const row = await args.localStore.read(pointKey, { remote: false }).catch(() => null);
    const parsed = parseInflightRecordRow({
      row,
      normalizedOrigin,
      dialogRef: args.dialogRef,
    });
    if (parsed) {
      byCommandId.set(parsed.payload.commandId, parsed);
    }
  }

  return [...byCommandId.values()].sort(
    (a, b) => a.createdAt - b.createdAt || a.payload.commandId.localeCompare(b.payload.commandId),
  );
}

async function persistInflightRecordLocally(args: {
  localStore?: LocalSyncMetadataStore;
  serverOrigin: string;
  dialogKey: string;
  payload: RemoteIdleSyncCommitPayload;
}): Promise<void> {
  const normalizedOrigin = normalizeServerOrigin(args.serverOrigin);
  const key = remoteSyncInflightRecordKey(
    normalizedOrigin,
    args.dialogKey,
    args.payload.commandId,
  );
  const record: RemoteSyncInflightRecord = {
    serverOrigin: normalizedOrigin,
    payload: args.payload,
    createdAt: Date.now(),
  };
  if (typeof args.localStore?.write === "function") {
    await args.localStore.write(key, record);
  }
  getInflightMap(args.localStore).set(key, record);
}

async function clearInflightRecordLocally(args: {
  localStore?: LocalSyncMetadataStore;
  serverOrigin: string;
  dialogKey: string;
  commandId: string;
}): Promise<void> {
  const normalizedOrigin = normalizeServerOrigin(args.serverOrigin);
  const key = remoteSyncInflightRecordKey(normalizedOrigin, args.dialogKey, args.commandId);
  getInflightMap(args.localStore).delete(key);
  if (typeof args.localStore?.del === "function") {
    await args.localStore.del(key).catch(() => {});
  } else if (typeof args.localStore?.write === "function") {
    await args.localStore
      .write(key, { serverOrigin: normalizedOrigin, cleared: true, updatedAt: Date.now() })
      .catch(() => {});
  }
}

function readValidWatermarkSyncedRevision(args: {
  row: unknown;
  normalizedOrigin: string;
  dialogKey: string;
}): number | undefined {
  const { row, normalizedOrigin, dialogKey } = args;
  if (
    isRecord(row) &&
    row.serverOrigin === normalizedOrigin &&
    row.dialogKey === dialogKey &&
    typeof row.syncedRevision === "number" &&
    Number.isFinite(row.syncedRevision) &&
    row.syncedRevision >= 0
  ) {
    return row.syncedRevision;
  }
  return undefined;
}

type RemoteDialogWatermarkScope = {
  localStore?: LocalSyncMetadataStore;
  serverOrigin: string;
  dialogKey: string;
};

async function readPersistedWatermarkRow(args: RemoteDialogWatermarkScope): Promise<unknown> {
  return await args.localStore?.read?.(
    remoteSyncWatermarkRecordKey(args.serverOrigin, args.dialogKey), { remote: false },
  );
}

export async function readPersistedRemoteDialogRevision(args: RemoteDialogWatermarkScope): Promise<number | undefined> {
  return readValidWatermarkSyncedRevision({
    row: await readPersistedWatermarkRow(args),
    normalizedOrigin: normalizeServerOrigin(args.serverOrigin),
    dialogKey: args.dialogKey,
  });
}

function makeWatermarkRecord(args: RemoteDialogWatermarkScope & { revision: number }) {
  return {
    serverOrigin: normalizeServerOrigin(args.serverOrigin),
    dialogKey: args.dialogKey,
    syncedRevision: args.revision,
    updatedAt: Date.now(),
  };
}

const WATERMARK_CAS_ATTEMPTS = 5;

function readWatermarkCasRevision(row: unknown, key: string): number | null {
  if (row === null || row === undefined) return null;
  if (!isRecord(row) || typeof row.revision !== "number" || !Number.isSafeInteger(row.revision) || row.revision < 1) {
    throw new Error(`Malformed watermark record missing valid CAS revision for ${key}`);
  }
  return row.revision;
}

async function advanceWatermarkWithCas(
  args: RemoteDialogWatermarkScope & { revision: number },
  store: Required<Pick<LocalSyncMetadataStore, "read" | "conditionalPut">>,
): Promise<number>;
async function advanceWatermarkWithCas(
  args: RemoteDialogWatermarkScope & { revision: number },
  store: Required<Pick<LocalSyncMetadataStore, "read" | "conditionalPut">>,
  canAdvance: () => Promise<boolean>,
): Promise<number | undefined>;
async function advanceWatermarkWithCas(
  args: RemoteDialogWatermarkScope & { revision: number },
  store: Required<Pick<LocalSyncMetadataStore, "read" | "conditionalPut">>,
  canAdvance?: () => Promise<boolean>,
): Promise<number | undefined> {
  const record = makeWatermarkRecord(args);
  const key = remoteSyncWatermarkRecordKey(record.serverOrigin, record.dialogKey);
  for (let attempt = 0; attempt < WATERMARK_CAS_ATTEMPTS; attempt++) {
    const row = await store.read(key, { remote: false });
    const expected = readWatermarkCasRevision(row, key);
    const current = readValidWatermarkSyncedRevision({
      row, normalizedOrigin: record.serverOrigin, dialogKey: record.dialogKey,
    });
    if (current !== undefined && current >= args.revision) return current;
    if (canAdvance && !(await canAdvance())) return undefined;
    const result = await store.conditionalPut(key, expected, { ...record, revision: (expected ?? 0) + 1 });
    if (result.status === "updated") return args.revision;
  }
  throw new Error(`Watermark CAS conflict persisted for ${key}`);
}

function remoteDialogSyncQueueKey(serverOrigin: string, dialogKey: string): string {
  return `remote-sync:${normalizeServerOrigin(serverOrigin)}:${dialogKey}`;
}

/** A downloaded, verified snapshot cannot acknowledge or clear an upload WAL. */
export async function alignCaughtUpRemoteDialogRevision(
  args: RemoteDialogWatermarkScope & { revision: number },
): Promise<boolean> {
  const store = args.localStore;
  if (!store?.read || !store.conditionalPut || !store.iterator) return false;
  const casStore = { read: store.read.bind(store), conditionalPut: store.conditionalPut.bind(store) };
  const iterate = store.iterator.bind(store);
  const prefix = remoteSyncInflightRecordPrefix(args.serverOrigin, args.dialogKey);
  const revision = await advanceWatermarkWithCas(args, casStore, async () => {
    if ([...getInflightMap(store).keys()].some((key) => key.startsWith(prefix))) return false;
    // Unlike replay, even an unreadable/malformed WAL blocks catch-up. Only
    // the explicit cleared marker is safe to skip. Iterator failures escape.
    for await (const [key, row] of iterate({ gte: prefix, lt: `${prefix}\uffff` })) {
      if (key.startsWith(prefix) && !(isRecord(row) && row.cleared === true)) return false;
    }
    return true;
  });
  if (revision === undefined) return false;
  setKnownRemoteDialogRevision({ serverUrl: args.serverOrigin, dialogKey: args.dialogKey, revision, localStore: store });
  return true;
}

async function commitWatermarkAndClearInflightLocally(args: RemoteDialogWatermarkScope & {
  commandId: string;
  revision: number;
}): Promise<number> {
  const watermarkRecord = makeWatermarkRecord(args);
  const normalizedOrigin = watermarkRecord.serverOrigin;
  const watermarkKey = remoteSyncWatermarkRecordKey(normalizedOrigin, args.dialogKey);
  const inflightKey = remoteSyncInflightRecordKey(normalizedOrigin, args.dialogKey, args.commandId);
  const clear = () => clearInflightRecordLocally({ ...args, serverOrigin: normalizedOrigin });
  const { localStore } = args;
  if (localStore?.read && localStore.conditionalPut) {
    const revision = await advanceWatermarkWithCas(args, {
      read: localStore.read.bind(localStore), conditionalPut: localStore.conditionalPut.bind(localStore),
    });
    await clear();
    return revision;
  }
  const existing = await readPersistedRemoteDialogRevision(args);
  if (existing !== undefined && existing >= args.revision) {
    await clear();
    return existing;
  }

  if (typeof args.localStore?.batchWrite === "function") {
    await args.localStore.batchWrite([
      { type: "put", key: watermarkKey, value: watermarkRecord },
      { type: "del", key: inflightKey },
    ]);
    getInflightMap(args.localStore).delete(inflightKey);
    return args.revision;
  }

  if (typeof args.localStore?.batch === "function") {
    await args.localStore.batch([
      { type: "put", key: watermarkKey, value: watermarkRecord },
      {
        type: "put",
        key: inflightKey,
        value: { serverOrigin: normalizedOrigin, cleared: true, updatedAt: Date.now() },
      },
    ]);
    getInflightMap(args.localStore).delete(inflightKey);
    return args.revision;
  }

  if (typeof args.localStore?.write === "function") {
    // No batch capability: persist watermark strictly BEFORE clearing inflight;
    // any watermark write failure propagates and leaves inflight intact.
    await args.localStore.write(watermarkKey, watermarkRecord);
  }
  await clearInflightRecordLocally({
    localStore: args.localStore,
    serverOrigin: normalizedOrigin,
    dialogKey: args.dialogKey,
    commandId: args.commandId,
  });
  return args.revision;
}

// ── sync local dialog evidence to remote ─────────────────────────────────

export type RemoteSyncPutOp = { type: "put"; key: string; value: any };

type ResolvedRemoteSyncTurn = {
  orderedOps: RemoteSyncPutOp[];
  turnPayload: {
    dialogOp: RemoteSyncPutOp;
    dialogId: string;
    dialogKey: string;
    messageOps: RemoteSyncPutOp[];
  } | null;
  extraOps: RemoteSyncPutOp[];
  wakeTargetOp: RemoteSyncPutOp | undefined;
};

export type RemoteDialogSyncTurnCommitInput = {
  dialogId: string;
  dialogOp: RemoteSyncPutOp;
  messageOps: ReadonlyArray<RemoteSyncPutOp>;
  extraOps?: ReadonlyArray<RemoteSyncPutOp>;
};

export type RemoteDialogSyncExtraOnlyInput = {
  dialogId?: undefined;
  dialogOp?: undefined;
  messageOps?: undefined;
  extraOps: ReadonlyArray<RemoteSyncPutOp>;
};

export type RemoteDialogSyncTurnInput =
  | RemoteDialogSyncTurnCommitInput
  | RemoteDialogSyncExtraOnlyInput;

/**
 * Assemble a structured remote dialog turn payload from local write-plan ops
 * plus optional persisted capture sources and auxiliary ops.
 * Deduplicates `-msg-` keys in insertion order (planOps takes precedence over captureSources)
 * and filters local-only / server-authoritative excluded keys from extraOps.
 */
export function buildRemoteDialogSyncTurn(args: {
  dialogId: string;
  userId: string;
  planOps: ReadonlyArray<RemoteSyncPutOp>;
  captureSources?: ReadonlyArray<RemoteSyncPutOp>;
  extraOps?: ReadonlyArray<RemoteSyncPutOp>;
}): RemoteDialogSyncTurnCommitInput {
  const dialogKey = `dialog-${args.userId}-${args.dialogId}`;
  const msgPrefix = `dialog-${args.dialogId}-msg-`;
  const dialogOp = args.planOps.find((op) => op.type === "put" && op.key === dialogKey);
  if (!dialogOp || !dialogOp.value || typeof dialogOp.value !== "object") {
    throw new Error(`Missing dialog header op for ${dialogKey}`);
  }
  const messageOpsByKey = new Map<string, RemoteSyncPutOp>();
  for (const op of args.planOps) {
    if (op.type === "put" && op.key.startsWith(msgPrefix) && !messageOpsByKey.has(op.key)) {
      messageOpsByKey.set(op.key, op);
    }
  }
  for (const op of args.captureSources ?? []) {
    if (op.type === "put" && op.key.startsWith(msgPrefix) && !messageOpsByKey.has(op.key)) {
      messageOpsByKey.set(op.key, op);
    }
  }
  const extraOpsByKey = new Map<string, RemoteSyncPutOp>();
  for (const op of [...args.planOps, ...(args.extraOps ?? [])]) {
    if (
      op.type !== "put" ||
      op.key === dialogKey ||
      op.key.startsWith(msgPrefix) ||
      isRemoteDialogEvidenceExcludedKey(op.key)
    ) {
      continue;
    }
    if (!extraOpsByKey.has(op.key)) {
      extraOpsByKey.set(op.key, op);
    }
  }
  const extraOps = [...extraOpsByKey.values()];
  return {
    dialogId: args.dialogId,
    dialogOp,
    messageOps: [...messageOpsByKey.values()],
    ...(extraOps.length > 0 ? { extraOps } : {}),
  };
}

function resolveStructuredRemoteSyncTurn(
  turn: RemoteDialogSyncTurnInput | undefined,
): ResolvedRemoteSyncTurn {
  if (!turn || typeof turn !== "object") {
    throw new Error("syncLocalDialogEvidenceToRemote requires structured turn input");
  }
  if ("dialogOp" in turn && turn.dialogOp !== undefined) {
    const dialogId = asOptionalTrimmedString(turn.dialogId);
    if (!dialogId || turn.dialogOp.type !== "put" || !asOptionalTrimmedString(turn.dialogOp.key)) {
      throw new Error("Invalid dialogOp or dialogId in remote dialog sync turn");
    }
    const seenMessageKeys = new Set<string>();
    const messageOps: RemoteSyncPutOp[] = [];
    for (const op of turn.messageOps) {
      if (seenMessageKeys.has(op.key)) {
        throw new Error(`Duplicate message key in remote dialog sync turn: ${op.key}`);
      }
      seenMessageKeys.add(op.key);
      messageOps.push(op);
    }
    const extraOpsByKey = new Map<string, RemoteSyncPutOp>();
    for (const op of turn.extraOps ?? []) {
      if (
        op.type !== "put" ||
        op === turn.dialogOp ||
        op.key === turn.dialogOp.key ||
        seenMessageKeys.has(op.key) ||
        isRemoteDialogEvidenceExcludedKey(op.key)
      ) {
        continue;
      }
      if (!extraOpsByKey.has(op.key)) {
        extraOpsByKey.set(op.key, op);
      }
    }
    const extraOps = [...extraOpsByKey.values()];
    const orderedOps: RemoteSyncPutOp[] = [...messageOps, turn.dialogOp, ...extraOps];
    return {
      orderedOps,
      turnPayload: {
        dialogOp: turn.dialogOp,
        dialogId,
        dialogKey: turn.dialogOp.key,
        messageOps,
      },
      extraOps,
      wakeTargetOp: turn.dialogOp,
    };
  }

  if (!Array.isArray(turn.extraOps)) {
    throw new Error("syncLocalDialogEvidenceToRemote requires turn.dialogOp or turn.extraOps");
  }
  const msgOpsByKey = new Map<string, RemoteSyncPutOp>();
  const nonMsgOpsByKey = new Map<string, RemoteSyncPutOp>();
  for (const op of turn.extraOps) {
    if (op.type !== "put" || isRemoteDialogEvidenceExcludedKey(op.key)) continue;
    if (op.key.includes("-msg-")) {
      if (!msgOpsByKey.has(op.key)) msgOpsByKey.set(op.key, op);
    } else if (!nonMsgOpsByKey.has(op.key)) {
      nonMsgOpsByKey.set(op.key, op);
    }
  }
  const nonMsgOps = [...nonMsgOpsByKey.values()];
  const orderedOps: RemoteSyncPutOp[] = [...msgOpsByKey.values(), ...nonMsgOps];
  const wakeTargetOp = nonMsgOps.find((op) => op.key.startsWith("dialog-")) ?? nonMsgOps[0];
  return {
    orderedOps,
    turnPayload: null,
    extraOps: orderedOps,
    wakeTargetOp,
  };
}

export async function syncLocalDialogEvidenceToRemote(args: {
  env: EnvLike;
  fetchImpl: CliFetchImpl;
  input: AgentRuntimeSaveTurnInput;
  /** Structured turn payload (dialog turn commit and/or auxiliary record writes). */
  turn: RemoteDialogSyncTurnInput;
  output?: { write(chunk: string): unknown };
  userId: string;
  /** Local-only batch context for legacy member-only save/replay. Never remote fallback. */
  localStore?: LocalSyncMetadataStore;
  /** 可注入 sleep，测试用于断言批间节流；生产路径用默认 setTimeout。 */
  sleep?: (ms: number) => Promise<void>;
  /** Optional explicit remote baseRevision / commandId. */
  baseRevision?: number;
  remoteBaseRevision?: number;
  commandId?: string;
}): Promise<RemoteDialogSyncResult> {
  const { orderedOps, turnPayload, extraOps, wakeTargetOp } = resolveStructuredRemoteSyncTurn(
    args.turn,
  );
  const serverUrl = resolveRuntimeServerUrl(args.env);
  const authToken = resolveRuntimeAuthToken(args.env);
  if (!serverUrl || !authToken || args.userId === "local") {
    return { attempted: false };
  }
  const acceptedBatchKeys = await collectAcceptedUserBatchMessageKeys(
    orderedOps,
    typeof args.localStore?.iterator === "function"
      ? (args.localStore as Pick<HybridRecordStore, "iterator">)
      : undefined,
  );
  const fallbackAgentKey = asOptionalTrimmedString(args.input?.agentKey);

  let committedRevision: number | undefined;
  let syncedDialogRecord: Record<string, any> | null = null;

  if (turnPayload) {
    const { dialogOp, dialogId, dialogKey, messageOps } = turnPayload;

    const preparedDialog = prepareRemoteDialogEvidenceRecord(dialogOp.key, dialogOp.value, {
      fallbackAgentKey,
    });
    // Server /commit computes dialogRevision = baseRevision + 1; never send local revision watermarks.
    const {
      dialogRevision: _localRevision,
      remoteSyncedRevision: _localSyncedRevision,
      ...rawDialogRecord
    } = preparedDialog;
    const dialogRecord = JSON.parse(JSON.stringify(rawDialogRecord)) as Record<string, unknown>;
    syncedDialogRecord = dialogRecord;
    const messageRecords = messageOps.map((op) => ({
      key: op.key,
      value: JSON.parse(
        JSON.stringify(
          prepareRemoteDialogEvidenceRecord(op.key, op.value, {
            fallbackAgentKey,
            isAcceptedBatchMember: acceptedBatchKeys.has(op.key),
          }),
        ),
      ) as Record<string, unknown>,
    }));

    const normalizedServerOrigin = normalizeServerOrigin(serverUrl);
    const turnOutcome = await runKeyed<RemoteDialogSyncResult>(remoteDialogSyncQueueKey(normalizedServerOrigin, dialogKey), async () => {
      const dialogRef: DialogTurnRef = { userId: args.userId, dialogId };

      const executeIdleSyncCommit = async (
        payload: RemoteIdleSyncCommitPayload,
        options: { isReplay: boolean },
      ): Promise<
        | { kind: "committed"; dialogRevision: number }
        | {
            kind: "rejected";
            failure: NonNullable<ReturnType<typeof classifyRemoteTurnFailure>>;
          }
        | {
            kind: "uncertain";
            httpStatus: number;
            reason?: "remote_transient" | "remote_auth_required";
            serverStatus?: string;
            detail?: string;
          }
      > => {
        let commitRes: Awaited<ReturnType<typeof postDialogTurnEndpoint>>;
        try {
          commitRes = await postDialogTurnEndpoint({
            serverUrl,
            authToken,
            fetchImpl: args.fetchImpl,
            endpoint: "commit",
            body: payload,
          });
        } catch (error) {
          return {
            kind: "uncertain",
            httpStatus: 0,
            detail: toErrorMessage(error),
          };
        }

        if (commitRes.bodyReadFailed) {
          const failure = classifyRemoteTurnFailure({ status: commitRes.response.status, bodyText: "", parsed: null });
          const reason = failure?.reason;
          return {
            kind: "uncertain",
            httpStatus: commitRes.response.status,
            ...(reason === "remote_transient" || reason === "remote_auth_required" ? { reason } : {}),
            detail: "response_body_read_failed",
          };
        }

        if (commitRes.response.ok) {
          if (
            !commitRes.jsonInvalid &&
            commitRes.parsed?.status === "committed" &&
            typeof commitRes.parsed?.dialogRevision === "number"
          ) {
            // Persist watermark + clear ONLY this commandId's WAL inflight atomically
            // BEFORE marking in-memory watermark or returning synced: true.
            const effectiveWatermark = await commitWatermarkAndClearInflightLocally({
              localStore: args.localStore,
              serverOrigin: normalizedServerOrigin,
              dialogKey,
              commandId: payload.commandId,
              revision: commitRes.parsed.dialogRevision,
            });
            setKnownRemoteDialogRevision({
              serverUrl: normalizedServerOrigin,
              dialogKey,
              revision: effectiveWatermark,
              localStore: args.localStore,
            });
            return {
              kind: "committed",
              dialogRevision: commitRes.parsed.dialogRevision,
            };
          }
          return {
            kind: "uncertain",
            httpStatus: commitRes.response.status,
            ...(typeof commitRes.parsed?.status === "string"
              ? { serverStatus: commitRes.parsed.status }
              : {}),
            detail: "malformed_commit_response",
          };
        }

        const commitFailure = classifyRemoteTurnFailure({
          status: commitRes.response.status,
          bodyText: commitRes.bodyText,
          parsed: commitRes.parsed,
        });
        if (commitFailure) {
          // An upstream transient can mask a successful commit. Keep the WAL and
          // replay the same command before any newer snapshot; do not advance CAS.
          // An auth rejection on replay likewise cannot disprove an earlier commit.
          const { reason } = commitFailure;
          if (reason === "remote_transient" || reason === "remote_auth_required") {
            return { ...commitFailure, kind: "uncertain", reason };
          }
          const isValid409Json =
            commitRes.response.status !== 409 ||
            (!commitRes.jsonInvalid && typeof commitRes.parsed?.status === "string");
          if (isValid409Json) {
            // Keep inflight on 409 busy during replay so the unconfirmed turn
            // still replays before any newer snapshot once the remote becomes idle.
            if (!(options.isReplay && commitFailure.reason === "remote_busy")) {
              await clearInflightRecordLocally({
                localStore: args.localStore,
                serverOrigin: normalizedServerOrigin,
                dialogKey,
                commandId: payload.commandId,
              });
            }
            return { kind: "rejected", failure: commitFailure };
          }
        }

        const detail = extractSafeRemoteErrorDetail(commitRes.response.status, commitRes.bodyText);
        return {
          kind: "uncertain",
          httpStatus: commitRes.response.status,
          ...(detail ? { detail } : {}),
        };
      };

      const commandId = sanitizeDialogTurnIdentifier(
        args.commandId ??
          `sync-${dialogId}-${typeof dialogOp.value?.dialogRevision === "number" ? dialogOp.value.dialogRevision : (dialogOp.value?.updatedAt ?? "turn")}`,
        "sync",
      );

      // Preflight CAS revision check BEFORE any WAL replay or remote /commit so a
      // corrupted watermark row fails fast with 0 remote writes and intact WALs.
      const watermarkStorageKey = remoteSyncWatermarkRecordKey(normalizedServerOrigin, dialogKey);
      const watermarkScope = { localStore: args.localStore, serverOrigin: normalizedServerOrigin, dialogKey };
      const conditionalPut = args.localStore?.read && args.localStore.conditionalPut?.bind(args.localStore);
      const readWatermark = async () => {
        const row = await readPersistedWatermarkRow(watermarkScope);
        return {
          expected: conditionalPut ? readWatermarkCasRevision(row, watermarkStorageKey) : null,
          syncedRevision: readValidWatermarkSyncedRevision({ row, normalizedOrigin: normalizedServerOrigin, dialogKey }),
        };
      };
      await readWatermark();

      // WAL step 1: replay all unconfirmed inflight commits for this (origin, dialogKey)
      // in chronological order before sending a new turn.
      const pendingInflights = await readInflightRecordsLocally({
        localStore: args.localStore,
        serverOrigin: normalizedServerOrigin,
        dialogKey,
        dialogRef,
        currentCommandId: commandId,
      });
      for (const existingInflight of pendingInflights) {
        const replayOutcome = await executeIdleSyncCommit(existingInflight.payload, {
          isReplay: true,
        });
        if (replayOutcome.kind === "rejected") {
          return {
            attempted: true,
            synced: false,
            ...replayOutcome.failure,
            remoteSyncSkippedReason: replayOutcome.failure.reason,
          };
        }
        if (replayOutcome.kind === "uncertain") {
          return {
            attempted: true,
            synced: false,
            reason: replayOutcome.reason ?? "remote_commit_uncertain",
            remoteSyncSkippedReason: replayOutcome.reason ?? "remote_commit_uncertain",
            httpStatus: replayOutcome.httpStatus,
            ...(replayOutcome.serverStatus ? { serverStatus: replayOutcome.serverStatus } : {}),
            ...(replayOutcome.detail ? { detail: replayOutcome.detail } : {}),
          };
        }
        // Same-turn retry: verify canonical content fingerprint matches before
        // returning synced: true; mismatched payload with same commandId is idempotency_conflict!
        if (commandId === existingInflight.payload.commandId) {
          const incomingFingerprint = fingerprintIdleSyncContent({
            dialogRecord,
            messageRecords,
          });
          const inflightFingerprint = fingerprintIdleSyncContent({
            dialogRecord: existingInflight.payload.dialogRecord,
            messageRecords: existingInflight.payload.messageRecords,
          });
          if (incomingFingerprint !== inflightFingerprint) {
            return {
              attempted: true,
              synced: false,
              reason: "remote_conflict",
              remoteSyncSkippedReason: "remote_conflict",
              httpStatus: 409,
              serverStatus: "idempotency_conflict",
            };
          }
          return {
            attempted: true,
            synced: true,
            dialogRevision: replayOutcome.dialogRevision,
          };
        }
      }

      // Read the shared watermark after replay, before publishing the new WAL.
      let watermark = await readWatermark();
      const cachedRevision = getKnownRemoteDialogRevision({
        serverUrl: normalizedServerOrigin, dialogKey, localStore: args.localStore,
      });
      const bestKnownRevision = cachedRevision === undefined && watermark.syncedRevision === undefined
        ? undefined
        : Math.max(cachedRevision ?? 0, watermark.syncedRevision ?? 0);
      let payload: RemoteIdleSyncCommitPayload = {
        dialogRef,
        mode: "idle_sync",
        baseRevision: Math.max(args.baseRevision ?? bestKnownRevision ?? args.remoteBaseRevision ?? 0, watermark.syncedRevision ?? 0),
        commandId,
        dialogRecord,
        messageRecords,
      };
      await persistInflightRecordLocally({ ...watermarkScope, payload });

      if (conditionalPut) {
        // Fence the published WAL on the same key used by catch-up. If catch-up
        // won after its empty scan, rebase and persist before trying the fence again.
        for (let attempt = 0; ; attempt++) {
          const result = await conditionalPut(watermarkStorageKey, watermark.expected, {
            serverOrigin: normalizedServerOrigin,
            dialogKey,
            syncedRevision: watermark.syncedRevision ?? null,
            updatedAt: Date.now(),
            revision: (watermark.expected ?? 0) + 1,
          });
          if (result.status === "updated") break;
          if (attempt + 1 === WATERMARK_CAS_ATTEMPTS) {
            throw new Error(`Watermark CAS conflict persisted for ${watermarkStorageKey}`);
          }
          watermark = await readWatermark();
          if (watermark.syncedRevision !== undefined && watermark.syncedRevision > payload.baseRevision) {
            payload = { ...payload, baseRevision: watermark.syncedRevision };
            await persistInflightRecordLocally({ ...watermarkScope, payload });
          }
        }
      }

      const outcome = await executeIdleSyncCommit(payload, { isReplay: false });
      if (outcome.kind === "committed") {
        return {
          attempted: true,
          synced: true,
          dialogRevision: outcome.dialogRevision,
        };
      }
      if (outcome.kind === "rejected") {
        return {
          attempted: true,
          synced: false,
          ...outcome.failure,
          remoteSyncSkippedReason: outcome.failure.reason,
        };
      }
      return {
        attempted: true,
        synced: false,
        reason: outcome.reason ?? "remote_commit_uncertain",
        remoteSyncSkippedReason: outcome.reason ?? "remote_commit_uncertain",
        httpStatus: outcome.httpStatus,
        ...(outcome.serverStatus ? { serverStatus: outcome.serverStatus } : {}),
        ...(outcome.detail ? { detail: outcome.detail } : {}),
      };
    });

    if (!turnOutcome.attempted || !turnOutcome.synced) {
      return turnOutcome;
    }
    committedRevision = turnOutcome.dialogRevision;
  }

  if (extraOps.length > 0) {
    await runThrottledBatches(
      extraOps,
      (op) =>
        postRemoteRecord({
          authToken,
          data: op.value,
          fallbackAgentKey,
          fetchImpl: args.fetchImpl,
          isAcceptedBatchMember: acceptedBatchKeys.has(op.key),
          key: op.key,
          serverUrl,
          userId: args.userId,
        }),
      args.sleep ? { sleep: args.sleep } : {},
    );
  }

  const childDialogRecord =
    syncedDialogRecord ??
    (wakeTargetOp?.value && typeof wakeTargetOp.value === "object"
      ? wakeTargetOp.value
      : null);
  if (wakeTargetOp && childDialogRecord) {
    try {
      await maybeWakeParentDialogAfterLocalSync({
        authToken,
        childDialogKey: wakeTargetOp.key,
        childDialogRecord,
        fetchImpl: args.fetchImpl,
        input: args.input,
        serverUrl,
        userId: args.userId,
      });
    } catch (error) {
      args.output?.write(
        `[nolo] Parent dialog wake failed; synced local child evidence remains queryable: ${toErrorMessage(
          error,
        )}\n`,
      );
    }
  }

  return {
    attempted: true,
    synced: true,
    ...(committedRevision !== undefined ? { dialogRevision: committedRevision } : {}),
  };
}

// ── push local dialog to remote (fallback) ───────────────────────────────
// Removed: pushLocalDialogToRemote, pushLocalMessagesMissingFromRemote,
// ensureDialogSyncedForServerFallback — auto runtime no longer falls back
// to server when local fails (see agentRun.ts).