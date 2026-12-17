// utils/editor/linkCommands.ts
import { Editor, Transforms, Range } from "slate";
import { LinkElement, isCustomElement } from "../types"; // 假设你的类型定义在 a/types.ts

// 检查当前选区是否已存在链接
const isLinkActive = (editor: Editor) => {
  const [link] = Editor.nodes(editor, {
    match: (n) => isCustomElement(n) && n.type === "link",
  });
  return !!link;
};

// 移除链接（将 link 元素扁平化为纯文本）
const unwrapLink = (editor: Editor) => {
  Transforms.unwrapNodes(editor, {
    match: (n) => isCustomElement(n) && n.type === "link",
  });
};

// 包裹链接
const wrapLink = (editor: Editor, url: string) => {
  if (isLinkActive(editor)) {
    unwrapLink(editor);
  }

  const { selection } = editor;
  const isCollapsed = selection && Range.isCollapsed(selection);
  const link: LinkElement = {
    type: "link",
    url,
    children: isCollapsed ? [{ text: url }] : [],
  };

  if (isCollapsed) {
    Transforms.insertNodes(editor, link);
  } else {
    Transforms.wrapNodes(editor, link, { split: true });
    Transforms.collapse(editor, { edge: "end" });
  }
};

const SAFE_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:"]);

export const isSafeLinkUrl = (rawUrl: string): boolean => {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return false;
  if (trimmed.startsWith("\\")) return false;
  // Allow relative paths and fragment links without a scheme.
  if (trimmed.startsWith("/") || trimmed.startsWith("./") || trimmed.startsWith("../") || trimmed.startsWith("#")) {
    return !trimmed.startsWith("//") && !trimmed.startsWith("/\\");
  }
  // Detect explicit scheme (RFC 3986); reject anything outside the allowlist.
  const schemeMatch = /^([a-zA-Z][a-zA-Z\d+.-]*):/.exec(trimmed);
  if (schemeMatch) {
    return SAFE_LINK_PROTOCOLS.has(`${schemeMatch[1]!.toLowerCase()}:`);
  }
  return true;
};

// 主入口函数，用于切换链接状态
export const toggleLink = (editor: Editor, url?: string) => {
  const trimmed = url?.trim();
  if (!trimmed) {
    if (isLinkActive(editor)) {
      unwrapLink(editor);
    }
    return;
  }
  if (!isSafeLinkUrl(trimmed)) return;

  // 如果有选区，则直接包裹
  const { selection } = editor;
  if (!selection) return;

  wrapLink(editor, trimmed);
};

export const LinkCommands = {
  isLinkActive,
  toggleLink,
};
