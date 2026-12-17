import { stripBasename } from "./path";
import type { RouteMatch, RouteObject } from "./types";

type CompiledSegment =
  | { kind: "static"; value: string }
  | { kind: "param"; name: string }
  | { kind: "wildcard" };

type CompiledRouteNode<
  TElement = unknown,
  TRoute extends RouteObject<TElement> = RouteObject<TElement>,
> = {
  route: TRoute;
  segments: CompiledSegment[];
  isPathless: boolean;
  isCatchAllWildcard: boolean;
  hasMidWildcard: boolean;
  hasIndexDescendant: boolean;
  score: number;
  order: number;
  children: CompiledChildIndex<TElement, TRoute> | null;
};

type CompiledChildIndex<
  TElement = unknown,
  TRoute extends RouteObject<TElement> = RouteObject<TElement>,
> = {
  /** Routes whose first segment is a static literal, grouped by that literal and pre-sorted by score. */
  staticByFirst: Map<string, CompiledRouteNode<TElement, TRoute>[]>;
  /** Routes starting with :param or pathless/root layouts, pre-sorted by score. */
  dynamicOrPathless: CompiledRouteNode<TElement, TRoute>[];
  /** Catch-all `*` children in declaration order. */
  wildcards: CompiledRouteNode<TElement, TRoute>[];
  /** First `index: true` child, if any. */
  indexChild: CompiledRouteNode<TElement, TRoute> | null;
};

export type CompiledRouteTree<
  TElement = unknown,
  TRoute extends RouteObject<TElement> = RouteObject<TElement>,
> = {
  readonly __compiledRouteTree: true;
  readonly roots: readonly CompiledRouteNode<TElement, TRoute>[];
};

const compiledCache = new WeakMap<readonly RouteObject[], CompiledRouteTree>();

function isCompiledTree<TElement, TRoute extends RouteObject<TElement>>(
  input: readonly TRoute[] | CompiledRouteTree<TElement, TRoute>,
): input is CompiledRouteTree<TElement, TRoute> {
  return (
    !Array.isArray(input) &&
    typeof input === "object" &&
    input !== null &&
    (input as CompiledRouteTree).__compiledRouteTree === true
  );
}

function scoreRoutePath(parts: string[]): number {
  if (parts.length === 0) return 1;
  let score = parts.length;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === "*") score -= 100;
    else if (part.charCodeAt(0) === 58 /* ":" */) score += 3;
    else score += 10;
  }
  return score;
}

function compileNode<TElement, TRoute extends RouteObject<TElement>>(
  route: TRoute,
  order: number,
): CompiledRouteNode<TElement, TRoute> {
  const rawPath = route.path;
  const parts = rawPath ? splitSegments(rawPath) : [];
  const isPathless = parts.length === 0;
  const isCatchAllWildcard = parts.length === 1 && parts[0] === "*";
  let hasMidWildcard = false;

  const segments: CompiledSegment[] = new Array(parts.length);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === "*") {
      segments[i] = { kind: "wildcard" };
      if (!isCatchAllWildcard) hasMidWildcard = true;
    } else if (part.charCodeAt(0) === 58 /* ":" */) {
      segments[i] = { kind: "param", name: part.slice(1) };
    } else {
      segments[i] = { kind: "static", value: part };
    }
  }

  const children =
    route.children && route.children.length > 0
      ? compileChildren(route.children as unknown as readonly TRoute[])
      : null;

  const hasIndexDescendant = Boolean(
    route.index ||
      children?.indexChild !== null && children !== null ||
      children?.dynamicOrPathless.some((child) => child.isPathless && child.hasIndexDescendant),
  );

  return {
    route,
    segments,
    isPathless,
    isCatchAllWildcard,
    hasMidWildcard,
    hasIndexDescendant,
    score: scoreRoutePath(parts),
    order,
    children,
  };
}

function compareNodes(
  a: CompiledRouteNode<unknown, RouteObject<unknown>>,
  b: CompiledRouteNode<unknown, RouteObject<unknown>>,
): number {
  return b.score - a.score || a.order - b.order;
}

function compileChildren<TElement, TRoute extends RouteObject<TElement>>(
  routes: readonly TRoute[],
): CompiledChildIndex<TElement, TRoute> {
  const staticByFirst = new Map<string, CompiledRouteNode<TElement, TRoute>[]>();
  const dynamicOrPathless: CompiledRouteNode<TElement, TRoute>[] = [];
  const wildcards: CompiledRouteNode<TElement, TRoute>[] = [];
  let indexChild: CompiledRouteNode<TElement, TRoute> | null = null;

  for (let i = 0; i < routes.length; i++) {
    const node = compileNode(routes[i], i);
    if (routes[i].index && indexChild === null) {
      indexChild = node;
    }
    if (routes[i].index) {
      continue;
    }
    if (node.isCatchAllWildcard) {
      wildcards.push(node);
    } else if (node.segments.length > 0 && node.segments[0].kind === "static") {
      const key = node.segments[0].value;
      let list = staticByFirst.get(key);
      if (!list) {
        list = [];
        staticByFirst.set(key, list);
      }
      list.push(node);
    } else {
      dynamicOrPathless.push(node);
    }
  }

  for (const list of staticByFirst.values()) {
    if (list.length > 1) list.sort(compareNodes);
  }
  if (dynamicOrPathless.length > 1) {
    dynamicOrPathless.sort(compareNodes);
  }

  return { staticByFirst, dynamicOrPathless, wildcards, indexChild };
}

/**
 * Pre-compile a route table into an indexed tree for fast O(1) static segment
 * dispatch and pre-ranked dynamic/wildcard matching.
 *
 * Safe to reuse across both SSR requests and client navigations.
 */
export function compileRoutes<
  TElement = unknown,
  TRoute extends RouteObject<TElement> = RouteObject<TElement>,
>(routes: readonly TRoute[]): CompiledRouteTree<TElement, TRoute> {
  const roots: CompiledRouteNode<TElement, TRoute>[] = new Array(routes.length);
  for (let i = 0; i < routes.length; i++) {
    roots[i] = compileNode(routes[i], i);
  }
  return { __compiledRouteTree: true, roots };
}

/**
 * Match a route tree (raw `RouteObject[]` or pre-compiled `CompiledRouteTree`)
 * against a pathname, optionally stripping a deployment `basename`.
 *
 * Returns the matched route chain (outermost first) with accumulated params,
 * or `null` if no route matched (or if `pathname` is outside `basename`).
 */
export function matchRoutes<
  TElement = unknown,
  TRoute extends RouteObject<TElement> = RouteObject<TElement>,
>(
  routes: readonly TRoute[] | CompiledRouteTree<TElement, TRoute>,
  pathname: string,
  basename?: string,
): RouteMatch<TElement, TRoute>[] | null {
  let effectivePath = pathname;
  if (basename) {
    const stripped = stripBasename(pathname, basename);
    if (stripped === null) return null;
    effectivePath = stripped;
  }

  let tree: CompiledRouteTree<TElement, TRoute>;
  if (isCompiledTree(routes)) {
    tree = routes;
  } else {
    const cached = compiledCache.get(routes as readonly RouteObject[]);
    if (cached) {
      tree = cached as CompiledRouteTree<TElement, TRoute>;
    } else {
      tree = compileRoutes(routes);
      compiledCache.set(routes as readonly RouteObject[], tree as CompiledRouteTree);
    }
  }

  const segments = splitSegments(effectivePath);
  const roots = tree.roots;
  for (let i = 0; i < roots.length; i++) {
    const result = matchNode(roots[i], segments, 0, EMPTY_PARAMS, "");
    if (result !== null) return result;
  }
  return null;
}

const EMPTY_PARAMS: Record<string, string> = Object.freeze({});

function matchNode<TElement, TRoute extends RouteObject<TElement>>(
  node: CompiledRouteNode<TElement, TRoute>,
  segments: string[],
  offset: number,
  parentParams: Record<string, string>,
  parentBase: string,
): RouteMatch<TElement, TRoute>[] | null {
  const segLen = segments.length;
  const remainingCount = segLen - offset;
  let consumedCount = 0;
  let params = parentParams;

  if (node.isCatchAllWildcard) {
    params = cloneParams(parentParams);
    params["*"] = decodePathParam(joinSlice(segments, offset, segLen));
    consumedCount = remainingCount;
  } else if (!node.isPathless) {
    const pattern = node.segments;
    const patternLen = pattern.length;
    if (!node.hasMidWildcard && remainingCount < patternLen) {
      return null;
    }

    let cloned = false;
    let matchedAll = false;
    for (let i = 0; i < patternLen; i++) {
      const part = pattern[i];
      if (part.kind === "wildcard") {
        if (!cloned) {
          params = cloneParams(parentParams);
          cloned = true;
        }
        params["*"] = decodePathParam(joinSlice(segments, offset + i, segLen));
        consumedCount = remainingCount;
        matchedAll = true;
        break;
      }
      if (offset + i >= segLen) return null;
      const seg = segments[offset + i];
      if (part.kind === "static") {
        if (part.value !== seg) return null;
      } else {
        if (!cloned) {
          params = cloneParams(parentParams);
          cloned = true;
        }
        setParam(params, part.name, decodePathParam(seg));
      }
    }
    if (!matchedAll) {
      consumedCount = patternLen;
    }
  }

  const nextOffset = offset + consumedCount;
  const pathnameBase =
    consumedCount === 0
      ? parentBase || "/"
      : parentBase && parentBase !== "/"
        ? `${parentBase}/${joinSlice(segments, offset, nextOffset)}`
        : `/${joinSlice(segments, offset, nextOffset)}`;

  const currentMatch: RouteMatch<TElement, TRoute> = {
    route: node.route,
    params,
    pathnameBase,
  };

  const childIndex = node.children;
  const remainingAfter = segLen - nextOffset;

  if (remainingAfter > 0 && childIndex !== null) {
    const nextSeg = segments[nextOffset];
    const staticCandidates = childIndex.staticByFirst.get(nextSeg);
    const dynamicCandidates = childIndex.dynamicOrPathless;

    // Fast path: no dynamic/pathless siblings — check O(1) static bucket only
    if (dynamicCandidates.length === 0) {
      if (staticCandidates !== undefined) {
        for (let i = 0; i < staticCandidates.length; i++) {
          const childResult = matchNode(
            staticCandidates[i],
            segments,
            nextOffset,
            params,
            pathnameBase,
          );
          if (childResult !== null) {
            childResult.unshift(currentMatch);
            return childResult;
          }
        }
      }
    } else if (staticCandidates === undefined) {
      for (let i = 0; i < dynamicCandidates.length; i++) {
        const childResult = matchNode(
          dynamicCandidates[i],
          segments,
          nextOffset,
          params,
          pathnameBase,
        );
        if (childResult !== null) {
          childResult.unshift(currentMatch);
          return childResult;
        }
      }
    } else {
      // Merge-walk staticCandidates and dynamicCandidates in exact pre-computed score order
      let si = 0;
      let di = 0;
      const sLen = staticCandidates.length;
      const dLen = dynamicCandidates.length;
      while (si < sLen || di < dLen) {
        const candidate =
          si < sLen &&
          (di >= dLen || compareNodes(staticCandidates[si], dynamicCandidates[di]) <= 0)
            ? staticCandidates[si++]
            : dynamicCandidates[di++];
        const childResult = matchNode(candidate, segments, nextOffset, params, pathnameBase);
        if (childResult !== null) {
          childResult.unshift(currentMatch);
          return childResult;
        }
      }
    }

    // Wildcard fallback children
    const wildcards = childIndex.wildcards;
    for (let i = 0; i < wildcards.length; i++) {
      const wc = wildcards[i];
      const wcParams = cloneParams(params);
      wcParams["*"] = decodePathParam(joinSlice(segments, nextOffset, segLen));
      const wcBase =
        pathnameBase && pathnameBase !== "/"
          ? `${pathnameBase}/${joinSlice(segments, nextOffset, segLen)}`
          : `/${joinSlice(segments, nextOffset, segLen)}`;
      return [
        currentMatch,
        { route: wc.route, params: wcParams, pathnameBase: wcBase },
      ];
    }

    return null;
  }

  if (remainingAfter === 0) {
    if (childIndex !== null) {
      if (childIndex.indexChild !== null) {
        return [
          currentMatch,
          { route: childIndex.indexChild.route, params, pathnameBase },
        ];
      }
      for (let i = 0; i < childIndex.dynamicOrPathless.length; i++) {
        const candidate = childIndex.dynamicOrPathless[i];
        if (!candidate.isPathless || !candidate.hasIndexDescendant) continue;
        const childResult = matchNode(candidate, segments, nextOffset, params, pathnameBase);
        if (childResult !== null) {
          childResult.unshift(currentMatch);
          return childResult;
        }
      }
    }
    return [currentMatch];
  }

  return null;
}

function splitSegments(path: string): string[] {
  const len = path.length;
  if (len === 0 || (len === 1 && path.charCodeAt(0) === 47 /* "/" */)) {
    return [];
  }
  const result: string[] = [];
  let start = 0;
  for (let i = 0; i <= len; i++) {
    if (i === len || path.charCodeAt(i) === 47 /* "/" */) {
      if (i > start) {
        result.push(path.slice(start, i));
      }
      start = i + 1;
    }
  }
  return result;
}

function joinSlice(segments: string[], start: number, end: number): string {
  if (start >= end) return "";
  if (end - start === 1) return segments[start];
  let out = segments[start];
  for (let i = start + 1; i < end; i++) {
    out += `/${segments[i]}`;
  }
  return out;
}

function cloneParams(params: Record<string, string>): Record<string, string> {
  return params === EMPTY_PARAMS ? {} : { ...params };
}

function setParam(params: Record<string, string>, key: string, value: string): void {
  Object.defineProperty(params, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function decodePathParam(value: string): string {
  if (value.indexOf("%") === -1) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
