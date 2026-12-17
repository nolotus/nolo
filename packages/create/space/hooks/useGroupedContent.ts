// 文件路径: src/hooks/useGroupedContent.ts
import React, { useMemo } from "react";
import { Contents } from "app-contracts/types";
import { Category } from "app-contracts/types";
import { Categories } from "app-contracts/types";
import { SpaceContent, SpaceData } from "app-contracts/types";
import { pinnedFirst } from "app/utils/myContentItems";
import { isSafeCategoryKey } from "../spaceCollapsedState";

interface ProcessedCategoryItem {
  id: string;
  name: string;
  order: number;
  updatedAt: number;
}

interface GroupedContentResult {
  groupedData: {
    categorized: Record<string, SpaceContent[]>;
    uncategorized: SpaceContent[];
  };
  sortedCategories: ProcessedCategoryItem[];
}

const toSortableTimestamp = (value: unknown): number => {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : 0;
  }
  if (typeof value === "string" || value instanceof Date) {
    const ms = new Date(value).getTime();
    return Number.isFinite(ms) ? ms : 0;
  }
  return 0;
};

export function filterAndSortContentItems(
  contents: Contents | null | undefined
): SpaceContent[] {
  if (!contents) return [];
  return Object.values(contents)
    .filter((item): item is SpaceContent => item !== null)
    .sort((a, b) => {
      const pinDiff = pinnedFirst(a, b);
      const timeA = toSortableTimestamp(a.updatedAt);
      const timeB = toSortableTimestamp(b.updatedAt);
      return (
        pinDiff ||
        timeB - timeA ||
        (a.contentKey ?? "").localeCompare(b.contentKey ?? "")
      );
    });
}

function getValidCategoriesMap(
  categories: Categories | null | undefined
): Record<string, Category> {
  const validCategoriesMap: Record<string, Category> = {};
  if (!categories) return validCategoriesMap;
  for (const categoryId in categories) {
    if (
      isSafeCategoryKey(categoryId) &&
      Object.prototype.hasOwnProperty.call(categories, categoryId) &&
      categories[categoryId] !== null
    ) {
      validCategoriesMap[categoryId] = categories[categoryId] as Category;
    }
  }
  return validCategoriesMap;
}

function isItemCategorized(
  item: SpaceContent,
  validCategoriesMap: Record<string, Category>
): boolean {
  return (
    typeof item.categoryId === "string" &&
    isSafeCategoryKey(item.categoryId) &&
    Object.prototype.hasOwnProperty.call(validCategoriesMap, item.categoryId)
  );
}

function groupContentItems(
  sortedContent: SpaceContent[],
  validCategoriesMap: Record<string, Category>
): GroupedContentResult["groupedData"] {
  const categorized: Record<string, SpaceContent[]> = {};
  const uncategorized: SpaceContent[] = [];
  Object.keys(validCategoriesMap).forEach((categoryId) => {
    categorized[categoryId] = [];
  });
  sortedContent.forEach((item) => {
    if (isItemCategorized(item, validCategoriesMap)) {
      categorized[item.categoryId!].push(item); // 使用 push 替代 unshift
    } else {
      uncategorized.push(item); // 使用 push 替代 unshift
    }
  });
  // 反转数组以保持最新在前
  // Object.values(categorized).forEach((arr) => arr.reverse());
  // uncategorized.reverse();
  return { categorized, uncategorized };
}

function sortValidCategories(
  validCategoriesMap: Record<string, Category>
): ProcessedCategoryItem[] {
  return Object.entries(validCategoriesMap)
    .map(
      ([id, categoryData]): ProcessedCategoryItem => ({
        id,
        name: categoryData.name,
        order: Number(categoryData.order) || 0,
        updatedAt: Number(categoryData.updatedAt) || 0,
      })
    )
    .sort((a, b) => a.order - b.order);
}

const DEFAULT_RESULT: GroupedContentResult = {
  groupedData: { categorized: {}, uncategorized: [] },
  sortedCategories: [],
};

export function groupSpaceContent(space: SpaceData | null): GroupedContentResult {
  if (!space) return DEFAULT_RESULT;
  const rawContents = space.contents;
  const rawCategories = space.categories;
  const sortedContent = filterAndSortContentItems(rawContents);
  const validCategoriesMap = getValidCategoriesMap(rawCategories);
  const groupedData = groupContentItems(sortedContent, validCategoriesMap);
  const sortedCategories = sortValidCategories(validCategoriesMap);
  return { groupedData, sortedCategories };
}

export const useGroupedContent = (
  space: SpaceData | null
): GroupedContentResult => {
  return useMemo((): GroupedContentResult => groupSpaceContent(space), [space]);
};
