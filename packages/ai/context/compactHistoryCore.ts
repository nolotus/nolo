import { planCompression, type CompressionInput } from "./planCompression";
import { buildHistoricalCompactionRequest, buildCompactionMetricsFromPlan, computeSummarySourceMetadata,
  COMPACTION_SUMMARY_SCHEMA_VERSION, type SummarySourceMessageInput, type CompactionRequestMessage } from "./compactionShared";

export function findSummaryAnchorIndex(
  bridged: ReadonlyArray<{ id?: string }>,
  anchorId: string,
): number {
  const actual = bridged.findIndex((message) => message.id === anchorId);
  if (actual >= 0) return actual;
  const legacy = /^local-(0|[1-9]\d*)$/.exec(anchorId);
  if (!legacy) return -1;
  const index = Number(legacy[1]);
  return Number.isSafeInteger(index) && index < bridged.length ? index : -1;
}

export function resolveCompactHistory<T extends SummarySourceMessageInput>(rows: T[], stored: {
  summary?: unknown; summarizedBeforeId?: string; sourceHash?: string; sourceCount?: number; schemaVersion?: unknown;
}) {
  const anchor = typeof stored.summarizedBeforeId === "string" && stored.summarizedBeforeId || undefined;
  const index = anchor ? findSummaryAnchorIndex(rows, anchor) : -1;
  const validation = stored.schemaVersion !== undefined && stored.schemaVersion !== COMPACTION_SUMMARY_SCHEMA_VERSION ? false
    : !stored.sourceHash ? undefined : index >= 0 && (stored.sourceCount === undefined || stored.sourceCount === index + 1)
      && computeSummarySourceMetadata(rows, rows[index]?.id)?.sourceHash === stored.sourceHash;
  const invalid = validation === false || !!anchor && index < 0;
  return { validation, invalid, summary: !invalid && typeof stored.summary === "string" ? stored.summary : "",
    anchor: invalid ? undefined : rows[index]?.id, pending: invalid || index < 0 ? rows : rows.slice(index + 1) };
}

export function prepareCompactHistory<T extends CompactionRequestMessage>(input: CompressionInput, source: SummarySourceMessageInput[],
  project: (row: CompressionInput["allMsgs"][number]) => T, window = input.contextWindow, canonicalizeToolName?: (name: string) => string, focusInstruction?: string) {
  const plan = planCompression(input);
  const request = plan.shouldCompress && plan.msgsToCompress.length ? buildHistoricalCompactionRequest({
    msgsToCompress: plan.msgsToCompress.map(project), previousSummary: input.summary, contextWindow: window, canonicalizeToolName, focusInstruction,
  }) : undefined;
  function ready() {
    if (request?.status !== "ready") throw new Error("Compaction request not ready");
    return request;
  }
  return { plan, request,
    summarize: <R>(callback: (content: string, maxOutputTokens: number) => Promise<R>) => callback(ready().promptContent, ready().outputTokenBudget),
    metadata: () => computeSummarySourceMetadata(source, ready().summarizedBeforeId),
    metrics(reason: string, newSummary: string, summaryUsage?: Record<string, unknown>) {
      const bounded = ready();
      return buildCompactionMetricsFromPlan({ reason, previousSummary: input.summary, newSummary, summaryUsage,
        plan: { msgsToCompress: bounded.coveredMessages, msgsToKeep: [...plan.msgsToCompress.slice(bounded.coveredMessages.length), ...plan.msgsToKeep] },
        summaryInput: bounded, planCounts: { pendingMessageCount: plan.diagnostics?.pendingMsgCount, plannedCompressCount: plan.diagnostics?.compressCount } });
    },
  };
}
