import { createSpaceKey } from "../create/space/spaceKeys";
import { readDbRecord, writeAgentRecord } from "./agentRecordHelpers";

type SpaceDocParams = {
  baseUrl: string;
  userId: string;
  authToken: string;
  spaceId: string;
  contentKey: string;
};

async function updateSpaceContents(
  params: SpaceDocParams,
  mutate: (contents: Record<string, any>, now: number) => Record<string, any>,
) {
  const { baseUrl, userId, authToken, spaceId } = params;
  const spaceKey = createSpaceKey.space(spaceId);
  const spaceRecord = await readDbRecord({
    dbKey: spaceKey,
    authToken,
    fetchImpl: fetch,
    serverUrl: baseUrl,
  });
  if (!spaceRecord || typeof spaceRecord !== "object") {
    throw new Error(`Space not found: ${spaceId}`);
  }
  const now = Date.now();
  const nextContents = mutate({ ...(spaceRecord.contents ?? {}) }, now);

  await writeAgentRecord({
    agentKey: spaceKey,
    authToken,
    fetchImpl: fetch,
    serverUrl: baseUrl,
    userId,
    record: {
      ...spaceRecord,
      contents: nextContents,
      updatedAt: now,
    },
  });
}

export async function ensurePageAttachedToSpace(
  params: SpaceDocParams & {
    title: string;
    skillSummary?: Record<string, any> | null;
  },
) {
  const { contentKey, title, skillSummary } = params;
  await updateSpaceContents(params, (contents, now) => ({
    ...contents,
    [contentKey]: {
      ...(contents[contentKey] ?? {}),
      title,
      type: "page",
      contentKey,
      ...(skillSummary !== undefined ? { skillSummary } : {}),
      updatedAt: now,
      createdAt: contents[contentKey]?.createdAt ?? now,
    },
  }));
}

export async function removePageFromSpace(params: SpaceDocParams) {
  await updateSpaceContents(params, (contents) => {
    delete contents[params.contentKey];
    return contents;
  });
}
