// A directory request is a hint, never a host permission grant.
export type ConnectorWorkspaceRequest = { path: string; mode: "strict" };

export function isConnectorWorkspacePathHint(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && !value.includes("\0");
}

export function isConnectorWorkspaceRequest(value: unknown): value is ConnectorWorkspaceRequest {
  if (!value || typeof value !== "object") return false;
  const request = value as Partial<ConnectorWorkspaceRequest>;
  return request.mode === "strict" && isConnectorWorkspacePathHint(request.path);
}

export function isConnectorWorkspaceErrorCode(value: unknown): value is ConnectorWorkspaceErrorCode {
  return value === "workspace_path_missing" || value === "workspace_path_unauthorized" ||
    value === "workspace_execution_unsupported";
}

export type ConnectorWorkspaceErrorCode =
  | "workspace_path_missing"
  | "workspace_path_unauthorized"
  | "workspace_execution_unsupported";
