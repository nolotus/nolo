import { useRouteStylesheet } from "render/web/useRouteStylesheet";
import { useRuntimeSnapshot } from "app/stateViews/runtime";
import "./ShareImportPage.css";
import React, { Suspense, lazy, useCallback, useEffect, useMemo, useState } from "react";
import { NavLink, useNavigate, useParams } from "app/routing";
import Avatar from "render/web/ui/Avatar";
import { Trash2 as LuTrash2 } from "lucide-react";
import { useAppDispatch, useAppSelector } from "app/store";
import { useToken, useUserId } from "identity";
import { isRecord } from "core/isRecord";
import { read as dbRead, remove, selectById } from "database/dbSlice";
import { shareKey } from "share/keys";
import { DataType } from "create/types";
import { isSystemAdmin } from "core/init";
import {
  formatShareTime,
  extractAgentInfo,
  normalizeAuthorName,
  toPublicAgentKey,
  toSafeTimestamp,
} from "share/helpers";
import {
  fetchSharedRecordFromServer,
  normalizeShareReadServerOrigin,
  resolveShareReadServer,
} from "share/shareReadResolver";
import { fetchLiveSharePass } from "share/liveSharePassClient";
import { getShareTypeLabel } from "share/types";
import type { SharedObject } from "share/types";
import PageLoading from "render/web/ui/PageLoading";
import ShareDialogPreview from "./share/ShareDialogPreview";
import { toast } from "app/utils/toast"
import type { TableMeta } from "render/table/types";

// ─────────────────────────────────────────────────────────────────────

const ShareDocView = lazy(() => import("./share/ShareDocView"));
const ShareDialogRichView = lazy(() => import("./share/ShareDialogRichView"));
const AppSharePreview = lazy(() => import("./share/AppSharePreview"));

// ─────────────────────────────────────────────────────────────────────

const isValidSharedObject = (value: unknown): value is SharedObject => {
  return isRecord(value) && !!value.type;
};

const isPreviewOnlySharedObject = (value: unknown): boolean =>
  isRecord(value) && value.__ssrPreviewOnly === true;

const readLocalShareByKey =
  (dbKey: string) =>
  async (_dispatch: any, _getState: any, extra: any): Promise<SharedObject | null> => {
    const db = extra?.db;
    if (!db || typeof db.get !== "function") return null;
    try {
      const localData = await db.get(dbKey);
      return isValidSharedObject(localData) ? localData : null;
    } catch {
      return null;
    }
  };

const isLocalOnlyOrigin = (value: unknown): boolean => {
  const origin = normalizeShareReadServerOrigin(value);
  if (!origin) return false;
  try {
    const hostname = new URL(origin).hostname;
    return hostname === "127.0.0.1" || hostname === "localhost";
  } catch {
    return false;
  }
};

const tryReadFromShareServer = async (
  dbKey: string,
  server: string | null,
  token?: string | null
): Promise<SharedObject | null> => {
  const result = await fetchSharedRecordFromServer({
    dbKey,
    server,
    token,
  });
  return result && isValidSharedObject(result.record) ? (result.record as SharedObject) : null;
};

interface SharedTablePreview {
  tableMeta: TableMeta;
  rows: Array<Record<string, unknown>>;
}

const isSharedTablePreview = (value: unknown): value is SharedTablePreview => {
  if (!value || typeof value !== "object") return false;
  const preview = value as Record<string, unknown>;
  return !!preview.tableMeta && Array.isArray(preview.rows);
};

const getTablePreviewFromShared = (shared: SharedObject | null): SharedTablePreview | null => {
  const preview = shared?.data?.tablePreview;
  return isSharedTablePreview(preview) ? preview : null;
};

const readSharedTablePreviewFromServer = async (
  token: string,
  server: string | null
): Promise<SharedTablePreview | null> => {
  if (!server) return null;
  try {
    const response = await fetch(`${server}/api/v1/share/${encodeURIComponent(token)}/table`, {
      cache: "no-store",
    });
    if (response.status !== 200) return null;
    const payload = await response.json();
    if (isSharedTablePreview(payload)) return payload;
  } catch {
    return null;
  }
  return null;
};

const ShareImportPage: React.FC = () => {
  useRouteStylesheet("share.css");
  const { token } = useParams<"token">();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const currentToken = useToken();
  const currentUserId = useUserId();
  const { currentServer, localRuntimeOrigin } =
    useRuntimeSnapshot();

  const dbKey = token ? shareKey.create(token) : "";
  const ssrShared = useAppSelector((state) =>
    dbKey ? (selectById(state, dbKey) as SharedObject | undefined) : undefined
  );

  const [shared, setShared] = useState<SharedObject | null>(ssrShared ?? null);
  const [loading, setLoading] = useState(!ssrShared);
  const [error, setError] = useState<string | null>(null);
  const [retrySeed, setRetrySeed] = useState(0);
  const [passcodeState, setPasscodeState] = useState<"none" | "required" | "invalid" | "rate_limited">("none");
  const [passcodeInput, setPasscodeInput] = useState("");
  const [submittedPasscode, setSubmittedPasscode] = useState<string | undefined>(undefined);
  const [canUseRichDialog, setCanUseRichDialog] = useState(false);
  const [isDeletingShare, setIsDeletingShare] = useState(false);
  // Preview + error share one bag so success/clear paths are a single update.
  const [tableView, setTableView] = useState<{
    preview: SharedTablePreview | null;
    error: string | null;
  }>({
    preview: getTablePreviewFromShared(ssrShared ?? null),
    error: null,
  });
  const tablePreview = tableView.preview;
  const tablePreviewError = tableView.error;
  const [tablePreviewLoading, setTablePreviewLoading] = useState(false);

  const shareReadServer = useMemo(
    () =>
      resolveShareReadServer({
        currentOrigin: localRuntimeOrigin,
        currentServer,
      }),
    [localRuntimeOrigin, currentServer]
  );

  const normalizeShareError = (message: string): string => {
    if (message.includes("Failed to fetch data for key")) {
      return "无法读取该分享，可能是链接无效、未发布成功，或内容已被删除。";
    }
    return message || "加载分享内容失败。";
  };

  useEffect(() => {
    const shouldHydrateFullShare = isPreviewOnlySharedObject(ssrShared);
    if (ssrShared && !shouldHydrateFullShare && retrySeed === 0) return;

    let cancelled = false;
    const loadSharedData = async () => {
      if (!token) {
        setError("Invalid share token.");
        setLoading(false);
        return;
      }
      if (!ssrShared && !shouldHydrateFullShare && retrySeed === 0) {
        console.info("[share-page] SSR share miss, loading client-side", {
          dbKey,
          shareReadServer,
        });
      }
      if (!shouldHydrateFullShare) {
        setLoading(true);
      }
      setError(null);

      try {
        // Phase 3 A2: try unified live SharePass first (tokens >= 16 chars); fall back to legacy share-* snapshots on 404.
        const livePassResult = await fetchLiveSharePass(token, shareReadServer, submittedPasscode);
        if (cancelled) return;
        if (livePassResult.status === "ok") {
          setPasscodeState("none");
          setShared(livePassResult.shared);
          return;
        }
        if (
          livePassResult.status === "passcode_required" ||
          livePassResult.status === "passcode_invalid" ||
          livePassResult.status === "rate_limited"
        ) {
          setPasscodeState(
            livePassResult.status === "passcode_required"
              ? "required"
              : livePassResult.status === "passcode_invalid"
                ? "invalid"
                : "rate_limited",
          );
          setShared(null);
          return;
        }
        setPasscodeState("none");

        const remoteFirst = await tryReadFromShareServer(dbKey, shareReadServer, currentToken);
        if (cancelled) return;
        if (remoteFirst) {
          if (!ssrShared && !shouldHydrateFullShare && retrySeed === 0) {
            console.info("[share-page] resolved share from remote fallback", {
              dbKey,
              shareReadServer,
            });
          }
          setShared(remoteFirst);
          void dispatch(
            dbRead({ dbKey, preferredServerOrigin: localRuntimeOrigin ?? currentServer })
          ).catch(() => null);
          return;
        }

        const result = await dispatch(
          dbRead({ dbKey, preferredServerOrigin: localRuntimeOrigin ?? currentServer })
        ).unwrap();
        if (cancelled) return;
        if (!isValidSharedObject(result)) {
          setError("Share not found or invalid.");
          return;
        }
        setShared(result);
      } catch (e: any) {
        if (cancelled) return;
        try {
          const localFallback = await (dispatch as any)(readLocalShareByKey(dbKey));
          if (!cancelled && localFallback) { setShared(localFallback); return; }
          const remoteFallback = await tryReadFromShareServer(dbKey, shareReadServer, currentToken);
          if (!cancelled && remoteFallback) { setShared(remoteFallback); return; }
        } catch (fallbackError: any) {
          if (!cancelled) setError(normalizeShareError(String(fallbackError?.message || "")));
          return;
        }
        setError(normalizeShareError(String(e?.message || "")));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void loadSharedData();
    return () => { cancelled = true; };
  }, [currentServer, currentToken, dbKey, dispatch, localRuntimeOrigin, retrySeed, shareReadServer, ssrShared, submittedPasscode, token]);

  useEffect(() => {
    setCanUseRichDialog(
      shared?.type === DataType.DIALOG && !isPreviewOnlySharedObject(shared)
    );
  }, [shared]);

  useEffect(() => {
    const nextPreview = getTablePreviewFromShared(shared);
    if (nextPreview) {
      setTableView({ preview: nextPreview, error: null });
    }
  }, [shared]);

  useEffect(() => {
    if (!token || !shared || shared.type !== DataType.TABLE) return;
    const liveMode =
      (shared.data as unknown as Record<string, unknown> | undefined)?.mode === "live" ||
      (shared.meta as unknown as Record<string, unknown> | undefined)?.mode === "live";
    if (!liveMode) return;
    const hasInitialTablePreview = Boolean(getTablePreviewFromShared(shared));

    const originServer = normalizeShareReadServerOrigin(
      (shared.data as unknown as Record<string, unknown> | undefined)?.originServer ??
        (shared.meta as unknown as Record<string, unknown> | undefined)?.originServer
    );
    const currentOrigin =
      typeof window === "undefined" ? null : normalizeShareReadServerOrigin(window.location.origin);

    const tableServer = resolveShareReadServer({
      currentOrigin,
      currentServer,
      originServer,
    });

    let cancelled = false;
    let intervalId: number | null = null;
    let latestRequestId = 0;

    const clearRefreshInterval = () => {
      if (intervalId !== null) {
        window.clearInterval(intervalId);
        intervalId = null;
      }
    };

    const loadTablePreview = async () => {
      const requestId = ++latestRequestId;
      setTablePreviewLoading(true);
      const preview = await readSharedTablePreviewFromServer(token, tableServer);
      if (cancelled || requestId !== latestRequestId) return;
      if (preview) {
        setTableView({ preview, error: null });
      } else {
        setTableView((current) => ({
          preview: current.preview,
          error: "暂时无法读取表格内容。",
        }));
      }
      setTablePreviewLoading(false);
    };

    if (!hasInitialTablePreview) {
      void loadTablePreview();
    }
    const startRefreshInterval = () => {
      clearRefreshInterval();
      if (document.visibilityState !== "visible") return;
      intervalId = window.setInterval(() => {
        if (document.visibilityState !== "visible") {
          clearRefreshInterval();
          return;
        }
        void loadTablePreview();
      }, 15_000);
    };

    const handleWindowFocus = () => {
      if (document.visibilityState !== "visible") return;
      void loadTablePreview();
      startRefreshInterval();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void loadTablePreview();
        startRefreshInterval();
        return;
      }
      clearRefreshInterval();
    };

    if (document.visibilityState === "visible") {
      startRefreshInterval();
    }
    window.addEventListener("focus", handleWindowFocus);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      cancelled = true;
      clearRefreshInterval();
      window.removeEventListener("focus", handleWindowFocus);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [currentServer, shared, token]);

  const dialogMessages = useMemo<any[]>(() => {
    if (shared?.type !== DataType.DIALOG) return [];
    const d = shared.data;
    return Array.isArray(d?.messages) ? d.messages
      : Array.isArray(d?.history) ? d.history
      : [];
  }, [shared]);
  const tableColumns = useMemo(() => tablePreview?.tableMeta?.columns ?? [], [tablePreview]);
  const tableRows = useMemo(() => tablePreview?.rows ?? [], [tablePreview]);
  const tableOriginServer =
    (shared?.data as Record<string, unknown> | undefined)?.originServer ??
    (shared?.meta as Record<string, unknown> | undefined)?.originServer;
  const tableUnavailableMessage = isLocalOnlyOrigin(tableOriginServer)
    ? "这个 live table 分享来自本地开发环境，线上节点无法实时读取。请从公开节点重新分享，或改用 snapshot 分享。"
    : "此表暂无可显示的数据。";

  const title = shared?.meta?.title || "Shared Content";
  const description = shared?.meta?.description || "";
  const authorName = normalizeAuthorName(shared?.meta?.authorName);
  const authorId = shared?.meta?.authorId;
  const authorAvatar = shared?.meta?.authorAvatar;
  const inferredAgentInfo = useMemo(
    () => shared ? extractAgentInfo(shared.type, shared.data ?? {}) : {},
    [shared]
  );
  const agentName =
    shared?.meta?.sourceAgentName ||
    inferredAgentInfo.sourceAgentName ||
    "";
  const agentPath = useMemo(() => {
    const publicAgentKey = toPublicAgentKey(
      shared?.meta?.sourceAgentKey || inferredAgentInfo.sourceAgentKey
    );
    return publicAgentKey ? `/${encodeURIComponent(publicAgentKey)}` : null;
  }, [inferredAgentInfo.sourceAgentKey, shared?.meta?.sourceAgentKey]);
  const topBarTitle = title;
  const shouldShowAuthor = Boolean(authorName);
  const authorPath = authorId ? `/profile/${encodeURIComponent(authorId)}` : null;
  const shareDate =
    toSafeTimestamp(shared?.meta?.createdAt) ||
    toSafeTimestamp(shared?.updatedAt) ||
    toSafeTimestamp(shared?.createdAt);
  const canDeleteShare = Boolean(
    shared &&
    dbKey &&
    currentToken &&
    (
      (currentUserId && authorId === currentUserId) ||
      (
        shared.meta?.visibility === "community" &&
        isSystemAdmin(currentUserId)
      )
    )
  );

  const handleDeleteShare = useCallback(async () => {
    if (!dbKey || isDeletingShare) return;
    setIsDeletingShare(true);
    try {
      await (dispatch as any)(remove({ dbKey })).unwrap();
      toast.success("分享已删除");
      navigate("/life/shares", { replace: true });
    } catch (err: any) {
      toast.error(`删除失败：${err?.message || "未知错误"}`);
    } finally {
      setIsDeletingShare(false);
    }
  }, [dbKey, dispatch, isDeletingShare, navigate]);

  const handleTableWheel = useCallback((event: React.WheelEvent<HTMLDivElement>) => {
    const scroller = event.currentTarget;
    if (scroller.scrollWidth <= scroller.clientWidth) return;
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;

    event.preventDefault();
    scroller.scrollLeft += event.deltaY;
  }, []);

  if (loading) {
    return <PageLoading message="正在加载分享内容..." />;
  }

  if (passcodeState !== "none") {
    return (
      <div className="ShareImportPage-root">
        <div className="ShareImportPage-errorCard">
          <h1>需要访问口令</h1>
          <p>
            {passcodeState === "invalid"
              ? "口令不正确，请重新输入。"
              : passcodeState === "rate_limited"
                ? "尝试次数过多，请稍后再试。"
                : "该分享链接已启用口令保护，请输入访问口令查看内容。"}
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!passcodeInput.trim()) return;
              setSubmittedPasscode(passcodeInput.trim());
              setRetrySeed((seed) => seed + 1);
            }}
            className="ShareImportPage-errorActions"
          >
            <input
              type="password"
              value={passcodeInput}
              onChange={(e) => setPasscodeInput(e.target.value)}
              placeholder="输入访问口令"
              aria-label="访问口令"
              style={{ padding: "6px 10px", borderRadius: 6, border: "1px solid var(--border, #d1d5db)" }}
            />
            <button type="submit" className="ShareImportPage-retryBtn">
              打开分享
            </button>
          </form>
        </div>
      </div>
    );
  }

  if (error || !shared) {
    return (
      <div className="ShareImportPage-root">
        <div className="ShareImportPage-errorCard">
          <h1>无法打开分享</h1>
          <p>{error || "分享内容暂不可用。"}</p>
          <div className="ShareImportPage-errorActions">
            <button
              type="button"
              className="ShareImportPage-retryBtn"
              onClick={() => setRetrySeed((seed) => seed + 1)}
            >
              重试
            </button>
            <NavLink to="/" className="ShareImportPage-homeLink">
              返回首页
            </NavLink>
          </div>
        </div>

      </div>
    );
  }

  return (
    <div className="ShareImportPage-root">
      <header className={`ShareImportPage-topBar${shared.type === DataType.DOC ? " ShareImportPage-topBar--doc" : ""}`}>
        <div className="ShareImportPage-topBarMain">
          <div className="ShareImportPage-titleBlock">
            {shared.type === DataType.DOC ? (
              <div className="ShareImportPage-breadcrumb">
                <NavLink to="/explore" className="ShareImportPage-breadcrumbLink">发现</NavLink>
                <span className="ShareImportPage-breadcrumbSeparator">/</span>
                <span className="ShareImportPage-breadcrumbCurrent">社区分享</span>
              </div>
            ) : (
              <h1 className="ShareImportPage-pageTitle">{topBarTitle}</h1>
            )}
            {shared.type !== DataType.DOC && description && (
              <p className="ShareImportPage-pageDescription">{description}</p>
            )}
          </div>
          {agentName && (
            agentPath ? (
              <NavLink to={agentPath} className="ShareImportPage-agentCta">
                <span className="ShareImportPage-agentCtaEyebrow">相关 Agent</span>
                <span className="ShareImportPage-agentCtaTitle">与 {agentName} 对话</span>
              </NavLink>
            ) : (
              <div className="ShareImportPage-agentCard">
                <span className="ShareImportPage-agentCtaEyebrow">相关 Agent</span>
                <span className="ShareImportPage-agentCtaTitle">{agentName}</span>
              </div>
            )
          )}
        </div>
      </header>

      <div className={`ShareImportPage-metaHeader${shared.type === DataType.DOC ? " ShareImportPage-metaHeader--doc" : ""}`}>
        <div className="ShareImportPage-author">
          {shouldShowAuthor && authorPath ? (
            <NavLink to={authorPath} className="ShareImportPage-authorLink">
              <Avatar name={authorName} src={authorAvatar} size="medium" />
              <div className="ShareImportPage-authorInfo">
                <span className="ShareImportPage-authorName">{authorName}</span>
                <span className="ShareImportPage-date">{formatShareTime(shareDate)}</span>
              </div>
            </NavLink>
          ) : (
            <>
              {shouldShowAuthor && <Avatar name={authorName} src={authorAvatar} size="medium" />}
              <div className="ShareImportPage-authorInfo">
                {shouldShowAuthor && <span className="ShareImportPage-authorName">{authorName}</span>}
                <span className="ShareImportPage-date">{formatShareTime(shareDate)}</span>
              </div>
            </>
          )}
        </div>
        {canDeleteShare && (
          <button
            type="button"
            className="ShareImportPage-deleteBtn"
            onClick={handleDeleteShare}
            disabled={isDeletingShare}
            aria-label="删除分享"
            title="删除分享"
          >
            <LuTrash2 size={16} aria-hidden="true" />
            <span>{isDeletingShare ? "删除中..." : "删除"}</span>
          </button>
        )}
      </div>

      {shared.type === DataType.DOC ? (
        <Suspense fallback={<PageLoading message="正在渲染分享内容..." fullHeight={false} />}>
          <ShareDocView
            shared={shared}
            token={token!}
            fallbackTitle={title}
          />
        </Suspense>
      ) : shared.type === DataType.DIALOG ? (
        canUseRichDialog ? (
          <Suspense fallback={<ShareDialogPreview messages={dialogMessages} />}>
            <ShareDialogRichView messages={dialogMessages} />
          </Suspense>
        ) : (
          <ShareDialogPreview messages={dialogMessages} />
        )
      ) : shared.type === DataType.APP ? (
        <Suspense fallback={<PageLoading message="正在渲染分享内容..." fullHeight={false} />}>
          <AppSharePreview shared={shared} />
        </Suspense>
      ) : shared.type === DataType.TABLE ? (
        <div className="ShareImportPage-table">
          <div className="ShareImportPage-tableCard">
            {tablePreviewLoading && !tablePreview ? (
              <p className="ShareImportPage-tableHint">正在加载表格内容...</p>
            ) : tableColumns.length === 0 ? (
              <p className="ShareImportPage-tableHint">{tableUnavailableMessage}</p>
            ) : (
              <>
                {tablePreviewError && (
                  <p className="ShareImportPage-tableHint">{tablePreviewError}</p>
                )}
                <p className="ShareImportPage-tableScrollHint">左右滚动查看更多列</p>
                <div className="ShareImportPage-tableScroller" onWheel={handleTableWheel}>
                <table className="ShareImportPage-tableGrid">
                  <thead>
                    <tr>
                      {tableColumns.map((column) => (
                        <th key={column.id}>{column.label || column.name}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {tableRows.length > 0 ? (
                      tableRows.map((row, rowIndex) => (
                        <tr key={String(row.dbKey ?? row.rowId ?? rowIndex)}>
                          {tableColumns.map((column) => (
                            <td key={column.id}>{String(row[column.name] ?? "")}</td>
                          ))}
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={Math.max(tableColumns.length, 1)} className="ShareImportPage-tableEmptyCell">
                          {tableUnavailableMessage}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
                </div>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="ShareImportPage-unsupported">
          <p className="ShareImportPage-typeLabel">{getShareTypeLabel(shared.type)} 分享暂不支持预览。</p>
        </div>
      )}


    </div>
  );
};

export default ShareImportPage;
