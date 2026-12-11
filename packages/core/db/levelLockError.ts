/** Single-node storage classification; callers walk causes, never display text. */
export function isLevelLockError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return (
    code === "LEVEL_LOCKED" ||
    code === "SQLITE_BUSY" ||
    code === "SQLITE_LOCKED"
  );
}
