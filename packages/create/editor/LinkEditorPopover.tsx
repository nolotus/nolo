// create/editor/LinkEditorPopover.tsx (最终完美版：使用 Floating UI & 统一图标)

import React, { useRef, useEffect, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { useSlate } from "slate-react";
import { createPortal } from "react-dom";
import { useAppSelector } from "app/store";
import {
  useFloating,
  autoUpdate,
  offset,
  flip,
  shift,
} from "@floating-ui/react";

import { Portal, Menu, Button } from "./components";
import { useWebTheme } from "app/theme/webTheme";
import {
  placementEnterTravel,
  placementToTransformOrigin,
} from "render/web/ui/triggerOrigin";
import { triggerMotionStyles } from "render/web/ui/triggerMotion.styles";
import { editorFloatingStyles } from "./floatingSurface.styles";

// 1. [图标统一] 从 react-icons/lu 导入图标
import { Check as LuCheck, Trash2 as LuTrash2 } from "lucide-react";

interface LinkEditorPopoverProps {
  isOpen: boolean;
  initialUrl: string;
  onConfirm: (url: string) => void;
  onRemove: () => void;
  onClose: () => void;
}

export const LinkEditorPopover: React.FC<LinkEditorPopoverProps> = ({
  isOpen,
  initialUrl,
  onConfirm,
  onRemove,
  onClose,
}) => {
  const theme = useWebTheme();
  const inputRef = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState("");
  const isEditing = initialUrl !== "";

  // 2. 设置 @floating-ui/react Hook
  const { x, y, strategy, refs, placement } = useFloating({
    placement: "top",
    whileElementsMounted: autoUpdate,
    middleware: [offset(8), flip(), shift({ padding: 8 })],
  });

  // 3. 定位和焦点管理的副作用
  useEffect(() => {
    if (!isOpen) return;

    // 定位逻辑: 基于用户当前的文本选择
    const domSelection = window.getSelection();
    if (domSelection && domSelection.rangeCount > 0) {
      const domRange = domSelection.getRangeAt(0);
      refs.setReference({
        getBoundingClientRect: () => domRange.getBoundingClientRect(),
      });
    }

    // 焦点和状态更新逻辑
    setUrl(initialUrl);
    const focusTimer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => {
      window.clearTimeout(focusTimer);
    };
  }, [isOpen, initialUrl, refs]);

  const handleConfirm = () => {
    onConfirm(url.trim());
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleConfirm();
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  };

  if (!isOpen) {
    return null;
  }

  const travel = placementEnterTravel(placement, "top");

  return createPortal(
    <Menu
      ref={refs.setFloating}
      className={
        stylex.props(
          editorFloatingStyles.linkPopover,
          triggerMotionStyles.enter,
        ).className
      }
      style={
        {
          position: strategy,
          top: y ?? 0,
          left: x ?? 0,
          transformOrigin: placementToTransformOrigin(placement, "top"),
          "--nolo-enter-x": travel.x,
          "--nolo-enter-y": travel.y,
        } as React.CSSProperties & Record<`--${string}`, string>
      }
      onMouseDown={(e) => e.preventDefault()}
    >
      <input
        ref={inputRef}
        type="text"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder="粘贴或输入链接..."
        {...stylex.props(editorFloatingStyles.linkInput)}
      />
      {/* 4. [图标统一] 使用 LuCheck 和 LuTrash2 图标 */}
      <Button
        reversed
        active
        role="button"
        tabIndex={0}
        title="确认链接"
        aria-label="确认链接"
        onClick={handleConfirm}
      >
        <LuCheck size={20} color={theme.textSecondary} aria-hidden="true" />
      </Button>
      {isEditing && (
        <Button
          reversed
          active
          role="button"
          tabIndex={0}
          title="移除链接"
          aria-label="移除链接"
          onClick={onRemove}
        >
          <LuTrash2 size={16} color={theme.textSecondary} aria-hidden="true" />
        </Button>
      )}
    </Menu>,
    document.body
  );
};
