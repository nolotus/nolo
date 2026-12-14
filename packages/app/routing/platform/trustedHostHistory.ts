import {
  createLocationKey,
  isExternalHref,
  joinBasename,
  normalizePath,
  parsePath,
  resolvePathParts,
  stripBasenameOrFallback,
  toHref,
  type HistoryListener,
  type Location,
  type NavigationType,
  type RouterHistory,
  type To,
} from "app-contracts/routing/core";

export const NOLO_ROUTER_PROTOCOL_VERSION = 1 as const;
export const NOLO_ROUTER_NAVIGATE_MSG = "nolo:router:navigate" as const;
export const NOLO_ROUTER_POPSTATE_MSG = "nolo:router:popstate" as const;
export const NOLO_APP_SANDBOX_SEGMENT = "__nolo_sandbox__" as const;

/**
 * Detect the Nolo platform base prefix from a browser pathname:
 * - Trusted Host sandbox iframe: `/apps/:appId/__nolo_sandbox__`
 * - Platform host direct URL:    `/apps/:appId`
 * - Custom domain root:          `""`
 */
const PREVIEW_DEP_SEGMENT_RE = /^\/@[0-9A-Za-z_-]{4,64}(?=\/|$)/;

function matchAppBaseCandidate(normalized: string, appBase: string): string | null {
  const sandboxPrefix = `${appBase}/${NOLO_APP_SANDBOX_SEGMENT}`;
  if (normalized === sandboxPrefix || normalized.startsWith(`${sandboxPrefix}/`)) {
    const afterSandbox = normalized.slice(sandboxPrefix.length);
    const previewInSandbox = PREVIEW_DEP_SEGMENT_RE.exec(afterSandbox);
    if (previewInSandbox) return `${sandboxPrefix}${previewInSandbox[0]}`;
    return sandboxPrefix;
  }
  if (normalized.startsWith(`${appBase}/@`)) {
    const m = PREVIEW_DEP_SEGMENT_RE.exec(normalized.slice(appBase.length));
    if (m) return `${appBase}${m[0]}`;
  }
  if (normalized === appBase || normalized.startsWith(`${appBase}/`)) {
    return appBase;
  }
  return null;
}

export function detectAppBasePath(pathname: string, appId?: string): string {
  const normalized = pathname.startsWith("/") ? pathname : `/${pathname}`;
  if (appId) {
    for (const base of new Set([`/apps/${encodeURIComponent(appId)}`, `/apps/${appId}`])) {
      const matched = matchAppBaseCandidate(normalized, base);
      if (matched) return matched;
    }
    return "";
  }

  const sandboxPreviewMatch = /^(\/apps\/[^/]+\/__nolo_sandbox__\/@[0-9A-Za-z_-]{4,64})(?:\/|$)/.exec(normalized);
  if (sandboxPreviewMatch) return sandboxPreviewMatch[1];

  const sandboxMatch = /^(\/apps\/[^/]+\/__nolo_sandbox__)(?:\/|$)/.exec(normalized);
  if (sandboxMatch) return sandboxMatch[1];

  const previewMatch = /^(\/apps\/[^/]+\/@[0-9A-Za-z_-]{4,64})(?:\/|$)/.exec(normalized);
  if (previewMatch) return previewMatch[1];

  const appMatch = /^(\/apps\/[^/]+)(?:\/|$)/.exec(normalized);
  if (appMatch) return appMatch[1];

  return "";
}

/** Strip a detected Nolo `basePath` prefix from a full browser pathname. */
export function stripAppBasePath(pathname: string, basePath: string): string {
  return stripBasenameOrFallback(pathname, basePath);
}

/** Combine Nolo `basePath` and an app-relative `appPath` into a browser href/pathname. */
export function joinAppBasePath(basePath: string, appPath: string): string {
  return joinBasename(basePath, appPath, { trailingSlashOnRoot: true });
}

/** True when running inside a Nolo Trusted Host sandboxed iframe. */
export function isTrustedHostEmbedded(basePath: string): boolean {
  if (typeof window === "undefined") return false;
  if (!window.parent || window.parent === window) return false;
  return basePath.includes(`/${NOLO_APP_SANDBOX_SEGMENT}`) || window.origin === "null";
}

function notifyParentNavigation(payload: {
  path: string;
  search: string;
  hash: string;
  title?: string;
  replace: boolean;
}): void {
  if (typeof window === "undefined" || !window.parent || window.parent === window) return;
  try {
    window.parent.postMessage(
      {
        version: NOLO_ROUTER_PROTOCOL_VERSION,
        type: NOLO_ROUTER_NAVIGATE_MSG,
        ...payload,
      },
      "*",
    );
  } catch {
    // Ignore cross-frame postMessage errors in restricted contexts.
  }
}

export type TrustedHostHistoryOptions = {
  basePath: string;
  initialUrl?: string;
  initialSearch?: string;
  resolveTitle?: (pathname: string) => string | undefined;
};

/**
 * Nolo Trusted Host History adapter.
 *
 * Isolates opaque-origin sandbox iframe `postMessage` URL synchronization
 * completely outside Router Core:
 * - Maintains an in-memory history stack inside the iframe.
 * - Notifies the Trusted Host parent via `nolo:router:navigate` on push/replace/go.
 * - Listens for `nolo:router:popstate` messages from the Trusted Host parent.
 * - Formats public `<Link href>` values without the internal `__nolo_sandbox__` segment.
 */
export function createTrustedHostHistory(
  options: TrustedHostHistoryOptions,
): RouterHistory {
  const { basePath, resolveTitle } = options;
  const displayBase = basePath.replace(`/${NOLO_APP_SANDBOX_SEGMENT}`, "");
  const isBrowser = typeof window !== "undefined";

  const initialLocation: Location = (() => {
    if (options.initialUrl !== undefined) {
      const parsed = parsePath(options.initialUrl);
      return {
        pathname: normalizePath(parsed.pathname || "/"),
        search: options.initialSearch !== undefined ? options.initialSearch : parsed.search,
        hash: parsed.hash,
        state: null,
        key: createLocationKey(),
      };
    }
    if (isBrowser) {
      return {
        pathname: stripAppBasePath(window.location.pathname, basePath),
        search: window.location.search || "",
        hash: window.location.hash || "",
        state: null,
        key: createLocationKey(),
      };
    }
    return { pathname: "/", search: "", hash: "", state: null, key: "default" };
  })();

  let entries: Location[] = [initialLocation];
  let index = 0;
  let currentAction: NavigationType = "POP";
  const listeners = new Set<HistoryListener>();
  let attached = false;
  let disposed = false;

  const notify = (preventScrollReset?: boolean): void => {
    const update = {
      action: currentAction,
      location: entries[index],
      ...(preventScrollReset !== undefined ? { preventScrollReset } : {}),
    };
    for (const listener of listeners) {
      listener(update);
    }
  };

  const handleHostMessage = (event: MessageEvent): void => {
    if (!isBrowser || disposed || event.source !== window.parent) return;
    const msg = event.data as Record<string, unknown> | null;
    if (
      !msg ||
      typeof msg !== "object" ||
      msg.version !== NOLO_ROUTER_PROTOCOL_VERSION ||
      msg.type !== NOLO_ROUTER_POPSTATE_MSG ||
      typeof msg.path !== "string"
    ) {
      return;
    }
    const next: Location = {
      pathname: normalizePath(msg.path),
      search: typeof msg.search === "string" && msg.search.startsWith("?") ? msg.search : "",
      hash: typeof msg.hash === "string" && msg.hash.startsWith("#") ? msg.hash : "",
      state: null,
      key: createLocationKey(),
    };
    entries = [...entries.slice(0, index + 1), next];
    index = entries.length - 1;
    currentAction = "POP";
    notify();
  };

  const attach = (): void => {
    if (attached || disposed || !isBrowser) return;
    attached = true;
    window.addEventListener("message", handleHostMessage);
  };

  const write = (
    kind: "PUSH" | "REPLACE",
    to: To,
    state?: unknown,
    writeOptions?: { preventScrollReset?: boolean },
  ): void => {
    if (disposed) return;
    const parts = resolvePathParts(to, entries[index].pathname);
    const resolvedState =
      state !== undefined
        ? state
        : typeof to === "object" && to.state !== undefined
          ? to.state
          : null;
    const next: Location = {
      pathname: parts.pathname,
      search: parts.search,
      hash: parts.hash,
      state: resolvedState,
      key: createLocationKey(),
    };
    if (kind === "REPLACE") {
      entries[index] = next;
    } else {
      entries = [...entries.slice(0, index + 1), next];
      index = entries.length - 1;
    }
    currentAction = kind;
    notify(writeOptions?.preventScrollReset);

    const title = resolveTitle?.(next.pathname);
    notifyParentNavigation({
      path: next.pathname,
      search: next.search,
      hash: next.hash,
      ...(title ? { title } : {}),
      replace: kind === "REPLACE",
    });
  };

  return {
    get action() {
      return currentAction;
    },
    get location() {
      return entries[index];
    },
    get basename() {
      return displayBase;
    },
    push(to, state, writeOptions) {
      write("PUSH", to, state, writeOptions);
    },
    replace(to, state, writeOptions) {
      write("REPLACE", to, state, writeOptions);
    },
    go(delta) {
      if (disposed) return;
      const nextIndex = Math.max(0, Math.min(entries.length - 1, index + delta));
      if (nextIndex === index) return;
      index = nextIndex;
      currentAction = "POP";
      const targetLoc = entries[index];
      notify();

      const title = resolveTitle?.(targetLoc.pathname);
      notifyParentNavigation({
        path: targetLoc.pathname,
        search: targetLoc.search,
        hash: targetLoc.hash,
        ...(title ? { title } : {}),
        replace: true,
      });
    },
    back() {
      this.go(-1);
    },
    forward() {
      this.go(1);
    },
    listen(listener) {
      attach();
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    createHref(to) {
      const href = toHref(to);
      if (isExternalHref(href)) return href;
      const parts = resolvePathParts(to, entries[index].pathname);
      return `${joinAppBasePath(displayBase, parts.pathname)}${parts.search}${parts.hash}`;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      listeners.clear();
      if (attached && isBrowser) {
        window.removeEventListener("message", handleHostMessage);
        attached = false;
      }
    },
  };
}
