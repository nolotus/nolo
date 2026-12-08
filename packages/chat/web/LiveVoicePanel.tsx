import React, { useLayoutEffect, useRef, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { useTranslation } from "app-contracts/i18n/react";
import { Mic as LuMic, MicOff as LuMicOff, Phone as LuPhone, PhoneOff as LuPhoneOff } from "lucide-react";
import { getIsDesktopApp } from "app-contracts/env";
import type { LiveVoicePaidProvider, LiveVoiceStatus } from "core/liveVoiceProtocol";
import { LiveVoiceAudioClient, resolveVoiceTarget, voiceSocketUrl, type VoiceClient, type VoiceEvents, type VoiceResult } from "./liveVoiceAudioClient";
import { LiveVoiceWebRtcClient, liveVoiceTransport } from "./liveVoiceWebRtcClient";
import { liveVoicePanelStyles } from "./liveVoicePanelStyles";
import "./chatStylexEscapeHatch.css";

interface LiveVoicePanelProps {
  agentId: string;
  dialogId: string;
  provider: LiveVoicePaidProvider;
  currentServer?: string;
  token?: string;
  onClose: () => void;
}

// Layout cleanup stops capture before painting a different conversation/target.
export function LiveVoicePanel(props: LiveVoicePanelProps) {
  return <VoiceSessionPanel key={JSON.stringify([props.agentId, props.dialogId, props.provider, props.currentServer])} {...props} />;
}

function VoiceSessionPanel({ agentId, dialogId, provider, currentServer, token, onClose }: LiveVoicePanelProps) {
  const { t } = useTranslation();
  const client = useRef<VoiceClient | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const [status, setStatus] = useState<LiveVoiceStatus>("disconnected");
  const [attempted, setAttempted] = useState(false);
  const [pending, setPending] = useState(false);
  const [awaitingResult, setAwaitingResult] = useState(false);
  const [result, setResult] = useState<VoiceResult>();
  const [restart, setRestart] = useState(false);
  const [error, setError] = useState("");
  const [transcript, setTranscript] = useState({ user: "", assistant: "" });
  const [isMuted, setMuted] = useState(false);
  const [playbackBlocked, setPlaybackBlocked] = useState(false);

  useLayoutEffect(() => {
    setStatus("disconnected"); setAttempted(false); setPending(false); setAwaitingResult(false);
    setResult(undefined); setRestart(false); setError(""); setTranscript({ user: "", assistant: "" }); setMuted(false); setPlaybackBlocked(false);
    return () => {
      const active = client.current;
      client.current = null;
      active?.dispose();
    };
  }, [token]);

  function start() {
    if (client.current) return;
    setAttempted(true); setPending(true); setResult(undefined); setRestart(false); setError("");
    setTranscript({ user: "", assistant: "" }); setMuted(false); setPlaybackBlocked(false);
    let next: VoiceClient | undefined;
    // Ignore late callbacks from a previous session or an unmounted panel.
    const current = () => next !== undefined && client.current === next;
    const events: VoiceEvents = {
      onStatus(value) { if (current()) { setStatus(value); if (value === "disconnected") { setPending(false); setAwaitingResult(true); } } },
      onResult(value) { if (current()) { setAwaitingResult(false); setResult(value); client.current = null; } },
      onError(message) { if (current()) setError(message); },
      onRestart() { if (current()) setRestart(true); },
      onTranscript(role, text) { if (current()) setTranscript(previous => ({ ...previous, [role]: (previous[role] + text).slice(-1200) })); },
    };
    let context: AudioContext | undefined;
    try {
      // Native bootstrap publishes the allowlist independently of currentServer.
      const pairedServerOrigins = getIsDesktopApp()
        ? (window as Window & { __NOLO_LIVE_VOICE_PAIRING__?: readonly string[] }).__NOLO_LIVE_VOICE_PAIRING__
        : undefined;
      const target = resolveVoiceTarget(currentServer, window.location.origin, token, pairedServerOrigins);
      const getUserMedia = () => navigator.mediaDevices.getUserMedia({ audio: true });
      if (liveVoiceTransport(provider) === "webrtc") {
        if (!audio.current || typeof RTCPeerConnection !== "function") throw new Error("WebRTC is unavailable; voice transport was not changed");
        next = new LiveVoiceWebRtcClient({ ...events, target, agentId, dialogId, audio: audio.current,
          getUserMedia, createPeer: () => new RTCPeerConnection(),
          onPlaybackBlocked: () => { if (current()) setPlaybackBlocked(true); },
        });
      } else {
        const url = voiceSocketUrl(target, { agentId, dialogId }, provider);
        context = new AudioContext();
        next = new LiveVoiceAudioClient({ ...events, context, getUserMedia, openSocket: () => new WebSocket(url) });
      }
      client.current = next;
      void next.start();
    } catch (cause) {
      if (context) void context.close().catch(() => {});
      setPending(false);
      setError(cause instanceof Error ? cause.message : "Could not start live voice");
    }
  }

  const labels: Record<LiveVoiceStatus, string> = {
    connecting: t("liveVoice.connecting", "Connecting"),
    listening: t("liveVoice.listening", "Listening"),
    thinking: t("liveVoice.thinking", "Thinking"),
    speaking: t("liveVoice.speaking", "Speaking"),
    disconnected: t("liveVoice.disconnected", "Disconnected"),
  };
  const isActive = status === "listening" || status === "thinking" || status === "speaking";
  return (
    <div {...stylex.props(liveVoicePanelStyles.panel)}>
      <div {...stylex.props(liveVoicePanelStyles.header)} role="status">
        <LuPhone {...stylex.props(liveVoicePanelStyles.pulseIcon)} aria-hidden="true" />
        <span className="status-text">{attempted ? labels[status] : t("liveVoice.readyToStart", "Live voice")}</span>
      </div>
      <audio ref={audio} autoPlay playsInline />
      {playbackBlocked && isActive && <button type="button" onClick={() => {
        setPlaybackBlocked(false);
        if (client.current instanceof LiveVoiceWebRtcClient) void client.current.play();
      }}>{t("liveVoice.playAudio", "Play audio")}</button>}
      {error && <div {...stylex.props(liveVoicePanelStyles.error)} role="status">{error}</div>}
      {restart && <div role="status">{t("liveVoice.restartRequired", "Voice was interrupted. Start a new session to continue.")}</div>}
      {status === "disconnected" && !result && awaitingResult && <div role="status">{t("liveVoice.awaitingBilling", "Waiting for final billing confirmation")}</div>}
      {result?.billing === "unknown" && <div role="status">{t("liveVoice.billingUnknown", "Final charges not confirmed")}</div>}
      {result?.billing === "settled" && <div role="status">{t("liveVoice.billingSettled", "Final charges confirmed")}</div>}
      {result?.transcript === "incomplete" && <div role="status">{t("liveVoice.transcriptIncomplete", "Transcript incomplete")}</div>}
      {(transcript.user || transcript.assistant) && <div aria-label={t("liveVoice.transcript", "Live transcript fragments")}>
        {transcript.user && <p>{t("liveVoice.you", "You")}: {transcript.user}</p>}
        {transcript.assistant && <p>{t("liveVoice.assistant", "Assistant")}: {transcript.assistant}</p>}
      </div>}
      <div {...stylex.props(liveVoicePanelStyles.waveformContainer)}>
        {isActive && !isMuted ? (
          <div
            data-hook="chat-esc-lv-bars"
            {...stylex.props(liveVoicePanelStyles.waveformAnimation)}
            aria-hidden="true"
          >
            <span data-hook="chat-esc-lv-bar" {...stylex.props(liveVoicePanelStyles.bar)}></span>
            <span data-hook="chat-esc-lv-bar" {...stylex.props(liveVoicePanelStyles.bar)}></span>
            <span data-hook="chat-esc-lv-bar" {...stylex.props(liveVoicePanelStyles.bar)}></span>
            <span data-hook="chat-esc-lv-bar" {...stylex.props(liveVoicePanelStyles.bar)}></span>
            <span data-hook="chat-esc-lv-bar" {...stylex.props(liveVoicePanelStyles.bar)}></span>
          </div>
        ) : (
          <div {...stylex.props(liveVoicePanelStyles.waveformIdle)} aria-hidden="true" />
        )}
      </div>
      <div {...stylex.props(liveVoicePanelStyles.controls)}>
        {!pending && status === "disconnected" && <button type="button" disabled={!!client.current} onClick={start}>
          {attempted ? t("liveVoice.startNew", "Start a new session") : t("liveVoice.start", "Start live voice")}
        </button>}
        {isActive && <>
          <button {...stylex.props(liveVoicePanelStyles.controlBtn, isMuted && liveVoicePanelStyles.controlBtnMuted)}
            type="button" aria-label={isMuted ? t("liveVoice.unmute", "Unmute") : t("liveVoice.mute", "Mute")}
            onClick={() => { client.current?.mute(!isMuted); setMuted(!isMuted); }}>
            {isMuted ? <LuMicOff aria-hidden="true" /> : <LuMic aria-hidden="true" />}
          </button>
          <button type="button" onClick={() => client.current?.interrupt()}>{t("liveVoice.interrupt", "Interrupt")}</button>
        </>}
        {pending || status !== "disconnected" ? (
          <button {...stylex.props(liveVoicePanelStyles.controlBtn, liveVoicePanelStyles.controlBtnHangup)} type="button"
            aria-label={t("liveVoice.hangUp", "Hang up")} onClick={() => client.current?.close()}>
            <LuPhoneOff aria-hidden="true" />
          </button>
        ) : <button type="button" onClick={onClose}>{t("liveVoice.dismiss", "Close")}</button>}
      </div>
    </div>
  );
}
