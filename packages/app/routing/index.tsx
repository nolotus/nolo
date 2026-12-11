/**
 * Backward-compatible bun-nolo main-site routing entry (`app/routing`).
 *
 * Delegates all core routing and React primitives to the unified standalone
 * Router Core (`./core`) and React Adapter (`./react`), attaching only the
 * main-site View Transition / Stack Nav adapter (`./platform/mainSiteTransitions`).
 */
import React from "react";

import {
  BrowserRouter as BaseBrowserRouter,
  Link,
  MemoryRouter,
  Navigate,
  NavLink,
  Outlet,
  Router,
  StaticRouter,
  useLocation,
  useNavigate,
  useNavigationType,
  useParams,
  useRoutes,
  useSearchParams,
  type BrowserRouterProps,
  type LinkProps,
  type MemoryRouterProps,
  type NavLinkProps,
  type NavLinkRenderProps,
  type ReactRouteMatch,
  type ReactRouteObject,
  type RouterProps,
  type StaticRouterProps,
} from "app-contracts/routing/react";
import { handleMainSiteBeforeCommit } from "./platform/mainSiteTransitions";

export {
  compileRoutes,
  createBrowserHistory,
  createMemoryHistory,
  createServerHistory,
  matchRoutes,
  type CompiledRouteTree,
  type HistoryListener,
  type HistoryUpdate,
  type Location,
  type NavigateOptions,
  type NavigationType,
  type PartialPath,
  type RouterHistory,
  type ScrollBehaviorMode,
  type To,
} from "app-contracts/routing/core";

export type RouteObject = ReactRouteObject;
export type RouteMatch = ReactRouteMatch;

export function RouterProvider({
  children,
  initialUrl,
  initialState,
  basename,
  routes,
  scrollBehavior,
}: {
  children?: React.ReactNode;
  initialUrl?: string | URL;
  initialState?: unknown;
  basename?: string;
  routes?: BrowserRouterProps["routes"];
  scrollBehavior?: BrowserRouterProps["scrollBehavior"];
}): React.JSX.Element {
  return (
    <BaseBrowserRouter
      initialUrl={initialUrl}
      initialState={initialState}
      basename={basename}
      routes={routes}
      scrollBehavior={scrollBehavior}
      customNavEvent="nolo:navigation"
      onBeforeCommit={handleMainSiteBeforeCommit}
    >
      {children}
    </BaseBrowserRouter>
  );
}

export const BrowserRouter = RouterProvider;

export {
  Link,
  MemoryRouter,
  Navigate,
  NavLink,
  Outlet,
  Router,
  StaticRouter,
  useLocation,
  useNavigate,
  useNavigationType,
  useParams,
  useRoutes,
  useSearchParams,
  type BrowserRouterProps,
  type LinkProps,
  type MemoryRouterProps,
  type NavLinkProps,
  type NavLinkRenderProps,
  type RouterProps,
  type StaticRouterProps,
};
