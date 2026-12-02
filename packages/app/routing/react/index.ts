/**
 * Nolo Router React Adapter — Standalone Entry
 *
 * Depends ONLY on `react` and `../core`.
 * Zero `react-dom`, zero Nolo SDK, zero platform business modules.
 * Ready for bun-nolo main site, Nolo Apps, and external standalone React apps (CSR/SSG/SSR).
 */

export * from "../core";

export {
  BrowserRouter,
  Link,
  MemoryRouter,
  Navigate,
  NavLink,
  Outlet,
  Router,
  StaticRouter,
  type BeforeCommitInfo,
  type BrowserRouterProps,
  type LinkProps,
  type MemoryRouterProps,
  type NavLinkProps,
  type NavLinkRenderProps,
  type RouterProps,
  type StaticRouterProps,
} from "./components";

export {
  renderMatches,
  useLocation,
  useNavigate,
  useNavigationType,
  useParams,
  useRoutes,
  useSearchParams,
  type ReactRouteMatch,
  type ReactRouteObject,
  type SetSearchParamsNext,
  type SetSearchParamsUpdater,
} from "./hooks";
