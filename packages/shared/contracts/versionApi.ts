/**
 * Shared Valibot API procedure contracts for Version History (`/api/version/*`).
 *
 * Lives in `shared/contracts/` (public role) so Web, Desktop, CLI, and Server
 * share exact route paths, auth modes, and runtime Valibot schemas.
 */
import * as v from "valibot";
import { defineApiContract } from "desktop-runtime/apiContract";

export const VERSION_API_PATHS = Object.freeze({
  save: "/api/version/save",
  list: "/api/version/list",
  get: "/api/version/get",
  restore: "/api/version/restore",
  remove: "/api/version/delete",
  pin: "/api/version/pin",
  label: "/api/version/label",
} as const);

export const VersionEntityTypeSchema = v.picklist(["app", "doc", "agent"]);
export const AppRestoreModeSchema = v.picklist(["source_only", "full"]);

const NonEmptyString = v.pipe(v.string(), v.minLength(1));

export const VersionSaveInputSchema = v.object({
  type: VersionEntityTypeSchema,
  entityId: NonEmptyString,
  snapshot: v.unknown(),
  label: v.optional(v.string()),
  pinned: v.optional(v.boolean()),
  versionId: v.optional(v.string()),
  createdAt: v.optional(v.number()),
});

export const VersionListInputSchema = v.object({
  type: VersionEntityTypeSchema,
  entityId: NonEmptyString,
});

export const VersionGetInputSchema = v.object({
  type: VersionEntityTypeSchema,
  entityId: NonEmptyString,
  versionId: NonEmptyString,
});

export const VersionRestoreInputSchema = v.object({
  type: VersionEntityTypeSchema,
  entityId: NonEmptyString,
  versionId: NonEmptyString,
  restoreMode: v.optional(AppRestoreModeSchema),
});

export const VersionDeleteInputSchema = v.object({
  type: VersionEntityTypeSchema,
  entityId: NonEmptyString,
  versionId: NonEmptyString,
});

export const VersionPinInputSchema = v.object({
  type: VersionEntityTypeSchema,
  entityId: NonEmptyString,
  versionId: NonEmptyString,
  pinned: v.boolean(),
});

export const VersionLabelInputSchema = v.object({
  type: VersionEntityTypeSchema,
  entityId: NonEmptyString,
  versionId: NonEmptyString,
  label: v.string(),
});

export const versionSaveContract = defineApiContract({
  method: "POST",
  path: VERSION_API_PATHS.save,
  auth: "required",
  input: VersionSaveInputSchema,
  output: v.object({ success: v.literal(true), versionId: v.string() }),
});

export const versionListContract = defineApiContract({
  method: "GET",
  path: VERSION_API_PATHS.list,
  auth: "required",
  input: VersionListInputSchema,
  output: v.object({ success: v.literal(true), versions: v.array(v.unknown()) }),
});

export const versionGetContract = defineApiContract({
  method: "GET",
  path: VERSION_API_PATHS.get,
  auth: "required",
  input: VersionGetInputSchema,
  output: v.object({ success: v.literal(true), version: v.unknown() }),
});

export const versionRestoreContract = defineApiContract({
  method: "POST",
  path: VERSION_API_PATHS.restore,
  auth: "required",
  input: VersionRestoreInputSchema,
  output: v.record(v.string(), v.unknown()),
});

export const versionDeleteContract = defineApiContract({
  method: "DELETE",
  path: VERSION_API_PATHS.remove,
  auth: "required",
  input: VersionDeleteInputSchema,
  output: v.object({ success: v.literal(true) }),
});

export const versionPinContract = defineApiContract({
  method: "POST",
  path: VERSION_API_PATHS.pin,
  auth: "required",
  input: VersionPinInputSchema,
  output: v.object({ success: v.literal(true) }),
});

export const versionLabelContract = defineApiContract({
  method: "PATCH",
  path: VERSION_API_PATHS.label,
  auth: "required",
  input: VersionLabelInputSchema,
  output: v.object({ success: v.literal(true) }),
});

export const VERSION_API_CONTRACTS = Object.freeze([
  versionSaveContract,
  versionListContract,
  versionGetContract,
  versionRestoreContract,
  versionDeleteContract,
  versionPinContract,
  versionLabelContract,
] as const);

export type VersionEntityTypeContract = v.InferOutput<typeof VersionEntityTypeSchema>;
export type VersionSaveInput = v.InferOutput<typeof VersionSaveInputSchema>;
export type VersionRestoreInput = v.InferOutput<typeof VersionRestoreInputSchema>;
