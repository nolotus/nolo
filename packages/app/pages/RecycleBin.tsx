import * as stylex from "@stylexjs/stylex";
import React, { useCallback, useMemo, useState } from "react";
import { useTranslation } from "app/i18n/react";
import {
  File as LuFile,
  RotateCcw as LuRotateCcw,
  Trash2 as LuTrash2,
  Search as LuSearch,
} from "lucide-react";
import { toast } from "app/utils/toast";
import { useAppDispatch } from "app/store";
import { asTrimmedLowercaseString } from "core/trimmedLowercaseString";
import { patch, purge } from "database/dbSlice";
import { useTrashedContentItems } from "app/hooks/useTrashedContentItems";
import {
  buildMyContentPreviewItems,
  resolveMyContentTab,
  type ContentTab,
  type MyContentListItem,
} from "app/utils/myContentItems";
import {
  PRIMARY_CONTENT_FILTERS,
  ATTACHMENT_SUB_FILTERS,
  ATTACHMENT_SUB_TAB_IDS,
} from "app/constants/mySections";
import Button from "render/web/ui/Button";
import { getSpaceContentTypeLabel } from "create/space/contentLabels";
import { isDialogKey } from "database/keys";
import { getDeleteErrorMessage } from "app/hooks/deleteDbKey";
import { emitUserDataUpdated } from "database/userDataEvents";
import { buildRestorePatch } from "database/tombstones";
import { recycleBinStyles } from "./RecycleBinStyles";

const TABS = [
  ...PRIMARY_CONTENT_FILTERS.filter((tab) => tab.id !== "all"),
  ...ATTACHMENT_SUB_FILTERS,
];

const RecycleBin: React.FC = () => {
  const { t } = useTranslation();
  const { t: tSpace } = useTranslation("space");
  const dispatch = useAppDispatch();
  const { items, loading } = useTrashedContentItems();
  const [activeTab, setActiveTab] = useState<ContentTab>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [busyKeys, setBusyKeys] = useState<Record<string, boolean>>({});

  const filtered = useMemo(() => {
    const query = asTrimmedLowercaseString(searchQuery);
    return items.filter((item) => {
      const itemTab = resolveMyContentTab(item);
      if (activeTab !== "all") {
        if (activeTab === "attachment") {
          if (!ATTACHMENT_SUB_TAB_IDS.has(itemTab)) return false;
        } else if (itemTab !== activeTab) {
          return false;
        }
      }
      if (!query) return true;
      return (
        item.title?.toLowerCase().includes(query) ||
        item.spaceName?.toLowerCase().includes(query)
      );
    });
  }, [activeTab, items, searchQuery]);

  const visibleItems = useMemo(
    () => buildMyContentPreviewItems(filtered, undefined, activeTab),
    [filtered, activeTab]
  );

  const setBusy = useCallback((key: string, value: boolean) => {
    setBusyKeys((prev) => ({ ...prev, [key]: value }));
  }, []);

  const handleRestore = useCallback(
    async (item: MyContentListItem) => {
      const key = item.contentKey;
      if (busyKeys[key]) return;
      setBusy(key, true);
      try {
        await dispatch(
          patch({
            dbKey: key,
            changes: buildRestorePatch(new Date().toISOString()),
            preferredServerOrigin: item.serverOrigin ?? null,
          })
        ).unwrap();
        toast.success(t("recycleBin.restored", "已恢复"));
        emitUserDataUpdated({ restoredDbKey: key });
      } catch (err) {
        toast.error(
          getDeleteErrorMessage(err, t("recycleBin.restoreFailed", "恢复失败"))
        );
      } finally {
        setBusy(key, false);
      }
    },
    [busyKeys, dispatch, setBusy, t]
  );

  const handlePurge = useCallback(
    async (item: MyContentListItem) => {
      const key = item.contentKey;
      if (busyKeys[key]) return;
      if (!window.confirm(t("recycleBin.purgeConfirm", "永久删除后无法恢复，确定继续？"))) {
        return;
      }
      setBusy(key, true);
      try {
        await dispatch(
          purge({
            dbKey: key,
            preferredServerOrigin: item.serverOrigin ?? null,
          })
        ).unwrap();
        toast.success(t("recycleBin.purged", "已永久删除"));
        emitUserDataUpdated({ deletedDbKey: key });
      } catch (err) {
        toast.error(
          getDeleteErrorMessage(err, t("recycleBin.purgeFailed", "永久删除失败"))
        );
      } finally {
        setBusy(key, false);
      }
    },
    [busyKeys, dispatch, setBusy, t]
  );

  return (
    <div {...stylex.props(recycleBinStyles.page)}>
      <div {...stylex.props(recycleBinStyles.header)}>
        <div {...stylex.props(recycleBinStyles.headerRow)}>
          <div {...stylex.props(recycleBinStyles.headerText)}>
            <h1 {...stylex.props(recycleBinStyles.title)}>{t("recycleBin.title", "回收站")}</h1>
            <p {...stylex.props(recycleBinStyles.subtitle)}>
              {t(
                "recycleBin.subtitle",
                "已删除的对话、文档、表格、应用、图片和附件会暂存这里，可以恢复或永久删除。"
              )}
            </p>
          </div>
        </div>
      </div>

      <div {...stylex.props(recycleBinStyles.toolbar)}>
        <div {...stylex.props(recycleBinStyles.search)}>
          <LuSearch size={15} {...stylex.props(recycleBinStyles.searchIcon)} aria-hidden="true" />
          <input
            type="search"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder={tSpace("search_placeholder", "搜索内容...")}
            {...stylex.props(recycleBinStyles.searchInput)}
          />
        </div>
        <div {...stylex.props(recycleBinStyles.tabs)}>
          <Button
            size="small"
            variant={activeTab === "all" ? "secondary" : "ghost"}
            onClick={() => setActiveTab("all")}
            aria-pressed={activeTab === "all"}
          >
            {tSpace("all", "全部")}
          </Button>
          {TABS.map((tab) => (
            <Button
              key={tab.id}
              size="small"
              variant={activeTab === tab.id ? "secondary" : "ghost"}
              onClick={() => setActiveTab(tab.id)}
              aria-pressed={activeTab === tab.id}
            >
              {tSpace(tab.shortLabelKey, tab.shortDefaultLabel)}
            </Button>
          ))}
        </div>
      </div>

      {loading && visibleItems.length === 0 ? (
        <div {...stylex.props(recycleBinStyles.status)}>{t("loading", "加载中...")}</div>
      ) : visibleItems.length === 0 ? (
        <div {...stylex.props(recycleBinStyles.empty)}>
          <div {...stylex.props(recycleBinStyles.emptyTitle)}>
            {t("recycleBin.empty", "回收站是空的")}
          </div>
          <p {...stylex.props(recycleBinStyles.emptyHint)}>
            {t(
              "recycleBin.emptyHint",
              "删除的内容会自动进入回收站，到期清理之前都可以恢复。"
            )}
          </p>
        </div>
      ) : (
        <div {...stylex.props(recycleBinStyles.grid)}>
          {visibleItems.map((item) => {
            const typeLabel = getSpaceContentTypeLabel(
              {
                type: item.type,
                contentKey: item.contentKey,
                fileCategory:
                  "fileCategory" in item ? item.fileCategory : undefined,
              },
              tSpace
            );
            const isDialog = isDialogKey(item.contentKey);
            const busy = Boolean(busyKeys[item.contentKey]);
            const updatedAt = new Date(item.updatedAt).toLocaleString();
            return (
              <div key={item.contentKey} {...stylex.props(recycleBinStyles.card)}>
                <div {...stylex.props(recycleBinStyles.cardHead)}>
                  <div {...stylex.props(recycleBinStyles.cardIcon)} aria-hidden="true">
                    <LuFile size={16} />
                  </div>
                  <span {...stylex.props(recycleBinStyles.cardType)}>{typeLabel}</span>
                </div>
                <div
                  {...stylex.props(recycleBinStyles.cardTitle)}
                  title={item.title}
                >
                  {item.title || tSpace("unnamed", "未命名")}
                </div>
                <div {...stylex.props(recycleBinStyles.cardMeta)}>
                  <span>{item.spaceName}</span>
                  <span>{updatedAt}</span>
                </div>
                {isDialog ? (
                  <div {...stylex.props(recycleBinStyles.cardHint)}>
                    {t(
                      "recycleBin.dialogMessageLoss",
                      "恢复后只保留对话配置，消息记录无法找回。"
                    )}
                  </div>
                ) : null}
                <div {...stylex.props(recycleBinStyles.cardActions)}>
                  <Button
                    size="small"
                    variant="secondary"
                    icon={<LuRotateCcw size={14} />}
                    disabled={busy}
                    onClick={() => handleRestore(item)}
                  >
                    {t("recycleBin.restore", "恢复")}
                  </Button>
                  <Button
                    size="small"
                    variant="ghost"
                    icon={<LuTrash2 size={14} />}
                    disabled={busy}
                    onClick={() => handlePurge(item)}
                  >
                    {t("recycleBin.purge", "永久删除")}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default RecycleBin;
