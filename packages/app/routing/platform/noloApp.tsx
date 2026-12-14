import React, { useEffect, useMemo, useRef } from "react";

import {
  createBrowserHistory,
  createServerHistory,
  matchRoutes,
  normalizePath,
  resolvePathParts,
  type Location,
  type NavigateOptions,
  type RouteMatch,
  type RouteObject,
  type RouterHistory,
  type ScrollBehaviorMode,
} from "app-contracts/routing/core";
import { Outlet, Router, useLocation } from "app-contracts/routing/react";
import {
  NOLO_APP_SANDBOX_SEGMENT,
  createTrustedHostHistory,
  detectAppBasePath,
  isTrustedHostEmbedded,
  joinAppBasePath,
  stripAppBasePath,
} from "./trustedHostHistory";

export * from "app-contracts/routing/react";
export {
  NOLO_APP_SANDBOX_SEGMENT,
  NOLO_ROUTER_NAVIGATE_MSG,
  NOLO_ROUTER_POPSTATE_MSG,
  NOLO_ROUTER_PROTOCOL_VERSION,
  createTrustedHostHistory,
  detectAppBasePath,
  isTrustedHostEmbedded,
  joinAppBasePath,
  stripAppBasePath,
} from "./trustedHostHistory";

export type NoloAppRouteMeta = {
  title?: string;
  description?: string;
};

export type NoloAppRoute = Omit<RouteObject<React.ReactNode>, "children" | "meta"> & {
  meta?: NoloAppRouteMeta | ((params: Record<string, string>) => NoloAppRouteMeta);
  children?: NoloAppRoute[];
};

export type NoloAppRouteManifestEntry = {
  path: string;
  title?: string;
  description?: string;
};

export type NoloAppManifest = {
  framework?: string;
  renderMode?: string;
  appId?: string;
  routes?: NoloAppRouteManifestEntry[];
  initialPath?: string;
  initialSearch?: string;
  /** Public read-only data prefetched by request-level SSR (keyed by `nolo.app.json` resource alias). */
  initialData?: NoloAppInitialData;
};

export type NoloAppInitialData = Record<string, { items: unknown[]; nextCursor?: string }>;

export type NoloAppLocation = Location;
export type NoloAppNavigateOptions = NavigateOptions;

export type NoloAppRenderResult = {
  element: React.ReactElement;
  status: number;
  meta: NoloAppRouteMeta;
};

/** Alias of Router Core's `normalizePath` kept for Nolo App API compatibility. */
export const normalizeAppPath = normalizePath;

/** Parse a relative or absolute app target against a base pathname. */
export function parseAppTarget(
  target: string,
  currentPathname = "/",
): { pathname: string; search: string; hash: string } {
  return resolvePathParts(target, currentPathname);
}

/** Read `__NOLO_APP_MANIFEST__` from the document (returns empty object on SSR or if absent). */
export function readNoloAppManifest(): NoloAppManifest {
  if (typeof document === "undefined") return {};
  try {
    const el = document.getElementById("__NOLO_APP_MANIFEST__");
    if (!el?.textContent) return {};
    const parsed = JSON.parse(el.textContent);
    return parsed && typeof parsed === "object" ? (parsed as NoloAppManifest) : {};
  } catch {
    return {};
  }
}

/** Read SSR-prefetched rows for a resource alias (undefined when the alias was not prefetched). */
export function readNoloAppInitialData<T = unknown>(
  alias: string,
  manifest: NoloAppManifest = readNoloAppManifest(),
): { items: T[]; nextCursor?: string } | undefined {
  const data = manifest.initialData;
  if (!data || typeof data !== "object" || !Object.prototype.hasOwnProperty.call(data, alias)) return undefined;
  const entry = data[alias];
  if (!entry || !Array.isArray(entry.items)) return undefined;
  return entry as { items: T[]; nextCursor?: string };
}

/** Returns true when no route matched or the leaf matched route is a catch-all 404 route. */
export function isNotFoundMatch(matches: RouteMatch[] | null): boolean {
  if (!matches || matches.length === 0) return true;
  const leaf = matches[matches.length - 1]?.route;
  if (!leaf) return true;
  return leaf.id === "not-found" || leaf.path === "*";
}

/** Resolve route SEO metadata from matched routes (innermost wins) or fallback route manifest. */
export function resolveRouteMeta(
  matches: RouteMatch[] | null,
  pathname: string,
  routeManifest?: readonly NoloAppRouteManifestEntry[],
): NoloAppRouteMeta {
  let title: string | undefined;
  let description: string | undefined;

  if (matches && matches.length > 0) {
    for (let i = 0; i < matches.length; i++) {
      const match = matches[i];
      const route = match.route as NoloAppRoute;
      if (!route.meta) continue;
      const resolved = typeof route.meta === "function" ? route.meta(match.params) : route.meta;
      if (typeof resolved?.title === "string") title = resolved.title;
      if (typeof resolved?.description === "string") description = resolved.description;
    }
  }

  if (
    (title === undefined || description === undefined) &&
    Array.isArray(routeManifest) &&
    routeManifest.length > 0
  ) {
    const manifestRoutes: RouteObject[] = routeManifest.map((r) => ({ path: r.path }));
    const matched = matchRoutes(manifestRoutes, normalizeAppPath(pathname));
    const matchedPath = matched?.[matched.length - 1]?.route.path;
    const entry = matchedPath ? routeManifest.find((r) => r.path === matchedPath) : undefined;
    if (entry) {
      if (title === undefined && typeof entry.title === "string") title = entry.title;
      if (description === undefined && typeof entry.description === "string") {
        description = entry.description;
      }
    }
  }

  return {
    ...(title !== undefined ? { title } : {}),
    ...(description !== undefined ? { description } : {}),
  };
}

function syncDocumentSeoMeta(meta: NoloAppRouteMeta, publicPathname: string): void {
  if (typeof document === "undefined") return;
  if (typeof meta.title === "string" && meta.title.length > 0) {
    document.title = meta.title;
    const ogTitle = document.querySelector<HTMLMetaElement>(
      'meta[data-nolo-route-meta="og:title"], meta[property="og:title"]',
    );
    if (ogTitle) ogTitle.setAttribute("content", meta.title);
  }
  if (typeof meta.description === "string") {
    const descEl = document.querySelector<HTMLMetaElement>(
      'meta[data-nolo-route-meta="description"], meta[name="description"]',
    );
    if (descEl) descEl.setAttribute("content", meta.description);
    const ogDesc = document.querySelector<HTMLMetaElement>(
      'meta[data-nolo-route-meta="og:description"], meta[property="og:description"]',
    );
    if (ogDesc) ogDesc.setAttribute("content", meta.description);
  }
  if (typeof window !== "undefined" && window.origin && window.origin !== "null") {
    const cleanPublic =
      publicPathname.length > 1 && publicPathname.endsWith("/")
        ? publicPathname.replace(/\/+$/, "")
        : publicPathname || "/";
    const absoluteUrl = `${window.origin}${cleanPublic}`;
    const canonical = document.querySelector<HTMLLinkElement>(
      'link[data-nolo-route-meta="canonical"], link[rel="canonical"]',
    );
    if (canonical) canonical.setAttribute("href", absoluteUrl);
    const ogUrl = document.querySelector<HTMLMetaElement>(
      'meta[data-nolo-route-meta="og:url"], meta[property="og:url"]',
    );
    if (ogUrl) ogUrl.setAttribute("content", absoluteUrl);
  }
}

function NoloSeoMetaSync({
  routes,
  routeManifest,
  basePath,
  embeddedInHost,
}: {
  routes: NoloAppRoute[];
  routeManifest?: readonly NoloAppRouteManifestEntry[];
  basePath: string;
  embeddedInHost: boolean;
}): null {
  const location = useLocation();

  useEffect(() => {
    if (typeof window === "undefined") return;
    const matches = matchRoutes(routes, location.pathname);
    const meta = resolveRouteMeta(matches, location.pathname, routeManifest);
    const publicBase = embeddedInHost
      ? basePath.replace(`/${NOLO_APP_SANDBOX_SEGMENT}`, "")
      : basePath;
    syncDocumentSeoMeta(meta, joinAppBasePath(publicBase, location.pathname));
  }, [routes, location.pathname, routeManifest, basePath, embeddedInHost]);

  return null;
}

export type NoloRouterProps = {
  routes: NoloAppRoute[];
  /** Path rendered on the server (pass from `render({ path })` on SSR, or `__NOLO_APP_MANIFEST__.initialPath` on client). */
  initialPath?: string;
  /** Optional initial query string (e.g. `"?tab=1"`). */
  initialSearch?: string;
  /** Optional explicit base path (auto-detected from `window.location.pathname` in browser when omitted). */
  basePath?: string;
  /** Optional appId used to disambiguate `/apps/:appId` prefix detection. */
  appId?: string;
  /** Optional route manifest from `__NOLO_APP_MANIFEST__.routes` for fallback metadata. */
  routeManifest?: readonly NoloAppRouteManifestEntry[];
  /** Scroll behavior on SPA navigation (default: "auto"). */
  scrollBehavior?: ScrollBehaviorMode;
  /** Optional children rendered instead of auto-rendering matched routes (use `<Outlet />` inside if provided). */
  children?: React.ReactNode;
};

/**
 * Nolo Platform Router Adapter.
 *
 * Thin wrapper over the unified `@nolo/router` React Adapter (`<Router>`) that adds:
 * - Platform prefix detection (`/apps/:appId` and `/apps/:appId/__nolo_sandbox__`)
 * - Trusted Host sandbox iframe `postMessage` history adapter
 * - Post-hydration SSG fallback reconciliation
 * - Automatic SEO `<title>` / `<meta>` / `<link rel="canonical">` sync
 */
export function NoloRouter({
  routes,
  initialPath,
  initialSearch,
  basePath: explicitBasePath,
  appId,
  routeManifest,
  scrollBehavior = "auto",
  children,
}: NoloRouterProps): React.JSX.Element {
  const isBrowser = typeof window !== "undefined";

  const basePath = useMemo(() => {
    if (explicitBasePath !== undefined) return explicitBasePath.replace(/\/+$/, "");
    if (!isBrowser) return "";
    return detectAppBasePath(window.location.pathname, appId);
  }, [explicitBasePath, isBrowser, appId]);

  const embeddedInHost = useMemo(() => isTrustedHostEmbedded(basePath), [basePath]);

  const routesRef = useRef(routes);
  routesRef.current = routes;
  const manifestRef = useRef(routeManifest);
  manifestRef.current = routeManifest;

  const initialFullUrl = useMemo(() => {
    if (initialPath === undefined) return undefined;
    const parsed = parseAppTarget(initialPath);
    const search = initialSearch !== undefined ? initialSearch : parsed.search;
    return `${parsed.pathname}${search}${parsed.hash}`;
  }, [initialPath, initialSearch]);

  const history = useMemo<RouterHistory>(() => {
    if (!isBrowser) {
      return createServerHistory(initialFullUrl ?? "/", {
        basename: basePath,
        trailingSlashOnRoot: true,
      });
    }
    if (embeddedInHost) {
      return createTrustedHostHistory({
        basePath,
        initialUrl: initialPath,
        initialSearch,
        resolveTitle: (pathname) => {
          const matched = matchRoutes(routesRef.current, pathname);
          return resolveRouteMeta(matched, pathname, manifestRef.current).title;
        },
      });
    }
    return createBrowserHistory({
      basename: basePath,
      initialUrl: initialFullUrl,
      trailingSlashOnRoot: true,
    });
    // Intentionally tied to environment/basePath changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isBrowser, embeddedInHost, basePath]);

  // Post-hydration reconciliation for SSG fallback snapshots
  const reconciledRef = useRef(false);
  useEffect(() => {
    if (!isBrowser) return;
    if (!reconciledRef.current) {
      reconciledRef.current = true;
      const browserPath = stripAppBasePath(window.location.pathname, basePath);
      const browserSearch = window.location.search || "";
      const browserHash = window.location.hash || "";
      const cur = history.location;
      if (
        browserPath !== cur.pathname ||
        browserSearch !== cur.search ||
        browserHash !== cur.hash
      ) {
        history.replace(`${browserPath}${browserSearch}${browserHash}`);
      }
    }
    return () => {
      history.dispose();
    };
  }, [isBrowser, basePath, history]);

  return (
    <Router
      history={history}
      routes={routes}
      isWritable={isBrowser}
      scrollBehavior={scrollBehavior}
    >
      <NoloSeoMetaSync
        routes={routes}
        routeManifest={routeManifest}
        basePath={basePath}
        embeddedInHost={embeddedInHost}
      />
      {children !== undefined ? children : <Outlet />}
    </Router>
  );
}

/**
 * Server-side render helper for `src/entry.server.tsx`.
 * Evaluates the shared route table against `{ path, search }`, producing the React element,
 * HTTP status (200 or 404), and route-specific SEO metadata.
 */
export function renderNoloApp(options: {
  routes: NoloAppRoute[];
  path?: string;
  search?: string;
  basePath?: string;
  appId?: string;
  routeManifest?: readonly NoloAppRouteManifestEntry[];
}): NoloAppRenderResult {
  const normalizedPath = normalizeAppPath(options.path);
  const normalizedSearch =
    typeof options.search === "string" && options.search.startsWith("?") ? options.search : "";
  const matches = matchRoutes(options.routes, normalizedPath);
  const status = isNotFoundMatch(matches) ? 404 : 200;
  const meta = resolveRouteMeta(matches, normalizedPath, options.routeManifest);

  const element = (
    <NoloRouter
      routes={options.routes}
      initialPath={normalizedPath}
      initialSearch={normalizedSearch}
      basePath={options.basePath ?? ""}
      appId={options.appId}
      routeManifest={options.routeManifest}
    />
  );

  return { element, status, meta };
}
