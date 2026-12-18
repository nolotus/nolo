export interface SidebarDialogRowLike {
  key: string;
  updatedAt: number;
  item: {
    type?: string;
    sidebarVisibility?: "visible" | "hidden";
    parentAutomationKey?: string;
    triggerType?: string;
  };
}

/**
 * Filters headless automation dialogs (`sidebarVisibility === "hidden"`) and
 * collapses legacy per-run automation dialogs sharing the same
 * `parentAutomationKey` down to the single most recently updated representative.
 */
export function filterAndDedupeSidebarAutomationRows<T extends SidebarDialogRowLike>(
  rows: T[],
): T[] {
  const bestByAutomation = new Map<string, T>();
  const nonAutomationRows: T[] = [];

  for (const row of rows) {
    if (row.item.type === "dialog" && row.item.sidebarVisibility === "hidden") {
      continue;
    }
    const parentAutoKey =
      row.item.type === "dialog" &&
      typeof row.item.parentAutomationKey === "string" &&
      row.item.parentAutomationKey.trim().length > 0
        ? row.item.parentAutomationKey.trim()
        : null;

    if (!parentAutoKey) {
      nonAutomationRows.push(row);
      continue;
    }

    const prev = bestByAutomation.get(parentAutoKey);
    if (!prev || row.updatedAt > prev.updatedAt || (row.updatedAt === prev.updatedAt && row.key > prev.key)) {
      bestByAutomation.set(parentAutoKey, row);
    }
  }

  return [...nonAutomationRows, ...bestByAutomation.values()];
}
