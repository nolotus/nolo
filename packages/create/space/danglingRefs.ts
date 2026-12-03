import { isTombstoneRecord } from "database/tombstones";
import { normalizeSpaceId } from "./spaceKeys";

export type SpaceContentRefStatus = "live" | "tombstone" | "missing" | "unreadable";

export interface SpaceContentRefProbeResult {
  status: SpaceContentRefStatus;
  record?: Record<string, unknown> | null;
}

export interface DanglingSpaceRef {
  entryKey: string;
  contentKey: string;
  title: string;
  type: string;
  reason: "tombstone" | "missing";
}

export interface SpaceDanglingRefReport {
  spaceId: string;
  spaceName: string;
  totalRefs: number;
  liveCount: number;
  unreadableCount: number;
  dangling: DanglingSpaceRef[];
}

/**
 * Classify a single space content target record.
 * Fail-closed: network/permission errors must pass `{ status: "unreadable" }`
 * directly and are never treated as dangling.
 */
export function classifySpaceContentTarget(
  target: Record<string, unknown> | null | undefined,
): "live" | "tombstone" | "missing" {
  if (!target || typeof target !== "object") {
    return "missing";
  }
  if (isTombstoneRecord(target)) {
    return "tombstone";
  }
  return "live";
}

export async function buildSpaceDanglingRefReport(args: {
  spaceId: string;
  spaceName?: string;
  contents?: Record<string, unknown> | null;
  probeTarget: (contentKey: string) => Promise<SpaceContentRefProbeResult>;
  concurrency?: number;
}): Promise<SpaceDanglingRefReport> {
  const spaceId = normalizeSpaceId(args.spaceId) || args.spaceId.trim();
  const spaceName = (args.spaceName ?? "").trim() || spaceId;
  const rawContents =
    args.contents && typeof args.contents === "object" ? args.contents : {};

  const entries: Array<{ entryKey: string; contentKey: string; title: string; type: string }> = [];
  for (const [entryKey, rawEntry] of Object.entries(rawContents)) {
    if (!rawEntry || typeof rawEntry !== "object") continue;
    const entry = rawEntry as Record<string, unknown>;
    if (isTombstoneRecord(entry)) continue;
    const contentKey =
      typeof entry.contentKey === "string" && entry.contentKey.trim()
        ? entry.contentKey.trim()
        : entryKey;
    const title =
      typeof entry.title === "string" && entry.title.trim()
        ? entry.title.trim()
        : contentKey;
    const type =
      typeof entry.type === "string" && entry.type.trim()
        ? entry.type.trim()
        : "unknown";
    entries.push({ entryKey, contentKey, title, type });
  }

  const concurrency = Math.max(1, Math.min(args.concurrency ?? 8, 16));
  const dangling: DanglingSpaceRef[] = [];
  let liveCount = 0;
  let unreadableCount = 0;

  let cursor = 0;
  const worker = async () => {
    while (cursor < entries.length) {
      const idx = cursor++;
      const item = entries[idx];
      let outcome: SpaceContentRefProbeResult;
      try {
        outcome = await args.probeTarget(item.contentKey);
      } catch {
        outcome = { status: "unreadable" };
      }

      if (outcome.status === "live") {
        liveCount += 1;
      } else if (outcome.status === "tombstone" || outcome.status === "missing") {
        dangling.push({
          entryKey: item.entryKey,
          contentKey: item.contentKey,
          title: item.title,
          type: item.type,
          reason: outcome.status,
        });
      } else {
        unreadableCount += 1;
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, Math.max(1, entries.length)) }, () => worker()),
  );

  dangling.sort((a, b) => a.entryKey.localeCompare(b.entryKey));

  return {
    spaceId,
    spaceName,
    totalRefs: entries.length,
    liveCount,
    unreadableCount,
    dangling,
  };
}

/**
 * Build a minimal space `contents` patch that only nullifies confirmed dangling entries.
 * Never touches live or unreadable entries, and never deletes underlying entities.
 */
export function buildPruneDanglingPatch(
  dangling: readonly Pick<DanglingSpaceRef, "entryKey" | "contentKey">[],
  allowedEntryKeys?: readonly string[],
): Record<string, null> {
  const allowSet =
    allowedEntryKeys && allowedEntryKeys.length > 0
      ? new Set(allowedEntryKeys.map((k) => k.trim()).filter(Boolean))
      : null;

  const patchContents: Record<string, null> = {};
  for (const item of dangling) {
    if (allowSet && !allowSet.has(item.entryKey) && !allowSet.has(item.contentKey)) {
      continue;
    }
    patchContents[item.entryKey] = null;
  }
  return patchContents;
}

export function formatSpaceDanglingRefReport(
  report: SpaceDanglingRefReport,
  options?: { applied?: boolean; prunedCount?: number },
): string {
  const lines: string[] = [
    `Space: ${report.spaceName} (${report.spaceId})`,
    `Total refs: ${report.totalRefs} | Live: ${report.liveCount} | Dangling: ${report.dangling.length} | Unreadable (skipped): ${report.unreadableCount}`,
  ];
  if (report.dangling.length === 0) {
    lines.push("No dangling references found.");
    return lines.join("\n");
  }
  lines.push("");
  for (const item of report.dangling) {
    lines.push(`- [${item.reason}] ${item.type} ${item.title} (${item.entryKey})`);
  }
  if (options?.applied) {
    lines.push("");
    lines.push(`Pruned ${options.prunedCount ?? report.dangling.length} dangling reference(s).`);
  } else {
    lines.push("");
    lines.push("Dry-run only. Re-run with --apply (or confirmedEntryKeys) to remove these dangling references.");
  }
  return lines.join("\n");
}
