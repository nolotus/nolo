import { getRuntimeServerStore } from "./storeRuntimeServer";
import type { SettingState } from "./settingTypes";

/** Apply only server-owned fields from an already normalized settings patch. */
export function updateSettingsState(getState: () => object, changes: Partial<SettingState>) {
  const owner = getRuntimeServerStore(getState);
  if (!owner) throw new Error("Settings writes require a bound runtime server store");
  owner.update({
    ...(changes.currentServer !== undefined ? { currentServer: changes.currentServer } : {}),
    ...(Object.hasOwn(changes, "userAuthorityRegistry") ? { userAuthorityRegistry: changes.userAuthorityRegistry } : {}),
  });
}
