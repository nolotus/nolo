import type { DialogConfig } from "app-contracts/types";

import { safeNonNegativeFinite } from "./dialogNumberUtils";
import type { TokenStats } from "./dialogSlice";

export const mergeDialogTokenStats = (
  dialogConfig: DialogConfig | null,
  runtimeTokens: TokenStats
): TokenStats => ({
  inputTokens:
    safeNonNegativeFinite(dialogConfig?.inputTokens) +
    safeNonNegativeFinite(runtimeTokens.inputTokens),
  outputTokens:
    safeNonNegativeFinite(dialogConfig?.outputTokens) +
    safeNonNegativeFinite(runtimeTokens.outputTokens),
  totalCost:
    safeNonNegativeFinite(dialogConfig?.totalCost) +
    safeNonNegativeFinite(runtimeTokens.totalCost),
});
