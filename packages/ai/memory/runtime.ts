import {
  buildMemoryOverlay,
  DEFAULT_MEMORY_OVERLAY_TOKEN_BUDGET,
  emptyMemoryInjectionObservation,
  RESIDENT_MEMORY_RUNTIME_LIMIT as OVERLAY_RESIDENT_MEMORY_RUNTIME_LIMIT,
  type MemoryInjectionObservation,
} from "./overlay";
import { touchMemoryItemsInDb } from "./storeShared";
import { rankMemoryCandidates, type MemoryRankContext } from "./rank";
import { chooseMemoryOwners, loadMemoryCandidatesFromDb } from "./queryShared";
import { buildMemorySubjectsForAgent, resolveAgentMemoryPolicy } from "./policy";
import { EXPLICIT_REMEMBER_PREFIX_REGEX } from "./constants";
import type { MemoryItem, MemoryRuntimeResolution } from "./types";
import { isMemoryVNextPureReadEnabled, resolvePureVNextRuntime } from "./vnext/pureVNextRuntime";
import { recallWorkContextBlock, type WorkContextRecallResult } from "./vnext/workContextRecall";

/** Below this confidence a memory is frozen out of retrieval entirely. */
export const COLD_STORAGE_CONFIDENCE = 0.3;

export const MEMORY_OVERLAY_TOKEN_BUDGET = DEFAULT_MEMORY_OVERLAY_TOKEN_BUDGET;
export const DEFAULT_MEMORY_RUNTIME_OWNER_LIMIT = 20;
export const QUERY_MEMORY_OWNER_LIMIT = 100;
export const CORROBORATED_PROCEDURAL_RESERVE = 5;
export const RESIDENT_MEMORY_RUNTIME_LIMIT = OVERLAY_RESIDENT_MEMORY_RUNTIME_LIMIT;

const normalizeSelectedContent = (text: string): string =>
  text
    .trim()
    .replace(EXPLICIT_REMEMBER_PREFIX_REGEX, "")
    .replace(/[。！？!?]+$/u, "")
    .trim();

const STACK_TERMS = [
  "typescript",
  "javascript",
  "python",
  "rust",
  "go",
  "golang",
  "java",
  "kotlin",
  "swift",
  "ruby",
  "php",
] as const;

const stackAliases: Record<string, string> = { golang: "go" };
const normalizeStackTerm = (term: string): string => stackAliases[term] ?? term;

const STACK_TERM_MATCHERS: ReadonlyArray<{ normalized: string; pattern: RegExp }> =
  STACK_TERMS.map((term) => ({
    normalized: normalizeStackTerm(term),
    pattern: term.length <= 2 ? new RegExp(`\\b${term}\\b`, "i") : new RegExp(term, "i"),
  }));

const stackTermsIn = (text: string): Set<string> => {
  const terms = new Set<string>();
  for (const { normalized, pattern } of STACK_TERM_MATCHERS) {
    if (pattern.test(text)) terms.add(normalized);
  }
  return terms;
};

const conflictsWithCurrentStacks = (
  item: MemoryItem,
  currentStacks: ReadonlySet<string>,
): boolean => {
  if (currentStacks.size === 0) return false;
  const memoryStacks = stackTermsIn(item.content);
  if (memoryStacks.size === 0) return false;
  for (const stack of memoryStacks) {
    if (!currentStacks.has(stack)) return true;
  }
  return false;
};

const INTERACTION_PREFERENCE_TERMS = [
  "回答偏好",
  "输出偏好",
  "回复偏好",
  "回答结构",
  "输出结构",
  "回复结构",
  "先给结论",
  "再列风险",
  "最后给证据",
  "语气",
  "风格",
  "称呼",
  "叫我",
] as const;

const isInteractionPreferenceMemory = (
  item: ReturnType<typeof rankMemoryCandidates>[number]
): boolean => {
  if (item.facet === "style") return true;
  const content = normalizeSelectedContent(item.content);
  return INTERACTION_PREFERENCE_TERMS.some((term) => content.includes(term));
};

const isOffCurrentPath = (
  item: ReturnType<typeof rankMemoryCandidates>[number],
  context?: MemoryRankContext
): boolean => {
  const currentOwner = context?.currentOwner;
  const currentSubject = context?.currentSubject;
  if (
    currentSubject &&
    (item.subjectType === "project" || item.subjectType === "space") &&
    item.subjectType === currentSubject.subjectType &&
    item.subjectId !== currentSubject.subjectId
  ) {
    return true;
  }
  if (
    currentOwner?.ownerType === "space" &&
    item.ownerType === "user" &&
    (item.subjectType === "project" || item.subjectType === "space") &&
    item.subjectId !== currentOwner.ownerId
  ) {
    return true;
  }
  return false;
};

const selectRuntimeMemoryItems = (
  items: ReturnType<typeof rankMemoryCandidates>,
  context?: MemoryRankContext,
  userInput = ""
) => {
  const currentStacks = stackTermsIn(userInput);
  const seen = new Set<string>();
  const unique = items.filter((item) => {
    if ((item.confidence ?? 0) < COLD_STORAGE_CONFIDENCE) return false;
    if (isOffCurrentPath(item, context)) return false;
    if (conflictsWithCurrentStacks(item, currentStacks)) return false;
    const key = `${item.kind}:${normalizeSelectedContent(item.content).toLowerCase()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const selected: typeof unique = [];
  const selectedIds = new Set<string>();
  const add = (item: (typeof unique)[number] | undefined) => {
    if (!item || selectedIds.has(item.id) || selected.length >= 20) return;
    selected.push(item);
    selectedIds.add(item.id);
  };

  add(
    unique.find(
      (item) =>
        context?.currentSubject &&
        item.subjectType === context.currentSubject.subjectType &&
        item.subjectId === context.currentSubject.subjectId
    )
  );
  add(unique.find(isInteractionPreferenceMemory));
  add(
    unique.find(
      (item) =>
        context?.currentOwner &&
        item.ownerType === context.currentOwner.ownerType &&
        item.ownerId === context.currentOwner.ownerId
    )
  );
  add(unique.find((item) => item.ownerType === "user"));
  add(unique.find((item) => item.ownerType === "space"));
  add(unique.find((item) => item.subjectType === "user"));
  add(unique.find((item) => item.kind === "procedural"));
  for (const item of unique) {
    add(item);
  }
  return selected;
};

export interface MemoryVNextPureReadObservation {
  source: "vnext" | "none";
  itemCount: number;
  vnextItemCount: number;
  vnextLatencyMs: number;
  contextChars: number;
  fallbackReason?: "no_vnext_context" | "vnext_error";
  error?: string;
}

export interface MemoryRuntimeResultObservation extends MemoryInjectionObservation {
  event: "memory_runtime_result";
  configuredPure: boolean;
  configuredPrimary: boolean;
  branch: "no_owner" | "pure" | "primary" | "legacy";
  outcome: "result" | "empty" | "error" | "fallback";
  errorKind: "none" | "timeout" | "runtime_error";
}

const resolveSemanticMemoryRuntime = async (input: {
  db: any;
  userId?: string | null;
  spaceId?: string | null;
  agentKey: string;
  memorySubjectId?: string | null;
  userInput: string;
  allowedScopes?: readonly string[];
  nowMs?: number;
  ownerLimit?: number;
  corroboratedProceduralReserve?: number;
  pureReadEmit?: (observation: MemoryVNextPureReadObservation) => void;
  runtimeResultEmit?: (observation: MemoryRuntimeResultObservation) => void;
}): Promise<MemoryRuntimeResolution> => {
  const configuredPure = isMemoryVNextPureReadEnabled();
  let branch: MemoryRuntimeResultObservation["branch"] = "no_owner";
  let outcome: MemoryRuntimeResultObservation["outcome"] = "error";
  let errorKind: MemoryRuntimeResultObservation["errorKind"] = "runtime_error";
  let injection = emptyMemoryInjectionObservation();
  const injectionEmit = (observation: MemoryInjectionObservation) => {
    injection = observation;
  };
  const finish = (result: MemoryRuntimeResolution): MemoryRuntimeResolution => {
    outcome = result.promptBlock ? "result" : "empty";
    errorKind = "none";
    return result;
  };

  try {
    const owners = chooseMemoryOwners({
      userId: input.userId,
      spaceId: input.spaceId,
    });
    if (owners.length === 0) {
      return finish({ selectedItems: [], promptBlock: null });
    }

    // Pure Memory vNext Read (default ON; emergency kill-switch via NOLO_MEMORY_VNEXT_PURE_READ=0)
    if (configuredPure) {
      branch = "pure";
      const pureStart = performance.now();
      let pure: Awaited<ReturnType<typeof resolvePureVNextRuntime>> | null = null;
      let pureFailed = false;
      let pureError: unknown;
      try {
        pure = await resolvePureVNextRuntime({
          db: input.db,
          owners,
          userInput: input.userInput,
          maxTokens: MEMORY_OVERLAY_TOKEN_BUDGET,
          ...(input.allowedScopes ? { allowedScopes: input.allowedScopes } : {}),
          ...(input.nowMs !== undefined ? { nowMs: input.nowMs } : {}),
          injectionEmit,
        });
      } catch (err) {
        pureFailed = true;
        pureError = err;
      }

      const vnextLatencyMs = Math.round((performance.now() - pureStart) * 10) / 10;
      const observation: MemoryVNextPureReadObservation = {
        source: pure && pure.selectedItems.length > 0 ? "vnext" : "none",
        itemCount: pure?.selectedItems.length ?? 0,
        vnextItemCount: pure?.recalledStateCount ?? 0,
        vnextLatencyMs,
        contextChars: pure?.promptBlock?.length ?? 0,
        ...(pureFailed
          ? { fallbackReason: "vnext_error" as const, error: String(pureError) }
          : !pure || pure.selectedItems.length === 0
            ? { fallbackReason: "no_vnext_context" as const }
            : {}),
      };
      try {
        (
          input.pureReadEmit ??
          ((o) => console.info("[memory] vnext pure read", { event: "memory_vnext_pure_read", ...o }))
        )(observation);
      } catch {
        /* observation must never affect the runtime */
      }

      if (pureFailed) {
        outcome = "error";
        errorKind = "runtime_error";
        return { selectedItems: [], promptBlock: null };
      }

      return finish({
        selectedItems: pure!.selectedItems,
        promptBlock: pure!.promptBlock,
      });
    }

    // Emergency legacy read kill-switch (only when NOLO_MEMORY_VNEXT_PURE_READ=0).
    //
    // WAVE 4 RETIREMENT HANDOFF (post burn-in):
    // Once production `mem-*` legacy keys are archived/pruned and rollback is no longer needed:
    //   1. Remove this legacy branch, `selectRuntimeMemoryItems`, and `isMemoryVNextPureReadEnabled` toggle.
    //   2. Delete `packages/ai/memory/{rank,queryShared,policy}.ts` (and their tests) if no other callers remain.
    //   3. Delete one-off migration scripts `scripts/migrateLegacyMemoryToVNext*` & `scripts/verifyMemoryMigration.ts`.
    //   4. Optional: archive/move benchmark-only `vnext/{adaptiveContext,recall,inspect,recallBudget}.ts` into `vnext/benchmark/`.
    branch = "legacy";
    const policy = resolveAgentMemoryPolicy({ agentKey: input.agentKey });
    const candidates = await loadMemoryCandidatesFromDb(input.db, {
      owners,
      subjects: buildMemorySubjectsForAgent({
        userId: input.userId,
        spaceId: input.spaceId,
        agentKey: input.agentKey,
        memorySubjectId: input.memorySubjectId,
        policy,
      }),
      kinds: ["episodic", "semantic", "procedural"],
      ownerLimit: input.ownerLimit ?? DEFAULT_MEMORY_RUNTIME_OWNER_LIMIT,
      ownerFallback: policy.ownerFallback,
      corroboratedProceduralReserve:
        input.corroboratedProceduralReserve ?? CORROBORATED_PROCEDURAL_RESERVE,
    });

    const rankContext: MemoryRankContext = {
      currentOwner: input.spaceId
        ? { ownerType: "space", ownerId: input.spaceId }
        : input.userId
          ? { ownerType: "user", ownerId: input.userId }
          : null,
      currentSubject: input.spaceId
        ? { subjectType: "space", subjectId: input.spaceId }
        : input.userId
          ? { subjectType: "user", subjectId: input.userId }
          : null,
    };
    const residentItems = candidates
      .filter((item) => item.resident === true)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
      .slice(0, RESIDENT_MEMORY_RUNTIME_LIMIT);
    const retrievalCandidates = candidates.filter((item) => item.resident !== true);
    const ranked = selectRuntimeMemoryItems(
      rankMemoryCandidates(retrievalCandidates, input.userInput, rankContext),
      rankContext,
      input.userInput
    );
    const selected = [...residentItems, ...ranked];
    const promptBlock = buildMemoryOverlay(selected, {
      maxTokens: MEMORY_OVERLAY_TOKEN_BUDGET,
      injectionEmit,
    });
    if (selected.length > 0) {
      await touchMemoryItemsInDb(input.db, selected).catch(() => {});
    }
    return finish({ selectedItems: selected, promptBlock });
  } finally {
    const observation: MemoryRuntimeResultObservation = {
      ...injection,
      event: "memory_runtime_result",
      configuredPure,
      configuredPrimary: false,
      branch,
      outcome,
      errorKind,
    };
    try {
      (input.runtimeResultEmit ?? ((event) => console.info("[memory] runtime result", event)))(
        observation
      );
    } catch {
      /* observation must never affect the runtime */
    }
  }
};

export interface MemoryRuntimeWorkContextOptions {
  dialogId?: string | null;
  workContext?: "scope" | "off";
  workContextLimit?: number;
  workContextSpaceId?: string | null;
  workContextEmit?: (observation: WorkContextRecallResult) => void;
}

export const resolveMemoryRuntime = async (
  input: Parameters<typeof resolveSemanticMemoryRuntime>[0] &
    MemoryRuntimeWorkContextOptions
): Promise<MemoryRuntimeResolution> => {
  const shouldRecallWorkContext =
    (input.workContext ?? "scope") !== "off" &&
    Boolean(input.db && input.userId && input.dialogId);
  if (!shouldRecallWorkContext) {
    return resolveSemanticMemoryRuntime(input);
  }

  const trimmedUserInput = input.userInput?.trim().slice(0, 200);
  const [resolution, recall] = await Promise.all([
    resolveSemanticMemoryRuntime(input),
    recallWorkContextBlock({
      db: input.db,
      owner: { ownerType: "user", ownerId: input.userId! },
      spaceId: input.workContextSpaceId ?? input.spaceId ?? null,
      dialogId: input.dialogId!,
      ...(trimmedUserInput ? { relatedQuery: trimmedUserInput } : {}),
      ...(input.workContextLimit ? { limit: input.workContextLimit } : {}),
    }).catch((error: unknown) => ({
      status: "error" as const,
      block: null,
      items: [],
      totalActive: 0,
      hasMore: false,
      omittedCount: 0,
      truncated: false,
      tokens: 0,
      error: error instanceof Error ? error.message : String(error),
    })),
  ]);
  try {
    input.workContextEmit?.(recall);
  } catch {
    /* observation must never affect recall */
  }
  if (!recall.block) return resolution;
  return {
    ...resolution,
    promptBlock: resolution.promptBlock
      ? `${resolution.promptBlock}\n\n${recall.block}`
      : recall.block,
  };
};
