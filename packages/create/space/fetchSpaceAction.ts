import type { SpaceId } from "create/space/types";
import type { SpaceData } from "app-contracts/types";
import { createSpaceKey, normalizeSpaceId } from "create/space/spaceKeys";
import {
  fetchAuthoritativeSpaceDirectory,
  selectSpaceRemoteAuth,
  spaceListsUser,
} from "./spaceAccess";
import { isDeviceLocalSpaceBody } from "database/authority/deviceLocal";
import { isTombstoneRecord } from "database/tombstones";
import { withTimeout } from "./withTimeout";


type FetchSpaceInput = SpaceId | { spaceId: SpaceId; fresh?: boolean };

export const fetchSpaceAction = async (
  input: FetchSpaceInput,
  thunkAPI: any
): Promise<{ spaceId: SpaceId; spaceData: SpaceData }> => {
  const rawSpaceId = typeof input === "string" ? input : input?.spaceId;
  const fresh = typeof input === "object" && input !== null ? !!input.fresh : false;
  const { dispatch } = thunkAPI;

  if (!rawSpaceId) {
    throw new Error("spaceId is required");
  }

  // Normalize ID for fetching
  const spaceId = normalizeSpaceId(rawSpaceId);
  const spaceKey = createSpaceKey.space(spaceId);

  const readSpace = async (dbKey: string): Promise<SpaceData | null> => {
    try {
      const { read, readAndWait } = await import("database/dbSlice");
      const readPromise = fresh
        ? dispatch(readAndWait(dbKey)).unwrap()
        : dispatch(read({ dbKey })).unwrap();
      // Local reads are an accelerator, never the authority: bound them so a
      // wedged IndexedDB/Level store degrades to the remote fetch below instead
      // of hanging the Space content area (and any caller awaiting it) forever.
      return await withTimeout<SpaceData>(readPromise as Promise<SpaceData>);
    } catch {
      return null;
    }
  };

  const readLocalSpaceBody = async (): Promise<SpaceData | null> => {
    let spaceData: SpaceData | null = await readSpace(spaceKey);
    // If not found, try the raw ID as a fallback (maybe stored with the prefix)
    if (!spaceData && rawSpaceId !== spaceKey) {
      spaceData = await readSpace(rawSpaceId);
    }
    if (!spaceData || isTombstoneRecord(spaceData)) {
      return null;
    }
    return spaceData;
  };

  // Device-local Space body authority (slice B1):
  // While logged in with token, still open/fresh-fetch local Spaces from local
  // body only. Never treat a remote miss of a device-local Space as not-found.
  // Account Spaces keep remote fresh authority via incremental `GET /api/v1/db/scan`
  // (falling back smoothly to legacy `db/read` on older servers without `/db/scan`).
  if (fresh) {
    const localBody = await readLocalSpaceBody();
    if (localBody && isDeviceLocalSpaceBody(localBody)) {
      return { spaceId, spaceData: localBody };
    }

    const { token, userId, servers } = selectSpaceRemoteAuth(thunkAPI.getState());
    // Guest / no token: never hit remote for Space body.
    if (token && userId && servers.length > 0) {
      const remoteSpace = await fetchAuthoritativeSpaceDirectory({
        servers,
        token,
        userId,
        spaceId,
      });
      if (remoteSpace) {
        if (!spaceListsUser(remoteSpace, userId)) {
          throw new Error(`Current user is not a member of space: ${spaceId}`);
        }
        return { spaceId, spaceData: remoteSpace };
      }
      throw new Error(`Space not found: ${spaceId}`);
    }

    if (localBody) {
      return { spaceId, spaceData: localBody };
    }
    throw new Error(`Space not found: ${spaceId}`);
  }

  const spaceData = await readLocalSpaceBody();
  if (!spaceData) {
    throw new Error(`Space not found: ${spaceId}`);
  }

  // Ensure returned ID is normalized
  return { spaceId, spaceData };
};
