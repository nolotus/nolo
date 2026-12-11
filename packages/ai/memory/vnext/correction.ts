import { BoundedLruMap } from "core/boundedMap";
const CORRECTION_PATTERNS: RegExp[] = [
  /记错了?/u,
  /记反了?/u,
  /你记的?不对/u,
  /不是这样/u,
  /我没有?这?么?说过/u,
  /别再提/u,
  /不要再提/u,
  /别提这个/u,
  /不要提这个/u,
  /忘掉这/u,
  /忘了这/u,
  /那是以前/u,
  /已经不.{0,4}(了|再)/u,
  /don'?t bring (that|this) up/i,
  /you('| a)?re remembering (it |this |that )?wrong/i,
  /that'?s not what i said/i,
];

export const detectMemoryCorrection = (userInput: string): boolean => {
  const text = (userInput ?? "").trim();
  if (!text) return false;
  return CORRECTION_PATTERNS.some((pattern) => pattern.test(text));
};
import { tokenize } from "../rank";
import { loadMemoryVNextCatalog, putMemoryStateVNext, resolveCanonicalMemoryDbKey } from "./store";
import type { MemoryStateVNext } from "./types";

/**
 * Memory vNext correction-driven recall decay.
 *
 * Mirrors legacy `correction.ts` ("contradiction -> confidence decay") on top of
 * vNext States without re-introducing legacy DB scans:
 * - Runtime recall (`pureVNextRuntime`, `queryMemoryHandler`) records recently
 *   recalled State IDs in a bounded process-local `(db, ownerId)` window (15 min).
 * - When `completedTurn` (`nativeCapture` path) sees an explicit user pushback
 *   ("你记错了", "不是这样", "don't bring that up", etc.), conservative attribution
 *   identifies the corrected State(s) and increments `correctionCount`.
 * - 1 correction mildly demotes the State in `localRecall`; 2+ corrections
 *   suppress it from auto-recall while keeping the record auditable.
 */

export const VNEXT_RECENT_RECALL_WINDOW_MS = 15 * 60 * 1000;
const MAX_TRACKED_OWNERS_PER_DB = 128;
const MAX_TRACKED_STATES_PER_OWNER = 64;

const recentRecallByDb = new WeakMap<object, BoundedLruMap<string, Map<string, number>>>();

function getOwnerRecallMap(db: any, create: boolean): BoundedLruMap<string, Map<string, number>> | null {
  const key = resolveCanonicalMemoryDbKey(db);
  if (!key) return null;
  let byOwner = recentRecallByDb.get(key);
  if (!byOwner && create) {
    byOwner = new BoundedLruMap<string, Map<string, number>>({
      maxEntries: MAX_TRACKED_OWNERS_PER_DB,
    });
    recentRecallByDb.set(key, byOwner);
  }
  return byOwner ?? null;
}

export const recordVNextRecalledStates = (
  db: any,
  ownerId: string,
  stateIds: readonly string[],
  nowMs = Date.now(),
): void => {
  if (!ownerId || stateIds.length === 0) return;
  const byOwner = getOwnerRecallMap(db, true);
  if (!byOwner) return;

  let entries = byOwner.get(ownerId);
  if (!entries) {
    entries = new Map<string, number>();
    byOwner.set(ownerId, entries);
  }

  for (const stateId of stateIds) {
    if (!stateId) continue;
    entries.delete(stateId);
    entries.set(stateId, nowMs);
  }

  // Prune expired and enforce per-owner cap (oldest evicted first via Map insertion order).
  for (const [id, ts] of entries) {
    if (nowMs - ts > VNEXT_RECENT_RECALL_WINDOW_MS || entries.size > MAX_TRACKED_STATES_PER_OWNER) {
      entries.delete(id);
    }
  }
};

export const getRecentVNextRecalledStateIds = (
  db: any,
  ownerId: string,
  nowMs = Date.now(),
): string[] => {
  const byOwner = getOwnerRecallMap(db, false);
  const entries = byOwner?.get(ownerId);
  if (!entries || entries.size === 0) return [];

  const active: string[] = [];
  for (const [id, ts] of entries) {
    if (nowMs - ts <= VNEXT_RECENT_RECALL_WINDOW_MS) {
      active.push(id);
    } else {
      entries.delete(id);
    }
  }
  return active;
};

const IDENTIFIER_CHARS = "[a-z0-9-]";

const extractMentionedIdentifiers = (userInput: string): string[] =>
  tokenize(userInput).filter(
    (token) => token.length >= 4 && /[a-z]/.test(token) && /[0-9]/.test(token),
  );

const stateMentionsIdentifier = (state: MemoryStateVNext, identifier: string): boolean => {
  const escaped = identifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`(?<!${IDENTIFIER_CHARS})${escaped}(?!${IDENTIFIER_CHARS})`, "i");
  return regex.test(`${state.text} ${state.facet}`.toLowerCase());
};

export const pickCorrectedVNextStates = (
  recalledStates: readonly MemoryStateVNext[],
  userInput: string,
): MemoryStateVNext[] => {
  if (recalledStates.length === 0) return [];

  // 1. Explicit identifier mention (e.g. agent-x123) takes strict precedence.
  const identifiers = extractMentionedIdentifiers(userInput);
  if (identifiers.length > 0) {
    const idMatches = recalledStates.filter((state) =>
      identifiers.some((id) => stateMentionsIdentifier(state, id)),
    );
    if (idMatches.length > 0) return idMatches;
  }

  // 2. Conservative lexical overlap: require >= 2 shared tokens (or >= 1 when only 1 state was recalled).
  const inputTokens = new Set(tokenize(userInput));
  if (inputTokens.size === 0) return [];

  const minOverlap = recalledStates.length === 1 ? 1 : 2;
  const scored: Array<{ state: MemoryStateVNext; overlap: number }> = [];
  for (const state of recalledStates) {
    const stateTokens = new Set(tokenize(`${state.text} ${state.facet}`));
    let overlap = 0;
    for (const token of inputTokens) {
      if (stateTokens.has(token)) overlap++;
    }
    if (overlap >= minOverlap) {
      scored.push({ state, overlap });
    }
  }
  if (scored.length === 0) return [];

  const maxOverlap = Math.max(...scored.map((s) => s.overlap));
  return scored.filter((s) => s.overlap === maxOverlap).map((s) => s.state);
};

export interface PenalizeCorrectedVNextStatesResult {
  detected: boolean;
  penalizedStateIds: string[];
}

export const penalizeCorrectedVNextStates = async (input: {
  db: any;
  ownerId: string;
  userInput: string;
  nowMs?: number;
}): Promise<PenalizeCorrectedVNextStatesResult> => {
  if (!detectMemoryCorrection(input.userInput)) {
    return { detected: false, penalizedStateIds: [] };
  }

  const nowMs = input.nowMs ?? Date.now();
  const recentIds = getRecentVNextRecalledStateIds(input.db, input.ownerId, nowMs);
  if (recentIds.length === 0) {
    return { detected: true, penalizedStateIds: [] };
  }

  const recentSet = new Set(recentIds);
  const catalog = await loadMemoryVNextCatalog(input.db, input.ownerId);
  const recalledStates = catalog.states.filter(
    (state) => state.ownerId === input.ownerId && !state.retiredAt && recentSet.has(state.id),
  );
  const targets = pickCorrectedVNextStates(recalledStates, input.userInput);
  if (targets.length === 0) {
    return { detected: true, penalizedStateIds: [] };
  }

  const nowIso = new Date(nowMs).toISOString();
  const penalizedStateIds: string[] = [];
  for (const state of targets) {
    const updated: MemoryStateVNext = {
      ...state,
      correctionCount: (state.correctionCount ?? 0) + 1,
      lastCorrectedAt: nowIso,
      updatedAt: nowIso,
    };
    await putMemoryStateVNext(input.db, updated);
    penalizedStateIds.push(state.id);
  }

  return { detected: true, penalizedStateIds };
};
