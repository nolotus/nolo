/**
 * 「我的技能包」分区（B3 Phase 2B）。
 *
 * 只负责展示与回调，不发请求、不写状态——列表加载与保存留在 `SkillExplore.tsx`，
 * 这样旧版内置技能分区完全不受影响，也便于单测纯投影逻辑。
 *
 * 安全：卡片只显示「含脚本 · 需本机授信」这类**只读**状态标签，
 * 不提供任何信任 / 启用脚本的写入入口。
 */
import React, { useRef } from "react";
import { useTranslation } from "app-contracts/i18n/react";
import {
  Check as LuCheck,
  FileText as LuFileText,
  Info as LuInfo,
  Plus as LuPlus,
  RefreshCw as LuRefreshCw,
  ShieldCheck as LuShieldCheck,
  Terminal as LuTerminal,
} from "lucide-react";
import {
  buildSkillPackageListItems,
  describePackageListState,
  type SkillPackageSummary,
} from "./skillPackageWebClient";

export type SkillPackagesState =
  | "idle"
  | "loading"
  | "ready"
  | "unauthenticated"
  | "unavailable"
  | "error";

export interface SkillPackageCardProps {
  summary: SkillPackageSummary;
  shortHash: string;
  scriptLabel: string;
  scriptTone: "text" | "script";
  fileCountLabel: string;
  editable: boolean;
  onOpen: (summary: SkillPackageSummary, triggerEl: HTMLElement | null) => void;
}

export const SkillPackageCard: React.FC<SkillPackageCardProps> = ({
  summary,
  shortHash,
  scriptLabel,
  scriptTone,
  fileCountLabel,
  editable,
  onOpen,
}) => {
  const { t } = useTranslation();
  const openBtnRef = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLElement>(null);

  const handleOpen = (event: React.MouseEvent) => {
    event.stopPropagation();
    onOpen(summary, openBtnRef.current || cardRef.current);
  };
  const handleCardClick = () => onOpen(summary, openBtnRef.current || cardRef.current);

  return (
    <article
      className="skill-package-card"
      data-testid={`skill-package-card-${summary.slug}`}
      ref={cardRef}
      onClick={handleCardClick}
    >
      <div className="skill-package-card__top">
        <span className="skill-badge skill-package-card__kind">
          {t("explorePage.skillPackage.kindBadge", "技能包")}
        </span>
        <span
          className={
            scriptTone === "script"
              ? "skill-badge skill-package-card__script-badge skill-package-card__script-badge--script"
              : "skill-badge skill-package-card__script-badge"
          }
          data-testid={`skill-package-script-badge-${summary.slug}`}
        >
          {scriptTone === "script" ? (
            <LuShieldCheck size={12} aria-hidden="true" />
          ) : (
            <LuFileText size={12} aria-hidden="true" />
          )}
          {scriptLabel}
        </span>
      </div>

      <h4 className="skill-package-card__title">{summary.name}</h4>
      <p className="skill-package-card__slug">@{summary.slug}</p>
      <p className="skill-package-card__desc">{summary.description}</p>

      <div className="skill-package-card__meta">
        <span className="skill-package-card__hash" title={summary.bundleHash}>
          {shortHash}
        </span>
        <span>{fileCountLabel}</span>
        {editable ? (
          <span className="skill-package-card__editable">
            <LuCheck size={12} aria-hidden="true" />
            {t("explorePage.skillPackage.editableBadge", "可编辑")}
          </span>
        ) : null}
      </div>

      <button
        type="button"
        className="skill-package-card__open"
        ref={openBtnRef}
        onClick={handleOpen}
        data-testid={`skill-package-open-${summary.slug}`}
      >
        {summary.hasExecutableAssets
          ? t("explorePage.skillPackage.viewReadonly", "只读查看")
          : t("explorePage.skillPackage.view", "查看与编辑")}
      </button>
    </article>
  );
};

export interface SkillPackageSectionProps {
  packages: readonly SkillPackageSummary[];
  state: SkillPackagesState;
  query: string;
  /** 是否允许新建（未登录 / 未初始化时为 false）。 */
  canCreate: boolean;
  onCreate: () => void;
  onRefresh: () => void;
  onOpen: (summary: SkillPackageSummary, triggerEl: HTMLElement | null) => void;
}

export const SkillPackageSection: React.FC<SkillPackageSectionProps> = ({
  packages,
  state,
  query,
  canCreate,
  onCreate,
  onRefresh,
  onOpen,
}) => {
  const { t } = useTranslation();
  const items = buildSkillPackageListItems(packages, query);
  const hint = query.trim()
    ? items.length === 0
      ? t("explorePage.skillPackage.noMatch", "没有匹配的云端技能包。")
      : null
    : describePackageListState(state, packages.length);

  if (state === "unauthenticated" && packages.length === 0) {
    // 未登录时不占据版面，只留一行温和说明，旧版技能列表保持原样。
    return (
      <div className="skill-package-section skill-package-section--muted">
        <div className="skill-package-section__header">
          <h3 className="skill-explore__section-title">
            {t("explorePage.skillPackage.sectionTitle", "我的技能包")}
          </h3>
        </div>
        <p className="skill-package-section__hint" role="status">
          <LuInfo size={14} aria-hidden="true" />
          {hint ??
            t(
              "explorePage.skillPackage.loginHint",
              "登录后可浏览并管理云端技能包；本机内置技能不受影响。",
            )}
        </p>
      </div>
    );
  }

  return (
    <div className="skill-package-section" data-testid="skill-package-section">
      <div className="skill-package-section__header">
        <div className="skill-explore__section-header">
          <div className="skill-explore__section-icon-row">
            <LuTerminal size={16} aria-hidden="true" />
            <h3 className="skill-explore__section-title">
              {t("explorePage.skillPackage.sectionTitle", "我的技能包")}
            </h3>
          </div>
          <span className="skill-explore__section-hint">
            {t(
              "explorePage.skillPackage.sectionHint",
              "云端一等技能包：纯文本可在网页端编辑；含脚本的包只读，需在本机命令行审阅后授信。",
            )}
          </span>
        </div>

        <div className="skill-package-section__actions">
          <button
            type="button"
            className="skill-package-section__refresh"
            onClick={onRefresh}
            disabled={state === "loading"}
            aria-label={t("explorePage.skillPackage.refresh", "刷新技能包列表")}
          >
            <LuRefreshCw size={14} aria-hidden="true" />
            {state === "loading"
              ? t("explorePage.skillPackage.loading", "加载中…")
              : t("explorePage.skillPackage.refresh", "刷新技能包列表")}
          </button>
          <button
            type="button"
            className="skill-package-section__create"
            onClick={onCreate}
            disabled={!canCreate}
            data-testid="skill-package-create"
          >
            <LuPlus size={14} aria-hidden="true" />
            {t("explorePage.skillPackage.create", "新建纯文本技能包")}
          </button>
        </div>
      </div>

      {hint ? (
        <p className="skill-package-section__hint" role="status">
          <LuInfo size={14} aria-hidden="true" />
          {hint}
        </p>
      ) : null}

      {items.length > 0 ? (
        <div className="skill-explore__grid">
          {items.map((item) => (
            <SkillPackageCard
              key={item.summary.slug}
              summary={item.summary}
              shortHash={item.shortHash}
              scriptLabel={item.scriptLabel}
              scriptTone={item.scriptTone}
              fileCountLabel={item.fileCountLabel}
              editable={item.editable}
              onOpen={onOpen}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
};

export default SkillPackageSection;
