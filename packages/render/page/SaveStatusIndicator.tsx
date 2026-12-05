import React from "react";
import * as stylex from "@stylexjs/stylex";
import { CircleAlert as LuCircleAlert, CircleCheck as LuCircleCheck } from "lucide-react";
import { useWebTheme } from "app/theme/webTheme";
import { saveStatusIndicatorStyles } from "./saveStatusIndicator.styles";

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
      <div {...stylex.props(saveStatusIndicatorStyles.root)}>
        {effectiveStatus === "saving" && (
          <div {...stylex.props(saveStatusIndicatorStyles.content)}>
            <div {...stylex.props(saveStatusIndicatorStyles.spinner)} />
            <span>正在保存...</span>
          </div>
        )}
        {effectiveStatus === "saved" && (
          <div {...stylex.props(saveStatusIndicatorStyles.content)}>
            <LuCircleCheck size={14} color={theme.success} aria-hidden="true" />
            <span>已保存</span>
          </div>
        )}
        {effectiveStatus === "pending" && (
          <div
            {...stylex.props(
              saveStatusIndicatorStyles.content,
              saveStatusIndicatorStyles.contentPending,
            )}
          >
            <div {...stylex.props(saveStatusIndicatorStyles.pendingDot)} />
            <span>有未保存的更改</span>
          </div>
        )}
        {effectiveStatus === "error" && (
          <div
            {...stylex.props(
              saveStatusIndicatorStyles.content,
              saveStatusIndicatorStyles.contentError,
            )}
          >
            <LuCircleAlert size={14} color={theme.error} aria-hidden="true" />
            <span>保存失败</span>
          </div>
        )}
      </div>
    );
  }
);

export default SaveStatusIndicator;
