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
  const seenIds = new Set<string>();
  const seenContentKeys = new Set<string>();
  const items: unknown[] = [];
  for (const entry of obj.selectedItems) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      items.push(entry);
      continue;
    }
    const rec = entry as Record<string, unknown>;
    const id = Object.hasOwn(rec, "id") && typeof rec.id === "string" ? rec.id.trim() : "";
    if (id) {
      if (seenIds.has(id)) continue;
      seenIds.add(id);
    }
    const content = Object.hasOwn(rec, "content") && typeof rec.content === "string" ? rec.content.trim() : "";
    const kind = Object.hasOwn(rec, "kind") && typeof rec.kind === "string" ? rec.kind.trim() : "";
    if (content) {
      const dedupKey = `${kind}\0${content}`;
      if (seenContentKeys.has(dedupKey)) continue;
      seenContentKeys.add(dedupKey);
    }
    const out: Record<string, unknown> = {};
    for (const k of COMPACT_MEMORY_ITEM_KEYS) {
      if (!Object.hasOwn(rec, k)) continue;
      const val = rec[k];
      if (val !== undefined && val !== null && val !== "") {
        out[k] = val;
      }
    }
    if (Object.hasOwn(rec, "resident") && rec.resident === true) out.resident = true;
    if (Object.hasOwn(rec, "tags") && Array.isArray(rec.tags) && rec.tags.length > 0) out.tags = rec.tags;
    items.push(out);
  }
  const compacted: Record<string, unknown> = { selectedItems: items };
  for (const topKey of COMPACT_MEMORY_TOP_KEYS) {
    if (Object.hasOwn(obj, topKey) && obj[topKey] !== undefined) compacted[topKey] = obj[topKey];
  }
  return JSON.stringify(compacted);
}
