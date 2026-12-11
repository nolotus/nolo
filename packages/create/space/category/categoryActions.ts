// store/space/actions/categoryActions.ts

import { createPlainAsyncThunk as createAsyncThunk } from "core/plainAsyncThunk";
import { ulid } from "ulid";
import type { Category, Contents, SpaceContent, SpaceData, ULID } from "app-contracts/types";
import { selectIdentityUserId } from "identity/selectors";
import { createSpaceKey } from "create/space/spaceKeys";
import * as dbSlice from "database/dbSlice";
import { MAX_DB_MUTATE_OPS, mutateDbOps, spCatKey } from "../dbMutateClient";
import { isRemoteAccountSpace, syncLocalSpaceEntityCache as syncLocalSpaceCache } from "../spaceRemoteSync";
import { UNCATEGORIZED_ID } from "../constants";
import { checkSpaceMembership } from "../utils/permissions";
// Wave D: currentSpaceId/currentSpace 已剥至 module store。
import {
  getCurrentSpaceId,
  getCurrentSpaceIdRaw,
  getCurrentSpaceRaw,
  updateCurrentSpaceIfMatch,
} from "../spaceCurrentStore";
import {
  normalizeCollapsedCategories,
  writeStoredCollapsedCategories,
} from "../spaceCollapsedState";
// Wave A: collapsedCategories 已剥至 module store。
import {
  DEFAULT_COLLAPSED_CATEGORIES,
  getCollapsedCategories,
  setCollapsedCategories as setCollapsedCategoriesUi,
  toggleCategoryCollapse as toggleCategoryCollapseUi,
  expandCategoryInCollapsed,
} from "../spaceUiStore";

/** 共享 fulfilled 副作用：payload 属于当前空间时同步 currentSpace。 */
const syncCurrentSpace = (spaceId: string, updatedSpaceData: any): void => {
  if (getCurrentSpaceIdRaw() === spaceId) {
    updateCurrentSpaceIfMatch(spaceId, updatedSpaceData);
  }
};


  /**
   * 批量切换所有分类的折叠状态，并持久化到本地
   */
export const setAllCategoriesCollapsed = createAsyncThunk(
  "space/setAllCategoriesCollapsed",
    async (
      input: { spaceId?: string; collapsed: boolean },
      thunkAPI: any
    ): Promise<Record<string, boolean>> => {
    try {
        const { getState } = thunkAPI;
        const rootState = getState();

        // 优先使用传入的 spaceId，否则获取当前活动空间
        const spaceId = input.spaceId || getCurrentSpaceId();
        if (!spaceId) throw new Error("无法切换折叠状态：没有活动的空间。");

        // 获取当前空间的所有分类 ID
        // Wave D: currentSpace 已剥至 module store
        const currentSpace = getCurrentSpaceRaw();
        const categoryIds = currentSpace?.categories
          ? Object.keys(currentSpace.categories)
          : [];
        // 始终包含“未分类”
        categoryIds.push(UNCATEGORIZED_ID);

        // 构造新的折叠状态映射
        const collapsedCategories: Record<string, boolean> = {};
        categoryIds.forEach((id) => {
          collapsedCategories[id] = input.collapsed;
        });

        if (typeof window !== "undefined") {
          writeStoredCollapsedCategories(
            spaceId,
            collapsedCategories,
            window.localStorage,
          );
        }

        // Wave A: 直接写 module store，传入 thunk 构造的完整 map
        // （setAllCategoriesCollapsedUi 只遍历已有 keys，会漏新分类，
        // 所以用 setCollapsedCategoriesUi 传完整 map）
        setCollapsedCategoriesUi(collapsedCategories, spaceId);

    return collapsedCategories;
    } catch (error) {
      console.error("批量切换分类折叠状态失败:", (error as { message?: string } | undefined)?.message);
      throw error;
    }
    }
);

  /**
   * 切换单个分类的折叠状态，并持久化存储。
   * 直接使用当前激活的 spaceId，无需外部传入。
   */
export const toggleCategoryCollapse = createAsyncThunk(
  "space/toggleCategoryCollapse",
    async (
      input: { categoryId: string },
      thunkAPI: any
    ): Promise<Record<string, boolean>> => {
    try {
        const { getState } = thunkAPI;
        const { categoryId } = input;
        const rootState = getState();

        // 获取当前空间 ID
        const spaceId = getCurrentSpaceId();
        if (!spaceId) throw new Error("无法切换折叠状态：没有活动的空间。");
        if (!categoryId) throw new Error("无效的分类ID。");

        // 计算新的折叠状态（Wave A: 从 module store 读）
        const defaultCollapsed =
          DEFAULT_COLLAPSED_CATEGORIES[categoryId] ?? true;
        const currentCollapsedCategories = getCollapsedCategories();
        const isCurrentlyCollapsed =
          currentCollapsedCategories[categoryId] ?? defaultCollapsed;
        const newCollapsedState = !isCurrentlyCollapsed;
        const collapsedCategories = {
          ...currentCollapsedCategories,
          [categoryId]: newCollapsedState,
        };

        if (typeof window !== "undefined") {
          writeStoredCollapsedCategories(
            spaceId,
            collapsedCategories,
            window.localStorage,
          );
        }

        // Wave A: 直接写 module store
        toggleCategoryCollapseUi(categoryId);

    return collapsedCategories;
    } catch (error) {
      console.error("切换分类折叠状态失败:", (error as { message?: string } | undefined)?.message);
      throw error;
    }
    }
);

  /**
   * 添加新分类
   */

export const addCategory = createAsyncThunk(
  "space/addCategory",
    async (
      input: {
        spaceId?: string;
        name: string;
        categoryId?: string;
        order?: number;
      },
      thunkAPI: any
    ): Promise<{ spaceId: ULID; updatedSpaceData: SpaceData; newCategoryId: string; collapsedCategories: Record<string, boolean> }> => {
      const { spaceId: inputSpaceId, name, categoryId, order } = input;
      const { dispatch, getState } = thunkAPI;
      const rootState = getState();

      const spaceId = inputSpaceId || getCurrentSpaceId();
      if (!spaceId) {
        throw new Error("无法添加分类：未选择当前空间且未提供空间 ID。");
      }
      const currentUserId = selectIdentityUserId(rootState);
      if (!currentUserId) throw new Error("User is not logged in.");

      if (!name.trim()) {
        throw new Error("无效的分类名称。");
      }

      const spaceKey = createSpaceKey.space(spaceId);
      const spaceData: SpaceData = await dispatch(dbSlice.read({
        dbKey: spaceKey
      })).unwrap();
      checkSpaceMembership(spaceData, currentUserId);

      const newCategoryId = categoryId || ulid();
      if (spaceData.categories?.[newCategoryId]) {
        throw new Error(`分类 ID "${newCategoryId}" 已存在。`);
      }

      const existingValidCategories = spaceData.categories
        ? Object.values(spaceData.categories).filter(Boolean)
        : [];
      const finalOrder =
        typeof order === "number" ? order : existingValidCategories.length;

      const nowISO = new Date().toISOString();
      const newCategory: Category = {
        name: name.trim(),
        order: finalOrder,
        updatedAt: nowISO,
      };

      let updatedSpaceData: SpaceData;
      if (isRemoteAccountSpace(spaceData, rootState)) {
        const res = await mutateDbOps(rootState, [
          {
            op: "put",
            key: spCatKey(spaceId, newCategoryId),
            value: { name: name.trim(), order: finalOrder },
          },
        ]);
        const effectiveUpdatedAt = res?.applied?.[0]?.updatedAt ?? Date.now();
        const effectiveCat: Category = {
          name: newCategory.name,
          order: finalOrder,
          updatedAt: effectiveUpdatedAt as unknown as string,
        };
        updatedSpaceData = await syncLocalSpaceCache(thunkAPI, spaceKey, {
          ...spaceData,
          categories: {
            ...(spaceData.categories ?? {}),
            [newCategoryId]: effectiveCat,
          },
          updatedAt: effectiveUpdatedAt,
        });
      } else {
        updatedSpaceData = await dispatch(
          dbSlice.patch({
            dbKey: spaceKey,
            changes: {
              categories: { [newCategoryId]: newCategory },
              updatedAt: nowISO,
            },
          })
        ).unwrap();
      }

      // New categories default expanded. Seed both module store (Wave A) and
      // localStorage so changeSpace / hard reload cannot re-apply the
      // "unregistered regular category = collapsed" fallback.
      const currentCollapsedCategories = getCollapsedCategories();
      const collapsedCategories = {
        ...currentCollapsedCategories,
        [newCategoryId]: false,
      };
      if (typeof window !== "undefined") {
        writeStoredCollapsedCategories(
          spaceId,
          collapsedCategories,
          window.localStorage,
        );
      }
      // Wave A: 直接展开新分类
      expandCategoryInCollapsed(newCategoryId, spaceId);

      syncCurrentSpace(spaceId, updatedSpaceData);
      return { spaceId, updatedSpaceData, newCategoryId, collapsedCategories };
    }
);

  /**
    * 删除单个分类
    */
export const deleteCategory = createAsyncThunk(
  "space/deleteCategory",
    async (
      input: { categoryId: string; spaceId: ULID },
      thunkAPI: any
    ): Promise<{
      spaceId: ULID;
      updatedSpaceData: SpaceData;
      collapsedCategories: Record<string, boolean>;
    }> => {
      const { categoryId, spaceId } = input;
      const { dispatch, getState } = thunkAPI;
      const rootState = getState();
      const currentUserId = selectIdentityUserId(rootState);

      if (!currentUserId) throw new Error("User is not logged in.");
      if (!categoryId.trim()) throw new Error("无效的 categoryId。");

      const spaceKey = createSpaceKey.space(spaceId);
      const spaceData: SpaceData = await dispatch(dbSlice.read({
        dbKey: spaceKey
      })).unwrap();
      checkSpaceMembership(spaceData, currentUserId);

      if (!spaceData?.categories?.[categoryId]) {
        throw new Error("指定的分类不存在或已被删除。");
      }

      const nowISO = new Date().toISOString();
      const changes: Partial<
        Pick<SpaceData, "categories" | "contents" | "updatedAt">
      > = {
        categories: { [categoryId]: null },
        updatedAt: nowISO as unknown as number,
      };

      if (spaceData.contents) {
        const contentsPatch: Record<string, Partial<SpaceContent> | null> = {};
        let contentsChanged = false;
        for (const key in spaceData.contents) {
          if (spaceData.contents[key]?.categoryId === categoryId) {
            contentsPatch[key] = {
              categoryId: null,
              updatedAt: nowISO as unknown as number,
            };
            contentsChanged = true;
          }
        }
        if (contentsChanged) changes.contents = contentsPatch as Contents;
      }

      let updatedSpaceData: SpaceData;
      if (isRemoteAccountSpace(spaceData, rootState)) {
        const res = await mutateDbOps(rootState, [
          { op: "tombstone", key: spCatKey(spaceId, categoryId) },
        ]);
        const effectiveUpdatedAt = res?.applied?.[0]?.updatedAt ?? Date.now();
        const nextCategories = { ...(spaceData.categories ?? {}) };
        delete nextCategories[categoryId];
        let nextContents = spaceData.contents;
        if (spaceData.contents) {
          const updatedContents: Record<string, any> = { ...spaceData.contents };
          let touched = false;
          for (const key in updatedContents) {
            if (updatedContents[key]?.categoryId === categoryId) {
              const copy = { ...updatedContents[key], updatedAt: effectiveUpdatedAt };
              delete copy.categoryId;
              updatedContents[key] = copy;
              touched = true;
            }
          }
          if (touched) nextContents = updatedContents as Contents;
        }
        updatedSpaceData = await syncLocalSpaceCache(thunkAPI, spaceKey, {
          ...spaceData,
          categories: nextCategories,
          ...(nextContents !== undefined ? { contents: nextContents } : {}),
          updatedAt: effectiveUpdatedAt,
        });
      } else {
        updatedSpaceData = await dispatch(
          dbSlice.patch({ dbKey: spaceKey, changes })
        ).unwrap();
      }

      // Wave A: 从 module store 读，删后写回 module store + localStorage
      const collapsedCategories = { ...getCollapsedCategories() };
      delete collapsedCategories[categoryId];
      setCollapsedCategoriesUi(collapsedCategories, spaceId);
      if (typeof window !== "undefined") {
        writeStoredCollapsedCategories(
          spaceId,
          collapsedCategories,
          window.localStorage,
        );
      }

      syncCurrentSpace(spaceId, updatedSpaceData);
      return { spaceId, updatedSpaceData, collapsedCategories };
    }
);

  /**
   * 修改分类名称
   */
export const updateCategoryName = createAsyncThunk(
  "space/updateCategoryName",
    async (
      input: { spaceId: ULID; categoryId: string; name: string },
      thunkAPI: any
    ): Promise<{ spaceId: ULID; updatedSpaceData: SpaceData }> => {
      const { spaceId, categoryId, name } = input;
      const { dispatch, getState } = thunkAPI;
      const currentUserId = selectIdentityUserId(getState());

      if (!currentUserId) throw new Error("User is not logged in.");
      if (!categoryId.trim()) throw new Error("无效的 categoryId。");
      const trimmedName = name.trim();
      if (!trimmedName) throw new Error("分类名称不能为空或仅包含空格。");

      const spaceKey = createSpaceKey.space(spaceId);
      const spaceData: SpaceData = await dispatch(dbSlice.read({
        dbKey: spaceKey
      })).unwrap();
      checkSpaceMembership(spaceData, currentUserId);

      const existingCategory = spaceData.categories?.[categoryId];
      if (!existingCategory) {
        throw new Error("指定的分类不存在。");
      }

      const nowISO = new Date().toISOString();
      const nextCategory: Category = {
        ...existingCategory,
        name: trimmedName,
        updatedAt: nowISO,
      };
      const changes = {
        categories: {
          [categoryId]: nextCategory,
        },
        updatedAt: nowISO,
      };

      let updatedSpaceData: SpaceData;
      const rootState = getState();
      if (isRemoteAccountSpace(spaceData, rootState)) {
        const res = await mutateDbOps(rootState, [
          {
            op: "patch",
            key: spCatKey(spaceId, categoryId),
            value: { name: trimmedName },
          },
        ]);
        const effectiveUpdatedAt = res?.applied?.[0]?.updatedAt ?? Date.now();
        const effectiveCat: Category = {
          ...nextCategory,
          name: trimmedName,
          updatedAt: effectiveUpdatedAt as unknown as string,
        };
        updatedSpaceData = await syncLocalSpaceCache(thunkAPI, spaceKey, {
          ...spaceData,
          categories: {
            ...(spaceData.categories ?? {}),
            [categoryId]: effectiveCat,
          },
          updatedAt: effectiveUpdatedAt,
        });
      } else {
        updatedSpaceData = await dispatch(
          dbSlice.patch({ dbKey: spaceKey, changes })
        ).unwrap();
      }

      syncCurrentSpace(spaceId, updatedSpaceData);
      return { spaceId, updatedSpaceData };
    }
);

  /**
   * 重新排序分类
   */
export const reorderCategories = createAsyncThunk(
  "space/reorderCategories",
    async (
      input: { spaceId: ULID; sortedCategoryIds: string[] },
      thunkAPI: any
    ): Promise<{ spaceId: ULID; updatedSpaceData: SpaceData }> => {
      const { spaceId, sortedCategoryIds } = input;
      const { dispatch, getState } = thunkAPI;
      const stateRoot = getState();

      const currentUserId = selectIdentityUserId(stateRoot);
      if (!currentUserId) {
        throw new Error("User is not logged in.");
      }
      if (!Array.isArray(sortedCategoryIds)) {
        throw new Error(
          "Invalid sortedCategoryIds provided: must be an array."
        );
      }

      const spaceKey = createSpaceKey.space(spaceId);
      const spaceData: SpaceData = await dispatch(dbSlice.read({
        dbKey: spaceKey
      })).unwrap();
      checkSpaceMembership(spaceData, currentUserId);

      if (
        !spaceData.categories ||
        Object.keys(spaceData.categories).length === 0
      ) {
        return { spaceId, updatedSpaceData: spaceData };
      }

      const nowISO = new Date().toISOString();
      const currentCategories = spaceData.categories;
      const updatedCategoriesChanges: Record<string, Category | null> = {};
      let hasValidChanges = false;

      sortedCategoryIds.forEach((catId, index) => {
        const existingCategory = currentCategories[catId];
        if (existingCategory) {
          updatedCategoriesChanges[catId] = {
            ...existingCategory,
            order: index,
            updatedAt: nowISO,
          };
          if (existingCategory.order !== index) {
            hasValidChanges = true;
          }
        }
      });

      if (!hasValidChanges) {
        return { spaceId, updatedSpaceData: spaceData };
      }

      const changes = {
        categories: updatedCategoriesChanges,
        updatedAt: nowISO,
      };

      let updatedSpaceData: SpaceData;
      if (isRemoteAccountSpace(spaceData, stateRoot)) {
        const changedCats = Object.entries(updatedCategoriesChanges).filter(
          ([catId, cat]) => cat && currentCategories[catId]?.order !== cat.order,
        );
        if (changedCats.length === 0) {
          return { spaceId, updatedSpaceData: spaceData };
        }
        // Single atomic C1+ batch when <= MAX_DB_MUTATE_OPS; chunked sequentially if > 100.
        const nowMs = Date.now();
        const mergedCategories: Record<string, Category | null> = { ...currentCategories };
        let maxUpdatedAt = 0;
        let committedCount = 0;
        try {
          for (let offset = 0; offset < changedCats.length; offset += MAX_DB_MUTATE_OPS) {
            const chunk = changedCats.slice(offset, offset + MAX_DB_MUTATE_OPS);
            const res = await mutateDbOps(
              stateRoot,
              chunk.map(([catId, cat]) => ({
                op: "patch" as const,
                key: spCatKey(spaceId, catId),
                value: { order: cat!.order },
              })),
            );
            const appliedByKey = new Map(
              (res?.applied ?? []).map((item) => [item.key, item.updatedAt]),
            );
            for (const [catId, cat] of chunk) {
              const serverTs = appliedByKey.get(spCatKey(spaceId, catId));
              const ts = typeof serverTs === "number" ? serverTs : nowMs;
              if (ts > maxUpdatedAt) maxUpdatedAt = ts;
              mergedCategories[catId] = {
                ...currentCategories[catId]!,
                order: cat!.order,
                updatedAt: ts as unknown as string,
              };
            }
            committedCount += chunk.length;
          }
        } catch (err) {
          if (committedCount > 0) {
            const partialSpace = await syncLocalSpaceCache(thunkAPI, spaceKey, {
              ...spaceData,
              categories: mergedCategories,
              updatedAt: maxUpdatedAt || nowMs,
            });
            syncCurrentSpace(spaceId, partialSpace);
          }
          throw err;
        }
        updatedSpaceData = await syncLocalSpaceCache(thunkAPI, spaceKey, {
          ...spaceData,
          categories: mergedCategories,
          updatedAt: maxUpdatedAt || nowMs,
        });
      } else {
        updatedSpaceData = await dispatch(
          dbSlice.patch({ dbKey: spaceKey, changes })
        ).unwrap();
      }

      syncCurrentSpace(spaceId, updatedSpaceData);
      return { spaceId, updatedSpaceData };
    }
);
