// File: create/space/spaceUiStore.ts
// Module store for space UI state: collapsedCategories.
// View mode and current-space selection live in spaceCurrentStore.ts.
//
// Pattern: version counter + useSyncExternalStore for React consumers;
// mutator/getter functions for non-React callers (thunks, tools);
// per-space collapsedCategories (delegated to spaceCollapsedState.ts).

import { useSyncExternalStore } from "react";

import { UNCATEGORIZED_ID } from "./constants";
import { createVersionedSignal } from "./createVersionedSignal";
import {
  isSafeCategoryKey,
  normalizeCollapsedCategories,
  readStoredCollapsedCategories,
  writeStoredCollapsedCategories,
} from "./spaceCollapsedState";

/**
 * 折叠态隐式默认:当 collapsedCategories map 里没有某个 categoryId 时,
 * 用这份常量作为回退。UNCATEGORIZED 系统桶默认展开,普通分类默认折叠。
 * 任何"创建新分类"的 reducer 必须显式把 [newCategoryId]: false 写入 map,
 * 此常量只用于"未登记"场景的回退(用户从未 toggle 过的 id)。
 */
export const DEFAULT_COLLAPSED_CATEGORIES: Record<string, boolean> = {
  [UNCATEGORIZED_ID]: false,
};

export interface SpaceUiState {
  collapsedCategories: Record<string, boolean>;
  /** 当前 collapsedCategories 所属的 spaceId,用于判断是否需要重新加载。 */
  collapsedCategoriesSpaceId: string | null;
}

const createInitialState = (): SpaceUiState => ({
  collapsedCategories: {},
  collapsedCategoriesSpaceId: null,
});

let state: SpaceUiState = createInitialState();
const { notify, subscribe, getSnapshot } = createVersionedSignal();

// ===== getters (non-React callers) =====

export function getCollapsedCategories(): Readonly<Record<string, boolean>> {
  return state.collapsedCategories;
}

export function getIsCategoryCollapsed(categoryId: string): boolean {
  if (!isSafeCategoryKey(categoryId)) return true;
  if (Object.hasOwn(state.collapsedCategories, categoryId)) {
    return state.collapsedCategories[categoryId];
  }
  if (Object.hasOwn(DEFAULT_COLLAPSED_CATEGORIES, categoryId)) {
    return DEFAULT_COLLAPSED_CATEGORIES[categoryId];
  }
  return true;
}

// ===== mutators =====

export function setCollapsedCategories(
  categories: Record<string, boolean>,
  spaceId: string | null,
): void {
  state = {
    ...state,
    collapsedCategories: normalizeCollapsedCategories(categories),
    collapsedCategoriesSpaceId: spaceId,
  };
  notify();
}

export function toggleCategoryCollapse(categoryId: string): void {
  if (!isSafeCategoryKey(categoryId)) return;
  const current = getIsCategoryCollapsed(categoryId);
  state = {
    ...state,
    collapsedCategories: {
      ...state.collapsedCategories,
      [categoryId]: !current,
    },
  };
  notify();
}

/**
 * 在已有 collapsedCategories 上合并展开某个分类(新增内容时自动展开)。
 * 供 contentThunks 等 thunk 在 fulfilled 后调用,替代原来直接改 Redux state。
 */
export function expandCategoryInCollapsed(
  categoryId: string,
  spaceId: string,
): void {
  if (!isSafeCategoryKey(categoryId) || categoryId === UNCATEGORIZED_ID) return;
  if (
    state.collapsedCategoriesSpaceId !== null &&
    state.collapsedCategoriesSpaceId !== spaceId
  ) {
    if (typeof window !== "undefined" && spaceId) {
      const targetStored = readStoredCollapsedCategories(spaceId, window.localStorage);
      writeStoredCollapsedCategories(
        spaceId,
        { ...targetStored, [categoryId]: false },
        window.localStorage,
      );
    }
    return;
  }
  state = {
    ...state,
    collapsedCategories: {
      ...state.collapsedCategories,
      [categoryId]: false,
    },
  };
  if (typeof window !== "undefined") {
    writeStoredCollapsedCategories(
      spaceId,
      state.collapsedCategories,
      window.localStorage,
    );
  }
  notify();
}

/**
 * 重置 space UI 状态(切换用户时调用)。
 * 重置为纯默认值，不从 localStorage 读——避免与 module store 分叉。
 */
export function resetSpaceUiState(): void {
  state = {
    collapsedCategories: {},
    collapsedCategoriesSpaceId: null,
  };
  notify();
}

// ===== React hooks =====

export function useCollapsedCategories(): Record<string, boolean> {
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return state.collapsedCategories;
}

export function useIsCategoryCollapsed(categoryId: string): boolean {
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return getIsCategoryCollapsed(categoryId);
}