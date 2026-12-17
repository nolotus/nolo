import { tokenizeIntoSet } from "../rank";
import type { MemoryEntityVNext, MemoryStateVNext } from "./types";
import { isWorkContextState } from "./workContext";

/**
 * Memory vNext M4/M5 — cheap local recall over current States.
 *
 * Foreground-safe: pure, synchronous, no LLM, no I/O (the caller loads the
 * owner context once). Uses the legacy ranker's `tokenize` (words + CJK
 * bigrams) so legacy and vNext share one notion of lexical relevance.
 *
 * Relevance gate: a State is recalled when at least MIN_SHARED_TOKENS distinct
 * query tokens appear in its facet / text / Entity name / aliases. At production
 * corpus size a single **rare** token (document frequency ≤ 5%) is already
 * sufficient — short queries like "clash" tokenize to one word and would
 * otherwise never be recalled. One shared CJK bigram (e.g. "技术") is too weak
 * a signal to inject memory into an unrelated conversation.
 */

export const MIN_SHARED_TOKENS = 2;
export const MAX_LOCAL_RECALL_STATES = 8;
export const VNEXT_CORRECTION_SUPPRESS_THRESHOLD = 2;
export const GLOBAL_MEMORY_SCOPE = "global";

const MS_PER_DAY = 86_400_000;
const SCOPED_HALF_LIFE_DAYS = 45;
const GLOBAL_HALF_LIFE_DAYS = 180;

const LOW_SIGNAL_EXACT_PHRASES = new Set([
  "hi", "hey", "hello", "yo", "sup", "ok", "okay", "kk", "yes", "no", "yep", "nope",
  "thanks", "thx", "ty", "gm", "gn", "ping",
  "你好", "您好", "嗨", "哈喽", "在吗", "在么", "好的", "好", "可", "可以", "行",
  "嗯", "嗯嗯", "谢谢", "收到", "明白", "早", "早安", "晚安",
]);

const PREFERENCE_FACETS = new Set([
  "preference",
  "style",
  "response_style_preference",
]);

/**
 * Pure deterministic gate for phatic / greeting-only turns (e.g. "hi", "你好", "在吗").
 * Skips non-resident lexical recall so stray rare-token matches cannot hijack trivial turns.
 */
export const isLowSignalMemoryQuery = (query: string): boolean => {
  const cleaned = query
    .trim()
    .toLowerCase()
    .replace(/[\s~`!@#$%^&*()_+\-=[\]{};:'",.<>/?\|，。！？、：；~·…—]+/gu, " ")
    .trim();
  if (!cleaned) return true;
  if (LOW_SIGNAL_EXACT_PHRASES.has(cleaned)) return true;
  const parts = cleaned.split(/\s+/);
  return parts.length <= 2 && parts.every((part) => LOW_SIGNAL_EXACT_PHRASES.has(part));
};

export const normalizeMemoryScope = (raw?: string | null): string => {
  if (typeof raw !== "string") return GLOBAL_MEMORY_SCOPE;
  const trimmed = raw.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : GLOBAL_MEMORY_SCOPE;
};

const CANONICAL_RESTRICTED_SCOPE_RE = /^(project|machine):[a-z0-9][a-z0-9._-]{1,63}$/;

export const resolveStateScope = (state: MemoryStateVNext): string => {
  if (typeof state.scope === "string" && state.scope.trim().length > 0) {
    return normalizeMemoryScope(state.scope);
  }
  if (state.value && typeof state.value === "object" && !Array.isArray(state.value)) {
    const valScope = (state.value as Record<string, unknown>).scope;
    if (typeof valScope === "string" && valScope.trim().length > 0) {
      const normalized = normalizeMemoryScope(valScope);
      if (normalized === GLOBAL_MEMORY_SCOPE || CANONICAL_RESTRICTED_SCOPE_RE.test(normalized)) {
        return normalized;
      }
    }
  }
  return GLOBAL_MEMORY_SCOPE;
};

export const resolveStateExpiresAt = (state: MemoryStateVNext): string | undefined => {
  if (typeof state.expiresAt === "string" && state.expiresAt.trim().length > 0) {
    return state.expiresAt.trim();
  }
  if (state.value && typeof state.value === "object" && !Array.isArray(state.value)) {
    const valExp = (state.value as Record<string, unknown>).expiresAt;
    if (typeof valExp === "string" && valExp.trim().length > 0) {
      return valExp.trim();
    }
  }
  return undefined;
};

export const isStateExpired = (state: MemoryStateVNext, nowMs: number): boolean => {
  const expiresAt = resolveStateExpiresAt(state);
  if (!expiresAt) return false;
  const expMs = Date.parse(expiresAt);
  return Number.isFinite(expMs) && expMs <= nowMs;
};

export const isStateAllowedInScopes = (
  state: MemoryStateVNext,
  allowedScopes?: ReadonlySet<string> | null
): boolean => {
  const scope = resolveStateScope(state);
  if (scope === GLOBAL_MEMORY_SCOPE) return true;
  if (!allowedScopes || allowedScopes.size === 0) return false;
  return allowedScopes.has(scope);
};

/**
 * Coarse day-bucketed decay factor in [0.5, 1.0].
 * Preferences never decay; scoped project/machine pitfalls decay faster (45d half-life);
 * general global memories decay gently (180d half-life, floor 0.75).
 */
export const computeStateDecayFactor = (
  state: MemoryStateVNext,
  nowMs: number
): number => {
  if (PREFERENCE_FACETS.has(state.facet)) return 1;
  const refIso = state.updatedAt || state.createdAt;
  const refMs = Date.parse(refIso);
  if (!Number.isFinite(nowMs) || !Number.isFinite(refMs) || nowMs <= refMs) return 1;
  const ageDays = Math.floor((nowMs - refMs) / MS_PER_DAY);
  if (ageDays <= 0) return 1;
  const scope = resolveStateScope(state);
  if (scope !== GLOBAL_MEMORY_SCOPE) {
    return 0.5 + 0.5 * Math.pow(0.5, ageDays / SCOPED_HALF_LIFE_DAYS);
  }
  return 0.75 + 0.25 * Math.pow(0.5, ageDays / GLOBAL_HALF_LIFE_DAYS);
};

/**
 * IDF 门控：小语料下统计量没有意义，且会让既有小样本断言变得脆弱，
 * 所以只在语料达到这个规模后才启用。
 */
export const IDF_MIN_CORPUS = 20;

/**
 * 文档频率占比**不高于**此值（代码是 `df <= cutoff`，不是 `<`）的 token
 * 算「稀有词」。生产库实测（871 条 State）：`worktree`/`grok` 这类 ≈0.5%，
 * 而 `本机`/`系统`/`分组` 这类泛词会超过 5%——正是它们造成了
 * 「Claude 分组」误召回时区记忆。
 */
export const RARE_DF_RATIO = 0.05;

/**
 * 稀有词文档频率（df）的绝对上限条数。
 *
 * 为什么需要绝对上限：
 * 单纯用百分比 `prepared.length * RARE_DF_RATIO` 会随语料线性放大。
 * - main 生产库 871 条 State 时：871 * 0.05 = 43.55，稀有词带宽高达 43 条，单个泛 token
 *   就能放行大量无关记忆，失去过滤意义；
 * - alpha 规模（91 条）时：91 * 0.05 = 4.55（df <= 4），稀有带仅 4 条；
 * - 取值依据：设定绝对封顶为 5，alpha 规模下 min(4.55, 5) = 4.55，现有 df <= 4 行为严格
 *   保持不变；在大语料（如 main 871 条）下被封顶在 df <= 5，防止泛词放行。
 */
export const RARE_DF_MAX_DOCS = 5;

export interface MemoryVNextLocalRecallHit {
  state: MemoryStateVNext;
  /** Distinct query tokens found in the State's searchable text. */
  sharedTokens: number;
}

/**
 * Pre-compiled inverted token index over a snapshot of active Memory vNext States.
 *
 * Lookup complexity drops from O(|states| * avgLen + |query| * |states|) to
 * O(|query| + sum_{t in query} |postings(t)|) with O(1) document-frequency
 * (`postings.get(token).length`) for IDF gating.
 */
export interface CompiledMemoryVNextRecallIndex {
  readonly states: readonly MemoryStateVNext[];
  readonly postings: ReadonlyMap<string, readonly number[]>;
}

/**
 * Safe, unambiguous domain-specific synonyms.
 * Deliberately excludes high-collision general verbs like "run" / "running" / "jog",
 * which cause false positive bleed in software tasks (e.g. "how to run deploy script").
 */
const SAFE_TECHNICAL_SYNONYMS: Record<string, string[]> = {
  pr: ["审查", "代码审查", "diff"],
  diff: ["审查", "代码审查"],
  review: ["审查", "代码审查"],
  deploy: ["部署", "发版"],
  release: ["发版", "发布"],
  desktop: ["桌面", "桌面端"],
};

// Pre-tokenize static synonym expansions once at module load instead of per query.
const SAFE_TECHNICAL_SYNONYM_TOKENS = new Map<string, readonly string[]>(
  Object.entries(SAFE_TECHNICAL_SYNONYMS).map(([key, syns]) => {
    const expanded = new Set<string>();
    for (let i = 0; i < syns.length; i += 1) {
      tokenizeIntoSet(syns[i]!, expanded);
    }
    return [key, Array.from(expanded)];
  })
);

const buildQueryTokens = (query: string): Set<string> => {
  const queryTokens = new Set<string>();
  tokenizeIntoSet(query, queryTokens);
  if (queryTokens.size === 0) return queryTokens;

  // Collect expansions from raw tokens only (non-transitive, matching prior rawTokens pass).
  let extra: string[] | null = null;
  for (const token of queryTokens) {
    const syns = SAFE_TECHNICAL_SYNONYM_TOKENS.get(token);
    if (syns) {
      if (!extra) extra = [];
      for (let i = 0; i < syns.length; i += 1) {
        extra.push(syns[i]!);
      }
    }
  }
  if (extra) {
    for (let i = 0; i < extra.length; i += 1) {
      queryTokens.add(extra[i]!);
    }
  }
  return queryTokens;
};

/**
 * Compile an inverted token index over active non-empty States.
 * Pure and deterministic; safe to reuse across any number of queries against
 * the same `(entities, states)` snapshot.
 */
export const compileMemoryVNextRecallIndex = (
  entities: readonly MemoryEntityVNext[],
  states: readonly MemoryStateVNext[],
  options?: { excludeWorkContext?: boolean }
): CompiledMemoryVNextRecallIndex => {
  const excludeWorkContext = options?.excludeWorkContext === true;
  const entityById = new Map<string, MemoryEntityVNext>();
  for (let i = 0; i < entities.length; i += 1) {
    const entity = entities[i]!;
    entityById.set(entity.id, entity);
  }

  // Only scan for semantic-covered evidence IDs when at least one `st-legacy-*` state exists.
  let hasLegacyState = false;
  for (let i = 0; i < states.length; i += 1) {
    if (states[i]!.id.startsWith("st-legacy-")) {
      hasLegacyState = true;
      break;
    }
  }

  let semanticCoveredEvidenceIds: Set<string> | null = null;
  if (hasLegacyState) {
    semanticCoveredEvidenceIds = new Set<string>();
    for (let i = 0; i < states.length; i += 1) {
      const state = states[i]!;
      if (
        state.id.startsWith("st-legacy-") ||
        state.retiredAt ||
        (state.correctionCount ?? 0) >= VNEXT_CORRECTION_SUPPRESS_THRESHOLD ||
        !state.text.trim()
      ) {
        continue;
      }
      if (excludeWorkContext && isWorkContextState(state)) continue;
      for (let j = 0; j < state.evidenceIds.length; j += 1) {
        semanticCoveredEvidenceIds.add(state.evidenceIds[j]!);
      }
    }
  }

  const activeStates: MemoryStateVNext[] = [];
  const postings = new Map<string, number[]>();
  const stateTokens = new Set<string>();

  for (let i = 0; i < states.length; i += 1) {
    const state = states[i]!;
    if (
      state.retiredAt ||
      (state.correctionCount ?? 0) >= VNEXT_CORRECTION_SUPPRESS_THRESHOLD ||
      !state.text.trim()
    ) {
      continue;
    }
    if (excludeWorkContext && isWorkContextState(state)) continue;
    if (
      semanticCoveredEvidenceIds &&
      state.id.startsWith("st-legacy-") &&
      state.evidenceIds.length > 0 &&
      state.evidenceIds.every((evId) => semanticCoveredEvidenceIds.has(evId))
    ) {
      continue;
    }

    const stateIdx = activeStates.length;
    activeStates.push(state);

    stateTokens.clear();
    tokenizeIntoSet(state.facet, stateTokens);
    tokenizeIntoSet(state.text, stateTokens);
    const entity = entityById.get(state.entityId);
    if (entity) {
      tokenizeIntoSet(entity.name, stateTokens);
      const aliases = entity.aliases;
      if (aliases && aliases.length > 0) {
        for (let j = 0; j < aliases.length; j += 1) {
          tokenizeIntoSet(aliases[j]!, stateTokens);
        }
      }
    }

    for (const token of stateTokens) {
      let list = postings.get(token);
      if (!list) {
        list = [stateIdx];
        postings.set(token, list);
      } else {
        list.push(stateIdx);
      }
    }
  }

  return { states: activeStates, postings };
};

interface CachedIndexPair {
  all?: CompiledMemoryVNextRecallIndex;
  nonWorkContext?: CompiledMemoryVNextRecallIndex;
}

// Weakly-held two-level cache keyed by (states array ref -> entities array ref).
// Automatically GC'd when catalog snapshots are replaced; zero staleness risk.
const indexCache = new WeakMap<
  readonly MemoryStateVNext[],
  WeakMap<readonly MemoryEntityVNext[], CachedIndexPair>
>();

const getOrCompileIndex = (
  entities: readonly MemoryEntityVNext[],
  states: readonly MemoryStateVNext[],
  excludeWorkContext: boolean
): CompiledMemoryVNextRecallIndex => {
  let byEntities = indexCache.get(states);
  if (!byEntities) {
    byEntities = new WeakMap();
    indexCache.set(states, byEntities);
  }
  let pair = byEntities.get(entities);
  if (!pair) {
    pair = {};
    byEntities.set(entities, pair);
  }
  if (excludeWorkContext) {
    if (!pair.nonWorkContext) {
      pair.nonWorkContext = compileMemoryVNextRecallIndex(entities, states, {
        excludeWorkContext: true,
      });
    }
    return pair.nonWorkContext;
  }
  if (!pair.all) {
    pair.all = compileMemoryVNextRecallIndex(entities, states);
  }
  return pair.all;
};

// Reusable generation-stamped scratch buffers for synchronous O(1) posting accumulation
// (avoids per-query Map<number, number> allocations and hash lookups).
let scratchCapacity = 0;
let scratchStamp = 0;
let stampBuf = new Uint32Array(0);
let sharedBuf = new Uint32Array(0);
let rareBuf = new Uint32Array(0);

const ensureScratch = (needed: number): number => {
  if (needed > scratchCapacity) {
    let next = Math.max(256, scratchCapacity);
    while (next < needed) next *= 2;
    scratchCapacity = next;
    stampBuf = new Uint32Array(next);
    sharedBuf = new Uint32Array(next);
    rareBuf = new Uint32Array(next);
    scratchStamp = 0;
  }
  scratchStamp += 1;
  if (scratchStamp === 0xffffffff) {
    stampBuf.fill(0);
    scratchStamp = 1;
  }
  return scratchStamp;
};

/**
 * Execute foreground lexical + IDF-gated recall against a pre-compiled index.
 * Visits only states present in the posting lists of `query` tokens.
 */
export interface LocalRecallFilterOptions {
  /** Allowed non-global scopes (e.g. ["project:bun-nolo", "machine:fedora"]). Global is always allowed. */
  allowedScopes?: readonly string[];
  /** Reference timestamp in ms for TTL and day-bucketed decay (defaults to Date.now()). */
  nowMs?: number;
}

export const recallMemoryVNextFromIndex = (
  index: CompiledMemoryVNextRecallIndex,
  query: string,
  limit = MAX_LOCAL_RECALL_STATES,
  options?: LocalRecallFilterOptions
): MemoryVNextLocalRecallHit[] => {
  const activeCount = index.states.length;
  const maxResults = Number.isFinite(limit) ? Math.floor(limit) : MAX_LOCAL_RECALL_STATES;
  if (activeCount === 0 || maxResults <= 0) return [];
  if (isLowSignalMemoryQuery(query)) return [];

  const queryTokens = buildQueryTokens(query);
  if (queryTokens.size === 0) return [];

  const nowMs =
    typeof options?.nowMs === "number" && Number.isFinite(options.nowMs)
      ? options.nowMs
      : Date.now();
  const allowedScopeSet =
    options?.allowedScopes && options.allowedScopes.length > 0
      ? new Set(options.allowedScopes.map((s) => normalizeMemoryScope(s)))
      : null;

  // IDF 门控：为每个 query token 算文档频率，泛词降权。
  // 语料太小（< IDF_MIN_CORPUS）时统计无意义，跳过门控，行为与旧版一致。
  const useIdf = activeCount >= IDF_MIN_CORPUS;
  const rareCutoff = Math.min(activeCount * RARE_DF_RATIO, RARE_DF_MAX_DOCS);

  const stamp = ensureScratch(activeCount);
  const touched: number[] = [];
  let rareTokenCount = 0;

  for (const token of queryTokens) {
    const posting = index.postings.get(token);
    if (!posting || posting.length === 0) continue;

    // 只有「库里存在但少见」的词才算稀有词（df > 0 && df <= rareCutoff）。
    // df === 0 表示整个语料里没有这个词——它无法区分相关与不相关。
    const isRare = useIdf && posting.length <= rareCutoff;
    if (isRare) rareTokenCount += 1;

    for (let i = 0; i < posting.length; i += 1) {
      const stateIdx = posting[i]!;
      if (stampBuf[stateIdx] !== stamp) {
        stampBuf[stateIdx] = stamp;
        sharedBuf[stateIdx] = 1;
        rareBuf[stateIdx] = isRare ? 1 : 0;
        touched.push(stateIdx);
      } else {
        sharedBuf[stateIdx] += 1;
        if (isRare) rareBuf[stateIdx] += 1;
      }
    }
  }

  if (touched.length === 0) return [];

  const scored: Array<MemoryVNextLocalRecallHit & { score: number }> = [];
  for (let i = 0; i < touched.length; i += 1) {
    const stateIdx = touched[i]!;
    const sharedTokens = sharedBuf[stateIdx]!;
    const rareShared = rareBuf[stateIdx]!;
    if (sharedTokens < MIN_SHARED_TOKENS) {
      // 例外：命中一个**稀有词**就够（"clash"/"worktree"/"grok" 这类专有词）。
      if (!(useIdf && rareShared >= 1)) continue;
    }
    // 生产规模下，若 query 里存在稀有词而本条一个都没命中，说明只是靠
    // 「本机/系统」这类泛词蹭上的，丢弃。
    if (useIdf && rareTokenCount > 0 && rareShared === 0) continue;

    const state = index.states[stateIdx]!;
    if (isStateExpired(state, nowMs)) continue;
    if (!isStateAllowedInScopes(state, allowedScopeSet)) continue;

    const baseScore = useIdf ? rareShared * 10 + sharedTokens : sharedTokens;
    const decayFactor = computeStateDecayFactor(state, nowMs);
    const correctionPenalty = (state.correctionCount ?? 0) > 0 ? 0.5 : 0;
    scored.push({
      state,
      sharedTokens,
      score: baseScore * decayFactor - correctionPenalty,
    });
  }

  if (scored.length === 0) return [];
  scored.sort((a, b) => b.score - a.score || a.state.id.localeCompare(b.state.id));

  const outLen = Math.min(maxResults, scored.length);
  const result = new Array<MemoryVNextLocalRecallHit>(outLen);
  for (let i = 0; i < outLen; i += 1) {
    const hit = scored[i]!;
    result[i] = { state: hit.state, sharedTokens: hit.sharedTokens };
  }
  return result;
};

export const recallMemoryVNextLocal = (input: {
  query: string;
  entities: readonly MemoryEntityVNext[];
  states: readonly MemoryStateVNext[];
  limit?: number;
  excludeWorkContext?: boolean;
  allowedScopes?: readonly string[];
  nowMs?: number;
}): MemoryVNextLocalRecallHit[] => {
  if (input.states.length === 0) return [];
  const index = getOrCompileIndex(
    input.entities,
    input.states,
    input.excludeWorkContext === true
  );
  return recallMemoryVNextFromIndex(
    index,
    input.query,
    input.limit ?? MAX_LOCAL_RECALL_STATES,
    {
      allowedScopes: input.allowedScopes,
      nowMs: input.nowMs,
    }
  );
};
