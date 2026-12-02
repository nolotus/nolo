import * as v from "valibot";
import {
  ManifestAliasSchema,
  type AppResourceManifest,
  type ManifestValidationIssue,
} from "./appResourceManifest";
import { ResourceRefSchema, type ResourceKind, type ResourceRef } from "./resourceRef";

export const APP_BINDING_STATUSES = [
  "bound",
  "unbound",
  "unavailable",
  "unsupported",
  "orphaned",
] as const;

export type AppBindingStatus = (typeof APP_BINDING_STATUSES)[number];

export const APP_MANIFEST_REVISION_STATUSES = [
  "valid",
  "missing",
  "invalid",
  "unsupported",
] as const;

export type AppManifestRevisionStatus = (typeof APP_MANIFEST_REVISION_STATUSES)[number];

export interface RevisionManifestSnapshot {
  commit?: string;
  status: AppManifestRevisionStatus;
  manifest?: AppResourceManifest;
  issues?: ManifestValidationIssue[];
}

export interface AppManifestInspectionResult {
  appId: string;
  sourceKind: "managed-git" | "legacy";
  head: RevisionManifestSnapshot;
  active?: RevisionManifestSnapshot;
  headDiffersFromActive: boolean;
}

export interface AppBindingReceipt {
  alias: string;
  kind: ResourceKind;
  required: boolean;
  description?: string;
  targetRef: ResourceRef | null;
  targetTitle?: string;
  requestedOperations: string[];
  grantedOperations: string[];
  effectiveOperations: string[];
  status: AppBindingStatus;
  needsAuthorization: boolean;
  supportedInV1: boolean;
  allowAppUsersRead?: boolean;
  reason?: string;
  updatedAt?: string;
}

export interface AppBindingsListResult {
  appId: string;
  sourceKind: "managed-git" | "legacy";
  /** Which revision's manifest was used to compute requested/effective operations. */
  revisionScope: "active" | "head";
  resolvedCommit?: string;
  headDiffersFromActive: boolean;
  manifestStatus: AppManifestRevisionStatus;
  manifestIssues?: ManifestValidationIssue[];
  bindings: AppBindingReceipt[];
}

export const BindAppResourceBodySchema = v.strictObject({
  targetRef: ResourceRefSchema,
  grantedOperations: v.optional(
    v.pipe(
      v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(64))),
      v.minLength(1),
      v.maxLength(16),
      v.check((ops) => new Set(ops).size === ops.length, "grantedOperations must not contain duplicates"),
    ),
  ),
  /** Optional revision scope: defaults to "active" if deployed, else "head". */
  revisionScope: v.optional(v.picklist(["active", "head"])),
  /** Optional Publisher opt-in for read-only sharing of Publisher-owned fixed resources with App users. */
  allowAppUsersRead: v.optional(v.boolean()),
});

export type BindAppResourceBody = v.InferOutput<typeof BindAppResourceBodySchema>;

export const AppBindingAliasParamSchema = ManifestAliasSchema;

export interface AppResourceBindingErrorBody {
  ok: false;
  code: string;
  message: string;
  repairHint?: string;
  issues?: ManifestValidationIssue[];
}
