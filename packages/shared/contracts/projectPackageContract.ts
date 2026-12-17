/**
 * Shared Valibot schemas and types for Portable Project Export & Import (Phase 5B).
 *
 * IMPORTANT ARCHITECTURAL DISTINCTION:
 * - Project Export/Import (`portabilityMode: "logical_project_export"`) is logical portability:
 *   it packages an App and its referenced Tables, Pages, Attachments, Agents, and Automations
 *   in open formats (ZIP + JSON/NDJSON/Markdown/GeoJSON) with ZERO secrets, allocates fresh
 *   resource IDs on import, rebuilds ResourceRefs/bindings, and forces Automations to `paused: true`.
 * - User Authority Move (`user_authority_move`) is an ops/infrastructure migration of an entire
 *   user's SQLite/LevelDB authority store, sessions, and credentials. Project Import NEVER accepts
 *   or performs a User Authority Move.
 */
import * as v from "valibot";

export const PROJECT_PACKAGE_KIND = "nolo.project.package" as const;
export const PROJECT_PACKAGE_FORMAT_VERSION = "1.0.0" as const;
export const LOGICAL_PROJECT_PORTABILITY_MODE = "logical_project_export" as const;

export const PROJECT_PACKAGE_DEFAULT_BUDGETS = Object.freeze({
  maxResourceCount: 200,
  maxSingleFileBytes: 10 * 1024 * 1024, // 10 MiB
  maxTotalPackageBytes: 50 * 1024 * 1024, // 50 MiB
  maxZipEntries: 1_000,
  maxCompressionRatio: 50,
  maxTableRowsPerTable: 50_000,
} as const);

export interface ProjectPortabilityBudgets {
  maxResourceCount: number;
  maxSingleFileBytes: number;
  maxTotalPackageBytes: number;
  maxZipEntries: number;
  maxCompressionRatio: number;
  maxTableRowsPerTable: number;
}

export const SafeIdString = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1),
  v.maxLength(256),
  v.regex(/^[^\x00-\x1f\x7f]+$/, "ID must not contain control characters"),
);

const FORBIDDEN_ALIAS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export const SafeAliasStringSchema = v.pipe(
  v.string(),
  v.minLength(1),
  v.maxLength(64),
  v.regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, "Alias must be alphanumeric with . _ - only"),
  v.check(
    (alias) => !FORBIDDEN_ALIAS_KEYS.has(alias.toLowerCase()),
    "Alias cannot be a reserved property name",
  ),
);

export const SafeFilenameSchema = v.pipe(
  v.string(),
  v.minLength(1),
  v.maxLength(200),
  v.regex(/^[A-Za-z0-9][A-Za-z0-9._ -]{0,199}$/, "Filename must be a safe single path segment"),
  v.check((name) => name !== "." && name !== ".." && !name.includes(".."), "Filename must not traverse paths"),
);

const NonEmptyName = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(256));
const IsoTimestampSchema = v.pipe(
  v.string(),
  v.regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/, "Expected ISO-8601 timestamp"),
);

export const ProjectResourceKindSchema = v.picklist([
  "app",
  "table",
  "page",
  "attachment",
  "agent",
  "automation",
]);
export type ProjectResourceKind = v.InferOutput<typeof ProjectResourceKindSchema>;

/**
 * Logical reference to a Nolo resource.
 * SECURITY NOTE: Holding a ResourceRef NEVER implies export or read permission.
 */
export const ResourceRefSchema = v.object({
  kind: ProjectResourceKindSchema,
  resourceId: SafeIdString,
  alias: SafeAliasStringSchema,
  spaceId: v.optional(SafeIdString),
});
export type ResourceRef = v.InferOutput<typeof ResourceRefSchema>;

export const CredentialAliasRequirementSchema = v.object({
  alias: SafeAliasStringSchema,
  provider: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(128)),
  purpose: v.optional(v.pipe(v.string(), v.maxLength(512))),
  required: v.boolean(),
});
export type CredentialAliasRequirement = v.InferOutput<typeof CredentialAliasRequirementSchema>;

export const ProjectResourceBindingSchema = v.object({
  fromKind: ProjectResourceKindSchema,
  fromAlias: SafeAliasStringSchema,
  bindingKey: SafeAliasStringSchema,
  targetKind: ProjectResourceKindSchema,
  targetAlias: SafeAliasStringSchema,
  accessMode: v.optional(v.picklist(["read", "read_write"])),
});
export type ProjectResourceBinding = v.InferOutput<typeof ProjectResourceBindingSchema>;

export const ManifestResourceEntrySchema = v.object({
  kind: ProjectResourceKindSchema,
  alias: SafeAliasStringSchema,
  originalId: SafeIdString,
  entryPath: v.pipe(
    v.string(),
    v.minLength(1),
    v.maxLength(512),
    v.check((entryPath) => {
      if (/[\u0000-\u001f\u007f]/.test(entryPath) || entryPath.includes("\\")) return false;
      if (entryPath.startsWith("/") || /^[A-Za-z]:/.test(entryPath)) return false;
      return entryPath.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
    }, "entryPath must be a safe relative path without traversal"),
  ),
  filename: v.optional(SafeFilenameSchema),
  mimeType: v.optional(v.pipe(v.string(), v.maxLength(128))),
  byteLength: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(0))),
  sha256: v.optional(v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/))),
});
export type ManifestResourceEntry = v.InferOutput<typeof ManifestResourceEntrySchema>;

/** Root manifest stored at `nolo.project.json` inside the portable ZIP. */
export const ProjectManifestSchema = v.object({
  kind: v.literal(PROJECT_PACKAGE_KIND),
  packageVersion: v.literal(PROJECT_PACKAGE_FORMAT_VERSION),
  portabilityMode: v.literal(LOGICAL_PROJECT_PORTABILITY_MODE),
  exportedAt: IsoTimestampSchema,
  projectName: NonEmptyName,
  description: v.optional(v.pipe(v.string(), v.maxLength(4000))),
  sourceSpaceId: v.optional(SafeIdString),
  resources: v.array(ManifestResourceEntrySchema),
  bindings: v.array(ProjectResourceBindingSchema),
  requiredCredentialAliases: v.array(CredentialAliasRequirementSchema),
});
export type ProjectManifest = v.InferOutput<typeof ProjectManifestSchema>;

/** Stored at `app/nolo.app.json`. */
export const ExportedAppManifestSchema = v.object({
  alias: SafeAliasStringSchema,
  name: NonEmptyName,
  framework: v.picklist(["worker", "react-spa", "nolo-react"]),
  renderMode: v.optional(v.picklist(["ssr", "csr", "worker"])),
  entry: v.optional(v.pipe(v.string(), v.maxLength(256))),
  bindings: v.array(v.object({
    key: SafeAliasStringSchema,
    kind: ProjectResourceKindSchema,
    alias: SafeAliasStringSchema,
  })),
  credentialAliases: v.array(SafeAliasStringSchema),
  autoStart: v.literal(false),
});
export type ExportedAppManifest = v.InferOutput<typeof ExportedAppManifestSchema>;

/** Stored at `tables/<alias>/schema.json`. */
export const ExportedTableColumnSchema = v.object({
  id: SafeIdString,
  name: NonEmptyName,
  type: v.picklist(["text", "number", "boolean", "date", "json", "select", "geojson"]),
  required: v.optional(v.boolean()),
  options: v.optional(v.array(v.string())),
});

export const ExportedTableSchemaSchema = v.object({
  alias: SafeAliasStringSchema,
  name: NonEmptyName,
  columns: v.array(ExportedTableColumnSchema),
  primaryKey: v.optional(SafeIdString),
});
export type ExportedTableSchema = v.InferOutput<typeof ExportedTableSchemaSchema>;

/** Each line in `tables/<alias>/rows.ndjson`. */
export const ExportedTableRowSchema = v.object({
  rowId: SafeIdString,
  data: v.record(v.string(), v.unknown()),
  createdAt: v.optional(IsoTimestampSchema),
  updatedAt: v.optional(IsoTimestampSchema),
});
export type ExportedTableRow = v.InferOutput<typeof ExportedTableRowSchema>;

/** Stored at `pages/<alias>/slate.json` for lossless Slate preservation. */
export const ExportedPageSlateSchema = v.object({
  alias: SafeAliasStringSchema,
  title: NonEmptyName,
  slateNodes: v.array(v.unknown()),
  metadata: v.optional(v.record(v.string(), v.unknown())),
});
export type ExportedPageSlate = v.InferOutput<typeof ExportedPageSlateSchema>;

/** Stored at `agents/<alias>.json` — exportable config only, NEVER secrets/API keys/tokens. */
export const ExportedAgentConfigSchema = v.object({
  alias: SafeAliasStringSchema,
  name: NonEmptyName,
  model: v.optional(v.pipe(v.string(), v.maxLength(128))),
  systemPrompt: v.optional(v.pipe(v.string(), v.maxLength(200_000))),
  temperature: v.optional(v.pipe(v.number(), v.finite(), v.minValue(0), v.maxValue(2))),
  toolAliases: v.optional(v.array(SafeAliasStringSchema)),
  resourceBindings: v.optional(v.array(v.object({
    key: SafeAliasStringSchema,
    kind: ProjectResourceKindSchema,
    alias: SafeAliasStringSchema,
  }))),
  credentialAliases: v.array(SafeAliasStringSchema),
  autoStart: v.literal(false),
});
export type ExportedAgentConfig = v.InferOutput<typeof ExportedAgentConfigSchema>;

/** Stored at `automations/<alias>.json` — ALWAYS imported as `paused: true`. */
export const ExportedAutomationConfigSchema = v.object({
  alias: SafeAliasStringSchema,
  name: NonEmptyName,
  trigger: v.object({
    kind: v.picklist(["schedule", "webhook", "event", "manual"]),
    expression: v.optional(v.pipe(v.string(), v.maxLength(256))),
    eventName: v.optional(v.pipe(v.string(), v.maxLength(256))),
  }),
  targetAgentAlias: v.optional(SafeAliasStringSchema),
  targetAppAlias: v.optional(SafeAliasStringSchema),
  prompt: v.optional(v.pipe(v.string(), v.maxLength(50_000))),
  paused: v.boolean(),
  credentialAliases: v.array(SafeAliasStringSchema),
});
export type ExportedAutomationConfig = v.InferOutput<typeof ExportedAutomationConfigSchema>;

export const ImportRepairableIssueSchema = v.object({
  code: v.picklist([
    "CREDENTIAL_ALIAS_UNBOUND",
    "AUTOMATION_FORCED_PAUSED",
    "UNRESOLVED_BINDING_SKIPPED",
    "EXTERNAL_PERMISSION_NOT_AUTO_GRANTED",
  ]),
  severity: v.picklist(["info", "warning"]),
  resourceKind: v.optional(ProjectResourceKindSchema),
  resourceAlias: v.optional(SafeAliasStringSchema),
  message: v.string(),
  actionRequired: v.string(),
});
export type ImportRepairableIssue = v.InferOutput<typeof ImportRepairableIssueSchema>;
