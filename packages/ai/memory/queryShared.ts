import {
  batchGetValues,
  readIteratorWindow,
  type NextvCapableIterator,
} from "database-engine/batchedIterator";
import {
  createMemoryKey,
  memoryOwnerRange,
  memorySubjectKindRange,
} from "database/keys";
import type {
  MemoryItem,
  MemoryKind,
  MemoryOwnerRef,
  MemorySubjectRef,
} from "./types";

export const chooseMemoryOwners = (input: {
  userId?: string | null;
  spaceId?: string | null;
}): MemoryOwnerRef[] => {
  const owners: MemoryOwnerRef[] = [];
  if (input.userId) {
    owners.push({ ownerType: "user", ownerId: input.userId });
  }
  if (input.spaceId) {
    owners.push({ ownerType: "space", ownerId: input.spaceId });
  }
  return owners;
};

const fetchMemoryItemsByKeys = async (
  db: any,
  keys: string[]
): Promise<MemoryItem[]> => {
  if (keys.length === 0) return [];
  if (typeof db.batchGet === "function") {
    const results = await batchGetValues(db, keys);
    const items: MemoryItem[] = [];
    for (let i = 0; i < results.length; i++) {
      const entry = results[i];
      if (entry?.ok && entry.value) {
        items.push(entry.value as MemoryItem);
      }
    }
    return items;
  }
  const items = await Promise.all(
    keys.map((key) => db.get(key).catch(() => null))
  );
  return items.filter((item): item is MemoryItem => !!item);
};

export const loadOwnerItemsFromDb = async (
  db: any,
  owner: MemoryOwnerRef,
  limit: number
): Promise<MemoryItem[]> => {
  if (limit <= 0) return [];
  const range = memoryOwnerRange(owner.ownerType, owner.ownerId);
  const keys: string[] = [];
  let collected = 0;
  await readIteratorWindow(
    db.iterator({
      gte: range.start,
      lte: range.end,
      reverse: true,
      fillCache: false,
    }) as NextvCapableIterator,
    {
      batchSize: Math.min(Math.max(limit, 1), 256),
      maxEntries: limit,
      onBatch(entries) {
        for (let i = 0; i < entries.length; i++) {
          const ref = (entries[i][1] ?? {}) as { memoryId?: unknown };
          if (typeof ref.memoryId === "string") {
            keys.push(createMemoryKey(owner.ownerType, owner.ownerId, ref.memoryId));
          }
          if (++collected >= limit) return false;
        }
      },
    }
  );
  return fetchMemoryItemsByKeys(db, keys);
};

export const loadSubjectKindItemsFromDb = async (
  db: any,
  subject: MemorySubjectRef,
  kind: MemoryKind,
  limit: number
): Promise<MemoryItem[]> => {
  if (limit <= 0) return [];
  const range = memorySubjectKindRange(subject.subjectType, subject.subjectId, kind);
  const keys: string[] = [];
  let collected = 0;
  await readIteratorWindow(
    db.iterator({
      gte: range.start,
      lte: range.end,
      reverse: true,
      fillCache: false,
    }) as NextvCapableIterator,
    {
      batchSize: Math.min(Math.max(limit, 1), 256),
      maxEntries: limit,
      onBatch(entries) {
        for (let i = 0; i < entries.length; i++) {
          const ref = (entries[i][1] ?? {}) as { memoryKey?: unknown };
          if (typeof ref.memoryKey === "string") {
            keys.push(ref.memoryKey);
          }
          if (++collected >= limit) return false;
        }
      },
    }
  );
  return fetchMemoryItemsByKeys(db, keys);
};

export const loadMemoryCandidatesFromDb = async (
  db: any,
  input: {
    owners: MemoryOwnerRef[];
    subjects: MemorySubjectRef[];
    kinds?: MemoryKind[];
    ownerLimit?: number;
    ownerFallback?: "never" | "onSubjectMiss" | "always";
    /**
     * Corroborated procedural reserve：在常规 per-(subject,kind) 窗口之外，
     * 额外读取一个更深的 procedural 小窗口（深度 = 2×ownerLimit，见实现处
     * 探查注释），只捞 `recurrenceEvidence` 非空的条目，最多 reserve 条。
     * 保护"已通过 recurrence gate 的 runbook"不因 latest-N 掉出候选池；
     * legacy（无 recurrenceEvidence）procedural 不会因此被捞回。
     */
    corroboratedProceduralReserve?: number;
  }
): Promise<MemoryItem[]> => {
  const kinds = input.kinds ?? ["episodic", "semantic", "procedural"];
  const ownerLimit = input.ownerLimit ?? 12;
  const ownerFallback = input.ownerFallback ?? "onSubjectMiss";
  const reserve = Math.max(0, input.corroboratedProceduralReserve ?? 0);
  const ownerKeySet = new Set(
    input.owners
      .filter((owner) => owner.ownerId)
      .map((owner) => `${owner.ownerType}:${owner.ownerId}`)
  );
  const subjects = input.subjects.filter(
    (subject): subject is MemorySubjectRef => !!subject.subjectId
  );

  const subjectResults =
    subjects.length > 0
      ? await Promise.all(
          subjects.flatMap((subject) =>
            kinds.map((kind) =>
              loadSubjectKindItemsFromDb(db, subject, kind, ownerLimit)
            )
          )
        )
      : [];
  const subjectHitCount = subjectResults.reduce((sum, items) => sum + items.length, 0);
  const shouldLoadOwnerFallback =
    ownerFallback !== "never" &&
    (subjects.length === 0 || subjectHitCount === 0 || ownerFallback === "always");
  const results = shouldLoadOwnerFallback
    ? await Promise.all(
        [
          ...subjectResults,
          ...input.owners.map((owner) => loadOwnerItemsFromDb(db, owner, ownerLimit)),
        ]
      )
    : subjectResults;

  // Corroborated procedural reserve：对每个 subject 的 procedural 索引做一次
  // 更深的 bounded 探查（深度 = 2×ownerLimit，audit 实测 28-33 条的 procedural
  // bucket 全覆盖），只收 recurrenceEvidence 非空的条目，全局最多 reserve 条
  // （按 createdAt 新者优先）。同一索引、同一 loader 原语，不新建索引/不扫描全库。
  if (reserve > 0 && kinds.includes("procedural")) {
    const probeLimit = ownerLimit * 2;
    const reserveResults = await Promise.all(
      subjects.map((subject) =>
        loadSubjectKindItemsFromDb(db, subject, "procedural", probeLimit)
      )
    );
    const corroborated = reserveResults
      .flat()
      .filter((item) => item && item.recurrenceEvidence)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, reserve);
    for (const item of corroborated) {
      results.push([item]);
    }
  }

  const kindSet = new Set(kinds);
  const seen = new Set<string>();
  const merged: MemoryItem[] = [];
  for (const items of results) {
    for (const item of items) {
      if (seen.has(item.id)) continue;
      if (!kindSet.has(item.kind)) continue;
      if (
        ownerKeySet.size > 0 &&
        !ownerKeySet.has(`${item.ownerType}:${item.ownerId}`)
      ) {
        continue;
      }
      if (
        !shouldLoadOwnerFallback &&
        subjects.length > 0 &&
        !subjects.some(
          (subject) =>
            subject.subjectType === item.subjectType &&
            subject.subjectId === item.subjectId
        )
      ) {
        continue;
      }
      seen.add(item.id);
      merged.push(item);
    }
  }

  return merged;
};

export const buildDefaultSubjects = (input: {
  userId?: string | null;
  spaceId?: string | null;
  agentKey: string;
}): MemorySubjectRef[] =>
  [
    { subjectType: "agent", subjectId: input.agentKey },
    input.userId ? { subjectType: "user", subjectId: input.userId } : null,
    input.spaceId ? { subjectType: "space", subjectId: input.spaceId } : null,
  ].filter((value): value is MemorySubjectRef => !!value);
