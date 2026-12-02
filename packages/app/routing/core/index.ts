/**
 * Nolo Router Core — Standalone Entry
 *
 * Pure TypeScript, zero third-party runtime dependencies.
 * Safe for Browser, SSR/SSG, Node, Bun, Cloudflare Workers, and Edge runtimes.
 */

export type {
  HistoryListener,
  HistoryUpdate,
  Location,
  NavigateOptions,
  NavigationType,
  PartialPath,
  RouteMatch,
  RouteObject,
  RouterHistory,
  ScrollBehaviorMode,
  To,
} from "./types";

export {
  createSearchParams,
  getPathnameFromTo,
  isExternalHref,
  joinBasename,
  normalizeBasename,
  normalizePath,
  parsePath,
  resolvePathParts,
  resolveTo,
  stripBasename,
  stripBasenameOrFallback,
  toHref,
  type SearchParamsInput,
} from "./path";

export {
  compileRoutes,
  matchRoutes,
  type CompiledRouteTree,
} from "./matcher";

export {
  createBrowserHistory,
  createLocationKey,
  createMemoryHistory,
  createServerHistory,
  type BrowserHistoryOptions,
  type MemoryHistoryOptions,
  type ServerHistoryOptions,
} from "./history";
