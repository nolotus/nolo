import { toTrimmedString } from "core/toTrimmedString";
import { createAgentKey } from "database/keys";

export const resolveAgentCardDialogKey = (agent: any): string => {
  const rawDbKey = toTrimmedString(agent?.dbKey);
  if (rawDbKey) {
    return rawDbKey;
  }

  const agentId = toTrimmedString(agent?.id);
  const ownerUserId = toTrimmedString(agent?.ownerUserId ?? agent?.userId ?? agent?.creatorId);
  const isPublic = !!agent?.isPublic;

  if (!agentId) return "";

  if (isPublic) {
    return createAgentKey.public(agentId);
  }

  if (!ownerUserId) return "";
  return createAgentKey.private(ownerUserId, agentId);
};
