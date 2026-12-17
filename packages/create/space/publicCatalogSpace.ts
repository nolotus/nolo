export const PUBLIC_CATALOG_SPACE_ID = "01KKY77TT0DA9NY7TNW3R7255N";

export function isPublicCatalogSpace(spaceId?: string | null): boolean {
  return typeof spaceId === "string" && spaceId.trim() === PUBLIC_CATALOG_SPACE_ID;
}
