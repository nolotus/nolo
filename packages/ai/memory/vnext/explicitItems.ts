import type { MemoryItem, MemoryOwnerRef } from "../types";
import { isDeepStrictEqual } from "node:util";
import { applyMemoryInterpreterMutation } from "./applyMutation";
import { EXPLICIT_REKEY_BATCH_SIZE, type ExplicitRekeyItem } from "./explicitRekey";
import { getMemoryStateVNext, iterateMemoryStatesForOwnerVNext, loadMemoryVNextCatalog } from "./store";
import { resolveStateExpiresAt, resolveStateScope } from "./localRecall";
import type { MemoryStateVNext } from "./types";

/** Public item projection for native explicit states; no legacy reads or writes. */
export async function loadExplicitMemoryItems(db: any, owner: MemoryOwnerRef): Promise<MemoryItem[]> {
  const catalog = await loadMemoryVNextCatalog(db, `${owner.ownerType}:${encodeURIComponent(owner.ownerId)}`);
  return catalog.states.flatMap((state) => {
    const item = projectExplicitMemoryItem(state, owner);
    return item ? [item] : [];
  });
}

export function projectExplicitMemoryItem(state: MemoryStateVNext, owner: MemoryOwnerRef): MemoryItem | undefined {
  if (state.retiredAt || state.facet !== "explicit-memory") return;
  const v = state.value as Record<string, unknown>;
  if (!v || !["episodic", "semantic", "procedural"].includes(String(v.kind))) return;
  const scope = resolveStateScope(state);
  const expiresAt = resolveStateExpiresAt(state);
  return {
    id: `vnext-state-${state.id}`, ownerType: owner.ownerType, ownerId: owner.ownerId, content: state.text,
    kind: v.kind as MemoryItem["kind"], subjectType: v.subjectType as MemoryItem["subjectType"],
    subjectId: String(v.subjectId), visibility: v.visibility as MemoryItem["visibility"],
    createdAt: state.createdAt, lastActivatedAt: state.createdAt, activationCount: 0,
    importance: Number(v.importance) || 0, confidence: Number(v.confidence) || 0,
    ...(v.resident === true ? { resident: true } : {}),
    scope,
    ...(expiresAt ? { expiresAt } : {}),
    tags: v.tags as string[] | undefined,
    patternKey: v.patternKey as string | undefined,
    recurrenceEvidence: v.recurrenceEvidence as string | undefined,
    provenance: v.provenance as MemoryItem["provenance"],
    sourceKind: v.sourceKind as MemoryItem["sourceKind"], sourceDialogId: v.sourceDialogId as string | undefined,
  };
}

type ExplicitRekeySnapshot = { state: MemoryStateVNext; item: ExplicitRekeyItem };

/** Read-only, stable key order; at most one upload batch held in memory. */
export async function* scanExplicitRekeyBatches(db: any, machineId: string): AsyncGenerator<ExplicitRekeySnapshot[]> {
  const owner = { ownerType: "user", ownerId: machineId } as const;
  let batch: ExplicitRekeySnapshot[] = [];
  for await (const state of iterateMemoryStatesForOwnerVNext(db, `user:${encodeURIComponent(machineId)}`)) {
    const memory = projectExplicitMemoryItem(state, owner);
    if (!memory) continue;
    const { content, kind, subjectType, subjectId, createdAt, confidence, importance, tags } = memory;
    const topicKey = (state.value as Record<string, unknown>).topicKey;
    batch.push({ state, item: {
      sourceId: state.id, content, kind, subjectType, subjectId, createdAt, confidence, importance, tags,
      ...(typeof topicKey === "string" ? { topicKey } : {}),
    } });
    if (batch.length === EXPLICIT_REKEY_BATCH_SIZE) {
      yield batch;
      batch = [];
    }
  }
  if (batch.length > 0) yield batch;
}

/** Retain local history, and only retire the exact version acknowledged by the server. */
export async function archiveRekeyedExplicitSnapshots(db: any, snapshots: ExplicitRekeySnapshot[]): Promise<void> {
  if (snapshots.length === 0) return;
  const ownerId = snapshots[0]!.state.ownerId;
  await applyMemoryInterpreterMutation(db, ownerId, async () => {
    const states: MemoryStateVNext[] = [];
    const retiredAt = new Date().toISOString();
    for (const { state } of snapshots) {
      const current = await getMemoryStateVNext(db, ownerId, state.id);
      if (isDeepStrictEqual(current, state)) states.push({ ...state, retiredAt });
    }
    return {
      action: states.length ? "update" : "no_op",
      reason: "Explicit login snapshots acknowledged by the server",
      states,
    };
  });
}
