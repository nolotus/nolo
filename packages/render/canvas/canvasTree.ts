import { isRecord } from "core/isRecord";
import type { CanvasDocument, CanvasEvent, CanvasNode } from "./types";

const ALLOWED_NODE_TYPES = new Set([
  "Canvas",
  "Stack",
  "Grid",
  "Section",
  "Text",
  "Button",
  "Card",
  "MetricCard",
  "Chart",
  "List",
  "Table",
  "Toolbar",
]);

const ALLOWED_STYLE_KEYS = new Set([
  "alignItems",
  "background",
  "backgroundColor",
  "border",
  "borderColor",
  "borderRadius",
  "color",
  "display",
  "fontSize",
  "fontWeight",
  "gap",
  "gridTemplateColumns",
  "height",
  "justifyContent",
  "margin",
  "maxWidth",
  "minHeight",
  "padding",
  "textAlign",
  "width",
]);

const FORBIDDEN_IDS = new Set(["__proto__", "constructor", "prototype"]);

export const MAX_CANVAS_TREE_DEPTH = 32;
export const MAX_CANVAS_TREE_NODES = 1000;
const MAX_STYLE_VALUE_LENGTH = 256;
const UNSAFE_STYLE_VALUE_PATTERN =
  /url\s*\(|expression\s*\(|@import|behavior\s*:|-moz-binding|[;{}]|[\u0000-\u001f\u007f]/i;

export function createCanvasDocument(rootId = "root"): CanvasDocument {
  return {
    version: 1,
    root: {
      id: rootId,
      type: "Canvas",
      children: [],
    },
    selectedNodeId: null,
  };
}

export function isSafeId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[a-zA-Z0-9_-]{1,80}$/.test(value) &&
    !FORBIDDEN_IDS.has(value)
  );
}

function isSafePrimitive(value: unknown) {
  return (
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value)) ||
    typeof value === "boolean"
  );
}

function isSafeRuntimeValue(value: unknown) {
  return (
    isSafePrimitive(value) ||
    (Array.isArray(value) && value.every((item) => isSafePrimitive(item)))
  );
}

function sanitizeRuntimeAction(value: unknown) {
  if (!isRecord(value) || typeof value.type !== "string") return null;

  if (value.type === "toggle" && isSafeId(value.key)) {
    return { type: "toggle", key: value.key };
  }

  if (
    value.type === "setState" &&
    isSafeId(value.key) &&
    isSafeRuntimeValue(value.value)
  ) {
    return { type: "setState", key: value.key, value: value.value };
  }

  if (value.type === "scrollTo" && isSafeId(value.targetId)) {
    return { type: "scrollTo", targetId: value.targetId };
  }

  return null;
}

function sanitizeProps(props: unknown): Record<string, unknown> | undefined {
  if (!isRecord(props)) return undefined;

  const safeProps: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (
      key.startsWith("on") ||
      key === "dangerouslySetInnerHTML" ||
      FORBIDDEN_IDS.has(key)
    ) {
      continue;
    }

    if (key === "action" || key === "runtimeAction") {
      const action = sanitizeRuntimeAction(value);
      if (action) safeProps[key] = action;
      continue;
    }

    if (isSafePrimitive(value)) {
      safeProps[key] = value;
      continue;
    }

    if (
      Array.isArray(value) &&
      value.every((item) => isSafePrimitive(item))
    ) {
      safeProps[key] = value;
      continue;
    }

    if (
      key === "rows" &&
      Array.isArray(value) &&
      value.every((row) => Array.isArray(row) && row.every(isSafePrimitive))
    ) {
      safeProps[key] = value;
    }
  }

  return Object.keys(safeProps).length ? safeProps : undefined;
}

function sanitizeStyle(style: unknown): Record<string, string | number> | undefined {
  if (!isRecord(style)) return undefined;

  const safeStyle: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(style)) {
    if (!ALLOWED_STYLE_KEYS.has(key)) continue;
    if (typeof value !== "string" && typeof value !== "number") continue;
    if (typeof value === "number" && !Number.isFinite(value)) continue;
    if (
      typeof value === "string" &&
      (value.length > MAX_STYLE_VALUE_LENGTH || UNSAFE_STYLE_VALUE_PATTERN.test(value))
    ) {
      continue;
    }
    safeStyle[key] = value;
  }

  return Object.keys(safeStyle).length ? safeStyle : undefined;
}

function sanitizeCanvasNode(
  node: unknown,
  depth = 0,
  budget: { remaining: number } = { remaining: MAX_CANVAS_TREE_NODES },
): CanvasNode | null {
  if (depth > MAX_CANVAS_TREE_DEPTH || budget.remaining <= 0) return null;
  if (!isRecord(node) || !isSafeId(node.id) || typeof node.type !== "string") {
    return null;
  }
  if (!ALLOWED_NODE_TYPES.has(node.type)) return null;
  budget.remaining -= 1;

  let children: CanvasNode[] | undefined;
  if (Array.isArray(node.children) && budget.remaining > 0) {
    children = [];
    for (const child of node.children) {
      if (budget.remaining <= 0) break;
      const sanitized = sanitizeCanvasNode(child, depth + 1, budget);
      if (sanitized) children.push(sanitized);
    }
  }
  const props = sanitizeProps(node.props);
  const style = sanitizeStyle(node.style);

  return {
    id: node.id,
    type: node.type as CanvasNode["type"],
    ...(props ? { props } : {}),
    ...(style ? { style } : {}),
    ...(children?.length ? { children } : {}),
  };
}

function collectSubtreeNodeIds(
  node: CanvasNode,
  seen = new Set<string>(),
): { ids: Set<string>; valid: boolean } {
  if (!isSafeId(node.id) || seen.has(node.id)) {
    return { ids: seen, valid: false };
  }
  seen.add(node.id);

  for (const child of node.children ?? []) {
    const childResult = collectSubtreeNodeIds(child, seen);
    if (!childResult.valid) {
      return { ids: seen, valid: false };
    }
  }

  return { ids: seen, valid: true };
}

function hasConflictingNodeId(
  root: CanvasNode,
  candidateIds: Set<string>,
  ignoreSubtreeRootId?: string,
): boolean {
  if (root.id === ignoreSubtreeRootId) return false;
  if (candidateIds.has(root.id)) return true;

  for (const child of root.children ?? []) {
    if (hasConflictingNodeId(child, candidateIds, ignoreSubtreeRootId)) {
      return true;
    }
  }

  return false;
}

export function normalizeCanvasEvent(event: CanvasEvent): CanvasEvent | null {
  if (!isRecord(event) || typeof event.type !== "string") return null;

  if (event.type === "selectNode") {
    return event.id === null || isSafeId(event.id) ? event : null;
  }

  if (event.type === "appendNode") {
    if (!isSafeId(event.parentId)) return null;
    const node = sanitizeCanvasNode(event.node);
    return node ? { type: "appendNode", parentId: event.parentId, node } : null;
  }

  if (event.type !== "updateNode") return null;
  if (!isSafeId(event.id) || !isRecord(event.patch)) return null;
  const props = sanitizeProps(event.patch.props);
  const style = sanitizeStyle(event.patch.style);
  if (!props && !style) return null;

  return {
    type: "updateNode",
    id: event.id,
    patch: {
      ...(props ? { props } : {}),
      ...(style ? { style } : {}),
    },
  };
}

export function getCanvasNodeSelectionPayload(document: CanvasDocument) {
  if (!document.selectedNodeId) return null;
  const path = findCanvasNodePath(document.root, document.selectedNodeId);
  const selectedNode = path?.at(-1);
  if (!path || !selectedNode) return null;

  return {
    selectedNodeId: selectedNode.id,
    part: String(selectedNode.props?.part ?? selectedNode.id),
    path: path.map((node) => node.id),
    type: selectedNode.type,
    props: selectedNode.props ?? {},
    style: selectedNode.style ?? {},
  };
}

export function findCanvasNodePath(
  node: CanvasNode,
  targetId: string,
  path: CanvasNode[] = []
): CanvasNode[] | null {
  const nextPath = [...path, node];
  if (node.id === targetId) return nextPath;

  for (const child of node.children ?? []) {
    const result = findCanvasNodePath(child, targetId, nextPath);
    if (result) return result;
  }

  return null;
}

function updateNodeTree(
  node: CanvasNode,
  targetId: string,
  updater: (node: CanvasNode) => CanvasNode
): { node: CanvasNode; changed: boolean } {
  if (node.id === targetId) {
    return { node: updater(node), changed: true };
  }

  let changed = false;
  const children = (node.children ?? []).map((child) => {
    const result = updateNodeTree(child, targetId, updater);
    changed ||= result.changed;
    return result.node;
  });

  if (!changed) return { node, changed: false };
  return {
    node: {
      ...node,
      children,
    },
    changed: true,
  };
}

export function applyCanvasEvent(
  document: CanvasDocument,
  event: CanvasEvent
): CanvasDocument {
  const normalizedEvent = normalizeCanvasEvent(event);
  if (!normalizedEvent) return document;
  event = normalizedEvent;

  if (event.type === "selectNode") {
    return {
      ...document,
      selectedNodeId: event.id,
    };
  }

  if (event.type === "appendNode") {
    const subtreeCheck = collectSubtreeNodeIds(event.node);
    if (!subtreeCheck.valid) return document;

    if (findCanvasNodePath(document.root, event.node.id)) {
      if (hasConflictingNodeId(document.root, subtreeCheck.ids, event.node.id)) {
        return document;
      }

      const updated = updateNodeTree(document.root, event.node.id, (node) => ({
        ...node,
        type: event.node.type,
        props: { ...(node.props ?? {}), ...(event.node.props ?? {}) },
        style: { ...(node.style ?? {}), ...(event.node.style ?? {}) },
        children: event.node.children ?? node.children,
      }));

      return updated.changed ? { ...document, root: updated.node } : document;
    }

    if (hasConflictingNodeId(document.root, subtreeCheck.ids)) {
      return document;
    }

    const result = updateNodeTree(document.root, event.parentId, (node) => ({
      ...node,
      children: [...(node.children ?? []), event.node],
    }));

    if (!result.changed) return document;
    return {
      ...document,
      root: result.node,
    };
  }

  const result = updateNodeTree(document.root, event.id, (node) => ({
    ...node,
    props: event.patch.props ? { ...(node.props ?? {}), ...event.patch.props } : node.props,
    style: event.patch.style ? { ...(node.style ?? {}), ...event.patch.style } : node.style,
  }));

  if (!result.changed) return document;
  return {
    ...document,
    root: result.node,
  };
}
