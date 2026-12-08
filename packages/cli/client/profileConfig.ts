/**
 * Compatibility re-export: implementation moved to `agent-runtime/profileConfig`
 * so `packages/cli` remains a leaf app and CLI / desktop-runtime / agent-runtime
 * share a single profile config implementation.
 */
export * from "agent-runtime/profileConfig";
