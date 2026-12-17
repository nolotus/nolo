import { useRouteStylesheet } from "render/web/useRouteStylesheet";
import { useCurrentServer } from "app-contracts/storeRuntimeServer";
import "./AgentInboxPage.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "app-contracts/routing";
import { ArrowLeft as LuArrowLeft, Inbox as LuInbox, Mail as LuMail, RefreshCw as LuRefreshCw, Trash2 as LuTrash2, X as LuX } from "lucide-react";
import { useAppSelector } from "app/store";
import { selectById } from "database/dbSlice";
import { useToken } from "identity";
import { useFetchData } from "app/hooks";
import { Agent } from "app-contracts/types";
import Button from "render/web/ui/Button";
import PageLoading from "render/web/ui/PageLoading";
import type { EmailRecord } from "database/email";
import {
  buildAgentEmailBindingSummary,
  formatDateValue,
} from "./agentDisplayUtils";
import { buildThemedEmailSrcDoc, resolveEmailBody, type EmailThemePalette } from "./emailBody";
import { deleteAgentInboxEmail, listAgentInboxEmails } from "app/email/agentEmailRpc";
import { toErrorMessage } from "core/errorMessage";
import { isRecord } from "core/isRecord";
import { asOptionalTrimmedString } from "core/optionalString";
import { asTrimmedString } from "core/trimmedString";

interface AgentInboxPageProps {
  agentKey?: string;
}

const formatParticipant = (value?: { email?: string; name?: string }) => {
  const email = asTrimmedString(value?.email);
  const name = asTrimmedString(value?.name);
  if (name && email) return `${name} <${email}>`;
  return email || name || "—";
};

const readDocumentEmailPalette = (): EmailThemePalette => {
  if (typeof document === "undefined") {
    return {
      isDark: false,
      bg: "#ffffff",
      text: "#1f2937",
      muted: "#6b7280",
      border: "rgba(0,0,0,0.1)",
      link: "#2563eb",
    };
  }
  const root = document.documentElement;
  const isDark = root.getAttribute("data-theme") === "dark";
  const styles = typeof window !== "undefined" ? window.getComputedStyle(root) : null;
  return {
    isDark,
    bg: styles?.getPropertyValue("--surface")?.trim() || styles?.getPropertyValue("--bg")?.trim() || (isDark ? "#14161a" : "#ffffff"),
    text: styles?.getPropertyValue("--text")?.trim() || (isDark ? "#e5e7eb" : "#1f2937"),
    muted: styles?.getPropertyValue("--textSecondary")?.trim() || (isDark ? "#9ca3af" : "#6b7280"),
    border: styles?.getPropertyValue("--border")?.trim() || (isDark ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.1)"),
    link: styles?.getPropertyValue("--primary")?.trim() || (isDark ? "#60a5fa" : "#2563eb"),
  };
};

const isEmailRecord = (value: unknown): value is EmailRecord =>
  isRecord(value) && typeof value.subject === "string";

const AgentInboxPage = ({ agentKey: agentKeyProp }: AgentInboxPageProps) => {
  useRouteStylesheet("workspace-pages.css");
  const params = useParams() as Record<string, string | undefined>;
  const agentPageKey = params.agentPageKey;
  const agentKey =
    asOptionalTrimmedString(agentKeyProp) ??
    asOptionalTrimmedString(agentPageKey) ??
    "";
  const server = useCurrentServer();
  const token = useToken();
  const item = useAppSelector((state) => selectById(state, agentKey)) as Agent | undefined;

  const { isLoading: isAgentLoading } = useFetchData<Agent>(agentKey);

  const agentAuthorityServer =
    item?.authorityServer || item?.originServer || server || "";
  const emailBinding = useMemo(
    () =>
      buildAgentEmailBindingSummary(
        item as Agent & { meta?: Record<string, unknown> }
      ),
    [item]
  );
  const primaryMailbox = emailBinding.primaryEmail || emailBinding.identities[0]?.emailAddress;

  const [emails, setEmails] = useState<EmailRecord[]>([]);
  const [inboxError, setInboxError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [inboxLoading, setInboxLoading] = useState(false);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [selectedEmail, setSelectedEmail] = useState<EmailRecord | null>(null);
  const [adaptDarkEmail, setAdaptDarkEmail] = useState(true);
  const [themePalette, setThemePalette] = useState<EmailThemePalette>(() => readDocumentEmailPalette());
  const mountedRef = useRef(true);
  const loadGenRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadGenRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
    const syncPalette = () => setThemePalette(readDocumentEmailPalette());
    syncPalette();
    const observer = new MutationObserver(syncPalette);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "class", "style"],
    });
    return () => observer.disconnect();
  }, []);
  // Previews are derived from the stored body each render otherwise: the list
  // runs QP decoding + tag stripping per mail on every selection change.
  const mailRows = useMemo(
    () => emails.map((mail) => ({ mail, body: resolveEmailBody(mail) })),
    [emails]
  );

  const loadInbox = useCallback(async () => {
    const gen = ++loadGenRef.current;
    if (!primaryMailbox) return;
    if (!agentAuthorityServer || !token) {
      setInboxError("请先登录后再查看收件箱。");
      return;
    }
    setInboxLoading(true);
    setInboxError(null);
    setActionError(null);
    try {
      const payload = await listAgentInboxEmails({
        serverOrigin: agentAuthorityServer,
        token,
        agentId: agentKey,
        limit: 50,
      });
      if (!mountedRef.current || gen !== loadGenRef.current) return;
      const rows = Array.isArray(payload) ? payload.filter(isEmailRecord) : [];
      setEmails(rows);
      setSelectedEmail((prev) => {
        if (prev && rows.some((row) => row.dbKey === prev.dbKey)) {
          return rows.find((row) => row.dbKey === prev.dbKey) ?? null;
        }
        return rows[0] ?? null;
      });
    } catch (error: unknown) {
      if (!mountedRef.current || gen !== loadGenRef.current) return;
      setInboxError(toErrorMessage(error));
      setEmails([]);
    } finally {
      if (mountedRef.current && gen === loadGenRef.current) {
        setInboxLoading(false);
      }
    }
  }, [agentAuthorityServer, agentKey, primaryMailbox, token]);

  const handleDeleteEmail = useCallback(
    async (target: EmailRecord) => {
      if (!agentAuthorityServer || !token || deletingKey) return;
      setDeletingKey(target.dbKey);
      setActionError(null);
      try {
        await deleteAgentInboxEmail({
          serverOrigin: agentAuthorityServer,
          token,
          dbKey: target.dbKey,
        });
        if (!mountedRef.current) return;
        setEmails((prev) => {
          const idx = prev.findIndex((m) => m.dbKey === target.dbKey);
          const next = prev.filter((m) => m.dbKey !== target.dbKey);
          setSelectedEmail((cur) => {
            if (!cur || cur.dbKey !== target.dbKey) return cur;
            return next[idx] ?? next[idx - 1] ?? null;
          });
          return next;
        });
      } catch (error: unknown) {
        if (!mountedRef.current) return;
        setActionError(`删除失败：${toErrorMessage(error)}`);
      } finally {
        if (mountedRef.current) {
          setDeletingKey(null);
        }
      }
    },
    [agentAuthorityServer, deletingKey, token]
  );

  useEffect(() => {
    if (!primaryMailbox) return;
    void loadInbox();
  }, [loadInbox, primaryMailbox]);

  const selectedBody = useMemo(
    () => (selectedEmail ? resolveEmailBody(selectedEmail) : null),
    [selectedEmail]
  );
  const themedHtmlSrcDoc = useMemo(() => {
    if (selectedBody?.kind !== "html") return null;
    return buildThemedEmailSrcDoc(selectedBody.content, {
      ...themePalette,
      adaptDarkColors: adaptDarkEmail,
    });
  }, [adaptDarkEmail, selectedBody, themePalette]);

  if (!agentKey) {
    return (
      <div className="agent-inbox-page">
        <div className="agent-inbox-page__container">
          <p>无效的 Agent 链接。</p>
        </div>
      </div>
    );
  }

  if (isAgentLoading && !item) {
    return (
      <div className="agent-inbox-page">
        <PageLoading />
      </div>
    );
  }

  const agentName = asOptionalTrimmedString(item?.name) ?? agentKey;

  return (
    <div className="agent-inbox-page">
      <div className="agent-inbox-page__container">
        <header className="agent-inbox-page__header">
          <div className="agent-inbox-page__header-left">
            <Link to={`/${agentKey}`} className="agent-inbox-page__back">
              <LuArrowLeft size={15} aria-hidden="true" />
              <span>返回</span>
            </Link>
            <span className="agent-inbox-page__divider" aria-hidden="true" />
            <LuInbox size={17} aria-hidden="true" />
            <h1 className="agent-inbox-page__title">{agentName} · 收件箱</h1>
            {primaryMailbox ? (
              <span className="agent-inbox-page__mailbox">{primaryMailbox}</span>
            ) : null}
          </div>
          <div className="agent-inbox-page__header-right">
            {emails.length > 0 ? (
              <span className="agent-inbox-page__count">{emails.length} 封</span>
            ) : null}
            {primaryMailbox ? (
              <Button
                variant="secondary"
                size="small"
                onClick={() => void loadInbox()}
                disabled={inboxLoading}
                icon={<LuRefreshCw size={14} />}
              >
                {inboxLoading ? "刷新中…" : "刷新"}
              </Button>
            ) : null}
          </div>
        </header>

        {!primaryMailbox ? (
          <section className="agent-inbox-page__empty">
            <LuMail size={28} aria-hidden="true" />
            <p>该 Agent 尚未绑定受控域名邮箱，绑定后才会出现收件箱。</p>
            <Link to={`/${agentKey}`}>回到 Agent 详情查看邮箱绑定</Link>
          </section>
        ) : inboxError ? (
          <section className="agent-inbox-page__empty agent-inbox-page__empty--error">
            <p>{inboxError}</p>
            <Button variant="secondary" size="small" onClick={() => void loadInbox()}>
              重试
            </Button>
          </section>
        ) : inboxLoading && emails.length === 0 ? (
          <PageLoading />
        ) : emails.length === 0 ? (
          <section className="agent-inbox-page__empty">
            <p>收件箱暂无邮件。</p>
          </section>
        ) : (
          <div className={`agent-inbox-page__workspace ${selectedEmail ? "has-selection" : ""}`}>
            <ul className="agent-inbox-page__list">
              {mailRows.map(({ mail, body }) => {
                const isSelected = selectedEmail?.dbKey === mail.dbKey;
                const isDeleting = deletingKey === mail.dbKey;
                return (
                  <li key={mail.dbKey} className="agent-inbox-page__list-row">
                    <button
                      type="button"
                      className={`agent-inbox-page__item agent-inbox-page__item--clickable${isSelected ? " is-selected" : ""}`}
                      onClick={() => {
                        setActionError(null);
                        setSelectedEmail(mail);
                      }}
                    >
                      <div className="agent-inbox-page__item-head">
                        <span className="agent-inbox-page__subject">
                          {asOptionalTrimmedString(mail.subject) ?? "（无主题）"}
                        </span>
                        <time className="agent-inbox-page__time">
                          {formatDateValue(mail.updatedAt || mail.createdAt, "MM-dd HH:mm")}
                        </time>
                      </div>
                      <p className="agent-inbox-page__from">
                        来自 {formatParticipant(mail.from)}
                      </p>
                      {body.previewText ? (
                        <p className="agent-inbox-page__preview">{body.previewText}</p>
                      ) : null}
                    </button>
                    <button
                      type="button"
                      className="agent-inbox-page__row-delete"
                      title="删除邮件"
                      aria-label="删除邮件"
                      disabled={isDeleting || deletingKey !== null}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteEmail(mail);
                      }}
                    >
                      <LuTrash2 size={14} aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>
            {selectedEmail ? (
              <div className="agent-inbox-page__detail">
                <div className="agent-inbox-page__detail-toolbar">
                  <button
                    type="button"
                    className="agent-inbox-page__back agent-inbox-page__mobile-back"
                    onClick={() => setSelectedEmail(null)}
                  >
                    <LuArrowLeft size={16} aria-hidden="true" />
                    <span>返回列表</span>
                  </button>
                  <div className="agent-inbox-page__detail-actions">
                    {themePalette.isDark && selectedBody?.kind === "html" ? (
                      <button
                        type="button"
                        className="agent-inbox-page__detail-theme-toggle"
                        onClick={() => setAdaptDarkEmail((prev) => !prev)}
                      >
                        {adaptDarkEmail ? "查看原色" : "适配夜间"}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="agent-inbox-page__detail-delete"
                      disabled={deletingKey !== null}
                      onClick={() => void handleDeleteEmail(selectedEmail)}
                    >
                      <LuTrash2 size={15} aria-hidden="true" />
                      <span>{deletingKey === selectedEmail.dbKey ? "删除中…" : "删除"}</span>
                    </button>
                    <button
                      type="button"
                      className="agent-inbox-page__detail-close"
                      onClick={() => setSelectedEmail(null)}
                      aria-label="关闭详情"
                    >
                      <LuX size={18} aria-hidden="true" />
                    </button>
                  </div>
                </div>
                {actionError ? (
                  <p className="agent-inbox-page__action-error">{actionError}</p>
                ) : null}
                <div className="agent-inbox-page__detail-head">
                  <h2 className="agent-inbox-page__detail-subject">
                    {asOptionalTrimmedString(selectedEmail.subject) ?? "（无主题）"}
                  </h2>
                  <div className="agent-inbox-page__detail-meta">
                    <span className="agent-inbox-page__detail-from">
                      来自 {formatParticipant(selectedEmail.from)}
                    </span>
                    <time className="agent-inbox-page__detail-time">
                      {formatDateValue(selectedEmail.updatedAt || selectedEmail.createdAt, "yyyy-MM-dd HH:mm")}
                    </time>
                  </div>
                  {selectedEmail.to?.length ? (
                    <p className="agent-inbox-page__detail-to">
                      收件人 {selectedEmail.to.map(formatParticipant).join(", ")}
                    </p>
                  ) : null}
                </div>
                <div className={`agent-inbox-page__detail-body${selectedBody?.kind === "html" ? " agent-inbox-page__detail-body--html" : ""}`}>
                  {selectedBody?.kind === "html" && themedHtmlSrcDoc ? (
                    <iframe
                      className="agent-inbox-page__detail-html"
                      title={
                        asOptionalTrimmedString(selectedEmail?.subject) ?? "邮件正文"
                      }
                      sandbox=""
                      srcDoc={themedHtmlSrcDoc}
                      referrerPolicy="no-referrer"
                    />
                  ) : selectedBody?.content ? (
                    <pre className="agent-inbox-page__detail-text">{selectedBody.content}</pre>
                  ) : (
                    <p className="agent-inbox-page__detail-empty">（无正文内容）</p>
                  )}
                </div>
              </div>
            ) : (
              <div className="agent-inbox-page__detail-placeholder">
                <LuMail size={26} aria-hidden="true" />
                <p>选择左侧邮件查看详情</p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default AgentInboxPage;
