import type { UserAuthorityRegistry } from "database/authority/userAuthorityRegistry";
import { getRuntimeServerSnapshot } from "app/settings/storeRuntimeServer";
import { selectIdentityToken, selectIdentityUserId, selectIdentityUser } from "identity/selectors";
import { scopeGoogleSessionServers } from "core/googleSessionScope";
import { asOptionalTrimmedString } from "core/optionalString";
import { normalizeServerOrigin } from "core/serverOrigin";
import { getAllServers } from "./common";
import {
  noloDeleteRequest,
  noloPatchRequest,
  noloUploadRequest,
  noloWriteRequest,
  type UploadProgressHandler,
  type UploadRequestConfig,
} from "../requests";
import {
  isDeviceLocalDbKey,
  isDeviceLocalOwnerId,
} from "../authority/deviceLocal";
import { resolveRecordAuthority } from "../authority/recordAuthority";
import { isTokenStatsKey } from "../keys";
import {
  replicationTargetKey,
  type WriteReplicationAckHandle,
} from "./writeAck";
import { planAuthorityReadServers } from "./readResolution";

const isReadonlyPublicRecordKey = (dbKey: string): boolean =>
  dbKey.startsWith("agent-pub-");

const normalizeCurrentUserId = (state: any): string | null => {
  const userId = selectIdentityUserId(state);
  return asOptionalTrimmedString(userId) ?? null;
};

const selectSingleServer = (servers: string[]): string[] =>
  servers.length > 0 ? [servers[0]] : [];

export const resolveReplicationServers = (
  currentServer: string | undefined,
  syncServers: string[] | undefined,
  preferredServerOrigin?: string | null
): string[] =>
  selectSingleServer(getAllServers(currentServer, syncServers, preferredServerOrigin));

export const resolveAuthorityReplicationServers = ({
  currentServer,
  syncServers,
  preferredServerOrigin,
  dbKey,
  record,
  state,
}: {
  currentServer: string | undefined;
  syncServers: string[] | undefined;
  preferredServerOrigin?: string | null;
  dbKey: string;
  record?: any;
  state: any;
}): string[] => {
  // `token-stats-*` 统计是服务端独占权威数据，客户端保留本地读写但绝不复制到远端。
  if (isTokenStatsKey(dbKey)) {
    return [];
  }

  const allServers = resolveReplicationServers(
    currentServer,
    syncServers,
    preferredServerOrigin
  );
  const authority = resolveRecordAuthority({
    dbKey,
    record,
    currentUserId: selectIdentityUserId(state),
    currentServer,
    userAuthorityRegistry:
      getRuntimeServerSnapshot(state).userAuthorityRegistry ??
      (selectIdentityUser(state) as { authorityRegistry?: UserAuthorityRegistry } | null)
        ?.authorityRegistry,
  });

  // Device-local records must never leave the device.
  if (
    isDeviceLocalOwnerId(authority.ownerUserId) ||
    isDeviceLocalOwnerId(record?.userId) ||
    isDeviceLocalDbKey(dbKey)
  ) {
    return [];
  }

  return selectSingleServer(
    scopeGoogleSessionServers(
      selectIdentityToken(state),
      currentServer,
      planAuthorityReadServers({
        allServers,
        authorityServer: preferredServerOrigin ?? authority.authorityServer,
        serverOrigin: authority.serverOrigin,
      })
    )
  );
};

/**
 * 调度一次写入到单个权威主服务器（A2-Thin 单 home 权威，无多服务器 fan-out）。
 */
export const scheduleWriteReplication = (
  servers: string[],
  request: { data: any; customKey: string; userId?: string },
  state: any
): WriteReplicationAckHandle | null => {
  const targetServer = servers[0];
  if (!targetServer) return null;

  const primaryAck = Promise.resolve().then(async () => {
    const succeeded = await noloWriteRequest(targetServer, request, state);
    if (!succeeded) {
      console.warn(`Primary write sync failed for ${request.customKey} on ${targetServer}`);
    }
    return succeeded;
  });

  const targets = new Map<string, Promise<boolean>>();
  const key = replicationTargetKey(targetServer);
  if (key) {
    targets.set(key, primaryAck);
  }

  return { servers: [targetServer], primary: primaryAck, targets };
};

export const resolveTenantReplicationServers = ({
  currentServer,
  syncServers,
}: {
  currentServer: string | undefined;
  syncServers: string[] | undefined;
  tenantId: string | null | undefined;
}): string[] => resolveReplicationServers(currentServer, syncServers);

export const resolveUploadReplicationServers = ({
  currentServer,
  syncServers,
  tenantId,
  uploadConfig,
  state,
}: {
  currentServer: string | undefined;
  syncServers: string[] | undefined;
  tenantId: string | null | undefined;
  uploadConfig: Omit<UploadRequestConfig, "file">;
  state: any;
}): string[] => {
  const allServers = resolveReplicationServers(currentServer, syncServers);
  const authority = resolveRecordAuthority({
    dbKey: uploadConfig.customKey,
    record: uploadConfig.metadata,
    currentUserId: selectIdentityUserId(state),
    currentServer,
    userAuthorityRegistry:
      getRuntimeServerSnapshot(state).userAuthorityRegistry ??
      (selectIdentityUser(state) as { authorityRegistry?: UserAuthorityRegistry } | null)
        ?.authorityRegistry,
  });

  if (authority.ownerUserId || authority.authorityServer) {
    return selectSingleServer(
      scopeGoogleSessionServers(
        selectIdentityToken(state),
        currentServer,
        planAuthorityReadServers({
          allServers,
          authorityServer: authority.authorityServer,
          serverOrigin: authority.serverOrigin,
        })
      )
    );
  }

  return selectSingleServer(
    scopeGoogleSessionServers(
      selectIdentityToken(state),
      currentServer,
      resolveTenantReplicationServers({
        currentServer,
        syncServers,
        tenantId,
      })
    )
  );
};

export const scheduleExistingRecordReplication = ({
  currentServer,
  syncServers,
  preferredServerOrigin,
  dbKey,
  localData,
  state,
}: {
  currentServer: string | undefined;
  syncServers: string[] | undefined;
  preferredServerOrigin?: string | null;
  dbKey: string;
  localData: any;
  state: any;
}): string[] => {
  if (isReadonlyPublicRecordKey(dbKey)) {
    return [];
  }

  const currentUserId = normalizeCurrentUserId(state);
  const authority = resolveRecordAuthority({
    dbKey,
    record: localData,
    currentUserId,
    currentServer,
    userAuthorityRegistry:
      getRuntimeServerSnapshot(state).userAuthorityRegistry ??
      (selectIdentityUser(state) as { authorityRegistry?: UserAuthorityRegistry } | null)
        ?.authorityRegistry,
  });
  if (authority.ownerUserId && currentUserId && authority.ownerUserId !== currentUserId) {
    return [];
  }

  const servers = resolveAuthorityReplicationServers({
    currentServer,
    syncServers,
    preferredServerOrigin,
    dbKey,
    record: localData,
    state,
  });
  if (servers.length === 0) {
    return [];
  }

  scheduleWriteReplication(
    servers,
    {
      data: localData,
      customKey: dbKey,
      userId:
        typeof localData?.userId === "string"
          ? localData.userId
          : selectIdentityUserId(state),
    },
    state
  );

  return servers;
};

export const schedulePatchReplication = ({
  servers,
  dbKey,
  changes,
  state,
  preferredServerOrigin,
}: {
  servers: string[];
  dbKey: string;
  changes: any;
  state: any;
  preferredServerOrigin?: string | null;
}) => {
  if (servers.length === 0) return;
  const normalizedPreferred =
    typeof preferredServerOrigin === "string" && preferredServerOrigin.trim().length > 0
      ? normalizeServerOrigin(preferredServerOrigin)
      : "";
  const targetServer =
    normalizedPreferred && servers.some((s) => normalizeServerOrigin(s) === normalizedPreferred)
      ? normalizedPreferred
      : servers[0];
  if (!targetServer) return;

  void Promise.resolve().then(async () => {
    const succeeded = await noloPatchRequest(targetServer, dbKey, changes, state, undefined, {
      failureLogLevel: "warn",
    });
    if (!succeeded) {
      console.warn(`Primary patch sync failed for ${dbKey} on ${targetServer}`);
    }
  });
};

export const scheduleConfiguredPatchReplication = ({
  currentServer,
  syncServers,
  preferredServerOrigin,
  dbKey,
  changes,
  state,
}: {
  currentServer: string | undefined;
  syncServers: string[] | undefined;
  preferredServerOrigin?: string | null;
  dbKey: string;
  changes: any;
  state: any;
}): string[] => {
  const servers = resolveAuthorityReplicationServers({
    currentServer,
    syncServers,
    preferredServerOrigin,
    dbKey,
    record: changes,
    state,
  });

  if (servers.length === 0) {
    return [];
  }

  schedulePatchReplication({
    servers,
    dbKey,
    changes,
    state,
  });

  return servers;
};

export const scheduleUploadReplication = ({
  currentServer,
  syncServers,
  tenantId,
  uploadConfig,
  state,
  excludeServers = [],
}: {
  currentServer: string | undefined;
  syncServers: string[] | undefined;
  tenantId: string | null | undefined;
  uploadConfig: UploadRequestConfig;
  state: any;
  excludeServers?: string[];
}): string[] => {
  const servers = resolveUploadReplicationServers({
    currentServer,
    syncServers,
    tenantId,
    uploadConfig,
    state,
  });
  const excluded = new Set(
    excludeServers
      .filter((server): server is string => typeof server === "string")
      .map((server) => normalizeServerOrigin(server))
  );
  const targetServer = servers.find(
    (server) => !excluded.has(normalizeServerOrigin(server))
  );

  if (!targetServer) {
    return [];
  }

  void Promise.resolve().then(async () => {
    const ok = await noloUploadRequest(targetServer, uploadConfig, state);
    if (!ok) {
      console.warn(`Upload sync failed for ${uploadConfig.customKey} on ${targetServer}`);
    }
  });

  return [targetServer];
};

export const uploadToCurrentServer = async ({
  currentServer,
  uploadConfig,
  state,
  signal,
  onProgress,
}: {
  currentServer: string | undefined;
  uploadConfig: UploadRequestConfig;
  state: any;
  signal?: AbortSignal;
  onProgress?: UploadProgressHandler;
}): Promise<boolean> => {
  if (!currentServer) {
    return false;
  }

  // 只有调用方要进度/取消时才多传参数，保持既有调用形状不变。
  if (signal || onProgress) {
    return noloUploadRequest(currentServer, uploadConfig, state, signal, onProgress);
  }
  return noloUploadRequest(currentServer, uploadConfig, state);
};

export const deleteFromReplicationServers = async ({
  servers,
  dbKey,
  deleteOptions = { type: "single" as const },
  state,
  preferredServerOrigin,
}: {
  servers: string[];
  dbKey: string;
  deleteOptions?: { type: "single" | "table" | "messages" };
  state: any;
  preferredServerOrigin?: string | null;
}): Promise<{ succeeded: string[]; failed: string[] }> => {
  if (!servers.length) {
    return { succeeded: [], failed: [] };
  }
  const normalizedPreferred =
    typeof preferredServerOrigin === "string" && preferredServerOrigin.trim().length > 0
      ? normalizeServerOrigin(preferredServerOrigin)
      : "";
  const targetServer =
    normalizedPreferred && servers.some((s) => normalizeServerOrigin(s) === normalizedPreferred)
      ? normalizedPreferred
      : servers[0];
  if (!targetServer) {
    return { succeeded: [], failed: [] };
  }

  const ok = await noloDeleteRequest(targetServer, dbKey, deleteOptions, state);
  return ok
    ? { succeeded: [targetServer], failed: [] }
    : { succeeded: [], failed: [targetServer] };
};

export const scheduleDeleteReplication = ({
  currentServer,
  syncServers,
  preferredServerOrigin,
  dbKey,
  deleteOptions,
  state,
  onResult,
  onError,
}: {
  currentServer: string | undefined;
  syncServers: string[] | undefined;
  preferredServerOrigin?: string | null;
  dbKey: string;
  deleteOptions?: { type: "single" | "table" | "messages" };
  state: any;
  onResult?: (result: { succeeded: string[]; failed: string[] }) => void;
  onError?: (error: unknown) => void;
}): string[] => {
  const servers = resolveAuthorityReplicationServers({
    currentServer,
    syncServers,
    preferredServerOrigin,
    dbKey,
    state,
  });

  if (servers.length === 0) {
    return [];
  }

  void Promise.resolve()
    .then(() =>
      deleteFromReplicationServers({
        servers,
        dbKey,
        deleteOptions,
        state,
      })
    )
    .then((result) => {
      onResult?.(result);
    })
    .catch((error) => {
      onError?.(error);
    });

  return servers;
};
