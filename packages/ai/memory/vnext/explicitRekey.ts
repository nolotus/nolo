import { sha256Hex } from "core/sha256";
import type { MemoryItem } from "../types";
import { applyMemoryInterpreterMutation } from "./applyMutation";
import { explicitIdentityDigest } from "./explicitIdentity";
import { getMemoryEntityVNext, getMemoryStateVNext, listMemoryStatesForEntityVNext } from "./store";

export const EXPLICIT_REKEY_BATCH_SIZE = 100;
export type ExplicitRekeyItem = Pick<MemoryItem,
  "content" | "kind" | "subjectType" | "subjectId" | "topicKey" | "createdAt" | "confidence" | "importance" | "tags"
> & { sourceId: string };
export type ExplicitRekeyStatus = "created" | "no_op" | "conflict";

/** Import a private snapshot, never a fresh explicit save that could supersede a topic. */
export async function applyRekeyedExplicitMemory(
  db: any, accountUserId: string, item: ExplicitRekeyItem,
): Promise<ExplicitRekeyStatus> {
  const ownerId = `user:${encodeURIComponent(accountUserId)}`;
  const { sourceId, content, topicKey, kind, subjectType, createdAt, confidence, importance, tags } = item;
  const subjectId = subjectType === "user" ? accountUserId : item.subjectId;
  const digest = explicitIdentityDigest(ownerId, { kind, subjectType, subjectId }, topicKey ?? content);
  const entityId = topicKey ? `explicit-topic-${digest}` : `explicit-${digest}`;
  const evidenceId = `explicit-rekey-${sha256Hex(JSON.stringify([entityId, sourceId, content]))}`;
  const stateId = topicKey ? evidenceId : entityId;
  let status: ExplicitRekeyStatus = "created";
  await applyMemoryInterpreterMutation(db, ownerId, async () => {
    const existing = await getMemoryStateVNext(db, ownerId, stateId);
    if (existing?.evidenceIds.includes(evidenceId)) {
      status = "no_op"; // Even if this version was subsequently retired.
      return { action: "no_op", reason: "Explicit login snapshot already imported" };
    }
    const entity = await getMemoryEntityVNext(db, ownerId, entityId);
    const active = (await listMemoryStatesForEntityVNext(db, ownerId, entityId, { strict: true }))
      .filter((state) => state.facet === "explicit-memory" && !state.retiredAt);
    if (existing || active.length > 0) {
      status = active.length > 0 && active.every((state) => state.text === content) ? "no_op" : "conflict";
      return { action: "no_op", reason: "Explicit login import left the destination unchanged" };
    }
    return {
      action: "create",
      reason: "Private explicit memory import after login",
      entities: entity ? [] : [{
        id: entityId, ownerId, type: "concept", name: topicKey ?? content,
        ...(topicKey ? { subtype: "explicit-topic" } : {}), createdAt, updatedAt: createdAt,
      }],
      evidence: [{ id: evidenceId, ownerId, text: content, confidence, sourceRef: `login-rekey:${evidenceId}`, createdAt }],
      states: [{
        id: stateId, ownerId, entityId, facet: "explicit-memory", text: content,
        value: { kind, subjectType, subjectId, topicKey, confidence, importance, tags, visibility: "private" },
        evidenceIds: [evidenceId], createdAt, updatedAt: createdAt,
      }],
    };
  });
  return status;
}
