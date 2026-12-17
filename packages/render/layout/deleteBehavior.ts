import { AppRoutePaths } from "app/constants/routePaths";
import { normalizeSpaceId } from "create/space/spaceKeys";
import { isDialogKey } from "database/keys";

type ResolveDeleteSpaceIdArgs = {
  contentKeyType: string;
  docSpaceId?: string | null;
  entitySpaceId?: string | null;
  routeSpaceId?: string | null;
  currentSpaceId?: string | null;
};

const ROUTE_SCOPED_DELETE_TYPES = new Set([
  "page",
  "dialog",
  "file",
  "image",
  "meta",
]);

const nonEmptyTrimmed = (value?: string | null): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

export const resolveDeleteSpaceId = ({
  contentKeyType,
  docSpaceId,
  entitySpaceId,
  routeSpaceId,
}: ResolveDeleteSpaceIdArgs): string | undefined => {
  const persistedSpaceId =
    nonEmptyTrimmed(entitySpaceId) ?? nonEmptyTrimmed(docSpaceId);
  if (persistedSpaceId) return persistedSpaceId;
  const cleanRouteSpaceId = nonEmptyTrimmed(routeSpaceId);
  if (
    cleanRouteSpaceId &&
    ROUTE_SCOPED_DELETE_TYPES.has(contentKeyType)
  ) {
    return cleanRouteSpaceId;
  }
  return undefined;
};

/**
 * Where to go after a successful delete.
 * - Dialog → the dedicated new-dialog shell (/chat); never the space home and
 *   never history.back (the deleted route is dead).
 * - Space-scoped content → that space's all-content page (/space/:id/contents).
 *   `/space/:id` is now the space *chat* home, so landing there would drop the
 *   user out of the content list they were browsing.
 * - Standalone public agent → explore
 * - Otherwise → caller may fall back to history.back
 */
export const resolveDeleteSuccessPath = ({
  contentKey,
  routeSpaceId,
}: {
  contentKey?: string;
  routeSpaceId?: string | null;
}): string | undefined => {
  const cleanKey = nonEmptyTrimmed(contentKey);
  if (!cleanKey) return undefined;

  if (isDialogKey(cleanKey)) {
    return AppRoutePaths.CHAT;
  }

  const cleanRouteSpaceId = nonEmptyTrimmed(routeSpaceId);
  if (cleanRouteSpaceId) {
    const normalized = normalizeSpaceId(cleanRouteSpaceId);
    if (normalized) {
      return `/space/${normalized}/contents`;
    }
  }

  if (cleanKey.startsWith("agent-pub-")) {
    return "/explore";
  }

  return undefined;
};

/** True when the current URL is showing the content that was just deleted. */
export const isViewingDeletedContent = (
  pathname: string,
  contentKey: string
): boolean => {
  if (typeof pathname !== "string" || typeof contentKey !== "string") return false;
  const cleanKey = contentKey.trim();
  if (!pathname || !cleanKey) return false;
  // Strip any query string or hash and compare exact path segments so
  // deleting "page-1" never falsely matches "/space/s1/page-10".
  const pathOnly = pathname.split(/[?#]/, 1)[0] ?? "";
  return pathOnly.split("/").some((segment) => {
    if (!segment) return false;
    if (segment === cleanKey) return true;
    try {
      return decodeURIComponent(segment) === cleanKey;
    } catch {
      return false;
    }
  });
};
