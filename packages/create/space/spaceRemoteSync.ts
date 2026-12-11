// packages/create/space/spaceRemoteSync.ts
//
// Shared helper for Wave 1 Space actions migrating from legacy `db/patch`
// to atomic `/api/v1/spaces/*` endpoints: determines remote-vs-local routing
// and keeps `localDb` + in-memory `DbEntityStore` in sync after remote commits.

import type { SpaceData } from "app-contracts/types";
import { isDeviceLocalSpaceBody } from "database/authority/deviceLocal";
import * as dbSlice from "database/dbSlice";
import { canUseRemoteSpaceApi, type SpaceApiCallOptions } from "./spaceApiClient";

export function isRemoteAccountSpace(
  spaceData: SpaceData | Record<string, any> | null | undefined,
  state: any,
  options?: SpaceApiCallOptions,
): boolean {
  if (!spaceData) return false;
  return !isDeviceLocalSpaceBody(spaceData as any) && canUseRemoteSpaceApi(state, options);
}

export async function syncLocalSpaceEntityCache(
  thunkAPI: any,
  spaceKey: string,
  updatedSpaceData: SpaceData,
): Promise<SpaceData> {
  const entity: SpaceData = (updatedSpaceData as any).dbKey
    ? updatedSpaceData
    : ({ ...updatedSpaceData, dbKey: spaceKey } as SpaceData);
  const localDb = thunkAPI?.extra?.db;
  if (localDb && typeof localDb.put === "function") {
    await localDb.put(spaceKey, entity).catch((err: unknown) => {
      console.warn("[spaceRemoteSync] localDb.put failed:", spaceKey, err);
    });
  }
  if (typeof dbSlice.upsertSSREntity === "function" && typeof thunkAPI?.dispatch === "function") {
    thunkAPI.dispatch(dbSlice.upsertSSREntity(entity));
  }
  return entity;
}
