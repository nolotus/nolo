import React from "react";
import { CircleAlert as LuCircleAlert, CircleCheck as LuCircleCheck } from "lucide-react";
import { useAppSelector } from "app/store";
import { useWebTheme } from "app/theme/webTheme";

export type SaveStatus = "saving" | "saved" | "error" | "pending" | null;

interface SaveStatusIndicatorProps {
  status: SaveStatus;
  hasPendingChanges: boolean;
}

const SaveStatusIndicator: React.FC<SaveStatusIndicatorProps> = React.memo(
  ({ status, hasPendingChanges }) => {
    const theme = useWebTheme();
    const effectiveStatus = status || (hasPendingChanges ? "pending" : null);
    if (!effectiveStatus) return null;

    return (
      <div className="page-save-status-indicator">
        {effectiveStatus === "saving" && (
          <div className="page-status-content">
            <div className="page-status-spinner"></div>
            <span>正在保存...</span>
          </div>
        )}
        {effectiveStatus === "saved" && (
          <div className="page-status-content">
            <LuCircleCheck size={14} color={theme.success} aria-hidden="true" />
            <span>已保存</span>
          </div>
        )}
        {effectiveStatus === "pending" && (
          <div className="page-status-content page-status-pending">
            <div className="page-status-pending-dot"></div>
            <span>有未保存的更改</span>
          </div>
        )}
        {effectiveStatus === "error" && (
          <div className="page-status-content page-status-error">
            <LuCircleAlert size={14} color={theme.error} aria-hidden="true" />
            <span>保存失败</span>
          </div>
        )}

        <style jsx>{`
          .page-save-status-indicator {
            position: fixed;
            bottom: 16px;
            right: 16px;
            padding: 8px 12px;
            background-color: ${theme.backgroundSecondary};
            border-radius: var(--radius-md);
            font-size: var(--fontSize-sm);
            box-shadow: 0 2px 8px ${theme.shadowLight};
            z-index: 1000;
            display: flex;
            align-items: center;
            justify-content: center;
            transition: all 0.2s ease;
          }
          .page-status-content {
            display: flex;
            align-items: center;
            gap: 6px;
            color: ${theme.textSecondary};
          }
          .page-status-content.page-status-pending {
            color: ${theme.warning || "#faad14"};
          }
          .page-status-content.page-status-error {
            color: ${theme.error};
          }
          .page-status-spinner {
            width: 14px;
            height: 14px;
            border: 2px solid transparent;
            border-top-color: ${theme.primary};
            border-radius: 50%;
            animation: statusSpinnerRotate 0.8s linear infinite;
          }
          .page-status-pending-dot {
            width: 8px;
            height: 8px;
            border-radius: 50%;
            background-color: ${theme.warning || "#faad14"};
            animation: statusPendingPulse 2s infinite;
          }
          @keyframes statusSpinnerRotate {
            to {
              transform: rotate(360deg);
            }
          }
          @keyframes statusPendingPulse {
            0% {
              transform: scale(0.95);
              opacity: 0.7;
            }
            50% {
              transform: scale(1.05);
              opacity: 1;
            }
            100% {
              transform: scale(0.95);
              opacity: 0.7;
            }
          }
        `}</style>
      </div>
    );
  }
);

export default SaveStatusIndicator;
