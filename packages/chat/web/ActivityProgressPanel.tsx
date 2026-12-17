import React, { memo, useMemo, useState } from "react";
import { ChevronDown as LuChevronDown, ChevronRight as LuChevronRight } from "lucide-react";

import { StatusIcon } from "chat/messages/web/toolMessageShared";
import {
  buildActivityTimeline,
  type ActivityTimelinePhase,
} from "chat/messages/web/toolDisplayName";

export type ActiveWorkingMode = {
  mode: "direct" | "grill-me" | "plan" | "boost" | "goal";
  auto?: boolean;
  round?: number;
  maxRounds?: number;
};

type ActivityProgressPanelProps = {
  messages: any[];
  isActive?: boolean;
  activeWorkingMode?: ActiveWorkingMode | null;
  onPauseAutonomy?: () => void;
};

const WORKING_MODE_BADGE_LABELS: Record<
  Exclude<ActiveWorkingMode["mode"], "direct">,
  string
> = {
  "grill-me": "? 澄清中",
  plan: "≡ 规划中",
  boost: "⚡ 深度验证",
  goal: "◎ 目标自治",
};

function formatWorkingModeBadge(
  activeWorkingMode?: ActiveWorkingMode | null
): string | null {
  if (!activeWorkingMode || activeWorkingMode.mode === "direct") return null;
  const base = WORKING_MODE_BADGE_LABELS[activeWorkingMode.mode];
  if (
    activeWorkingMode.mode === "goal" &&
    typeof activeWorkingMode.round === "number" &&
    typeof activeWorkingMode.maxRounds === "number" &&
    activeWorkingMode.maxRounds > 0
  ) {
    return `${base} ${activeWorkingMode.round}/${activeWorkingMode.maxRounds}`;
  }
  return base;
}

function getRecentTaskMessages(messages: any[]): any[] {
  const lastUserIndex = [...messages]
    .reverse()
    .findIndex((message) => message?.role === "user");
  const startIndex =
    lastUserIndex === -1 ? 0 : messages.length - 1 - lastUserIndex + 1;
  return messages.slice(startIndex);
}

const phaseStatusLabel = (phase: ActivityTimelinePhase) => {
  if (phase.status === "running") return "进行中";
  if (phase.status === "failed") return "失败";
  if (phase.status === "success") return "完成";
  return "待处理";
};

export const ActivityProgressPanel = memo(
  ({
    messages,
    isActive = false,
    activeWorkingMode = null,
    onPauseAutonomy,
  }: ActivityProgressPanelProps) => {
    const [isMinimized, setIsMinimized] = useState(true);
    const [expandedPhaseIds, setExpandedPhaseIds] = useState<Set<string>>(() => new Set());
    const taskMessages = useMemo(() => getRecentTaskMessages(messages), [messages]);
    const timeline = useMemo(() => buildActivityTimeline(taskMessages), [taskMessages]);

    if (timeline.phases.length === 0 || timeline.totalPhases <= 1) return null;

    const overallStatus =
      timeline.phases.some((phase) => phase.status === "failed")
        ? "failed"
        : timeline.phases.some((phase) => phase.status === "running")
          ? "running"
          : timeline.completedPhases >= timeline.totalPhases
            ? "success"
            : "pending";

    // When the agent task run loop is inactive and it has completed successfully,
    // do not show the panel at all to avoid duplicate visuals with the timeline inside messages.
    if (!isActive && overallStatus === "success") return null;

    const togglePhase = (phaseId: string) => {
      setExpandedPhaseIds((prev) => {
        const next = new Set(prev);
        if (next.has(phaseId)) next.delete(phaseId);
        else next.add(phaseId);
        return next;
      });
    };

    const runningPhase = timeline.phases.find((phase) => phase.status === "running");
    const currentStepText = runningPhase ? ` / ${runningPhase.title}` : "";
    const modeBadgeText = formatWorkingModeBadge(activeWorkingMode);
    const modeBadgeKind =
      activeWorkingMode && activeWorkingMode.mode !== "direct"
        ? activeWorkingMode.mode
        : null;
    const showPauseAutonomy =
      activeWorkingMode?.mode === "goal" && typeof onPauseAutonomy === "function";

    const headButton = (
      <button
        type="button"
        className="activity-progress-panel__head"
        style={showPauseAutonomy ? { flex: 1, minWidth: 0 } : undefined}
        onClick={() => setIsMinimized((value) => !value)}
        aria-expanded={!isMinimized}
      >
        <div className="activity-progress-panel__title">
          <span className="activity-progress-panel__status">
            <StatusIcon status={overallStatus} toolName="" />
          </span>
          <span className="activity-progress-panel__title-text">任务进度</span>
          {modeBadgeText && modeBadgeKind && (
            <span
              className={`activity-progress-panel__mode-badge activity-progress-panel__mode-badge--${modeBadgeKind}`}
              style={{
                display: "inline-flex",
                alignItems: "center",
                padding: "1px 6px",
                marginLeft: 6,
                borderRadius: 999,
                fontSize: 11,
                lineHeight: "16px",
                fontWeight: 500,
                whiteSpace: "nowrap",
                border: "1px solid var(--border, rgba(128, 128, 128, 0.25))",
                background: "var(--backgroundSecondary, rgba(128, 128, 128, 0.08))",
                color: "var(--textSecondary, inherit)",
              }}
            >
              {modeBadgeText}
            </span>
          )}
          <span className="activity-progress-panel__meta-text">
            {` / 已完成 ${timeline.completedPhases} / ${timeline.totalPhases}`}
            {currentStepText}
          </span>
        </div>
        <span className="activity-progress-panel__chevron" aria-hidden="true">
          {isMinimized ? <LuChevronRight size={15} /> : <LuChevronDown size={15} />}
        </span>
      </button>
    );

    return (
      <div className={`activity-progress-panel activity-progress-panel--${overallStatus}${isMinimized ? " activity-progress-panel--minimized" : ""}`}>
        {showPauseAutonomy ? (
          <div
            className="activity-progress-panel__head-row"
            style={{ display: "flex", alignItems: "center", gap: 6 }}
          >
            {headButton}
            <button
              type="button"
              className="activity-progress-panel__pause-autonomy"
              onClick={onPauseAutonomy}
              style={{
                flex: "0 0 auto",
                padding: "2px 8px",
                borderRadius: 6,
                border: "1px solid var(--border, rgba(128, 128, 128, 0.3))",
                background: "transparent",
                color: "var(--textSecondary, inherit)",
                fontSize: 11,
                lineHeight: "18px",
                whiteSpace: "nowrap",
                cursor: "pointer",
              }}
            >
              暂停自治
            </button>
          </div>
        ) : (
          headButton
        )}
        {!isMinimized && (
          <div className="activity-progress-panel__phases">
            {timeline.phases.map((phase) => {
              const isExpanded = expandedPhaseIds.has(phase.id) || phase.status === "running";
              const canExpand = phase.actions.length > 0;
              return (
                <div
                  key={phase.id}
                  className={`activity-progress-panel__phase activity-progress-panel__phase--${phase.status}${isExpanded ? " activity-progress-panel__phase--expanded" : ""}`}
                >
                  <button
                    type="button"
                    className="activity-progress-panel__phase-row"
                    onClick={() => {
                      if (canExpand) togglePhase(phase.id);
                    }}
                    aria-expanded={canExpand ? isExpanded : undefined}
                    disabled={!canExpand}
                  >
                    <span className="activity-progress-panel__phase-icon">
                      <StatusIcon status={phase.status} toolName="" />
                    </span>
                    <span className="activity-progress-panel__phase-title">{phase.title}</span>
                    {(isActive || phase.status === "running") && (
                      <span className="activity-progress-panel__phase-status">
                        {phaseStatusLabel(phase)}
                      </span>
                    )}
                    {canExpand && (
                      <span className="activity-progress-panel__phase-chevron" aria-hidden="true">
                        {isExpanded ? <LuChevronDown size={14} /> : <LuChevronRight size={14} />}
                      </span>
                    )}
                  </button>
                  {isExpanded && canExpand && (
                    <div className="activity-progress-panel__actions">
                      {phase.actions.map((action) => (
                        <div key={action.id} className={`activity-progress-panel__action activity-progress-panel__action--${action.status}`}>
                          <span className={`activity-progress-panel__action-dot activity-progress-panel__action-dot--${action.status}`} />
                          <span className="activity-progress-panel__action-title">{action.label}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }
);

export default ActivityProgressPanel;
