import { useRuntimeSnapshot } from "app/stateViews/runtime";
import * as spaceAccessModule from "create/space/spaceAccess";
import { matchesTypeFilter, type SidebarTypeFilterId } from "./sidebar/SidebarTypeFilter";
import { resolveEffectiveSidebarType, readStoredSidebarType } from "./sidebar/sidebarTypeQuery";
import { isAllViewDialogImageAttachment } from "./sidebar/allViewSearch";
import { WorkDialogSpaceGroups, WorkDialogCategoryGroups } from "./WorkDialogSpaceGroups";
import { WORK_SPACE_NAME_TTL_MS, readCachedSpaceRecord, hasMultipleWorkSpaceGroups, projectWorkSpaceDirectories, collectClaimedDirectoryKeys, resolveActiveSpaceGroupId, groupWorkDialogsByCategory, areWorkSpaceRecordsEquivalent, type WorkSpaceRecord, groupWorkDialogsBySpace, canManageSpaceCategories, isSpaceManager, resolveRowOwnership, resolveContentRowCapability, type ContentRowCapability } from "./sidebar/workDialogSpaceGroups";
import { useContentOwnershipEvidence } from "./sidebar/useContentOwnershipEvidence";
import { isAgentRowUnread } from "./sidebar/agentUnread";
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  getEmptySessionTombstones,
  getSessionTombstones,
  subscribeSessionTombstones,
  subscribeUserDataUpdated,
} from "database/userDataEvents";
import { useLocation } from "app-contracts/routing";
import { pinnedFirst, toTimestamp, type MyContentListItem } from "app/utils/myContentItems";
import { parseDialogKey } from "database/dialogKey";
import { filterAndDedupeSidebarAutomationRows } from "./sidebarAutomationFilter";
import { useDialogEventTimestamps, useDialogStatuses } from "create/space/spaceDialogStore";
import { isRoutableContentActive } from "create/space/contentKeyUtils";
import { useCurrentSpaceId } from "create/space/spaceCurrentStore";
import { useAllMemberSpaces } from "create/space/spaceMembershipStore";
import { useAppDispatch, useAppSelector } from "app/store";
import { useSidebarDelete } from "./sidebar/useSidebarDelete";
import { updateContentPinned } from "create/space/content/contentThunks";
import { runPinnedToggleWithTransition } from "create/space/content/optimisticPinnedUpdate";
import { runSidebarViewTransition } from "./sidebar/sidebarViewTransitions";
import { SidebarAppDeleteDialog } from "create/space/SidebarAppDeleteDialog";
import { UnlinkContentFromSpaceDialog } from "create/space/UnlinkContentFromSpaceDialog";
import type { HomeScope } from "./homeScopeProjection";
import { normalizeSpaceId } from "./sidebar/normalizeSpaceId";
import { selectOptionalEntities } from "database/dbSlice";
import { isDeviceLocalSpaceBody, isDeviceLocalOwnerId } from "database/authority/deviceLocal";
import { createSpaceKey } from "create/space/spaceKeys";
import { isTombstoneRecord } from "database/tombstones";
import type { SpaceData } from "app-contracts/types";
import SidebarItemRow from "create/space/SidebarItemRow";
import { SidebarItemMoreMenu } from "create/space/SidebarItemMoreMenu";
import { buildQuickShortcutAction, useQuickFavorites } from "./quickFavoriteStore";
import { MenuPopover } from "render/web/ui/MenuPopover";
import { useTranslation } from "app-contracts/i18n/react";
import { canDeleteSidebarItem } from "create/space/canDeleteSidebarItem";
import { sidebarStyles } from "./sidebarStyles";
import { withLiteralClass } from "./withLiteralClass";
import { useRovingRowKeyboard } from "./sidebar/useRovingRowKeyboard";
import {
  buildWorkDialogHierarchyView,
  type WorkDialogFlatRow,
} from "./sidebar/workDialogHierarchyView";
import {
  projectWindowedEntries,
  projectWindowedSections,
  WORK_DIALOG_AUTO_LOAD_MAX_ROUNDS,
  WORK_DIALOG_RENDER_WINDOW_INITIAL,
  WORK_DIALOG_RENDER_WINDOW_STEP,
} from "./sidebar/workDialogRenderWindow";
import {
  aggregateRunningAncestors,
  collectRunningDialogKeys,
} from "./sidebar/runningDialogAggregation";

const ignoreMenuToggle = (_key: string | null): void => {};const AUTO_LOAD_MIN_INTERVAL_MS = 1000;
const EMPTY_ENTITIES: Record<string, any> = Object.freeze({});

/** 已加载条目自带的归属身份（对话 summary 的 userId / ownerUserId）。 */
const itemOwnerIdentity = (item: any): string | null => {
  const owner = typeof item?.userId === "string" ? item.userId.trim() : "";
  if (owner) return owner;
  const summaryOwner = typeof item?.ownerUserId === "string" ? item.ownerUserId.trim() : "";
  if (summaryOwner) return summaryOwner;
  const uploader = typeof item?.uploadedBy === "string" ? item.uploadedBy.trim() : "";
  return uploader || null;
};

/** 实际实体记录里的归属身份（已核实的证据；附件文件实体使用 uploadedBy）。 */
const entityOwnerIdFrom = (record: any): string | null => {
  if (!record || typeof record !== "object") return null;
  const owner = typeof record.userId === "string" ? record.userId.trim() : "";
  if (owner) return owner;
  const ownerId = typeof record.ownerId === "string" ? record.ownerId.trim() : "";
  if (ownerId) return ownerId;
  const uploader = typeof record.uploadedBy === "string" ? record.uploadedBy.trim() : "";
  return uploader || null;
};

/** 列表行来源：本地投影条目（含本人缓存与空间目录投影）。 */
type WorkRowSourceItem = MyContentListItem;

/** 置顶归属：共享摘要没有 pinned，缺失返回 undefined，由调用方决定语义。 */
const pinnedOfSourceItem = (item: WorkRowSourceItem): boolean | undefined =>
  "pinned" in item ? item.pinned : undefined;

/**
 * 菜单动作的来源服务器：只读数据自带的字段。
 * 共享摘要没有来源服务器，缺失即「未知」——绝不用当前服务器冒充，
 * 否则跨服务器的动作会落到错误的对象上。
 */
const serverOriginOfSourceItem = (item: WorkRowSourceItem | undefined): string | undefined => {
  if (!item) return undefined;
  return "serverOrigin" in item ? item.serverOrigin : undefined;
};

type DialogPages = {
  error: string | null;
  loading: boolean;
  hasMore: boolean;
  pendingSourceCount?: number;
  idlePendingSourceCount?: number;
  identityKey?: string;
  /** 游标快照：推进/耗尽时变化；缺失时展示层退回行数信号。 */
  cursorKey?: string;
  loadMore: (options?: { retryFailed?: boolean }) => Promise<void>;
};

export function WorkDialogGroupsPreview({
  items, userId, homeScope = { kind: "all" }, onSelectHomeScope, includeNonDialogs = false, typeFilter, paginationOwner = false, ownedPages, unreadAgentKeys,
}: { items: readonly MyContentListItem[]; userId: string; homeScope?: HomeScope; onSelectHomeScope?: (scope: HomeScope) => void; includeNonDialogs?: boolean; typeFilter?: SidebarTypeFilterId; paginationOwner?: boolean; ownedPages?: DialogPages; unreadAgentKeys?: Set<string> }) {
  if (!userId) return null;
  return <section aria-label="工作状态" data-hook="work-dialog-groups">
    <WorkDialogGroupsExpanded items={items} userId={userId} homeScope={homeScope} onSelectHomeScope={onSelectHomeScope} includeNonDialogs={includeNonDialogs} typeFilter={typeFilter} paginationOwner={paginationOwner} ownedPages={ownedPages} unreadAgentKeys={unreadAgentKeys} />
  </section>;
}

function WorkDialogGroupsExpanded({ items, userId, homeScope, onSelectHomeScope, includeNonDialogs, typeFilter: typeFilterProp, paginationOwner, ownedPages, unreadAgentKeys }: { items: readonly MyContentListItem[]; userId: string; homeScope: HomeScope; onSelectHomeScope?: (scope: HomeScope) => void; includeNonDialogs: boolean; typeFilter?: SidebarTypeFilterId; paginationOwner: boolean; ownedPages?: DialogPages; unreadAgentKeys?: Set<string> }) {
  const dialogEventTimestamps = useDialogEventTimestamps();
  const location = useLocation();
  // 有效类型筛选只能有一处解析：生产调用方（ChatSidebar）传入 chip 用的同一个值。
  // 无 prop 的独立渲染（测试 / 其它调用方）走同一套解析（URL 覆盖本地偏好），
  // 没有本地偏好时沿用各自历史默认（只看对话 / 不过滤）。
  // 早期实现在这里另起一套「URL 否则 includeNonDialogs ? all : dialog」，
  // 详情页 URL 归一化丢掉 sidebarType 后列表回落到 all，与 chip 的本地偏好分叉。
  const legacyDefaultTypeFilter: SidebarTypeFilterId = includeNonDialogs ? "all" : "dialog";
  const typeFilter = typeFilterProp ??
    resolveEffectiveSidebarType(location.search, readStoredSidebarType(userId) ?? legacyDefaultTypeFilter);
  const currentSpaceId = useCurrentSpaceId();
  const runtime = useRuntimeSnapshot();
  const memberSpaces = useAllMemberSpaces();
  const sessionTombstones = useSyncExternalStore(
    subscribeSessionTombstones,
    getSessionTombstones,
    getEmptySessionTombstones,
  );
  const quickFavorites = useQuickFavorites(userId);
  const dbEntities = useAppSelector((state: any) => {
    if (state?.db) return selectOptionalEntities(state) ?? EMPTY_ENTITIES;
    return state?.entities ?? EMPTY_ENTITIES;
  });
  const dbEntitiesRef = useRef(dbEntities);
  dbEntitiesRef.current = dbEntities;
  const memberSpacesRef = useRef(memberSpaces);
  memberSpacesRef.current = memberSpaces;
  const remoteDirectoryEnabled = homeScope.kind === "all" &&
    Boolean(runtime.currentUserId && runtime.currentToken) && runtime.currentUserId === userId;
  const contentByKey = useMemo(() => new Map(items.map((item) => [item.contentKey, item])), [items]);
  const titles = useMemo(() => new Map(items.map((item) => [item.contentKey, item.title] as const)), [items]);
  const pinnedByKey = useMemo(() => new Map(items.map((item) => [item.contentKey, Boolean(item.pinned)])), [items]);

  const eligibleRows = useMemo(() => {
    const byKey = new Map<string, { key: string; updatedAt: number; item: WorkRowSourceItem; shared: boolean }>();
    const add = (item: WorkRowSourceItem) => {
      const parsed = item.type === "dialog" ? parseDialogKey(item.contentKey) : null;
      if (item.type === "dialog") {
        if (!parsed || (parsed.userId !== userId && parsed.userId !== "local")) return;
      } else if (homeScope.kind === "project") return;
      const now = Date.now();
      const eventAt = parsed?.userId === userId ? dialogEventTimestamps[parsed.dialogId] : undefined;
      const sourceAt = toTimestamp(item.updatedAt);
      const updatedAt = Math.max(Number.isFinite(sourceAt) && sourceAt <= now ? sourceAt : 0,
        typeof eventAt === "number" && Number.isFinite(eventAt) && eventAt <= now ? eventAt : 0);
      const previous = byKey.get(item.contentKey);
      if (!previous || updatedAt > previous.updatedAt) byKey.set(item.contentKey, { key: item.contentKey, updatedAt, item, shared: false });
    };
    items.forEach((item) => { if (!sessionTombstones.has(item.contentKey)) add(item); });
    return filterAndDedupeSidebarAutomationRows([...byKey.values()]).sort((a, b) => {
      const pinnedOf = (row: { key: string; item: WorkRowSourceItem }): boolean =>
        Boolean(pinnedOfSourceItem(row.item) ?? pinnedByKey.get(row.key));
      const pinDiff = pinnedFirst({ pinned: pinnedOf(a) }, { pinned: pinnedOf(b) });
      return pinDiff || b.updatedAt - a.updatedAt || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    });
  }, [items, userId, dialogEventTimestamps, homeScope.kind, pinnedByKey, sessionTombstones]);
  // Group-layer eligibility is independent of the selected type, including dialog-only.
  const rows = useMemo(() => eligibleRows.filter(row =>
    (row.item.type === "dialog" || includeNonDialogs) &&
    matchesTypeFilter(row.item as MyContentListItem, typeFilter) &&
    (typeFilter === "attachment" || !isAllViewDialogImageAttachment(row.item))),
  [eligibleRows, includeNonDialogs, typeFilter]);
  const total = rows.length;
  const ownedFailed = Boolean(ownedPages?.error);
  const ownedBusy = Boolean(ownedPages?.loading);
  // 侧边栏统一走本地投影 + 后台静默续页：瞬态远端异常不弹「部分对话未能加载 / 重试加载」报警条。
  const ownedHealthyPending = Boolean(ownedPages && ownedPages.hasMore &&
    (ownedPages.pendingSourceCount ?? (!ownedBusy && !ownedFailed ? 1 : 0)) > 0);
  const loading = ownedBusy && !ownedHealthyPending;
  const canLoadMore = ownedHealthyPending || loading;
  const [autoLoadCapReached, setAutoLoadCapReached] = useState(false);
  const controlDisabled = loading || !ownedHealthyPending;
  const autoLoadActive = typeof IntersectionObserver !== "undefined" && !autoLoadCapReached && ownedHealthyPending;
  const autoLoadIdentityKey = ownedPages?.identityKey ?? "";
  const autoLoadRoundsRef = useRef(0);
  useEffect(() => {
    setAutoLoadCapReached(false);
    autoLoadRoundsRef.current = 0;
  }, [autoLoadIdentityKey]);

  const loadMoreOwned = (manual = false): Promise<void> => {
    if (manual) {
      setAutoLoadCapReached(false);
      autoLoadRoundsRef.current = 0;
      autoLoadLastTriggerAtRef.current = Date.now();
    }
    if (!ownedPages || !ownedHealthyPending) return Promise.resolve();
    return ownedPages.loadMore({ retryFailed: false }).then(() => undefined, () => undefined);
  };
  const hasIdlePendingSource = ownedHealthyPending && (
    ownedPages?.idlePendingSourceCount !== undefined
      ? ownedPages.idlePendingSourceCount > 0
      : !ownedBusy
  );
  const [autoLoadSentinelEl, setAutoLoadSentinelEl] = useState<HTMLDivElement | null>(null);
  const autoLoadVisibleRef = useRef(false);
  const autoLoadTriggerRef = useRef(loadMoreOwned);
  const autoLoadLastTriggerAtRef = useRef(0);
  const autoLoadCanLoadMoreRef = useRef(canLoadMore);
  const autoLoadHasIdlePendingRef = useRef(hasIdlePendingSource);
  const autoLoadWakeRef = useRef<(() => void) | null>(null);
  autoLoadTriggerRef.current = loadMoreOwned;
  autoLoadCanLoadMoreRef.current = canLoadMore;
  autoLoadHasIdlePendingRef.current = hasIdlePendingSource;
  useEffect(() => {
    if (!autoLoadActive || !autoLoadSentinelEl) return;
    const node = autoLoadSentinelEl;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    const flush = () => {
      timer = undefined;
      if (disposed || !autoLoadVisibleRef.current || !autoLoadCanLoadMoreRef.current) return;
      if (!autoLoadHasIdlePendingRef.current) return;
      if (autoLoadRoundsRef.current >= WORK_DIALOG_AUTO_LOAD_MAX_ROUNDS) {
        setAutoLoadCapReached(true);
        return;
      }
      autoLoadRoundsRef.current += 1;
      autoLoadLastTriggerAtRef.current = Date.now();
      autoLoadTriggerRef.current();
      schedule();
    };
    const schedule = () => {
      if (timer !== undefined || disposed) return;
      const wait = Math.max(0, AUTO_LOAD_MIN_INTERVAL_MS - (Date.now() - autoLoadLastTriggerAtRef.current));
      timer = setTimeout(() => { flush(); }, wait);
    };
    autoLoadWakeRef.current = schedule;
    const findScrollRoot = (el: HTMLElement): Element | null => {
      if (typeof window === "undefined" || typeof window.getComputedStyle !== "function") {
        return null;
      }
      let parent = el.parentElement;
      while (parent) {
        const overflowY = window.getComputedStyle(parent).overflowY;
        if (overflowY === "auto" || overflowY === "scroll") return parent;
        parent = parent.parentElement;
      }
      return null;
    };
    const observer = new IntersectionObserver((entries) => {
      const visible = entries.some((entry) => entry.isIntersecting);
      autoLoadVisibleRef.current = visible;
      if (visible) {
        schedule();
      } else {
        autoLoadRoundsRef.current = 0;
      }
    }, { root: findScrollRoot(node), rootMargin: "240px 0px" });
    observer.observe(node);
    return () => {
      disposed = true;
      autoLoadWakeRef.current = null;
      autoLoadVisibleRef.current = false;
      if (timer !== undefined) clearTimeout(timer);
      observer.disconnect();
    };
  }, [autoLoadActive, total, autoLoadSentinelEl]);
  useEffect(() => {
    if (autoLoadActive && hasIdlePendingSource && autoLoadVisibleRef.current) {
      autoLoadWakeRef.current?.();
    }
  }, [autoLoadActive, hasIdlePendingSource]);

  const [activeMenuKey, setActiveMenuKey] = useState<string | null>(null);
  const [activeMenuSpaceId, setActiveMenuSpaceId] = useState<string | null | undefined>(undefined);
  const [menuAnchorEl, setMenuAnchorEl] = useState<HTMLElement | null>(null);
  const menuAnchorKeyRef = useRef<string | null>(null);
  const [editRequest, setEditRequest] = useState<{ key: string; nonce: number } | null>(null);
  const dispatch = useAppDispatch();
  const handleTogglePinned = useCallback((contentKey: string, item: any, spaceIdOverride?: string | null) => {
    const isCurrentPinned = Boolean(item.pinned ?? pinnedByKey.get(contentKey));
    const nextPinned = !isCurrentPinned;
    runPinnedToggleWithTransition({
      pinned: nextPinned,
      contentKey,
      runTransition: runSidebarViewTransition,
      syncRemote: () =>
        (dispatch as any)(
          (updateContentPinned as any)({
            spaceId: spaceIdOverride ?? null,
            contentKey,
            pinned: nextPinned,
            sourceServerOrigin: "serverOrigin" in item ? item.serverOrigin : undefined,
          })
        ),
    });
  }, [dispatch, pinnedByKey]);
  const handleMenuAnchorChange = useCallback((key: string, el: HTMLElement | null) => {
    if (el) { menuAnchorKeyRef.current = key; setMenuAnchorEl(el); return; }
    if (menuAnchorKeyRef.current === key) { menuAnchorKeyRef.current = null; setMenuAnchorEl(null); }
  }, []);
  const closeMenu = useCallback(() => { setActiveMenuKey(null); setActiveMenuSpaceId(undefined); menuAnchorKeyRef.current = null; setMenuAnchorEl(null); }, []);
  const activeItem = activeMenuKey ? contentByKey.get(activeMenuKey) : undefined;

  // ── Dialog 入口的层级 / 日期分组 ──────────────────────────────────────────
  // 父子判定与「父未载入 → 子留顶层」全部来自 sidebarDialogHierarchy 的
  // buildDialogHierarchy；这里只负责把它接到既有渲染上（不新写关系模型）。
  const { t } = useTranslation("space");
  const DATE_GROUP_FALLBACKS: Record<string, string> = {
    today: "今天",
    yesterday: "昨天",
    last7: "最近 7 天",
    last30: "最近 30 天",
    earlier: "更早",
  };
  const [expandedDialogKeys, setExpandedDialogKeys] = useState<ReadonlySet<string>>(() => new Set<string>());
  const toggleDialogExpanded = useCallback((key: string) => {
    setExpandedDialogKeys((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);
  const dialogStatuses = useDialogStatuses();
  const flatRows = useMemo<WorkDialogFlatRow[]>(() => rows.map((row) => ({
    key: row.key,
    updatedAt: row.updatedAt,
    item: row.item as unknown as MyContentListItem,
    shared: row.shared,
  })), [rows]);
  const runningDialogKeys = useMemo(
    () => collectRunningDialogKeys(flatRows.map((entry) => entry.item), dialogStatuses),
    [flatRows, dialogStatuses],
  );
  // 子对话的运行状态向上汇总到 root（同一棵关系树），root 再据此展示聚合态。
  const aggregatedRunningKeys = useMemo(
    () => aggregateRunningAncestors(flatRows.map((entry) => entry.item), dialogStatuses),
    [flatRows, dialogStatuses],
  );
  const nameScope = JSON.stringify([runtime.currentUserId, runtime.currentToken, runtime.currentServer]);
  const [resolvedRecords, setResolvedRecords] = useState<{ scope: string; records: Map<string, WorkSpaceRecord> }>();
  const [pendingCategories, setPendingCategories] = useState<{
    scope: string;
    entries: Map<string, Record<string, { name: string; order: number; createdAt: number }>>;
  }>();
  useEffect(() => {
    if (pendingCategories?.scope !== nameScope) return;
    const expiries = [...pendingCategories.entries.values()].flatMap(categories =>
      Object.values(categories).map(category => category.createdAt + WORK_SPACE_NAME_TTL_MS),
    );
    if (!expiries.length) return;
    const timer = setTimeout(() => {
      setPendingCategories(previous => {
        if (previous?.scope !== nameScope) return previous;
        const entries = new Map(previous.entries);
        for (const [spaceId, categories] of entries) {
          const remaining = Object.fromEntries(Object.entries(categories).filter(([, category]) =>
            Date.now() - category.createdAt < WORK_SPACE_NAME_TTL_MS,
          ));
          if (Object.keys(remaining).length) entries.set(spaceId, remaining);
          else entries.delete(spaceId);
        }
        return { scope: nameScope, entries };
      });
    }, Math.max(0, Math.min(...expiries) - Date.now()));
    return () => clearTimeout(timer);
  }, [nameScope, pendingCategories]);
  const [recordRefreshNonce, setRecordRefreshNonce] = useState(0);
  const triggerRecordRefresh = useCallback(() => {
    setRecordRefreshNonce(nonce => nonce + 1);
  }, []);
  useEffect(() => {
    return subscribeUserDataUpdated((detail) => {
      if (!detail?.deletedDbKey && !detail?.restoredDbKey) return;
      readCachedSpaceRecord.invalidate();
      spaceAccessModule.invalidateSpaceDirectoryScanCache?.();
      triggerRecordRefresh();
    });
  }, [triggerRecordRefresh]);
  const nameSpaceIds = JSON.stringify([...new Set([...eligibleRows.map(row => normalizeSpaceId(row.item.spaceId)), ...memberSpaces.map(space => normalizeSpaceId(space.spaceId))].filter((id): id is string => Boolean(id)))].sort());
  useEffect(() => {
    let active = true;
    if (!remoteDirectoryEnabled || !runtime.currentToken || !runtime.currentUserId) return;
    const authToken = runtime.currentToken;
    const servers = runtime.currentServer ? [runtime.currentServer] : [];
    const refresh = (skipWhenHidden = false) => {
      if (
        skipWhenHidden &&
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }
      const currentMembers = memberSpacesRef.current;
      const currentEntities = dbEntitiesRef.current;
      const remoteSpaceIds: string[] = [];
      for (const spaceId of JSON.parse(nameSpaceIds) as string[]) {
        const member = currentMembers.find(m => normalizeSpaceId(m.spaceId) === spaceId);
        const localKey = createSpaceKey.space(spaceId);
        const localEntity = (currentEntities[localKey] ?? currentEntities[spaceId]) as (SpaceData & { userId?: string }) | undefined;
        if (isDeviceLocalOwnerId(userId) || isDeviceLocalSpaceBody(localEntity) || isDeviceLocalSpaceBody(member)) {
          continue;
        }
        remoteSpaceIds.push(spaceId);
      }
      if (remoteSpaceIds.length === 0) return;

      const fetchWithConcurrency = async (): Promise<Array<readonly [string, WorkSpaceRecord | null]>> => {
        const CONCURRENCY = 4;
        const results: Array<readonly [string, WorkSpaceRecord | null]> = new Array(remoteSpaceIds.length);
        let cursor = 0;
        const worker = async () => {
          while (cursor < remoteSpaceIds.length) {
            const idx = cursor++;
            const spaceId = remoteSpaceIds[idx]!;
            const readRemoteDirectory =
              spaceAccessModule.fetchAuthoritativeSpaceDirectory ??
              spaceAccessModule.fetchAuthoritativeRemoteSpace;
            const record = await readCachedSpaceRecord(nameScope, spaceId, async () =>
              readRemoteDirectory({
                servers,
                token: authToken,
                userId: runtime.currentUserId!,
                spaceId,
              }),
            );
            results[idx] = [spaceId, record] as const;
          }
        };
        await Promise.all(
          Array.from({ length: Math.min(CONCURRENCY, remoteSpaceIds.length) }, () => worker()),
        );
        return results;
      };

      void fetchWithConcurrency().then((fetchedEntries) => {
        if (!active) return;
        setResolvedRecords((previous) => {
          const prevSameScope = previous?.scope === nameScope;
          const prevMap = prevSameScope ? previous.records : undefined;
          let changed = !prevSameScope;
          if (!changed && prevMap) {
            for (const [spaceId, record] of fetchedEntries) {
              const prevRec = prevMap.get(spaceId);
              if (record && (!prevRec || !areWorkSpaceRecordsEquivalent(prevRec, record))) {
                changed = true;
                break;
              }
            }
          }
          if (!changed && previous) return previous;
          const records = new Map(prevMap ?? []);
          for (const [spaceId, record] of fetchedEntries) {
            // 拉取失败时保留此前已成功加载的目录，绝不抹除旧内容
            if (record) records.set(spaceId, record);
          }
          return { scope: nameScope, records };
        });

        setPendingCategories((prev) => {
          if (!prev || prev.scope !== nameScope || prev.entries.size === 0) {
            return prev;
          }
          const now = Date.now();
          let nextEntries: Map<string, Record<string, { name: string; order: number; createdAt: number }>> | null = null;
          for (const [spaceId, record] of fetchedEntries) {
            if (!record) continue;
            const spacePending = prev.entries.get(spaceId);
            if (!spacePending) continue;
            const remaining: Record<string, { name: string; order: number; createdAt: number }> = {};
            let spaceChanged = false;
            for (const [catId, catVal] of Object.entries(spacePending)) {
              if (record.categories?.[catId]) {
                spaceChanged = true;
              } else if (now - catVal.createdAt < WORK_SPACE_NAME_TTL_MS) {
                remaining[catId] = catVal;
              } else {
                spaceChanged = true;
              }
            }
            if (spaceChanged) {
              if (!nextEntries) nextEntries = new Map(prev.entries);
              if (Object.keys(remaining).length > 0) {
                nextEntries.set(spaceId, remaining);
              } else {
                nextEntries.delete(spaceId);
              }
            }
          }
          return nextEntries ? { scope: nameScope, entries: nextEntries } : prev;
        });
      });
    };
    refresh(false);
    const timer = setInterval(() => refresh(true), WORK_SPACE_NAME_TTL_MS);
    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        refresh(false);
      }
    };
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }
    return () => {
      active = false;
      clearInterval(timer);
      if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [nameScope, nameSpaceIds, remoteDirectoryEnabled, userId, recordRefreshNonce]);

  const handleSpaceRecordUpdate = useCallback((
    spaceId: string,
    newCategoryId?: string,
    newCategory?: { name: string; order: number },
  ) => {
    const id = normalizeSpaceId(spaceId);
    if (!id) return;
    readCachedSpaceRecord.invalidate(id);
    spaceAccessModule.invalidateSpaceDirectoryScanCache?.(id);
    if (newCategoryId && newCategory) {
      setPendingCategories(prev => {
        const entries = new Map(prev?.scope === nameScope ? prev.entries : []);
        const currentPending = entries.get(id) ?? {};
        entries.set(id, { ...currentPending, [newCategoryId]: { ...newCategory, createdAt: Date.now() } });
        return { scope: nameScope, entries };
      });
    }
    triggerRecordRefresh();
  }, [nameScope, triggerRecordRefresh]);

  const handleCategoryRenamed = useCallback((spaceId: string, categoryId: string, name: string) => {
    const id = normalizeSpaceId(spaceId);
    if (!id) return;
    readCachedSpaceRecord.invalidate(id);
    spaceAccessModule.invalidateSpaceDirectoryScanCache?.(id);
    setPendingCategories(prev => {
      if (prev?.scope !== nameScope) return prev;
      const pending = prev.entries.get(id);
      if (!pending?.[categoryId]) return prev;
      const entries = new Map(prev.entries);
      entries.set(id, { ...pending, [categoryId]: { ...pending[categoryId]!, name } });
      return { scope: nameScope, entries };
    });
    setResolvedRecords(prev => {
      if (prev?.scope !== nameScope) return prev;
      const rec = prev.records.get(id);
      if (!rec || !rec.categories?.[categoryId]) return prev;
      const nextRecords = new Map(prev.records);
      nextRecords.set(id, {
        ...rec,
        categories: {
          ...rec.categories,
          [categoryId]: { ...rec.categories[categoryId]!, name },
        },
      });
      return { scope: nameScope, records: nextRecords };
    });
    triggerRecordRefresh();
  }, [nameScope, triggerRecordRefresh]);

  const handleCategoryDeleted = useCallback((spaceId: string, categoryId: string) => {
    const id = normalizeSpaceId(spaceId);
    if (!id) return;
    readCachedSpaceRecord.invalidate(id);
    spaceAccessModule.invalidateSpaceDirectoryScanCache?.(id);
    setPendingCategories(prev => {
      if (prev?.scope !== nameScope) return prev;
      const spacePending = prev.entries.get(id);
      if (!spacePending || !spacePending[categoryId]) return prev;
      const remaining = { ...spacePending };
      delete remaining[categoryId];
      const nextEntries = new Map(prev.entries);
      if (Object.keys(remaining).length > 0) {
        nextEntries.set(id, remaining);
      } else {
        nextEntries.delete(id);
      }
      return { scope: nameScope, entries: nextEntries };
    });
    setResolvedRecords(prev => {
      if (prev?.scope !== nameScope) return prev;
      const rec = prev.records.get(id);
      if (!rec || !rec.categories?.[categoryId]) return prev;
      const nextRecords = new Map(prev.records);
      const remainingCats = { ...rec.categories };
      delete remainingCats[categoryId];
      nextRecords.set(id, {
        ...rec,
        categories: remainingCats,
      });
      return { scope: nameScope, records: nextRecords };
    });
    triggerRecordRefresh();
  }, [nameScope, triggerRecordRefresh]);
  const handleContentUnlinked = useCallback(
    ({ spaceId, contentKey }: { spaceId: string; contentKey: string }) => {
      const id = normalizeSpaceId(spaceId);
      if (!id) return;
      setResolvedRecords((prev) => {
        if (prev?.scope !== nameScope) return prev;
        const rec = prev.records.get(id);
        if (!rec?.contents) return prev;
        let removed = false;
        const remainingContents: Record<string, any> = {};
        for (const [entryKey, entry] of Object.entries(rec.contents)) {
          if (entryKey === contentKey || entry?.contentKey === contentKey) {
            removed = true;
            continue;
          }
          remainingContents[entryKey] = entry;
        }
        if (!removed) return prev;
        const nextRecords = new Map(prev.records);
        nextRecords.set(id, { ...rec, contents: remainingContents });
        return { scope: nameScope, records: nextRecords };
      });
      handleSpaceRecordUpdate(id);
    },
    [nameScope, handleSpaceRecordUpdate],
  );
  const knownRemoteRecords = resolvedRecords?.scope === nameScope ? resolvedRecords.records : undefined;
  const remoteRecords = remoteDirectoryEnabled ? knownRemoteRecords : undefined;
  const deviceLocalRecords = useMemo(() => {
    const candidateIds = new Set<string>();
    for (const space of memberSpaces) {
      const id = normalizeSpaceId(space.spaceId);
      if (id) candidateIds.add(id);
    }
    for (const row of eligibleRows) {
      const id = normalizeSpaceId(row.item.spaceId);
      if (id) candidateIds.add(id);
    }
    const current = normalizeSpaceId(currentSpaceId);
    if (current) candidateIds.add(current);

    const result = new Map<string, WorkSpaceRecord>();
    for (const id of candidateIds) {
      const member = memberSpaces.find(m => normalizeSpaceId(m.spaceId) === id);
      const localKey = createSpaceKey.space(id);
      const localEntity = (dbEntities[localKey] ?? dbEntities[id]) as (SpaceData & { userId?: string }) | undefined;
      const isDeviceLocal = isDeviceLocalOwnerId(userId) || isDeviceLocalSpaceBody(localEntity) || isDeviceLocalSpaceBody(member);
      if (!isDeviceLocal) continue;

      if (localEntity && (isTombstoneRecord(localEntity) || (localEntity as any).deleted || (localEntity as any).tombstone)) {
        continue;
      }

      if (localEntity || member) {
        const contents: Record<string, any> = { ...(localEntity?.contents ?? {}) };
        for (const row of eligibleRows) {
          if (normalizeSpaceId(row.item.spaceId) === id && !contents[row.key]) {
            contents[row.key] = {
              contentKey: row.key,
              type: row.item.type,
              title: row.item.title,
              updatedAt: row.updatedAt,
            };
          }
        }
        result.set(id, {
          name: localEntity?.name || member?.spaceName,
          ownerId: localEntity?.ownerId ?? member?.ownerId ?? (isDeviceLocalOwnerId(userId) ? "local" : undefined),
          userId: localEntity?.userId ?? member?.userId ?? (isDeviceLocalOwnerId(userId) ? "local" : undefined),
          categories: localEntity?.categories ?? {},
          contents,
        });
      }
    }
    return result;
  }, [memberSpaces, eligibleRows, currentSpaceId, dbEntities, userId]);

  const records = useMemo(() => {
    if (!remoteRecords && deviceLocalRecords.size === 0) return undefined;
    const combined = new Map<string, WorkSpaceRecord>();
    if (remoteRecords) {
      for (const [id, record] of remoteRecords) {
        combined.set(id, record);
      }
    }
    for (const [id, record] of deviceLocalRecords) {
      combined.set(id, record);
    }
    // 仅临时覆盖本次会话创建且未到期的待同步分类，严格按 nameScope 隔离；切账号立即不参与投影
    const activePending = pendingCategories?.scope === nameScope ? pendingCategories.entries : undefined;
    if (activePending && activePending.size > 0) {
      const now = Date.now();
      for (const [id, pendingMap] of activePending) {
        const existing = combined.get(id);
        if (existing) {
          const validPending: Record<string, { name: string; order: number }> = {};
          for (const [catId, catVal] of Object.entries(pendingMap)) {
            if (now - catVal.createdAt < WORK_SPACE_NAME_TTL_MS) {
              validPending[catId] = { name: catVal.name, order: catVal.order };
            }
          }
          if (Object.keys(validPending).length > 0) {
            combined.set(id, {
              ...existing,
              categories: { ...(existing.categories ?? {}), ...validPending },
            });
          }
        }
      }
    }
    return combined;
  }, [remoteRecords, deviceLocalRecords, pendingCategories, nameScope]);

  // ── 行级权限：只用可核实证据（实际实体 owner + 空间角色）────────────────────
  // 缓存缺失（目录行不在已加载窗口）、实体 spaceId 与目录不一致、来自远端目录页，
  // 都不是「无权限」的证据。缺证据时先读实际实体，读到之前不授予本体删除。
  const ownershipCandidateKeys = useMemo(() => {
    if (!userId || isDeviceLocalOwnerId(userId)) return [] as string[];
    return eligibleRows
      .filter((row) => resolveRowOwnership({
        contentKey: row.key,
        type: row.item?.type,
        itemUserId: itemOwnerIdentity(row.item),
        entityOwnerId: entityOwnerIdFrom(dbEntities[row.key]),
        userId,
      }) === "unknown")
      .map((row) => row.key);
  }, [eligibleRows, dbEntities, userId]);
  const {
    owners: ownershipEvidence,
    failedKeys: ownershipFailedKeys,
    retry: retryOwnershipEvidence,
  } = useContentOwnershipEvidence({
    dispatch,
    keys: ownershipCandidateKeys,
    enabled: Boolean(userId),
    // 证据必须按账号 + 服务器分区：切账号后旧证据不能继续授权。
    scope: `${userId}@${runtime.currentServer ?? ""}`,
  });
  const spaceManageableMap = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const member of memberSpaces) {
      const id = normalizeSpaceId(member.spaceId);
      if (!id || map.has(id)) continue;
      map.set(
        id,
        isSpaceManager({
          spaceId: id,
          userId,
          memberSpaces,
          record: records?.get(id) as any,
        }),
      );
    }
    if (records) {
      for (const [id, record] of records) {
        if (map.has(id)) continue;
        map.set(
          id,
          isSpaceManager({
            spaceId: id,
            userId,
            memberSpaces,
            record: record as any,
          }),
        );
      }
    }
    return map;
  }, [memberSpaces, records, userId]);
  const capabilityFor = useCallback((key: string, item: any): ContentRowCapability => {
    const rowSpaceId = normalizeSpaceId(item?.spaceId) ?? null;
    const record = rowSpaceId ? records?.get(rowSpaceId) : undefined;
    const dbRecord = dbEntities[key];
    const ownership = resolveRowOwnership({
      contentKey: key,
      type: item?.type,
      itemUserId: itemOwnerIdentity(item),
      entityOwnerId: entityOwnerIdFrom(dbRecord) ?? ownershipEvidence.get(key) ?? null,
      userId,
      isDeviceLocal:
        isDeviceLocalOwnerId(userId) ||
        isDeviceLocalSpaceBody(record) ||
        isDeviceLocalSpaceBody(dbRecord),
    });
    return resolveContentRowCapability({
      ownership,
      spaceManageable: rowSpaceId ? (spaceManageableMap.get(rowSpaceId) ?? false) : false,
    });
  }, [dbEntities, ownershipEvidence, records, spaceManageableMap, userId]);
  const otherLabel = t("workspace_other", "其他空间");
  const unassociatedLabel = t("workspace_unassociated", "空间外");
  const labels = useMemo(
    () => ({ other: otherLabel, unassociated: unassociatedLabel }),
    [otherLabel, unassociatedLabel],
  );
  const recordNames = useMemo(
    () =>
      new Map(
        [...(records ?? [])].flatMap(([id, record]) =>
          record.name?.trim() ? [[id, record.name.trim()] as const] : [],
        ),
      ),
    [records],
  );
  const directoryRows = eligibleRows as WorkDialogFlatRow[];
  const claimedInNoSpace = useMemo(() => {
    if (homeScope.kind !== "noSpace") return null;
    if (!knownRemoteRecords && deviceLocalRecords.size === 0) return null;
    const combined = new Map<string, WorkSpaceRecord>();
    if (knownRemoteRecords) {
      for (const [id, record] of knownRemoteRecords) combined.set(id, record);
    }
    for (const [id, record] of deviceLocalRecords) combined.set(id, record);
    const byKey = new Map(directoryRows.map((row) => [row.key, row]));
    return collectClaimedDirectoryKeys(memberSpaces, combined, byKey);
  }, [homeScope.kind, knownRemoteRecords, deviceLocalRecords, directoryRows, memberSpaces]);
  const effectiveDirectoryRows = useMemo(
    () =>
      claimedInNoSpace && claimedInNoSpace.size > 0
        ? directoryRows.filter((row) => !claimedInNoSpace.has(row.key))
        : directoryRows,
    [directoryRows, claimedInNoSpace],
  );
  const spaceGroups = useMemo(() => {
    const include = (row: WorkDialogFlatRow) =>
      (row.item.type === "dialog" || includeNonDialogs) &&
      matchesTypeFilter(row.item, typeFilter) &&
      (typeFilter === "attachment" || !isAllViewDialogImageAttachment(row.item));
    return records
      ? projectWorkSpaceDirectories(
          effectiveDirectoryRows,
          currentSpaceId,
          memberSpaces,
          records,
          labels,
          include,
        )
      : groupWorkDialogsBySpace(
          effectiveDirectoryRows.filter(include),
          currentSpaceId,
          memberSpaces,
          recordNames,
          labels,
        );
  }, [
    records,
    effectiveDirectoryRows,
    currentSpaceId,
    memberSpaces,
    labels,
    includeNonDialogs,
    typeFilter,
    recordNames,
    sessionTombstones,
  ]);
  const showSpaceGroups = useMemo(
    () =>
      spaceGroups.length > 1 ||
      hasMultipleWorkSpaceGroups(directoryRows, memberSpaces, records),
    [spaceGroups.length, directoryRows, memberSpaces, records],
  );

  const { deleteContent } = useSidebarDelete();
  const actionableRowMap = useMemo(() => {
    const map = new Map<string, WorkDialogFlatRow>();
    for (const row of eligibleRows) {
      map.set(row.key, row as WorkDialogFlatRow);
    }
    for (const group of spaceGroups) {
      for (const row of group.rows) {
        if (!map.has(row.key)) {
          map.set(row.key, row);
        }
      }
    }
    return map;
  }, [eligibleRows, spaceGroups]);
  // 当前路由上真实打开的那一行（无回退）：供「空间外」分组自动展开使用，
  // 也作为侧栏焦点行的首选，避免同一判据写两遍。
  const activeRowKey = useMemo(() => {
    for (const row of eligibleRows) {
      if (
        isRoutableContentActive({
          contentKey: row.key,
          type: row.item.type.toLowerCase(),
          userId,
          spaceId: currentSpaceId,
          currentPath: location.pathname,
        })
      ) {
        return row.key;
      }
    }
    return null;
  }, [eligibleRows, userId, currentSpaceId, location.pathname]);
  const defaultFocusedKey = activeRowKey ?? eligibleRows[0]?.key ?? null;

  const canDeleteRow = useCallback(
    (key: string) => {
      const row = actionableRowMap.get(key);
      if (!row) return false;
      const capability = capabilityFor(key, row.item);
      return canDeleteSidebarItem({
        type: row.item.type,
        readOnly: capability.readOnly,
        canDeleteContent: capability.canDeleteContent,
      });
    },
    [actionableRowMap, capabilityFor]
  );

  const handleDeleteRow = useCallback(
    (key: string, rowOverride?: WorkDialogFlatRow) => {
      const row = rowOverride ?? actionableRowMap.get(key);
      if (!row) return;
      return deleteContent({
        contentKey: row.key,
        title: row.item.title || titles.get(row.key) || row.key,
        spaceIdOverride: row.item.spaceId ?? null,
        sourceServerOrigin: "serverOrigin" in row.item ? row.item.serverOrigin : undefined,
      });
    },
    [actionableRowMap, deleteContent, titles]
  );

  const { containerRef, containerProps, getRowProps, setFocusedKey } = useRovingRowKeyboard({
    defaultFocusedKey,
    canDeleteRow,
    onDeleteRow: handleDeleteRow,
  });

  const hierarchyView = useMemo(
    () => buildWorkDialogHierarchyView(flatRows, expandedDialogKeys, Date.now(), runningDialogKeys),
    [flatRows, expandedDialogKeys, runningDialogKeys],
  );
  const dateGroupLabel = (groupId: string): string => {
    const fallback = DATE_GROUP_FALLBACKS[groupId] ?? groupId;
    const labelKey = `time_group_${groupId}`;
    const label = t(labelKey, fallback);
    return label === labelKey ? fallback : label;
  };
  const [preferredActiveSpace, setPreferredActiveSpace] = useState<{
    key: string;
    spaceId: string | null;
  } | null>(null);
  const renderDialogRow = (
    { key, item }: WorkDialogFlatRow,
    loadedChildCount: number,
    isChildRow: boolean,
    depth: number,
    groupSpaceKey?: string | null,
  ) => {
    const rowSpaceId = item.spaceId ?? "";
    const rowSpaceKey = groupSpaceKey !== undefined ? groupSpaceKey : normalizeSpaceId(rowSpaceId) ?? null;
    const routeMatched = isRoutableContentActive({ contentKey: key, type: item.type.toLowerCase(), userId, spaceId: currentSpaceId, currentPath: location.pathname });
    const activeOwnerSpaceKey =
      routeMatched && homeScope.kind !== "project"
        ? resolveActiveSpaceGroupId(
            key,
            spaceGroups,
            currentSpaceId,
            preferredActiveSpace?.key === key ? preferredActiveSpace.spaceId : undefined,
          )
        : undefined;
    const isActive =
      routeMatched &&
      (activeOwnerSpaceKey === undefined || rowSpaceKey === activeOwnerSpaceKey);
    const rememberRowActivation = (event: React.MouseEvent<HTMLDivElement>) => {
      if ((event.target as HTMLElement | null)?.closest?.("a")) {
        setPreferredActiveSpace({ key, spaceId: rowSpaceKey });
      }
    };
    const capability = capabilityFor(key, item);
    // 只读由「实际归属 + 空间角色」决定，不由 shared（缓存/目录来源）推定。
    const rowReadOnly = capability.readOnly;
    const canDeleteOwnedContent = capability.canDeleteContent;
    const isPinned = canDeleteOwnedContent ? Boolean(item.pinned ?? pinnedByKey.get(key)) : false;
    const pinAction = canDeleteOwnedContent ? {
      pinned: isPinned,
      onToggle: () => handleTogglePinned(key, item, rowSpaceId || null),
    } : undefined;
    const isRowMenuOpen =
      !rowReadOnly &&
      activeMenuKey === key &&
      (activeMenuSpaceId === undefined || activeMenuSpaceId === rowSpaceKey);
    const handleToggleRowMenu = (nextKey: string | null) => {
      setActiveMenuKey(nextKey);
      setActiveMenuSpaceId(nextKey ? rowSpaceKey : undefined);
    };
    const rowKeyboardProps = getRowProps(key);
    if (item.type.toLowerCase() !== "dialog") {
      return (
        <div key={key} role="row" {...rowKeyboardProps} onClickCapture={rememberRowActivation}>
          <SidebarItemRow spaceIdOverride={rowSpaceId} contentKey={key} sourceServerOrigin={"serverOrigin" in item ? item.serverOrigin : undefined} type={item.type.toLowerCase()} title={item.title || key} isActive={isActive} isMenuOpen={isRowMenuOpen} readOnly={rowReadOnly} canDeleteContent={canDeleteOwnedContent} onToggleMenu={rowReadOnly ? ignoreMenuToggle : handleToggleRowMenu} onMenuAnchorChange={rowReadOnly ? undefined : handleMenuAnchorChange} editSignal={rowReadOnly ? undefined : editRequest?.key === key ? editRequest.nonce : undefined} pinned={isPinned} pinAction={pinAction} hasUnread={item.type.toLowerCase() === "agent" ? isAgentRowUnread(unreadAgentKeys, key, userId) : undefined} />
        </div>
      );
    }
    const content = contentByKey.get(key);
    const ownerId = parseDialogKey(key)?.userId;
    const summary = canDeleteOwnedContent && content?.type === "dialog" && (ownerId === userId || ownerId === "local") ? content : undefined;
    return (
      <div
        key={key}
        role="row"
        data-hook={isChildRow ? "work-dialog-child-row" : undefined}
        {...rowKeyboardProps}
        onClickCapture={rememberRowActivation}
      >
        <SidebarItemRow spaceIdOverride={rowSpaceId} contentKey={key} type="dialog" title={item.title || titles.get(key) || key} disableAutoRead summaryStatus={summary && "status" in summary ? summary.status : undefined} summaryUnreadAt={summary && "unreadAt" in summary ? summary.unreadAt : undefined} isActive={isActive} isMenuOpen={isRowMenuOpen} readOnly={rowReadOnly} canDeleteContent={canDeleteOwnedContent} onToggleMenu={rowReadOnly ? ignoreMenuToggle : handleToggleRowMenu} onMenuAnchorChange={rowReadOnly ? undefined : handleMenuAnchorChange} editSignal={rowReadOnly ? undefined : editRequest?.key === key ? editRequest.nonce : undefined} pinned={isPinned} pinAction={pinAction} {...(loadedChildCount > 0 ? { childCount: loadedChildCount, isChildCollapsed: !expandedDialogKeys.has(key), onToggleChildCollapse: () => toggleDialogExpanded(key) } : {})} {...(isChildRow ? { isChildRow: true } : {})} depth={Math.min(depth, 2) as 0 | 1 | 2} aggregatedRunning={aggregatedRunningKeys.has(key)} />
      </div>
    );
  };

  const [windowLimits, setWindowLimits] = useState<Record<string, number>>({});
  const windowScopeKey = `${userId}|${homeScope.kind}|${homeScope.kind === "project" ? homeScope.projectId : ""}|${typeFilter}`;
  useEffect(() => {
    setWindowLimits({});
  }, [windowScopeKey]);
  const pendingShowMoreFocusRef = useRef<{
    key: string;
    listEl: HTMLElement | null;
  } | null>(null);
  useEffect(() => {
    const pending = pendingShowMoreFocusRef.current;
    if (!pending) return;
    pendingShowMoreFocusRef.current = null;
    const scopeEl =
      pending.listEl && pending.listEl.isConnected
        ? pending.listEl
        : containerRef.current;
    if (!scopeEl) return;
    const rows = Array.from(
      scopeEl.querySelectorAll<HTMLElement>('[data-sidebar-row="true"]'),
    );
    const targetEl =
      rows.find((el) => el.getAttribute("data-content-key") === pending.key) ??
      null;
    if (targetEl) {
      setFocusedKey(pending.key);
      targetEl.focus();
    }
  }, [windowLimits, setFocusedKey, containerRef]);
  const getWindowLimit = useCallback(
    (windowKey: string) => windowLimits[windowKey] ?? WORK_DIALOG_RENDER_WINDOW_INITIAL,
    [windowLimits],
  );
  const expandWindow = useCallback(
    (windowKey: string, firstNewKey?: string | null, listEl?: HTMLElement | null) => {
      if (firstNewKey) {
        pendingShowMoreFocusRef.current = {
          key: firstNewKey,
          listEl: listEl ?? null,
        };
      }
      setWindowLimits((prev) => ({
        ...prev,
        [windowKey]:
          (prev[windowKey] ?? WORK_DIALOG_RENDER_WINDOW_INITIAL) + WORK_DIALOG_RENDER_WINDOW_STEP,
      }));
    },
    [],
  );

  const renderHierarchy = (
    view: ReturnType<typeof buildWorkDialogHierarchyView>,
    windowKey = "project",
    footer?: React.ReactNode,
  ) => {
    const runningKeySet = new Set(view.runningRows.map((entry) => entry.row.key));
    const { visibleSections, activeOutsideWindow, remainingCount } = projectWindowedSections(
      view.sections,
      getWindowLimit(windowKey),
      activeRowKey,
      runningKeySet,
    );
    const visibleCount = visibleSections.reduce((sum, section) => sum + section.rows.length, 0);
    const allSectionEntries = view.sections.flatMap((section) => section.rows);
    const firstNewKey =
      allSectionEntries
        .slice(visibleCount)
        .find((entry) => entry.row.key !== activeOutsideWindow?.entry.row.key)
        ?.row.key ??
      allSectionEntries[visibleCount]?.row.key ??
      null;
    const activeMatchedExistingSection =
      activeOutsideWindow &&
      visibleSections.some((section) => section.key === activeOutsideWindow.sectionKey);
    const renderedSections = activeMatchedExistingSection
      ? visibleSections.map((section) =>
          section.key === activeOutsideWindow!.sectionKey
            ? { ...section, rows: [...section.rows, activeOutsideWindow!.entry] }
            : section,
        )
      : visibleSections;
    return (
      <div aria-label="最近活动对话">
        {view.runningRows.length > 0 && (
          <div data-hook="work-dialog-running-group" data-group-id="running">
            <div data-hook="work-dialog-date-header">正在进行</div>
            {view.runningRows.map((entry) => renderDialogRow(entry.row, entry.loadedChildCount, entry.isChild, entry.depth))}
          </div>
        )}
        {renderedSections.map((section) => (
          <div key={section.key} data-hook="work-dialog-date-group" data-group-id={section.groupId}>
            <div data-hook="work-dialog-date-header">{dateGroupLabel(section.groupId)}</div>
            {section.rows.map((entry) => renderDialogRow(entry.row, entry.loadedChildCount, entry.isChild, entry.depth))}
          </div>
        ))}
        {activeOutsideWindow && !activeMatchedExistingSection && (
          <div
            key={`${activeOutsideWindow.sectionKey}:active`}
            data-hook="work-dialog-date-group"
            data-group-id={activeOutsideWindow.groupId}
          >
            <div data-hook="work-dialog-date-header">{dateGroupLabel(activeOutsideWindow.groupId)}</div>
            {renderDialogRow(
              activeOutsideWindow.entry.row,
              activeOutsideWindow.entry.loadedChildCount,
              activeOutsideWindow.entry.isChild,
              activeOutsideWindow.entry.depth,
            )}
          </div>
        )}
        {remainingCount > 0 && (
          <button
            type="button"
            data-hook="work-dialog-show-more"
            onClick={(event) => expandWindow(windowKey, firstNewKey, event.currentTarget.parentElement)}
            {...withLiteralClass("WorkDialogGroups__showMore", sidebarStyles.workDialogShowMoreButton)}
          >
          {t("workspace_show_more", {
            count: remainingCount,
            defaultValue: `显示更多（剩余 ${remainingCount} 条）`,
          })}
          </button>
        )}
        {footer}
      </div>
    );
  };

  const flatHierarchyCache = useMemo(
    () => new WeakMap<readonly WorkDialogFlatRow[], ReturnType<typeof buildWorkDialogHierarchyView>>(),
    [expandedDialogKeys, runningDialogKeys],
  );
  const memberCategoriesBySpaceId = useMemo(() => {
    const map = new Map<string, Record<string, { name: string; order: number }>>();
    for (const member of memberSpaces) {
      const id = normalizeSpaceId(member.spaceId);
      if (id && member.categories && typeof member.categories === "object") {
        map.set(id, member.categories);
      }
    }
    return map;
  }, [memberSpaces]);
  const hasResolvedRemoteScope = resolvedRecords?.scope === nameScope;
  const spaceCategoriesCache = useMemo(() => {
    const map = new Map<string, ReturnType<typeof groupWorkDialogsByCategory>>();
    const dropEmpty = typeFilter !== "all";
    for (const group of spaceGroups) {
      if (!group.spaceId || group.directoryUnavailable) continue;
      const fallbackCats = !hasResolvedRemoteScope
        ? memberCategoriesBySpaceId.get(group.spaceId)
        : undefined;
      const record =
        records?.get(group.spaceId) ??
        (fallbackCats ? { categories: fallbackCats } : undefined);
      const hasCategories = Object.values(record?.categories ?? {}).some(category => category?.name?.trim());
      if (!hasCategories) continue;
      const activePendingForSpace =
        pendingCategories?.scope === nameScope
          ? pendingCategories.entries.get(group.spaceId)
          : undefined;
      const keepCategoryIds = activePendingForSpace
        ? new Set(Object.keys(activePendingForSpace))
        : undefined;
      map.set(
        group.spaceId,
        groupWorkDialogsByCategory(group.rows, record, {
          dropEmpty,
          keepCategoryIds,
        }),
      );
    }
    return map;
  }, [spaceGroups, records, hasResolvedRemoteScope, memberCategoriesBySpaceId, typeFilter, pendingCategories, nameScope]);

  // Keep running subtrees first and preserve parent/child folding, but render
  // ordinary history as one continuous list without invisible date sections.
  const renderFlatHierarchy = (
    groupRows: readonly WorkDialogFlatRow[],
    groupSpaceKey?: string | null,
    windowKey = "flat",
    footer?: React.ReactNode,
  ) => {
    let view = flatHierarchyCache.get(groupRows);
    if (!view) {
      view = buildWorkDialogHierarchyView(groupRows, expandedDialogKeys, Date.now(), runningDialogKeys);
      flatHierarchyCache.set(groupRows, view);
    }
    const allHistoryEntries = view.sections.flatMap((section) => section.rows);
    const runningKeySet = new Set(view.runningRows.map((entry) => entry.row.key));
    const { visibleEntries, activeOutsideWindow, remainingCount } = projectWindowedEntries(
      allHistoryEntries,
      getWindowLimit(windowKey),
      activeRowKey,
      runningKeySet,
    );
    const firstNewKey =
      allHistoryEntries
        .slice(visibleEntries.length)
        .find((entry) => entry.row.key !== activeOutsideWindow?.row.key)
        ?.row.key ??
      allHistoryEntries[visibleEntries.length]?.row.key ??
      null;
    return <div aria-label="最近活动对话">
      {view.runningRows.length > 0 && <div data-hook="work-dialog-running-group" data-group-id="running">
        <div>正在进行</div>
        {view.runningRows.map(entry => renderDialogRow(entry.row, entry.loadedChildCount, entry.isChild, entry.depth, groupSpaceKey))}
      </div>}
      {visibleEntries.map(entry =>
        renderDialogRow(entry.row, entry.loadedChildCount, entry.isChild, entry.depth, groupSpaceKey)
      )}
      {activeOutsideWindow && renderDialogRow(
        activeOutsideWindow.row,
        activeOutsideWindow.loadedChildCount,
        activeOutsideWindow.isChild,
        activeOutsideWindow.depth,
        groupSpaceKey,
      )}
      {remainingCount > 0 && (
        <button
          type="button"
          data-hook="work-dialog-show-more"
          onClick={(event) => expandWindow(windowKey, firstNewKey, event.currentTarget.parentElement)}
          {...withLiteralClass("WorkDialogGroups__showMore", sidebarStyles.workDialogShowMoreButton)}
        >
          {t("workspace_show_more", {
            count: remainingCount,
            defaultValue: `显示更多（剩余 ${remainingCount} 条）`,
          })}
        </button>
      )}
      {footer}
    </div>;
  };

  const renderSpace = (
    group: (typeof spaceGroups)[number],
    footer?: React.ReactNode,
  ) => {
    const groupSpaceKey = normalizeSpaceId(group.spaceId) ?? null;
    const groupWindowKey = `space:${group.spaceId ?? "__unassociated__"}`;
    const fallbackCats =
      !hasResolvedRemoteScope && group.spaceId
        ? memberCategoriesBySpaceId.get(group.spaceId)
        : undefined;
    const record =
      (group.spaceId ? records?.get(group.spaceId) : undefined) ??
      (fallbackCats ? { categories: fallbackCats } : undefined);
    // 空间目录只是分类元数据；远端暂未返回时静默降级为平铺列表，不在侧边栏刷无样式状态段落。
    if (group.directoryUnavailable) return renderFlatHierarchy(group.rows, groupSpaceKey, groupWindowKey, footer);
    const hasCategories = Object.values(record?.categories ?? {}).some(category => category?.name?.trim());
    if (!hasCategories) return renderFlatHierarchy(group.rows, groupSpaceKey, groupWindowKey, footer);
    const dropEmpty = typeFilter !== "all";
    const activePendingForSpace =
      group.spaceId && pendingCategories?.scope === nameScope
        ? pendingCategories.entries.get(group.spaceId)
        : undefined;
    const keepCategoryIds = activePendingForSpace
      ? new Set(Object.keys(activePendingForSpace))
      : undefined;
    const categories =
      (group.spaceId ? spaceCategoriesCache.get(group.spaceId) : undefined) ??
      groupWorkDialogsByCategory(group.rows, record, { dropEmpty, keepCategoryIds });
    // 特定类型筛选下，若所有具名分类均为空被隐去、仅剩「未分类」桶，省去多余的一层「未分类」壳直接平铺。
    if (dropEmpty && categories.every(category => category.id === null)) {
      return renderFlatHierarchy(group.rows, groupSpaceKey, groupWindowKey, footer);
    }
    const canManage = canManageSpaceCategories({ spaceId: group.spaceId, userId, memberSpaces, record });
    const isInsideThisSpace =
      Boolean(group.spaceId) &&
      normalizeSpaceId(currentSpaceId) === normalizeSpaceId(group.spaceId);
    const allowCategoryHeaderEdit =
      canManage &&
      (typeFilter === "all" || isInsideThisSpace || Boolean(keepCategoryIds?.size));
    return (
      <WorkDialogCategoryGroups
        groups={categories}
        spaceId={group.spaceId ?? ""}
        userId={userId}
        canEdit={allowCategoryHeaderEdit}
        onCategoryRenamed={handleCategoryRenamed}
        onCategoryDeleted={handleCategoryDeleted}
        footer={footer}
      >
        {(rows, categoryId) => renderFlatHierarchy(rows, groupSpaceKey, `${groupWindowKey}:cat:${categoryId ?? "__uncat__"}`)}
      </WorkDialogCategoryGroups>
    );
  };

  const activeRow = useMemo(() => {
    if (!activeMenuKey) return undefined;
    if (activeMenuSpaceId !== undefined) {
      for (const group of spaceGroups) {
        const groupKey = normalizeSpaceId(group.spaceId) ?? null;
        if (groupKey !== activeMenuSpaceId) continue;
        const matched = group.rows.find((row) => row.key === activeMenuKey);
        if (matched) return matched;
      }
    }
    return actionableRowMap.get(activeMenuKey);
  }, [activeMenuKey, activeMenuSpaceId, spaceGroups, actionableRowMap]);
  // 菜单可用性与行级一致：只有「自有内容」或「空间管理角色」才开菜单；
  // 删除本体/编辑标题/移出空间一律要求自有内容的正证据。
  const activeCapability = activeRow ? capabilityFor(activeRow.key, activeRow.item) : undefined;
  const activeIsReadOnly = !activeCapability || activeCapability.readOnly;
  const activeCanDeleteContent = Boolean(activeCapability?.canDeleteContent);
  const activeItemRow = activeRow?.item ?? activeItem;
  const activeItemTitle = activeItemRow?.title || (activeMenuKey ? titles.get(activeMenuKey) : undefined) || activeMenuKey || "";
  const activeSpaceId = normalizeSpaceId(activeItemRow?.spaceId);
  const canEditActiveInSpace = Boolean(
    activeSpaceId &&
    activeCanDeleteContent &&
    canManageSpaceCategories({
      spaceId: activeSpaceId,
      userId,
      memberSpaces,
      record: records?.get(activeSpaceId),
    })
  );
  const [appDeleteRequest, setAppDeleteRequest] = useState<{
    contentKey: string;
    spaceId?: string | null;
    sourceServerOrigin?: string;
  } | null>(null);
  const [unlinkRequest, setUnlinkRequest] = useState<
    { contentKey: string; title: string; spaceId: string; spaceName?: string } | null
  >(null);
  const activeSpaceManager = Boolean(
    activeSpaceId &&
    isSpaceManager({
      spaceId: activeSpaceId,
      userId,
      memberSpaces,
      record: records?.get(activeSpaceId) as any,
    })
  );

  const isNoSpace = homeScope.kind === "noSpace";
  const emptyMessage = isNoSpace
    ? t("workspace_unassociated_empty", "空间外还没有内容")
    : includeNonDialogs
      ? "暂无已加载的内容。"
      : "暂无已加载的对话。";

  const paginationFooter = canLoadMore ? (
    autoLoadActive ? (
      <div
        ref={setAutoLoadSentinelEl}
        data-hook="work-dialog-autoload-sentinel"
        aria-hidden="true"
      />
    ) : loading ? (
      <div
        data-hook="work-dialog-loading-more"
        aria-live="polite"
        style={{
          padding: "6px 10px",
          marginTop: 2,
          color: "var(--textTertiary, rgba(128,128,128,0.75))",
          fontSize: 11.5,
          textAlign: "center",
          userSelect: "none",
        }}
      >
        加载中…
      </div>
    ) : (
      <button
        type="button"
        data-hook="work-dialog-load-more"
        disabled={controlDisabled}
        onClick={() => loadMoreOwned(true)}
        className="WorkDialogGroups__loadMoreFallback"
      >
        加载更多对话
      </button>
    )
  ) : null;

  return <div ref={containerRef} {...containerProps} data-hook="home-work-dialog-list" className="home-work-dialog-list">
    {(homeScope.kind === "all" || isNoSpace) && (
      !showSpaceGroups && !isNoSpace
        ? (spaceGroups[0] ? renderSpace(spaceGroups[0], paginationFooter) : renderFlatHierarchy([], undefined, "flat", paginationFooter))
        : (
          <WorkDialogSpaceGroups
            groups={spaceGroups}
            userId={userId}
            memberSpaces={memberSpaces}
            records={records}
            homeScope={homeScope}
            onSelectHomeScope={onSelectHomeScope}
            onSpaceRecordUpdate={handleSpaceRecordUpdate}
            activeRowKey={activeRowKey}
            footer={paginationFooter}
          >
            {(group) => renderSpace(group)}
          </WorkDialogSpaceGroups>
        )
    )}
    {(homeScope.kind === "all" ? spaceGroups.every(group => group.rows.length === 0) : total === 0) ? <p>{emptyMessage}</p> : homeScope.kind === "project" ? renderHierarchy(hierarchyView, `project:${homeScope.projectId}`, paginationFooter) : null}
    {homeScope.kind === "project" && total === 0 && paginationFooter}
    {ownershipFailedKeys.size > 0 && <p role="status" data-hook="work-dialog-ownership-unverified">
      {`有 ${ownershipFailedKeys.size} 条内容的归属未能核实（暂时按不可删除处理，内容不受影响）。`}
      <button type="button" onClick={retryOwnershipEvidence}>重新核实</button>
    </p>}
    {activeMenuKey && !activeIsReadOnly && menuAnchorEl && <MenuPopover triggerRef={{ current: menuAnchorEl }} isOpen onOpenChange={(open) => { if (!open) closeMenu(); }} placement="bottom end">
      <SidebarItemMoreMenu
        contentKey={activeMenuKey}
        title={activeItemTitle}
        type={activeItemRow?.type ?? "dialog"}
        fileCategory={(activeItemRow as { fileCategory?: string | null } | undefined)?.fileCategory ?? null}
        sourceServerOrigin={serverOriginOfSourceItem(activeItemRow)}
        spaceId={activeSpaceId ?? undefined}
        canEditInSpace={canEditActiveInSpace}
        canMoveToSpace={activeCanDeleteContent && activeItemRow?.type !== "app"}
        canDeleteContent={activeCanDeleteContent}
        onDeleteContent={() => {
          void handleDeleteRow(activeMenuKey, activeRow);
        }}
        quickAction={buildQuickShortcutAction({
          owner: userId,
          quickFavorites,
          contentKey: activeMenuKey,
          type: activeItemRow?.type ?? "dialog",
          title: activeItemTitle,
          spaceId: activeSpaceId ?? undefined,
          serverOrigin: serverOriginOfSourceItem(activeItemRow),
          avatarFileId: (activeItemRow as { avatarFileId?: string | null } | undefined)?.avatarFileId,
          icon: (dbEntities[activeMenuKey]?.icon ?? (activeItemRow as any)?.icon) ?? null,
        })}
        canRemoveFromSpace={activeSpaceManager && Boolean(activeSpaceId)}
        onRemoveFromSpace={() =>
          setUnlinkRequest({
            contentKey: activeMenuKey,
            title: activeItemTitle,
            spaceId: String(activeSpaceId),
            spaceName: activeSpaceId ? records?.get(activeSpaceId)?.name : undefined,
          })
        }
        showDownloadAction={activeItemRow?.type === "file" || activeItemRow?.type === "image"}
        menuAnchorEl={menuAnchorEl}
        onEditTitle={() => {
          setEditRequest({ key: activeMenuKey, nonce: Date.now() });
          closeMenu();
        }}
        onDeleteApp={() =>
          setAppDeleteRequest({
            contentKey: activeMenuKey,
            spaceId: activeSpaceId,
            sourceServerOrigin: serverOriginOfSourceItem(activeItemRow),
          })
        }
        onClose={closeMenu}
      />
    </MenuPopover>}
    <SidebarAppDeleteDialog
      request={appDeleteRequest}
      onClose={() => setAppDeleteRequest(null)}
    />
    <UnlinkContentFromSpaceDialog
      request={unlinkRequest}
      onClose={() => setUnlinkRequest(null)}
      onUnlinked={handleContentUnlinked}
      dispatch={dispatch}
    />
  </div>;
}
