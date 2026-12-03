import { sha256Hex } from "core/sha256";
import type { MemoryItem } from "../types";

type ExplicitIdentity = Pick<MemoryItem, "subjectType" | "subjectId" | "kind">;

/** Native explicit topics are scoped by owner, subject, and kind. */
export function explicitIdentityDigest(ownerId: string, item: ExplicitIdentity, key: string): string {
  return sha256Hex(JSON.stringify([ownerId, item.subjectType, item.subjectId, item.kind, key]));
}
