import { realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { ConnectorWorkspaceErrorCode } from "agent-runtime/connectorWorkspaceRequest";
import { isPathInsideRoot } from "agent-runtime/workspacePathGuard";

export class ConnectorWorkspaceError extends Error {
  constructor(readonly code: ConnectorWorkspaceErrorCode, message: string) {
    super(message);
    this.name = "ConnectorWorkspaceError";
  }
}

function realDirectory(path: string): string {
  if (!isAbsolute(path)) throw new ConnectorWorkspaceError("workspace_path_unauthorized", "Workspace directory must be absolute.");
  try {
    const real = realpathSync(path);
    if (statSync(real).isDirectory()) return real;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      throw new ConnectorWorkspaceError("workspace_path_unauthorized", "Workspace directory could not be authorized.");
    }
  }
  throw new ConnectorWorkspaceError("workspace_path_missing", "Workspace directory does not exist or is not a directory.");
}

/** Re-resolve every root at dispatch: stale/unresolvable roots grant nothing. */
export function connectorWorkspaceIsWithinRoots(realCwd: string, roots: readonly string[]): boolean {
  return roots.map((root) => {
    try { return realDirectory(root); } catch { return null; }
  }).some((root) => root !== null && isPathInsideRoot(root, realCwd));
}

export function resolveAuthorizedConnectorWorkspaceCwd(path: string, roots: readonly string[]): string {
  const realCwd = realDirectory(path);
  if (!connectorWorkspaceIsWithinRoots(realCwd, roots)) {
    throw new ConnectorWorkspaceError("workspace_path_unauthorized", "Workspace directory is outside authorized roots.");
  }
  return realCwd;
}
