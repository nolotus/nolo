// File: app/favorite/favoriteStore.ts
// Favorites feature has been retired (shortcuts are kept independently in chat/web/quickFavoriteStore.ts).
// This lightweight zero-allocation stub preserves read-only compatibility for legacy consumers
// (e.g. @mention pickers / resetAuthScopedClientState) with 0 network calls and 0 runtime state.

export interface FavoriteDisplaySummary {
  displayTitle?: string;
  displayAvatarFileId?: string | null;
}

export interface FavoriteDeps {
  userId?: string | null;
  token?: string | null;
  currentServer?: string | null;
  syncServers?: string[];
  remoteServers?: string[];
}

export interface FavoriteState {
  agentIds: string[];
  contentIds: string[];
  favoritedAtById: Record<string, number>;
  displaySummaries: Record<string, FavoriteDisplaySummary>;
  initialized: boolean;
  loading: boolean;
  snapshotComplete: boolean;
  error: string | null;
}

const EMPTY_IDS: string[] = [];
const EMPTY_TIMESTAMPS: Record<string, number> = {};
const EMPTY_SUMMARIES: Record<string, FavoriteDisplaySummary> = {};

const RETIRED_STATE: FavoriteState = Object.freeze({
  agentIds: EMPTY_IDS,
  contentIds: EMPTY_IDS,
  favoritedAtById: EMPTY_TIMESTAMPS,
  displaySummaries: EMPTY_SUMMARIES,
  initialized: true,
  loading: false,
  snapshotComplete: true,
  error: null,
});

export const getFavoriteState = (): FavoriteState => RETIRED_STATE;
export const getFavoriteAgentIds = (): string[] => EMPTY_IDS;
export const getFavoriteContentIds = (): string[] => EMPTY_IDS;
export const getFavoritesInitialized = (): boolean => true;
export const getFavoritesLoading = (): boolean => false;
export const getFavoritesSnapshotComplete = (): boolean => true;

export const useFavoriteAgentIds = (): string[] => EMPTY_IDS;
export const useFavoriteContentIds = (): string[] => EMPTY_IDS;
export const useFavoriteFavoritedAtById = (): Record<string, number> => EMPTY_TIMESTAMPS;
export const useFavoriteDisplaySummaries = (): Record<string, FavoriteDisplaySummary> => EMPTY_SUMMARIES;
export const useFavoritesInitialized = (): boolean => true;
export const useFavoritesLoading = (): boolean => false;
export const useFavoritesSnapshotComplete = (): boolean => true;
export const useFavoritesError = (): string | null => null;
export const useIsAgentFavorited = (_agentKey: string): boolean => false;
export const useIsContentFavorited = (_contentKey: string): boolean => false;

export const initFavorites = async (_deps?: FavoriteDeps | null): Promise<void> => {};
export const refreshFavorites = async (_deps?: FavoriteDeps | null): Promise<void> => {};
export const toggleAgentFavorite = async (_deps: FavoriteDeps | null | undefined, _agentKey: string): Promise<boolean> => false;
export const toggleContentFavorite = async (_deps: FavoriteDeps | null | undefined, _contentKey: string): Promise<boolean> => false;
export const removeFavoriteLocally = (_input?: { targetType?: "agent" | "content"; id?: string }): void => {};
export const resetFavorites = (): void => {};
export const resetFavoriteStoreForTests = (): void => {};
export const setFavoriteStateForTests = (_next?: Partial<FavoriteState>): void => {};
export const seedFavoriteStoreForTests = (_next?: Partial<FavoriteState>): void => {};
