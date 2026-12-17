export function canPreviewJson(rawCode: string) {
  if (typeof rawCode !== "string" || !rawCode.trim()) return false;

  try {
    JSON.parse(rawCode);
    return true;
  } catch {
    return false;
  }
}
