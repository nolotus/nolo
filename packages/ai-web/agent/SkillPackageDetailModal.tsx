/**
 * 一等技能包详情弹窗（B3 Phase 2B）：统一详情体系（共享 BaseModal）内的
 * 「多文件只读查看 + 纯文本编辑 / 新建」面板。
 *
 * 安全红线（不可回退）：
 * 1. **没有任何信任 / 启用脚本的写入入口**：含脚本包只展示只读提示卡与本机命令
 *    （`nolo skill pull <slug> && nolo skill trust <slug>`），不由网页端触发；
 * 2. 预览一律 `<pre><code>{text}</code></pre>` 纯文本渲染，不使用
 *    `dangerouslySetInnerHTML`，脚本与 Markdown 都不会被当 HTML 执行；
 * 3. 保存带 `expectedBaseBundleHash`；409 时只提示冲突并允许刷新核对，绝不 `force` 覆盖；
 * 4. 含脚本包（`hasExecutableAssets`）在网页端彻底只读，提示改用本机 `nolo skill push`。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "app-contracts/i18n/react";
import {
  AlertTriangle as LuAlertTriangle,
  Check as LuCheck,
  Copy as LuCopy,
  FileText as LuFileText,
  Loader2 as LuLoader2,
  Lock as LuLock,
  Pencil as LuPencil,
  Plus as LuPlus,
  RefreshCw as LuRefreshCw,
  Terminal as LuTerminal,
  Trash2 as LuTrash2,
  X as LuX,
} from "lucide-react";
import { BaseModal } from "render/web/ui/modal/BaseModal";
import {
  WEB_SKILL_ENTRY_PATH,
  buildSkillPackagePutPayload,
  canEditPackageOnWeb,
  createEmptySkillPackageDraft,
  describeScriptState,
  draftFromDetail,
  formatUpdatedAt,
  getSkillPackage,
  isExecutableSkillPath,
  isPreviewableFile,
  putSkillPackage,
  shortBundleHash,
  skillPackageCommands,
  type SkillPackageDetail,
  type SkillPackageDraft,
  type SkillPackageFailure,
  type SkillPackageFileView,
  type SkillPackageSummary,
} from "./skillPackageWebClient";

export type SkillPackageModalMode = "view" | "create";

export interface SkillPackageDetailModalProps {
  isOpen: boolean;
  mode: SkillPackageModalMode;
  /** view 模式下的目标 slug；create 模式忽略。 */
  slug: string | null;
  /** 列表里已知的摘要（用于打开瞬间先渲染头部，避免空白）。 */
  initialSummary?: SkillPackageSummary | null;
  serverOrigin: string;
  token?: string | null;
  onClose: () => void;
  /** 保存成功后把最新摘要回传给列表（用于即时更新徽标与 hash）。 */
  onSaved?: (summary: SkillPackageSummary) => void;
  /** 网络层可注入（测试用）。 */
  fetchImpl?: typeof fetch;
}

/** 可复制文本 + 复制态；剪贴板不可用时不假称已复制。 */
const useCopyCommand = () => {
  const [copied, setCopied] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    [],
  );

  const copy = useCallback(async (text: string) => {
    try {
      const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
      if (clipboard && typeof clipboard.writeText === "function") {
        await clipboard.writeText(text);
        setCopied(text);
        if (timerRef.current !== null) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => setCopied(null), 2000);
        return true;
      }
    } catch {
      // 被浏览器策略拒绝时静默失败：命令文本本身始终可见可手选复制
    }
    return false;
  }, []);

  return { copied, copy };
};

const orderFiles = (files: readonly SkillPackageFileView[]): SkillPackageFileView[] => {
  const rank = (file: SkillPackageFileView): number => {
    if (file.path === WEB_SKILL_ENTRY_PATH) return 0;
    if (file.kind === "script") return 3;
    if (file.path.startsWith("references/") || file.kind === "reference") return 1;
    if (file.kind === "doc") return 0;
    return 2;
  };
  return [...files].sort((a, b) => {
    const diff = rank(a) - rank(b);
    if (diff !== 0) return diff;
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  });
};

export const SkillPackageDetailModal: React.FC<SkillPackageDetailModalProps> = ({
  isOpen,
  mode,
  slug,
  initialSummary = null,
  serverOrigin,
  token,
  onClose,
  onSaved,
  fetchImpl,
}) => {
  const { t } = useTranslation();
  const [detail, setDetail] = useState<SkillPackageDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadFailure, setLoadFailure] = useState<SkillPackageFailure | null>(null);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [draft, setDraft] = useState<SkillPackageDraft | null>(null);
  const [draftErrors, setDraftErrors] = useState<Record<string, string>>({});
  const [saveFailure, setSaveFailure] = useState<SkillPackageFailure | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const { copied, copy } = useCopyCommand();

  const isCreate = mode === "create";
  const activeSummary = detail
    ? {
        slug: detail.manifest.slug,
        hasExecutableAssets: detail.manifest.hasExecutableAssets,
      }
    : initialSummary;

  // 打开 / 换目标 / 刷新时重置状态
  useEffect(() => {
    if (!isOpen) return;
    setDetail(null);
    setLoadFailure(null);
    setDraftErrors({});
    setSaveFailure(null);
    setSavedNotice(null);
    setActivePath(null);
    if (isCreate) {
      setDraft(createEmptySkillPackageDraft());
      setLoading(false);
      return;
    }
    setDraft(null);
  }, [isOpen, isCreate, slug, reloadNonce]);

  // view 模式拉取完整文件列表与内容
  useEffect(() => {
    if (!isOpen || isCreate) return;
    const target = typeof slug === "string" ? slug.trim() : "";
    if (!target) return;
    let active = true;
    setLoading(true);
    void (async () => {
      const result = await getSkillPackage(
        { serverOrigin, token, fetchImpl },
        target,
      );
      if (!active) return;
      setLoading(false);
      if (!result.ok) {
        setLoadFailure(result.failure);
        return;
      }
      if (!result.value) {
        setLoadFailure({
          kind: "unavailable",
          message: t(
            "explorePage.skillPackage.notFound",
            "云端已找不到该技能包，可能已在本机或其他设备删除。",
          ),
        });
        return;
      }
      setDetail(result.value);
      const ordered = orderFiles(result.value.files);
      setActivePath(ordered.length > 0 ? ordered[0].path : null);
    })();
    return () => {
      active = false;
    };
  }, [isOpen, isCreate, slug, serverOrigin, token, fetchImpl, reloadNonce, t]);

  const files = useMemo(() => (detail ? orderFiles(detail.files) : []), [detail]);
  const activeFile = useMemo(
    () => files.find((file) => file.path === activePath) ?? files[0] ?? null,
    [files, activePath],
  );

  const scriptState = activeSummary ? describeScriptState(activeSummary) : null;
  const commands = skillPackageCommands(detail?.manifest.slug ?? initialSummary?.slug ?? "");

  /** 含脚本包在网页端彻底只读（编辑入口不渲染）。 */
  const webEditable = activeSummary ? canEditPackageOnWeb(activeSummary) : isCreate;
  const editing = draft !== null;

  const beginEdit = useCallback(() => {
    if (!detail || !canEditPackageOnWeb(detail.manifest)) return;
    setDraft(draftFromDetail(detail));
    setDraftErrors({});
    setSaveFailure(null);
    setSavedNotice(null);
  }, [detail]);

  const cancelEdit = useCallback(() => {
    setDraft(null);
    setDraftErrors({});
    setSaveFailure(null);
  }, []);

  const updateDraftFile = useCallback((path: string, content: string) => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            files: prev.files.map((file) => (file.path === path ? { ...file, content } : file)),
          }
        : prev,
    );
  }, []);

  const addDraftFile = useCallback(() => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            files: [...prev.files, { path: `references/${prev.files.length}.md`, content: "" }],
          }
        : prev,
    );
  }, []);

  const removeDraftFile = useCallback((path: string) => {
    setDraft((prev) =>
      prev && prev.files.length > 1
        ? { ...prev, files: prev.files.filter((file) => file.path !== path) }
        : prev,
    );
  }, []);

  const handleSave = useCallback(async () => {
    if (!draft || saving) return;
    setSaving(true);
    setDraftErrors({});
    setSaveFailure(null);
    try {
      const built = await buildSkillPackagePutPayload({
        draft,
        // 新建传 null；编辑传当前详情里的云端 hash（乐观并发的唯一依据）
        baseBundleHash: isCreate ? null : detail?.manifest.bundleHash ?? null,
      });
      if (!built.ok) {
        setDraftErrors(built.errors);
        return;
      }
      const result = await putSkillPackage({ serverOrigin, token, fetchImpl }, built.payload);
      if (!result.ok) {
        setSaveFailure(result.failure);
        return;
      }
      onSaved?.(result.value);
      setSavedNotice(
        t("explorePage.skillPackage.saveOk", "已保存到云端，bundleHash 已更新。"),
      );
      setDraft(null);
      // 保存后重新拉取详情：以服务端重算结果为准，不假设本地 hash 正确
      setReloadNonce((nonce) => nonce + 1);
    } finally {
      setSaving(false);
    }
  }, [draft, saving, isCreate, detail, serverOrigin, token, fetchImpl, onSaved, t]);

  const modalTitle = isCreate
    ? t("explorePage.skillPackage.createTitle", "新建纯文本技能包")
    : t("explorePage.skillPackage.detailTitle", "技能包详情");

  const renderScriptNotice = () => {
    if (!scriptState || scriptState.tone !== "script") return null;
    return (
      <div
        className="skill-package-notice skill-package-notice--script"
        data-testid="skill-package-script-notice"
        role="note"
      >
        <div className="skill-package-notice__title">
          <LuLock size={15} aria-hidden="true" />
          {t("explorePage.skillPackage.scriptNoticeTitle", "含脚本：网页端只读，脚本默认不执行")}
        </div>
        <p className="skill-package-notice__body">
          {t(
            "explorePage.skillPackage.scriptNoticeBody",
            "该技能包包含可执行资产。脚本只有在**你本机**审阅并授信后才可能执行；网页端不提供、也不会代为开启任何信任开关（不读写 .trust-lock.json）。",
          )}
        </p>
        <div className="skill-package-notice__commands">
          <code data-testid="skill-package-trust-command">{commands.pullAndTrust}</code>
          <button
            type="button"
            className="skill-package-notice__copy"
            onClick={() => void copy(commands.pullAndTrust)}
            aria-label={t("explorePage.skillPackage.copyCommand", "复制命令")}
          >
            {copied === commands.pullAndTrust ? (
              <LuCheck size={14} aria-hidden="true" />
            ) : (
              <LuCopy size={14} aria-hidden="true" />
            )}
            {copied === commands.pullAndTrust
              ? t("explorePage.skillPackage.copied", "已复制")
              : t("explorePage.skillPackage.copyCommand", "复制命令")}
          </button>
        </div>
        <p className="skill-package-notice__footnote">
          {t(
            "explorePage.skillPackage.scriptNoticeFootnote",
            "修改脚本同样需在本机执行；网页端只允许查看纯文本内容。",
          )}
        </p>
      </div>
    );
  };

  const renderHeader = () => {
    const title = detail?.manifest.name || initialSummary?.name || (isCreate ? modalTitle : slug) || "";
    const description = detail?.manifest.description || initialSummary?.description || "";
    const hash = detail?.manifest.bundleHash ?? initialSummary?.bundleHash ?? "";
    const updatedAt = formatUpdatedAt(detail?.manifest.updatedAt ?? initialSummary?.updatedAt);
    return (
      <header className="skill-package-modal__header">
        <div className="skill-package-modal__title-row">
          <h2 className="skill-package-modal__title">{title}</h2>
          {scriptState ? (
            <span
              className={
                scriptState.tone === "script"
                  ? "skill-badge skill-package-card__script-badge skill-package-card__script-badge--script"
                  : "skill-badge skill-package-card__script-badge"
              }
              data-testid="skill-package-detail-script-badge"
            >
              {scriptState.label}
            </span>
          ) : null}
        </div>
        {slug && !isCreate ? (
          <p className="skill-package-modal__slug" data-testid="skill-package-detail-slug">
            @{detail?.manifest.slug ?? slug}
          </p>
        ) : null}
        {description ? <p className="skill-package-modal__desc">{description}</p> : null}
        <dl className="skill-package-modal__meta">
          <div>
            <dt>{t("explorePage.skillPackage.hashLabel", "bundleHash")}</dt>
            <dd title={hash} data-testid="skill-package-detail-hash">
              {hash ? shortBundleHash(hash, 16) : "—"}
            </dd>
          </div>
          <div>
            <dt>{t("explorePage.skillPackage.filesLabel", "文件")}</dt>
            <dd>{files.length > 0 ? files.length : initialSummary?.fileCount ?? 0}</dd>
          </div>
          <div>
            <dt>{t("explorePage.skillPackage.updatedLabel", "更新时间")}</dt>
            <dd>{updatedAt || "—"}</dd>
          </div>
        </dl>
      </header>
    );
  };

  const renderEditor = () => {
    if (!draft) return null;
    return (
      <div className="skill-package-editor" data-testid="skill-package-editor">
        <div className="skill-package-editor__fields">
          <label className="skill-package-editor__field">
            <span>{t("explorePage.skillPackage.fieldSlug", "标识（slug）")}</span>
            <input
              type="text"
              value={draft.slug}
              onChange={(event) =>
                setDraft((prev) => (prev ? { ...prev, slug: event.target.value } : prev))
              }
              data-testid="skill-package-editor-slug"
              disabled={!isCreate}
              placeholder="my-skill"
            />
          </label>
          <label className="skill-package-editor__field">
            <span>{t("explorePage.skillPackage.fieldName", "名称")}</span>
            <input
              type="text"
              value={draft.name}
              onChange={(event) =>
                setDraft((prev) => (prev ? { ...prev, name: event.target.value } : prev))
              }
              data-testid="skill-package-editor-name"
            />
          </label>
          <label className="skill-package-editor__field skill-package-editor__field--wide">
            <span>{t("explorePage.skillPackage.fieldDescription", "描述（≤200 字符）")}</span>
            <textarea
              value={draft.description}
              rows={2}
              onChange={(event) =>
                setDraft((prev) => (prev ? { ...prev, description: event.target.value } : prev))
              }
              data-testid="skill-package-editor-description"
            />
          </label>
        </div>

        {draftErrors.slug ? (
          <p className="skill-package-editor__error" role="alert">
            {draftErrors.slug}
          </p>
        ) : null}
        {draftErrors.description ? (
          <p className="skill-package-editor__error" role="alert">
            {draftErrors.description}
          </p>
        ) : null}
        {draftErrors.files ? (
          <p className="skill-package-editor__error" role="alert">
            {draftErrors.files}
          </p>
        ) : null}

        {draft.files.map((file) => {
          const pathError = draftErrors[`file:${file.path}`];
          const isEntry = file.path === WEB_SKILL_ENTRY_PATH;
          return (
            <section key={file.path} className="skill-package-editor__file">
              <div className="skill-package-editor__file-head">
                <code>{file.path}</code>
                {isEntry ? (
                  <span className="skill-badge">
                    {t("explorePage.skillPackage.entryBadge", "入口")}
                  </span>
                ) : null}
                <button
                  type="button"
                  className="skill-package-editor__remove"
                  onClick={() => removeDraftFile(file.path)}
                  disabled={draft.files.length <= 1}
                  aria-label={t("explorePage.skillPackage.removeFile", "删除文件")}
                >
                  <LuTrash2 size={13} aria-hidden="true" />
                </button>
              </div>
              {pathError ? (
                <p className="skill-package-editor__error" role="alert">
                  {pathError}
                </p>
              ) : null}
              <textarea
                className="skill-package-editor__content"
                value={file.content}
                rows={14}
                spellCheck={false}
                onChange={(event) => updateDraftFile(file.path, event.target.value)}
                data-testid={`skill-package-editor-content-${file.path}`}
              />
            </section>
          );
        })}

        <div className="skill-package-editor__actions">
          <button type="button" onClick={addDraftFile} data-testid="skill-package-editor-add-file">
            <LuPlus size={14} aria-hidden="true" />
            {t("explorePage.skillPackage.addFile", "添加纯文本文件")}
          </button>
          <span className="skill-package-editor__spacer" />
          <button type="button" onClick={cancelEdit} data-testid="skill-package-editor-cancel">
            <LuX size={14} aria-hidden="true" />
            {t("explorePage.skillPackage.cancel", "取消")}
          </button>
          <button
            type="button"
            className="skill-package-editor__save"
            onClick={() => void handleSave()}
            disabled={saving}
            data-testid="skill-package-editor-save"
          >
            {saving ? (
              <LuLoader2 size={14} aria-hidden="true" />
            ) : (
              <LuCheck size={14} aria-hidden="true" />
            )}
            {saving
              ? t("explorePage.skillPackage.saving", "保存中…")
              : t("explorePage.skillPackage.save", "保存到云端")}
          </button>
        </div>
      </div>
    );
  };

  const renderViewer = () => {
    if (editing) return null;
    if (loading) {
      return (
        <p className="skill-package-modal__status" role="status">
          <LuLoader2 size={14} aria-hidden="true" />
          {t("explorePage.skillPackage.loadingDetail", "正在读取技能包文件…")}
        </p>
      );
    }
    if (loadFailure) {
      return (
        <p className="skill-package-modal__status skill-package-modal__status--error" role="alert">
          <LuAlertTriangle size={14} aria-hidden="true" />
          {loadFailure.message}
        </p>
      );
    }
    if (files.length === 0) return null;
    return (
      <div className="skill-package-viewer">
        <nav
          className="skill-package-viewer__tree"
          aria-label={t("explorePage.skillPackage.fileTree", "文件列表")}
          data-testid="skill-package-file-tree"
        >
          {files.map((file) => {
            const isActive = activeFile ? file.path === activeFile.path : false;
            const script = isExecutableSkillPath(file.path);
            return (
              <button
                key={file.path}
                type="button"
                className={
                  isActive
                    ? "skill-package-viewer__file skill-package-viewer__file--active"
                    : "skill-package-viewer__file"
                }
                aria-current={isActive ? "true" : undefined}
                onClick={() => setActivePath(file.path)}
                data-testid={`skill-package-file-tab-${file.path}`}
              >
                {script ? (
                  <LuLock size={13} aria-hidden="true" />
                ) : (
                  <LuFileText size={13} aria-hidden="true" />
                )}
                <span>{file.path}</span>
                <span className="skill-package-viewer__file-kind">{file.kind}</span>
              </button>
            );
          })}
        </nav>
        <div className="skill-package-viewer__content">
          {activeFile ? (
            <>
              <div className="skill-package-viewer__content-head">
                <code>{activeFile.path}</code>
                <span>
                  {activeFile.size} B · {activeFile.kind}
                </span>
              </div>
              {isPreviewableFile(activeFile) ? (
                // 纯文本渲染：内容始终当作文本节点，不解析 HTML / Markdown
                <pre className="skill-package-viewer__pre" data-testid="skill-package-file-content">
                  <code>{activeFile.content}</code>
                </pre>
              ) : (
                <p className="skill-package-viewer__status" role="status">
                  {t(
                    "explorePage.skillPackage.binaryNotPreviewed",
                    "该文件为二进制资产，网页端不做内容预览。",
                  )}
                </p>
              )}
            </>
          ) : null}
        </div>
      </div>
    );
  };

  const renderConflict = () => {
    if (!saveFailure || saveFailure.kind !== "conflict") return null;
    return (
      <div className="skill-package-conflict" role="alert" data-testid="skill-package-conflict">
        <div className="skill-package-conflict__title">
          <LuAlertTriangle size={15} aria-hidden="true" />
          {t("explorePage.skillPackage.conflictTitle", "云端已有更新，保存被拒绝")}
        </div>
        <p>
          {t(
            "explorePage.skillPackage.conflictBody",
            "为避免覆盖他人改动，本次保存没有写入。请先刷新核对云端内容，再基于最新版本重新编辑。",
          )}
        </p>
        {saveFailure.remoteBundleHash ? (
          <p className="skill-package-conflict__hash">
            {t("explorePage.skillPackage.conflictRemote", "云端当前 bundleHash")}：
            <code title={saveFailure.remoteBundleHash}>
              {shortBundleHash(saveFailure.remoteBundleHash, 16)}
            </code>
          </p>
        ) : null}
        <button
          type="button"
          onClick={() => setReloadNonce((nonce) => nonce + 1)}
          data-testid="skill-package-conflict-reload"
        >
          <LuRefreshCw size={14} aria-hidden="true" />
          {t("explorePage.skillPackage.conflictReload", "刷新核对云端内容")}
        </button>
      </div>
    );
  };

  const renderSaveFailure = () => {
    if (!saveFailure || saveFailure.kind === "conflict") return null;
    return (
      <p className="skill-package-modal__status skill-package-modal__status--error" role="alert">
        <LuAlertTriangle size={14} aria-hidden="true" />
        {saveFailure.message}
      </p>
    );
  };

  const renderReadonlyFootnote = () => {
    if (!activeSummary || webEditable) return null;
    return (
      <p className="skill-package-modal__readonly-footnote" role="status">
        <LuTerminal size={14} aria-hidden="true" />
        {t("explorePage.skillPackage.scriptReadonlyHint", "修改含脚本技能包请在本机执行")}：
        <code>{commands.push}</code>
      </p>
    );
  };

  return (
    <BaseModal isOpen={isOpen} onClose={onClose} className="skill-package-modal">
      <div data-testid="skill-package-detail-dialog" data-mode={mode}>
        <div className="skill-package-modal__topbar">
          <h2 className="skill-package-modal__topbar-title">{modalTitle}</h2>
          <div className="skill-package-modal__topbar-actions">
            {!isCreate && detail && webEditable && !editing ? (
              <button
                type="button"
                onClick={beginEdit}
                data-testid="skill-package-edit"
                className="skill-package-modal__edit"
              >
                <LuPencil size={14} aria-hidden="true" />
                {t("explorePage.skillPackage.edit", "编辑纯文本内容")}
              </button>
            ) : null}
            <button
              type="button"
              onClick={onClose}
              aria-label={t("explorePage.skillPackage.close", "关闭")}
              className="skill-package-modal__close"
            >
              <LuX size={16} aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* 新建态没有云端元信息可展示：头部标题与顶栏重复，直接进编辑器 */}
        {isCreate ? null : renderHeader()}
        {renderScriptNotice()}
        {savedNotice ? (
          <p className="skill-package-modal__status skill-package-modal__status--ok" role="status">
            <LuCheck size={14} aria-hidden="true" />
            {savedNotice}
          </p>
        ) : null}
        {renderConflict()}
        {renderSaveFailure()}
        {renderReadonlyFootnote()}
        {editing ? renderEditor() : renderViewer()}
      </div>
    </BaseModal>
  );
};

export default SkillPackageDetailModal;
