import { LIVE_VOICE_CAPABILITIES, resolveLiveVoiceModel, type LiveVoicePaidProvider } from "core/liveVoiceProtocol";
import { stopVoiceStream, watchVoiceMic, type VoiceClient, type VoiceEvents, type VoiceSession, type VoiceTarget } from "./liveVoiceAudioClient";

type VoiceAgentConfig = { defaultInteractionMode?: string; provider?: string; model?: string };

export function liveVoiceProviderForAgent(agent?: VoiceAgentConfig | null): LiveVoicePaidProvider | undefined {
  if (agent?.defaultInteractionMode !== "live_audio") return;
  const provider = agent.provider?.trim().toLowerCase();
  if ((provider === "openai" || provider === "google") && agent.model?.trim() && resolveLiveVoiceModel(provider, agent.model.trim().toLowerCase())) return provider;
}

export function liveVoiceProviderForLoadedAgent(agentId: string, { data, error }: {
  data?: VoiceAgentConfig & { dbKey?: string; key?: string };
  error: Error | null;
}) {
  if (error || !data || (data.dbKey ?? data.key) !== agentId) return;
  return liveVoiceProviderForAgent(data);
}

export const liveVoiceTransport = (provider: LiveVoicePaidProvider) => LIVE_VOICE_CAPABILITIES[provider].preferredTransport;

type RtcOptions = VoiceEvents & VoiceSession & {
  target: VoiceTarget;
  audio: HTMLAudioElement;
  getUserMedia(): Promise<MediaStream>;
  createPeer(): RTCPeerConnection;
  fetch?: typeof fetch;
  pollMs?: number;
  onPlaybackBlocked(): void;
};

type RtcReply = { sessionId?: string; sdp?: string; deadlineAt?: number; state?: string; finalUsage?: number | null; billing?: string; error?: string; finalization?: string };
const FINALIZATION_MS = 20_000;

export class LiveVoiceWebRtcClient implements VoiceClient {
  private started = false;
  private stopped = false;
  private disposed = false;
  private finished = false;
  private closeSent = false;
  private closing = false;
  private muted = false;
  private peer?: RTCPeerConnection;
  private channel?: RTCDataChannel;
  private stream?: MediaStream;
  private remoteTrack?: MediaStreamTrack;
  private unwatch?: () => void;
  private cancelIce?: () => void;
  private statusRequest?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private sessionId?: string;
  private creating = false;
  private attempted = false;
  private until = 0;

  constructor(private readonly options: RtcOptions) {}

  private async request(action: "session" | "status" | "close", body: object, signal?: AbortSignal) {
    const { target } = this.options;
    const response = await (this.options.fetch ?? fetch)(new URL(`/api/app/live-voice/${action}`, target.origin), {
      method: "POST", credentials: target.credentials, redirect: "error", cache: "no-store",
      headers: { "Content-Type": "application/json", ...(target.authorization ? { Authorization: target.authorization } : {}) },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(action === "session" ? 30_000 : 15_000),
      keepalive: action === "close",
    });
    const payload: RtcReply = await response.json().catch(() => ({}));
    if (action === "session" && typeof payload.sessionId === "string" && payload.sessionId) this.sessionId = payload.sessionId;
    if (!response.ok) throw new Error(`Voice ${action} failed (HTTP ${response.status})`);
    return payload;
  }

  async start() {
    if (this.started || this.stopped) return;
    this.started = true;
    this.options.onStatus("connecting");
    try {
      // Fail before requesting microphone access if WebRTC is unavailable.
      const peer = this.peer = this.options.createPeer();
      const stream = await this.options.getUserMedia();
      if (this.stopped) { stopVoiceStream(stream); this.finish(); return; }
      this.stream = stream;
      this.unwatch = watchVoiceMic(stream, () => this.fail("Microphone access ended"));
      this.mute(this.muted);
      peer.ontrack = event => {
        if (this.stopped) { event.track.stop(); return; }
        if (this.remoteTrack !== event.track) this.remoteTrack?.stop();
        this.remoteTrack = event.track;
        this.options.audio.srcObject = event.streams[0] ?? new MediaStream([event.track]);
        void this.play();
      };
      peer.onconnectionstatechange = () => {
        if (peer.connectionState === "connected") this.options.onStatus("listening");
        if (["failed", "disconnected", "closed"].includes(peer.connectionState)) this.fail("Voice connection disconnected");
      };
      for (const track of stream.getAudioTracks()) peer.addTrack(track, stream);
      this.channel = peer.createDataChannel("oai-events");
      this.channel.onmessage = event => this.receive(event.data);
      await peer.setLocalDescription(await peer.createOffer());
      if (this.stopped) { this.finish(); return; }
      await this.waitForIce(peer);
      if (this.stopped) { this.finish(); return; }
      const sdp = peer.localDescription?.sdp;
      if (!sdp) throw new Error("Missing voice offer");
      this.creating = this.attempted = true;
      const answer = await this.request("session", { agentId: this.options.agentId, dialogId: this.options.dialogId, requestId: crypto.randomUUID(), sdp });
      this.creating = false;
      if (this.stopped) { void this.closeServer(); return; }
      if (!this.sessionId || !answer.sdp) throw new Error("Invalid voice session answer");
      await peer.setRemoteDescription({ type: "answer", sdp: answer.sdp });
      if (this.stopped) return;
      this.until = (Number.isFinite(answer.deadlineAt) ? Math.min(answer.deadlineAt!, Date.now() + 5 * 60_000) : Date.now() + 5 * 60_000) + FINALIZATION_MS;
      void this.refresh();
    } catch (error) {
      this.creating = false;
      if (!this.stopped) this.fail(error instanceof Error ? error.message : "Could not start live voice");
      else if (this.sessionId) void this.closeServer();
      if (!this.sessionId) this.finish(this.attempted ? "unknown" : undefined);
    }
  }

  private waitForIce(peer: RTCPeerConnection) {
    if (peer.iceGatheringState === "complete") return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const complete = (error?: Error) => {
        clearTimeout(timer);
        peer.removeEventListener("icegatheringstatechange", changed);
        this.cancelIce = undefined;
        if (error) reject(error); else resolve();
      };
      const changed = () => { if (peer.iceGatheringState === "complete") complete(); };
      const timer = setTimeout(() => complete(new Error("Voice network setup timed out")), 5000);
      this.cancelIce = () => complete(new Error("Voice session cancelled"));
      peer.addEventListener("icegatheringstatechange", changed);
      changed();
    });
  }

  private receive(data: unknown) {
    if (this.stopped || typeof data !== "string") return;
    let event;
    try { event = JSON.parse(data); } catch { return; }
    if (event?.type === "session.started") this.options.onStatus("listening");
    else if (event?.type === "session.closed") this.close();
    else if (event?.type === "restart_required" || event?.type === "session.interrupted" || event?.code === "restart_required") this.interrupt();
    else if (event?.type === "error") this.fail("Voice provider returned an error");
    else if (typeof event?.delta === "string") {
      if (event.type === "session.input_transcript.delta") this.options.onTranscript("user", event.delta);
      if (event.type === "session.output_transcript.delta") this.options.onTranscript("assistant", event.delta);
    }
  }

  async play() {
    try { await this.options.audio.play(); }
    catch { if (!this.stopped) this.options.onPlaybackBlocked(); }
  }
  mute(muted: boolean) {
    this.muted = muted;
    for (const track of this.stream?.getAudioTracks() ?? []) track.enabled = !muted;
  }
  interrupt() {
    if (this.stopped) return;
    // GPT Live does not advertise a recoverable interrupt; never send Realtime events.
    this.options.onRestart();
    this.close();
  }
  private fail(message: string) { this.options.onError(message); this.close(); }
  private stopMedia() {
    if (this.stopped) return;
    this.stopped = true;
    this.cancelIce?.();
    this.unwatch?.();
    if (this.stream) stopVoiceStream(this.stream);
    this.stream = undefined;
    this.remoteTrack?.stop();
    if (this.peer) {
      this.peer.ontrack = this.peer.onconnectionstatechange = null;
      this.peer.close();
    }
    if (this.channel) { this.channel.onmessage = null; this.channel.close(); }
    this.options.audio.pause();
    this.options.audio.srcObject = null;
    this.options.onStatus("disconnected");
  }
  private finish(billing?: "settled" | "unknown") {
    if (this.finished) return;
    this.finished = true;
    this.stopMedia();
    this.cancelStatus();
    if (!this.disposed) this.options.onResult(billing ? { billing } : undefined);
  }
  private observe(reply: RtcReply) {
    if (reply.state === "closed") {
      this.finish(reply.billing !== "unknown" && typeof reply.finalUsage === "number" && Number.isFinite(reply.finalUsage) && reply.finalUsage >= 0 ? "settled" : "unknown");
    } else if (reply.state === "unconfirmed" || Date.now() >= this.until) {
      if (this.closing) this.finish("unknown");
      else this.close();
    } else {
      this.timer = setTimeout(() => void this.refresh(), this.options.pollMs ?? 1000);
    }
  }
  private async refresh() {
    if (!this.sessionId || this.disposed || this.finished) return;
    const controller = this.statusRequest = new AbortController();
    try {
      const status = await this.request("status", { sessionId: this.sessionId }, controller.signal);
      if (!controller.signal.aborted && !this.disposed && !this.finished) this.observe(status);
    } catch {
      if (!controller.signal.aborted && !this.disposed && !this.finished) {
        if (this.closing) this.finish("unknown");
        else this.close();
      }
    }
  }
  private async closeServer() {
    if (this.closeSent || !this.sessionId || this.creating || this.finished) return;
    this.closeSent = true;
    this.until = Date.now() + FINALIZATION_MS;
    try {
      const status = await this.request("close", { sessionId: this.sessionId });
      if (!this.disposed && !this.finished) this.observe(status);
    } catch { this.finish("unknown"); }
  }
  close() {
    this.stopMedia();
    if (this.closing || this.finished) return;
    this.closing = true;
    this.cancelStatus();
    if (this.sessionId) void this.closeServer();
    else if (!this.attempted) this.finish();
  }
  private cancelStatus() {
    clearTimeout(this.timer);
    this.statusRequest?.abort();
  }
  dispose() {
    this.disposed = true;
    this.cancelStatus();
    this.close(); // A late session reply still sends a single close, without polling.
  }
}
