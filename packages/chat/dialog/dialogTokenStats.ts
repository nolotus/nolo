import type { DialogConfig } from "app-contracts/types";

import type { TokenStats } from "./dialogSlice";

const safeNonNegative = (value: number | undefined): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

export const mergeDialogTokenStats = (
  dialogConfig: DialogConfig | null,
  runtimeTokens: TokenStats
): TokenStats => ({
  inputTokens: safeNonNegative(dialogConfig?.inputTokens) + safeNonNegative(runtimeTokens.inputTokens),
  outputTokens: safeNonNegative(dialogConfig?.outputTokens) + safeNonNegative(runtimeTokens.outputTokens),
  totalCost: safeNonNegative(dialogConfig?.totalCost) + safeNonNegative(runtimeTokens.totalCost),
});
