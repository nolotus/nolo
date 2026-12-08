/**
 * Compatibility re-export: implementation moved to `agent-runtime/agentRunProtocol`
 * so `packages/cli` remains a leaf app and CLI / desktop-runtime / desktop share
 * a single runtime identity protocol.
 */
export * from "agent-runtime/agentRunProtocol";
