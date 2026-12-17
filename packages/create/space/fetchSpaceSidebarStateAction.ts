import { normalizeSpaceId } from "./spaceKeys";
import { readStoredCollapsedCategories } from "./spaceCollapsedState";

interface FetchSpaceSidebarStateResponse {
  collapsedCategories: Record<string, boolean>;
}

export const fetchSpaceSidebarStateAction = async (
  spaceId: string,
  _thunkAPI?: unknown,
): Promise<FetchSpaceSidebarStateResponse> => {
  const normalizedSpaceId = normalizeSpaceId(spaceId);

  let storage: Storage | null = null;
  if (typeof window !== "undefined") {
    try {
      storage = window.localStorage;
    } catch {
      storage = null;
    }
  }

  return {
    collapsedCategories: storage
      ? readStoredCollapsedCategories(normalizedSpaceId, storage)
      : {},
  };
};
