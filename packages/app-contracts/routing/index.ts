/**
 * Framework-agnostic routing core and React routing primitives.
 * Main-site View Transition integration (`RouterProvider`) stays in `app/routing`.
 */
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
} from "./core";

export {
  BrowserRouter,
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
  type BeforeCommitInfo,
  type BrowserRouterProps,
  type LinkProps,
  type MemoryRouterProps,
  type NavLinkProps,
  type NavLinkRenderProps,
  type ReactRouteMatch,
  type ReactRouteObject,
  type RouterProps,
  type StaticRouterProps,
} from "./react";

import type { ReactRouteMatch, ReactRouteObject } from "./react";
export type RouteObject = ReactRouteObject;
export type RouteMatch = ReactRouteMatch;
