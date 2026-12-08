import { patch, selectById } from "database/dbSlice";
import { formatLocalIso } from "core/dateDisplay";
import type { RootState } from "app/store";
import type { DialogConfig } from "app-contracts/types";
import {
  getPrimaryDialogAgentId,
  replacePrimaryDialogAgentId,
} from "../dialogAgents";
import { cleanupCliSessionForDialog } from "./cleanupCliSession";
import { getActiveDialogKey } from "../dialogRuntimeStore";

export const setPrimaryDialogAgentAction = async (
  agentId: string,
  thunkApi: any,
) => {
  const { dispatch, getState } = thunkApi;
  const state = getState() as RootState;
  const currentDialogKey = getActiveDialogKey();

  if (!currentDialogKey) {
    throw new Error("No current dialog selected");
  }

  if (typeof agentId !== "string") {
    throw new Error("No valid agent ID provided");
  }

  const dialogConfig = selectById(
    state,
    currentDialogKey,
  ) as DialogConfig | undefined;
  if (!dialogConfig) {
    throw new Error("Dialog configuration not found");
  }

  const currentPrimaryAgentId = getPrimaryDialogAgentId(dialogConfig);
  if (currentPrimaryAgentId && currentPrimaryAgentId !== agentId) {
    await cleanupCliSessionForDialog({ dispatch, getState }, dialogConfig);
  }

  const changes = agentId
    ? {
        agentMode: "fixed" as const,
        primaryAgentKey: agentId,
        agentKeys: replacePrimaryDialogAgentId(
          dialogConfig.agentKeys || [],
          agentId,
        ),
        updatedAt: formatLocalIso(new Date()),
      }
    : {
        agentMode: "auto" as const,
        primaryAgentKey: undefined,
        agentKeys: [],
        updatedAt: formatLocalIso(new Date()),
      };

  return await dispatch(
    patch({
      dbKey: currentDialogKey,
      changes,
    }),
  ).unwrap();
};
