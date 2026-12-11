import { SpaceData } from "app-contracts/types";

export type SpaceId = string;

// Space state types have been migrated to module stores.
// These types remain for thunk compatibility signatures only.

/** View mode is owned by spaceCurrentStore. Re-exported here for convenience. */
export type SpaceViewMode = "all" | "categories";

/** Membership status is owned by spaceMembershipStore. Re-exported here for convenience. */
export type MembershipStatus = "idle" | "loading" | "fresh" | "offline";

export interface CreateSpaceRequest {
  name: string;
  description?: string;
  visibility?: string;
}