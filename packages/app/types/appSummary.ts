import type { AppCatalogFields } from "core/appCatalog";
import { deriveAppIdFromRouteKey, isAppRouteKey, resolveAppRouteKey } from "app/utils/appKeys";
import { normalizeAppHttpUrl } from "app/utils/appRuntimeUrl";
import { toTimestampMs } from "core/timestamp";
import type { ContentIcon } from "render/contentIcon/types";

export type AppVisibility = "private" | "unlisted" | "public";
export type AppDeployMode = "platform";
export type DomainDnsVerification =
  | "verified_a"
  | "verified_cname"
  | "verified_proxy"
  | "pending"
  | "lookup_error";
export type DomainHttpsReachability = "reachable" | "unreachable" | "unverified";

export interface CustomDomain {
  hostname: string;
  url: string;
  mode: "platform_a" | string;
  pendingDns?: boolean;
  bindingAuthority?: "bound";
  dnsVerification?: DomainDnsVerification;
  httpsReachability?: DomainHttpsReachability;
  dnsRecordType?: "A" | string;
  aRecords?: string[];
  cnameTargets?: string[];
  verifiedAt?: string;
}

export interface AppSummary extends Omit<AppCatalogFields, "sourceKind"> {
  name: string;
  url: string | null;
  sourceKind?: AppCatalogFields["sourceKind"] | "external-git";
  appId?: string;
  appKey?: string;
  /** 承载该记录的 server（读取/副本来源），不是原部署位置。 */
  serverOrigin?: string;
  /** 记录里保存的原部署 server：部署位置的真值来源。 */
  versionServerOrigin?: string;
  spaceId?: string | null;
  customUrl?: string;
  modifiedOn?: string;
  visibility?: AppVisibility;
  deployMode?: AppDeployMode;
  icon?: ContentIcon | null;
  /** 记录里的真实 owner（服务端字段）。卡片用它门控「发布到社区」，非 owner 不渲染。 */
  ownerUserId?: string;
}

export interface AppSummaryRecord extends Omit<AppCatalogFields, "sourceKind"> {
  sourceKind?: AppCatalogFields["sourceKind"] | "external-git";
  appId?: string;
  appKey?: string;
  dbKey?: string;
  userId?: string;
  name?: string;
  customUrl?: string | null;
  /** 服务端下发的访问地址：有就保留，不丢。 */
  url?: string | null;
  /** 服务端下发的原部署 server。 */
  versionServerOrigin?: string;
  visibility?: AppVisibility;
  deployMode?: AppDeployMode;
  spaceId?: string | null;
  updatedAt?: string | number;
  createdAt?: string | number;
  /** 承载该记录的 server（读取/副本来源），不是原部署位置。 */
  serverOrigin?: string;
  icon?: ContentIcon | null;
}

const toIsoString = (value: unknown): string | undefined => {
  const timestamp = toTimestampMs(value);
  return timestamp > 0 ? new Date(timestamp).toISOString() : undefined;
};

const buildAppUrl = (serverOrigin: string | undefined, appId?: string): string | null => {
  if (!serverOrigin || !appId) return null;
  return `${serverOrigin.replace(/\/+$/, "")}/apps/${appId}/`;
};

export function readNonEmptyString(value: unknown, trim = false): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  return trim ? trimmed : value;
}

export function resolveAppRecordIdentity(
  record: Pick<Partial<AppSummaryRecord>, "dbKey" | "appId" | "appKey" | "userId" | "name">,
  fallbackUserId?: string
): { appKey: string; appId: string | undefined; name: string } | null {
  const recordDbKey = readNonEmptyString(record.dbKey);
  const explicitAppId = readNonEmptyString(record.appId);
  const appKey = resolveAppRouteKey(
    typeof record.appKey === "string"
      ? record.appKey
      : isAppRouteKey(recordDbKey)
        ? recordDbKey
        : undefined,
    explicitAppId
  );
  if (!appKey) return null;
  const appId =
    explicitAppId ??
    deriveAppIdFromRouteKey(appKey, readNonEmptyString(record.userId) ?? fallbackUserId);
  return {
    appKey,
    appId,
    name: readNonEmptyString(record.name) ?? appId ?? appKey,
  };
}

export function toAppSummary(
  record: Partial<AppSummaryRecord> | null | undefined,
  fallbackServerOrigin: string
): AppSummary | null {
  if (!record || typeof record !== "object") return null;

  const identity = resolveAppRecordIdentity(record);
  if (!identity) return null;
  const { appKey, appId, name } = identity;

  // 部署位置（真值）与承载来源（副本/读取来源）分开读，不能互相冒充。
  const versionServerOrigin = readNonEmptyString(record.versionServerOrigin, true);
  const hostServerOrigin = readNonEmptyString(record.serverOrigin, true) ?? fallbackServerOrigin;
  // 服务端下发的 url 优先保留；缺 url 时按部署位置兜底，再退到承载来源。
  const recordedUrl = normalizeAppHttpUrl(record.url);

  const isManagedAppSource = (sourceKind?: string | null) =>
    sourceKind === "managed-git" || sourceKind === "external-git";

  return {
    name,
    url: isManagedAppSource(record.sourceKind) ? recordedUrl ?? null : recordedUrl ?? buildAppUrl(versionServerOrigin ?? hostServerOrigin, appId),
    ...(record.sourceKind ? { sourceKind: record.sourceKind } : {}),
    ...(record.capabilities ? { capabilities: record.capabilities } : {}),
    ...(record.deploymentState ? { deploymentState: record.deploymentState } : {}),
    ...(record.framework ? { framework: record.framework } : {}),
    appId,
    appKey,
    serverOrigin: hostServerOrigin,
    versionServerOrigin,
    spaceId: readNonEmptyString(record.spaceId) ?? null,
    customUrl: readNonEmptyString(record.customUrl),
    modifiedOn: toIsoString(record.updatedAt ?? record.createdAt),
    visibility: record.visibility ?? "private",
    deployMode: record.deployMode ?? "platform",
    icon: record.icon ?? null,
    // 记录里的真实 owner（服务端记录字段，不是客户端推测）。卡片上的
    // 「发布到社区」用它门控：非 owner 不渲染，避免假按钮（review 假按钮）。
    ownerUserId: readNonEmptyString(record.userId, true),
  };
}
