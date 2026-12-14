// ai-web/agent/ContextBudgetIndicator.tsx

/**
 * Context Budget Indicator
 *
 * 显示 Agent 的上下文使用情况，包括：
 * - References Token 消耗
 * - Space Context Token 消耗
 * - 总使用百分比
 * - 超标警告
 */

import React, { useMemo } from "react";
import { useTranslation } from "app-contracts/i18n/react";
import { Triangle as LuTriangle, Info as LuInfo } from "lucide-react";
import {
  calcTokenUsagePercent,
  CONTEXT_BUDGET,
  formatTokenCount,
  isTokenUsageCritical,
  isTokenUsageWarning,
} from "ai/context/tokenUtils";
import { getModelContextWindow } from "ai/llm/getModelContextWindow";

export interface ContextBudgetIndicatorProps {
  modelName: string;
  referencesCount?: number;
  estimatedReferencesTokens?: number;
  linkedSpacesCount?: number;
}

export interface ContextBudgetMetrics {
  contextWindow: number;
  refsTokens: number;
  spacesTokens: number;
  totalPreAllocated: number;
  usedPercent: number;
  isWarning: boolean;
  isCritical: boolean;
}

const TOKENS_PER_REFERENCE_ESTIMATE = 2000;
const TOKENS_PER_LINKED_SPACE_ESTIMATE = 500;

function sanitizeNonNegativeFinite(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

export function computeContextBudget({
  modelName,
  referencesCount = 0,
  estimatedReferencesTokens = 0,
  linkedSpacesCount = 0,
}: ContextBudgetIndicatorProps): ContextBudgetMetrics {
  const rawContextWindow = getModelContextWindow(modelName);
  const contextWindow = sanitizeNonNegativeFinite(rawContextWindow);
  const explicitRefsTokens = sanitizeNonNegativeFinite(estimatedReferencesTokens);
  const safeRefsCount = sanitizeNonNegativeFinite(referencesCount);
  const safeSpacesCount = sanitizeNonNegativeFinite(linkedSpacesCount);

  // 估算：每个 reference 平均 2000 tokens，每个 linked space 平均 500 tokens
  const refsTokens =
    explicitRefsTokens > 0 ? explicitRefsTokens : safeRefsCount * TOKENS_PER_REFERENCE_ESTIMATE;
  const spacesTokens = safeSpacesCount * TOKENS_PER_LINKED_SPACE_ESTIMATE;
  const totalPreAllocated = refsTokens + spacesTokens;

  const usedPercent = Math.max(0, calcTokenUsagePercent(totalPreAllocated, contextWindow));
  const isWarning = isTokenUsageWarning(usedPercent);
  const isCritical = isTokenUsageCritical(usedPercent);

  return {
    contextWindow,
    refsTokens,
    spacesTokens,
    totalPreAllocated,
    usedPercent,
    isWarning,
    isCritical,
  };
}

const styles = `
  .context-budget {
    padding: 12px 16px;
    background: var(--surface);
    border-radius: var(--radius-md);
    border: 1px solid var(--borderLight);
    margin-top: 16px;
  }
  
  .context-budget__header {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 12px;
    font-size: var(--fontSize-base);
    color: var(--textSecondary);
  }
  
  .context-budget__progress-container {
    position: relative;
    height: 8px;
    background: var(--backgroundSecondary);
    border-radius: var(--radius-sm);
    overflow: hidden;
  }
  
  .context-budget__progress-bar {
    height: 100%;
    border-radius: var(--radius-sm);
    transition: width 0.3s ease, background-color 0.3s ease;
  }
  
  .context-budget__progress-bar--normal {
    background: var(--primary);
  }
  
  .context-budget__progress-bar--warning {
    background: var(--warning, #f59e0b);
  }
  
  .context-budget__progress-bar--critical {
    background: var(--danger, #ef4444);
  }
  
  .context-budget__stats {
    display: flex;
    justify-content: space-between;
    margin-top: 8px;
    font-size: var(--fontSize-xs);
    color: var(--textSecondary);
  }
  
  .context-budget__stat {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  
  .context-budget__warning {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 12px;
    padding: 8px 12px;
    background: var(--warningBackground, #fef3c7);
    border-radius: var(--radius-md);
    font-size: var(--fontSize-base);
    color: var(--warningText, #92400e);
  }
  
  .context-budget__warning-icon {
    flex-shrink: 0;
  }
`;

const ContextBudgetIndicator: React.FC<ContextBudgetIndicatorProps> = ({
  modelName,
  referencesCount = 0,
  estimatedReferencesTokens = 0,
  linkedSpacesCount = 0,
}) => {
  const { t } = useTranslation("ai");

  const budget = useMemo(
    () =>
      computeContextBudget({
        modelName,
        referencesCount,
        estimatedReferencesTokens,
        linkedSpacesCount,
      }),
    [modelName, referencesCount, estimatedReferencesTokens, linkedSpacesCount],
  );

  const progressClass = budget.isCritical
    ? "context-budget__progress-bar--critical"
    : budget.isWarning
      ? "context-budget__progress-bar--warning"
      : "context-budget__progress-bar--normal";

  return (
    <div className="context-budget">
      <style>{styles}</style>
      <div className="context-budget__header">
        <LuInfo size={14} aria-hidden="true" />
        <span>{t("references.contextBudget", "Context Budget (Pre-allocated)")}</span>
      </div>

      <div className="context-budget__progress-container">
        <div
          className={`context-budget__progress-bar ${progressClass}`}
          style={{ width: `${budget.usedPercent}%` }}
        />
      </div>

      <div className="context-budget__stats">
        <div className="context-budget__stat">
          <span>{t("references.refsTokens", "Refs: ~{{val}} tokens", { val: formatTokenCount(budget.refsTokens) })}</span>
        </div>
        <div className="context-budget__stat">
          <span>{t("references.spacesTokens", "Spaces: ~{{val}} tokens", { val: formatTokenCount(budget.spacesTokens) })}</span>
        </div>
        <div className="context-budget__stat">
          <span>
            {budget.usedPercent}% / {formatTokenCount(budget.contextWindow)}
          </span>
        </div>
      </div>

      {budget.isWarning && (
        <div className="context-budget__warning">
          <LuTriangle size={16} className="context-budget__warning-icon" aria-hidden="true" />
          <span>
            {t("references.budgetWarning", "Pre-allocated context uses {{percent}}%. Recommended to keep under {{max}}% for conversation history.", {
              percent: budget.usedPercent,
              max: CONTEXT_BUDGET.REFERENCES_MAX_PERCENT
            })}
          </span>
        </div>
      )}
    </div>
  );
};

export default ContextBudgetIndicator;
