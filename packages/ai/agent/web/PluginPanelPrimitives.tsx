import React from "react";
import Button from "render/web/ui/Button";
import "./PluginPanelPrimitives.css";

export type PluginBadgeTone = "success" | "warning" | "error" | "neutral";

interface PluginSectionCardProps {
  title: string;
  headerRight?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}

export function PluginSectionCard({
  title,
  headerRight,
  className,
  children,
}: PluginSectionCardProps) {
  return (
    <div className={["plugin-panel-card", className].filter(Boolean).join(" ")}>
      <div className="plugin-panel-card__head">
        <h2 className="plugin-panel-card__title">{title}</h2>
        {headerRight}
      </div>
      {children}
    </div>
  );
}

interface PluginStatusBadgeProps {
  tone?: PluginBadgeTone;
  children: React.ReactNode;
}

export function PluginStatusBadge({
  tone = "neutral",
  children,
}: PluginStatusBadgeProps) {
  return (
    <span className={`plugin-panel-badge plugin-panel-badge--${tone}`}>
      {children}
    </span>
  );
}

interface PluginConfirmBoxProps {
  message: React.ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  confirmVariant?: "primary" | "danger";
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  className?: string;
}

export function PluginConfirmBox({
  message,
  confirmLabel,
  cancelLabel = "取消",
  confirmVariant = "primary",
  busy = false,
  onConfirm,
  onCancel,
  className,
}: PluginConfirmBoxProps) {
  return (
    <div className={["plugin-panel-confirm", className].filter(Boolean).join(" ")}>
      <p className="plugin-panel-confirm__message">{message}</p>
      <div className="plugin-panel-actions">
        <Button
          variant={confirmVariant}
          size="small"
          disabled={busy}
          onClick={onConfirm}
        >
          {confirmLabel}
        </Button>
        <Button variant="secondary" size="small" onClick={onCancel}>
          {cancelLabel}
        </Button>
      </div>
    </div>
  );
}
