// Wire contract shared by live-voice clients and server. PCM is signed 16-bit
// little-endian, mono. The input and output rates are intentionally distinct.
export type LiveVoiceStatus =
  | "connecting" | "listening" | "thinking" | "speaking" | "disconnected";

export type LiveVoiceClientMessage =
  | { type: "audio"; data: string; mimeType?: "audio/pcm;rate=16000" }
  | { type: "mute"; muted: boolean }
  | { type: "end_turn" }
  | { type: "interrupt" }
  | { type: "close" };

export type LiveVoiceServerMessage =
  | { type: "status"; status: LiveVoiceStatus }
  | { type: "audio"; data: string; mimeType: "audio/pcm;rate=24000" | "audio/wav"; responseId?: string }
  | { type: "interrupted"; responseId: string }
  | { type: "transcript"; role: "user" | "assistant"; text: string; final: boolean; messageId?: string }
  | { type: "ended"; transcript: LiveVoiceTranscriptState; billing: "settled" | "unknown" }
  | { type: "error"; code: string; message: string; retryable: boolean };

export type LiveVoiceTranscriptState = "complete" | "incomplete";
export type LiveVoicePaidProvider = "openai" | "google";
/** Public WS query uses the same provider names as the capability table. */
export const LIVE_VOICE_WS_PROVIDER_PARAM = "provider";
export function parseLiveVoiceWsProvider(value: string): LiveVoicePaidProvider | undefined {
  if (value === "openai") return value;
  if (value === "google" || value === "gemini") return "google"; // legacy wire alias
}
export const LIVE_VOICE_CAPABILITIES = {
  openai: { model: "gpt-live-1.1", preferredTransport: "webrtc", transports: ["ws", "webrtc"], turnFinal: false, manualEndTurn: false, interruptionRecovery: false },
  google: { model: "gemini-3.8-live", preferredTransport: "ws", transports: ["ws"], turnFinal: false, manualEndTurn: false, interruptionRecovery: false },
} as const;

export function resolveLiveVoiceModel(provider: LiveVoicePaidProvider, model?: string | null) {
  const current = LIVE_VOICE_CAPABILITIES[provider].model;
  return !model || model === current || (provider === "openai" && model === "gpt-live-1") ? current : undefined;
}

export type LiveVoiceTranscriptFragment = { sessionId: string; role: "user" | "assistant"; sequence: number; text: string };
export const liveVoiceFragmentId = ({ sessionId, role, sequence }: Omit<LiveVoiceTranscriptFragment, "text">) => `${sessionId}-${role}-${sequence}`;
