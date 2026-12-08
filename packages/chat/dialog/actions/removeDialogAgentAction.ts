import { patch, selectById } from "database/dbSlice";
import { formatLocalIso } from "core/dateDisplay";
import type { RootState } from "app/store";
import type { DialogConfig } from "app-contracts/types";
import {
  getPrimaryDialogAgentId,
  removeDialogAgentId,
} from "../dialogAgents";
import { cleanupCliSessionForDialog } from "./cleanupCliSession";
import { getActiveDialogKey } from "../dialogRuntimeStore";

export const removeDialogAgentAction = async (
  agentId: string,
  thunkApi: any,
) => {
  const { dispatch, getState } = thunkApi;
  const state = getState() as RootState;
  const currentDialogKey = getActiveDialogKey();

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

  if (getPrimaryDialogAgentId(dialogConfig) === agentId) {
    await cleanupCliSessionForDialog({ dispatch, getState }, dialogConfig);
  }

  return await dispatch(
    patch({
      dbKey: currentDialogKey,
      changes: {
        agentKeys: removeDialogAgentId(dialogConfig.agentKeys || [], agentId),
        updatedAt: formatLocalIso(new Date()),
      },
    }),
  ).unwrap();
};
