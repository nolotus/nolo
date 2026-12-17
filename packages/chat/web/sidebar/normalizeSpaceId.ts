const LEGACY_SPACE_PREFIX = "space-";

export function normalizeSpaceId(spaceId?: unknown): string | null {
  if (typeof spaceId !== "string") return null;
  const trimmed = spaceId.trim();
  if (!trimmed) return null;
  const bare = trimmed.startsWith(LEGACY_SPACE_PREFIX)
    ? trimmed.slice(LEGACY_SPACE_PREFIX.length)
    : trimmed;
  return bare.length > 0 ? bare : null;
}
