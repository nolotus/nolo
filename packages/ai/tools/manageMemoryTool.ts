import { queryMemoryFunc } from "./queryMemoryTool";
import { rememberMemoryFunc } from "./rememberMemoryTool";
import { deleteMemoryFunc } from "./deleteMemoryTool";
import type { MemoryToolExecutionContext } from "./memoryToolContext";
import {
  MANAGE_MEMORY_ACTIONS,
  manageMemoryFunctionSchema,
  type ManageMemoryAction,
} from "./manageMemoryToolSchema";

export { manageMemoryFunctionSchema };

export async function manageMemoryFunc(
  args: Record<string, any>,
  thunkApi: any,
  context?: MemoryToolExecutionContext,
): Promise<{ rawData: unknown; displayData: string }> {
  const action = typeof args?.action === "string" ? args.action.trim() : "";
  if (!MANAGE_MEMORY_ACTIONS.includes(action as ManageMemoryAction)) {
    throw new Error(
      `manageMemory requires valid action (query|remember|delete); got "${action}"`,
    );
  }
  switch (action as ManageMemoryAction) {
    case "query":
      return queryMemoryFunc(args as any, thunkApi, context);
    case "remember":
      return rememberMemoryFunc(args as any, thunkApi, context);
    case "delete":
      return deleteMemoryFunc(args as any, thunkApi);
  }
}
