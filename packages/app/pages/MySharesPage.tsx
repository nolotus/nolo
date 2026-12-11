import { useRemoteServer } from "app/settings/storeRuntimeServer";
import * as stylex from "@stylexjs/stylex";
import React, { useCallback, useEffect, useState } from "react";
import { NavLink } from "app/routing";
import {
  FileText as LuFileText,
  LayoutDashboard as LuLayoutDashboard,
  MessageSquare as LuMessageSquare,
  Table as LuTable,
  Trash2 as LuTrash2,
} from "lucide-react";
import { useTranslation } from "app/i18n/react";
import { useAppDispatch } from "app/store";
import { useToken, useUserId } from "identity";
import { remove } from "database/dbSlice";
import type { ShareSummary } from "share/types";
import { createWebSharePath } from "share/link";
import { formatShareTime } from "share/helpers";
import { loadOwnerShares } from "share/loadOwnerShares";
import {
  listOwnerSharePasses,
  revokeLiveSharePass,
  type LiveSharePassSummaryItem,
} from "share/liveSharePassClient";
import { getShareTypeLabel } from "share/types";
import { toast } from "app/utils/toast"
import { DataType } from "create/types";
import { coverStyles, mySharesPageStyles as styles } from "./MySharesPageStyles";

const PAGE_SIZE = 30;

const getShareTypeIcon = (type: ShareSummary["type"]) => {
  if (type === DataType.DOC) return LuFileText;
  if (type === DataType.DIALOG) return LuMessageSquare;
  if (type === DataType.APP) return LuLayoutDashboard;
  if (type === DataType.TABLE) return LuTable;
  return LuFileText;
};

const MySharesPage: React.FC = () => {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const userId = useUserId();
  const currentToken = useToken();
  const currentServer = useRemoteServer();
  const [shares, setShares] = useState<ShareSummary[]>([]);
  const [livePasses, setLivePasses] = useState<LiveSharePassSummaryItem[]>([]);
  const [revokingPassIds, setRevokingPassIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [deletingTokens, setDeletingTokens] = useState<Set<string>>(new Set());

  const fetchShares = useCallback(
    async () => {
      if (!userId || !currentToken) return;
      setLoading(true);
      setError(null);

      try {
        const [items, passes] = await Promise.all([
          loadOwnerShares({
            server: currentServer,
            userId,
            token: currentToken,
            pageSize: 200,
          }),
          listOwnerSharePasses(
            currentServer || (typeof window !== "undefined" ? window.location.origin : null),
            currentToken,
          ).catch(() => []),
        ]);
        setShares(items);
        setLivePasses(passes);
        setVisibleCount(PAGE_SIZE);
      } catch (err: any) {
        setError(err?.message || t("myShares.loadError", "加载分享列表失败"));
      } finally {
        setLoading(false);
      }
    },
    [currentServer, currentToken, t, userId]
  );

  useEffect(() => {
    void fetchShares();
  }, [fetchShares]);

  const handleRevokePass = useCallback(
    async (pass: LiveSharePassSummaryItem) => {
      const apiBase =
        currentServer || (typeof window !== "undefined" ? window.location.origin : "");
      if (!apiBase || !currentToken) return;
      setRevokingPassIds((prev) => new Set(prev).add(pass.passId));
      try {
        await revokeLiveSharePass({
          server: apiBase,
          authToken: currentToken,
          passId: pass.passId,
          targetKind: pass.targetKind,
          targetId: pass.targetId,
        });
        setLivePasses((prev) =>
          prev.map((item) =>
            item.passId === pass.passId
              ? { ...item, active: false, revokedAt: new Date().toISOString() }
              : item,
          ),
        );
        toast.success(t("myShares.revoked", "分享链接已撤回"));
      } catch (err: any) {
        toast.error(
          t("myShares.revokeFailed", "撤回失败：{{error}}", {
            error: err?.message || t("unknown"),
          }),
        );
      } finally {
        setRevokingPassIds((prev) => {
          const next = new Set(prev);
          next.delete(pass.passId);
          return next;
        });
      }
    },
    [currentServer, currentToken, t],
  );

  const handleDelete = useCallback(
    async (token: string) => {
      const dbKey = `share-${token}`;
      setDeletingTokens((prev) => new Set(prev).add(token));
      try {
        await (dispatch as any)(remove({ dbKey })).unwrap();
        setShares((prev) => prev.filter((s) => s.token !== token));
        setVisibleCount((prev) => Math.max(PAGE_SIZE, prev - 1));
        toast.success(t("myShares.deleted", "分享已删除"));
      } catch (err: any) {
        toast.error(t("myShares.deleteFailed", "删除失败：{{error}}", { error: err?.message || t("unknown") }));
      } finally {
        setDeletingTokens((prev) => {
          const next = new Set(prev);
          next.delete(token);
          return next;
        });
      }
    },
    [dispatch, t]
  );

  if (!userId) {
    return (
      <div {...stylex.props(styles.root)}>
        <div {...stylex.props(styles.empty)}>
          {t("myShares.requireLogin", "请先登录后查看你的分享。")}
        </div>
      </div>
    );
  }

  return (
    <div {...stylex.props(styles.root)}>
      <header {...stylex.props(styles.header)}>
        <div>
          <h1 {...stylex.props(styles.headerTitle)}>{t("myShares.title", "我的分享")}</h1>
          <p {...stylex.props(styles.headerText)}>{t("myShares.subtitle", "你发布和分享出去的页面、对话、表格与应用。")}</p>
        </div>
        <NavLink to="/share/community" {...stylex.props(styles.communityLink)}>
          {t("myShares.browseCommunity", "浏览社区")}
        </NavLink>
      </header>

      {loading && (
        <div {...stylex.props(styles.status)}>
          {t("myShares.loading", "正在加载...")}
        </div>
      )}
      {error && !loading && (
        <div {...stylex.props(styles.status)}>{error}</div>
      )}
      {!loading && !error && shares.length === 0 && livePasses.length === 0 && (
        <div {...stylex.props(styles.empty)}>
          <p>{t("myShares.empty", "还没有任何分享。")}</p>
          <p>{t("myShares.emptyHint", "在文章、对话或表格页面点击分享按钮即可创建。")}</p>
        </div>
      )}

      {!loading && livePasses.length > 0 && (
        <div {...stylex.props(styles.list)}>
          {livePasses.map((pass) => {
            const shareType =
              pass.targetKind === "dialog"
                ? DataType.DIALOG
                : pass.targetKind === "table"
                  ? DataType.TABLE
                  : pass.targetKind === "app"
                    ? DataType.APP
                    : DataType.DOC;
            return (
              <article key={pass.passId} {...stylex.props(styles.item)}>
                <div {...stylex.props(styles.cover, coverStyles[shareType as keyof typeof coverStyles])}>
                  {React.createElement(getShareTypeIcon(shareType), {
                    size: 26,
                    "aria-hidden": true,
                  })}
                </div>
                {pass.active && (
                  <button
                    type="button"
                    {...stylex.props(styles.deleteBtn)}
                    disabled={revokingPassIds.has(pass.passId)}
                    onClick={() => void handleRevokePass(pass)}
                    aria-label={t("myShares.revoke", "撤回分享")}
                    title={t("myShares.revoke", "撤回分享")}
                  >
                    <LuTrash2 size={16} aria-hidden="true" />
                  </button>
                )}
                <div {...stylex.props(styles.itemMain)}>
                  <div {...stylex.props(styles.itemTitle)}>
                    {pass.label || pass.targetId}
                  </div>
                  <div {...stylex.props(styles.itemMeta)}>
                    <span {...stylex.props(styles.badge)}>
                      {getShareTypeLabel(shareType)}
                    </span>
                    <span {...stylex.props(styles.visibility)}>
                      {pass.active
                        ? pass.hasPasscode
                          ? t("myShares.liveProtected", "实时 · 口令保护")
                          : t("myShares.liveActive", "实时生效中")
                        : pass.revokedAt
                          ? t("myShares.statusRevoked", "已撤回")
                          : t("myShares.statusExpired", "已过期")}
                    </span>
                    <span {...stylex.props(styles.time)}>
                      {formatShareTime(Date.parse(pass.createdAt) || Date.now())}
                    </span>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {!loading && shares.length > 0 && (
        <div {...stylex.props(styles.list)}>
          {shares.slice(0, visibleCount).map((share) => (
            <article key={share.token} {...stylex.props(styles.item)}>
              {share.coverImage ? (
                <NavLink
                  to={createWebSharePath(share.token)}
                  {...stylex.props(styles.cover)}
                  aria-label={share.title || t("unknown", "未命名")}
                >
                  <img {...stylex.props(styles.coverImage)} src={share.coverImage} alt="" />
                </NavLink>
              ) : (
                <NavLink
                  to={createWebSharePath(share.token)}
                  {...stylex.props(styles.cover, coverStyles[share.type as keyof typeof coverStyles])}
                  aria-label={share.title || t("unknown", "未命名")}
                >
                  {React.createElement(getShareTypeIcon(share.type), {
                    size: 26,
                    "aria-hidden": true,
                  })}
                </NavLink>
              )}
              <button
                type="button"
                {...stylex.props(styles.deleteBtn)}
                disabled={deletingTokens.has(share.token)}
                onClick={() => void handleDelete(share.token)}
                aria-label={t("delete", "删除")}
                title={t("delete", "删除")}
              >
                <LuTrash2 size={16} aria-hidden="true" />
              </button>
              <div {...stylex.props(styles.itemMain)}>
                <NavLink
                  to={createWebSharePath(share.token)}
                  {...stylex.props(styles.itemTitle)}
                >
                  {share.title || t("unknown", "未命名")}
                </NavLink>
                <div {...stylex.props(styles.itemMeta)}>
                  <span {...stylex.props(styles.badge)}>
                    {getShareTypeLabel(share.type)}
                  </span>
                  <span {...stylex.props(styles.visibility)}>
                    {share.visibility === "community"
                      ? t("share_visibility_public", "公开")
                      : t("share_visibility_private", "私人")}
                  </span>
                  <span {...stylex.props(styles.time)}>
                    {formatShareTime(
                      share.updatedAt && share.updatedAt > share.createdAt
                        ? share.updatedAt
                        : share.createdAt
                    )}
                  </span>
                </div>
                {(share.agentName || share.description) && (
                  <p {...stylex.props(styles.itemDescription)}>
                    {share.agentName || share.description}
                  </p>
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      {visibleCount < shares.length && !loading && (
        <div {...stylex.props(styles.loadMore)}>
          <button
            type="button"
            {...stylex.props(styles.loadMoreBtn)}
            onClick={() => setVisibleCount((prev) => prev + PAGE_SIZE)}
          >
            {t("myShares.loadMore", "加载更多")}
          </button>
        </div>
      )}
    </div>
  );
};

export default MySharesPage;
