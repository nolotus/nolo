/**
 * Formats a Node/Bun `process.platform` value (reported in connector machine
 * heartbeats) into a human-friendly OS badge for runtime discovery, MCP
 * `list_agents`, error diagnostics, and the Web Chat Host Pill.
 */
export function formatMachinePlatformLabel(platform: unknown): string | null {
  if (typeof platform !== "string") return null;
  const trimmed = platform.trim();
  if (!trimmed) return null;
  const normalized = trimmed.toLowerCase();
  if (normalized === "linux") return "Linux";
  if (normalized === "win32" || normalized === "windows") return "Windows";
  if (normalized === "darwin" || normalized === "macos" || normalized === "mac" || normalized === "osx") {
    return "macOS";
  }
  return trimmed;
}
