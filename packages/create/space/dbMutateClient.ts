// packages/create/space/dbMutateClient.ts
//
// Unified C1+ fine-grained write client for `POST /api/v1/db/mutate`.
// Reuses `callSpaceApi` (auth, Google session scoping, embedded runtime filter,
// timeout & strict JSON validation) so lightweight Space / user-pref mutations
// share one atomic batch endpoint instead of proliferating per-subresource REST calls.

import { normalizeSpaceId } from "create/space/spaceKeys";
import { invalidateMembershipFetchCache } from "./spaceDirectoryScan";
import {
  callSpaceApi,
  SpaceApiError,
  type SpaceApiCallOptions,
} from "./spaceApiClient";

export const MAX_DB_MUTATE_OPS = 100;

const VALID_PREF_NAME_RE = /^[A-Za-z0-9_]{1,64}$/;
const INVALID_SEGMENT_CHAR_RE = /[:/\s\0\uffff]/;
const MAX_SEGMENT_LEN = 256;

export type DbMutateOp =
  | { op: "put"; key: string; value: Record<string, unknown>; clientUpdatedAt?: number }
  | { op: "patch"; key: string; value: Record<string, unknown>; clientUpdatedAt?: number }
  | { op: "tombstone"; key: string; clientUpdatedAt?: number };

export interface DbMutateAppliedItem {
  key: string;
  op: "put" | "patch" | "tombstone";
  updatedAt: number;
  restored?: boolean;
}

export interface DbMutateResponse {
  ok: true;
  applied: DbMutateAppliedItem[];
  writtenKeys: number;
}

function isValidClientSegment(value: string): boolean {
  return value.length > 0 && value.length <= MAX_SEGMENT_LEN && !INVALID_SEGMENT_CHAR_RE.test(value);
}

function requireSpaceSegment(rawSpaceId: string): string {
  const normalized = normalizeSpaceId(typeof rawSpaceId === "string" ? rawSpaceId.trim() : "");
  if (!isValidClientSegment(normalized)) {
    throw new SpaceApiError(400, "invalid_spaceId", "spaceId is invalid.");
  }
  return normalized;
}

function requireKeySegment(raw: string, fieldName: string): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!isValidClientSegment(trimmed)) {
    throw new SpaceApiError(400, `invalid_${fieldName}`, `${fieldName} is invalid.`);
  }
  return trimmed;
}

function requireContentKeySegment(raw: string): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed || trimmed.length > MAX_SEGMENT_LEN || /[\s\0\uffff]/.test(trimmed)) {
    throw new SpaceApiError(400, "invalid_contentKey", "contentKey is invalid.");
  }
  return trimmed;
}

function requirePrefName(raw: string): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!VALID_PREF_NAME_RE.test(trimmed)) {
    throw new SpaceApiError(
      400,
      "invalid_prefName",
      "prefName must match /^[A-Za-z0-9_]{1,64}$/ (no hyphens).",
    );
  }
  return trimmed;
}

export const spMetaKey = (spaceId: string): string =>
  `sp:${requireSpaceSegment(spaceId)}:meta`;

export const spCatKey = (spaceId: string, categoryId: string): string =>
  `sp:${requireSpaceSegment(spaceId)}:cat:${requireKeySegment(categoryId, "categoryId")}`;

export const spItemKey = (spaceId: string, contentKey: string): string =>
  `sp:${requireSpaceSegment(spaceId)}:item:${requireContentKeySegment(contentKey)}`;

export const spMemKey = (spaceId: string, userId: string): string =>
  `sp:${requireSpaceSegment(spaceId)}:mem:${requireKeySegment(userId, "userId")}`;

export const userPrefKey = (userId: string, prefName: string): string =>
  `user-pref-${requireKeySegment(userId, "userId")}-${requirePrefName(prefName)}`;

export async function mutateDbOps(
  state: any,
  ops: DbMutateOp[],
  options?: SpaceApiCallOptions,
): Promise<DbMutateResponse> {
  if (!Array.isArray(ops) || ops.length === 0) {
    throw new SpaceApiError(400, "invalid_ops", "ops must be a non-empty array.");
  }
  if (ops.length > MAX_DB_MUTATE_OPS) {
    throw new SpaceApiError(
      400,
      "too_many_ops",
      `At most ${MAX_DB_MUTATE_OPS} operations are allowed per mutate batch.`,
    );
  }
  const result = await callSpaceApi<DbMutateResponse>(
    state,
    "POST",
    "/api/v1/db/mutate",
    { ops },
    options,
  );
  if (ops.some((o) => /^sp:[^:]+:(meta$|cat:|mem:)/.test(o.key))) {
    invalidateMembershipFetchCache();
  }
  return result;
}
