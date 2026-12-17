// render/web/ui/LinkModal.tsx
import React, { useState, useEffect, useCallback } from "react";
import * as stylex from "@stylexjs/stylex";
import { useTranslation } from "app-contracts/i18n/react";
import { Dialog } from "render/web/ui/modal/Dialog";
import Button from "render/web/ui/Button";
import { Link as LuLink, Trash2 as LuTrash2 } from "lucide-react";
import { linkModalStyles } from "./linkModal.styles";

declare module "react" {
  interface StyleHTMLAttributes<T> {
    jsx?: boolean;
    global?: boolean;
  }
}

const ALLOWED_LINK_PROTOCOLS = new Set(["http", "https", "mailto", "tel"]);

/**
 * 校验并规范化 LinkModal 输入的 URL，拒绝 javascript:/vbscript:/data:/file: 等危险协议，
 * 允许 http(s)/mailto/tel、相对路径、锚点、protocol-relative 以及裸域名（含 host:port）。
 */
export function sanitizeLinkModalUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = trimmed.replace(/[\u0000-\u0020]+/g, "");
  if (!normalized) return null;
  if (
    normalized.startsWith("//") ||
    normalized.startsWith("/") ||
    normalized.startsWith("#") ||
    normalized.startsWith("?") ||
    normalized.startsWith("./") ||
    normalized.startsWith("../")
  ) {
    return trimmed;
  }
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(normalized);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (ALLOWED_LINK_PROTOCOLS.has(scheme)) {
      return trimmed;
    }
    // 允许 example.com:8080/path 形式的裸 host:port
    if (
      scheme.includes(".") &&
      /^:\d+(?:[/?#]|$)/.test(normalized.slice(schemeMatch[1].length))
    ) {
      return trimmed;
    }
    return null;
  }
  return trimmed;
}

interface LinkModalProps {
  isOpen: boolean;
  onClose: () => void;
  /**
   * 当用户确认时调用，传入最终的 URL
   */
  onConfirm: (url: string) => void;
  /**
   * 当用户点击移除链接时调用
   */
  onRemove: () => void;
  /**
   * 用于编辑模式下，传入当前链接的 URL
   */
  initialUrl?: string;
}

export const LinkModal: React.FC<LinkModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  onRemove,
  initialUrl = "",
}) => {
  const { t } = useTranslation();
  const [url, setUrl] = useState(initialUrl);

  useEffect(() => {
    if (isOpen) {
      setUrl(initialUrl || "");
    }
  }, [initialUrl, isOpen]);

  const safeUrl = sanitizeLinkModalUrl(url);

  const handleConfirm = useCallback(() => {
    if (safeUrl) {
      onConfirm(safeUrl);
      onClose();
    }
  }, [safeUrl, onConfirm, onClose]);

  const handleRemove = useCallback(() => {
    onRemove();
    onClose();
  }, [onRemove, onClose]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleConfirm();
    }
  };

  const isEditing = !!initialUrl;

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={
        isEditing
          ? t("linkModal.editTitle", "编辑链接")
          : t("linkModal.addTitle", "添加链接")
      }
      size="small"
    >
      <div {...stylex.props(linkModalStyles.container)}>
        <div {...stylex.props(linkModalStyles.inputWrapper)}>
          <LuLink
            size={16}
            className={stylex.props(linkModalStyles.inputIcon).className}
            aria-hidden="true"
          />
          <input
            type="text"
            {...stylex.props(linkModalStyles.input)}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={t("linkModal.placeholder", "https://example.com")}
            autoFocus
          />
        </div>

        <div {...stylex.props(linkModalStyles.actions)}>
          {isEditing && (
            <Button onClick={handleRemove} variant="danger" size="small">
              <LuTrash2 size={14} aria-hidden="true" />
              <span {...stylex.props(linkModalStyles.removeLabel)}>
                {t("common.remove", "移除")}
              </span>
            </Button>
          )}
          <div {...stylex.props(linkModalStyles.spacer)} />
          <Button onClick={onClose} variant="secondary" size="small">
            {t("common.cancel", "取消")}
          </Button>
          <Button onClick={handleConfirm} size="small" disabled={!safeUrl}>
            {isEditing ? t("common.save", "保存") : t("common.add", "添加")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
};
