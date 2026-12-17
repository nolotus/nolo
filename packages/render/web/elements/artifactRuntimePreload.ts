const ARTIFACT_RUNTIME_SCRIPT_URL = "/artifact-runtime-script";

export const MAX_PRELOADED_RUNTIME_URLS = 128;

const preloadedRuntimeUrls = new Set<string>();

function rememberPreloadedRuntimeUrl(key: string): void {
  if (preloadedRuntimeUrls.has(key)) return;
  while (preloadedRuntimeUrls.size >= MAX_PRELOADED_RUNTIME_URLS) {
    const oldest = preloadedRuntimeUrls.values().next().value;
    if (oldest === undefined) break;
    preloadedRuntimeUrls.delete(oldest);
  }
  preloadedRuntimeUrls.add(key);
}

export function __resetPreloadedRuntimeUrlsForTest(): void {
  preloadedRuntimeUrls.clear();
}

export function __getPreloadedRuntimeUrlsSizeForTest(): number {
  return preloadedRuntimeUrls.size;
}

declare global {
  interface Window {
    __NOLO_ASSETS__?: {
      artifactRuntimeJs?: string;
      artifactRuntimePreloads?: string[];
    };
  }
}

export function resolveArtifactRuntimeScriptUrl() {
  if (typeof window === "undefined") return ARTIFACT_RUNTIME_SCRIPT_URL;
  return window.__NOLO_ASSETS__?.artifactRuntimeJs || ARTIFACT_RUNTIME_SCRIPT_URL;
}

function hasPreloadLink(rel: "preload" | "modulepreload", href: string): boolean {
  if (typeof document.head.querySelectorAll === "function") {
    const links = document.head.querySelectorAll(`link[rel="${rel}"]`);
    for (const el of Array.from(links)) {
      if (el.getAttribute?.("href") === href || (el as HTMLLinkElement).href === href) {
        return true;
      }
    }
    return false;
  }
  const escapedHref = href.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  try {
    return Boolean(document.head.querySelector(`link[rel="${rel}"][href="${escapedHref}"]`));
  } catch {
    return false;
  }
}

function appendPreloadLink(href: string, rel: "preload" | "modulepreload", as?: string) {
  const cacheKey = `${rel}:${href}`;
  if (!href || preloadedRuntimeUrls.has(cacheKey)) return;
  if (hasPreloadLink(rel, href)) {
    rememberPreloadedRuntimeUrl(cacheKey);
    return;
  }

  const link = document.createElement("link");
  link.rel = rel;
  link.href = href;
  if (as) link.as = as;
  link.crossOrigin = "anonymous";
  (link as HTMLLinkElement & { fetchPriority?: string }).fetchPriority = "high";
  document.head.appendChild(link);
  rememberPreloadedRuntimeUrl(cacheKey);
}

export function preloadArtifactRuntimeResources() {
  if (typeof window === "undefined") return;

  appendPreloadLink(
    new URL("/artifact-runtime", window.location.origin).toString(),
    "preload",
    "document"
  );

  const urls = window.__NOLO_ASSETS__?.artifactRuntimePreloads?.length
    ? window.__NOLO_ASSETS__.artifactRuntimePreloads
    : [resolveArtifactRuntimeScriptUrl()];

  for (const url of urls) {
    if (typeof url !== "string" || !url.trim()) continue;
    try {
      appendPreloadLink(new URL(url, window.location.origin).toString(), "modulepreload");
    } catch {
      // Ignore malformed preload URL entries.
    }
  }
}
