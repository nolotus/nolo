import {
  isMalformedAgentAutomationKey,
  parseOwnerUserIdFromDbKey,
  resolveCandidateOwnerFromKeyRemainder,
} from "core/db/ownerKey";
import { isSystemAdmin } from "core/init";
import { hasForbiddenKeyChars } from "./prefixCapabilityGuard";

const TWO_PART_USER_KEYS = new Set(["settings", "profile"]);
const OWNER_IN_SECOND_SEGMENT_PREFIXES = new Set([
  "dialog",
  "page",
  "doc",
  "email",
  "file",
  "meta",
  "row",
  "agent",
  "app",
  "notification",
  "token",
  "image",
]);

export const resolveKeyOwnerId = (
  dbKey: string,
  options: {
    candidateOwnerUserIds?: Array<string | null | undefined>;
  } = {}
): string | null => {
  if (!dbKey || typeof dbKey !== "string") return null;

  const parts = dbKey.split("-");
  if (parts[0] === "agent" && parts[1] === "thread" && parts.length >= 4) {
    const candidateOwner = resolveCandidateOwnerFromKeyRemainder(
      parts.slice(2).join("-"),
      options.candidateOwnerUserIds
    );
    if (candidateOwner) return candidateOwner;
    return parts[2] || null;
  }
  if (parts[0] === "agent" && parts[1] === "threadidx" && parts.length >= 4) {
    const candidateOwner = resolveCandidateOwnerFromKeyRemainder(
      parts.slice(2).join("-"),
      options.candidateOwnerUserIds
    );
    if (candidateOwner) return candidateOwner;
    return parts[2] || null;
  }
  if (parts[0] === "agent" && parts[1] === "automation") {
    if (isMalformedAgentAutomationKey(dbKey)) return null;
    if (parts[2] === "owner" && parts[3] === "idx") {
      const candidateOwner = resolveCandidateOwnerFromKeyRemainder(
        parts.slice(4).join("-"),
        options.candidateOwnerUserIds
      );
      if (candidateOwner) return candidateOwner;
      return parts[4] || null;
    }
    const candidateOwner = resolveCandidateOwnerFromKeyRemainder(
      parts.slice(2).join("-"),
      options.candidateOwnerUserIds
    );
    if (candidateOwner) return candidateOwner;
    return parts[2] || null;
  }

  if (parts.length === 2 && TWO_PART_USER_KEYS.has(parts[1])) {
    return parts[0] || null;
  }

  if (parts[0] === "user" && parts[1] === "pref" && parts.length >= 4) {
    const candidateOwner = resolveCandidateOwnerFromKeyRemainder(
      parts.slice(2).join("-"),
      options.candidateOwnerUserIds
    );
    if (candidateOwner) return candidateOwner;
    return parts[2] || null;
  }

  if (
    parts[0] === "space" &&
    (parts[1] === "setting" || parts[1] === "member") &&
    parts.length >= 4
  ) {
    const candidateOwner = resolveCandidateOwnerFromKeyRemainder(
      parts.slice(2).join("-"),
      options.candidateOwnerUserIds
    );
    if (candidateOwner) return candidateOwner;
    return parts[2] || null;
  }

  if (
    parts[0] === "token" &&
    parts[1] === "stats" &&
    parts[2] === "day" &&
    parts[3] === "user" &&
    parts.length >= 6
  ) {
    return parts[4] || null;
  }

  if (parts[0] === "dialog") {
    const messageSeparator = dbKey.lastIndexOf("-msg-");
    if (messageSeparator !== -1) {
      // Canonical dialog-{dialogId}-msg-{messageId} keys carry no owner.
      // Match authority/ownerKey: recognize historical owner-prefixed messages
      // only with a matching candidate. Without one, return null and allow the
      // record/context fallback, unlike the baseline first-segment owner/deny.
      // Guessing userId shapes would reintroduce UUID-segment false ownership.
      // Current producers write canonical keys; owner-prefixed messages are historical.
      // Use the last separator even if a historical messageId contains "-msg-".
      const dialogPrefix = dbKey.slice("dialog-".length, messageSeparator);
      const candidateOwner = resolveCandidateOwnerFromKeyRemainder(
        dialogPrefix,
        options.candidateOwnerUserIds
      );
      return candidateOwner && dialogPrefix.length > candidateOwner.length + 1
        ? candidateOwner
        : null;
    }
  }

  if (parts[0] === "email" && parts.length >= 3) {
    return parts.slice(1, -1).join("-") || null;
  }

  const parsedOwner = parseOwnerUserIdFromDbKey(dbKey, {
    candidateOwnerUserIds: options.candidateOwnerUserIds,
  });
  if (parsedOwner) {
    return parsedOwner;
  }

  // grant-agent-{ownerUserId}-{agentId}-{granteeUserId}
  // owner 在第三段（parts[2]），与 agent- 系列不同（owner 在第二段）。
  if (parts[0] === "grant" && parts[1] === "agent" && parts.length >= 5) {
    return parts[2] || null;
  }

  if (OWNER_IN_SECOND_SEGMENT_PREFIXES.has(parts[0]) && parts.length >= 3) {
    if (parts[1] === "pub") {
      return null;
    }
    return parts[1] || null;
  }

  return null;
};

export const resolveWriteAuthority = ({
  dbKey,
  actionUserId,
  existingRecord,
}: {
  dbKey: string;
  actionUserId?: string | null;
  existingRecord?: any;
}) => {
  const recordOwnerId =
    (typeof existingRecord?.ownerId === "string" && existingRecord.ownerId) ||
    (typeof existingRecord?.userId === "string" && existingRecord.userId) ||
    null;
  // sp: 是 Space 的权威命名空间（冒号分隔）。resolveKeyOwnerId 按 '-' 切分并匹配前缀，
  // 解析不出它的所有者，会返回 null 并被上层当成「无 owner 语义的记录」兜底放行。
  // 生产里 sp: 只由服务端 Space 业务流程直写（如沙箱产物发布），没有任何合法的通用
  // HTTP 写调用方，所以这里一律拒绝，不给成员写资格开口子。
  // chg: 是服务端权威变更日志命名空间，同样禁止通用 HTTP 写/改/删。
  if (dbKey.startsWith("sp:") || dbKey.startsWith("chg:") || dbKey.startsWith("sys:") || (dbKey.length > 0 && hasForbiddenKeyChars(dbKey))) {
    return {
      keyOwnerId: null,
      recordOwnerId,
      isAllowed: false,
      isKeyOwner: false,
      isRecordOwner: false,
      isMember: false,
      isSystemAdminWriter: false,
    };
  }
  const keyOwnerId = resolveKeyOwnerId(dbKey, {
    candidateOwnerUserIds: [actionUserId, recordOwnerId],
  });
  const isKeyOwner =
    Boolean(actionUserId) && Boolean(keyOwnerId) && keyOwnerId === actionUserId;
  const isRecordOwner =
    Boolean(actionUserId) &&
    Boolean(recordOwnerId) &&
    recordOwnerId === actionUserId;
  const isMember =
    Boolean(actionUserId) &&
    Array.isArray(existingRecord?.members) &&
    existingRecord.members.includes(actionUserId);

  // 系统命名空间放行：admin 可写 agent-system- 前缀的资产（平台 preset 等）。
  // 边界严格限定为 agent-system- 前缀（不只看 keyOwnerId=system，避免误放行
  // meta-system- / doc-system- 等其他 system 命名空间），不破坏其他 owner 模型；
  // 普通用户仍无法写 system key。
  const isSystemAdminWriter =
    Boolean(actionUserId) &&
    keyOwnerId === "system" &&
    dbKey.startsWith("agent-system-") &&
    isSystemAdmin(actionUserId);

  return {
    keyOwnerId,
    recordOwnerId,
    isAllowed: Boolean(isKeyOwner || isRecordOwner || isMember || isSystemAdminWriter),
    isKeyOwner,
    isRecordOwner,
    isMember,
    isSystemAdminWriter,
  };
};

export const canWriteRecord = ({
  dbKey,
  actionUserId,
  record,
}: {
  dbKey: string;
  actionUserId?: string | null;
  record?: any;
}) => {
  const { keyOwnerId, recordOwnerId, isAllowed, isSystemAdminWriter } =
    resolveWriteAuthority({
      dbKey,
      actionUserId,
      existingRecord: record,
    });

  // 同 resolveWriteAuthority：sp: 只能由服务端 Space 业务流程直写。
  // 这里必须单独挡一次——本函数末尾还有「有登录用户且 key/record 都无 owner 即放行」的兜底。
  if (dbKey.startsWith("sp:") || dbKey.startsWith("chg:") || dbKey.startsWith("sys:") || (dbKey.length > 0 && hasForbiddenKeyChars(dbKey))) {
    return { keyOwnerId: null, recordOwnerId, isAllowed: false };
  }

  if (isMalformedAgentAutomationKey(dbKey)) {
    return {
      keyOwnerId: null,
      recordOwnerId,
      isAllowed: false,
    };
  }

  // admin 写 system 命名空间优先放行，不被 owner 一致性检查拦截
  if (isSystemAdminWriter) {
    return {
      keyOwnerId,
      recordOwnerId,
      isAllowed: true,
    };
  }

  if (keyOwnerId && recordOwnerId && keyOwnerId !== recordOwnerId) {
    return {
      keyOwnerId,
      recordOwnerId,
      isAllowed: false,
    };
  }

  return {
    keyOwnerId,
    recordOwnerId,
    isAllowed:
      isAllowed ||
      (Boolean(actionUserId) &&
        !keyOwnerId &&
        !recordOwnerId),
  };
};
