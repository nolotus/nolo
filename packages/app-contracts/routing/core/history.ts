import {
  isExternalHref,
  joinBasename,
  normalizeBasename,
  normalizePath,
  parsePath,
  resolvePathParts,
  stripBasenameOrFallback,
  toHref,
} from "./path";
import type {
  HistoryListener,
  Location,
  NavigationType,
  RouterHistory,
  To,
} from "./types";

type InternalBrowserState = {
  __noloRouter: true;
  usr: unknown;
  key: string;
  idx: number;
};

let locationKeyCounter = 0;

export function createLocationKey(): string {
  locationKeyCounter += 1;
  return `nolo-${locationKeyCounter}`;
}

function createInternalBrowserState(userState: unknown, idx: number): InternalBrowserState {
  return {
    __noloRouter: true,
    usr: userState,
    key: createLocationKey(),
    idx,
  };
}

function readInternalBrowserState(state: unknown): {
  userState: unknown;
  key: string;
  idx: number;
  isRouterState: boolean;
} {
  if (
    state &&
    typeof state === "object" &&
    (state as { __noloRouter?: unknown }).__noloRouter === true
  ) {
    const routerState = state as Partial<InternalBrowserState>;
    return {
      userState: routerState.usr ?? null,
      key: typeof routerState.key === "string" ? routerState.key : createLocationKey(),
      idx: typeof routerState.idx === "number" ? routerState.idx : 0,
      isRouterState: true,
    };
  }

  return {
    userState: state ?? null,
    key: createLocationKey(),
    idx: 0,
    isRouterState: false,
  };
}

function canWriteBrowserHistory(win: Window | undefined): boolean {
  if (!win || typeof win.history === "undefined") return false;
  try {
    return win.origin !== "null";
  } catch {
    return false;
  }
}

export type BrowserHistoryOptions = {
  basename?: string;
  /** Initial location override (used for SSR / hydration consistency). */
  initialUrl?: string | URL;
  initialState?: unknown;
  /** Optional custom window event name to listen for external pushState triggers (e.g. "nolo:navigation"). */
  customNavEvent?: string;
  /** Optional trailing slash when joining basename with root "/". */
  trailingSlashOnRoot?: boolean;
  window?: Window;
};

/**
 * Browser History backed by the standard HTML5 History API (`pushState`, `replaceState`, `popstate`).
 *
 * - Safe to instantiate during SSR (no-ops browser writes when `window` is undefined).
 * - Preserves `basename` stripping/prefixing automatically.
 * - Gracefully degrades to in-memory state on opaque origins (`origin === "null"`).
 * - Cleans up all listeners on `dispose()`.
 */
export function createBrowserHistory(options: BrowserHistoryOptions = {}): RouterHistory {
  const win = options.window ?? (typeof window !== "undefined" ? window : undefined);
  const basename = normalizeBasename(options.basename);
  const trailingSlashOnRoot = options.trailingSlashOnRoot === true;
  const listeners = new Set<HistoryListener>();

  const readWindowLocation = (rawState?: unknown): Location => {
    if (!win) {
      return { pathname: "/", search: "", hash: "", state: null, key: "default" };
    }
    const browserState = readInternalBrowserState(
      rawState !== undefined ? rawState : win.history?.state,
    );
    return {
      pathname: stripBasenameOrFallback(win.location.pathname, basename),
      search: win.location.search || "",
      hash: win.location.hash || "",
      state: browserState.userState,
      key: browserState.key,
    };
  };

  let currentAction: NavigationType = "POP";
  let currentLocation: Location = (() => {
    if (options.initialUrl !== undefined) {
      const parsed = parsePath(options.initialUrl);
      return {
        pathname: stripBasenameOrFallback(parsed.pathname || "/", basename),
        search: parsed.search,
        hash: parsed.hash,
        state: options.initialState ?? null,
        key: "default",
      };
    }
    if (win) {
      return readWindowLocation(win.history?.state);
    }
    return { pathname: "/", search: "", hash: "", state: options.initialState ?? null, key: "default" };
  })();

  let currentIdx = win ? readInternalBrowserState(win.history?.state).idx : 0;
  let attached = false;
  let disposed = false;

  const ensureBrowserState = (kind: "push" | "replace"): void => {
    if (!win || !canWriteBrowserHistory(win)) return;
    const state = readInternalBrowserState(win.history.state);
    if (state.isRouterState) {
      currentIdx = state.idx;
      return;
    }
    const idx = kind === "push" ? currentIdx + 1 : currentIdx;
    currentIdx = idx;
    const nextState = createInternalBrowserState(state.userState, idx);
    try {
      win.history.replaceState(
        nextState,
        "",
        `${win.location.pathname}${win.location.search}${win.location.hash}`,
      );
    } catch {
      // Ignore SecurityError in opaque/restricted contexts
    }
  };

  const notify = (preventScrollReset?: boolean): void => {
    const update = {
      action: currentAction,
      location: currentLocation,
      ...(preventScrollReset !== undefined ? { preventScrollReset } : {}),
    };
    for (const listener of [...listeners]) {
      listener(update);
    }
  };

  const handlePopState = (event: PopStateEvent): void => {
    if (!win || disposed) return;
    const browserState = readInternalBrowserState(event.state ?? win.history.state);
    currentIdx = browserState.idx;
    currentLocation = {
      pathname: stripBasenameOrFallback(win.location.pathname, basename),
      search: win.location.search || "",
      hash: win.location.hash || "",
      state: browserState.userState,
      key: browserState.key,
    };
    currentAction = "POP";
    notify();
  };

  const handleCustomNav = (): void => {
    if (!win || disposed) return;
    ensureBrowserState("push");
    currentLocation = readWindowLocation(win.history.state);
    currentAction = "PUSH";
    notify();
  };

  const attach = (): void => {
    if (attached || disposed || !win) return;
    attached = true;
    win.addEventListener("popstate", handlePopState);
    if (options.customNavEvent) {
      win.addEventListener(options.customNavEvent, handleCustomNav);
    }
    ensureBrowserState("replace");
  };

  const createHref = (to: To): string => {
    const href = toHref(to);
    if (isExternalHref(href)) return href;
    const parts = resolvePathParts(to, currentLocation.pathname);
    return `${joinBasename(basename, parts.pathname, { trailingSlashOnRoot })}${parts.search}${parts.hash}`;
  };

  const writeHistory = (
    kind: "PUSH" | "REPLACE",
    to: To,
    state?: unknown,
    writeOptions?: { preventScrollReset?: boolean },
  ): void => {
    if (!win || disposed) return;
    const parts = resolvePathParts(to, currentLocation.pathname);
    const resolvedState =
      state !== undefined
        ? state
        : typeof to === "object" && to.state !== undefined
          ? to.state
          : null;
    const nextIdx = kind === "PUSH" ? currentIdx + 1 : currentIdx;
    currentIdx = nextIdx;
    const internalState = createInternalBrowserState(resolvedState, nextIdx);
    const browserHref = `${joinBasename(basename, parts.pathname, { trailingSlashOnRoot })}${parts.search}${parts.hash}`;

    if (canWriteBrowserHistory(win)) {
      try {
        if (kind === "PUSH") {
          win.history.pushState(internalState, "", browserHref);
        } else {
          win.history.replaceState(internalState, "", browserHref);
        }
      } catch {
        // Opaque origin fallback: still update internal location
      }
    }

    // Prefer explicit target path over window.location after pushState/replaceState
    // (some desktop webviews update window.location asynchronously).
    currentLocation = {
      pathname: parts.pathname,
      search: parts.search,
      hash: parts.hash,
      state: internalState.usr,
      key: internalState.key,
    };
    currentAction = kind;
    notify(writeOptions?.preventScrollReset);
  };

  return {
    get action() {
      return currentAction;
    },
    get location() {
      return currentLocation;
    },
    get basename() {
      return basename;
    },
    push(to, state, writeOptions) {
      writeHistory("PUSH", to, state, writeOptions);
    },
    replace(to, state, writeOptions) {
      writeHistory("REPLACE", to, state, writeOptions);
    },
    go(delta) {
      if (!win || disposed || !Number.isFinite(delta)) return;
      win.history.go(Math.trunc(delta));
    },
    back() {
      if (!win || disposed) return;
      win.history.go(-1);
    },
    forward() {
      if (!win || disposed) return;
      win.history.go(1);
    },
    listen(listener) {
      if (disposed) return () => {};
      attach();
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    createHref,
    dispose() {
      if (disposed) return;
      disposed = true;
      listeners.clear();
      if (attached && win) {
        win.removeEventListener("popstate", handlePopState);
        if (options.customNavEvent) {
          win.removeEventListener(options.customNavEvent, handleCustomNav);
        }
        attached = false;
      }
    },
  };
}

export type MemoryHistoryOptions = {
  initialEntries?: To[];
  initialIndex?: number;
  initialState?: unknown;
  basename?: string;
};

/**
 * Pure in-memory History stack. Zero browser globals — works identically in
 * Node/Bun tests, SSR, embedded views, and browser sandboxes.
 */
export function createMemoryHistory(options: MemoryHistoryOptions = {}): RouterHistory {
  const basename = normalizeBasename(options.basename);
  const rawEntries =
    options.initialEntries && options.initialEntries.length > 0
      ? options.initialEntries
      : ["/"];

  const entries: Location[] = rawEntries.map((entry, idx) => {
    const parsed = parsePath(toHref(entry));
    const entryState =
      typeof entry === "object" && entry.state !== undefined
        ? entry.state
        : idx === rawEntries.length - 1
          ? (options.initialState ?? null)
          : null;
    return {
      pathname: stripBasenameOrFallback(parsed.pathname || "/", basename),
      search: parsed.search,
      hash: parsed.hash,
      state: entryState,
      key: createLocationKey(),
    };
  });

  let index =
    options.initialIndex !== undefined && Number.isFinite(options.initialIndex)
      ? Math.max(0, Math.min(entries.length - 1, Math.trunc(options.initialIndex)))
      : entries.length - 1;
  let currentAction: NavigationType = "POP";
  const listeners = new Set<HistoryListener>();

  const notify = (preventScrollReset?: boolean): void => {
    const update = {
      action: currentAction,
      location: entries[index],
      ...(preventScrollReset !== undefined ? { preventScrollReset } : {}),
    };
    for (const listener of [...listeners]) {
      listener(update);
    }
  };

  const toLocation = (to: To, state?: unknown): Location => {
    const parts = resolvePathParts(to, entries[index].pathname);
    const resolvedState =
      state !== undefined
        ? state
        : typeof to === "object" && to.state !== undefined
          ? to.state
          : null;
    return {
      pathname: parts.pathname,
      search: parts.search,
      hash: parts.hash,
      state: resolvedState,
      key: createLocationKey(),
    };
  };

  return {
    get action() {
      return currentAction;
    },
    get location() {
      return entries[index];
    },
    get basename() {
      return basename;
    },
    push(to, state, writeOptions) {
      const next = toLocation(to, state);
      entries.splice(index + 1, entries.length - (index + 1), next);
      index = entries.length - 1;
      currentAction = "PUSH";
      notify(writeOptions?.preventScrollReset);
    },
    replace(to, state, writeOptions) {
      entries[index] = toLocation(to, state);
      currentAction = "REPLACE";
      notify(writeOptions?.preventScrollReset);
    },
    go(delta) {
      if (!Number.isFinite(delta)) return;
      const step = Math.trunc(delta);
      const nextIndex = Math.max(0, Math.min(entries.length - 1, index + step));
      if (nextIndex === index) return;
      index = nextIndex;
      currentAction = "POP";
      notify();
    },
    back() {
      this.go(-1);
    },
    forward() {
      this.go(1);
    },
    listen(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    createHref(to) {
      const href = toHref(to);
      if (isExternalHref(href)) return href;
      const parts = resolvePathParts(to, entries[index].pathname);
      return `${joinBasename(basename, parts.pathname)}${parts.search}${parts.hash}`;
    },
    dispose() {
      listeners.clear();
    },
  };
}

export type ServerHistoryOptions = {
  basename?: string;
  initialState?: unknown;
  trailingSlashOnRoot?: boolean;
};

/**
 * Read-only History for server-side rendering (SSR/SSG).
 * Never accesses browser globals and turns navigation writes into safe no-ops.
 */
export function createServerHistory(
  url: string | URL,
  options: ServerHistoryOptions = {},
): RouterHistory {
  const basename = normalizeBasename(options.basename);
  const trailingSlashOnRoot = options.trailingSlashOnRoot === true;
  const parsed = parsePath(url);
  const location: Location = {
    pathname: stripBasenameOrFallback(normalizePath(parsed.pathname || "/"), basename),
    search: parsed.search,
    hash: parsed.hash,
    state: options.initialState ?? null,
    key: "default",
  };

  return {
    action: "POP",
    location,
    basename,
    push() {
      // SSR no-op
    },
    replace() {
      // SSR no-op
    },
    go() {
      // SSR no-op
    },
    back() {
      // SSR no-op
    },
    forward() {
      // SSR no-op
    },
    listen() {
      return () => {};
    },
    createHref(to) {
      const href = toHref(to);
      if (isExternalHref(href)) return href;
      const parts = resolvePathParts(to, location.pathname);
      return `${joinBasename(basename, parts.pathname, { trailingSlashOnRoot })}${parts.search}${parts.hash}`;
    },
    dispose() {
      // no-op
    },
  };
}
