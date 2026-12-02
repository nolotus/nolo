export type AppSourceKind = "legacy" | "managed-git";

export interface AppCapabilities {
  /** Managed Git MCP operations, subject to the token's scopes. */
  readSource: boolean;
  writeSource: boolean;
  deploy: boolean;
  /** Operations supported by the native App UI for this account. */
  nativeEdit: boolean;
  nativeDelete: boolean;
  nativeShare: boolean;
}

export interface AppCatalogFields {
  sourceKind?: AppSourceKind;
  capabilities?: AppCapabilities;
  deploymentState?: "deployed" | "undeployed";
  framework?: "worker" | "react-spa" | "nolo-react";
}
