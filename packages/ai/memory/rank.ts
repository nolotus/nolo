import type { MemoryItem, MemoryOwnerRef, MemorySubjectRef } from "./types";

const MEMORY_IDENTIFIER_REGEX = /\b(?:memory|noise)-[a-z0-9][a-z0-9-]*/gi;
const WORD_SEPARATOR_REGEX = /[\s,.;:!?()[\]{}"'`，。！？：；、]/;

const ASCII_SEPARATOR_TABLE = new Uint8Array(128);
for (let code = 0; code < 128; code += 1) {
  if (WORD_SEPARATOR_REGEX.test(String.fromCharCode(code))) {
    ASCII_SEPARATOR_TABLE[code] = 1;
  }
}

const isWordSeparator = (code: number): boolean => {
  if (code < 128) return ASCII_SEPARATOR_TABLE[code] === 1;
  if (
    code === 0xff0c || // ，
    code === 0x3002 || // 。
    code === 0xff01 || // ！
    code === 0xff1f || // ？
    code === 0xff1a || // ：
    code === 0xff1b || // ；
    code === 0x3001 // 、
  ) {
    return true;
  }
  return (
    code === 0x00a0 ||
    code === 0x3000 ||
    code === 0xfeff ||
    code === 0x1680 ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    (code >= 0x2000 && code <= 0x200a)
  );
};

const isCjkCode = (code: number): boolean =>
  (code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf);

export const tokenize = (text: string): string[] => {
  if (text.length === 0) return [];

  const normalized = text.toLowerCase();
  const len = normalized.length;
  if (len < 2) return [];
  const tokens: string[] = [];
  let wordStart = 0;
  let hasCjk = false;

  for (let i = 0; i < len; i += 1) {
    const code = normalized.charCodeAt(i);
    if (isCjkCode(code)) {
      hasCjk = true;
      continue;
    }
    if (isWordSeparator(code)) {
      if (i - wordStart >= 2) {
        tokens.push(normalized.slice(wordStart, i));
      }
      wordStart = i + 1;
    }
  }
  if (len - wordStart >= 2) {
    tokens.push(normalized.slice(wordStart, len));
  }

  if (hasCjk) {
    let i = 0;
    while (i < len) {
      if (!isCjkCode(normalized.charCodeAt(i))) {
        i += 1;
        continue;
      }
      const runStart = i;
      i += 1;
      while (i < len && isCjkCode(normalized.charCodeAt(i))) {
        i += 1;
      }
      const runLen = i - runStart;
      if (runLen >= 2) {
        tokens.push(normalized.slice(runStart, i));
        for (let j = runStart; j < i - 1; j += 1) {
          tokens.push(normalized.slice(j, j + 2));
        }
      }
    }
  }

  return tokens;
};

const tokenizeNormalizedIntoSet = (
  normalized: string,
  target: Set<string>
): void => {
  const len = normalized.length;
  if (len < 2) return;

  let wordStart = 0;
  let cjkStart = -1;

  for (let i = 0; i < len; i += 1) {
    const code = normalized.charCodeAt(i);
    if (isCjkCode(code)) {
      if (cjkStart === -1) cjkStart = i;
      continue;
    }
    const isSep = isWordSeparator(code);
    if (cjkStart !== -1) {
      const runLen = i - cjkStart;
      if (runLen >= 2) {
        if (!(isSep && cjkStart === wordStart)) {
          target.add(normalized.slice(cjkStart, i));
        }
        if (runLen > 2) {
          for (let j = cjkStart; j < i - 1; j += 1) {
            target.add(normalized.slice(j, j + 2));
          }
        }
      }
      cjkStart = -1;
    }
    if (isSep) {
      if (i - wordStart >= 2) {
        target.add(normalized.slice(wordStart, i));
      }
      wordStart = i + 1;
    }
  }

  if (len - wordStart >= 2) {
    target.add(normalized.slice(wordStart, len));
  }
  if (cjkStart !== -1) {
    const runLen = len - cjkStart;
    if (runLen >= 2) {
      if (cjkStart !== wordStart) {
        target.add(normalized.slice(cjkStart, len));
      }
      if (runLen > 2) {
        for (let j = cjkStart; j < len - 1; j += 1) {
          target.add(normalized.slice(j, j + 2));
        }
      }
    }
  }
};

/**
 * Tokenize `text` directly into `target` in a single pass without intermediate arrays.
 * Produces the exact same distinct token set as `new Set(tokenize(text))`.
 */
export const tokenizeIntoSet = (text: string, target: Set<string>): void => {
  if (text.length === 0) return;
  tokenizeNormalizedIntoSet(text.toLowerCase(), target);
};

interface PreparedRankQuery {
  queryTokens: Set<string>;
  queryDenom: number;
  identifiersLower: string[];
}

const prepareRankQuery = (query: string): PreparedRankQuery => {
  const queryTokens = new Set<string>();
  tokenizeIntoSet(query, queryTokens);
  const rawIdentifiers = query.match(MEMORY_IDENTIFIER_REGEX);
  const identifiersLower = rawIdentifiers
    ? rawIdentifiers.map((identifier) => identifier.toLowerCase())
    : [];
  return {
    queryTokens,
    queryDenom: Math.max(2, queryTokens.size),
    identifiersLower,
  };
};

const keywordScorePrepared = (
  prepared: PreparedRankQuery,
  contentLower: string,
  item: MemoryItem,
  haystack: Set<string>
): number => {
  const { queryTokens, queryDenom } = prepared;
  if (queryTokens.size === 0) return 0;

  haystack.clear();
  tokenizeNormalizedIntoSet(contentLower, haystack);
  const tags = item.tags;
  if (tags) {
    for (let i = 0; i < tags.length; i += 1) {
      haystack.add(tags[i]!.toLowerCase());
    }
  }
  if (item.patternKey) {
    haystack.add(item.patternKey.toLowerCase());
  }

  let matches = 0;
  for (const token of queryTokens) {
    if (haystack.has(token)) matches += 1;
  }
  return Math.min(1, matches / queryDenom);
};

const identifierScorePrepared = (
  prepared: PreparedRankQuery,
  contentLower: string
): number => {
  const { identifiersLower } = prepared;
  const idCount = identifiersLower.length;
  if (idCount === 0) return 0;
  let matches = 0;
  for (let i = 0; i < idCount; i += 1) {
    if (contentLower.includes(identifiersLower[i]!)) matches += 1;
  }
  return matches / idCount;
};

/** 一天的毫秒数。 */
const DAY_MS = 86_400_000;

/**
 * 写入后一直没被召回过的记忆，超过这个天数开始降权。
 * 新写入的记忆 lastActivatedAt === createdAt，检索 recency 满分，会靠"新鲜"
 * 挤掉长期稳定的相关偏好；降权依据仅仅是它此后从未被检索进 overlay
 * （retrieval，不是"使用"——见 storeShared.ts 的字段语义说明）。
 * 实测：库里 34 条 activationCount=0（零检索）的记忆全是工程类一次性条目。
 */
const UNRETRIEVED_MEMORY_GRACE_DAYS = 3;

/** 零检索降权的下限——降权而非封杀，仍可被强关键词命中救回。 */
const MIN_UNRETRIEVED_SCORE_FACTOR = 0.3;

/** 零检索降权的半衰期（天）。 */
const UNRETRIEVED_DECAY_HALF_LIFE_DAYS = 7;

/**
 * 基础检索频率分：近期被召回 + 召回得多 = 高分。
 *
 * 注意：activationCount / lastActivatedAt 是 legacy 存储名，实际含义是
 * retrieval（被选中注入 overlay 的次数/最后时间），不表示模型使用了该记忆，
 * 更不表示使用产生了正面效果。因此它只能作为弱检索信号（权重 0.09），
 * 而不是对"成功使用"的强化证据。
 */
const retrievalFrequencyScore = (
  item: MemoryItem,
  nowMs: number,
  lastRetrievedMs: number
): number => {
  const ageDays = Math.max(0, (nowMs - lastRetrievedMs) / DAY_MS);
  const recency = 1 / (1 + ageDays / 7);
  const frequency = Math.min(1, Math.log1p(item.activationCount ?? 0) / 3);
  return 0.7 * recency + 0.3 * frequency;
};

/**
 * 未检索记忆的时间衰减因子。
 *
 * 过了宽限期仍未被检索 = 写进来就从未进入过 overlay，逐步让位给常被检索的记忆。
 * 用创建时间判断（lastActivatedAt 对未检索条目恒等于 createdAt，无法区分）。
 * 返回 1 表示不衰减。
 */
const unretrievedDecayFactor = (
  item: MemoryItem,
  nowMs: number,
  createdMs: number
): number => {
  if ((item.activationCount ?? 0) !== 0) return 1;
  const createdAgeDays = Math.max(0, (nowMs - createdMs) / DAY_MS);
  if (createdAgeDays <= UNRETRIEVED_MEMORY_GRACE_DAYS) return 1;
  const overdue = createdAgeDays - UNRETRIEVED_MEMORY_GRACE_DAYS;
  return Math.max(
    MIN_UNRETRIEVED_SCORE_FACTOR,
    1 / (1 + overdue / UNRETRIEVED_DECAY_HALF_LIFE_DAYS)
  );
};

/**
 * 检索信号（legacy 名 activation）：纯 retrieval 统计的弱相关性信号。
 * 权重 0.09，明显低于 query/path 等强信号——它不构成 self-reinforcement
 * 的证据，只能轻微偏向常被召回的条目。
 */
const retrievalScore = (
  item: MemoryItem,
  nowMs: number,
  createdMs: number,
  lastRetrievedMs: number
): number =>
  retrievalFrequencyScore(item, nowMs, lastRetrievedMs) *
  unretrievedDecayFactor(item, nowMs, createdMs);

const creationRecencyScore = (createdMs: number, nowMs: number): number => {
  const ageDays = Math.max(0, (nowMs - createdMs) / DAY_MS);
  return 1 / (1 + ageDays / 7);
};

const typeFitScore = (item: MemoryItem): number => {
  if (item.kind === "episodic") return 0.75;
  if (item.kind === "semantic") return 0.9;
  return 0.85;
};

const understandingScore = (item: MemoryItem): number => {
  if (!item.tags?.includes("understanding-memory")) return 0;
  if (item.facet === "unfinished") return 1;
  if (item.facet === "tension") return 0.95;
  if (item.facet === "preference") return 0.85;
  if (item.facet === "style") return 0.75;
  return 0.8;
};

export interface MemoryRankContext {
  currentOwner?: MemoryOwnerRef | null;
  currentSubject?: MemorySubjectRef | null;
}

const pathScore = (item: MemoryItem, context?: MemoryRankContext): number => {
  let score = 0;
  if (
    context?.currentOwner &&
    item.ownerType === context.currentOwner.ownerType &&
    item.ownerId === context.currentOwner.ownerId
  ) {
    score += 0.65;
  }
  if (
    context?.currentSubject &&
    item.subjectType === context.currentSubject.subjectType &&
    item.subjectId === context.currentSubject.subjectId
  ) {
    score += 0.85;
  }
  return Math.min(1, score);
};

const scoreMemoryItemPrepared = (
  item: MemoryItem,
  prepared: PreparedRankQuery,
  nowMs: number,
  context: MemoryRankContext | undefined,
  haystack: Set<string>
): number => {
  const needsContentLower =
    prepared.queryTokens.size > 0 || prepared.identifiersLower.length > 0;
  const contentLower = needsContentLower ? item.content.toLowerCase() : "";
  const queryMatch = keywordScorePrepared(prepared, contentLower, item, haystack);
  const identifierMatch = identifierScorePrepared(prepared, contentLower);
  const createdMs = Date.parse(item.createdAt);
  const lastRetrievedMs =
    item.lastActivatedAt && item.lastActivatedAt !== item.createdAt
      ? Date.parse(item.lastActivatedAt)
      : createdMs;
  const retrieval = retrievalScore(item, nowMs, createdMs, lastRetrievedMs);
  const createdRecency = creationRecencyScore(createdMs, nowMs);
  const importance = item.importance ?? 0;
  const confidence = item.confidence ?? 0;
  const typeFit = typeFitScore(item);
  const understanding = understandingScore(item);
  const path = pathScore(item, context);
  return (
    0.25 * queryMatch +
    0.2 * identifierMatch +
    0.2 * path +
    0.09 * retrieval + // weak retrieval signal, NOT successful-use reinforcement
    0.16 * createdRecency +
    0.06 * importance +
    0.03 * confidence +
    0.02 * typeFit +
    0.01 * understanding
  );
};

export const scoreMemoryItem = (
  item: MemoryItem,
  query: string,
  nowMs = Date.now(),
  context?: MemoryRankContext
): number =>
  scoreMemoryItemPrepared(
    item,
    prepareRankQuery(query),
    nowMs,
    context,
    new Set<string>()
  );

export const rankMemoryCandidates = (
  items: MemoryItem[],
  query: string,
  context?: MemoryRankContext
): MemoryItem[] => {
  const len = items.length;
  if (len <= 1) return [...items];

  const nowMs = Date.now();
  const prepared = prepareRankQuery(query);
  const scratchHaystack = new Set<string>();

  // Schwartzian transform: score each candidate once in O(N) instead of O(N log N) inside .sort().
  const decorated = new Array<{
    item: MemoryItem;
    isExplicit: boolean;
    sortValue: number;
    idx: number;
  }>(len);

  for (let i = 0; i < len; i += 1) {
    const item = items[i]!;
    const isExplicit = item.sourceKind === "explicit-user-directive";
    decorated[i] = {
      item,
      isExplicit,
      sortValue: isExplicit
        ? Date.parse(item.createdAt)
        : scoreMemoryItemPrepared(item, prepared, nowMs, context, scratchHaystack),
      idx: i,
    };
  }

  decorated.sort((a, b) => {
    if (a.isExplicit !== b.isExplicit) return b.isExplicit ? 1 : -1;
    return b.sortValue - a.sortValue || a.idx - b.idx;
  });

  const ranked = new Array<MemoryItem>(len);
  for (let i = 0; i < len; i += 1) {
    ranked[i] = decorated[i]!.item;
  }
  return ranked;
};
