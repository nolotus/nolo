import { createHash } from "node:crypto";
import { batchGetValues } from "database-engine/batchedIterator";
import type { AuthorityBatchGetItem, AuthorityStore } from "database-engine/authorityStoreTypes";
import { ManagedAppError, type ManagedAppRecord } from "./contracts";

export const APP_DOMAIN_PREFIX = "app-domain-";
export const managedAppPrefix = "managed-apps:v1:";
export const appBindingLegacyReservedPrefix = "app-binding:";
export const isManagedAppAuthorityKey = (key: unknown): boolean =>
  typeof key === "string" &&
  (key.startsWith(managedAppPrefix) || key.startsWith(appBindingLegacyReservedPrefix));
export const managedAppKey = (appId: string) => `${managedAppPrefix}app:${appId}`;
export const managedOwnerHash = (ownerId: string) => createHash("sha256").update(JSON.stringify(ownerId)).digest("hex");
export const managedOwnerPrefix = (ownerId: string) => `${managedAppPrefix}owner:${managedOwnerHash(ownerId)}:`;
export const managedTombstonePrefix = (ownerId: string) => `${managedAppPrefix}tombstone:${managedOwnerHash(ownerId)}:`;
export const managedTombstoneKey = (ownerId: string, appId: string) => `${managedTombstonePrefix(ownerId)}${appId}`;
/** Minimal existence marker for owner index keys; readers use `values: false` and remain compatible with historical records. */
export const MANAGED_OWNER_INDEX_MARKER = { v: 1 } as const;
export const managedLegacyBackupKey = (appId: string) => `${managedAppPrefix}legacy-backup:${appId}`;
export const managedMigrationReceiptPrefix = (appId: string) => `${managedAppPrefix}migration-receipt:${appId}:`;
export const managedDeleteApprovalPrefix = `${managedAppPrefix}delete-approval:`;
export const managedDeleteApprovalKey = (challengeId: string) => `${managedDeleteApprovalPrefix}${challengeId}`;
export const managedDeleteApprovalSlotPrefix = (appId: string) => `${managedAppPrefix}delete-approval-slot:${appId}:`;
export const managedDeployGenerationKey = (appId: string) => `${managedAppPrefix}deploy:generation:${appId}`;
export const managedActiveKey = (appId: string) => `${managedAppPrefix}active:${appId}`;
export const managedRuntimeKey = (appId: string) => `${managedAppPrefix}runtime:${appId}`;
export const managedDeploymentRecordPrefix = (appId: string) => `${managedAppPrefix}deploy:record:${appId}:`;
export const managedDeploymentRecordKey = (appId: string, deploymentId: string) => `${managedDeploymentRecordPrefix(appId)}${deploymentId}`;
export const managedDeploymentRuntimePrefix = (appId: string) => `${managedAppPrefix}deploy:runtime:${appId}:`;
export const managedDeploymentRuntimeKey = (appId: string, deploymentId: string) => `${managedDeploymentRuntimePrefix(appId)}${deploymentId}`;
export const managedDeletingKey = (appId: string) => `${managedAppPrefix}deleting:${appId}`;
export const managedBindingPrefix = (appId: string) => `${managedAppPrefix}binding:${appId}:`;
export const managedBindingKey = (appId: string, alias: string) => `${managedBindingPrefix(appId)}${alias}`;
// Use an absolute end assertion: JavaScript `$` also accepts a trailing newline.
export const managedAppIdPattern = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|[0-9A-HJKMNP-TV-Z]{26})(?![\s\S])/;
export const managedDeploymentNotFound = () => new ManagedAppError("NOT_FOUND", "App, source revision or deployment not found");

export async function readManagedValue<T>(store: Pick<AuthorityStore, "get">, key: string): Promise<T | undefined> {
  try { return (await store.get<T>(key)) ?? undefined; }
  catch (error) {
    const e = error as { notFound?: boolean; code?: string } | null;
    if (e?.notFound || e?.code === "LEVEL_NOT_FOUND" || e?.code === "NOT_FOUND") return undefined;
    throw new Error("Managed App authority read failed");
  }
}

export async function readManagedBatchValues<T = unknown>(
  store: Pick<AuthorityStore, "get"> & { batchGet?: AuthorityStore["batchGet"] },
  keys: readonly string[],
): Promise<Array<T | undefined>> {
  if (keys.length === 0) return [];
  let items: AuthorityBatchGetItem[];
  try {
    items = await batchGetValues(store, keys);
  } catch {
    throw new Error("Managed App authority read failed");
  }
  return items.map((item) => {
    if (item.ok) return (item.value as T | null | undefined) ?? undefined;
    const code = item.error?.code;
    if (code === "NOT_FOUND" || code === "LEVEL_NOT_FOUND") return undefined;
    throw new Error("Managed App authority read failed");
  });
}

export function readManagedAppIdentity(store: Pick<AuthorityStore, "get">, appId: unknown) {
  return typeof appId === "string" && managedAppIdPattern.test(appId)
    ? readManagedValue<ManagedAppRecord>(store, managedAppKey(appId))
    : undefined;
}

export const managedUserGrantKey = (appId: string, userId: string) =>
  `${managedAppPrefix}user-grant:${appId}:${managedOwnerHash(userId)}`;
export const managedUserGrantByUserPrefix = (userId: string) =>
  `${managedAppPrefix}user-grant-by-user:${managedOwnerHash(userId)}:`;
export const managedUserGrantByUserKey = (userId: string, appId: string) =>
  `${managedUserGrantByUserPrefix(userId)}${appId}`;
export const managedUserGrantByAppPrefix = (appId: string) =>
  `${managedAppPrefix}user-grant-by-app:${appId}:`;
export const managedUserGrantByAppKey = (appId: string, userId: string) =>
  `${managedUserGrantByAppPrefix(appId)}${managedOwnerHash(userId)}`;
