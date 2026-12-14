import { LIVE_VOICE_WS_PROVIDER_PARAM, type LiveVoicePaidProvider, type LiveVoiceClientMessage, type LiveVoiceServerMessage, type LiveVoiceStatus } from "core/liveVoiceProtocol";
import { NOLO_CLUSTER_SERVERS } from "database/config";
import { googleSessionRequestToken } from "core/googleSessionScope";

const INPUT_RATE = 16000;
const FRAME_SAMPLES = 320;
const MAX_BUFFERED_BYTES = 64 * 1024;
const FINALIZATION_MS = 20_000;

export type VoiceResult = { billing: "settled" | "unknown"; transcript?: "complete" | "incomplete" };
export type VoiceEvents = {
  onStatus(status: LiveVoiceStatus): void;
  onResult(result?: VoiceResult): void;
  onError(message: string): void;
  onRestart(): void;
  onTranscript(role: "user" | "assistant", text: string): void;
};
export type VoiceClient = { start(): Promise<void>; mute(muted: boolean): void; interrupt(): void; close(): void; dispose(): void };
export type VoiceSession = { agentId: string; dialogId: string };

function httpOrigin(value: string | undefined) {
  const url = new URL(value ?? "");
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Invalid voice server origin");
  }
  return url.origin;
}

export type VoiceTarget = { origin: string; credentials: "include" | "omit"; authorization?: string };

/** The runtime server preference selects the destination; it does not authorize token disclosure.
 * Extra paired targets must come from trusted deployment configuration, not user/server data.
 */
export function resolveVoiceTarget(currentServer: string | undefined, pageOrigin: string, token?: string,
  pairedServerOrigins: readonly string[] = []): VoiceTarget {
  const origin = httpOrigin(currentServer);
  if (origin === httpOrigin(pageOrigin)) return { origin, credentials: "include" };
  if (![...NOLO_CLUSTER_SERVERS, ...pairedServerOrigins].includes(origin)) throw new Error("Voice server is not trusted for cross-origin authentication");
  if (!token || /[\s\x00-\x1f\x7f]/.test(token)) throw new Error("Sign in to the selected voice server first");
  googleSessionRequestToken(token, origin);
  return { origin, credentials: "omit", authorization: `Bearer ${token}` };
}

export function voiceSocketUrl(target: VoiceTarget, session: VoiceSession, provider: LiveVoicePaidProvider): string {
  // The browser WebSocket API has no credentials: omit equivalent. Do not
  // attempt a paired handshake that might disclose Cookie alongside a token.
  if (target.credentials !== "include") throw new Error("Cross-origin live voice WebSocket cannot omit cookies in this browser; open the selected server directly");
  const url = new URL("/api/v1/agent/live-voice", target.origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.search = new URLSearchParams({ ...session, [LIVE_VOICE_WS_PROVIDER_PARAM]: provider }).toString();
  return url.href;
}

export function stopVoiceStream(stream: MediaStream) {
  for (const track of stream.getTracks()) track.stop();
}

export function watchVoiceMic(stream: MediaStream, ended: () => void): () => void {
  const tracks = stream.getAudioTracks();
  if (!tracks.length || tracks.some(track => track.readyState === "ended")) throw new Error("Microphone unavailable");
  for (const track of tracks) track.addEventListener("ended", ended);
  return () => { for (const track of tracks) track.removeEventListener("ended", ended); };
}

export class Pcm16Frames {
  private weight = 0;
  private sum = 0;
  private frame: number[] = [];
  constructor(private readonly inputRate: number) {
    if (!Number.isFinite(inputRate) || inputRate < INPUT_RATE) throw new Error("Unsupported capture sample rate");
  }
  reset() { this.weight = 0; this.sum = 0; this.frame = []; }
  push(input: Float32Array, emit: (data: string) => void) {
    const ratio = this.inputRate / INPUT_RATE;
    for (const raw of input) {
      let remaining = 1;
      const sample = Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0;
      while (remaining > 1e-9) {
        const used = Math.min(remaining, ratio - this.weight);
        this.sum += sample * used;
        this.weight += used;
        remaining -= used;
        if (this.weight >= ratio - 1e-9) {
          this.frame.push(this.sum / ratio);
          this.weight = 0;
          this.sum = 0;
          if (this.frame.length === FRAME_SAMPLES) {
            const bytes = new Uint8Array(FRAME_SAMPLES * 2);
            const view = new DataView(bytes.buffer);
            this.frame.forEach((value, i) => view.setInt16(i * 2,
              Math.round(value * (value < 0 ? 32768 : 32767)), true));
            emit(btoa(String.fromCharCode(...bytes)));
            this.frame = [];
          }
        }
      }
    }
  }
}

// decodeAudioData cannot be cancelled: admission is shared across calls and is
// released only when the real decode settles, not when playback is interrupted.
class LiveVoicePlayback {
  private queue = Promise.resolve();
  private stopped = false;
  private nextTime = 0;
  private queuedBytes = 0;
  private readonly sources = new Set<AudioBufferSourceNode>();

  constructor(private readonly context: AudioContext) {}

  enqueue(data: string, mimeType: "audio/pcm;rate=24000" | "audio/wav") {
    if (data.length > 512 * 1024 || this.queuedBytes + data.length > 2 * 1024 * 1024) {
      return Promise.reject(new Error("Voice audio queue exceeded capacity"));
    }
    this.queuedBytes += data.length;
    const task = this.queue.then(async () => {
      if (this.stopped) return;
      const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0));
      const buffer = mimeType === "audio/wav" ? await this.context.decodeAudioData(bytes.buffer) : this.pcm(bytes);
      if (this.stopped) return;
      const start = Math.max(this.context.currentTime, this.nextTime);
      if (start + buffer.duration - this.context.currentTime > 15) throw new Error("Voice playback queue exceeded 15 seconds");
      const source = this.context.createBufferSource();
      source.buffer = buffer;
      source.connect(this.context.destination);
      source.onended = () => { this.sources.delete(source); source.disconnect(); };
      this.sources.add(source);
      source.start(start);
      this.nextTime = start + buffer.duration;
    }).finally(() => { this.queuedBytes -= data.length; });
    this.queue = task.catch(() => {});
    return task;
  }

  private pcm(bytes: Uint8Array) {
    if (!bytes.length || bytes.length % 2) throw new Error("Invalid PCM voice frame");
    const buffer = this.context.createBuffer(1, bytes.length / 2, 24000);
    const output = buffer.getChannelData(0);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < output.length; i++) output[i] = view.getInt16(i * 2, true) / 32768;
    return buffer;
  }

  stop() {
    this.stopped = true;
    for (const source of this.sources) {
      source.onended = null;
      try { source.stop(); } catch {}
      try { source.disconnect(); } catch {}
    }
    this.sources.clear();
  }
}

type AudioOptions = VoiceEvents & {
  openSocket(): WebSocket;
  context: AudioContext;
  getUserMedia(): Promise<MediaStream>;
  finalizationMs?: number;
};

export class LiveVoiceAudioClient implements VoiceClient {
  private socket?: WebSocket;
  private stream?: MediaStream;
  private unwatch?: () => void;
  private source?: MediaStreamAudioSourceNode;
  private processor?: ScriptProcessorNode;
  private gain?: GainNode;
  private readonly frames: Pcm16Frames;
  private readonly playback: LiveVoicePlayback;
  private timer?: ReturnType<typeof setTimeout>;
  private started = false;
  private stopped = false;
  private finished = false;
  private ready = false;
  private muted = false;
  private closing = false;

  constructor(private readonly options: AudioOptions) {
    this.frames = new Pcm16Frames(options.context.sampleRate);
    this.playback = new LiveVoicePlayback(options.context);
  }

  async start() {
    if (this.started || this.stopped) return;
    this.started = true;
    this.options.onStatus("connecting");
    try {
      const context = this.options.context;
      await context.resume();
      if (this.stopped) return;
      const stream = await this.options.getUserMedia();
      if (this.stopped) { stopVoiceStream(stream); return; }
      this.stream = stream;
      this.unwatch = watchVoiceMic(stream, () => this.fail("Microphone access ended"));
      this.mute(this.muted);
      this.source = context.createMediaStreamSource(stream);
      this.processor = context.createScriptProcessor(2048, 1, 1);
      this.gain = context.createGain();
      this.gain.gain.value = 0;
      this.source.connect(this.processor);
      this.processor.connect(this.gain);
      this.gain.connect(context.destination);
      this.processor.onaudioprocess = event => {
        if (this.stopped || !this.ready || this.muted || this.socket?.readyState !== 1) return;
        this.frames.push(event.inputBuffer.getChannelData(0), data => {
          if (this.socket!.bufferedAmount <= MAX_BUFFERED_BYTES) this.send({ type: "audio", data, mimeType: "audio/pcm;rate=16000" });
        });
      };
      const socket = this.socket = this.options.openSocket();
      socket.onmessage = event => {
        if (this.finished) return;
        try { this.receive(JSON.parse(event.data) as LiveVoiceServerMessage); }
        catch { this.fail("Invalid voice server message"); }
      };
      socket.onerror = () => { this.options.onError("Voice connection failed"); this.finish(); };
      socket.onclose = () => this.finish();
    } catch {
      if (!this.stopped) this.fail("Could not start the microphone or voice connection");
    }
  }

  private receive(message: LiveVoiceServerMessage) {
    if (message.type === "ended") {
      this.finish({ billing: message.billing === "settled" ? "settled" : "unknown", transcript: message.transcript });
    } else if (message.type === "error") {
      if (message.code === "LIVE_VOICE_INTERRUPTION_UNCONFIRMED" || message.code.toLowerCase() === "restart_required") this.options.onRestart();
      this.fail(message.message);
    } else if (message.type === "status" && message.status === "disconnected") {
      // The server sends disconnected BEFORE its asynchronous billing verdict.
      this.stopMedia();
      this.waitForResult();
    } else if (!this.stopped) {
      if (message.type === "interrupted") {
        // Block A does not advertise interruption recovery. Stop rather than
        // infer a fresh answer from a new/absent response ID.
        this.options.onRestart();
        this.close();
      } else if (message.type === "status") {
        if (message.status === "listening" && !this.ready) {
          this.ready = true;
          if (this.muted) this.send({ type: "mute", muted: true });
        }
        this.options.onStatus(message.status);
      } else if (message.type === "audio" && this.ready) {
        this.options.onStatus("speaking");
        void this.playback.enqueue(message.data, message.mimeType).catch(() => {
          if (!this.stopped) this.fail("Could not play voice audio");
        });
      } else if (message.type === "transcript" && typeof message.text === "string") {
        this.options.onTranscript(message.role, message.text);
      }
    }
  }

  private send(message: LiveVoiceClientMessage) {
    if (this.socket?.readyState !== 1) return;
    try { this.socket.send(JSON.stringify(message)); }
    catch { this.finish(); }
  }
  mute(muted: boolean) {
    this.muted = muted;
    this.frames.reset();
    for (const track of this.stream?.getAudioTracks() ?? []) track.enabled = !muted;
    if (!this.stopped && this.ready) this.send({ type: "mute", muted });
  }
  interrupt() {
    if (this.stopped) return;
    this.options.onRestart();
    this.close();
  }
  private fail(message: string) { this.options.onError(message); this.close(); }
  private stopMedia() {
    if (this.stopped) return;
    this.stopped = true;
    this.unwatch?.();
    if (this.stream) stopVoiceStream(this.stream);
    this.stream = undefined;
    if (this.processor) this.processor.onaudioprocess = null;
    this.source?.disconnect();
    this.processor?.disconnect();
    this.gain?.disconnect();
    this.playback.stop();
    if (this.options.context.state !== "closed") void this.options.context.close().catch(() => {});
    this.options.onStatus("disconnected");
  }
  private waitForResult() {
    if (!this.finished) this.timer ??= setTimeout(() => this.finish(), this.options.finalizationMs ?? FINALIZATION_MS);
  }
  private finish(result?: VoiceResult) {
    if (this.finished) return;
    this.finished = true;
    this.stopMedia();
    clearTimeout(this.timer);
    const socket = this.socket;
    if (socket) {
      socket.onmessage = socket.onerror = socket.onclose = null;
      if (socket.readyState < 2) socket.close();
    }
    this.options.onResult(socket ? result ?? { billing: "unknown" } : undefined);
  }
  close() {
    this.stopMedia();
    if (this.finished || this.closing) return;
    this.closing = true;
    if (this.socket?.readyState !== 1) { this.finish(); return; }
    this.send({ type: "close" });
    this.waitForResult();
  }
  dispose() { this.close(); this.finish(); }
}
