import { Descendant } from "slate";

/** 将纯文本按行转换为 Slate `paragraph` 节点数组；空或非字符串输入返回空段落。 */
export const convertTxtToSlate = (textContent: string): Descendant[] => {
  if (typeof textContent !== "string" || !textContent) {
    return [{ type: "paragraph", children: [{ text: "" }] } as Descendant];
  }
  return textContent
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => ({ type: "paragraph", children: [{ text: line }] }));
};
