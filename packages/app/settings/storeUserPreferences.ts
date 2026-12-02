import type { UserPreferencesStore } from "./userPreferencesStore";
export { getUserPreferencesStore } from "./userPreferencesStore";

type PreferenceIdentitySnapshot = {
  activeAccountId?: string | null;
  sessionGeneration?: number;
  transition?: string;
};

export type PreferenceSessionSource = {
  getSnapshot: () => PreferenceIdentitySnapshot;
  subscribe?: (listener: () => void) => () => void;
};

export function preferenceSessionFromSnapshot(snapshot: PreferenceIdentitySnapshot) {
  return snapshot.transition === "idle" && snapshot.activeAccountId
    ? { accountId: snapshot.activeAccountId, generation: snapshot.sessionGeneration }
    : null;
}

export function bindUserPreferencesSession(owner: UserPreferencesStore, core: Required<PreferenceSessionSource>) {
  const sync = () => owner.setSession(preferenceSessionFromSnapshot(core.getSnapshot()));
  const unsubscribe = core.subscribe(sync);
  sync();
  return () => {
    unsubscribe();
    owner.setSession(null);
  };
}
