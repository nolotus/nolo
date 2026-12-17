export type ManagedAppErrorCode =
  | "VALIDATION_FAILED" | "INVALID_INPUT" | "INVALID_PATH" | "LIMIT_EXCEEDED"
  | "INSUFFICIENT_SCOPE" | "NOT_FOUND" | "FORBIDDEN" | "COMMIT_CONFLICT" | "CONFLICT" | "SERVICE_UNAVAILABLE" | "IDEMPOTENCY_CONFLICT"
  | "APP_IDENTITY_COLLISION" | "UNSUPPORTED_APP_SOURCE_KIND" | "APP_MIGRATION_ERROR"
  | "APPROVAL_REQUIRED" | "APPROVAL_EXPIRED" | "BUILD_ISOLATION_UNAVAILABLE" | "LOG_CURSOR_EXPIRED"
  | "MANIFEST_INVALID" | "ALIAS_NOT_DECLARED" | "UNSUPPORTED_RESOURCE_KIND"
  | "RESOURCE_KIND_MISMATCH" | "RESOURCE_UNAVAILABLE" | "PERMISSION_DENIED" | "UNTRUSTED_AUTHORITY"
  | "QUOTA_EXCEEDED"
  | "PAYLOAD_TOO_LARGE";

export class ManagedAppError extends Error {
  constructor(readonly code: ManagedAppErrorCode, message: string, readonly details?: Readonly<Record<string, unknown>>) {
    super(message);
    this.name = "ManagedAppError";
  }
}

// Stable diagnostic codes. Messages are guidance, not machine-readable identifiers.
export type LegacyMigrationReason =
  | "SOURCE_MISSING" | "SOURCE_FORMAT_UNSUPPORTED" | "SOURCE_ARTIFACT_SUSPECTED"
  | "SOURCE_SAFETY_CHECK_FAILED" | "SOURCE_LIMIT_EXCEEDED"
  | "WORKSPACE_UNAVAILABLE" | "WORKSPACE_SAFETY_CHECK_FAILED" | "WORKSPACE_HISTORY_LIMIT_EXCEEDED"
  | "ACTIVE_RUNTIME_UNAVAILABLE" | "SOURCE_REVISION_CHANGED" | "MANAGED_APP_ALREADY_EXISTS";

/** Only this allowlisted diagnostic crosses migration transport boundaries. */
export class LegacyMigrationError extends ManagedAppError {
  constructor(code: ManagedAppErrorCode, message: string, readonly reason: LegacyMigrationReason) {
    super(code, message, { reason });
  }
}

/** Built by the trusted server adapter, never deserialized from an API request. */
export interface ManagedAppContext {
  userId: string;
  clientId?: string;
}

export type AppFramework = "worker" | "react-spa" | "nolo-react";
export type AppTemplateId = "empty" | "worker-html" | "nolo-react";

export interface ExternalGitSource {
  remoteUrl: string;
  ref?: string;
  pinnedCommit?: string;
}

/** Non-secret connection settings; never a second source provider. */
export interface ManagedGitRemote {
  url: string;
  branch: string;
  /** Optional permission mode; "read-only" blocks explicit push operations. */
  mode?: "read-only" | "read-write";
}

export interface ManagedAppRecord {
  appId: string;
  ownerId: string;
  name: string;
  repositoryId: string;
  spaceId?: string;
  visibility: "private" | "unlisted" | "public";
  /** Canonical 3-axis App Visibility (docs/product-app-visibility.md). Defaults to "private" when omitted. */
  access?: "device" | "private" | "space" | "link" | "public";
  listedIn?: "none" | "space" | "explore";
  appStatus?: "draft" | "running" | "broken" | "archived";
  /** Independent source-code visibility axis. Defaults and fails closed to "private" when omitted. */
  sourceAccess?: "private" | "public";
  externalGitSource?: ExternalGitSource;
  gitRemote?: ManagedGitRemote;
  framework: AppFramework;
  createdAt: string;
  updatedAt: string;
}

export interface SourceRepositoryIdentity {
  repositoryId: string;
  appId: string;
}

export interface SourceRepositoryRecord extends SourceRepositoryIdentity {
  kind: "managed_git" | "external_git";
  headCommit: string;
}

export interface SourceRevisionInfo {
  commit: string;
  parentCommit: string | null;
  message: string;
  authoredBy: string;
  createdAt: string;
}

export type DeploymentState = "queued" | "building" | "succeeded" | "failed";
export type DeploymentStage = "queued" | "validating" | "building" | "verifying" | "publishing" | "succeeded" | "failed";
export type DeploymentTarget = "production" | "preview";

export interface DeploymentRouteCheck {
  path: string;
  status: number;
  bytes: number;
}

export interface DeploymentPreviewReceipt {
  rootStatus: number;
  clientAssetOk: boolean;
  routes: DeploymentRouteCheck[];
  issues?: DeploymentIssue[];
  checkedAt: string;
}

export interface DeployAppInput {
  appId: string;
  commit?: string;
  framework?: AppFramework;
  target?: DeploymentTarget;
  idempotencyKey?: string;
}

export interface DeployAppResult {
  deploymentId: string;
  appId: string;
  sourceCommit: string;
  framework: AppFramework;
  target?: DeploymentTarget;
  state: DeploymentState;
  stage: DeploymentStage;
  generation: number;
  previewUrl?: string;
}

export interface DeploymentIssue {
  code: string;
  message: string;
  path?: string;
  suggestion: string;
}

export interface ManagedDeploymentRecord extends DeployAppResult {
  repositoryId: string;
  requestedBy: string;
  artifactId?: string;
  url?: string;
  receipt?: DeploymentPreviewReceipt;
  error?: { code: string; message: string };
  issues?: DeploymentIssue[];
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface PromoteDeploymentInput {
  appId: string;
  deploymentId: string;
}

export interface PromoteDeploymentResult {
  appId: string;
  active: ActiveDeploymentPointer;
  previousDeploymentId?: string;
  previewShareToken?: string;
}

export interface ListDeploymentsInput {
  appId: string;
  limit?: number;
}

export interface ListDeploymentsResult {
  appId: string;
  activeDeploymentId?: string;
  deployments: Array<ManagedDeploymentRecord & { isActive?: boolean; shareToken?: string }>;
}

export interface ActiveDeploymentPointer {
  appId: string;
  deploymentId: string;
  artifactId: string;
  generation: number;
  sourceCommit: string;
  framework: AppFramework;
  url?: string;
}

export interface GetDeploymentInput {
  appId: string;
  deploymentId: string;
  logCursor?: string;
  logLimit?: number;
}

export interface DeploymentLogEntry {
  seq: number;
  ts: string;
  level: "info" | "warn" | "error";
  stage: DeploymentStage;
  message: string;
}

export interface GetDeploymentResult {
  deployment: ManagedDeploymentRecord;
  logs: DeploymentLogEntry[];
  nextLogCursor?: string;
}

export interface SourceFile {
  path: string;
  content: string;
}

export interface SourcePatchEdit { oldText: string; newText: string }

export type SourceOperation =
  | ({ op: "put" } & SourceFile)
  | { op: "delete"; path: string }
  | { op: "patch"; path: string; edits: SourcePatchEdit[] };

export interface SourceTree {
  resolvedCommit: string;
  files: SourceFile[];
}

/** Provider-private repository data need not be part of any public record. */
export interface SourceProvider<Repository extends SourceRepositoryIdentity = SourceRepositoryIdentity> {
  resolveRevision(repo: Repository, revision?: string): Promise<string>;
  readTree(repo: Repository, commit: string): Promise<SourceTree>;
  canCommit(repo: Repository): boolean;
}

export interface SourceListResult {
  resolvedCommit: string;
  files: Array<{ path: string; sizeBytes: number }>;
  nextCursor?: string;
}

export interface SourceReadResult extends SourceFile {
  resolvedCommit: string;
  sizeBytes: number;
  lineCount: number;
}

export interface SourceSearchResult {
  resolvedCommit: string;
  matches: Array<{ path: string; line: number; text: string }>;
}

export interface CreateAppInput {
  framework?: AppFramework;
  externalGitSource?: ExternalGitSource;
  name: string;
  templateId?: AppTemplateId;
  initialFiles?: SourceFile[];
  spaceId?: string;
  idempotencyKey?: string;
}

export interface CreateAppResult {
  appId: string;
  repositoryId: string;
  commit: string;
}

export interface ListAppsInput {
  cursor?: string;
  limit?: number;
}

export interface ListAppsResult {
  apps: ManagedAppRecord[];
  nextCursor?: string;
}

export interface GetAppResult {
  app: ManagedAppRecord;
  headCommit: string;
  active?: ActiveDeploymentPointer;
}

type ReadSourceTarget = { appId: string; commit?: string };
export type ReadSourceInput = ReadSourceTarget & (
  | { mode: "list"; cursor?: string; limit?: number }
  | { mode: "read"; path: string; startLine?: number; endLine?: number }
  | { mode: "search"; query: string; limit?: number }
);

export interface UpdateSourceInput {
  appId: string;
  expectedCommit: string;
  operations: SourceOperation[];
  message: string;
  idempotencyKey: string;
}

export interface UpdateSourceResult {
  appId: string;
  commit: string;
  parentCommit: string;
}

export interface UpdateAppMetadataInput {
  appId: string;
  name?: string;
  spaceId?: string | null;
}

export interface UpdateAppMetadataResult {
  app: ManagedAppRecord;
}
