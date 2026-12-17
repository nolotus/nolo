import { selectAllMsgs } from "chat/messages/storeMessage";
import { createPlainAsyncThunk as createAsyncThunk } from "core/plainAsyncThunk";
import { extractCustomId } from "core/prefix";
import { DialogConfig } from "app-contracts/types";
import { selectById } from "database/dbSlice";
import { getActiveDialogAgentId } from "../dialogAgents";
import { createDialog } from "../dialogSlice";
import { updateDialogSummaryAction } from "./updateDialogSummaryAction";


export const runCompactDialogAndForkAction = async (
  args: { dialogKey: string },
  thunkApi: any
) => {
  const { dispatch, getState } = thunkApi;
  const state = getState();
  const dialogKey = args.dialogKey;
  const dialogId = extractCustomId(dialogKey);
  const dialogConfig = selectById(state, dialogKey) as DialogConfig | null;
  const preFetchedMessages = selectAllMsgs(state, dialogId);

  const nextAgentKey = getActiveDialogAgentId(dialogConfig);
  if (!nextAgentKey) {
    throw new Error("Cannot compact a dialog without a primary agent.");
  }

  const summaryResult = await updateDialogSummaryAction(
    { dialogKey, preFetchedMessages, force: true, reason: "manual" },
    thunkApi
  );

  if (thunkApi.signal?.aborted || summaryResult?.kind === "cancelled") throw new DOMException("Compact cancelled", "AbortError");

  return dispatch(
    createDialog({
      agentKeys: [nextAgentKey],
      category: dialogConfig?.category,
      spaceId: dialogConfig?.spaceId,
      inheritFromDialogKey: dialogKey,
      skipGreeting: true,
    })
  ).unwrap();
};

export const compactDialogAndForkAction = createAsyncThunk(
  "dialog/compactDialogAndFork",
  runCompactDialogAndForkAction
);
