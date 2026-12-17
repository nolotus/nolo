import React, { useCallback, useContext, useMemo, useRef } from "react";

import { matchRoutes, type CompiledRouteTree } from "../core/matcher";
import { createSearchParams, resolveTo, type SearchParamsInput } from "../core/path";
import type {
  Location,
  NavigateOptions,
  NavigationType,
  RouteMatch,
  RouteObject,
  To,
} from "../core/types";
import {
  DEFAULT_FALLBACK_LOCATION,
  OutletContext,
  RouteMatchContext,
  RouteParamsMatchContext,
  RouterContext,
  warnMissingRouterContextOnce,
  type RouterContextValue,
} from "./context";

export type ReactRouteObject = RouteObject<React.ReactNode>;
export type ReactRouteMatch = RouteMatch<React.ReactNode, ReactRouteObject>;

export type SetSearchParamsUpdater = (prev: URLSearchParams) => SearchParamsInput;
export type SetSearchParamsNext = SearchParamsInput | SetSearchParamsUpdater;

export function useLocation(): Location {
  const ctx = useContext(RouterContext);
  if (!ctx) {
    warnMissingRouterContextOnce();
    return DEFAULT_FALLBACK_LOCATION;
  }
  return ctx.location;
}

export function useNavigate(): (to: To | number, options?: NavigateOptions) => void {
  const ctx = useContext(RouterContext);
  const matches = useContext(RouteMatchContext);
  const routeBase = matches?.at(-1)?.pathnameBase ?? "/";

  if (!ctx) {
    warnMissingRouterContextOnce();
  }

  return useCallback(
    (to: To | number, options?: NavigateOptions) => {
      if (!ctx) return;
      if (typeof to === "number") {
        ctx.navigate(to, options);
        return;
      }
      const resolvedOptions =
        typeof to === "object" && options?.state === undefined
          ? { ...options, state: to.state }
          : options;
      ctx.navigate(resolveTo(to, routeBase), resolvedOptions);
    },
    [ctx, routeBase],
  );
}

export function useNavigationType(): NavigationType {
  const ctx = useContext(RouterContext);
  if (!ctx) {
    warnMissingRouterContextOnce();
    return "POP";
  }
  return ctx.navigationType;
}

export function useParams<
  K extends string = string,
>(): Readonly<Record<K, string | undefined>> {
  const paramsMatch = useContext(RouteParamsMatchContext);
  const routeMatch = useContext(RouteMatchContext);
  const matches = paramsMatch ?? routeMatch;
  if (!matches || matches.length === 0) {
    return {} as Record<K, string | undefined>;
  }
  const merged: Record<string, string | undefined> = {};
  for (let i = 0; i < matches.length; i++) {
    const entries = Object.entries(matches[i].params);
    for (let j = 0; j < entries.length; j++) {
      merged[entries[j][0]] = entries[j][1];
    }
  }
  return merged as Record<K, string | undefined>;
}

export function useSearchParams(): [
  URLSearchParams,
  (next: SetSearchParamsNext, options?: NavigateOptions) => void,
] {
  const location = useLocation();
  const navigate = useNavigate();
  const routerContext = useContext(RouterContext);

  const searchParams = useMemo(
    () => new URLSearchParams(location.search),
    [location.search],
  );

  // Keep setter identity stable across navigations and support same-batch
  // optimistic accumulation (multiple setSearchParams calls in one tick).
  const latestLocationRef = useRef(location);
  latestLocationRef.current = location;
  const latestNavigateRef = useRef(navigate);
  latestNavigateRef.current = navigate;
  const latestWritableRef = useRef(Boolean(routerContext?.isWritable));
  latestWritableRef.current = Boolean(routerContext?.isWritable);

  const setSearchParams = useCallback(
    (next: SetSearchParamsNext, options?: NavigateOptions) => {
      const base = latestLocationRef.current;
      const resolvedNext =
        typeof next === "function"
          ? next(new URLSearchParams(base.search))
          : next;

      let nextSearch: string;
      if (typeof resolvedNext === "string") {
        nextSearch =
          resolvedNext === "" || resolvedNext === "?"
            ? ""
            : resolvedNext.startsWith("?")
              ? resolvedNext
              : `?${resolvedNext}`;
      } else {
        const s = createSearchParams(resolvedNext).toString();
        nextSearch = s ? `?${s}` : "";
      }

      if (nextSearch !== base.search) {
        if (latestWritableRef.current) {
          latestLocationRef.current = {
            pathname: base.pathname,
            search: nextSearch,
            hash: base.hash,
            state: options?.state !== undefined ? options.state : base.state,
            key: base.key,
          };
        }
        latestNavigateRef.current(
          `${base.pathname}${nextSearch}${base.hash}`,
          options,
        );
      }
    },
    [],
  );

  return [searchParams, setSearchParams];
}

export function renderMatches(
  matches: readonly ReactRouteMatch[],
  index: number,
): React.ReactNode {
  if (index >= matches.length) return null;

  const match = matches[index];
  const outlet = renderMatches(matches, index + 1);

  return (
    <RouteMatchContext.Provider value={matches.slice(0, index + 1)}>
      <OutletContext.Provider value={outlet}>
        {match.route.element}
      </OutletContext.Provider>
    </RouteMatchContext.Provider>
  );
}

export function useRoutes(
  routes: readonly ReactRouteObject[] | CompiledRouteTree<React.ReactNode, ReactRouteObject>,
  locationArg?: Location,
): React.ReactNode {
  const ctx = useContext(RouterContext);
  if (!ctx) {
    throw new Error("useRoutes must be used inside a Router");
  }

  const location = locationArg ?? ctx.location;
  const matches = useMemo(
    () => matchRoutes(routes, location.pathname),
    [routes, location.pathname],
  );

  const overrideContextValue = useMemo<RouterContextValue | null>(() => {
    if (!locationArg) return null;
    return {
      location: {
        pathname: locationArg.pathname,
        search: locationArg.search ?? "",
        hash: locationArg.hash ?? "",
        state: locationArg.state ?? null,
        key: locationArg.key ?? "default",
      },
      navigate: ctx.navigate,
      navigationType: ctx.navigationType,
      basename: ctx.basename,
      createHref: ctx.createHref,
      isWritable: ctx.isWritable,
    };
  }, [
    locationArg,
    locationArg?.pathname,
    locationArg?.search,
    locationArg?.hash,
    locationArg?.state,
    locationArg?.key,
    ctx.navigate,
    ctx.navigationType,
    ctx.basename,
    ctx.createHref,
    ctx.isWritable,
  ]);

  if (!matches || matches.length === 0) return null;

  const content = (
    <RouteParamsMatchContext.Provider value={matches}>
      {renderMatches(matches, 0)}
    </RouteParamsMatchContext.Provider>
  );

  if (!overrideContextValue) {
    return content;
  }

  return (
    <RouterContext.Provider value={overrideContextValue}>
      {content}
    </RouterContext.Provider>
  );
}
