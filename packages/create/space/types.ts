export type SpaceId = string;

// Space state types have been migrated to module stores.
// These types remain for thunk compatibility signatures only.

/** View mode is owned by spaceCurrentStore. Re-exported here for convenience. */
export type SpaceViewMode = "all" | "categories";

export interface CreateSpaceRequest {
  name: string;
  description?: string;
  visibility?: string;
}