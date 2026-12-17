import type { PartialPath, To } from "./types";

/**
 * Normalize a pathname:
 * - Always starts with "/"
 * - Collapses consecutive slashes ("//")
 * - Strips trailing slashes except for root "/"
 */
export function normalizePath(rawPath: string | undefined | null): string {
  if (!rawPath || typeof rawPath !== "string") return "/";
  const trimmed = rawPath.trim();
  if (!trimmed) return "/";
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const collapsed = withSlash.includes("//") ? withSlash.replace(/\/{2,}/g, "/") : withSlash;
  if (collapsed.length > 1 && collapsed.endsWith("/")) {
    return collapsed.replace(/\/+$/, "") || "/";
  }
  return collapsed;
}

/**
 * Normalize a deployment basename prefix:
 * - Returns "" for empty or "/"
 * - Always starts with "/" and has no trailing "/" (e.g. "/apps/my-app")
 */
export function normalizeBasename(basename: string | undefined | null): string {
  if (!basename || typeof basename !== "string") return "";
  const trimmed = basename.trim();
  if (!trimmed || trimmed === "/") return "";
  const normalized = normalizePath(trimmed);
  return normalized === "/" ? "" : normalized;
}

/**
 * Strip `basename` from `pathname`.
 * Returns `null` when `pathname` does not reside under `basename`.
 */
export function stripBasename(pathname: string, basename: string): string | null {
  const cleanBase = normalizeBasename(basename);
  const cleanPath = normalizePath(pathname);
  if (!cleanBase) return cleanPath;
  if (cleanPath === cleanBase) return "/";
  if (cleanPath.startsWith(`${cleanBase}/`)) {
    return normalizePath(cleanPath.slice(cleanBase.length));
  }
  return null;
}

/**
 * Strip `basename` from `pathname`, falling back to the normalized pathname
 * when `pathname` is not prefixed by `basename`.
 */
export function stripBasenameOrFallback(pathname: string, basename: string): string {
  return stripBasename(pathname, basename) ?? normalizePath(pathname);
}

/**
 * Join `basename` with an app-relative pathname.
 * When `trailingSlashOnRoot` is true and appPath is "/", returns `${basename}/`.
 */
export function joinBasename(
  basename: string,
  appPath: string,
  options?: { trailingSlashOnRoot?: boolean },
): string {
  const cleanBase = normalizeBasename(basename);
  const cleanApp = normalizePath(appPath);
  if (!cleanBase) return cleanApp;
  if (cleanApp === "/") {
    return options?.trailingSlashOnRoot ? `${cleanBase}/` : cleanBase;
  }
  return `${cleanBase}${cleanApp}`;
}

/** Parse a URL or path string into `{ pathname, search, hash }`. */
export function parsePath(urlOrPath: string | URL): {
  pathname: string;
  search: string;
  hash: string;
} {
  if (urlOrPath instanceof URL) {
    return {
      pathname: urlOrPath.pathname || "/",
      search: urlOrPath.search || "",
      hash: urlOrPath.hash || "",
    };
  }

  const raw = String(urlOrPath);
  // Fast check for full URLs (http://, https://, etc.)
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      return {
        pathname: url.pathname || "/",
        search: url.search || "",
        hash: url.hash || "",
      };
    } catch {
      // Fall through to string parsing
    }
  }

  const hashIdx = raw.indexOf("#");
  const hash = hashIdx >= 0 ? raw.slice(hashIdx) : "";
  const withoutHash = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;

  const queryIdx = withoutHash.indexOf("?");
  const search = queryIdx >= 0 ? withoutHash.slice(queryIdx) : "";
  const pathname = queryIdx >= 0 ? withoutHash.slice(0, queryIdx) : withoutHash;

  return { pathname, search, hash };
}

/** Convert a `To` target (string or partial path object) to an href string. */
export function toHref(to: To): string {
  if (typeof to === "string") return to;
  const search = to.search ? (to.search.startsWith("?") ? to.search : `?${to.search}`) : "";
  const hash = to.hash ? (to.hash.startsWith("#") ? to.hash : `#${to.hash}`) : "";
  return `${to.pathname || "/"}${search}${hash}`;
}

/** Detect external URLs (scheme: or protocol-relative //), ignoring surrounding whitespace. */
export function isExternalHref(href: string): boolean {
  if (typeof href !== "string") return false;
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href.trim());
}

/** Extract pathname portion from a `To` target. */
export function getPathnameFromTo(to: To): string {
  const href = toHref(to);
  const hashIndex = href.indexOf("#");
  const queryIndex = href.indexOf("?");
  const endIndex =
    hashIndex >= 0 && queryIndex >= 0
      ? Math.min(hashIndex, queryIndex)
      : hashIndex >= 0
        ? hashIndex
        : queryIndex >= 0
          ? queryIndex
          : href.length;
  return href.slice(0, endIndex) || "/";
}

/**
 * Resolve a `To` target (absolute, relative, query-only, hash-only, or object)
 * against a `routeBase` pathname.
 */
export function resolveTo(to: To, routeBase = "/"): string {
  const cleanBase = normalizePath(routeBase);
  if (typeof to !== "string" && !to.pathname) {
    const search = to.search ? (to.search.startsWith("?") ? to.search : `?${to.search}`) : "";
    const hash = to.hash ? (to.hash.startsWith("#") ? to.hash : `#${to.hash}`) : "";
    return `${cleanBase}${search}${hash}`;
  }

  const href = toHref(to);
  const trimmedHref = href.trim();
  if (isExternalHref(trimmedHref)) {
    return trimmedHref;
  }
  if (href.startsWith("/")) {
    return href;
  }

  if (href.startsWith("?") || href.startsWith("#")) {
    return `${cleanBase}${href}`;
  }

  const parsed = parsePath(href);
  const suffix = `${parsed.search}${parsed.hash}`;

  if (!parsed.pathname) {
    return `${cleanBase}${suffix}`;
  }

  const segments = cleanBase === "/" ? [] : cleanBase.slice(1).split("/");
  for (const part of parsed.pathname.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      segments.pop();
    } else {
      segments.push(part);
    }
  }

  return `${segments.length > 0 ? `/${segments.join("/")}` : "/"}${suffix}`;
}

/**
 * Resolve a `To` target into structured `{ pathname, search, hash }`
 * against `currentPathname`.
 */
export function resolvePathParts(
  to: To,
  currentPathname = "/",
): Required<PartialPath> {
  const resolved = resolveTo(to, currentPathname);
  const parsed = parsePath(resolved);
  return {
    pathname: parsed.pathname ? normalizePath(parsed.pathname) : normalizePath(currentPathname),
    search: parsed.search,
    hash: parsed.hash,
  };
}

export type SearchParamsInput =
  | URLSearchParams
  | Record<string, string | string[]>
  | string;

/** Build a `URLSearchParams` instance from string, record, or existing `URLSearchParams`. */
export function createSearchParams(input: SearchParamsInput): URLSearchParams {
  if (input instanceof URLSearchParams) {
    return new URLSearchParams(input);
  }
  if (typeof input === "string") {
    return new URLSearchParams(input);
  }
  const params = new URLSearchParams();
  if (!input || typeof input !== "object") {
    return params;
  }
  for (const [key, value] of Object.entries(input)) {
    if (Array.isArray(value)) {
      for (const item of value) params.append(key, item);
    } else if (value !== undefined) {
      params.set(key, value);
    }
  }
  return params;
}
