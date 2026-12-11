import { patch, selectById } from "database/dbSlice";
import { formatLocalIso } from "core/dateDisplay";
import type { RootState } from "app/store";
import type { DialogConfig, ReferenceItem } from "app-contracts/types";
import { getActiveDialogKey } from "../dialogRuntimeStore";

export const setDialogExtraReferencesAction = async (
  extraReferences: ReferenceItem[],
  thunkApi: any,
  dialogKey?: string,
) => {
  const { dispatch, getState } = thunkApi;
  const state = getState() as RootState;
  const currentDialogKey = dialogKey === undefined ? getActiveDialogKey() : dialogKey;

  if (!currentDialogKey) {
    throw new Error("No current dialog selected");
  }

  const dialogConfig = selectById(
    state,
    currentDialogKey,
  ) as DialogConfig | undefined;
  
  if (!dialogConfig) {
    throw new Error("Dialog configuration not found");
  }

  return await dispatch(
    patch({
      dbKey: currentDialogKey,
      changes: {
        extraReferences: extraReferences ?? [],
        updatedAt: formatLocalIso(new Date()),
      },
    }),
  ).unwrap();
};
