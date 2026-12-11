import { Descendant } from "slate";
import { CodeBlockType, isCustomElement } from "../types";

const nodeHasPlainCodeCache = new WeakMap<object, boolean>();

function nodeHasPlainCodeBlock(node: Descendant): boolean {
  if (!isCustomElement(node)) return false;
  const cached = nodeHasPlainCodeCache.get(node);
  if (cached !== undefined) return cached;

  let result = false;
  if (node.type === CodeBlockType) {
    result = (node as any).preview !== "true";
  } else {
    const children = node.children as Descendant[] | undefined;
    if (Array.isArray(children)) {
      for (let i = 0; i < children.length; i++) {
        if (nodeHasPlainCodeBlock(children[i]!)) {
          result = true;
          break;
        }
      }
    }
  }
  nodeHasPlainCodeCache.set(node, result);
  return result;
}

/**
 * 是否存在需要语法高亮的 code block：
 * - 节点类型为 code block
 * - 且 preview !== "true"
 *
 * 利用 Slate 结构共享按节点 WeakMap 缓存，避免每次按键递归扫描整棵文档树。
 */
export function hasPlainCodeBlock(nodes: readonly Descendant[]): boolean {
  for (let i = 0; i < nodes.length; i++) {
    if (nodeHasPlainCodeBlock(nodes[i]!)) return true;
  }
  return false;
}

/**
 * 收集需要高亮的 code block 所使用的语言（小写）。
 * 后续按需加载 Prism 语言包会用到。
 */
export function collectCodeBlockLanguages(nodes: readonly Descendant[]): Set<string> {
  const langs = new Set<string>();
  const walk = (nodeList: readonly Descendant[]) => {
    for (let i = 0; i < nodeList.length; i++) {
      const node = nodeList[i]!;
      if (!isCustomElement(node)) continue;
      if (node.type === CodeBlockType && (node as any).preview !== "true") {
        langs.add(((node as any).language || "plain").toLowerCase());
      }
      const children = node.children as Descendant[] | undefined;
      if (Array.isArray(children)) walk(children);
    }
  };
  walk(nodes);
  return langs;
}
