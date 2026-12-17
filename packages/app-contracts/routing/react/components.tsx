import React, {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  createBrowserHistory,
  createMemoryHistory,
  createServerHistory,
} from "../core/history";
import { matchRoutes, type CompiledRouteTree } from "../core/matcher";
import {
  getPathnameFromTo,
  isExternalHref,
  normalizePath,
  resolveTo,
  stripBasenameOrFallback,
} from "../core/path";
import type {
  Location,
  NavigateOptions,
  NavigationType,
  RouterHistory,
  ScrollBehaviorMode,
  To,
} from "../core/types";
import {
  OutletContext,
  RouteMatchContext,
  RouteParamsMatchContext,
  RouterContext,
  type RouterContextValue,
} from "./context";
import {
  renderMatches,
  useLocation,
  useNavigate,
  type ReactRouteObject,
} from "./hooks";

export type BeforeCommitInfo = {
  action: NavigationType;
  from: Location;
  to: Location;
  commit: () => void;
};

export type RouterProps = {
  history: RouterHistory;
  /** Optional route table to render automatically (or pass children with useRoutes/Outlet). */
  routes?: readonly ReactRouteObject[] | CompiledRouteTree<React.ReactNode, ReactRouteObject>;
  /** Whether history writes actually mutate state (true for browser/memory, false for server/static). */
  isWritable?: boolean;
  /** Scroll behavior on navigation: "auto" (scroll to hash or top on PUSH), "top", or "none" (default). */
  scrollBehavior?: ScrollBehaviorMode;
  /** Optional hook to wrap state commits (e.g. View Transitions in platform layer). */
  onBeforeCommit?: (info: BeforeCommitInfo) => void;
  children?: React.ReactNode;
};

function applyScrollBehavior(
  mode: ScrollBehaviorMode,
  action: NavigationType,
  from: Location,
  to: Location,
  preventScrollReset?: boolean,
): void {
  if (mode === "none" || preventScrollReset || typeof window === "undefined") {
    return;
  }
  if (action !== "PUSH") {
    // Let the browser restore scroll position on POP and keep position on REPLACE
    return;
  }
  if (to.hash && typeof document !== "undefined") {
    const rawId = to.hash.slice(1);
    let targetId = rawId;
    try {
      targetId = decodeURIComponent(rawId);
    } catch {
      // keep rawId
    }
    const el = targetId ? document.getElementById(targetId) : null;
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView();
      return;
    }
  }
  if (mode === "top" || from.pathname !== to.pathname) {
    try {
      window.scrollTo(0, 0);
    } catch {
      // Ignore jsdom / restricted environments without scrollTo
    }
  }
}

/**
 * Core React Router component backed by any `RouterHistory` implementation
 * (Browser, Memory, Server, or platform-specific adapter like Trusted Host).
 */
export function Router({
  history,
  routes,
  isWritable = true,
  scrollBehavior = "none",
  onBeforeCommit,
  children,
}: RouterProps): React.JSX.Element {
  const [trackedHistory, setTrackedHistory] = useState<RouterHistory>(history);
  const [location, setLocation] = useState<Location>(() => history.location);
  const [navigationType, setNavigationType] = useState<NavigationType>(() => history.action);

  if (trackedHistory !== history) {
    setTrackedHistory(history);
    setLocation(history.location);
    setNavigationType(history.action);
  }

  const locationRef = useRef(location);
  locationRef.current = location;
  const scrollBehaviorRef = useRef(scrollBehavior);
  scrollBehaviorRef.current = scrollBehavior;
  const onBeforeCommitRef = useRef(onBeforeCommit);
  onBeforeCommitRef.current = onBeforeCommit;

  useEffect(() => {
    const unlisten = history.listen((update) => {
      const from = locationRef.current;
      const nextLocation: Location = { ...update.location };
      const commit = () => {
        setLocation(nextLocation);
        setNavigationType(update.action);
      };

      const interceptor = onBeforeCommitRef.current;
      if (interceptor) {
        interceptor({
          action: update.action,
          from,
          to: nextLocation,
          commit,
        });
      } else {
        commit();
      }

      applyScrollBehavior(
        scrollBehaviorRef.current,
        update.action,
        from,
        nextLocation,
        update.preventScrollReset,
      );
    });

    // Sync if a child effect (e.g. <Navigate />) navigated before parent effect subscribed
    if (history.location !== locationRef.current) {
      setLocation({ ...history.location });
      setNavigationType(history.action);
    }

    return () => {
      unlisten();
    };
  }, [history]);

  const navigate = useCallback(
    (to: To | number, options?: NavigateOptions) => {
      if (typeof to === "number") {
        history.go(to);
      } else if (options?.replace) {
        history.replace(to, options.state, {
          preventScrollReset: options.preventScrollReset,
        });
      } else {
        history.push(to, options?.state, {
          preventScrollReset: options?.preventScrollReset,
        });
      }
    },
    [history],
  );

  const createHref = useCallback((to: To) => history.createHref(to), [history]);

  const ctxValue = useMemo<RouterContextValue>(
    () => ({
      location,
      navigate,
      navigationType,
      basename: history.basename,
      createHref,
      isWritable,
    }),
    [location, navigate, navigationType, history.basename, createHref, isWritable],
  );

  const matches = useMemo(
    () => (routes ? matchRoutes(routes, location.pathname) : null),
    [routes, location.pathname],
  );

  let content: React.ReactNode;
  if (routes) {
    const matchedList = matches ?? [];
    const outletTree = matchedList.length > 0 ? renderMatches(matchedList, 0) : null;
    content = (
      <RouteParamsMatchContext.Provider value={matchedList}>
        <OutletContext.Provider value={outletTree}>
          {children !== undefined ? children : outletTree}
        </OutletContext.Provider>
      </RouteParamsMatchContext.Provider>
    );
  } else {
    content = children;
  }

  return <RouterContext.Provider value={ctxValue}>{content}</RouterContext.Provider>;
}

export type BrowserRouterProps = {
  children?: React.ReactNode;
  routes?: readonly ReactRouteObject[] | CompiledRouteTree<React.ReactNode, ReactRouteObject>;
  basename?: string;
  /** Initial URL for SSR / hydration consistency. */
  initialUrl?: string | URL;
  initialState?: unknown;
  scrollBehavior?: ScrollBehaviorMode;
  /** Optional custom window event name for external history updates. */
  customNavEvent?: string;
  /** Reconcile client URL with window.location after hydration (useful for SSG fallback). */
  reconcileBrowserUrl?: boolean;
  /** Optional trailing slash on root when joining basename. */
  trailingSlashOnRoot?: boolean;
  onBeforeCommit?: (info: BeforeCommitInfo) => void;
};

/**
 * Browser History Router with SSR safety and hydration consistency.
 * When `initialUrl` is passed, the initial render matches server HTML before
 * attaching browser listeners in `useEffect`.
 */
export function BrowserRouter({
  children,
  routes,
  basename,
  initialUrl,
  initialState,
  scrollBehavior = "none",
  customNavEvent,
  reconcileBrowserUrl = false,
  trailingSlashOnRoot = false,
  onBeforeCommit,
}: BrowserRouterProps): React.JSX.Element {
  const isBrowser = typeof window !== "undefined";

  const history = useMemo(
    () =>
      createBrowserHistory({
        basename,
        initialUrl,
        initialState,
        customNavEvent,
        trailingSlashOnRoot,
      }),
    // Intentionally created once per mount (matches standard BrowserRouter lifecycle)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  useEffect(() => {
    if (reconcileBrowserUrl && isBrowser && initialUrl !== undefined) {
      const browserPath = stripBasenameOrFallback(window.location.pathname, history.basename);
      const browserSearch = window.location.search || "";
      const browserHash = window.location.hash || "";
      const cur = history.location;
      if (
        browserPath !== cur.pathname ||
        browserSearch !== cur.search ||
        browserHash !== cur.hash
      ) {
        history.replace(`${browserPath}${browserSearch}${browserHash}`, window.history.state);
      }
    }
    return () => {
      history.dispose();
    };
  }, [history, isBrowser, reconcileBrowserUrl, initialUrl]);

  return (
    <Router
      history={history}
      routes={routes}
      isWritable={isBrowser}
      scrollBehavior={scrollBehavior}
      onBeforeCommit={onBeforeCommit}
    >
      {children}
    </Router>
  );
}

export type MemoryRouterProps = {
  children?: React.ReactNode;
  routes?: readonly ReactRouteObject[] | CompiledRouteTree<React.ReactNode, ReactRouteObject>;
  initialEntries?: To[];
  initialIndex?: number;
  initialState?: unknown;
  basename?: string;
};

/**
 * Pure in-memory Router. Never touches `window.history`, making it safe for
 * tests, embedded widgets, and non-browser environments.
 */
export function MemoryRouter({
  children,
  routes,
  initialEntries,
  initialIndex,
  initialState,
  basename,
}: MemoryRouterProps): React.JSX.Element {
  const history = useMemo(
    () =>
      createMemoryHistory({
        initialEntries,
        initialIndex,
        initialState,
        basename,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  useEffect(() => () => history.dispose(), [history]);

  return (
    <Router history={history} routes={routes} isWritable={true} scrollBehavior="none">
      {children}
    </Router>
  );
}

export type StaticRouterProps = {
  location: string | URL;
  basename?: string;
  initialState?: unknown;
  routes?: readonly ReactRouteObject[] | CompiledRouteTree<React.ReactNode, ReactRouteObject>;
  trailingSlashOnRoot?: boolean;
  children?: React.ReactNode;
};

/**
 * Server-side Router for SSR and SSG. Zero browser globals, deterministic output.
 */
export function StaticRouter({
  location,
  basename,
  initialState,
  routes,
  trailingSlashOnRoot = false,
  children,
}: StaticRouterProps): React.JSX.Element {
  const history = useMemo(
    () =>
      createServerHistory(location, {
        basename,
        initialState,
        trailingSlashOnRoot,
      }),
    [location, basename, initialState, trailingSlashOnRoot],
  );

  return (
    <Router history={history} routes={routes} isWritable={false} scrollBehavior="none">
      {children}
    </Router>
  );
}

/** Renders the matched child route at the current nesting level without unmounting parent layouts. */
export function Outlet(): React.ReactNode {
  return useContext(OutletContext);
}

function isModifiedEvent(e: React.MouseEvent): boolean {
  return !!(e.metaKey || e.altKey || e.ctrlKey || e.shiftKey);
}

export type LinkProps = Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
  to: To;
  state?: unknown;
  replace?: boolean;
  preventScrollReset?: boolean;
};

/**
 * Standards-compliant SPA anchor link.
 * - Renders a real `<a href>` with `basename` for SSR, SEO, and "Open in new tab".
 * - Passes through external links, modifier clicks (Cmd/Ctrl/Shift/Alt),
 *   middle/right clicks, `download`, `defaultPrevented`, and `target="_blank"`.
 */
export function Link({
  to,
  state,
  replace,
  preventScrollReset,
  onClick,
  target,
  download,
  ...rest
}: LinkProps): React.JSX.Element {
  const ctx = useContext(RouterContext);
  const navigate = useNavigate();
  const matches = useContext(RouteMatchContext);
  const routeBase = matches?.at(-1)?.pathnameBase ?? "/";
  const resolved = resolveTo(to, routeBase);
  const external = isExternalHref(resolved);
  const href = external ? resolved : ctx ? ctx.createHref(resolved) : resolved;
  const navigationState = state ?? (typeof to === "object" ? to.state : undefined);

  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLAnchorElement>) => {
      onClick?.(e);

      if (
        e.defaultPrevented ||
        e.button !== 0 ||
        isModifiedEvent(e) ||
        (target && target !== "_self") ||
        download ||
        external
      ) {
        return;
      }

      e.preventDefault();
      navigate(resolved, {
        replace,
        state: navigationState,
        preventScrollReset,
      });
    },
    [navigate, resolved, replace, navigationState, preventScrollReset, onClick, target, download, external],
  );

  return <a href={href} {...rest} target={target} download={download} onClick={handleClick} />;
}

export type NavLinkRenderProps = { isActive: boolean };

export type NavLinkProps = Omit<
  LinkProps,
  "className" | "style" | "children"
> & {
  className?: string | ((args: NavLinkRenderProps) => string | undefined);
  style?: React.CSSProperties | ((args: NavLinkRenderProps) => React.CSSProperties | undefined);
  children?: React.ReactNode | ((args: NavLinkRenderProps) => React.ReactNode);
  end?: boolean;
  caseSensitive?: boolean;
};

export function NavLink({
  to,
  className,
  style,
  children,
  end = false,
  caseSensitive = false,
  ...rest
}: NavLinkProps): React.JSX.Element {
  const location = useLocation();
  const matches = useContext(RouteMatchContext);
  const routeBase = matches?.at(-1)?.pathnameBase ?? "/";
  const resolved = resolveTo(to, routeBase);
  const external = isExternalHref(resolved);

  const linkPathname = normalizePath(getPathnameFromTo(resolved));
  const currentPathname = caseSensitive
    ? normalizePath(location.pathname)
    : normalizePath(location.pathname).toLowerCase();
  const targetPathname = caseSensitive ? linkPathname : linkPathname.toLowerCase();

  const isActive =
    !external &&
    (end
      ? currentPathname === targetPathname
      : targetPathname === "/"
        ? currentPathname === "/"
        : currentPathname === targetPathname ||
          currentPathname.startsWith(`${targetPathname}/`));

  const resolvedClassName =
    typeof className === "function" ? className({ isActive }) : className;
  const resolvedStyle =
    typeof style === "function" ? style({ isActive }) : style;
  const resolvedChildren =
    typeof children === "function" ? children({ isActive }) : children;

  return (
    <Link
      {...rest}
      to={to}
      className={resolvedClassName}
      style={resolvedStyle}
      aria-current={isActive ? "page" : undefined}
    >
      {resolvedChildren}
    </Link>
  );
}

export function Navigate({
  to,
  replace,
  state,
}: {
  to: To;
  replace?: boolean;
  state?: unknown;
}): null {
  const navigate = useNavigate();
  const navigatedRef = useRef(false);

  useEffect(() => {
    if (!navigatedRef.current) {
      navigatedRef.current = true;
      navigate(to, { replace, state });
    }
  }, [navigate, to, replace, state]);

  return null;
}
