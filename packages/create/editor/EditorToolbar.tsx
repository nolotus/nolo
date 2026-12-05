// 文件：create/editor/EditorToolbar.tsx

import React, { useState, useCallback, useRef } from "react";
import { useSlate, ReactEditor } from "slate-react";
import { Editor, Element as SlateElement, Transforms } from "slate";

import { Button, Menu } from "./components";
import { CodeBlockButton } from "./CodeBlockButton";
import { isCustomElement, type Element, type LinkElement } from "./types";
import {
  getActiveListVariant,
  insertResourceEmbed,
  isBlockActive,
  setBlockType,
  toggleBulletedList,
  toggleOrderedList,
  toggleTaskList,
} from "./blockCommands";
import { isMarkActive, toggleMark } from "./mark";
import { LinkCommands } from "./utils/linkCommands";
import { LinkModal } from "render/web/ui/LinkModal";
import { useAppDispatch } from "app/store";
import { isImageFile } from "app/utils/fileUtils";
import { insertImageFromFile } from "./imageUpload";

import {
  Bold as LuBold,
  Italic as LuItalic,
  Underline as LuUnderline,
  Code as LuCode,
  Quote as LuQuote,
  Heading1 as LuHeading1,
  Heading2 as LuHeading2,
  ListOrdered as LuListOrdered,
  List as LuList,
  SquareCheck as LuSquareCheck,
  AlignLeft as LuAlignLeft,
  AlignCenter as LuAlignCenter,
  AlignRight as LuAlignRight,
  AlignJustify as LuAlignJustify,
  Link as LuLink,
  Table2 as LuTable2,
  ImagePlus as LuImagePlus,
  Blocks as LuBlocks,
} from "lucide-react";

const TEXT_ALIGN_TYPES = ["left", "center", "right", "justify"];
const LIST_TYPE = "list";
const TASK_LIST_TYPE = "task-list";

// === 表格插入 ===
const isTableActive = (editor: Editor) => {
  const [table] = Editor.nodes(editor, {
    match: (n) => isCustomElement(n) && n.type === "table",
  });
  return !!table;
};

const insertTable = (editor: Editor) => {
  if (isTableActive(editor)) return;

  const createTableCell = (): SlateElement =>
    ({
      type: "table-cell",
      children: [{ type: "paragraph", children: [{ text: "" }] }],
    } as unknown as SlateElement);

  const createTableRow = (cols: number): SlateElement =>
    ({
      type: "table-row",
      children: Array.from({ length: cols }, createTableCell),
    } as unknown as SlateElement);

  const tableNode: SlateElement = {
    type: "table",
    columns: [
      { width: null, align: "left" },
      { width: null, align: "left" },
    ],
    children: [createTableRow(2), createTableRow(2)],
  } as unknown as SlateElement;

  Transforms.insertNodes(editor, tableNode);

  const [tableEntry] = Editor.nodes(editor, {
    match: (n) => isCustomElement(n) && n.type === "table",
  });
  if (tableEntry) {
    Transforms.select(editor, Editor.start(editor, tableEntry[1]));
  }
};

const TableButton: React.FC = () => {
  const editor = useSlate();
  const isDisabled = isTableActive(editor);
  const label = "插入表格";

  return (
    <Button
      disabled={isDisabled}
      role="button"
      tabIndex={isDisabled ? -1 : 0}
      aria-disabled={isDisabled || undefined}
      title={label}
      aria-label={label}
      onMouseDown={(e: React.MouseEvent) => {
        e.preventDefault();
        if (isDisabled) return;
        insertTable(editor);
      }}
    >
      <LuTable2 size={18} aria-hidden="true" />
    </Button>
  );
};

// === 图片按钮（点击上传） ===
const ImageButton: React.FC = () => {
  const editor = useSlate();
  const dispatch = useAppDispatch();
  const inputRef = useRef<HTMLInputElement | null>(null);

  const openFilePicker = useCallback(() => {
    inputRef.current?.click();
  }, []);

  const handleChange: React.ChangeEventHandler<HTMLInputElement> = async (
    event
  ) => {
    const file = event.target.files?.[0];
    if (!file) return;
    event.target.value = "";
    if (!isImageFile(file)) return;

    if (!ReactEditor.isFocused(editor as ReactEditor)) {
      ReactEditor.focus(editor as ReactEditor);
    }
    await insertImageFromFile(editor, dispatch, file);
  };

  const label = "插入图片";

  return (
    <>
      <Button
        role="button"
        tabIndex={0}
        title={label}
        aria-label={label}
        onMouseDown={(e) => {
          e.preventDefault();
          openFilePicker();
        }}
      >
        <LuImagePlus size={18} aria-hidden="true" />
      </Button>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        style={{ display: "none" }}
        onChange={handleChange}
      />
    </>
  );
};

// === 通用 block / mark 按钮 ===

export const Toolbar: React.FC<{
  className?: string;
  style?: React.CSSProperties;
  children?: React.ReactNode;
}> = ({ className = "", style = {}, ...props }) => (
  <Menu
    {...props}
    className={`editor-toolbar ${className}`}
    style={{
      position: "relative",
      padding: "var(--space-2) var(--space-3)",
      backgroundColor: "var(--backgroundSecondary)",
      borderRadius: "var(--space-1)",
      boxShadow: "0 1px 3px var(--shadowMedium)",
      marginBottom: "var(--space-4)",
      display: "flex",
      flexWrap: "wrap",
      alignItems: "center",
      gap: "var(--space-2)",
      ...style,
    }}
  />
);

const toggleBlock = (editor: Editor, format: string, ordered?: boolean) => {
  const isTaskList = format === TASK_LIST_TYPE;
  const isList = format === "list" || isTaskList;

  if (isTaskList) {
    toggleTaskList(editor);
    return;
  }

  if (format === "list") {
    if (ordered) {
      toggleOrderedList(editor);
    } else {
      toggleBulletedList(editor);
    }
    return;
  }

  if (TEXT_ALIGN_TYPES.includes(format)) {
    const active = isBlockActive(editor, format, "align");
    Transforms.setNodes<Element>(editor, {
      align: (active ? undefined : format) as "left" | "center" | "right" | "justify" | undefined,
    });
    return;
  }

  const active = isBlockActive(editor, format, "type");
  setBlockType(editor, active ? "paragraph" : format);
};

const BLOCK_LABELS: Record<string, string> = {
  "heading-one": "一级标题",
  "heading-two": "二级标题",
  quote: "引用",
  list: "列表",
  "task-list": "任务列表",
  left: "左对齐",
  center: "居中对齐",
  right: "右对齐",
  justify: "两端对齐",
};

const MARK_LABELS: Record<string, string> = {
  bold: "粗体",
  italic: "斜体",
  underline: "下划线",
  code: "行内代码",
};

const BlockButton: React.FC<{
  format: string;
  Icon: React.ComponentType<{ size?: number; "aria-hidden"?: boolean | "true" | "false" }>;
  ordered?: boolean;
  label?: string;
}> = ({ format, Icon, ordered, label }) => {
  const editor = useSlate();
  const active =
    format === TASK_LIST_TYPE
      ? getActiveListVariant(editor) === "task"
      : format === LIST_TYPE
        ? getActiveListVariant(editor) === (ordered ? "ordered" : "unordered")
        : isBlockActive(
          editor,
          format,
          TEXT_ALIGN_TYPES.includes(format) ? "align" : "type"
        );
  const accessibleName =
    label ||
    (format === LIST_TYPE
      ? ordered
        ? "有序列表"
        : "无序列表"
      : BLOCK_LABELS[format] || format);
  return (
    <Button
      active={active}
      role="button"
      tabIndex={0}
      title={accessibleName}
      aria-label={accessibleName}
      aria-pressed={active}
      onMouseDown={(e) => {
        e.preventDefault();
        toggleBlock(editor, format, ordered);
      }}
    >
      <Icon size={18} aria-hidden="true" />
    </Button>
  );
};

const MarkButton: React.FC<{
  format: string;
  Icon: React.ComponentType<{ size?: number; "aria-hidden"?: boolean | "true" | "false" }>;
  label?: string;
}> = ({
  format,
  Icon,
  label,
}) => {
  const editor = useSlate();
  const active = isMarkActive(editor, format);
  const accessibleName = label || MARK_LABELS[format] || format;
  return (
    <Button
      active={active}
      role="button"
      tabIndex={0}
      title={accessibleName}
      aria-label={accessibleName}
      aria-pressed={active}
      onMouseDown={(e) => {
        e.preventDefault();
        toggleMark(editor, format);
      }}
    >
      <Icon size={18} aria-hidden="true" />
    </Button>
  );
};

const LinkButton: React.FC = () => {
  const editor = useSlate();
  const [isModalOpen, setModalOpen] = useState(false);
  const isActive = LinkCommands.isLinkActive(editor);

  const getActiveLinkUrl = useCallback(() => {
    if (!isActive) return "";
    const [link] = Editor.nodes(editor, {
      match: (n) => isCustomElement(n) && n.type === "link",
    });
    return link ? (link[0] as LinkElement).url : "";
  }, [editor, isActive]);

  const handleConfirm = (url: string) => {
    LinkCommands.toggleLink(editor, url);
    setModalOpen(false);
  };
  const handleRemove = () => {
    LinkCommands.toggleLink(editor);
    setModalOpen(false);
  };

  const label = "链接";

  return (
    <>
      <Button
        active={isActive}
        role="button"
        tabIndex={0}
        title={label}
        aria-label={label}
        aria-pressed={isActive}
        onMouseDown={(e) => {
          e.preventDefault();
          if (!ReactEditor.isFocused(editor as ReactEditor)) {
            ReactEditor.focus(editor as ReactEditor);
          }
          setModalOpen(true);
        }}
      >
        <LuLink size={18} aria-hidden="true" />
      </Button>
      {isModalOpen && (
        <LinkModal
          isOpen={isModalOpen}
          onClose={() => setModalOpen(false)}
          onConfirm={handleConfirm}
          onRemove={handleRemove}
          initialUrl={getActiveLinkUrl()}
        />
      )}
    </>
  );
};

const ResourceEmbedButton: React.FC = () => {
  const editor = useSlate();
  const [open, setOpen] = useState(false);
  const [resourceType, setResourceType] = useState<"table" | "page" | "attachment" | "app">("table");
  const [resourceId, setResourceId] = useState("");
  const [title, setTitle] = useState("");

  const handleInsert = () => {
    const trimmedId = resourceId.trim();
    if (!trimmedId) return;
    insertResourceEmbed(editor, {
      resourceType,
      resourceId: trimmedId,
      displayMode: "embed",
      ...(title.trim() ? { title: title.trim() } : {}),
    });
    setResourceId("");
    setTitle("");
    setOpen(false);
  };

  return (
    <span style={{ position: "relative", display: "inline-flex" }}>
      <Button
        role="button"
        title="嵌入资源"
        aria-label="嵌入资源"
        data-insert-resource-embed-trigger="true"
        onMouseDown={(e: React.MouseEvent) => {
          e.preventDefault();
          setOpen((v) => !v);
        }}
      >
        <LuBlocks size={18} aria-hidden="true" />
      </Button>
      {open && (
        <div
          role="dialog"
          aria-label="嵌入资源"
          data-insert-resource-embed-popover="true"
          style={{
            position: "absolute",
            top: "100%",
            right: 0,
            zIndex: 40,
            marginTop: "6px",
            width: "260px",
            padding: "12px",
            borderRadius: "10px",
            background: "var(--surface, #fff)",
            border: "1px solid var(--border, #e5e7eb)",
            boxShadow: "0 10px 28px rgba(0,0,0,0.16)",
            display: "flex",
            flexDirection: "column",
            gap: "8px",
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <select
            aria-label="资源类型"
            data-embed-resource-type="true"
            value={resourceType}
            onChange={(e) => setResourceType(e.target.value as any)}
            style={{ padding: "6px 8px", borderRadius: "6px", border: "1px solid var(--border, #d1d5db)" }}
          >
            <option value="table">Table</option>
            <option value="page">Page</option>
            <option value="attachment">Attachment</option>
            <option value="app">App</option>
          </select>
          <input
            type="text"
            aria-label="资源 ID"
            data-embed-resource-id="true"
            placeholder="资源 ID（例如 tbl-123）"
            value={resourceId}
            onChange={(e) => setResourceId(e.target.value)}
            style={{ padding: "6px 8px", borderRadius: "6px", border: "1px solid var(--border, #d1d5db)" }}
          />
          <input
            type="text"
            aria-label="显示标题（可选）"
            data-embed-resource-title="true"
            placeholder="显示标题（可选）"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            style={{ padding: "6px 8px", borderRadius: "6px", border: "1px solid var(--border, #d1d5db)" }}
          />
          <div style={{ display: "flex", justifyContent: "flex-end", gap: "6px" }}>
            <button type="button" onClick={() => setOpen(false)}>取消</button>
            <button
              type="button"
              data-embed-resource-submit="true"
              disabled={!resourceId.trim()}
              onClick={handleInsert}
            >
              插入
            </button>
          </div>
        </div>
      )}
    </span>
  );
};

export const EditorToolbar: React.FC = () => {
  const groupStyle: React.CSSProperties = {
    display: "flex",
    gap: "var(--space-1)",
  };

  const divider = (
    <div
      style={{
        borderLeft: "1px solid var(--border)",
        height: "var(--space-5)",
      }}
    />
  );

  return (
    <Toolbar>
      {/* 文本样式组 */}
      <div style={groupStyle}>
        <MarkButton format="bold" Icon={LuBold} />
        <MarkButton format="italic" Icon={LuItalic} />
        <MarkButton format="underline" Icon={LuUnderline} />
        <MarkButton format="code" Icon={LuCode} />
        <LinkButton />
      </div>
      {divider}
      {/* 标题/引用组 */}
      <div style={groupStyle}>
        <BlockButton format="heading-one" Icon={LuHeading1} />
        <BlockButton format="heading-two" Icon={LuHeading2} />
        <BlockButton format="quote" Icon={LuQuote} />
      </div>
      {divider}
      {/* 列表组 */}
      <div style={groupStyle}>
        <BlockButton format="list" ordered={true} Icon={LuListOrdered} />
        <BlockButton format="list" ordered={false} Icon={LuList} />
        <BlockButton format="task-list" Icon={LuSquareCheck} />
      </div>
      {divider}
      {/* 对齐组 */}
      <div style={groupStyle}>
        <BlockButton format="left" Icon={LuAlignLeft} />
        <BlockButton format="center" Icon={LuAlignCenter} />
        <BlockButton format="right" Icon={LuAlignRight} />
        <BlockButton format="justify" Icon={LuAlignJustify} />
      </div>
      {divider}
      {/* 代码块组 */}
      <div style={groupStyle}>
        <CodeBlockButton />
      </div>
      {divider}
      {/* 图片 / 表格 / 资源嵌入组 */}
      <div style={groupStyle}>
        <ImageButton />
        <TableButton />
        <ResourceEmbedButton />
      </div>
    </Toolbar>
  );
};
