import { sha256Hex } from "core/sha256";
import { normalizeTopicKey } from "../topicKey";
import type { MemoryItem } from "../types";
import type { MemoryRelationVNext } from "./types";
/** Native explicit topics are scoped by owner, subject, and kind. */
export function explicitIdentityDigest(
  ownerId: string,
  item: Pick<MemoryItem, "subjectType" | "subjectId" | "kind">,
  key: string
): string {
  return sha256Hex(JSON.stringify([ownerId, item.subjectType, item.subjectId, item.kind, key]));
}
import { applyMemoryInterpreterMutation } from "./applyMutation";
import {
  getMemoryEntityVNext,
  getMemoryStateVNext,
  getMemoryEvidenceVNextStrict,
  listMemoryStatesForEntityVNext,
} from "./store";

export { normalizeTopicKey };

export const EXPLICIT_ENTITY_NAME_MAX_CHARS = 80;

/**
 * Derive a concise, index-friendly entity name when no explicit topicKey is given,
 * preventing full 200-600 char memory bodies from being duplicated into entity.name / subject.
 */
export const buildConciseExplicitEntityName = (content: string): string => {
  const firstLine = content.trim().split(/\r?\n/, 1)[0]?.trim() ?? "";
  const chars = Array.from(firstLine);
  if (chars.length <= EXPLICIT_ENTITY_NAME_MAX_CHARS) return firstLine;
  return `${chars.slice(0, EXPLICIT_ENTITY_NAME_MAX_CHARS - 3).join("").trimEnd()}...`;
};

const normalizeOptionalTrimmed = (raw?: unknown): string | undefined => {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const resolveExplicitEvidenceSourceRef = (
  item: MemoryItem,
  fallbackRef: string,
): string => {
  if (item.sourceDialogId) return `dialog:${item.sourceDialogId}`;
  if (item.externalImport) {
    const src = item.externalImport.exchangeSource ?? "unknown";
    const extId = item.externalImport.externalId ?? fallbackRef;
    return `external-import:${src}:${extId}`;
  }
  return fallbackRef;
};

const computeExplicitEvidenceHash = (item: MemoryItem): string => {
  const payload = item.externalImport
    ? [
        item.confidence,
        item.sourceDialogId ?? null,
        item.provenance ?? null,
        item.externalImport.externalId ?? null,
        item.externalImport.exchangeSource ?? null,
        item.externalImport.importedAt,
      ]
    : [
        item.confidence,
        item.sourceDialogId ?? null,
        item.provenance ?? null,
      ];
  return sha256Hex(JSON.stringify(payload)).slice(0, 24);
};

/** Explicit saves are native vNext writes, not a legacy migration or dual write. */
export async function rememberExplicitVNext(
  db: any,
  item: MemoryItem,
): Promise<MemoryItem> {
  const ownerId = `${item.ownerType}:${encodeURIComponent(item.ownerId)}`;
  const { scope: _rawScope, expiresAt: _rawExpiresAt, ...itemBase } = item;
  const topicKey = normalizeTopicKey(item.topicKey);

  if (!topicKey) {
    const digest = explicitIdentityDigest(ownerId, item, item.content);
    const entityId = `explicit-${digest}`;
    const stateId = `explicit-${digest}`;
    let saved!: MemoryItem;
    await applyMemoryInterpreterMutation(db, ownerId, async () => {
      const existing = await getMemoryStateVNext(db, ownerId, stateId);
      if (existing?.retiredAt)
        throw new Error("Explicit memory conflicts with a retired state");
      const entity = await getMemoryEntityVNext(db, ownerId, entityId);
      const createdAt = existing?.createdAt ?? item.createdAt;
      const oldValue =
        existing?.value && typeof existing.value === "object"
          ? (existing.value as Record<string, unknown>)
          : {};
      // State retains the existing max aggregation; evidence describes only this write.
      const confidence = Math.max(
        Number(oldValue.confidence) || 0,
        item.confidence ?? 0,
      );
      const resident = oldValue.resident === true || item.resident === true;
      const externalImport =
        item.externalImport ??
        existing?.externalImport ??
        (oldValue.externalImport as MemoryItem["externalImport"] | undefined);
      const resolvedScope =
        normalizeOptionalTrimmed(item.scope)?.toLowerCase() ??
        normalizeOptionalTrimmed(existing?.scope)?.toLowerCase() ??
        normalizeOptionalTrimmed(oldValue.scope)?.toLowerCase();
      const resolvedExpiresAt =
        normalizeOptionalTrimmed(item.expiresAt) ??
        normalizeOptionalTrimmed(existing?.expiresAt) ??
        normalizeOptionalTrimmed(oldValue.expiresAt);
      const evidenceId = `explicit-${digest}-${computeExplicitEvidenceHash(item)}`;
      const evidence = await getMemoryEvidenceVNextStrict(
        db,
        ownerId,
        evidenceId,
      );
      saved = {
        ...itemBase,
        id: `vnext-state-${stateId}`,
        createdAt,
        confidence,
        ...(resident ? { resident: true } : {}),
        ...(resolvedScope ? { scope: resolvedScope } : {}),
        ...(resolvedExpiresAt ? { expiresAt: resolvedExpiresAt } : {}),
      };
      return {
        action: existing ? "update" : "create",
        reason: "Explicit memory save",
        entities: entity
          ? []
          : [
              {
                id: entityId,
                ownerId,
                type: "concept",
                name: buildConciseExplicitEntityName(item.content),
                createdAt,
                updatedAt: createdAt,
              },
            ],
        evidence: evidence
          ? []
          : [
              {
                id: evidenceId,
                ownerId,
                text: item.content,
                confidence: item.confidence,
                ...(item.provenance ? { provenance: item.provenance } : {}),
                sourceRef: resolveExplicitEvidenceSourceRef(item, `explicit:${digest}`),
                ...(item.externalImport ? { externalImport: item.externalImport } : {}),
                createdAt,
              },
            ],
        states: [
          {
            id: stateId,
            ownerId,
            entityId,
            facet: "explicit-memory",
            text: item.content,
            value: {
              ...oldValue,
              kind: item.kind,
              subjectType: item.subjectType,
              subjectId: item.subjectId,
              confidence,
              resident,
              visibility: item.visibility,
              tags: item.tags,
              importance: item.importance,
              patternKey: item.patternKey,
              recurrenceEvidence: item.recurrenceEvidence,
              provenance: item.provenance,
              sourceKind: item.sourceKind,
              sourceDialogId: item.sourceDialogId,
              ...(resolvedScope ? { scope: resolvedScope } : {}),
              ...(resolvedExpiresAt ? { expiresAt: resolvedExpiresAt } : {}),
              ...(externalImport ? { externalImport } : {}),
            },
            ...(resolvedScope ? { scope: resolvedScope } : {}),
            ...(resolvedExpiresAt ? { expiresAt: resolvedExpiresAt } : {}),
            ...(externalImport ? { externalImport } : {}),
            evidenceIds: [
              ...new Set([...(existing?.evidenceIds ?? []), evidenceId]),
            ],
            createdAt,
            updatedAt: item.createdAt,
          },
        ],
      };
    });
    return saved;
  }

  const topicDigest = explicitIdentityDigest(ownerId, item, topicKey);
  const entityId = `explicit-topic-${topicDigest}`;
  const contentDigest = explicitIdentityDigest(ownerId, item, item.content);

  let saved!: MemoryItem;
  await applyMemoryInterpreterMutation(db, ownerId, async () => {
    const entity = await getMemoryEntityVNext(db, ownerId, entityId);
    const entityStates = (
      await listMemoryStatesForEntityVNext(db, ownerId, entityId)
    ).filter((state) => state.facet === "explicit-memory");
    const activeStates = entityStates.filter((state) => !state.retiredAt);
    const matchingCurrent = activeStates.find(
      (state) => state.text === item.content,
    );

    if (matchingCurrent) {
      const stateId = matchingCurrent.id;
      const createdAt = matchingCurrent.createdAt;
      const oldValue =
        matchingCurrent.value && typeof matchingCurrent.value === "object"
          ? (matchingCurrent.value as Record<string, unknown>)
          : {};
      const confidence = Math.max(
        Number(oldValue.confidence) || 0,
        item.confidence ?? 0,
      );
      const resident = oldValue.resident === true || item.resident === true;
      const existingSupersedes = Array.isArray(oldValue.supersedesStateIds)
        ? oldValue.supersedesStateIds.map(String)
        : undefined;
      const externalImport =
        item.externalImport ??
        matchingCurrent.externalImport ??
        (oldValue.externalImport as MemoryItem["externalImport"] | undefined);
      const resolvedScope =
        normalizeOptionalTrimmed(item.scope)?.toLowerCase() ??
        normalizeOptionalTrimmed(matchingCurrent.scope)?.toLowerCase() ??
        normalizeOptionalTrimmed(oldValue.scope)?.toLowerCase();
      const resolvedExpiresAt =
        normalizeOptionalTrimmed(item.expiresAt) ??
        normalizeOptionalTrimmed(matchingCurrent.expiresAt) ??
        normalizeOptionalTrimmed(oldValue.expiresAt);
      const evidenceId = `${stateId}-${computeExplicitEvidenceHash(item)}`;
      const evidence = await getMemoryEvidenceVNextStrict(
        db,
        ownerId,
        evidenceId,
      );
      saved = {
        ...itemBase,
        topicKey,
        ...(existingSupersedes?.length
          ? { supersedesStateIds: existingSupersedes }
          : {}),
        id: `vnext-state-${stateId}`,
        createdAt,
        confidence,
        ...(resident ? { resident: true } : {}),
        ...(resolvedScope ? { scope: resolvedScope } : {}),
        ...(resolvedExpiresAt ? { expiresAt: resolvedExpiresAt } : {}),
      };
      return {
        action: "update",
        reason: "Explicit memory save (topicKey idempotent update)",
        entities: entity
          ? []
          : [
              {
                id: entityId,
                ownerId,
                type: "concept",
                subtype: "explicit-topic",
                name: topicKey,
                createdAt,
                updatedAt: createdAt,
              },
            ],
        evidence: evidence
          ? []
          : [
              {
                id: evidenceId,
                ownerId,
                text: item.content,
                confidence: item.confidence,
                ...(item.provenance ? { provenance: item.provenance } : {}),
                sourceRef: resolveExplicitEvidenceSourceRef(item, `explicit:${topicDigest}`),
                ...(item.externalImport ? { externalImport: item.externalImport } : {}),
                createdAt: item.createdAt,
              },
            ],
        states: [
          {
            id: stateId,
            ownerId,
            entityId,
            facet: "explicit-memory",
            text: item.content,
            value: {
              ...oldValue,
              kind: item.kind,
              subjectType: item.subjectType,
              subjectId: item.subjectId,
              confidence,
              resident,
              visibility: item.visibility,
              tags: item.tags,
              importance: item.importance,
              patternKey: item.patternKey,
              recurrenceEvidence: item.recurrenceEvidence,
              provenance: item.provenance,
              sourceKind: item.sourceKind,
              sourceDialogId: item.sourceDialogId,
              topicKey,
              ...(resolvedScope ? { scope: resolvedScope } : {}),
              ...(resolvedExpiresAt ? { expiresAt: resolvedExpiresAt } : {}),
              ...(externalImport ? { externalImport } : {}),
              ...(existingSupersedes?.length
                ? { supersedesStateIds: existingSupersedes }
                : {}),
            },
            ...(resolvedScope ? { scope: resolvedScope } : {}),
            ...(resolvedExpiresAt ? { expiresAt: resolvedExpiresAt } : {}),
            ...(externalImport ? { externalImport } : {}),
            evidenceIds: [
              ...new Set([...matchingCurrent.evidenceIds, evidenceId]),
            ],
            createdAt,
            updatedAt: item.createdAt,
          },
        ],
      };
    }

    const supersededIds = activeStates.map((state) => state.id);
    const isSupersede = supersededIds.length > 0;
    const version = entityStates.length + 1;
    const stateId = `explicit-topic-${topicDigest.slice(0, 24)}-v${version}-${contentDigest.slice(0, 16)}`;
    const createdAt = item.createdAt;
    const confidence = item.confidence ?? 0;
    const resident = item.resident === true;
    const externalImport = item.externalImport;
    const newScope = normalizeOptionalTrimmed(item.scope)?.toLowerCase();
    const newExpiresAt = normalizeOptionalTrimmed(item.expiresAt);
    const evidenceId = `${stateId}-${computeExplicitEvidenceHash(item)}`;
    const evidence = await getMemoryEvidenceVNextStrict(
      db,
      ownerId,
      evidenceId,
    );
    const relations: MemoryRelationVNext[] = supersededIds.map(
      (oldId, idx) => ({
        id: `rel-supersedes-${stateId}-${idx}`,
        ownerId,
        from: stateId,
        type: "supersedes",
        to: oldId,
        createdAt,
      }),
    );
    saved = {
      ...itemBase,
      topicKey,
      ...(isSupersede ? { supersedesStateIds: supersededIds } : {}),
      id: `vnext-state-${stateId}`,
      createdAt,
      confidence,
      ...(resident ? { resident: true } : {}),
      ...(newScope ? { scope: newScope } : {}),
      ...(newExpiresAt ? { expiresAt: newExpiresAt } : {}),
    };
    return {
      action: isSupersede ? "supersede" : "create",
      reason: isSupersede
        ? "Explicit memory topicKey supersede"
        : "Explicit memory save (topicKey)",
      entities: entity
        ? []
        : [
            {
              id: entityId,
              ownerId,
              type: "concept",
              subtype: "explicit-topic",
              name: topicKey,
              createdAt,
              updatedAt: createdAt,
            },
          ],
      evidence: evidence
        ? []
        : [
            {
              id: evidenceId,
              ownerId,
              text: item.content,
              confidence: item.confidence,
              ...(item.provenance ? { provenance: item.provenance } : {}),
              sourceRef: resolveExplicitEvidenceSourceRef(item, `explicit:${topicDigest}`),
              ...(externalImport ? { externalImport } : {}),
              createdAt,
            },
          ],
      states: [
        {
          id: stateId,
          ownerId,
          entityId,
          facet: "explicit-memory",
          text: item.content,
          value: {
            kind: item.kind,
            subjectType: item.subjectType,
            subjectId: item.subjectId,
            confidence,
            resident,
            visibility: item.visibility,
            tags: item.tags,
            importance: item.importance,
            patternKey: item.patternKey,
            recurrenceEvidence: item.recurrenceEvidence,
            provenance: item.provenance,
            sourceKind: item.sourceKind,
            sourceDialogId: item.sourceDialogId,
            topicKey,
            ...(newScope ? { scope: newScope } : {}),
            ...(newExpiresAt ? { expiresAt: newExpiresAt } : {}),
            ...(externalImport ? { externalImport } : {}),
            ...(isSupersede ? { supersedesStateIds: supersededIds } : {}),
          },
          ...(newScope ? { scope: newScope } : {}),
          ...(newExpiresAt ? { expiresAt: newExpiresAt } : {}),
          ...(externalImport ? { externalImport } : {}),
          evidenceIds: [evidenceId],
          createdAt,
          updatedAt: item.createdAt,
        },
      ],
      ...(isSupersede ? { supersededStateIds: supersededIds, relations } : {}),
    };
  });
  return saved;
}
