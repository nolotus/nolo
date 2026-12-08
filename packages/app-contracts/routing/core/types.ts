/**
 * Nolo Router Core — Types
 *
 * Pure TypeScript, zero third-party runtime dependencies, zero React or
 * platform dependencies. Shared by client (browser/memory) and server (SSR/SSG).
 */

export type NavigationType = "POP" | "PUSH" | "REPLACE";

export type Location<TState = unknown> = {
  pathname: string;
  search: string;
  hash: string;
  state: TState;
  key: string;
};

export type PartialPath = {
  pathname?: string;
  search?: string;
  hash?: string;
};

export type To = string | (PartialPath & { state?: unknown });

export type NavigateOptions = {
  replace?: boolean;
  state?: unknown;
  /** Skip scroll-to-top / hash scroll for this navigation. */
  preventScrollReset?: boolean;
};

export type ScrollBehaviorMode = "auto" | "top" | "none";

export type RouteObject<TElement = unknown> = {
  path?: string;
  index?: boolean;
  element?: TElement;
  children?: RouteObject<TElement>[];
  /** Optional route identifier (e.g. "not-found" for 404 detection). */
  id?: string;
  /** Optional arbitrary route metadata (e.g. SEO title/description). */
  meta?: unknown;
};

export type RouteMatch<
  TElement = unknown,
  TRoute extends RouteObject<TElement> = RouteObject<TElement>,
> = {
  route: TRoute;
  params: Record<string, string>;
  pathnameBase: string;
};

export type HistoryUpdate = {
  action: NavigationType;
  location: Location;
  preventScrollReset?: boolean;
};

export type HistoryListener = (update: HistoryUpdate) => void;

export interface RouterHistory {
  readonly action: NavigationType;
  readonly location: Location;
  readonly basename: string;
  push(to: To, state?: unknown, options?: { preventScrollReset?: boolean }): void;
  replace(to: To, state?: unknown, options?: { preventScrollReset?: boolean }): void;
  go(delta: number): void;
  back(): void;
  forward(): void;
  listen(listener: HistoryListener): () => void;
  createHref(to: To): string;
  dispose(): void;
}
