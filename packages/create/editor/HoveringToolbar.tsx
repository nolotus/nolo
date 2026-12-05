// create/editor/HoveringToolbar.tsx (使用 @floating-ui/react 最终修复版)

import React, { useRef, useEffect, useState, useCallback } from "react";
import * as stylex from "@stylexjs/stylex";
import { Editor, Range, Element as SlateElement, Transforms } from "slate";
import { useFocused, useSlate, ReactEditor } from "slate-react";

// 1. 导入 @floating-ui/react
import {
  useFloating,
  autoUpdate,
  offset,
  flip,
  shift,
} from "@floating-ui/react";

import { Menu, Portal, Button } from "./components";
import { Bold as LuBold, Italic as LuItalic, Underline as LuUnderline, Link2 as LuLink2 } from "lucide-react";
import { isMarkActive, toggleMark } from "./mark";
import { isCustomElement, type LinkElement } from "./types";
import { LinkCommands } from "./utils/linkCommands";
import { LinkEditorPopover } from "./LinkEditorPopover";
import {
  placementEnterTravel,
  placementToTransformOrigin,
} from "render/web/ui/triggerOrigin";
import { triggerMotionStyles } from "render/web/ui/triggerMotion.styles";
import { editorFloatingStyles } from "./floatingSurface.styles";

const FORMAT_LABELS: Record<string, string> = {
  bold: "粗体",
  italic: "斜体",
  underline: "下划线",
};

const FormatButton = ({
  format,
  icon: Icon,
}: {
  format: string;
  icon: React.ComponentType<{ size?: number; "aria-hidden"?: boolean | "true" | "false" }>;
}) => {
  const editor = useSlate();
  const active = isMarkActive(editor, format);
  const label = FORMAT_LABELS[format] || format;
  return (
    <Button
      reversed
      active={active}
      role="button"
      tabIndex={0}
      title={label}
      aria-label={label}
      aria-pressed={active}
      onMouseDown={(e) => {
        e.preventDefault();
        toggleMark(editor, format);
      }}
    >
      <Icon size={16} aria-hidden="true" />
    </Button>
  );
};

export const HoveringToolbar = () => {
  const editor = useSlate();
  const inFocus = useFocused();

  // 2. 设置 useFloating Hook
  const { x, y, strategy, refs, placement } = useFloating({
    placement: "top",
    whileElementsMounted: autoUpdate,
    middleware: [offset(8), flip(), shift({ padding: 8 })],
  });

  const [isLinkEditorOpen, setLinkEditorOpen] = useState(false);
  const [showToolbar, setShowToolbar] = useState(false);
  const [savedSelection, setSavedSelection] = useState<Range | null>(null);

  // 3. 重写 useEffect，只负责更新浮动UI的引用和可见性
  useEffect(() => {
    const { selection } = editor;

    const shouldShow = !!(
      selection &&
      inFocus &&
      !isLinkEditorOpen &&
      !Range.isCollapsed(selection) &&
      Editor.string(editor, selection) !== ""
    );

    setShowToolbar(shouldShow);

    if (shouldShow) {
      const domSelection = window.getSelection();
      if (domSelection && domSelection.rangeCount > 0) {
        // 创建一个基于用户文本选择的“虚拟”引用元素
        const domRange = domSelection.getRangeAt(0);
        refs.setReference({
          getBoundingClientRect: () => domRange.getBoundingClientRect(),
        });
      }
    }
  }, [editor.selection, inFocus, isLinkEditorOpen, refs, editor]);

  const getActiveLinkUrl = useCallback(() => {
    const [linkNode] = Editor.nodes(editor, {
      match: (n) => isCustomElement(n) && n.type === "link",
      at: editor.selection || undefined,
    });
    return linkNode ? (linkNode[0] as LinkElement).url : "";
  }, [editor]);

  const handleOpenLinkEditor = useCallback(() => {
    if (editor.selection) {
      setSavedSelection(editor.selection);
      setLinkEditorOpen(true);
    }
  }, [editor]);

  const handleCloseLinkEditor = useCallback(() => {
    setLinkEditorOpen(false);
    if (savedSelection) {
      ReactEditor.focus(editor as ReactEditor);
      Transforms.select(editor, savedSelection);
    }
    setSavedSelection(null);
  }, [editor, savedSelection]);

  const handleConfirmLink = useCallback(
    (url: string) => {
      if (savedSelection) {
        Transforms.select(editor, savedSelection);
        LinkCommands.toggleLink(editor, url);
        handleCloseLinkEditor();
      }
    },
    [editor, savedSelection, handleCloseLinkEditor]
  );

  const handleRemoveLink = useCallback(() => {
    if (savedSelection) {
      Transforms.select(editor, savedSelection);
      LinkCommands.toggleLink(editor);
      handleCloseLinkEditor();
    }
  }, [editor, savedSelection, handleCloseLinkEditor]);

  const travel = placementEnterTravel(placement, "top");

  return (
    <>
      <Portal>
        {showToolbar && (
          <Menu
            ref={refs.setFloating}
            className={
              stylex.props(
                editorFloatingStyles.hoveringToolbar,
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
            <FormatButton format="bold" icon={LuBold} />
            <FormatButton format="italic" icon={LuItalic} />
            <FormatButton format="underline" icon={LuUnderline} />
            <Button
              reversed
              active={LinkCommands.isLinkActive(editor)}
              role="button"
              tabIndex={0}
              title="链接"
              aria-label="链接"
              aria-pressed={LinkCommands.isLinkActive(editor)}
              onMouseDown={(e) => {
                e.preventDefault();
                handleOpenLinkEditor();
              }}
            >
              <LuLink2 size={16} aria-hidden="true" />
            </Button>
          </Menu>
        )}
      </Portal>

      {/* LinkEditorPopover 现在也需要改造以接收浮动UI的上下文 */}
      <LinkEditorPopover
        isOpen={isLinkEditorOpen}
        // [核心修改] 不再传递 DOMRect，让 LinkEditorPopover 自己处理定位
        onConfirm={handleConfirmLink}
        onRemove={handleRemoveLink}
        onClose={handleCloseLinkEditor}
        initialUrl={getActiveLinkUrl()}
      />
    </>
  );
};
