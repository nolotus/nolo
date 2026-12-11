import React from "react";
import { NavLink, useLocation } from "app-contracts/routing";
import { useTranslation } from "app-contracts/i18n/react";
import {
  AUTOMATION_FILTER_TABS,
  automationFilterPath,
  resolveAutomationFilter,
  type AutomationFilterTab,
} from "app/pages/automationsViewModel";

const FILTER_FALLBACK: Record<AutomationFilterTab, string> = {
  all: "全部",
  scheduled: "定时",
  email: "邮件",
  paused: "已暂停",
  failed: "失败",
};

const FILTER_I18N_KEY: Record<AutomationFilterTab, string> = {
  all: "common:automationsPageFilterAll",
  scheduled: "common:automationsPageFilterScheduled",
  email: "common:automationsPageFilterEmail",
  paused: "common:automationsPageFilterPaused",
  failed: "common:automationsPageFilterFailed",
};

/** Automations filter list rendered in the Navigation V2 Context column. */
export function AutomationsFilterNav() {
  const { t } = useTranslation("space");
  const location = useLocation();
  const current = resolveAutomationFilter(location.search);

  return (
    <nav
      aria-label={t("common:agentAutomations", "自动化")}
      className="navigation-v2-explore-categories"
    >
      {AUTOMATION_FILTER_TABS.map((filter) => (
        <NavLink
          key={filter}
          to={automationFilterPath(filter)}
          aria-current={current === filter ? "page" : undefined}
          data-active={current === filter ? "true" : undefined}
          className="navigation-v2-explore-category"
        >
          {t(FILTER_I18N_KEY[filter], FILTER_FALLBACK[filter])}
        </NavLink>
      ))}
    </nav>
  );
}

export default AutomationsFilterNav;
