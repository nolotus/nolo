import { useUserPreference, type EditorPreferences } from "./userPreferencesStore";

/** The editor page reads the shared immutable snapshot; narrow consumers select a field. */
export function useEditorPreferences(): EditorPreferences {
  return useUserPreference((value) => value);
}
