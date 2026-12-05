const COMPACT_MEMORY_ITEM_KEYS = [
  "id",
  "content",
  "kind",
  "scope",
  "ownerType",
  "provenance",
  "confidence",
  "sourceKind",
  "sourceDialogId",
  "sourceMessageId",
  "createdAt",
  "updatedAt",
  "topicKey",
] as const;

const COMPACT_MEMORY_TOP_KEYS = [
  "vnextCount",
  "archiveCount",
  "matchedCount",
  "source",
  "historical",
  "truncated",
  "cursor",
  "error",
] as const;

/**
 * Deduplicate & slim model-facing memory query JSON payloads (CLI `manageMemory`
 * & server `agentRun` `queryMemory`).
 *
 * `/api/memory/query` returns both a full Markdown `promptBlock` AND a verbose
 * `selectedItems` array duplicating every memory's text plus internal scoring
 * metadata (`patternKey`, `importance`, `score`, `ownerId`, etc.). Stripping
 * the duplicate `promptBlock` and internal-only fields cuts un-cached tool
 * result tokens by ~55–85% while retaining every actionable field.
 *
 * Fail-open: returns `rawContent` untouched on non-JSON or missing `selectedItems`.
 */
export function compactMemoryQueryPayloadForModel(rawContent: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawContent);
  } catch {
    return rawContent;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return rawContent;
  }
  const obj = parsed as Record<string, unknown>;
  if (!Array.isArray(obj.selectedItems)) {
    return rawContent;
  }
  const items = obj.selectedItems.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry;
    const rec = entry as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of COMPACT_MEMORY_ITEM_KEYS) {
      if (rec[k] !== undefined && rec[k] !== null && rec[k] !== "") {
        out[k] = rec[k];
      }
    }
    if (rec.resident === true) out.resident = true;
    if (Array.isArray(rec.tags) && rec.tags.length > 0) out.tags = rec.tags;
    return out;
  });
  const compacted: Record<string, unknown> = { selectedItems: items };
  for (const topKey of COMPACT_MEMORY_TOP_KEYS) {
    if (obj[topKey] !== undefined) compacted[topKey] = obj[topKey];
  }
  return JSON.stringify(compacted);
}
