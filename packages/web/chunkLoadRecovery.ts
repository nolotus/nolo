import { compactWhitespace } from "core/compactWhitespace";

export const CHUNK_LOAD_RELOAD_STORAGE_PREFIX = "nolo:chunk-load-reload:";
/** Query param used once to bypass intermediate caches after a deploy asset mismatch. */
export const CHUNK_LOAD_CACHE_BUST_PARAM = "noloAssetCb";
export const MAX_RECOVERED_CHUNK_SIGNATURES = 128;

type StorageLike = Pick<Storage, "getItem" | "setItem">;

type RecoveryEnv = {
  location?: Pick<Location, "href" | "pathname" | "search" | "hash" | "reload" | "assign">;
  sessionStorage?: StorageLike;
};

const recoveredChunkSignatures = new Set<string>();

function rememberRecoveredChunkSignature(signature: string): void {
  if (recoveredChunkSignatures.has(signature)) return;
  while (recoveredChunkSignatures.size >= MAX_RECOVERED_CHUNK_SIGNATURES) {
    const oldest = recoveredChunkSignatures.values().next().value;
    if (oldest === undefined) break;
    recoveredChunkSignatures.delete(oldest);
  }
  recoveredChunkSignatures.add(signature);
}

export function __resetRecoveredChunkSignaturesForTest(): void {
  recoveredChunkSignatures.clear();
}

export function __getRecoveredChunkSignaturesSizeForTest(): number {
  return recoveredChunkSignatures.size;
}

const readSafeSessionStorage = (
  win: { readonly sessionStorage?: StorageLike } | undefined
): StorageLike | undefined => {
  try {
    return win?.sessionStorage;
  } catch {
    return undefined;
  }
};

const CHUNK_LOAD_ERROR_PATTERNS = [
  /failed to fetch dynamically imported module/i,
  /importing a module script failed/i,
  /loading chunk [\w-]+ failed/i,
  /chunkloaderror/i,
];

const readErrorMessage = (error: unknown): string => {
  if (typeof error === "string") return error;
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  if (typeof error === "object" && error !== null) {
    const maybeError = error as { message?: unknown; reason?: unknown };
    if (typeof maybeError.message === "string") return maybeError.message;
    if (typeof maybeError.reason === "string") return maybeError.reason;
    if (maybeError.reason instanceof Error) {
      return `${maybeError.reason.name}: ${maybeError.reason.message}`;
    }
  }
  return "";
};

const createChunkErrorSignature = (error: unknown): string =>
  compactWhitespace(readErrorMessage(error)).slice(0, 300);

export const isChunkLoadError = (error: unknown): boolean => {
  const message = readErrorMessage(error);
  return CHUNK_LOAD_ERROR_PATTERNS.some((pattern) => pattern.test(message));
};

/**
 * Build a same-path URL with a one-shot cache-bust query so the next load
 * fetches fresh HTML/entry after a deploy (old tab → new hashed chunks 404).
 */
const normalizeSameOriginPathname = (pathname: string): string => {
  if (!pathname) return "/";
  // Collapse leading slashes/backslashes (`//evil.com/x`, `/\evil.com/x` -> `/evil.com/x`)
  // so `location.assign` / `history.replaceState` can never interpret the path as a
  // protocol-relative cross-origin URL.
  const collapsed = pathname.replace(/^[/\\]+/, "/");
  return collapsed.startsWith("/") ? collapsed : `/${collapsed}`;
};

export const buildChunkRecoveryHref = (
  location: Pick<Location, "pathname" | "search" | "hash">,
  nowMs: number = Date.now()
): string => {
  const params = new URLSearchParams(
    location.search.startsWith("?") ? location.search.slice(1) : location.search
  );
  const safeNowMs = Number.isFinite(nowMs) ? Math.trunc(nowMs) : Date.now();
  params.set(CHUNK_LOAD_CACHE_BUST_PARAM, String(safeNowMs));
  const query = params.toString();
  const safePathname = normalizeSameOriginPathname(location.pathname);
  return `${safePathname}${query ? `?${query}` : ""}${location.hash || ""}`;
};

/**
 * Remove the one-shot cache-bust query param from the current URL after a
 * recovery reload so bookmarks, shared links, and router state stay clean.
 */
export const stripChunkRecoveryParam = (
  win: {
    location?: Pick<Location, "pathname" | "search" | "hash">;
    history?: Pick<History, "state" | "replaceState">;
  } = window
): boolean => {
  try {
    const loc = win.location;
    if (!loc?.search) return false;
    const params = new URLSearchParams(
      loc.search.startsWith("?") ? loc.search.slice(1) : loc.search
    );
    if (!params.has(CHUNK_LOAD_CACHE_BUST_PARAM)) return false;
    params.delete(CHUNK_LOAD_CACHE_BUST_PARAM);
    const nextSearch = params.toString();
    const safePathname = normalizeSameOriginPathname(loc.pathname);
    const nextUrl = `${safePathname}${nextSearch ? `?${nextSearch}` : ""}${loc.hash || ""}`;
    win.history?.replaceState?.(win.history.state, "", nextUrl);
    return true;
  } catch {
    return false;
  }
};

export const maybeRecoverFromChunkLoadError = (
  error: unknown,
  env?: RecoveryEnv
): boolean => {
  if (!isChunkLoadError(error)) return false;

  const resolvedEnv: RecoveryEnv =
    env ?? {
      location: typeof window !== "undefined" ? window.location : undefined,
      sessionStorage:
        typeof window !== "undefined" ? readSafeSessionStorage(window) : undefined,
    };

  const signature = createChunkErrorSignature(error);
  if (!signature || !resolvedEnv.location) return false;

  const storageKey = `${CHUNK_LOAD_RELOAD_STORAGE_PREFIX}${signature}`;
  let persistedInSession = false;
  if (resolvedEnv.sessionStorage) {
    try {
      if (resolvedEnv.sessionStorage.getItem(storageKey)) return false;
      resolvedEnv.sessionStorage.setItem(storageKey, String(Date.now()));
      persistedInSession = true;
    } catch {
      // Fall back to bounded in-memory deduplication below.
    }
  }
  if (!persistedInSession) {
    if (recoveredChunkSignatures.has(signature)) return false;
    rememberRecoveredChunkSignature(signature);
  }

  // Prefer hard navigation with cache-bust over soft reload: after deploy the
  // open tab often holds HTML that points at retired chunk hashes. Soft reload
  // can re-serve the same stale document from memory/bfcache and hang the
  // topbar for a long time while Suspense waits on a 404 module.
  try {
    const href = buildChunkRecoveryHref(resolvedEnv.location);
    if (typeof resolvedEnv.location.assign === "function") {
      resolvedEnv.location.assign(href);
    } else if (typeof resolvedEnv.location.reload === "function") {
      resolvedEnv.location.reload();
    } else {
      return false;
    }
  } catch {
    try {
      resolvedEnv.location.reload?.();
    } catch {
      return false;
    }
  }
  return true;
};

export const installChunkLoadRecovery = (win: Window = window): (() => void) => {
  stripChunkRecoveryParam(win);

  const recover = (error: unknown): boolean =>
    maybeRecoverFromChunkLoadError(error, {
      location: win.location,
      sessionStorage: readSafeSessionStorage(win),
    });

  const onError = (event: ErrorEvent) => {
    const error = event.error ?? event.message;
    if (recover(error)) {
      event.preventDefault();
    }
  };

  const onUnhandledRejection = (event: PromiseRejectionEvent) => {
    if (recover(event.reason)) {
      event.preventDefault();
    }
  };

  win.addEventListener("error", onError);
  win.addEventListener("unhandledrejection", onUnhandledRejection);

  return () => {
    win.removeEventListener("error", onError);
    win.removeEventListener("unhandledrejection", onUnhandledRejection);
  };
};
