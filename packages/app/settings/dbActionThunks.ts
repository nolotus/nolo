import * as databaseDbActionThunks from "database/dbActionThunks";
import type { persistSettingsRecord } from "./settingThunks";

const getDefaultSettingDbActionThunks = () => ({
  readAndWait: databaseDbActionThunks.readAndWait,
  patch: databaseDbActionThunks.patch,
  write: databaseDbActionThunks.write,
});

type SettingDbActionThunks = ReturnType<typeof getDefaultSettingDbActionThunks> & {
  persistSettingsRecord?: typeof persistSettingsRecord;
};

const settingDbActionThunksOverrideKey = Symbol.for(
  "bun-nolo.app.settings.dbActionThunksOverride"
);

export const getSettingDbActionThunks = (): SettingDbActionThunks => {
  const globalOverride = (globalThis as Record<PropertyKey, unknown>)[
    settingDbActionThunksOverrideKey
  ];
  return (
    (globalOverride as SettingDbActionThunks | undefined) ??
    getDefaultSettingDbActionThunks()
  );
};

export const setSettingDbActionThunksForTests = (
  override: SettingDbActionThunks | null
) => {
  if (override) {
    (globalThis as Record<PropertyKey, unknown>)[settingDbActionThunksOverrideKey] = override;
    return;
  }
  delete (globalThis as Record<PropertyKey, unknown>)[settingDbActionThunksOverrideKey];
};
