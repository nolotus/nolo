import { buildAgentSubjectTarget, resolveScopedMemoryTargets, type MemoryScope } from "./scope";
import { createMemoryItem } from "./storeShared";
import { normalizeTopicKey, rememberExplicitVNext } from "./vnext/rememberExplicit";
import { loadExplicitMemoryItems } from "./vnext/explicitItems";
import { tokenize } from "./rank";
import type {
  ExternalMemoryImportMetadata,
  MemoryItem,
  MemoryProvenance,
  MemoryKind,
  MemoryOwnerType,
  MemorySubjectType,
  MemoryVisibility,
} from "./types";

export type RememberMemoryScope = MemoryScope;

export type RememberMemorySource = "user-directive" | "agent-inferred";

export interface RememberMemoryInput {
  db?: any;
  userId?: string | null;
  spaceId?: string | null;
  dialogId?: string | null;
  content: string;
  scope?: RememberMemoryScope;
  kind?: MemoryKind;
  /**
   * 记忆来源——决定初始置信度。
   * - "user-directive"：用户明确要求记住（如"请记住 X"）→ 高置信
   * - "agent-inferred"：agent 推测值得记（如 rememberMemory tool 调用）→ 中低置信
   * 默认 "agent-inferred"（向后兼容：现有调用方不传 source 时保持旧行为）。
   */
  source?: RememberMemorySource;
  /** Declared provenance, independent of user-directive authority. */
  provenance?: MemoryProvenance;
  /**
   * procedural 的复现证据：这个流程/排障步骤此前在什么时候遇到过。
   *
   * 长期记忆里 procedural 的定义是「重复出现的可执行流程」，但 kind 由模型自行
   * 传入，仅靠 schema 描述约束无效——实测 220 条存量里 92 条（42%）是被误标成
   * procedural 的一次性排障实录，它们挤占 overlay 里 procedural 的固定配额，
   * 导致真正的 runbook 召不回来。
   *
   * 因此 procedural 需要显式给出复现证据；给不出的一律降级为 episodic
   * （降级而非报错：记忆写入不该因为分类不准就丢内容）。
   */
  recurrenceEvidence?: string | null;
  /**
   * Optional agent subject key. When provided, the resolved owner target's
   * subject is rewritten to { subjectType: "agent", subjectId: agentKey } so
   * the memory shows up in that agent's "这个 Agent 记得你什么" tab.
   */
  agentKey?: string | null;
  /** Explicit relationship subject; overrides agentKey for storage ownership only. */
  memorySubjectId?: string | null;
  /**
   * 常驻偏好请求：要求这条记忆无条件进入 overlay 常驻区（不参与话题排序）。
   *
   * 硬门（全满足才生效）：effective subjectType=user ∧
   * sourceKind=explicit-user-directive（source="user-directive"）∧ content ≤240 字符。
   * 任一不满足则忽略 resident（降级为普通条目），拒绝原因见
   * result.residentIgnoredReason。
   */
  resident?: boolean;
  /**
   * 可选稳定主题键（如 "code-formatter"）。
   * 同一 (owner, subjectType, subjectId, kind, topicKey) 写入新内容时，
   * 底层原子退役此前活跃的旧 State（retiredAt），保留完整历史与证据链；
   * 未传或空串时保持独立记录行为。
   */
  topicKey?: string | null;
  /** Optional retrieval scope (e.g. "global", "project:bun-nolo", "machine:fedora"). */
  retrievalScope?: string | null;
  /** Optional ISO-8601 expiration timestamp; expired items are excluded from recall. */
  expiresAt?: string | null;
  /**
   * Optional metadata from an external Portable Memory Exchange import.
   * Preserved on State/Evidence for round-trip fidelity without elevating
   * Nolo source authority or resident status.
   */
  externalImport?: Omit<ExternalMemoryImportMetadata, "importedAt"> & {
    importedAt?: string;
  };
}

export interface RememberMemoryResult {
  success: true;
  content: string;
  requestedScope: RememberMemoryScope;
  /**
   * 请求的 kind 与实际落库的 kind——procedural 缺复现证据被降级时两者不同。
   * 调用方（工具层）据此告知模型「这条按 episodic 存了」，避免它以为写进了 runbook。
   */
  requestedKind: MemoryKind;
  savedKind: MemoryKind;
  kindDowngradeReason?: string;
  /** 调用方是否请求了 resident（常驻偏好）。 */
  residentRequested: boolean;
  /**
   * resident 是否真正落库。false 且 requested=true 时说明未过硬门
   * （subjectType 非 user / 非显式指令来源 / 内容超 240 字符），条目已按
   * 普通记忆存储——调用方据此告知用户或模型，避免误以为已常驻。
   */
  residentApplied: boolean;
  /** residentRequested=true 但未生效时的原因。 */
  residentIgnoredReason?: string;
  savedItems: MemoryItem[];
  /**
   * 语义近邻旧条（软查重提示）：本条非精确命中时，同 owner/kind/subject 下
   * token 重叠 ≥ SIMILAR_OVERLAP_THRESHOLD 的既有记忆（最多 3 条，按重叠度降序）。
   * 只提示不自动合并——调用方据此决定是否用 deleteMemory 归档被取代的旧条。
   */
  similarMemories: Array<{
    id: string;
    content: string;
    kind: MemoryKind;
    createdAt: string;
  }>;
  resolvedScopes: Array<{
    ownerType: MemoryOwnerType;
    ownerId: string;
    subjectType: MemorySubjectType;
    subjectId: string;
    visibility: MemoryVisibility;
  }>;
}

const MEMORY_KINDS = new Set<MemoryKind>(["episodic", "semantic", "procedural"]);

/**
 * procedural 硬门：没有复现证据就降级 episodic。
 * 只认非空字符串——空串/纯空白/非字符串都算没给。
 * 返回生效 kind、是否降级与规整后的证据，供落库与返回值共用。
 */
const resolveEffectiveKind = (input: {
  kind?: MemoryKind;
  recurrenceEvidence?: string | null;
}): { kind: MemoryKind; requestedKind: MemoryKind; downgraded: boolean; recurrenceEvidence: string } => {
  const requestedKind = input.kind ?? "episodic";
  if (!MEMORY_KINDS.has(requestedKind)) {
    throw new Error("rememberMemory: kind must be episodic, semantic, or procedural");
  }
  const recurrenceEvidence =
    typeof input.recurrenceEvidence === "string" ? input.recurrenceEvidence.trim() : "";
  const downgraded = requestedKind === "procedural" && !recurrenceEvidence;
  return {
    requestedKind,
    kind: downgraded ? "episodic" : requestedKind,
    downgraded,
    recurrenceEvidence,
  };
};

/**
 * 初始置信度按来源区分（§3.2 判别标准）：
 * user-directive（用户明确要求记住）→ 高置信，可直接影响行为
 * agent-inferred（agent 推测）→ 中低置信，只在恰好相关时轻提
 * 注意：COLD_STORAGE_CONFIDENCE=0.3，纠正惩罚=-0.2。
 * agent-inferred episodic 设 0.6 → 一次纠正降到 0.4（仍可用），两次纠正降到 0.2（冷藏）。
 * 不设 0.5 是因为一次纠正就会到 0.3 边缘——太脆弱。
 */
const resolveBaseConfidence = (source: RememberMemorySource, kind: MemoryKind): number =>
  source === "user-directive"
    ? kind === "procedural" ? 0.88 : 0.85
    : kind === "procedural" ? 0.68 : 0.6;

const buildMemoryTags = (ownerType: MemoryOwnerType, kind: MemoryKind): string[] => {
  const tags = ["agent-remembered"];
  if (ownerType !== "user") tags.push("space-context");
  if (kind === "procedural") tags.push("procedural-memory");
  return tags;
};

/**
 * resident（常驻偏好）内容长度硬门：>240 字符的请求忽略 resident、降级普通条目。
 * 常驻区独立预算有限（500 tokens），无条件入选的条目必须短小、跨话题可用。
 * 导出供测试与调用方提示文案共用，不要另起数字。
 */
export const RESIDENT_MAX_CONTENT_CHARS = 240;

/** Only the existing directive channel confers directive authority; content is not proof. */
const isExplicitUserDirectiveWrite = (source: RememberMemorySource): boolean =>
  source === "user-directive";

/**
 * resident 硬门：subjectType=user ∧ explicit-user-directive ∧ ≤240 字符。
 * 三者缺一即忽略 resident（降级为普通条目）并给出原因——resident 是写侧唯一
 * 质量门，装配侧（runtime.ts）对 resident 不再做任何话题/排序过滤。
 */
const resolveResidentGate = (input: {
  requested: boolean;
  explicitUserDirective: boolean;
  subjectType: MemorySubjectType;
  content: string;
}): { applied: boolean; reason?: string } => {
  if (!input.requested) return { applied: false };
  if (input.subjectType !== "user") {
    return {
      applied: false,
      reason:
        `resident 仅支持 subjectType=user 的记忆（本条写入 subjectType=${input.subjectType}）；` +
        "agent/space 主体的记忆会随话题变化，不能无条件注入。",
    };
  }
  if (!input.explicitUserDirective) {
    return {
      applied: false,
      reason:
        'resident 仅支持用户明确指令来源（source="user-directive"）；' +
        "agent 推断/工具自记的条目不能常驻。",
    };
  }
  if (input.content.length > RESIDENT_MAX_CONTENT_CHARS) {
    return {
      applied: false,
      reason:
        `resident 仅支持 ≤${RESIDENT_MAX_CONTENT_CHARS} 字符的偏好（本条 ${input.content.length} 字符）；` +
        "常驻区预算有限，请精简内容后重试。",
    };
  }
  return { applied: true };
};

const ISO_8601_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))?$/;

export const isValidIso8601Timestamp = (raw: string): boolean =>
  ISO_8601_TIMESTAMP_RE.test(raw) && Number.isFinite(Date.parse(raw));

export const rememberMemory = async (
  input: RememberMemoryInput
): Promise<RememberMemoryResult> => {
  const content = input.content.trim();
  if (!content) {
    throw new Error("rememberMemory: content is required");
  }
  const topicKey = normalizeTopicKey(input.topicKey);
  if (
    input.retrievalScope !== undefined &&
    input.retrievalScope !== null &&
    typeof input.retrievalScope !== "string"
  ) {
    throw new Error("rememberMemory: retrievalScope must be a string");
  }
  const retrievalScope =
    typeof input.retrievalScope === "string" && input.retrievalScope.trim().length > 0
      ? input.retrievalScope.trim().toLowerCase()
      : undefined;
  if (
    input.expiresAt !== undefined &&
    input.expiresAt !== null &&
    typeof input.expiresAt !== "string"
  ) {
    throw new Error("rememberMemory: expiresAt must be a valid ISO-8601 timestamp");
  }
  const rawExpiresAt =
    typeof input.expiresAt === "string" && input.expiresAt.trim().length > 0
      ? input.expiresAt.trim()
      : undefined;
  if (rawExpiresAt !== undefined && !isValidIso8601Timestamp(rawExpiresAt)) {
    throw new Error("rememberMemory: expiresAt must be a valid ISO-8601 timestamp");
  }
  const expiresAt = rawExpiresAt;

  const scope = input.scope ?? "auto";
  let targets: ReturnType<typeof resolveScopedMemoryTargets>;
  try {
    targets = resolveScopedMemoryTargets({
      userId: input.userId,
      spaceId: input.spaceId,
      scope,
      fallbackToUserForMissingSpace: true,
    });
  } catch (error) {
    if (scope === "user") {
      throw new Error("rememberMemory: user scope requires userId");
    }
    if (scope === "space") {
      throw new Error("rememberMemory: space scope requires spaceId");
    }
    throw error;
  }
  if (targets.length === 0) {
    throw new Error("rememberMemory: no valid owner scope found");
  }

  const getDefaultDb = async () => (await import("database-engine/db")).getServerAuthorityStore();
  const db = input.db ?? await getDefaultDb();
  const { kind, requestedKind, downgraded, recurrenceEvidence } = resolveEffectiveKind({
    kind: input.kind,
    recurrenceEvidence: input.recurrenceEvidence,
  });
  const agentKey = input.agentKey?.trim() || null;
  const memorySubjectId = input.memorySubjectId?.trim() || agentKey;
  const source = input.source ?? "agent-inferred";
  // sourceKind 落库与 resident 门禁共用同一显式判定。
  const explicitUserDirective = isExplicitUserDirectiveWrite(source);
  const residentRequested = input.resident === true;
  // 每个 target 的 resident 门禁结果：把拒绝原因带回给调用方。
  const residentGates: Array<{ applied: boolean; reason?: string }> = [];

  const baseConfidence = resolveBaseConfidence(source, kind);

  const savedWithSimilar = await Promise.all(
    targets.map(async (target) => {
      const useAgentSubject = (input.scope ?? "auto") === "auto" && !!memorySubjectId;
      const subject = useAgentSubject
        ? buildAgentSubjectTarget(target, memorySubjectId)
        : target;
      // 查重与写入必须用同一个 effective subject：scope=auto 且 memorySubjectId 存在时
      // 写入 agent subject，查重若仍按 owner subject 匹配会静默失效（review BLOCK 项）。
      const agentSubjectId = useAgentSubject ? memorySubjectId : null;

      const residentGate = resolveResidentGate({
        requested: residentRequested,
        explicitUserDirective,
        subjectType: subject.subjectType,
        content,
      });
      residentGates.push(residentGate);
      const residentFields = residentGate.applied ? { resident: true } : {};

      const item = createMemoryItem({
        ownerType: target.ownerType,
        ownerId: target.ownerId,
        visibility: target.visibility,
        subjectType: subject.subjectType,
        subjectId: subject.subjectId,
        kind,
        content,
        importance: kind === "procedural" ? 0.88 : target.ownerType === "user" ? 0.82 : 0.76,
        confidence: baseConfidence,
        tags: buildMemoryTags(target.ownerType, kind),
        // 复现证据随 item 落库：procedural 的「凭什么算 runbook」必须可追溯，
        // 否则通过硬门的条目日后同样无法复核。
        ...(kind === "procedural" && recurrenceEvidence
          ? { recurrenceEvidence }
          : {}),
        patternKey: kind === "procedural" ? "procedural-runbook" : "agent-remember",
        // sourceKind 显式落库：此前全靠 getMemorySourceKind 从 patternKey 反推，
        // 导致全库 220 条 sourceKind 均为 undefined，overlay 无从区分
        // 「用户明确说的」与「agent 自己猜的」。派生函数保留给历史条目兜底。
        // explicit 判定与 resident 门禁共用。
        ...(input.provenance === "verified" || input.provenance === "stated" || input.provenance === "inferred" ? { provenance: input.provenance } : {}),
        sourceKind: explicitUserDirective ? "explicit-user-directive" : "agent-tool",
        sourceDialogId: input.dialogId ?? undefined,
        ...(topicKey ? { topicKey } : {}),
        ...(retrievalScope ? { scope: retrievalScope } : {}),
        ...(expiresAt ? { expiresAt } : {}),
        ...(input.externalImport
          ? {
              externalImport: {
                ...input.externalImport,
                importedAt: input.externalImport.importedAt ?? new Date().toISOString(),
              },
            }
          : {}),
        ...residentFields,
      });
      const { similarItems } = await findExistingAndSimilarMemories({
        db, target, content, kind, agentSubjectId,
      });
      const saved = await rememberExplicitVNext(db, item);
      const supersededItemIds = new Set(
        (saved.supersedesStateIds ?? []).map((id) => `vnext-state-${id}`)
      );
      return {
        item: saved,
        similarItems: similarItems.filter((similar) => !supersededItemIds.has(similar.id)),
      };
    }),
  );

  const savedItems = savedWithSimilar.map((entry) => entry.item);
  const similarById = new Map<string, MemoryItem>();
  for (const entry of savedWithSimilar) {
    for (const similar of entry.similarItems) similarById.set(similar.id, similar);
  }
  const similarMemories = [...similarById.values()]
    .slice(0, SIMILAR_CANDIDATES_LIMIT)
    .map((item) => ({
      id: item.id,
      content: item.content,
      kind: item.kind,
      createdAt: item.createdAt,
    }));

  const residentApplied = savedItems.some((item) => item.resident === true);
  const residentIgnoredReason =
    residentRequested && !residentApplied
      ? residentGates.find((gate) => gate.reason)?.reason ??
        "resident 请求未生效：本条已按普通记忆存储。"
      : undefined;

  return {
    success: true,
    content,
    requestedScope: scope,
    requestedKind,
    savedKind: kind,
    residentRequested,
    residentApplied,
    ...(residentIgnoredReason ? { residentIgnoredReason } : {}),
    ...(downgraded
      ? {
          kindDowngradeReason:
            "procedural 需要 recurrenceEvidence（说明此前在什么时候遇到过同一问题）；" +
            "未提供，已按 episodic 存储。若确实是重复出现的流程，请补充复现证据后重新记录。",
        }
      : {}),
    savedItems,
    similarMemories,
    resolvedScopes: targets.map((target) => ({
      ownerType: target.ownerType,
      ownerId: target.ownerId,
      subjectType: target.subjectType,
      subjectId: target.subjectId,
      visibility: target.visibility,
    })),
  };
};

/** 软查重阈值：overlap coefficient（交集 / 较小集合的 token 数）。 */
const SIMILAR_OVERLAP_THRESHOLD = 0.6;
/** 最小 query token 数：短中文内容的 CJK 2-gram 复用率高（如"部署状态"），
 * overlap 极易过阈值造成误报——低于门槛只做精确查重，不做近邻提示。 */
const SIMILAR_MIN_QUERY_TOKENS = 10;
const SIMILAR_CANDIDATES_LIMIT = 3;

/**
 * 精确查重 + 语义近邻（软查重）一次完成：单次 DB 加载 + 单次遍历。
 *
 * subject 判定与写入端 effective subject 严格一致（agentSubjectId 存在 → 匹配
 * agent subject，否则匹配 owner subject）——避免"写入 agent subject、查重按
 * owner 找"的静默失效。候选只来自当前 owner 的新版显式 State。
 *
 * 软查重只提示、不自动合并（与精确去重的"防误合并"哲学一致）。匹配判据为
 * token overlap coefficient ≥ SIMILAR_OVERLAP_THRESHOLD——演进快照（同一事实
 * 的状态更新版）通常新版覆盖/包含旧版，overlap 比 Jaccard 更贴合（Jaccard 的
 * union 会放大长文本的偶发差异导致漏报）。
 */
async function findExistingAndSimilarMemories(input: {
  db: any;
  target: { ownerType: MemoryOwnerType; ownerId: string };
  content: string;
  kind: MemoryKind;
  /** effective agent subject id：scope=auto 且 memorySubjectId 存在时非空。 */
  agentSubjectId: string | null;
}): Promise<{ existing: MemoryItem | null; similarItems: MemoryItem[] }> {
  const items = (await loadExplicitMemoryItems(input.db, input.target)).filter((item) => item.kind === input.kind);

  const subjectMatches = (item: MemoryItem): boolean =>
    input.agentSubjectId
      ? item.subjectType === "agent" && item.subjectId === input.agentSubjectId
      : item.subjectType === input.target.ownerType &&
        item.subjectId === input.target.ownerId;

  const queryTokens = new Set(tokenize(input.content));
  const canScoreSimilar = queryTokens.size >= SIMILAR_MIN_QUERY_TOKENS;
  const scored: Array<{ item: MemoryItem; overlap: number }> = [];

  for (const item of items) {
    if (!subjectMatches(item)) continue;
    // 精确命中：同一条已存在，走 bump 分支，无需近邻提示
    if (item.content === input.content) {
      return { existing: item, similarItems: [] };
    }
    if (!canScoreSimilar) continue;
    const itemTokens = new Set(tokenize(item.content));
    if (itemTokens.size === 0) continue;
    let intersection = 0;
    for (const token of queryTokens) {
      if (itemTokens.has(token)) intersection += 1;
    }
    const overlap = intersection / Math.min(queryTokens.size, itemTokens.size);
    if (overlap >= SIMILAR_OVERLAP_THRESHOLD) {
      scored.push({ item, overlap });
    }
  }

  scored.sort((a, b) => b.overlap - a.overlap);
  return {
    existing: null,
    similarItems: scored.slice(0, SIMILAR_CANDIDATES_LIMIT).map((entry) => entry.item),
  };
}
