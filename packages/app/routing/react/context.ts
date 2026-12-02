import { createContext } from "react";
import type React from "react";

import type { Location, NavigateOptions, NavigationType, To } from "../core/types";

export type RouterContextValue = {
  location: Location;
  navigate: (to: To | number, options?: NavigateOptions) => void;
  navigationType: NavigationType;
  basename: string;
  createHref: (to: To) => string;
  /** True when navigate() actually commits to history (Browser/Memory/custom), false on SSR/StaticRouter. */
  isWritable: boolean;
};

export const RouterContext = createContext<RouterContextValue | null>(null);

export const RouteMatchContext = createContext<
  Array<{ params: Record<string, string>; pathnameBase: string }> | null
>(null);

export const RouteParamsMatchContext = createContext<
  Array<{ params: Record<string, string> }> | null
>(null);

export const OutletContext = createContext<React.ReactNode>(null);

export const DEFAULT_FALLBACK_LOCATION: Location = Object.freeze({
  pathname: "/",
  search: "",
  hash: "",
  state: null,
  key: "default",
});

let missingRouterContextWarned = false;

export function warnMissingRouterContextOnce(): void {
  if (missingRouterContextWarned) return;
  missingRouterContextWarned = true;
  console.warn("[routing] RouterContext missing during SSR — navigation no-op");
}
