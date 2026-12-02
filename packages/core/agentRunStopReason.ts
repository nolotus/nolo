import { isRecord } from "./isRecord";

export type AgentRunStopEvidence = {
  stopReason: "repeated_tool_failure";
  failedToolName?: string;
  toolErrorCode?: string;
};

export function readAgentRunStopEvidence(value: unknown): AgentRunStopEvidence | undefined {
  if (!isRecord(value) || value.stopReason !== "repeated_tool_failure") return undefined;
  const { failedToolName, toolErrorCode } = value;
  return {
    stopReason: value.stopReason,
    ...(typeof failedToolName === "string" && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(failedToolName) ? { failedToolName } : {}),
    ...(typeof toolErrorCode === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(toolErrorCode) ? { toolErrorCode } : {}),
  };
}
