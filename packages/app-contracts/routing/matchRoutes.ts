/**
 * Backward-compatible re-export of Router Core matcher for existing `app/routing/matchRoutes` callers.
 */
import type React from "react";
import {
  compileRoutes,
  matchRoutes,
  type CompiledRouteTree,
  type RouteMatch as CoreRouteMatch,
  type RouteObject as CoreRouteObject,
} from "./core";

export type RouteObject = CoreRouteObject<React.ReactNode>;
export type RouteMatch = CoreRouteMatch<React.ReactNode, RouteObject>;
export type { CompiledRouteTree };
export { compileRoutes, matchRoutes };
