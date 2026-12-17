// withShortcuts.ts
import {
  Editor,
  Element as SlateElement,
  Range,
  Point,
  Transforms,
} from "slate";
import {
  setBlockType,
  toggleBulletedList,
  toggleOrderedList,
  toggleTaskList,
} from "../blockCommands";
import { toggleMark } from "../mark";
import { isCustomElement, type Element } from "../types";

export const SHORTCUTS = {
  // 列表
  "*": { type: "list-item", wrapper: "list", ordered: false },
  "-": { type: "list-item", wrapper: "list", ordered: false },
  "+": { type: "list-item", wrapper: "list", ordered: false },
  "1.": { type: "list-item", wrapper: "list", ordered: true },

  // 待办列表
  "[]": { type: "list-item", wrapper: "list", ordered: false, checked: false },
  "[x]": { type: "list-item", wrapper: "list", ordered: false, checked: true },

  // 标题 (已扩展至6级)
  "#": "heading-one",
  "##": "heading-two",
  "###": "heading-three",
  "####": "heading-four",
  "#####": "heading-five",
  "######": "heading-six",

  // 引用和代码
  ">": "block-quote",
  "```": "code-block",

  // 分割线
  "---": "divider",
};

export const MARK_HOTKEYS: Record<string, string> = {
  "mod+b": "bold",
  "mod+i": "italic",
  "mod+u": "underline",
  "mod+`": "code",
};

export interface HotkeyEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
}

export const isEditorHotkey = (hotkey: string, event: HotkeyEvent): boolean => {
  const mod = hotkey.startsWith("mod+");
  const key = mod ? hotkey.slice(4) : hotkey;
  const hasModifier = Boolean(event.ctrlKey || event.metaKey);
  if (mod !== hasModifier) return false;
  return typeof event.key === "string" && event.key.toLowerCase() === key.toLowerCase();
};

export const withShortcuts = (editor: Editor) => {
  const { deleteBackward, insertText } = editor;
  const onKeyDown = (editor as any).onKeyDown;

  editor.insertText = (text: string) => {
    const { selection } = editor;

    if (text.endsWith(" ") && selection && Range.isCollapsed(selection)) {
      const { anchor } = selection;
      const block = Editor.above(editor, {
        match: (n) => isCustomElement(n) && Editor.isBlock(editor, n as Element),
      });

      if (!block) {
        insertText(text);
        return;
      }

      const path = block[1];
      const start = Editor.start(editor, path);
      const range = { anchor, focus: start };
      const beforeText = Editor.string(editor, range) + text.slice(0, -1);

      // 注意：这里需要从长到短匹配，或者确保 SHORTCUTS 对象键的唯一性
      // 当前实现是精确匹配，所以顺序不影响
      const shortcut = (SHORTCUTS as Record<string, string | { type: string; wrapper: string; ordered?: boolean; checked?: boolean }>)[beforeText];

      if (shortcut) {
        Transforms.select(editor, range);
        Transforms.delete(editor);

        // 处理不同类型的快捷方式
        if (typeof shortcut === "string") {
          setBlockType(editor, shortcut);
        } else {
          const { ordered, checked } = shortcut;
          if (checked !== undefined) {
            toggleTaskList(editor);
            if (checked) {
              Transforms.setNodes<Element>(
                editor,
                { checked: true },
                {
                  match: (n) =>
                    isCustomElement(n) && n.type === "list-item",
                }
              );
            }
          } else if (ordered) {
            toggleOrderedList(editor);
          } else {
            toggleBulletedList(editor);
          }
        }
        return;
      }
    }
    insertText(text);
  };

  // 处理退格键 - 转换回普通段落
  editor.deleteBackward = (...args) => {
    const { selection } = editor;
    if (selection && Range.isCollapsed(selection)) {
      const match = Editor.above(editor, {
        match: (n) => isCustomElement(n) && Editor.isBlock(editor, n as Element),
      });

      if (match) {
        const [block, path] = match;
        const start = Editor.start(editor, path);

        if (
          isCustomElement(block) &&
          block.type !== "paragraph" &&
          Point.equals(selection.anchor, start)
        ) {
          setBlockType(editor, "paragraph");
          return;
        }
      }
    }
    deleteBackward(...args);
  };

  // 处理快捷键
  (editor as any).onKeyDown = (event: KeyboardEvent) => {
    for (const hotkey in MARK_HOTKEYS) {
      if (isEditorHotkey(hotkey, event)) {
        event.preventDefault();
        toggleMark(editor, MARK_HOTKEYS[hotkey]!);
        return;
      }
    }
    // 如果没有匹配到自定义热键，则调用原始的 onKeyDown
    if (onKeyDown) {
      onKeyDown(event);
    }
  };

  return editor;
};
